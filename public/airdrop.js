(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Math.floor(Number(n) || 0).toLocaleString('ru-RU');

  let tonConnectUI = null;

  function getState() { return window.__tapState || null; }
  function getApi() { return window.__tapApi || null; }
  function getToast() { return window.__tapToast || ((m) => alert(m)); }
  function getApplyState() { return window.__tapApplyState || null; }

  function initTonConnect() {
    try {
      if (tonConnectUI) return tonConnectUI;
      if (!window.TON_CONNECT_UI || !window.TON_CONNECT_UI.TonConnectUI) return null;
      tonConnectUI = new window.TON_CONNECT_UI.TonConnectUI({
        manifestUrl: window.location.origin + '/tonconnect-manifest.json',
        buttonRootId: 'tonConnectRoot'
      });
      tonConnectUI.onStatusChange(wallet => {
        const el = $('walletStatus');
        if (el) el.textContent = wallet && wallet.account
          ? ('Кошелёк подключён: ' + wallet.account.address.slice(0, 6) + '...' + wallet.account.address.slice(-4))
          : 'Кошелёк не подключён';
      });
      return tonConnectUI;
    } catch (e) {
      const el = $('walletStatus');
      if (el) el.textContent = 'TON Connect будет доступен после настройки manifest.';
      return null;
    }
  }

  function renderTokenomics() {
    const box = $('tokenomicsBox');
    const state = getState();
    if (!box || !state) return;
    const t = state.tokenomics;
    if (!t) { box.textContent = 'Токеномика скоро появится.'; return; }
    box.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'small';
    head.style.marginBottom = '10px';
    head.textContent = 'Сеть: ' + (t.network || 'TON') + ' | Символ: $' + (t.symbol || 'MISHKA') + ' | Total Supply: ' + fmt(t.totalSupply || 0);
    box.appendChild(head);
    (t.distribution || []).forEach(d => {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.padding = '8px 0';
      row.style.borderBottom = '1px solid #f0e6da';
      const l = document.createElement('span'); l.textContent = d.label;
      const r = document.createElement('b'); r.textContent = d.percent + '%';
      row.appendChild(l); row.appendChild(r); box.appendChild(row);
    });
    const note = document.createElement('div');
    note.className = 'muted small';
    note.style.marginTop = '10px';
    note.textContent = 'План распределения. Реальный airdrop/листинг будут объявлены отдельно.';
    box.appendChild(note);
  }

  async function claimTask(taskId) {
    const api = getApi();
    const toast = getToast();
    const applyState = getApplyState();
    if (!api) return;
    try {
      const res = await api('/api/task/claim', { taskId });
      if (applyState) applyState(res);
      toast('Награда получена! +' + fmt(res.claimedTaskReward || 0) + ' $MISHKA');
      renderTasks();
      renderPartnerTasks();
    } catch (err) {
      if (err.data && err.data.state && applyState) applyState(err.data.state);
      toast(err.message || 'Не удалось выполнить задание');
    }
  }

  function renderTaskList(containerId, tasks) {
    const list = $(containerId);
    const state = getState();
    if (!list || !state) return;
    list.textContent = '';
    (tasks || []).forEach(t => {
      const card = document.createElement('div'); card.className = 'shop-card';
      const icon = document.createElement('div'); icon.className = 'shop-icon'; icon.textContent = t.claimed ? '✅' : (t.url ? '🤝' : '🎯');
      const info = document.createElement('div'); info.className = 'shop-info';
      const name = document.createElement('div'); name.className = 'shop-name'; name.textContent = t.title;
      const desc = document.createElement('div'); desc.className = 'shop-desc'; desc.textContent = 'Награда: +' + fmt(t.reward || 0) + ' $MISHKA' + (t.note ? ' · ' + t.note : '');
      info.appendChild(name); info.appendChild(desc);
      const actions = document.createElement('div'); actions.style.display='flex'; actions.style.gap='8px'; actions.style.flexDirection='column';
      if (t.url && !t.claimed) {
        const openBtn = document.createElement('button'); openBtn.type='button'; openBtn.className='secondary-btn'; openBtn.style.padding='8px 10px'; openBtn.style.fontSize='12px'; openBtn.textContent='Открыть';
        openBtn.addEventListener('click', () => { window.open(t.url, '_blank'); });
        actions.appendChild(openBtn);
      }
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'buy-btn';
      if (t.claimed) { btn.textContent = 'Получено'; btn.disabled = true; btn.classList.add('disabled'); }
      else { btn.textContent = 'Забрать'; btn.addEventListener('click', () => claimTask(t.id)); }
      actions.appendChild(btn);
      card.appendChild(icon); card.appendChild(info); card.appendChild(actions); list.appendChild(card);
    });
  }

  function renderTasks() {
    const state = getState();
    renderTaskList('tasksList', (state && state.tasks) || []);
  }
  function renderPartnerTasks() {
    const state = getState();
    renderTaskList('partnerTasksList', (state && state.partnerTasks) || []);
  }

  async function buyShopItem(itemId) {
    const api = getApi();
    const toast = getToast();
    const applyState = getApplyState();
    if (!api) return;
    try {
      toast('Создаём счёт Stars...');
      const res = await api('/api/donate', { itemId, provider: 'stars' });
      const url = (res && (res.invoiceUrl || res.checkoutUrl)) ? (res.invoiceUrl || res.checkoutUrl) : '';
      if (!url) { toast('Не удалось получить счёт Stars'); return; }
      const tg = (window.Telegram && window.Telegram.WebApp) ? window.Telegram.WebApp : null;
      const inTelegram = !!(tg && tg.initData);
      if (inTelegram && tg && typeof tg.openInvoice === 'function') {
        tg.openInvoice(url, (status) => {
          if (status === 'paid') {
            toast('✅ Оплата прошла! Начисляем покупку...');
            setTimeout(() => window.location.reload(), 1200);
          } else if (status === 'cancelled') toast('Оплата отменена');
          else if (status === 'failed') toast('Оплата не прошла');
        });
      } else {
        window.open(url, '_blank');
        toast('Счёт открыт. После оплаты вернитесь в игру.');
      }
    } catch (err) {
      if (err.data && err.data.state && applyState) applyState(err.data.state);
      toast(err.message || 'Не удалось создать оплату');
    }
  }

  function renderStarsShop() {
    const state = getState();
    if (!state) return;
    const offerBox = $('dailyOfferBox');
    const list = $('starsShopList');
    const offer = state.dailyOffer;
    if (offerBox) {
      offerBox.innerHTML = '';
      if (offer) {
        const card = document.createElement('div');
        card.className = 'shop-card';
        card.style.border = '2px solid #ffb25a';
        card.style.background = 'linear-gradient(180deg,#fff7ea,#ffefda)';
        const icon = document.createElement('div'); icon.className='shop-icon'; icon.textContent='🔥';
        const info = document.createElement('div'); info.className='shop-info';
        const name = document.createElement('div'); name.className='shop-name'; name.textContent='Ежедневное предложение: ' + offer.name;
        const desc = document.createElement('div'); desc.className='shop-desc'; desc.textContent = offer.desc + ' · Скидка -' + offer.discountPercent + '% (только сегодня)';
        info.appendChild(name); info.appendChild(desc);
        const btn = document.createElement('button'); btn.type='button'; btn.className='buy-btn'; btn.textContent = 'Купить за ' + fmt(offer.stars) + ' ⭐';
        btn.addEventListener('click', () => buyShopItem(offer.itemId));
        card.appendChild(icon); card.appendChild(info); card.appendChild(btn);
        offerBox.appendChild(card);
      }
    }
    if (list) {
      list.textContent = '';
      (state.shopItems || []).forEach(item => {
        const card = document.createElement('div'); card.className='shop-card';
        const icon = document.createElement('div'); icon.className='shop-icon'; icon.textContent = item.type==='boost' ? '🚀' : (item.id.includes('energy') ? '⚡' : '🎁');
        const info = document.createElement('div'); info.className='shop-info';
        const name = document.createElement('div'); name.className='shop-name'; name.textContent=item.name;
        const desc = document.createElement('div'); desc.className='shop-desc'; desc.textContent=item.desc;
        info.appendChild(name); info.appendChild(desc);
        const btn = document.createElement('button'); btn.type='button'; btn.className='buy-btn'; btn.textContent='Купить за ' + fmt(item.stars) + ' ⭐';
        btn.addEventListener('click', () => buyShopItem(item.id));
        card.appendChild(icon); card.appendChild(info); card.appendChild(btn);
        list.appendChild(card);
      });
    }
  }

  window.renderAirdrop = function () {
    renderTokenomics();
    renderTasks();
    renderPartnerTasks();
    initTonConnect();
  };
  window.renderStarsShop = renderStarsShop;
})();
