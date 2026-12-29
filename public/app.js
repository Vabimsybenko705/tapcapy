/* Клиент игры «ТапМишка». Никакие чужие данные не вставляются через innerHTML — только textContent. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const tg = (window.Telegram && window.Telegram.WebApp) ? window.Telegram.WebApp : null;
  const inTelegram = !!(tg && typeof tg.initData === 'string' && tg.initData.length > 0);

  if (tg) {
    try {
      tg.ready();
      tg.expand();
      tg.setHeaderColor('#3d2b20');
      if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
    } catch {}
  }

  const fmt = n => Math.floor(Number(n) || 0).toLocaleString('ru-RU');

  function makeDevId() {
    try {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
    } catch {}
    const arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }

  let devId = null;
  try {
    devId = localStorage.getItem('tapcapy_dev_id');
    if (!devId) {
      devId = makeDevId();
      localStorage.setItem('tapcapy_dev_id', devId);
    }
  } catch {
    devId = makeDevId();
  }

  const urlParams = new URLSearchParams(window.location.search);
  const refFromUrl = urlParams.get('ref') || '';
  const refFromTg = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) ? String(tg.initDataUnsafe.start_param) : '';
  const initialRefCode = refFromTg || refFromUrl;

  let state = null;
  let view = { coins: 0, energy: 0 };
  let pendingTaps = 0;
  let syncInFlight = false;
  let currentTab = 'game';
  let shopFilter = 'all';
  let shopRefs = {};
  let dailySignature = '';
  let myRank = null;
  let lastHiddenAt = 0;
  let lastEmptyEnergyToast = 0;
  let lastHapticAt = 0;

  function authPayload() {
    if (inTelegram) return { initData: tg.initData };
    return { devId };
  }

  async function api(path, extra = {}) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign(authPayload(), extra))
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || ('Ошибка сервера (' + res.status + ')'));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function showError(msg) {
    $('errorText').textContent = msg;
    $('errorBanner').classList.remove('hidden');
  }

  function hideError() {
    $('errorBanner').classList.add('hidden');
  }

  let toastTimer = null;
  function toast(msg, ms = 2400) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }

  function showModal(icon, title, text, btnText = 'Отлично!') {
    $('modalIcon').textContent = icon;
    $('modalTitle').textContent = title;
    $('modalText').textContent = text;
    $('modalBtn').textContent = btnText;
    $('modalOverlay').classList.remove('hidden');
  }

  // ---------- Вкладки ----------
  function switchTab(tab) {
    if (currentTab === tab) return;
    currentTab = tab;
    for (const name of ['game','shop','bonus','airdrop','top']) {
      const el = $('view-' + name);
      const show = name === tab;
      el.classList.toggle('hidden', !show);
      if (show) {
        el.style.animation = 'none';
        // restart animation
        void el.offsetHeight;
        el.style.animation = '';
      }
    }
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0,0); }
    if (inTelegram && tg && tg.HapticFeedback) {
      try { tg.HapticFeedback.selectionChanged(); } catch {}
    }
    if (tab === 'top') loadLeaderboard();
    if (tab === 'shop') updateShopUI();
    if (tab === 'bonus') { updateBonusUI(); updateVipUI(); if (window.renderStarsShop) window.renderStarsShop(); } if (tab === 'airdrop' && window.renderAirdrop) { window.renderAirdrop(); }
  }

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // ---------- Шапка и плавный счётчик ----------
  function updateHeaderStatic() {
    if (!state) return;
    $('brandName').textContent = state.config.gameName;
    $('brandEmoji').textContent = state.config.gameEmoji;
    document.title = state.config.gameName + ' 🍊';
    $('helloText').textContent = (state.isTelegram ? 'Игрок: ' : 'Тестовый игрок: ') + state.name;
    $('modeBadge').textContent = state.isTelegram ? 'Telegram' : 'Тест';
    $('ppsValue').textContent = '+' + fmt(state.passivePerSec) + ' / сек';
    $('tapValue').textContent = '+' + fmt(state.tapPower) + ' за тап';
    const regenEl = $('regenText');
    if (regenEl) regenEl.textContent = '+' + fmt(state.energyRegen) + '/с';
  }

  let lastFrame = performance.now();
  let lastAffordCheck = 0;
  function frame(now) {
    const dt = Math.min(1, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;

    if (state) {
      view.coins += state.passivePerSec * dt;
      view.energy = Math.min(state.maxEnergy, view.energy + state.energyRegen * dt);

      $('coinsValue').textContent = fmt(view.coins);
      $('energyText').textContent = '⚡ ' + fmt(view.energy) + ' / ' + fmt(state.maxEnergy);
      const pct = state.maxEnergy > 0 ? Math.max(0, Math.min(100, (view.energy / state.maxEnergy) * 100)) : 0;
      $('energyFill').style.width = pct.toFixed(1) + '%';

      if (now - lastAffordCheck > 250) {
        lastAffordCheck = now;
        updateShopAffordability();
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---------- Тапы ----------
  function handleTap(clientX, clientY) {
    if (!state) return;
    if (view.energy < 1) {
      const now = Date.now();
      if (now - lastEmptyEnergyToast > 3500) {
        lastEmptyEnergyToast = now;
        toast('Энергия кончилась — подождите чуть-чуть ⚡');
      }
      return;
    }

    view.energy -= 1;
    view.coins += state.tapPower;
    pendingTaps++;

    const btn = $('mascotBtn');
    if (btn.animate) {
      btn.animate([
        { transform: 'scale(1)' },
        { transform: 'scale(0.92) rotate(-2deg)' },
        { transform: 'scale(1)' }
      ], { duration: 170, easing: 'ease-out' });
    }

    if (inTelegram && tg.HapticFeedback) {
      const now = Date.now();
      if (now - lastHapticAt > 90) {
        lastHapticAt = now;
        try { tg.HapticFeedback.impactOccurred('light'); } catch {}
      }
    }

    // Всплывающее число
    const stage = $('tapStage');
    const rect = stage.getBoundingClientRect();
    const floats = $('floats');
    let x = (clientX || rect.left + rect.width / 2) - rect.left;
    let y = (clientY || rect.top + rect.height / 2) - rect.top;
    x = Math.max(40, Math.min(rect.width - 40, x));
    y = Math.max(30, Math.min(rect.height - 20, y));

    const f = document.createElement('div');
    f.className = 'float-num';
    f.style.left = x + 'px';
    f.style.top = y + 'px';
    f.textContent = '+' + fmt(state.tapPower);
    floats.appendChild(f);
    while (floats.childElementCount > 28) floats.removeChild(floats.firstChild);
    f.addEventListener('animationend', () => f.remove());
  }

  $('mascotBtn').addEventListener('pointerdown', e => {
    e.preventDefault();
    handleTap(e.clientX, e.clientY);
  });
  $('mascotBtn').addEventListener('contextmenu', e => e.preventDefault());
  $('mascotBtn').addEventListener('keydown', e => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      handleTap(null, null);
    }
  });

  // ---------- Синхронизация с сервером ----------
  async function sync() {
    if (!state || syncInFlight) return;
    syncInFlight = true;
    const batch = pendingTaps;
    pendingTaps = 0;
    try {
      const res = await api('/api/sync', { taps: batch });
      applyState(res);
      hideError();
    } catch (err) {
      pendingTaps = Math.min(2000, pendingTaps + batch);
      if (err.status === 401) showError(err.message);
    } finally {
      syncInFlight = false;
    }
  }
  setInterval(sync, 1500);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      lastHiddenAt = Date.now();
      sync();
    } else if (Date.now() - lastHiddenAt > 30 * 1000) {
      initGame(true);
    }
  });

  // ---------- Магазин ----------
  function buildShop() {
    const list = $('shopList');
    list.textContent = '';
    shopRefs = {};
    if (!state) return;

    for (const upg of state.upgrades) {
      const cat = upg.kind === 'tap' ? 'tap' : (upg.kind === 'pps' ? 'pps' : 'energy');
      if (shopFilter !== 'all' && shopFilter !== cat) continue;

      const card = document.createElement('div');
      card.className = 'shop-card';

      const icon = document.createElement('div');
      icon.className = 'shop-icon';
      icon.textContent = upg.icon;

      const info = document.createElement('div');
      info.className = 'shop-info';

      const nameRow = document.createElement('div');
      nameRow.className = 'shop-name';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = upg.name;
      const lvlSpan = document.createElement('span');
      lvlSpan.className = 'level-badge';
      nameRow.appendChild(nameSpan);
      nameRow.appendChild(lvlSpan);

      const desc = document.createElement('div');
      desc.className = 'shop-desc';
      desc.textContent = upg.desc;

      info.appendChild(nameRow);
      info.appendChild(desc);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'buy-btn';
      btn.addEventListener('click', () => buyUpgrade(upg.id, upg.name));

      card.appendChild(icon);
      card.appendChild(info);
      card.appendChild(btn);
      list.appendChild(card);

      shopRefs[upg.id] = { lvlEl: lvlSpan, btn, upg };
    }
    updateShopUI();
  }

  function updateShopUI() {
    if (!state) return;
    for (const id in shopRefs) {
      const ref = shopRefs[id];
      const upg = state.upgrades.find(u => u.id === id);
      if (!upg) continue;
      ref.upg = upg;
      ref.lvlEl.textContent = 'Ур. ' + upg.level;
      ref.btn.textContent = '🍊 ' + fmt(upg.cost);
    }
    updateShopAffordability();
  }

  function updateShopAffordability() {
    if (!state) return;
    for (const id in shopRefs) {
      const ref = shopRefs[id];
      const can = view.coins >= ref.upg.cost;
      ref.btn.classList.toggle('disabled', !can);
    }
  }

  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      shopFilter = btn.dataset.filter;
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.toggle('active', b === btn));
      buildShop();
    });
  });

  const buyingSet = new Set();
  async function buyUpgrade(id, label) {
    if (buyingSet.has(id)) return;
    buyingSet.add(id);
    try {
      const res = await api('/api/upgrade', { upgradeId: id });
      applyState(res);
      toast('Улучшено: ' + label + '! 🎉');
      if (inTelegram && tg.HapticFeedback) {
        try { tg.HapticFeedback.notificationOccurred('success'); } catch {}
      }
    } catch (err) {
      if (err.data && err.data.state) applyState(err.data.state);
      toast(err.message || 'Не удалось купить');
    } finally {
      buyingSet.delete(id);
    }
  }

  // ---------- Бонусы и рефералы ----------
  function updateBonusUI() {
    if (!state) return;
    const d = state.daily;
    const sig = JSON.stringify(d);
    if (sig !== dailySignature) {
      dailySignature = sig;
      const grid = $('dailyGrid');
      grid.textContent = '';
      d.rewards.forEach((val, i) => {
        const cell = document.createElement('div');
        cell.className = 'day-cell';
        if (i < d.currentDayIndex) cell.classList.add('claimed');
        if (i === d.currentDayIndex) cell.classList.add(d.claimedToday ? 'claimed' : 'current');

        const dayLabel = document.createElement('div');
        dayLabel.className = 'd';
        dayLabel.textContent = (i < d.currentDayIndex || (i === d.currentDayIndex && d.claimedToday)) ? '✓ День ' + (i + 1) : 'День ' + (i + 1);

        const valLabel = document.createElement('div');
        valLabel.className = 'v';
        valLabel.textContent = fmt(val);

        cell.appendChild(dayLabel);
        cell.appendChild(valLabel);
        grid.appendChild(cell);
      });
    }

    const btn = $('dailyBtn');
    if (d.claimedToday) {
      btn.disabled = true;
      btn.textContent = 'Награда за сегодня получена ✓';
      $('dailyHint').textContent = 'Возвращайтесь завтра — награда будет больше!';
    } else {
      btn.disabled = false;
      const todayReward = d.rewards[d.currentDayIndex] || d.rewards[0];
      btn.textContent = 'Забрать 🍊 ' + fmt(todayReward);
      $('dailyHint').textContent = 'Серия входов подряд: ' + (d.streak || 0);
    }

    $('refText').textContent = `За каждого приглашённого друга вы получаете +${fmt(state.refs.bonus)} монет, а ваш друг при первом входе — +${fmt(state.refs.refereeBonus)} монет!`;
    $('refLink').value = state.refs.link;
    $('refsCount').textContent = 'Приглашено друзей: ' + (state.refs.count || 0);
  }

  $('dailyBtn').addEventListener('click', async () => {
    try {
      $('dailyBtn').disabled = true;
      const res = await api('/api/daily', {});
      applyState(res);
      showModal('🎁', 'Ежедневная награда!', 'Вы получили +' + fmt(res.claimedDaily || 0) + ' монет. Возвращайтесь завтра за следующей!', 'Ура! 🍊');
    } catch (err) {
      if (err.data && err.data.state) applyState(err.data.state);
      toast(err.message);
    }
  });

  $('copyRefBtn').addEventListener('click', async () => {
    const link = $('refLink').value;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast('Ссылка скопирована! Отправьте её друзьям 🍊');
    } catch {
      $('refLink').focus();
      $('refLink').select();
      try { document.execCommand('copy'); toast('Ссылка скопирована!'); }
      catch { toast('Выделите ссылку и скопируйте вручную (Ctrl+C)'); }
    }
  });

  $('shareRefBtn').addEventListener('click', () => {
    if (!state) return;
    const link = state.refs.link;
    const text = `Тапай вместе со мной в ${state.config.gameName}! Заходи по моей ссылке — получишь +${fmt(state.refs.refereeBonus)} монет бонусом 🍊`;
    const shareUrl = 'https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(text);
    if (inTelegram && tg.openTelegramLink) tg.openTelegramLink(shareUrl);
    else window.open(shareUrl, '_blank');
  });

      // ---------- VIP-покупка (Telegram Stars) ----------
  let vipCheckoutUrl = '';

  function formatVipDate(ms) {
    try { return new Date(ms).toLocaleString('ru-RU'); } catch { return String(ms); }
  }

  function updateVipUI() {
    if (!state || !state.ok) return;
    const statusEl = $('vipStatusText');
    const linkEl = $('vipCheckoutLink');
    const box = $('vipPlans');
    if (!statusEl || !linkEl || !box) return;
    const vip = state.vip || { active: false, multiplier: 1, planId: null, until: null, purchasedAt: null };
    if (vip.active) {
      statusEl.textContent = 'VIP активен: буст x' + (vip.multiplier || 1) + ' до ' + formatVipDate(vip.until) + '.';
    } else {
      statusEl.textContent = 'VIP не активен. Купите VIP за Telegram Stars — получите буст монет на срок действия.';
    }
    linkEl.textContent = vipCheckoutUrl ? '' : '';
    box.textContent = '';
    const plans = state.vipPlans || [];
    for (const p of plans) {
      const card = document.createElement('div');
      card.className = 'shop-card';

      const icon = document.createElement('div');
      icon.className = 'shop-icon';
      icon.textContent = '⭐';

      const info = document.createElement('div');
      info.className = 'shop-info';
      const nameRow = document.createElement('div');
      nameRow.className = 'shop-name';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = p.name;
      const lvlSpan = document.createElement('span');
      lvlSpan.className = 'level-badge';
      lvlSpan.textContent = 'x' + p.multiplier;
      nameRow.appendChild(nameSpan);
      nameRow.appendChild(lvlSpan);
      const desc = document.createElement('div');
      desc.className = 'shop-desc';
      desc.textContent = p.desc + ' · ' + fmt(p.stars) + ' Stars';
      info.appendChild(nameRow);
      info.appendChild(desc);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'buy-btn';
      if (vip.active) {
        btn.disabled = true;
        btn.textContent = 'VIP уже активен';
        btn.classList.add('disabled');
      } else {
        btn.textContent = 'Купить за ' + fmt(p.stars) + ' ⭐';
        btn.addEventListener('click', () => buyVip(p.id, p.name));
      }

      card.appendChild(icon);
      card.appendChild(info);
      card.appendChild(btn);
      box.appendChild(card);
    }
  }

  let vipBuying = false;
  async function buyVip(planId, planName) {
    if (vipBuying) return;
    vipBuying = true;
    try {
      toast('Создаём счёт на оплату Stars...');
      const res = await api('/api/donate', { planId, provider: 'stars' });
      const url = (res && (res.invoiceUrl || res.checkoutUrl)) ? (res.invoiceUrl || res.checkoutUrl) : '';
      if (!url) {
        toast('Не удалось получить ссылку на оплату Stars');
        return;
      }
      vipCheckoutUrl = url;

      if (inTelegram && tg && typeof tg.openInvoice === 'function') {
        tg.openInvoice(url, async (status) => {
          if (status === 'paid') {
            toast('✅ Оплата прошла! Активируем VIP...');
            vipCheckoutUrl = '';
            setTimeout(() => initGame(false), 1200);
            setTimeout(() => initGame(false), 3500);
            setTimeout(() => initGame(false), 7000);
          } else if (status === 'cancelled') {
            toast('Оплата отменена');
          } else if (status === 'failed') {
            toast('Оплата не прошла. Попробуйте ещё раз.');
          } else {
            setTimeout(() => initGame(false), 1500);
          }
        });
      } else if (inTelegram && tg && typeof tg.openTelegramLink === 'function') {
        tg.openTelegramLink(url);
        toast('Открыт счёт на оплату Stars. После оплаты вернитесь в игру.');
        setTimeout(() => initGame(false), 4000);
      } else {
        if (typeof window.open === 'function') window.open(url, '_blank');
        toast('Счёт Stars открыт. После оплаты вернитесь в игру.');
        setTimeout(() => initGame(false), 5000);
      }
      updateVipUI();
    } catch (err) {
      if (err.data && err.data.state) applyState(err.data.state);
      toast(err.message || 'Не удалось создать оплату Stars');
    } finally {
      vipBuying = false;
    }
  }

// ---------- Лидеры ----------
  async function loadLeaderboard() {
    try {
      const data = await api('/api/leaderboard', {});
      const list = $('topList');
      list.textContent = '';
      if (!data.top.length) {
        const empty = document.createElement('div');
        empty.className = 'card small center muted';
        empty.textContent = 'Пока игроков нет — будьте первым!';
        list.appendChild(empty);
      }
      for (const row of data.top) {
        const item = document.createElement('div');
        item.className = 'top-row-item' + (row.you ? ' you' : '');

        const left = document.createElement('div');
        left.className = 'top-left';
        const medal = document.createElement('span');
        medal.textContent = row.rank === 1 ? '🥇' : row.rank === 2 ? '🥈' : row.rank === 3 ? '🥉' : '#' + row.rank;
        const name = document.createElement('span');
        name.className = 'top-name';
        name.textContent = row.name;
        left.appendChild(medal);
        left.appendChild(name);

        const score = document.createElement('div');
        score.className = 'top-score';
        score.textContent = fmt(row.score);

        item.appendChild(left);
        item.appendChild(score);
        list.appendChild(item);
      }
      $('topYou').textContent = `Ваше место: #${data.you.rank} из ${data.you.totalPlayers} игроков · Заработано за всё время: ${fmt(data.you.score)}`;
      myRank = data.you.rank;
      $('rankPill').textContent = 'Топ: #' + myRank;
    } catch (err) {
      toast(err.message || 'Не удалось загрузить топ');
    }
  }
  $('refreshTopBtn').addEventListener('click', loadLeaderboard);
  setInterval(() => { if (currentTab === 'top') loadLeaderboard(); }, 10000);

  $('modalBtn').addEventListener('click', () => $('modalOverlay').classList.add('hidden'));
  $('modalOverlay').addEventListener('click', (e) => { if (e.target === $('modalOverlay')) $('modalOverlay').classList.add('hidden'); });
  $('retryBtn').addEventListener('click', () => initGame(true));

  // ---------- Применение ответа сервера ----------
  window.__tapApi = api;
  window.__tapToast = toast;
  window.__tapApplyState = (s)=>applyState(s);
  function applyState(s) {
    if (!s || !s.ok) return;
    state = s;
    view.coins = s.coins;
    view.energy = s.energy;
    updateHeaderStatic();
    updateShopUI();
    updateBonusUI();
    updateVipUI();
  }

  let initInFlight = false;
  async function initGame(withModalCheck) {
    if (initInFlight) return;
    initInFlight = true;
    try {
      const res = await api('/api/init', { refCode: initialRefCode });
      applyState(res);
      buildShop();
      hideError();

      // Очистим ?ref= из адресной строки, чтобы не засчиталось повторно при обновлении
      if (window.history && window.history.replaceState && window.location.search.includes('ref=')) {
        window.history.replaceState({}, '', window.location.pathname);
      }

      if (withModalCheck && res.offlineEarned > 0) {
        showModal('🌙', 'С возвращением!', `Пока вас не было, мишка заработала +${fmt(res.offlineEarned)} монет!`, 'Забрать 🍊');
      }

      // Поддержка ссылки вида /?tab=bonus (кнопки бота открывают нужную вкладку)
      const tabParam = new URLSearchParams(window.location.search).get('tab');
      if (tabParam && ['game','shop','bonus','airdrop','top'].indexOf(tabParam) >= 0) {
        switchTab(tabParam);
      }
    } catch (err) {
      showError(err.message + (inTelegram ? '' : ' (Убедитесь, что сервер запущен через server.js)'));
    } finally {
      initInFlight = false;
    }
  }

  initGame(true);
})();
