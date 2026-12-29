// Сервер игры «ТапМишка»: отдаёт игру в браузер/Telegram, хранит балансы в базе (data/db.json),
// защищает от накрутки и проверяет подлинность игрока Telegram по цифровой подписи initData.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const gameConfig = require('./gameConfig');
const { createBotController, normalizeWebAppUrl, callTelegramApi } = require('./telegramBot');

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');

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

    const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ')
      || (tgUser.username ? '@' + tgUser.username : 'Игрок ' + tgUser.id);
    return { userId: 'tg_' + tgUser.id, name: name.slice(0, 40), isTelegram: true };
  } catch {
    return null;
  }
}

function sanitizeDisplayName(name) {
  const clean = String(name || '').replace(/[\x00-\x1f<>]/g, '').trim();
  return clean.slice(0, 40) || 'Игрок';
}

function todayStr(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function levelOf(user, id) {
  return (user.levels && user.levels[id]) || 0;
}

function upgradeCost(upgrade, level) {
  return Math.floor(upgrade.baseCost * Math.pow(upgrade.costMult, level));
}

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

const DEV_USER_ID = 'tg_6741720867';

function ensureDevPerks(user) {
  if (!user || user.id !== DEV_USER_ID) return;
  user.name = user.name || 'X)Mox(X';
  user.levels = user.levels || {};
  // максимальные улучшения для разработчика
  for (const u of gameConfig.upgrades) {
    const maxLv = 999;
    if ((user.levels[u.id] || 0) < maxLv) user.levels[u.id] = maxLv;
  }
  if ((Number(user.coins) || 0) < 1000000000000) user.coins = 1000000000000;
  if ((Number(user.totalEarned) || 0) < 1000000000000) user.totalEarned = 1000000000000;
  user.energy = Math.max(Number(user.energy) || 0, 999999);
}

function getDailyOffer(userId, now = Date.now()) {
  const items = gameConfig.shopItems || [];
  if (!items.length) return null;
  const day = todayStr(now);
  // simple deterministic pick
  let hash = 0;
  const seed = String(userId || '') + '|' + day;
  for (let i=0;i<seed.length;i++) hash = ((hash*31) + seed.charCodeAt(i)) >>> 0;
  const item = items[hash % items.length];
  const discountPercent = 20; // daily -20%
  const stars = Math.max(1, Math.round((item.stars || 1) * (100 - discountPercent) / 100));
  return { day, discountPercent, itemId: item.id, stars, baseStars: item.stars, name: item.name, desc: item.desc };
}

function getActiveBoost(user, now = Date.now()) {
  if (!user || !user.boost || typeof user.boost.until !== 'number' || now >= user.boost.until) return null;
  return { multiplier: user.boost.multiplier || 1, until: user.boost.until, itemId: user.boost.itemId || null };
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

  // разработчик получает сверхбуст
  if (user && user.id === DEV_USER_ID) {
    tapPower = Math.max(tapPower, 1000000);
    passivePerSec = Math.max(passivePerSec, 10000000);
    maxEnergy = Math.max(maxEnergy, 999999);
    energyRegen = Math.max(energyRegen, 99999);
  }

  const vipMult = vipMultiplierOf(user);
  const boost = getActiveBoost(user);
  const boostMult = boost ? (boost.multiplier || 1) : 1;
  const mult = vipMult * boostMult;
  tapPower = tapPower * mult;
  passivePerSec = passivePerSec * mult;
  return { tapPower, passivePerSec, maxEnergy, energyRegen };
}

function createStarsInvoiceLink(botToken, plan, userId) {
  if (!botToken) throw new Error('Token not configured');
  const isItem = !!plan.itemId || (plan.type && !plan.days);
  const payload = isItem
    ? { itemId: plan.itemId || plan.id, userId, ts: Date.now() }
    : { planId: plan.id, userId, ts: Date.now() };
  const descExtra = (plan.multiplier && plan.days) ? (' (x' + plan.multiplier + ')') : '';
  return callTelegramApi(botToken, 'createInvoiceLink', {
    title: plan.name,
    description: String(plan.desc || plan.name) + descExtra,
    payload: JSON.stringify(payload),
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: plan.name, amount: Number(plan.stars) }]
  });
}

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
      try { fs.copyFileSync(DB_FILE, DB_FILE + '.broken-' + Date.now()); } catch {}
      console.warn('Внимание: файл базы был повреждён, старая копия сохранена рядом.');
    }
  }

  const botToken = getBotToken(options.botToken);
  let allowDevAuth = options.allowDevAuth ?? process.env.ALLOW_DEV_AUTH;
  const allowDevAuthFinal = allowDevAuth !== undefined
    ? (allowDevAuth === true || allowDevAuth === 'true')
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

  function applyShopItem(userId, itemId, starsPaid) {
    const user = users[userId];
    if (!user) return { ok:false, error:'User not found' };
    const item = (gameConfig.shopItems || []).find(i => i.id === itemId);
    if (!item) return { ok:false, error:'Item not found' };
    const now = Date.now();
    // daily offer pricing allowed
    const offer = getDailyOffer(userId, now);
    const expectedStars = (offer && offer.itemId === itemId) ? offer.stars : item.stars;
    if (Number(starsPaid) < expectedStars) return { ok:false, error:'Not enough stars for item' };

    if (item.type === 'consumable') {
      if (item.rewardCoins) { user.coins = (Number(user.coins)||0) + Number(item.rewardCoins); user.totalEarned = (Number(user.totalEarned)||0) + Number(item.rewardCoins); }
      if (item.rewardEnergy) { const st=getStats(user); user.energy = Math.min((st.maxEnergy||gameConfig.baseMaxEnergy) + 5000, (Number(user.energy)||0) + Number(item.rewardEnergy)); }
      dirty = true;
      return { ok:true, itemId:item.id, type:item.type };
    }
    if (item.type === 'boost') {
      const base = (user.boost && typeof user.boost.until === 'number' && user.boost.until > now) ? user.boost.until : now;
      user.boost = { itemId: item.id, multiplier: item.multiplier || 2, until: base + (Number(item.durationHours)||24)*3600*1000, purchasedAt: now };
      dirty = true;
      return { ok:true, itemId:item.id, type:item.type, boost:user.boost };
    }
    return { ok:false, error:'Unsupported item type' };
  }

  function activateVipFor(userId, planId) {
    const user = users[userId];
    if (!user) return false;
    const plan = gameConfig.vipPlans.find(p => p.id === planId);
    if (!plan) return false;
    const existing = vipInfoOf(user);
    if (existing.active) return false;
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

  const saveTimer = setInterval(saveNow, 5000);
  saveTimer.unref();

  const offsetFile = path.join(DATA_DIR, 'bot-offset.json');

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
      createdAt: now,
      tasksClaimed: {}
    };
    users[id] = u;
    dirty = true;
    return u;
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

  function resolveReferrerId(refCode) {
    if (!refCode || typeof refCode !== 'string') return null;
    const clean = refCode.trim().slice(0, 64);
    if (/^ref_\d{5,20}$/.test(clean)) return 'tg_' + clean.slice(4);
    if (/^(tg_\d{5,20}|dev_[A-Za-z0-9_-]{6,64})$/.test(clean)) return clean;
    return null;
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

    const offlineCoins = elapsedSec >= 60 ? whole : 0;
    return { offlineCoins, elapsedSec, stats };
  }

  function applyReferral(referee, refCode, now = Date.now()) {
    const referrerId = resolveReferrerId(refCode);
    if (!referrerId) return false;
    if (referee.referredBy) return false;
    if (referrerId === referee.id) return false;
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
        store: { ensureTelegramUser, applyReferral, saveSoon, activateVipFor, applyShopItem, vipInfoOf, getUserById: (id) => users[id] || null, getDailyOffer },
        getPublicUrl,
        fsPath: { offsetFile },
        fs,
        fetchImpl: options.telegramFetchImpl || null
      })
    : null;

  let currentPort = options.port ?? Number(process.env.PORT || 3000);

  function getRefLinkFor(user, port) {
    if (user.isTelegram && user.id.startsWith('tg_') && botController) {
      const uname = botController.getBotUsername();
      if (uname) return `https://t.me/${uname}?start=ref_${user.id.slice(3)}`;
    }
    const base = getPublicUrl() || `http://localhost:${port}`;
    return `${base}/?ref=${encodeURIComponent(user.id)}`;
  }

  function buildPublicState(user, now = Date.now(), offlineCoins = 0) {
    ensureDevPerks(user);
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
        currencyName: gameConfig.currencyName,
        tokenSymbol: gameConfig.tokenSymbol || '$MISHKA',
        tokenName: gameConfig.tokenName || 'Mishka Token',
        listingStatus: gameConfig.listingStatus || 'Скоро листинг'
      },
      tokenomics: gameConfig.tokenomics || null,
      tasks: (gameConfig.tasks || []).map(t => ({ ...t, claimed: !!(user.tasksClaimed && user.tasksClaimed[t.id]) })),
      partnerTasks: (gameConfig.partnerTasks || []).map(t => ({ ...t, claimed: !!(user.tasksClaimed && user.tasksClaimed[t.id]) })),
      shopItems: (gameConfig.shopItems || []).map(i => ({ id:i.id, type:i.type, name:i.name, desc:i.desc, stars:i.stars, rewardCoins:i.rewardCoins||0, rewardEnergy:i.rewardEnergy||0, multiplier:i.multiplier||null, durationHours:i.durationHours||null })),
      dailyOffer: getDailyOffer(user.id, now),
      activeBoost: getActiveBoost(user, now),
      vip: vipInfoOf(user),
      vipPlans: gameConfig.vipPlans.map(p => ({ id: p.id, name: p.name, desc: p.desc, stars: p.stars, days: p.days, multiplier: p.multiplier })),
      allowDevAuth: allowDevAuthFinal,
      offlineEarned: offlineCoins || 0
    };
  }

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
      ensureDevPerks(u);
      return { user: u, created };
    }

    if (allowDevAuthFinal && typeof payload.devId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(payload.devId)) {
      const id = 'dev_' + payload.devId;
      let u = users[id];
      const created = !u;
      if (!u) u = createUserBase(id, 'Мишка ' + payload.devId.slice(0, 4).toUpperCase(), false, now);
      return { user: u, created };
    }

    return { status: 401, error: 'Нужно войти через бота Telegram (или включить тестовый режим локально).' };
  }

  const ipBuckets = new Map();
  function rateLimitOk(ip) {
    const now = Date.now();
    const windowMs = 10000;
    const maxReq = 150;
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
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(Object.assign(new Error('Неверный JSON'), { status: 400 })); }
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
    try { decoded = decodeURIComponent(pathname); } catch { res.writeHead(400); res.end('Bad request'); return; }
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

        if (pathname === '/api/donate') {
          if (!body || (!body.planId && !body.itemId)) {
            return sendJson(res, 400, { ok: false, error: 'Укажите planId или itemId' });
          }

          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          const user = auth.user;

          if (!botToken) {
            return sendJson(res, 400, { ok: false, error: 'Бот не настроен (нет токена). Добавьте токен в ТОКЕН-БОТА.txt' });
          }

          // Consumable/boost shop item
          if (body.itemId) {
            const item = (gameConfig.shopItems || []).find(i => i.id === body.itemId);
            if (!item) return sendJson(res, 400, { ok: false, error: 'Товар не найден' });
            const offer = getDailyOffer(user.id, now);
            const stars = (offer && offer.itemId === item.id) ? offer.stars : item.stars;
            try {
              const invoiceUrl = await createStarsInvoiceLink(botToken, { ...item, stars, name: item.name, desc: item.desc + (offer && offer.itemId===item.id ? ' (ежедневная скидка)' : '') }, user.id);
              return sendJson(res, 200, { ok: true, provider: 'stars', status: 'invoice_ready', invoiceUrl, itemId: item.id, planName: item.name, stars, type: item.type });
            } catch (e) {
              console.error('Ошибка создания Stars invoice:', e.message);
              return sendJson(res, 500, { ok: false, error: 'Не удалось создать оплату Stars: ' + e.message });
            }
          }

          // VIP plan
          const plan = gameConfig.vipPlans.find(p => p.id === body.planId);
          if (!plan) return sendJson(res, 400, { ok: false, error: 'Тариф не найден' });
          const existingVip = vipInfoOf(user);
          if (existingVip.active) {
            return sendJson(res, 409, { ok: false, error: 'VIP уже активен', state: buildPublicState(user, now) });
          }
          try {
            const invoiceUrl = await createStarsInvoiceLink(botToken, plan, user.id);
            return sendJson(res, 200, { ok: true, provider: 'stars', status: 'invoice_ready', invoiceUrl, planId: plan.id, planName: plan.name, stars: plan.stars, multiplier: plan.multiplier });
          } catch (e) {
            console.error('Ошибка создания Stars invoice:', e.message);
            return sendJson(res, 500, { ok: false, error: 'Не удалось создать оплату Stars: ' + e.message });
          }
        }

        if (pathname === '/api/task/claim') {
          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          const task = (gameConfig.tasks || []).find(t => t.id === body.taskId);
          if (!task) return sendJson(res, 400, { ok: false, error: 'Задание не найдено', state: buildPublicState(auth.user, now) });
          auth.user.tasksClaimed = auth.user.tasksClaimed || {};
          if (auth.user.tasksClaimed[task.id]) {
            return sendJson(res, 400, { ok: false, error: 'Награда уже получена', state: buildPublicState(auth.user, now) });
          }
          // простая анти-абьюз проверка для некоторых заданий
          if (task.id === 'tap_1000' && (auth.user.totalEarned || 0) < 1000) {
            return sendJson(res, 400, { ok: false, error: 'Сначала сделайте 1000 тапов/монет', state: buildPublicState(auth.user, now) });
          }
          if (task.id === 'invite_1' && (auth.user.refsCount || 0) < 1) {
            return sendJson(res, 400, { ok: false, error: 'Сначала пригласите 1 друга', state: buildPublicState(auth.user, now) });
          }
          if (task.id === 'daily_3' && (auth.user.dailyStreak || 0) < 3) {
            return sendJson(res, 400, { ok: false, error: 'Нужна серия входов 3 дня', state: buildPublicState(auth.user, now) });
          }

          if (task.id === 'partner_invite_3' && (auth.user.refsCount || 0) < 3) {
            return sendJson(res, 400, { ok: false, error: '??????? ?????????? 3 ??????', state: buildPublicState(auth.user, now) });
          }          auth.user.tasksClaimed[task.id] = Date.now();
          auth.user.coins = (Number(auth.user.coins)||0) + Number(task.reward||0);
          auth.user.totalEarned = (Number(auth.user.totalEarned)||0) + Number(task.reward||0);
          dirty = true;
          return sendJson(res, 200, Object.assign(buildPublicState(auth.user, now), { claimedTaskReward: task.reward }));
        }

        if (pathname === '/api/leaderboard') {
          const auth = authenticate(body, now);
          if (auth.error) return sendJson(res, auth.status || 401, { ok: false, error: auth.error });
          const list = Object.values(users).map(u => ({ id: u.id, name: u.name || 'Игрок', score: Math.floor(u.totalEarned || 0) }));
          list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ru'));
          const top = list.slice(0, 20).map((u, i) => ({ rank: i + 1, name: u.name, score: u.score, you: u.id === auth.user.id }));
          const myIndex = list.findIndex(u => u.id === auth.user.id);
          return sendJson(res, 200, { ok: true, top, you: { rank: myIndex >= 0 ? myIndex + 1 : list.length + 1, score: Math.floor(auth.user.totalEarned || 0), totalPlayers: list.length } });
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
  server.on('listening', () => { currentPort = server.address().port; });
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
      console.log('  Тестовый вход с компьютера (без Telegram): ' + (allowDevAuthFinal ? 'ВКЛЮЧЁН' : 'выключен (безопасно)'));
    } else {
      console.log('  Бот Telegram пока не подключён (это нормально для игры в браузере).');
    }
    console.log('  Чтобы остановить сервер — закройте окно или нажмите Ctrl+C.');
    console.log('==============================================================\n');
  });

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

  let keepAwakeTimer = null;
  const renderExternalUrl = normalizeWebAppUrl(process.env.RENDER_EXTERNAL_URL || '');
  if (renderExternalUrl && !/^(0|false|off|no)$/i.test(String(process.env.KEEP_AWAKE || ''))) {
    keepAwakeTimer = setInterval(() => {
      fetch(renderExternalUrl + '/api/health').catch(() => {});
    }, 4 * 60 * 1000);
    keepAwakeTimer.unref();
  }

  return {
    server,
    close: () => new Promise(resolve => server.close(() => resolve())),
    saveNow,
    getBotController: () => botController,
    getPort: () => currentPort,
    _test: { verifyInitData, users: () => users, tickUser, applyReferral }
  };
}

async function startStandalone() {
  const app = startServer();
  return app;
}

if (require.main === module) {
  startStandalone().catch(err => {
    console.error('Ошибка запуска сервера:', err.message);
    process.exit(1);
  });
}

module.exports = { startServer, verifyInitData, getBotToken, startStandalone };
