// Сервер игры «ТапКапи»: отдаёт игру в браузер/Telegram, хранит балансы в базе (data/db.json),
// защищает от накрутки и проверяет подлинность игрока Telegram по цифровой подписи initData.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const gameConfig = require('./gameConfig');
const { createBotController, normalizeWebAppUrl } = require('./telegramBot');
const { createBackupClient } = require('./dbBackup');

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');

// ---------- Чтение настроек и токена ----------
function loadDotEnv() {
  try {
    const text = fs.readFileSync(path.join(ROOT_DIR, '.env'), 'utf8').replace(/^\uFEFF/, '');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    }
  } catch {}
}
loadDotEnv();

function getBotToken(override) {
  const isValid = s => typeof s === 'string' && /^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(s.trim()) && !/x{5,}/i.test(s);
  if (override && isValid(override)) return override.trim();
  if (process.env.TELEGRAM_BOT_TOKEN && isValid(process.env.TELEGRAM_BOT_TOKEN)) {
    return process.env.TELEGRAM_BOT_TOKEN.trim();
  }
  // Ищем токен в файле «ТОКЕН-БОТА.txt» — пользователю достаточно просто вставить его туда.
  for (const name of ['ТОКЕН-БОТА.txt', 'bot-token.txt']) {
    try {
      const content = fs.readFileSync(path.join(ROOT_DIR, name), 'utf8');
      const candidates = content.match(/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g) || [];
      const found = candidates.find(t => !/x{5,}/i.test(t));
      if (found) return found;
    } catch {}
  }
  return '';
}

// ---------- YooKassa (платёжный провайдер для VIP) ----------
function getYookassaCredentials() {
  if (process.env.YOOKASSA_SHOP_ID && process.env.YOOKASSA_SECRET_KEY) {
    return { shopId: process.env.YOOKASSA_SHOP_ID, secretKey: process.env.YOOKASSA_SECRET_KEY };
  }
  const candidates = [
    path.join(ROOT_DIR, 'deploy-secrets.json'),
    'C:\\Users\\vabim\\AppData\\Local\\tapcapy-secrets\\deploy-secrets.json'
  ];
  for (const p of candidates) {
    try {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (data && typeof data === 'object' && data.yookassaShopId && data.yookassaSecretKey) {
        return { shopId: data.yookassaShopId, secretKey: data.yookassaSecretKey };
      }
    } catch {}
  }
  return null;
}

async function yookassaRequest(method, urlPath, { body, idemKey, fetchImpl } = {}) {
  const creds = getYookassaCredentials();
  if (!creds) throw new Error('YooKassa не настроен (нет shopId/secretKey)');
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw new Error('fetch недоступен в этой среде');
  const url = 'https://api.yookassa.ru/v3' + urlPath;
  const headers = { 'Content-Type': 'application/json' };
  if (idemKey) headers['Idempotency-Key'] = idemKey;
  headers['Authorization'] = 'Basic ' + Buffer.from(creds.shopId + ':' + creds.secretKey).toString('base64');
  const res = await doFetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error('YooKassa HTTP ' + res.status);
  if (res.status === 204) return null;
  return res.json();
}

async function createVipPayment(plan, returnUrl, fetchImpl) {
  const idemKey = 'vip-' + crypto.randomUUID();
  const data = {
    amount: { value: String(plan.price), currency: plan.currency || 'RUB' },
    capture: true,
    confirmation: { type: 'redirect', return_url: returnUrl },
    description: 'VIP: ' + plan.name
  };
  return yookassaRequest('POST', '/payments', { body: data, idemKey, fetchImpl });
}

async function getVipPayment(paymentId, fetchImpl) {
  return yookassaRequest('GET', '/payments/' + encodeURIComponent(paymentId), { fetchImpl });
}

// VIP-буст: коэффициент заработка монет (применяется к начислениям за тапы и пассивный доход, пока VIP активен)
function vipMultiplierOf(user, now = Date.now()) {
  if (!user || !user.vip || typeof user.vip.until !== 'number' || now >= user.vip.until) return 1;
  return typeof user.vip.multiplier === 'number' && user.vip.multiplier > 0 ? user.vip.multiplier : 1;
}

function vipInfoOf(user, now = Date.now()) {
  if (!user || !user.vip || typeof user.vip.until !== 'number' || now >= user.vip.until) {
    return { active: false, multiplier: 1, planId: null, until: null, purchasedAt: null };
  }
  return {
    active: true,
    multiplier: typeof user.vip.multiplier === 'number' && user.vip.multiplier > 0 ? user.vip.multiplier : 1,
    planId: user.vip.planId || null,
    until: user.vip.until,
    purchasedAt: user.vip.purchasedAt || null
  };
}

// ---------- Проверка подписи Telegram WebApp initData ----------
function verifyInitData(initData, botToken, maxAgeSec = 86400) {
  if (!initData || typeof initData !== 'string' || !botToken) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
    params.delete('hash');

    const keys = Array.from(params.keys()).sort();
    const dataCheckString = keys.map(k => `${k}=${params.get(k)}`).join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const calcHex = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');

    const a = Buffer.from(hash.toLowerCase(), 'hex');
    const b = Buffer.from(calcHex, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const authDate = Number(params.get('auth_date'));
    if (!Number.isFinite(authDate)) return null;
    const nowSec = Date.now() / 1000;
    if (nowSec - authDate > maxAgeSec || authDate > nowSec + 300) return null;

    const userJson = params.get('user');
    if (!userJson) return null;
    const tgUser = JSON.parse(userJson);
    if (!tgUser || typeof tgUser.id !== 'number') return null;

    const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ').trim()
      || (tgUser.username ? '@' + tgUser.username : 'Игрок ' + tgUser.id);
    return { userId: 'tg_' + tgUser.id, name: name.slice(0, 40), isTelegram: true };
  } catch {
    return null;
  }
}

// ---------- Форматирование и расчёты ----------
function todayStr(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function levelOf(user, id) {
  return (user.levels && user.levels[id]) || 0;
}

function upgradeCost(upgrade, level) {
  return Math.floor(upgrade.baseCost * Math.pow(upgrade.costMult, level));
}

function getStats(user) {
  let tapPower = gameConfig.baseTapPower;
  let passivePerSec = 0;
  let maxEnergy = gameConfig.baseMaxEnergy;
  let energyRegen = gameConfig.baseEnergyRegen;

  for (const u of gameConfig.upgrades) {
    const lv = levelOf(user, u.id);
    if (!lv) continue;
    if (u.kind === 'tap') tapPower += u.power * lv;
    else if (u.kind === 'pps') passivePerSec += u.power * lv;
    else if (u.kind === 'maxEnergy') maxEnergy += u.power * lv;
    else if (u.kind === 'regen') energyRegen += u.power * lv;
  }
  // VIP-буст: пока активен VIP, коэффициент заработка монет применяется ко всем начислениям
  // (монеты за тапы и пассивный доход масштабируются на коэффициент VIP).
  const vipMult = vipMultiplierOf(user);
  tapPower = tapPower * vipMult;
  passivePerSec = passivePerSec * vipMult;
  return { tapPower, passivePerSec, maxEnergy, energyRegen };
}

function sanitizeDisplayName(name) {
  return String(name || 'Игрок').replace(/[\u0000-\u001F<>]/g, '').trim().slice(0, 40) || 'Игрок';
}

// ---------- Запуск сервера ----------
function startServer(options = {}) {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  let users = Object.create(null);
  try {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (raw && raw.users && typeof raw.users === 'object') {
      for (const [k, v] of Object.entries(raw.users)) {
        if (v && typeof v === 'object') users[k] = v;
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') {
      try {
        fs.copyFileSync(DB_FILE, DB_FILE + '.broken-' + Date.now());
      } catch {}
      console.warn('Внимание: файл базы был повреждён, старая копия сохранена рядом.');
    }
  }

  const botToken = getBotToken(options.botToken);
  const explicitAllowDev = options.allowDevAuth ?? process.env.ALLOW_DEV_AUTH;
  // Локальная игра без токена — по умолчанию разрешаем вход из браузера для теста.
  // Когда задан боевой токен бота, вход из браузера по умолчанию закрыт (защита от накрутки).
  const allowDevAuth = explicitAllowDev !== undefined
    ? (explicitAllowDev === true || explicitAllowDev === 'true')
    : !botToken;

  let lastSavedAt = Date.now();
  try { lastSavedAt = Number(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')).savedAt) || lastSavedAt; } catch {}

  let dirty = false;
  function saveNow() {
    if (!dirty) return;
    try {
      lastSavedAt = Date.now();
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ users, savedAt: lastSavedAt }), 'utf8');
      fs.renameSync(tmp, DB_FILE);
      dirty = false;
    } catch (e) {
      console.error('Ошибка сохранения базы:', e.message);
    }
  }
  function saveSoon() { dirty = true; }

  const saveTimer = setInterval(saveNow, 5000);
  saveTimer.unref();

  const offsetFile = path.join(DATA_DIR, 'bot-offset.json');
  const pendingRefBonuses = { };

  // ---------- VIP: покупка услуг за деньги (YooKassa) ----------
  // Платежи, созданные, но ещё не оплаченные: paymentId -> { userId, planId, createdAt }
  const pendingVipPayments = new Map();

  function activateVipFor(userId, planId) {
    const user = users[userId];
    if (!user) return false;
    const plan = gameConfig.vipPlans.find(p => p.id === planId);
    if (!plan) return false;
    if (user.vip && typeof user.vip.until === 'number' && user.vip.until > Date.now()) return false;
    const now = Date.now();
    user.vip = {
      planId,
      multiplier: plan.multiplier,
      days: plan.days,
      until: now + plan.days * 24 * 60 * 60 * 1000,
      purchasedAt: now
    };
    dirty = true;
    return true;
  }

  function findPendingVipPaymentFor(userId) {
    for (const info of pendingVipPayments.values()) if (info.userId === userId) return info;
    return null;
  }

  // Раз в 5 сек проверяем статус платежей YooKassa; после успешной оплаты активируем VIP.
  const vipPollTimer = setInterval(() => {
    if (pendingVipPayments.size === 0) return;
    const now = Date.now();
    for (const [pid, info] of Array.from(pendingVipPayments.entries())) {
      if (now - (info.createdAt || now) > 24 * 60 * 60 * 1000) {
        pendingVipPayments.delete(pid);
        continue;
      }
      getVipPayment(pid, options.yookassaFetchImpl)
        .then(pay => {
          if (!pay) return;
          if (pay.status === 'succeeded') {
            pendingVipPayments.delete(pid);
            if (activateVipFor(info.userId, info.planId)) {
              console.log('  [VIP] ' + info.userId + ' активирован тариф ' + info.planId);
            } else {
              console.log('  [VIP] Оплата пришла, но VIP уже был активен или пользователь отсутствует: ' + info.userId);
            }
          } else if (pay.status === 'canceled') {
            pendingVipPayments.delete(pid);
          }
        })
        .catch(() => {});
    }
  }, 5000);
  vipPollTimer.unref();

  function createUserBase(id, name, isTelegram, now) {
    const maxE = gameConfig.baseMaxEnergy;
    const u = {
      id,
      name: sanitizeDisplayName(name),
      isTelegram: !!isTelegram,
      coins: gameConfig.startCoins || 0,
      totalEarned: gameConfig.startCoins || 0,
      fracPassive: 0,
      levels: {},
      energy: maxE,
      lastTickAt: now,
      lastDailyDate: '',
      dailyStreak: 0,
      referredBy: null,
      refsCount: 0,
      createdAt: now
    };
    users[id] = u;
    dirty = true;
    return u;
  }

  function tickUser(user, now = Date.now()) {
    const stats = getStats(user);
    const last = Number.isFinite(user.lastTickAt) ? user.lastTickAt : now;
    const elapsedSec = Math.max(0, (now - last) / 1000);
    const passiveSec = Math.min(elapsedSec, gameConfig.offlineCapSeconds);

    const rawPassive = (user.fracPassive || 0) + passiveSec * stats.passivePerSec;
    const whole = Math.floor(rawPassive + 1e-9);
    user.fracPassive = rawPassive - whole;
    if (whole > 0) {
      user.coins += whole;
      user.totalEarned += whole;
      dirty = true;
    }

    user.energy = Math.min(stats.maxEnergy, (user.energy ?? stats.maxEnergy) + elapsedSec * stats.energyRegen);
    user.lastTickAt = now;

    // Показываем окно «С возвращением», только если человек отсутствовал от минуты и больше.
    const offlineCoins = elapsedSec >= 60 ? whole : 0;
    return { offlineCoins, elapsedSec, stats };
  }

  function ensureTelegramUser(from) {
    const id = 'tg_' + from.id;
    let u = users[id];
    if (!u) {
      const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? '@' + from.username : 'Игрок ' + from.id);
      u = createUserBase(id, name, true, Date.now());
    } else if (from.first_name) {
      u.name = sanitizeDisplayName([from.first_name, from.last_name].filter(Boolean).join(' '));
    }
    return u;
  }

  // refCode бывает видов: "ref_12345" (из бота), "tg_12345", "dev_abc..." (тестовая ссылка)
  function resolveReferrerId(refCode) {
    if (!refCode || typeof refCode !== 'string') return null;
    const clean = refCode.trim().slice(0, 64);
    if (/^ref_\d{5,20}$/.test(clean)) return 'tg_' + clean.slice(4);
    if (/^(tg_\d{5,20}|dev_[A-Za-z0-9_-]{6,64})$/.test(clean)) return clean;
    return null;
  }

  function applyReferral(referee, refCode, now = Date.now()) {
    const referrerId = resolveReferrerId(refCode);
    if (!referrerId) return false;
    if (referee.referredBy) return false;
    if (referrerId === referee.id) return false;
    // Реферал засчитывается новичкам или тем, кто совсем недавно впервые нажал /start у бота.
    if (now - referee.createdAt > 24 * 3600 * 1000) return false;
    const referrer = users[referrerId];
    if (!referrer) return false;
    if ((referrer.refsCount || 0) >= gameConfig.maxReferralRewards) return false;

    referee.referredBy = referrerId;
    referee.coins += gameConfig.refereeBonusCoins;
    referee.totalEarned += gameConfig.refereeBonusCoins;

    tickUser(referrer, now);
    referrer.coins += gameConfig.referralBonusCoins;
    referrer.totalEarned += gameConfig.referralBonusCoins;
    referrer.refsCount = (referrer.refsCount || 0) + 1;

    dirty = true;
    return true;
  }

  const envPublicUrl = () => {
    const fromEnv = normalizeWebAppUrl(process.env.PUBLIC_URL || '') || normalizeWebAppUrl(process.env.RENDER_EXTERNAL_URL || '');
    if (fromEnv) return fromEnv;
    try { return normalizeWebAppUrl(fs.readFileSync(path.join(ROOT_DIR, 'PUBLIC-URL.txt'), 'utf8')); } catch { return ''; }
  };
  const rawGetPublicUrl = options.getPublicUrl || envPublicUrl;
  const getPublicUrl = () => normalizeWebAppUrl(rawGetPublicUrl());

  const botController = botToken
    ? createBotController({
        token: botToken,
        gameConfig,
        store: { ensureTelegramUser, applyReferral, saveSoon },
        getPublicUrl,
        fsPath: { offsetFile },
        fs,
        fetchImpl: options.telegramFetchImpl || null
      })
    : null;

  function getRefLinkFor(user, port) {
    if (user.isTelegram && user.id.startsWith('tg_') && botController) {
      const uname = botController.getBotUsername();
      if (uname) return `https://t.me/${uname}?start=ref_${user.id.slice(3)}`;
    }
    const base = getPublicUrl() || `http://localhost:${port}`;
    return `${base}/?ref=${encodeURIComponent(user.id)}`;
  }

  function buildPublicState(user, now = Date.now(), offlineCoins = 0) {
    const s = getStats(user);
    const today = todayStr(now);
    const claimedToday = user.lastDailyDate === today;
    const streakForToday = claimedToday
      ? Math.max(1, user.dailyStreak || 1)
      : (user.lastDailyDate === todayStr(now - 86400000) ? Math.min(7, (user.dailyStreak || 0) + 1) : 1);

    return {
      ok: true,
      serverTime: now,
      userId: user.id,
      name: user.name,
      isTelegram: !!user.isTelegram,
      coins: Math.floor(user.coins),
      totalEarned: Math.floor(user.totalEarned),
      energy: Math.floor(user.energy),
      tapPower: s.tapPower,
      passivePerSec: s.passivePerSec,
      maxEnergy: s.maxEnergy,
      energyRegen: s.energyRegen,
      upgrades: gameConfig.upgrades.map(u => {
        const lv = levelOf(user, u.id);
        return {
          id: u.id, name: u.name, desc: u.desc, icon: u.icon, kind: u.kind,
          power: u.power, level: lv, cost: upgradeCost(u, lv)
        };
      }),
      daily: {
        rewards: gameConfig.dailyRewards,
        claimedToday,
        currentDayIndex: (streakForToday - 1) % gameConfig.dailyRewards.length,
        streak: user.dailyStreak || 0
      },
      refs: {
        count: user.refsCount || 0,
        bonus: gameConfig.referralBonusCoins,
        refereeBonus: gameConfig.refereeBonusCoins,
        link: getRefLinkFor(user, currentPort)
      },
      config: {
        gameName: gameConfig.gameName,
        gameEmoji: gameConfig.gameEmoji,
        currencyName: gameConfig.currencyName
      },
      vip: vipInfoOf(user, now),
      vipPlans: (gameConfig.vipPlans || []).map(p => ({
        id: p.id, name: p.name, desc: p.desc, price: p.price, currency: p.currency || 'RUB', days: p.days, multiplier: p.multiplier
      })),
      allowDevAuth,
      offlineEarned: offlineCoins || 0
    };
  }

  // Авторизация запроса: возвращает { user, created, error, status }
  function authenticate(payload, now = Date.now()) {
    if (!payload || typeof payload !== 'object') {
      return { status: 400, error: 'Некорректный запрос' };
    }
    if (typeof payload.initData === 'string' && payload.initData.length > 0) {
      const verified = verifyInitData(payload.initData, botToken);
      if (!verified) {
        return { status: 401, error: 'Не удалось подтвердить вход через Telegram. Откройте игру заново кнопкой «Играть» в боте.' };
      }
      let u = users[verified.userId];
      const created = !u;
      if (!u) u = createUserBase(verified.userId, verified.name, true, now);
      else if (verified.name) u.name = sanitizeDisplayName(verified.name);
      return { user: u, created };
    }

    if (allowDevAuth && typeof payload.devId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(payload.devId)) {
      const id = 'dev_' + payload.devId;
      let u = users[id];
      const created = !u;
      if (!u) u = createUserBase(id, 'Капибара ' + payload.devId.slice(0, 4).toUpperCase(), false, now);
      return { user: u, created };
    }

    return { status: 401, error: 'Нужно войти через бота Telegram (или включить тестовый режим локально).' };
  }

  // Простая защита API от частого спама запросами с одного IP
  const ipBuckets = new Map();
  function rateLimitOk(ip) {
    const now = Date.now();
    const windowMs = 10000;
    const maxReq = 150; // 15 запросов в секунду на IP — с большим запасом для игры
    let b = ipBuckets.get(ip);
    if (!b || now - b.start > windowMs) {
      b = { start: now, count: 0 };
      ipBuckets.set(ip, b);
    }
    b.count++;
    if (ipBuckets.size > 10000) {
      for (const [k, v] of ipBuckets) if (now - v.start > windowMs) ipBuckets.delete(k);
    }
    return b.count <= maxReq;
  }

  function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(body);
  }

  function readJsonBody(req, limit = 65536) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', c => {
        size += c.length;
        if (size > limit) {
          reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (size === 0) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(Object.assign(new Error('Неверный JSON'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon'
  };

  function serveStatic(req, res, pathname) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400); res.end('Bad request'); return;
    }
    if (decoded === '/') decoded = '/index.html';
    const filePath = path.resolve(PUBLIC_DIR, '.' + decoded);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Страница не найдена');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': mimeTypes[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      fs.createReadStream(filePath).pipe(res);
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      const ip = req.socket.remoteAddress || 'unknown';
      if (!rateLimitOk(ip)) return sendJson(res, 429, { ok: false, error: 'Слишком много запросов. Подождите немного.' });

      try {
        if (pathname === '/api/health') {
          return sendJson(res, 200, { ok: true, users: Object.keys(users).length, botConnected: !!botToken });
        }
        if (req.method !== 'POST') {
          return sendJson(res, 405, { ok: false, error: 'Метод не поддерживается' });
        }

        const body = await readJsonBody(req);
        const now = Date.now();

        if (pathname === '/api/init') {
          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          if (body.refCode) applyReferral(auth.user, body.refCode, now);
          const { offlineCoins } = tickUser(auth.user, now);
          dirty = true;
          return sendJson(res, 200, buildPublicState(auth.user, now, offlineCoins));
        }

        if (pathname === '/api/sync') {
          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          const user = auth.user;
          const { elapsedSec, stats } = tickUser(user, now);

          let requestedTaps = Number.isFinite(body.taps) ? Math.floor(body.taps) : 0;
          if (requestedTaps < 0) requestedTaps = 0;
          if (requestedTaps > gameConfig.maxBatchTaps) requestedTaps = gameConfig.maxBatchTaps;

          // Энергия — главный ограничитель частоты тапов; мягкий потолок защищает от макросов,
          // но не режет честные быстрые серии игрока (запас 200 тапов на серию).
          const byRate = Math.floor(elapsedSec * gameConfig.maxTapsPerSecond) + 200;
          const byEnergy = Math.floor(user.energy);
          const actualTaps = Math.max(0, Math.min(requestedTaps, byRate, byEnergy));

          if (actualTaps > 0) {
            user.energy = Math.max(0, user.energy - actualTaps);
            const gain = actualTaps * stats.tapPower;
            user.coins += gain;
            user.totalEarned += gain;
          }
          dirty = true;
          return sendJson(res, 200, buildPublicState(user, now, 0));
        }

        if (pathname === '/api/upgrade') {
          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          tickUser(auth.user, now);
          const upg = gameConfig.upgrades.find(u => u.id === body.upgradeId);
          if (!upg) {
            return sendJson(res, 400, { ok: false, error: 'Такого улучшения нет', state: buildPublicState(auth.user, now) });
          }
          const lv = levelOf(auth.user, upg.id);
          const cost = upgradeCost(upg, lv);
          if (auth.user.coins < cost) {
            return sendJson(res, 400, { ok: false, error: 'Не хватает монет', state: buildPublicState(auth.user, now) });
          }
          auth.user.coins -= cost;
          auth.user.levels = auth.user.levels || {};
          auth.user.levels[upg.id] = lv + 1;
          dirty = true;
          return sendJson(res, 200, buildPublicState(auth.user, now));
        }

        if (pathname === '/api/daily') {
          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          tickUser(auth.user, now);
          const today = todayStr(now);
          if (auth.user.lastDailyDate === today) {
            return sendJson(res, 400, { ok: false, error: 'Награда за сегодня уже получена. Приходите завтра!', state: buildPublicState(auth.user, now) });
          }
          const yesterday = todayStr(now - 86400000);
          const nextStreak = auth.user.lastDailyDate === yesterday ? (auth.user.dailyStreak || 0) + 1 : 1;
          const cappedStreak = Math.min(7, nextStreak);
          const reward = gameConfig.dailyRewards[(cappedStreak - 1) % gameConfig.dailyRewards.length];

          auth.user.lastDailyDate = today;
          auth.user.dailyStreak = nextStreak;
          auth.user.coins += reward;
          auth.user.totalEarned += reward;
          dirty = true;
          return sendJson(res, 200, Object.assign(buildPublicState(auth.user, now), { claimedDaily: reward }));
        }

        if (pathname === '/api/leaderboard') {
          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          // Обновляем пассивный доход текущего игрока, остальных считаем лениво по lastTickAt
          tickUser(auth.user, now);
          const nowTs = Date.now();
          const effectiveTotal = u => {
            if (u.id === auth.user.id) return Math.floor(u.totalEarned);
            const s = getStats(u);
            const sec = Math.min(gameConfig.offlineCapSeconds, Math.max(0, (nowTs - u.lastTickAt) / 1000));
            return Math.floor(u.totalEarned + sec * s.passivePerSec);
          };
          const sorted = Object.values(users)
            .map(u => ({ id: u.id, name: u.name, score: effectiveTotal(u) }))
            .sort((a, b) => b.score - a.score);
          const top = sorted.slice(0, 20).map((entry, idx) => ({
            rank: idx + 1,
            name: entry.name,
            score: entry.score,
            you: entry.id === auth.user.id
          }));
          const myIdx = sorted.findIndex(e => e.id === auth.user.id);
          dirty = true;
          return sendJson(res, 200, {
            ok: true,
            top,
            you: {
              rank: myIdx >= 0 ? myIdx + 1 : 0,
              totalPlayers: sorted.length,
              score: myIdx >= 0 ? sorted[myIdx].score : 0
            }
          });
        }

        if (pathname === '/api/donate') {
          const auth = authenticate(body);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          if (findPendingVipPaymentFor(auth.user.id)) {
            return sendJson(res, 409, { ok: false, error: 'Уже есть ожидающий оплата платёж для этого аккаунта', state: buildPublicState(auth.user, now) });
          }
          if (vipInfoOf(auth.user, now).active) {
            return sendJson(res, 400, { ok: false, error: 'У вас уже есть активный VIP', state: buildPublicState(auth.user, now) });
          }
          const planId = typeof body.planId === 'string' ? body.planId : null;
          const plan = (gameConfig.vipPlans || []).find(p => p.id === planId);
          if (!plan) {
            return sendJson(res, 400, { ok: false, error: 'Неизвестный тариф VIP', state: buildPublicState(auth.user, now) });
          }
          if (!getYookassaCredentials()) {
            return sendJson(res, 503, { ok: false, error: 'Платёжный провайдер YooKassa не настроен. Задайте переменные YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY или добавьте yookassaShopId/yookassaSecretKey в deploy-secrets.json.', state: buildPublicState(auth.user, now) });
          }
          const returnUrl = getPublicUrl() || 'http://localhost:3000';
          try {
            const pay = await createVipPayment(plan, returnUrl, options.yookassaFetchImpl);
            if (!pay || !pay.id || !pay.confirmation || !pay.confirmation.confirmation_url) {
              throw new Error('Не удалось получить платёж');
            }
            pendingVipPayments.set(pay.id, { userId: auth.user.id, planId: plan.id, createdAt: Date.now() });
            return sendJson(res, 200, {
              ok: true,
              status: 'awaiting_payment',
              checkoutUrl: pay.confirmation.confirmation_url,
              plan: { id: plan.id, name: plan.name, price: plan.price, currency: plan.currency || 'RUB', days: plan.days, multiplier: plan.multiplier },
              vip: vipInfoOf(auth.user, now)
            });
          } catch (e) {
            return sendJson(res, 502, { ok: false, error: 'Ошибка создания платежа в YooKassa: ' + e.message, state: buildPublicState(auth.user, now) });
          }
        }

        return sendJson(res, 404, { ok: false, error: 'Неизвестный адрес API' });
      } catch (err) {
        return sendJson(res, err.status || 500, { ok: false, error: err.status ? err.message : 'Ошибка сервера' });
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405); res.end(); return;
    }
    serveStatic(req, res, pathname);
  });

  const requestedPort = options.port ?? Number(process.env.PORT || 3000);
  let currentPort = requestedPort;

  server.on('listening', () => {
    currentPort = server.address().port;
  });
  server.on('error', err => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`Порт ${requestedPort} уже занят другой программой.`);
      console.error('Если игра уже открыта — просто зайдите на http://localhost:' + requestedPort);
    } else {
      console.error('Ошибка сервера:', err.message);
    }
  });

  server.listen(requestedPort, () => {
    currentPort = server.address().port;
    console.log('');
    console.log('==============================================================');
    console.log(`  ${gameConfig.gameEmoji}  ${gameConfig.gameName} — сервер запущен!`);
    console.log(`  Откройте в браузере:  http://localhost:${currentPort}`);
    console.log('==============================================================');
    if (botController) {
      console.log('  Бот Telegram: токен найден.');
      console.log('  Тестовый вход с компьютера (без Telegram): ' + (allowDevAuth ? 'ВКЛЮЧЁН' : 'выключен (безопасно)'));
    } else {
      console.log('  Бот Telegram пока не подключён (это нормально для игры в браузере).');
    }
    console.log('  Чтобы остановить сервер — закройте окно или нажмите Ctrl+C.');
    console.log('==============================================================\n');
  });

  // Авто-запуск бота при обычном запуске `node server.js` с найденным токеном
  if (botController && options.autoStartBot !== false) {
    botController.setupBotProfile()
      .then(info => {
        console.log(`  [Бот] Профиль настроен автоматически: @${info.botUsername}`);
        const pub = getPublicUrl();
        if (pub) console.log(`  [Бот] Ссылка для игры: https://t.me/${info.botUsername}`);
        else console.log('  [Бот] Бот отвечает на команды. Кнопка «Играть» появится, когда в файле PUBLIC-URL.txt будет указан https-адрес хостинга.');
      })
      .catch(e => {
        console.warn('  [Бот] Не удалось настроить профиль бота:', e.message);
        if (e.errorCode === 401) {
          console.warn('  [Бот] Проверьте правильность токена в файле «ТОКЕН-БОТА.txt».');
          return;
        }
      });
    botController.startPolling();
  }

  // На хостинге Render (бесплатный тариф) не даём инстансу уснуть от простоя 15 минут:
  // раз в 4 минуты делаем маленький запрос к своему публичному адресу (проходит через балансировщик Render как входящий HTTP-трафик).
  let keepAwakeTimer = null;
  const renderExternalUrl = normalizeWebAppUrl(process.env.RENDER_EXTERNAL_URL || '');
  if (renderExternalUrl && !/^(0|false|off|no)$/i.test(String(process.env.KEEP_AWAKE || ''))) {
    keepAwakeTimer = setInterval(() => {
      fetch(renderExternalUrl + '/api/health').catch(() => {});
    }, 4 * 60 * 1000);
    keepAwakeTimer.unref();
  }

  // Автоматическое резервное копирование базы в приватный GitHub-репозиторий (если настроены переменные BACKUP_*).
  let backupLoop = null;
  let backupFlushFn = null;
  function attachBackup(backupClient) {
    if (!backupClient || !backupClient.enabled) return;
    backupLoop = backupClient.startAutoBackup({
      getJson: () => {
        saveNow();
        return JSON.stringify({ users, savedAt: lastSavedAt });
      }
    });
    backupFlushFn = async () => {
      saveNow();
      await backupClient.uploadJson(JSON.stringify({ users, savedAt: lastSavedAt }), false);
    };
  }

  async function close() {
    if (close._inflight) return close._inflight;
    close._inflight = (async () => {
      if (botController) botController.stop();
      clearInterval(saveTimer);
      if (keepAwakeTimer) clearInterval(keepAwakeTimer);
      if (backupLoop) backupLoop.stop();
      saveNow();
      if (backupFlushFn) {
        try {
          await Promise.race([
            backupFlushFn(),
            new Promise(r => setTimeout(r, 10000))
          ]);
        } catch (e) { console.warn('Ошибка финального бэкапа:', e.message); }
      }
      await new Promise(resolve => server.close(() => resolve()));
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    })();
    return close._inflight;
  }

  function onSignal() {
    console.log('\nСохраняю базу и останавливаю сервер...');
    close().finally(() => process.exit(0));
  }
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  return {
    server,
    close,
    saveNow,
    attachBackup,
    getBotController: () => botController,
    getPort: () => currentPort,
    _test: { verifyInitData, users: () => users, tickUser, applyReferral }
  };
}

async function startStandalone() {
  const backup = createBackupClient();
  if (backup.enabled) {
    await backup.restoreToFile(DB_FILE);
  }
  const app = startServer();
  if (backup.enabled) app.attachBackup(backup);
  return app;
}

if (require.main === module) {
  startStandalone().catch(err => {
    console.error('Ошибка запуска сервера:', err.message);
    process.exit(1);
  });
}

module.exports = { startServer, verifyInitData, getBotToken, startStandalone };
