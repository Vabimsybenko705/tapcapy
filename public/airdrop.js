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
    } catch (err) {
      if (err.data && err.data.state && applyState) applyState(err.data.state);
      toast(err.message || 'Не удалось выполнить задание');
    }
  }

  function renderTasks() {
    const list = $('tasksList');
    const state = getState();
    if (!list || !state) return;
    list.textContent = '';
    (state.tasks || []).forEach(t => {
      const card = document.createElement('div'); card.className = 'shop-card';
      const icon = document.createElement('div'); icon.className = 'shop-icon'; icon.textContent = t.claimed ? '✅' : '🎯';
      const info = document.createElement('div'); info.className = 'shop-info';
      const name = document.createElement('div'); name.className = 'shop-name'; name.textContent = t.title;
      const desc = document.createElement('div'); desc.className = 'shop-desc'; desc.textContent = 'Награда: +' + fmt(t.reward || 0) + ' $MISHKA';
      info.appendChild(name); info.appendChild(desc);
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'buy-btn';
      if (t.claimed) {
        btn.textContent = 'Получено';
        btn.disabled = true;
        btn.classList.add('disabled');
      } else {
        btn.textContent = 'Забрать';
        btn.addEventListener('click', () => claimTask(t.id));
      }
      card.appendChild(icon); card.appendChild(info); card.appendChild(btn); list.appendChild(card);
    });
    const st = $('airdropStatus');
    if (st) st.innerHTML = '<div class="stat-pill" style="background:#fff3e3;color:#b85a00;border:1px solid #ffd9b0;">' + ((state.config && state.config.listingStatus) || 'Скоро листинг') + '</div>';
  }

  window.renderAirdrop = function () {
    renderTokenomics();
    renderTasks();
    initTonConnect();
  };
})();
