// Подключение бота Telegram на компьютере пользователя:
// бот отвечает на /start, принимает рефералов и ставит своё имя, описание и команды.
// Связь с Telegram автоматически идёт через системный прокси Windows (если он включён).
// Кнопка «Играть» активируется автоматически, когда в PUBLIC-URL.txt будет указана публичная HTTPS-ссылка хостинга.
'use strict';

const fs = require('fs');
const path = require('path');
const { startServer, getBotToken } = require('./server');
const { normalizeWebAppUrl } = require('./telegramBot');

const ROOT_DIR = __dirname;
const LOCK_FILE = path.join(ROOT_DIR, 'data', 'run-telegram.pid');

function readPublicUrlFile() {
  try {
    const txt = fs.readFileSync(path.join(ROOT_DIR, 'PUBLIC-URL.txt'), 'utf8');
    return normalizeWebAppUrl(txt);
  } catch {
    return '';
  }
}

function isPidRunning(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function acquireLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const oldPid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
      if (isPidRunning(oldPid) && oldPid !== process.pid) {
        console.log('Бот уже запущен в другом окне (PID ' + oldPid + ').');
        console.log('Второй раз запускать не нужно — найдите открытое окно «2-ЗАПУСК-ДЛЯ-TELEGRAM.bat».');
        process.exit(0);
      }
    }
    fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
    fs.writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
    process.on('exit', () => {
      try {
        if (fs.readFileSync(LOCK_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK_FILE);
      } catch {}
    });
  } catch {}
}

async function main() {
  console.log('==============================================================');
  console.log('   ЗАПУСК БОТА TELEGRAM — ТАПКАПИ');
  console.log('==============================================================\n');

  let cachedUrl = normalizeWebAppUrl(process.env.PUBLIC_URL || '') || readPublicUrlFile();

  // Если бот уже живёт на Render (Render URL указан в PUBLIC-URL.txt или есть data/render-active.json),
  // локальный запуск НЕ подключает бота к Telegram (иначе два бота перебивают друг друга ошибкой 409 Conflict).
  let renderActive = /\.onrender\.com$/i.test(cachedUrl) || fs.existsSync(path.join(ROOT_DIR, 'data', 'render-active.json'));
  if (process.env.FORCE_LOCAL_BOT === '1') renderActive = false;

  const token = renderActive ? '' : getBotToken();
  if (!renderActive && !token) {
    console.log('❌ Токен бота пока не найден. Проверьте файл «ТОКЕН-БОТА.txt». ');
    process.exit(1);
  }

  acquireLock();
  process.env.PUBLIC_URL = cachedUrl;

  const app = startServer({
    port: Number(process.env.PORT || 3000),
    botToken: token || null,
    autoStartBot: !renderActive,
    allowDevAuth: true, // локальный компьютер: можно и в браузере играть, вход из Telegram всё равно строго по подписи
    getPublicUrl: () => cachedUrl
  });

  // Если порт 3000 занят — сообщим понятно (например, если сначала запустили игру без бота)
  app.server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
      console.error('\n❌ Порт 3000 занят (возможно, сначала был запущен режим «1-ИГРАТЬ-НА-КОМПЬЮТЕРЕ.bat»).');
      console.error('Закройте другие чёрные окна с игрой и запустите этот файл снова.');
      process.exit(1);
    }
  });

  // Следим за PUBLIC-URL.txt: как только туда вставят https-адрес хостинга, бот сам поставит кнопку «🎮 Играть»
  setInterval(() => {
    const fromFile = readPublicUrlFile();
    if (fromFile && fromFile !== cachedUrl) {
      cachedUrl = fromFile;
      process.env.PUBLIC_URL = cachedUrl;
      const bot = app.getBotController();
      if (bot) {
        bot.setupBotProfile().then(() => {
          console.log('✅ Обнаружена ссылка хостинга! Кнопка «🎮 Играть» обновлена: ' + cachedUrl);
        }).catch(e => console.warn('Не удалось обновить кнопку бота:', e.message));
      }
    }
  }, 15000).unref();

  if (renderActive) {
    setTimeout(() => {
      console.log('==============================================================');
      console.log('  БОТ УЖЕ РАБОТАЕТ НА СЕРВЕРЕ RENDER (24/7)!');
      console.log(`  Ссылка на бота: https://t.me/tapcapy_game_bot`);
      console.log(`  Онлайн-игра:    ${cachedUrl}`);
      console.log('  Это окно открыло только локальную игру для браузера:');
      console.log(`  http://localhost:${app.getPort()}`);
      console.log('  Опрос Telegram с этого ПК НЕ запускался — конфликта с Render не будет.');
      console.log('==============================================================');
    }, 1500);
    return;
  }

  setTimeout(() => {
    const bot = app.getBotController();
    const uname = bot ? bot.getBotUsername() : '';
    console.log('==============================================================');
    console.log('  БОТ ЗАПУЩЕН И ГОТОВ ОТВЕЧАТЬ В TELEGRAM');
    if (uname) {
      console.log(`  Ссылка на вашего бота: https://t.me/${uname}`);
      console.log(`  Откройте её в Telegram и нажмите START!`);
    }
    if (cachedUrl) {
      console.log('  HTTPS-ссылка игры подключена: ' + cachedUrl);
    } else {
      console.log('  Бот отвечает на команды и выдаёт реферальные ссылки.');
      console.log('  Кнопка «🎮 Играть» появится автоматически после выкладки на хостинг.');
    }
    console.log('  Держите это окно открытым, пока бот должен работать.');
    console.log('==============================================================');
  }, 5000);
}

main().catch(err => {
  console.error('Ошибка запуска:', err.message);
  process.exit(1);
});
