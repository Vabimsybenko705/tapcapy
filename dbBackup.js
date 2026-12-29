// Автоматический резервный бэкап базы игроков (data/db.json) в приватный репозиторий GitHub.
// Нужен для бесплатного тарифа Render, где локальный диск стирается при перезапуске, пересборке или усыпании.
// Данные шифруются AES-256-GCM ключом BACKUP_ENCRYPTION_KEY, поэтому в репозитории лежит только шифротекст.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { fetch: undiciFetch, ProxyAgent } = require('undici');

const FILE_PATH = 'db-backup.enc';

function getKeyBuffer(env = process.env) {
  const raw = String(env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  return crypto.createHash('sha256').update(raw).digest();
}

function encryptJson(plainText, env = process.env) {
  const key = getKeyBuffer(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64')
  });
}

function decryptJson(envelopeText, env = process.env) {
  const obj = JSON.parse(envelopeText);
  if (!obj || obj.v !== 1 || !obj.iv || !obj.tag || !obj.data) throw new Error('Неверный формат бэкапа');
  const key = getKeyBuffer(env);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(obj.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(obj.tag, 'base64'));
  const dec = Buffer.concat([decipher.update(Buffer.from(obj.data, 'base64')), decipher.final()]);
  return dec.toString('utf8');
}

// Хеш считается по содержимому базы без служебного поля savedAt,
// чтобы одни и те же пользователи не порождали новый коммит каждый раз.
function hashContent(jsonText) {
  let content = jsonText;
  try {
    const parsed = JSON.parse(jsonText);
    if (parsed && typeof parsed === 'object' && parsed.users) {
      const copy = Object.assign({}, parsed);
      delete copy.savedAt;
      content = JSON.stringify(copy);
    }
  } catch {}
  return crypto.createHash('sha256').update(content).digest('hex');
}

function createBackupClient(options = {}) {
  const env = options.env || process.env;
  const token = String(options.token || env.BACKUP_GITHUB_TOKEN || '').trim();
  const encKey = String(env.BACKUP_ENCRYPTION_KEY || '').trim();
  const repoFull = String(options.repo || env.BACKUP_GITHUB_REPO || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const branch = String(options.branch || env.BACKUP_GITHUB_BRANCH || 'main').trim();
  const enabled = !!(token && encKey && /^[\w.-]+\/[\w.-]+$/.test(repoFull));

  let agent = null;
  const proxyUrl = String(options.proxy || env.BACKUP_PROXY || env.HTTPS_PROXY || '').trim();
  if (proxyUrl && !/^(off|none|0|false)$/i.test(proxyUrl)) {
    try { agent = new ProxyAgent(proxyUrl); } catch {}
  }

  async function ghRequest(method, apiPath, body, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const opts = {
        method,
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'tapcapy-backup-client'
        },
        signal: controller.signal
      };
      if (body !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      if (agent) opts.dispatcher = agent;
      const res = await undiciFetch('https://api.github.com' + apiPath, opts);
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      return { status: res.status, ok: res.status >= 200 && res.status < 300, data };
    } finally {
      clearTimeout(timer);
    }
  }

  let knownSha = null;
  let lastUploadedHash = null;
  let uploading = false;

  const contentsUrl = () => `/repos/${repoFull}/contents/${FILE_PATH}`;

  async function fetchSha() {
    const r = await ghRequest('GET', `${contentsUrl()}?ref=${encodeURIComponent(branch)}`, undefined);
    if (r.status === 200 && r.data && r.data.sha) {
      knownSha = r.data.sha;
      return { sha: knownSha, content: r.data.content || null, encoding: r.data.encoding };
    }
    if (r.status === 404) {
      knownSha = null;
      return null;
    }
    throw new Error(`GitHub GET ${r.status}: ${(r.data && r.data.message) || 'ошибка'}`);
  }

  async function downloadRemoteJson() {
    // Получаем содержимое файла напрямую в виде сырого текста (сразу видно и sha из заголовка, и тело)
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const opts = {
        method: 'GET',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/vnd.github.raw+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'tapcapy-backup-client'
        },
        signal: controller.signal
      };
      if (agent) opts.dispatcher = agent;
      const res = await undiciFetch(`https://api.github.com/repos/${repoFull}/contents/${FILE_PATH}?ref=${encodeURIComponent(branch)}`, opts);
      if (res.status === 404) return null;
      const text = await res.text();
      if (!res.ok) throw new Error(`GitHub raw GET ${res.status}: ${text.slice(0, 120)}`);
      const shaHeader = res.headers.get('etag') || '';
      return { rawText: text, etag: shaHeader.replace(/"/g, '') };
    } finally {
      clearTimeout(timer);
    }
  }

  async function uploadJson(jsonText, force = false) {
    if (!enabled) return { ok: false, skipped: true };
    if (uploading) return { ok: false, busy: true };
    const hash = hashContent(jsonText);
    if (!force && hash === lastUploadedHash) return { ok: true, unchanged: true };

    uploading = true;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (knownSha === null && attempt === 0) {
          await fetchSha().catch(() => { knownSha = null; });
        }
        const body = {
          message: 'chore: db backup ' + new Date().toISOString(),
          content: Buffer.from(encryptJson(jsonText, env), 'utf8').toString('base64'),
          branch
        };
        if (knownSha) body.sha = knownSha;
        const r = await ghRequest('PUT', contentsUrl(), body, 25000);
        if (r.status === 200 || r.status === 201) {
          if (r.data && r.data.content && r.data.content.sha) knownSha = r.data.content.sha;
          else knownSha = null;
          lastUploadedHash = hash;
          return { ok: true, sha: knownSha };
        }
        if (r.status === 409 || r.status === 422) {
          // SHA устарел или файл изменился извне — перечитываем sha и повторяем
          knownSha = null;
          await fetchSha().catch(() => {});
          continue;
        }
        throw new Error(`GitHub PUT ${r.status}: ${(r.data && r.data.message) || 'ошибка'}`);
      }
      return { ok: false, error: 'conflict retries exhausted' };
    } catch (e) {
      return { ok: false, error: e.message };
    } finally {
      uploading = false;
    }
  }

  async function restoreToFile(dbFile) {
    if (!enabled) return false;
    try {
      const remote = await downloadRemoteJson();
      if (!remote || !remote.rawText) {
        console.log('  [Бэкап] Удалённого бэкапа пока нет — начинаем с текущей базы.');
        return false;
      }
      const plain = decryptJson(remote.rawText, env);
      const parsed = JSON.parse(plain);
      if (!parsed || typeof parsed !== 'object' || !parsed.users || typeof parsed.users !== 'object') {
        throw new Error('В бэкапе нет объекта users');
      }
      const remoteSavedAt = Number(parsed.savedAt || 0);

      let localSavedAt = 0;
      try {
        const local = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
        localSavedAt = Number(local && local.savedAt || 0);
        const localCount = local && local.users ? Object.keys(local.users).length : 0;
        const remoteCount = Object.keys(parsed.users).length;
        // Локальная база не пустая и свежее по времени сохранения — не затираем её более старой
        if (localCount > 0 && localSavedAt > remoteSavedAt + 5000) {
          console.log('  [Бэкап] Локальная база свежее удалённой — оставляю локальную.');
          return false;
        }
      } catch {}

      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      const tmp = dbFile + '.restore.tmp';
      fs.writeFileSync(tmp, JSON.stringify(parsed), 'utf8');
      fs.renameSync(tmp, dbFile);
      await fetchSha().catch(() => {});
      lastUploadedHash = hashContent(plain);
      console.log(`  [Бэкап] База игроков восстановлена из GitHub (${Object.keys(parsed.users).length} игроков).`);
      return true;
    } catch (e) {
      console.warn('  [Бэкап] Не удалось восстановить базу из GitHub (работаем с локальной):', e.message);
      return false;
    }
  }

  function startAutoBackup({ getJson, intervalMs = 30000, logger = console } = {}) {
    if (!enabled) return { flush: async () => {}, stop: () => {} };
    const timer = setInterval(async () => {
      try {
        if (typeof getJson !== 'function') return;
        const json = getJson();
        const r = await uploadJson(json);
        if (!r.ok && !r.skipped && !r.busy && !r.unchanged) {
          logger.warn('  [Бэкап] Автосохранение не удалось:', r.error || 'неизвестная ошибка');
        }
      } catch (e) {
        logger.warn('  [Бэкап] Ошибка таймера бэкапа:', e.message);
      }
    }, intervalMs);
    timer.unref();

    async function flush() {
      if (typeof getJson !== 'function') return { ok: false };
      return uploadJson(getJson(), false);
    }
    function stop() {
      clearInterval(timer);
    }
    return { flush, stop };
  }

  return { enabled, restoreToFile, uploadJson, startAutoBackup, getEnabled: () => enabled };
}

module.exports = { createBackupClient, encryptJson, decryptJson };
