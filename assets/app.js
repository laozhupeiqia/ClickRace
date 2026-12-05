/* ClickRace · 点击页
   - 按钮每次点击后随机换位置，点击处留一圈光晕
   - 点击先记在本地，按批 POST /api/click，成功后就地更新排行榜里的自己
   - 页面隐藏/关闭时用 sendBeacon 兜底 */

(() => {
  'use strict';

  const STORAGE_KEY = 'clickrace.playerId';
  const FLUSH_INTERVAL_MS = 700;
  const LEADERBOARD_INTERVAL_MS = 5000;
  const MAX_CPS = 60;

  // 本地静态页直连远程服务： index.html?api=http://101.34.89.104:8081
  // 直接双击（file://）打开时，默认连服务器那份
  const API_BASE = (() => {
    const fromQuery = new URLSearchParams(location.search).get('api');
    if (fromQuery) return fromQuery.replace(/\/+$/, '');
    return location.protocol === 'file:' ? 'http://101.34.89.104:8081' : '';
  })();

  const apiUrl = (path) => `${API_BASE}${path}`;

  const el = {
    button: document.getElementById('clickButton'),
    board: document.getElementById('leaderboard'),
    boardTotal: document.getElementById('boardTotal'),
    identity: document.getElementById('identity'),
    identityAvatar: document.getElementById('identityAvatar'),
    identityName: document.getElementById('identityName'),
    identityEdit: document.getElementById('identityEdit'),
    identityForm: document.getElementById('identityForm'),
    identityInput: document.getElementById('identityInput'),
    toast: document.getElementById('toast'),
  };

  const stage = document.getElementById('stage');

  const state = {
    playerId: '',
    serverTotal: 0,
    pending: 0,
    globalClicks: 0,
    displayName: '未命名',
    chosenName: null,
    batchStart: 0,
    sending: false,
    failures: 0,
    flushTimer: 0,
    leaderboardAt: 0,
    leaderboardTimer: 0,
    toastTimer: 0,
  };

  /* ---------- 本地身份 ---------- */

  function readPlayerId() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  }

  function writePlayerId(id) {
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      /* 隐私模式写不进去就不持久化，本次会话照常用 */
    }
  }

  function newPlayerId() {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }

    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function initIdentity() {
    const stored = readPlayerId();
    state.playerId = stored && /^[0-9a-f-]{36}$/i.test(stored) ? stored : newPlayerId();
    writePlayerId(state.playerId);
  }

  /* ---------- 渲染 ---------- */

  function formatNumber(value) {
    return Number(value || 0).toLocaleString('zh-CN');
  }

  function renderStats() {
    // 待上报的点击也算进去，视觉上不落后
    el.boardTotal.textContent = `全站 ${formatNumber(state.globalClicks + state.pending)} 次`;
  }

  function ownTotal() {
    return state.serverTotal + state.pending;
  }

  function setDisplayName(name) {
    state.displayName = (name || '').trim() || '未命名';
    el.identityName.textContent = state.displayName;
    el.identityAvatar.textContent = state.displayName.trim().slice(0, 1).toUpperCase();
    el.identityName.title = state.displayName;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600);
  }

  function rowNode(row) {
    const li = document.createElement('li');
    li.className = 'board-row';
    li.dataset.playerId = row.playerId;
    if (row.rank <= 3) li.classList.add('top');
    if (row.playerId === state.playerId) li.classList.add('is-me');

    const rank = document.createElement('span');
    rank.className = 'board-rank';
    rank.textContent = String(row.rank);

    const name = document.createElement('span');
    name.className = 'board-name';
    name.textContent = row.nickname;
    name.title = row.nickname;

    const score = document.createElement('span');
    score.className = 'board-score';
    score.textContent = formatNumber(row.totalClicks);

    li.append(rank, name, score);
    return li;
  }

  function renderLeaderboard(payload) {
    const entries = payload && Array.isArray(payload.entries) ? payload.entries : [];
    const me = payload ? payload.me : null;

    el.board.textContent = '';

    if (entries.length === 0 && !me) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = '还没有人上榜。';
      el.board.append(empty);
      return;
    }

    for (const row of entries) {
      el.board.append(rowNode(row));
    }

    // 自己的名次掉出前 10 时，补一行在末尾，保证总能看到自己的次数
    if (me) {
      const sep = document.createElement('li');
      sep.className = 'board-sep';
      sep.textContent = '···';
      el.board.append(sep);
      el.board.append(rowNode(me));
    }
  }

  function patchOwnScore() {
    const total = formatNumber(ownTotal());
    for (const row of el.board.querySelectorAll('.board-row')) {
      if (row.dataset.playerId === state.playerId) {
        const score = row.querySelector('.board-score');
        if (score) {
          score.textContent = total;
        }
      }
    }
  }

  /* ---------- 按钮位置 ---------- */

  function buttonSize() {
    return el.button.offsetWidth;
  }

  function topInset() {
    const chip = el.identity.getBoundingClientRect();
    return Math.max(12, Math.round(chip.height) + 18);
  }

  function placeButton(x, y) {
    el.button.style.left = `${Math.round(x)}px`;
    el.button.style.top = `${Math.round(y)}px`;
  }

  function centerButton() {
    const size = buttonSize();
    const x = Math.max(12, (stage.clientWidth - size) / 2);
    const y = Math.max(topInset(), (stage.clientHeight - size) / 2);
    placeButton(x, y);
  }

  function nextPosition() {
    const size = buttonSize();
    const minX = 12;
    const maxX = Math.max(minX, stage.clientWidth - size - 12);
    const minY = Math.min(topInset(), Math.max(12, stage.clientHeight - size - 12));
    const maxY = Math.max(minY, stage.clientHeight - size - 14);
    const currentX = el.button.offsetLeft;
    const currentY = el.button.offsetTop;

    let x = minX;
    let y = minY;

    // 尽量跳远一点，别在原地抖
    for (let attempt = 0; attempt < 12; attempt++) {
      x = minX + Math.random() * Math.max(0, maxX - minX);
      y = minY + Math.random() * Math.max(0, maxY - minY);
      if (Math.hypot(x - currentX, y - currentY) >= size * 0.8) {
        break;
      }
    }

    return { x, y };
  }

  function moveButton() {
    const spot = nextPosition();
    placeButton(spot.x, spot.y);
  }

  /* ---------- 点击反馈 ---------- */

  function clickPoint(event) {
    const rect = stage.getBoundingClientRect();
    const buttonRect = el.button.getBoundingClientRect();
    const hasPoint = event && event.clientX > 0 && event.clientY > 0;
    return {
      x: (hasPoint ? event.clientX : buttonRect.left + buttonRect.width / 2) - rect.left,
      y: (hasPoint ? event.clientY : buttonRect.top + buttonRect.height / 2) - rect.top,
    };
  }

  function spawnRipple(point) {
    const size = Math.max(90, Math.round(buttonSize() * 0.9));
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${point.x}px`;
    ripple.style.top = `${point.y}px`;
    stage.append(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  }

  function spawnPlus(point) {
    const plus = document.createElement('span');
    plus.className = 'float-plus';
    plus.textContent = '+1';
    plus.style.left = `${point.x}px`;
    plus.style.top = `${point.y - 14}px`;
    stage.append(plus);
    plus.addEventListener('animationend', () => plus.remove(), { once: true });
  }

  function onClick(event) {
    if (state.pending === 0) {
      state.batchStart = performance.now();
    }

    state.pending += 1;

    // 这一下立刻反映到排行榜里自己的那一行，不等网络
    patchOwnScore();
    renderStats();

    // 先按当前按钮位置算出爆点，再让按钮跳走
    const point = clickPoint(event);
    spawnRipple(point);
    spawnPlus(point);
    moveButton();

    scheduleFlush(FLUSH_INTERVAL_MS);
  }

  /* ---------- 上报 ---------- */

  function scheduleFlush(delay) {
    if (state.flushTimer) {
      return;
    }

    state.flushTimer = window.setTimeout(() => {
      state.flushTimer = 0;
      void flush();
    }, delay);
  }

  function buildPayload(clicks, elapsedMs) {
    const seconds = Math.max(elapsedMs, 250) / 1000;
    const payload = {
      playerId: state.playerId,
      clicks,
      cps: Number(Math.min(MAX_CPS, clicks / seconds).toFixed(2)),
      elapsedMs,
      clientTs: new Date().toISOString(),
    };

    // 还没产生记录时改的名字，随第一次上报一起落库
    if (state.chosenName) {
      payload.nickname = state.chosenName;
    }

    return payload;
  }

  async function flush() {
    if (state.sending || state.pending === 0) {
      return;
    }

    const clicks = state.pending;
    const elapsedMs = Math.max(0, Math.round(performance.now() - state.batchStart));
    const payload = buildPayload(clicks, elapsedMs);

    state.pending -= clicks;
    state.sending = true;

    try {
      const response = await fetch(apiUrl('/api/click'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      state.serverTotal = data.totalClicks;
      state.globalClicks += clicks;
      state.failures = 0;
      state.chosenName = null;

      setDisplayName(data.nickname);
      renderStats();

      // 自己的分数先就地更新，随后立刻拉一次榜单（别人可能也在点）
      patchOwnScore();
      queueLeaderboardRefresh(80);
    } catch (error) {
      // 没送出去的点击塞回去，等网络恢复再补
      state.pending += clicks;
      state.failures += 1;
      renderStats();
      patchOwnScore();
      if (state.failures === 1) {
        showToast('连不上服务器，点击先记在本机，会自动补交。');
      }
      scheduleFlush(Math.min(8000, 600 * 2 ** Math.min(state.failures, 4)));
    } finally {
      state.sending = false;
    }
  }

  function flushOnHide() {
    if (state.pending === 0) {
      return;
    }

    const clicks = state.pending;
    const elapsedMs = Math.max(0, Math.round(performance.now() - state.batchStart));
    const payload = buildPayload(clicks, elapsedMs);
    state.pending = 0;

    const body = JSON.stringify(payload);
    if (navigator.sendBeacon && navigator.sendBeacon(apiUrl('/api/click'), new Blob([body], { type: 'application/json' }))) {
      return;
    }

    fetch(apiUrl('/api/click'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {
      /* 页面已经在关闭，失败也没法再提示 */
    });
  }

  /* ---------- 排行榜 ---------- */

  async function refreshLeaderboard() {
    state.leaderboardAt = performance.now();
    try {
      const response = await fetch(apiUrl(`/api/leaderboard?limit=10&playerId=${encodeURIComponent(state.playerId)}`));
      if (!response.ok) {
        return;
      }
      renderLeaderboard(await response.json());
    } catch {
      /* 排行榜失败不打扰用户 */
    }
  }

  function queueLeaderboardRefresh(delay) {
    clearTimeout(state.leaderboardTimer);
    state.leaderboardTimer = window.setTimeout(() => {
      void refreshLeaderboard();
    }, delay);
  }

  async function refreshStats() {
    try {
      const response = await fetch(apiUrl('/api/stats'));
      if (!response.ok) {
        return;
      }
      const stats = await response.json();
      state.globalClicks = stats.totalClicks || 0;
      renderStats();
    } catch {
      /* 首屏统计失败不影响点击 */
    }
  }

  async function loadProfile() {
    try {
      const response = await fetch(apiUrl(`/api/players/${encodeURIComponent(state.playerId)}`));
      if (response.status === 204) {
        return; // 这台设备还没点过，名字等第一次点击由服务端生成
      }
      if (!response.ok) {
        return;
      }
      const profile = await response.json();
      state.serverTotal = profile.totalClicks || 0;
      setDisplayName(profile.nickname);
    } catch {
      /* 新玩家或离线，首点会重新建立记录 */
    }
  }

  /* ---------- 改名 ---------- */

  function openRenameForm() {
    if (!el.identityForm.hidden) {
      return;
    }

    el.identityInput.value = state.displayName === '未命名' ? '' : state.displayName;
    el.identity.hidden = true;
    el.identityForm.hidden = false;
    el.identityInput.focus();
    el.identityInput.select();
  }

  function closeRenameForm() {
    el.identityForm.hidden = true;
    el.identity.hidden = false;
  }

  async function saveRename(event) {
    event.preventDefault();
    const value = el.identityInput.value.trim().slice(0, 24);
    if (!value) {
      closeRenameForm();
      return;
    }

    try {
      const response = await fetch(apiUrl(`/api/players/${encodeURIComponent(state.playerId)}/nickname`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: value }),
      });

      if (response.status === 204) {
        // 这台设备还没产生记录：先记在本地，等第一次点击时随上报一起创建
        state.chosenName = value;
        setDisplayName(value);
        closeRenameForm();
        showToast('名字已保存，点一下按钮就生效。');
        return;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const profile = await response.json();
      state.chosenName = null;
      setDisplayName(profile.nickname);
      closeRenameForm();
      showToast('名字已更新，点击次数仍然记在这台设备上。');
      queueLeaderboardRefresh(200);
    } catch (error) {
      showToast(`改名失败：${error.message}`);
    }
  }

  /* ---------- 事件 ---------- */

  el.button.addEventListener('click', onClick);
  el.identityEdit.addEventListener('click', openRenameForm);
  el.identityForm.addEventListener('submit', saveRename);
  el.identityInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeRenameForm();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushOnHide();
    } else {
      void refreshLeaderboard();
      void refreshStats();
    }
  });

  window.addEventListener('pagehide', flushOnHide);
  window.addEventListener('online', () => scheduleFlush(0));
  window.addEventListener('resize', () => centerButton());

  window.setInterval(() => {
    if (!document.hidden) {
      void refreshLeaderboard();
    }
  }, LEADERBOARD_INTERVAL_MS);

  window.setInterval(() => {
    if (!document.hidden) {
      void refreshStats();
    }
  }, 30000);

  /* ---------- 启动 ---------- */

  initIdentity();
  centerButton();
  renderStats();
  void loadProfile();
  void refreshLeaderboard();
  void refreshStats();

  // 字体加载完按钮宽度可能变，再摆一次
  window.requestAnimationFrame(() => centerButton());
})();
