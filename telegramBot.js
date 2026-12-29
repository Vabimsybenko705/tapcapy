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
    let res;
    if (fetchImpl) {
      res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, options);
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
    if (u.port && Number(u.port) !== 443) return '';
    return candidate.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function createBotController(options) {
  const { token, gameConfig: cfg, store, getPublicUrl, fsPath, fs, fetchImpl = null } = options;
  const api = (method, payload, timeoutMs) => callTelegramApi(token, method, payload, timeoutMs, fetchImpl);
  const validPublicUrl = () => normalizeWebAppUrl(getPublicUrl ? getPublicUrl() : '');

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

  function buildRefLink(fromId) {
    const uname = getBotUsername();
    if (uname) return `https://t.me/${uname}?start=ref_${fromId}`;
    const publicUrl = validPublicUrl();
    if (publicUrl) return `${publicUrl}/?ref=tg_${fromId}`;
    return '';
  }

  async function setupBotProfile() {
    const me = await api('getMe');
    botUsername = me.username;
    botName = me.first_name;

    const tasks = [
      api('setMyName', { name: cfg.gameName }),
      api('setMyShortDescription', {
        short_description: `${cfg.gameEmoji} Тапай по мишке, строй кофейни и зови друзей за бонусы! Игра прямо в Telegram.`.slice(0, 120)
      }),
      api('setMyDescription', {
        description: `${cfg.gameName} — уютная игра-кликер про мишку. Тапай и зарабатывай монеты, покупай улучшения, получай монеты каждую секунду (даже пока ты офлайн!), забирай ежедневные награды и приглашай друзей за бонусы.`.slice(0, 512)
      }),
      api('setMyCommands', {
        commands: [
          { command: 'start', description: 'Играть и открыть меню' },
          { command: 'referral', description: 'Пригласить друзей за бонус' },
          { command: 'donate', description: 'Купить VIP за Stars' }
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

  function buildMainKeyboard(fromId) {
    const refLink = buildRefLink(fromId);
    const shareText = encodeURIComponent(
      `Тапай вместе со мной в ${cfg.gameName}! ${cfg.gameEmoji} Заходи по моей ссылке — получишь +${cfg.refereeBonusCoins} монет бонусом.`
    );
    const rows = [];
    const publicUrl = validPublicUrl();
    if (publicUrl) {
      rows.push([{ text: `🎮 Играть в ${cfg.gameName}`, web_app: { url: publicUrl } }]);
    }
    if (refLink) {
      rows.push([{
        text: `📣 Пригласить друзей (+${cfg.referralBonusCoins})`,
        url: `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${shareText}`
      }]);
    }
    rows.push([{ text: '⭐ Купить VIP за Stars', callback_data: 'donate_menu' }]);
    return { inline_keyboard: rows };
  }

  async function sendStarsInvoice(chatId, plan, userId) {
    return api('sendInvoice', {
      chat_id: chatId,
      title: plan.name,
      description: plan.desc + ` (буст x${plan.multiplier})`,
      payload: JSON.stringify({ planId: plan.id, userId, ts: Date.now() }),
      provider_token: '',
      currency: 'XTR',
      prices: [{ label: plan.name, amount: Number(plan.stars) }]
    });
  }

  async function handleSuccessfulPayment(msg) {
    const chatId = msg.chat.id;
    const fromId = msg.from && msg.from.id;
    const pay = msg.successful_payment;
    if (!pay || pay.currency !== 'XTR') return;

    let planId = null;
    let itemId = null;
    try {
      const payload = JSON.parse(pay.invoice_payload || '{}');
      if (payload.planId) planId = payload.planId;
      if (payload.itemId) itemId = payload.itemId;
    } catch {}

    const stars = Number(pay.total_amount) || 0;
    const userId = 'tg_' + (fromId || '');

    // Shop item (consumable/boost)
    if (itemId) {
      const item = (cfg.shopItems || []).find(i => i.id === itemId);
      if (item && store.applyShopItem) {
        const res = store.applyShopItem(userId, itemId, stars);
        if (res && res.ok) {
          if (store.saveSoon) store.saveSoon();
          await sendWithKeyboard(chatId,
            `✅ Покупка получена! ${item.name}\nStars: ${stars}\nЭффект активирован.`,
            buildMainKeyboard(fromId)
          );
          return;
        }
      }
      await sendWithKeyboard(chatId, `⚠️ Оплата получена (${stars} Stars), но товар не удалось применить.`, buildMainKeyboard(fromId));
      return;
    }

    if (!planId) {
      if (stars >= 500) planId = 'vip3';
      else if (stars >= 200) planId = 'vip2';
      else if (stars >= 100) planId = 'vip1';
    }

    const plan = (cfg.vipPlans || []).find(p => p.id === planId);
    let activated = false;
    if (plan && store.activateVipFor) {
      activated = store.activateVipFor(userId, plan.id);
    }

    if (activated && plan) {
      await sendWithKeyboard(chatId,
        `✅ Оплата получена! ${plan.name} активирован.\nБуст монет: x${plan.multiplier}\nСрок: ${plan.days} дней\nStars: ${stars}`,
        buildMainKeyboard(fromId)
      );
      if (store.saveSoon) store.saveSoon();
    } else if (plan) {
      const vip = store.vipInfoOf && store.getUserById ? store.vipInfoOf(store.getUserById(userId)) : null;
      const msgText = vip && vip.active
        ? `✅ Оплата получена (${stars} Stars). У вас уже активен VIP (x${vip.multiplier}) до ${new Date(vip.until).toLocaleString('ru-RU')}.`
        : `⚠️ Оплата получена (${stars} Stars), но VIP не удалось активировать автоматически. Напишите админу.`;
      await sendWithKeyboard(chatId, msgText, buildMainKeyboard(fromId));
    } else {
      await sendWithKeyboard(chatId, `⚠️ Получена оплата ${stars} Stars, но тариф не распознан.`, buildMainKeyboard(fromId));
    }
  }

  async function handlePreCheckoutQuery(query) {
    try {
      await api('answerPreCheckoutQuery', { pre_checkout_query_id: query.id, ok: true });
    } catch (e) {
      console.warn('  [Бот] answerPreCheckoutQuery error:', e.message);
    }
  }

  async function handleCallbackQuery(query) {
    const data = query.data || '';
    const chatId = query.message && query.message.chat && query.message.chat.id;
    const from = query.from;
    try { await api('answerCallbackQuery', { callback_query_id: query.id }); } catch {}

    if (!chatId || !from) return;

    if (data === 'donate_menu') {
      const plans = cfg.vipPlans || [];
      const lines = ['⭐ VIP за Telegram Stars', '', 'Выберите тариф — бот пришлёт счёт на оплату Stars:', ''];
      for (const p of plans) lines.push(`• ${p.name}: ${p.stars} Stars, x${p.multiplier}, ${p.days} дней`);
      lines.push('', 'Оплата проходит внутри Telegram. Банковская карта не нужна.');
      const keyboard = {
        inline_keyboard: plans.map(p => ([{
          text: `⭐ ${p.name} — ${p.stars} Stars`,
          callback_data: `buy_${p.id}`
        }])).concat([[{ text: '◀️ Назад', callback_data: 'back_main' }]])
      };
      await sendWithKeyboard(chatId, lines.join('\n'), keyboard);
      return;
    }

    if (data === 'back_main') {
      await sendWithKeyboard(chatId, 'Главное меню:', buildMainKeyboard(from.id));
      return;
    }

    const m = data.match(/^buy_(vip[123])$/);
    if (m) {
      const plan = (cfg.vipPlans || []).find(p => p.id === m[1]);
      if (!plan) return;
      try {
        await sendStarsInvoice(chatId, plan, 'tg_' + from.id);
      } catch (e) {
        console.warn('  [Бот] Не удалось отправить invoice:', e.message);
        await sendWithKeyboard(chatId, 'Не удалось создать счёт Stars: ' + e.message + '\n\nПроверьте, что платежи Stars включены у бота в @BotFather (Bot Settings -> Payments -> Stars).', buildMainKeyboard(from.id));
      }
      return;
    }
  }

  async function handleMessage(msg) {
    if (!msg || !msg.from || msg.from.is_bot || !msg.chat) return;

    if (msg.successful_payment) {
      await handleSuccessfulPayment(msg);
      return;
    }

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
        `Это ${cfg.gameName} — мишка, которая любит зарабатывать монеты.`,
        '',
        'Что можно делать:',
        '• Тапать по мишке и получать монеты',
        '• Покупать улучшения — доход идёт каждую секунду, даже пока ты офлайн',
        `• Забрать ежедневный бонус (до ${cfg.dailyRewards[cfg.dailyRewards.length - 1]} монет)`,
        `• Приглашать друзей: тебе +${cfg.referralBonusCoins} и другу +${cfg.refereeBonusCoins}`,
        `• Купить VIP за Telegram Stars (буст монет)`,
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
      if (!refLink) {
        await sendWithKeyboard(chatId, 'Ссылка пока недоступна. Попробуйте позже.', buildMainKeyboard(from.id));
        return;
      }
      const shareText = encodeURIComponent(
        `Тапай вместе со мной в ${cfg.gameName}! ${cfg.gameEmoji} Заходи по моей ссылке — получишь +${cfg.refereeBonusCoins} монет бонусом.`
      );
      await sendWithKeyboard(
        chatId,
        `Приглашено друзей: ${user.refsCount || 0}\nНаграда за друга: +${cfg.referralBonusCoins} монет.\n\nТвоя ссылка:\n${refLink}\n\nНажми кнопку ниже, чтобы отправить её в чат друзьям:`,
        { inline_keyboard: [[{ text: `📣 Пригласить друзей (+${cfg.referralBonusCoins})`, url: `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${shareText}` }]] }
      );
      return;
    }

    if (cmd === '/donate' || cmd === '/vip') {
      const plans = cfg.vipPlans || [];
      const keyboard = {
        inline_keyboard: plans.map(p => ([{
          text: `⭐ ${p.name} — ${p.stars} Stars`,
          callback_data: `buy_${p.id}`
        }]))
      };
      await sendWithKeyboard(
        chatId,
        `⭐ VIP за Telegram Stars\n\nВыберите тариф. После нажатия бот пришлёт счёт на оплату Stars внутри Telegram:\n\n${plans.map(p => `• ${p.name}: ${p.stars} Stars, x${p.multiplier}, ${p.days} дней`).join('\n')}\n\nБанковская карта не нужна.`,
        keyboard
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
          allowed_updates: ['message', 'callback_query', 'pre_checkout_query']
        }, 35000);

        backoffMs = 2000;
        conflictWarned = false;
        for (const upd of updates) {
          offset = upd.update_id + 1;
          try {
            if (upd.pre_checkout_query) await handlePreCheckoutQuery(upd.pre_checkout_query);
            if (upd.callback_query) await handleCallbackQuery(upd.callback_query);
            if (upd.message) await handleMessage(upd.message);
          } catch (e) {
            console.warn('  [Бот] Ошибка обработки обновления:', e.message);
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
