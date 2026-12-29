// Работа с Telegram через официальный Bot API.
// Автоматически использует системный прокси Windows, если он включён (например, локальный VPN-клиент),
// а на Linux-сервере (хостинг/VPS) ходит напрямую.
'use strict';

const { execSync } = require('child_process');
const { fetch: undiciFetch, ProxyAgent } = require('undici');

let cachedProxyAgent = undefined; // undefined = ещё не определяли; null = без прокси
let proxyLogged = false;

function getTelegramProxyAgent() {
  if (cachedProxyAgent !== undefined) return cachedProxyAgent;
  cachedProxyAgent = null;

  const fromEnv = process.env.TELEGRAM_PROXY;
  if (fromEnv && /^(off|none|0|false)$/i.test(fromEnv.trim())) return null;

  let proxyUrl = null;
  if (fromEnv && fromEnv.trim()) {
    proxyUrl = fromEnv.trim();
  } else if (process.env.HTTPS_PROXY) {
    proxyUrl = process.env.HTTPS_PROXY.trim();
  } else if (process.platform === 'win32') {
    try {
      const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
      const enOut = execSync(`reg query "${key}" /v ProxyEnable`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(enOut)) return null;

      const srvOut = execSync(`reg query "${key}" /v ProxyServer`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = srvOut.match(/ProxyServer\s+REG_SZ\s+(.+)/);
      if (m) {
        let raw = m[1].trim();
        // Формат вида "http=127.0.0.1:10809;socks=127.0.0.1:10808"
        const httpPart = raw.match(/https?=([^;]+)/i);
        if (httpPart) raw = httpPart[1].trim();
        raw = raw.split(';')[0].trim().replace(/^https?:\/\//i, '');
        if (/^[\w.-]+:\d+$/.test(raw)) proxyUrl = 'http://' + raw;
      }
    } catch {}
  }

  if (proxyUrl) {
    try {
      if (!/^https?:\/\//i.test(proxyUrl)) proxyUrl = 'http://' + proxyUrl;
      cachedProxyAgent = new ProxyAgent(proxyUrl);
      if (!proxyLogged) {
        proxyLogged = true;
        console.log('  [Сеть] Связь бота с Telegram идёт через системный прокси: ' + proxyUrl);
      }
    } catch {}
  }
  return cachedProxyAgent;
}

async function callTelegramApi(token, method, payload = {}, timeoutMs = 30000, fetchImpl = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    };
    if (fetchImpl) {
      var res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, options);
    } else {
      const agent = getTelegramProxyAgent();
      if (agent) options.dispatcher = agent;
      res = await undiciFetch(`https://api.telegram.org/bot${token}/${method}`, options);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      const err = new Error(data.description || `HTTP ${res.status} при вызове ${method}`);
      err.errorCode = data.error_code || res.status;
      throw err;
    }
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

// Принимает только настоящий публичный HTTPS-адрес с латинским доменом (без кириллических заглушек и портов, которые Telegram запрещает для WebApp).
function normalizeWebAppUrl(input) {
  if (!input || typeof input !== 'string') return '';
  const m = input.match(/https:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/i);
  if (!m) return '';
  const candidate = m[0].replace(/[.,;:!?)\]]+$/g, '');
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:') return '';
    const host = u.hostname;
    if (!/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)) return '';
    if (u.port && Number(u.port) !== 443) return ''; // Telegram WebApp допускает только стандартный порт 443
    return candidate.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function createBotController(options) {
  const { token, gameConfig: cfg, store, getPublicUrl, fsPath, fs, fetchImpl = null } = options;
  const api = (method, payload, timeoutMs) => callTelegramApi(token, method, payload, timeoutMs, fetchImpl);
  const validPublicUrl = () => normalizeWebAppUrl(getPublicUrl ? getPublicUrl() : '');

  // Отправляет сообщение; если Telegram по какой-то причине отклонил клавиатуру (400) — отправляет текст без кнопок,
  // чтобы пользователь никогда не оставался без ответа. Сетевые сбои повторяет до 3 раз.
  async function sendWithKeyboard(chatId, text, replyMarkup) {
    let attempt = 0;
    while (true) {
      attempt++;
      try {
        const payload = { chat_id: chatId, text };
        if (replyMarkup) payload.reply_markup = replyMarkup;
        return await api('sendMessage', payload);
      } catch (e) {
        if (replyMarkup && e.errorCode === 400) {
          console.warn('  [Бот] Telegram отклонил кнопки (' + e.message + ') — отправляю ответ без кнопок.');
          replyMarkup = null;
          continue;
        }
        const isTransient = !e.errorCode || e.errorCode >= 500;
        if (isTransient && attempt < 3) {
          await new Promise(r => setTimeout(r, 1500 * attempt));
          continue;
        }
        throw e;
      }
    }
  }

  let botUsername = null;
  let botName = null;
  let running = false;
  let loopPromise = null;

  function getBotUsername() {
    return botUsername || process.env.BOT_USERNAME || null;
  }

  async function setupBotProfile() {
    const me = await api('getMe');
    botUsername = me.username;
    botName = me.first_name;

    const tasks = [
      api('setMyName', { name: cfg.gameName }),
      api('setMyShortDescription', {
        short_description: `${cfg.gameEmoji} Тапай по капибаре, строй кофейни и зови друзей за бонусы! Игра прямо в Telegram.`.slice(0, 120)
      }),
      api('setMyDescription', {
        description: `${cfg.gameName} — уютная игра-кликер про капибару. Тапай и зарабатывай монеты, покупай улучшения, получай монеты каждую секунду (даже пока ты офлайн!), забирай ежедневные награды и приглашай друзей за бонусы.`.slice(0, 512)
      }),
      api('setMyCommands', {
        commands: [
          { command: 'start', description: 'Играть и открыть меню' },
          { command: 'referral', description: 'Пригласить друзей за бонус' },
          { command: 'donate', description: 'Купить VIP за деньги' }
        ]
      })
    ];

    const publicUrl = validPublicUrl();
    if (publicUrl) {
      tasks.push(api('setChatMenuButton', {
        menu_button: { type: 'web_app', text: '🎮 Играть', web_app: { url: publicUrl } }
      }));
    } else {
      tasks.push(api('setChatMenuButton', {
        menu_button: { type: 'default' }
      }));
    }

    const results = await Promise.allSettled(tasks);
    for (const r of results) {
      if (r.status === 'rejected') {
        console.warn('  [Бот] Предупреждение при настройке профиля:', r.reason.message);
      }
    }
    return { botUsername, botName };
  }

  function buildRefLink(userTelegramId) {
    const uname = getBotUsername();
    return uname ? `https://t.me/${uname}?start=ref_${userTelegramId}` : '';
  }

  function buildMainKeyboard(fromId) {
    const refLink = buildRefLink(fromId);
    const shareText = encodeURIComponent(
      `Тапай вместе со мной в ${cfg.gameName}! ${cfg.gameEmoji} Заходи по моей ссылке — получишь +${cfg.refereeBonusCoins} монет бонусом.`
    );
    const rows = [];
    const publicUrl = validPublicUrl();
    if (publicUrl) {
      rows.push([{ text: `🎮 Играть в ${cfg.gameName}`, web_app: { url: publicUrl } }]);
      rows.push([{ text: `🛍 VIP-услуги`, web_app: { url: publicUrl + '/?tab=bonus' } }]);
    }
    if (refLink) {
      rows.push([{
        text: `📣 Пригласить друзей (+${cfg.referralBonusCoins})`,
        url: `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${shareText}`
      }]);
    }
    return { inline_keyboard: rows };
  }

  async function handleMessage(msg) {
    if (!msg || !msg.from || msg.from.is_bot || !msg.chat) return;
    const text = typeof msg.text === 'string' ? msg.text : '';
    if (!text.startsWith('/')) return;

    const from = msg.from;
    const chatId = msg.chat.id;
    const parts = text.split(/\s+/);
    const cmd = parts[0].split('@')[0].toLowerCase();
    const payload = parts.slice(1).join(' ').trim();

    const user = store.ensureTelegramUser(from);

    if (cmd === '/start') {
      if (payload) {
        const applied = store.applyReferral(user, payload);
        if (applied) store.saveSoon();
      }
      const refLink = buildRefLink(from.id);
      const lines = [
        `Привет, ${from.first_name || 'друг'}! ${cfg.gameEmoji}`,
        `Это ${cfg.gameName} — капибара, которая любит зарабатывать монеты.`,
        '',
        'Что можно делать:',
        '• Тапать по капибаре и получать монеты',
        '• Покупать улучшения — доход идёт каждую секунду, даже пока ты офлайн',
        `• Забирать ежедневный бонус (до ${cfg.dailyRewards[cfg.dailyRewards.length - 1]} монет)`,
        `• Приглашать друзей: тебе +${cfg.referralBonusCoins} и другу +${cfg.refereeBonusCoins}`,
        '• Поддержать капибара: купи VIP — буст монет (коэффициент заработка) за 300/750/1400 ₽',
        ''
      ];
      if (refLink) lines.push(`Твоя ссылка для друзей:\n${refLink}`);

      if (!validPublicUrl()) {
        lines.push('', '(Бот уже работает! Кнопка игры появится сразу после подключения ссылки хостинга.)');
      }

      await sendWithKeyboard(chatId, lines.join('\n'), buildMainKeyboard(from.id));
      store.saveSoon();
      return;
    }

    if (cmd === '/referral') {
      const refLink = buildRefLink(from.id);
      if (!refLink) return;
      const kbRows = buildMainKeyboard(from.id).inline_keyboard;
      const lastRow = kbRows.length ? [kbRows[kbRows.length - 1]] : undefined;
      await sendWithKeyboard(
        chatId,
        `Приглашено друзей: ${user.refsCount || 0}\nНаграда за друга: +${cfg.referralBonusCoins} монет.\n\nТвоя ссылка:\n${refLink}\n\nНажми кнопку ниже, чтобы отправить её в чат друзьям:`,
        lastRow ? { inline_keyboard: lastRow } : undefined
      );
    }

    if (cmd === '/donate') {
      const publicUrl = validPublicUrl();
      if (!publicUrl) return;
      await sendWithKeyboard(
        chatId,
        'Купите VIP в игре — откроется вкладка «Бонусы» с кнопкой покупки.',
        [{ text: '💎 VIP-услуги', web_app: { url: publicUrl + '/?tab=bonus' } }]
      );
      return;
    }
  }

  async function readOffset() {
    try {
      const data = JSON.parse(await fs.promises.readFile(fsPath.offsetFile, 'utf8'));
      return Number.isInteger(data.offset) ? data.offset : 0;
    } catch {
      return 0;
    }
  }

  async function writeOffset(offset) {
    try {
      await fs.promises.writeFile(fsPath.offsetFile, JSON.stringify({ offset }), 'utf8');
    } catch (e) {
      console.warn('  [Бот] Не удалось сохранить offset:', e.message);
    }
  }

  async function pollingLoop() {
    let offset = await readOffset();
    let backoffMs = 2000;
    let conflictWarned = false;

    while (running) {
      try {
        const updates = await api('getUpdates', {
          offset,
          timeout: 25,
          allowed_updates: ['message']
        }, 35000);

        backoffMs = 2000;
        conflictWarned = false;
        for (const upd of updates) {
          offset = upd.update_id + 1;
          try {
            if (upd.message) await handleMessage(upd.message);
          } catch (e) {
            console.warn('  [Бот] Ошибка обработки сообщения:', e.message);
          }
        }
        if (updates.length) await writeOffset(offset);
      } catch (err) {
        if (!running) break;
        if (err.errorCode === 401) {
          console.error('\n❌ Telegram не принимает токен бота (ошибка 401 Unauthorized).');
          console.error('   Проверьте токен в файле «ТОКЕН-БОТА.txt» — скопируйте заново у @BotFather.');
          console.error('   Локальная игра на компьютере продолжает работать, но бот остановлен.\n');
          running = false;
          break;
        }
        if (err.errorCode === 409) {
          try {
            await api('deleteWebhook', { drop_pending_updates: false });
            await new Promise(r => setTimeout(r, 3000));
            continue;
          } catch {}
          if (!conflictWarned) {
            console.error('⚠️ Конфликт бота (409): этот же токен уже запущен в другом окне. Закройте второе окно запуска.');
            conflictWarned = true;
          }
          await new Promise(r => setTimeout(r, 8000));
          continue;
        }
        const causeMsg = err.cause && err.cause.message ? ' (' + err.cause.message + ')' : '';
        console.warn('  [Бот] Сетевая ошибка, повторяю через', Math.round(backoffMs / 1000), 'сек:', err.message + causeMsg);
        await new Promise(r => setTimeout(r, backoffMs));
        backoffMs = Math.min(backoffMs * 1.5, 15000);
      }
    }
  }

  function startPolling() {
    if (running) return loopPromise;
    running = true;
    loopPromise = pollingLoop();
    return loopPromise;
  }

  function stop() {
    running = false;
  }

  return { setupBotProfile, startPolling, stop, getBotUsername, callApi: api };
}

module.exports = { createBotController, callTelegramApi, normalizeWebAppUrl };
