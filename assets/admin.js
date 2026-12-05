/* ClickRace · 管理后台
   只看三件事：每天谁点了、累计谁最多、最近发生了什么（防作弊看 IP 与 CPS）。 */

(() => {
  'use strict';

  const TOKEN_KEY = 'clickrace.adminToken';
  const REFRESH_MS = 10000;
  const SUSPICIOUS_CPS = 18;

  // 本地静态页直连远程服务： admin.html?api=http://101.34.89.104:8081
  const API_BASE = (() => {
    const fromQuery = new URLSearchParams(location.search).get('api');
    if (fromQuery) return fromQuery.replace(/\/+$/, '');
    return location.protocol === 'file:' ? 'http://101.34.89.104:8081' : '';
  })();

  const apiUrl = (path) => `${API_BASE}${path}`;

  const el = {
    gate: document.getElementById('gate'),
    gateForm: document.getElementById('gateForm'),
    token: document.getElementById('token'),
    gateError: document.getElementById('gateError'),
    gateSubmit: document.getElementById('gateSubmit'),
    dashboard: document.getElementById('dashboard'),
    updatedAt: document.getElementById('updatedAt'),
    dbStatus: document.getElementById('dbStatus'),
    refreshBtn: document.getElementById('refreshBtn'),
    autoRefresh: document.getElementById('autoRefresh'),
    logoutBtn: document.getElementById('logoutBtn'),

    kpiTotalClicks: document.getElementById('kpiTotalClicks'),
    kpiBatches: document.getElementById('kpiBatches'),
    kpiPlayers: document.getElementById('kpiPlayers'),
    kpiAvg: document.getElementById('kpiAvg'),
    kpiTodayClicks: document.getElementById('kpiTodayClicks'),
    kpiTodayPlayers: document.getElementById('kpiTodayPlayers'),

    dateChips: document.getElementById('dateChips'),
    dailyBody: document.getElementById('dailyBody'),
    dailyFoot: document.getElementById('dailyFoot'),

    topBody: document.getElementById('topBody'),
    recentBody: document.getElementById('recentBody'),
    toast: document.getElementById('toast'),
  };

  const state = {
    token: '',
    dates: [],
    selectedDate: null,
    loading: false,
    refreshTimer: 0,
    healthTimer: 0,
    toastTimer: 0,
  };

  /* ---------- 工具 ---------- */

  function formatNumber(value) {
    return Number(value || 0).toLocaleString('zh-CN');
  }

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function localToday() {
    const now = new Date();
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  function formatClock(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '—' : `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatHourMinute(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '—' : `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2800);
  }

  function emptyRow(tbody, columns, text) {
    tbody.textContent = '';
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = columns;
    td.className = 'empty';
    td.textContent = text;
    tr.append(td);
    tbody.append(tr);
  }

  function avatarNode(nickname, index) {
    const span = document.createElement('span');
    span.className = index % 2 === 1 ? 'avatar alt' : 'avatar';
    span.textContent = (nickname || '?').trim().slice(0, 1).toUpperCase();
    return span;
  }

  function playerCell(nickname, index) {
    const cell = document.createElement('div');
    cell.className = 'player-cell';
    cell.append(avatarNode(nickname, index));
    const name = document.createElement('span');
    name.textContent = nickname;
    cell.append(name);
    return cell;
  }

  /* ---------- 登录 ---------- */

  function readToken() {
    try {
      return sessionStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  function writeToken(token) {
    try {
      if (token) sessionStorage.setItem(TOKEN_KEY, token);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* 隐私模式忽略 */
    }
  }

  function showGate(message) {
    el.dashboard.hidden = true;
    el.gate.hidden = false;
    el.gateError.textContent = message || '';
    el.token.focus();
  }

  function showDashboard() {
    el.gate.hidden = true;
    el.dashboard.hidden = false;
  }

  async function verifyToken(token) {
    const response = await fetch(apiUrl('/api/admin/verify'), {
      method: 'POST',
      headers: { 'X-Admin-Token': token, 'Content-Type': 'application/json' },
    });
    return response.ok;
  }

  async function api(path) {
    const response = await fetch(apiUrl(path), {
      headers: { 'X-Admin-Token': state.token, 'Content-Type': 'application/json' },
    });

    if (response.status === 401) {
      const error = new Error('口令无效');
      error.unauthorized = true;
      throw error;
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return response.json();
  }

  el.gateForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = el.token.value.trim();
    if (!token) {
      el.gateError.textContent = '请输入口令。';
      return;
    }

    el.gateSubmit.disabled = true;
    el.gateError.textContent = '';

    try {
      if (!(await verifyToken(token))) {
        el.gateError.textContent = '口令不对。';
        return;
      }

      state.token = token;
      writeToken(token);
      showDashboard();
      await loadAll();
      startAutoRefresh();
    } catch (error) {
      el.gateError.textContent = `连接后端失败：${error.message}`;
    } finally {
      el.gateSubmit.disabled = false;
    }
  });

  el.token.addEventListener('input', () => {
    el.gateError.textContent = '';
  });

  el.logoutBtn.addEventListener('click', () => {
    state.token = '';
    writeToken('');
    stopAutoRefresh();
    el.token.value = '';
    showGate('已退出。');
  });

  function handleUnauthorized() {
    state.token = '';
    writeToken('');
    stopAutoRefresh();
    showGate('登录已失效，请重新输入口令。');
  }

  /* ---------- 渲染 ---------- */

  function renderSummary(data) {
    const totalClicks = Number(data.totalClicks) || 0;
    const players = Number(data.totalPlayers) || 0;

    el.kpiTotalClicks.textContent = formatNumber(totalClicks);
    el.kpiBatches.textContent = `共 ${formatNumber(data.totalBatches)} 批上报`;
    el.kpiPlayers.textContent = formatNumber(players);
    el.kpiAvg.textContent = players > 0 ? `人均 ${formatNumber(Math.round(totalClicks / players))} 次` : '还没有玩家';
    el.kpiTodayClicks.textContent = formatNumber(data.todayClicks);
    el.kpiTodayPlayers.textContent = `今日活跃 ${formatNumber(data.todayPlayers)} 人`;
    el.updatedAt.textContent = `更新于 ${formatClock(data.generatedAt)}`;
  }

  function renderDates(dates) {
    state.dates = dates;
    el.dateChips.textContent = '';

    if (dates.length === 0) {
      const span = document.createElement('span');
      span.className = 'hint';
      span.textContent = '还没有点击数据';
      el.dateChips.append(span);
      return;
    }

    const today = localToday();
    for (const item of dates) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.dataset.date = item.date;
      button.title = `${item.date} · ${formatNumber(item.clicks)} 次 · ${formatNumber(item.players)} 人`;
      button.textContent = item.date === today ? '今天' : item.date.slice(5);
      if (item.date === state.selectedDate) {
        button.classList.add('is-active');
      }
      button.addEventListener('click', () => {
        state.selectedDate = item.date;
        for (const chip of el.dateChips.querySelectorAll('.chip')) {
          chip.classList.toggle('is-active', chip.dataset.date === item.date);
        }
        void loadDaily(item.date);
      });
      el.dateChips.append(button);
    }
  }

  async function loadDaily(date) {
    if (!date) {
      emptyRow(el.dailyBody, 6, '还没有点击数据。');
      el.dailyFoot.textContent = '—';
      return;
    }

    try {
      const detail = await api(`/api/admin/daily?date=${encodeURIComponent(date)}`);
      renderDaily(detail);
    } catch (error) {
      if (error.unauthorized) {
        handleUnauthorized();
        return;
      }
      showToast(`明细加载失败：${error.message}`);
    }
  }

  function renderDaily(detail) {
    const rows = detail.items || [];
    el.dailyBody.textContent = '';

    if (rows.length === 0) {
      emptyRow(el.dailyBody, 6, `${detail.date} 还没有人点击。`);
    }

    rows.forEach((row, index) => {
      const tr = document.createElement('tr');

      const player = document.createElement('td');
      player.append(playerCell(row.nickname, index));

      const clicks = document.createElement('td');
      clicks.className = 'num strong';
      clicks.textContent = formatNumber(row.clicks);

      const cps = document.createElement('td');
      cps.className = 'num';
      const high = Number(row.bestCps) > SUSPICIOUS_CPS;
      cps.classList.add(high ? 'warn' : 'muted');
      cps.textContent = `${(Number(row.bestCps) || 0).toFixed(1)}`;

      const first = document.createElement('td');
      first.className = 'muted';
      first.textContent = formatHourMinute(row.firstAt);

      const last = document.createElement('td');
      last.className = 'muted';
      last.textContent = formatHourMinute(row.lastAt);

      const ip = document.createElement('td');
      ip.className = 'ip';
      ip.textContent = row.ips || '—';

      tr.append(player, clicks, cps, first, last, ip);
      el.dailyBody.append(tr);
    });

    el.dailyFoot.textContent = rows.length === 0
      ? '—'
      : `${detail.date} · ${formatNumber(detail.totalPlayers)} 人 · 合计 ${formatNumber(detail.totalClicks)} 次 · ${formatNumber(detail.totalBatches)} 批`;
  }

  function renderTop(rows) {
    el.topBody.textContent = '';

    if (!rows.length) {
      emptyRow(el.topBody, 3, '还没有人上榜。');
      return;
    }

    rows.forEach((row, index) => {
      const tr = document.createElement('tr');
      if (index === 0) tr.classList.add('is-top');

      const rank = document.createElement('td');
      rank.className = 'muted';
      rank.textContent = `#${row.rank}`;

      const player = document.createElement('td');
      player.append(playerCell(row.nickname, index));

      const clicks = document.createElement('td');
      clicks.className = 'num strong';
      clicks.textContent = formatNumber(row.totalClicks);

      tr.append(rank, player, clicks);
      el.topBody.append(tr);
    });
  }

  function renderRecent(rows) {
    el.recentBody.textContent = '';

    if (!rows.length) {
      emptyRow(el.recentBody, 5, '还没有点击记录。');
      return;
    }

    rows.forEach((row) => {
      const tr = document.createElement('tr');

      const time = document.createElement('td');
      time.className = 'muted';
      time.textContent = formatClock(row.serverAt);

      const player = document.createElement('td');
      player.textContent = row.nickname;

      const clicks = document.createElement('td');
      clicks.className = 'num';
      clicks.textContent = `+${formatNumber(row.clicks)}`;

      const cps = document.createElement('td');
      cps.className = 'num';
      cps.classList.add(Number(row.cps) > SUSPICIOUS_CPS ? 'warn' : 'muted');
      cps.textContent = `${(Number(row.cps) || 0).toFixed(1)}`;

      const ip = document.createElement('td');
      ip.className = 'ip';
      ip.textContent = row.ip || '—';

      tr.append(time, player, clicks, cps, ip);
      el.recentBody.append(tr);
    });
  }

  async function loadHealth() {
    try {
      const response = await fetch(apiUrl('/api/health'));
      const health = await response.json();
      el.dbStatus.classList.toggle('good', Boolean(health.databaseOk));
      el.dbStatus.classList.toggle('bad', !health.databaseOk);
      el.dbStatus.textContent = health.databaseOk
        ? `MySQL ${health.databaseVersion || ''} · 正常`
        : '数据库异常';
    } catch {
      el.dbStatus.classList.remove('good');
      el.dbStatus.classList.add('bad');
      el.dbStatus.textContent = '数据库异常';
    }
  }

  /* ---------- 加载 ---------- */

  async function loadAll() {
    if (state.loading) {
      return;
    }

    state.loading = true;
    el.refreshBtn.disabled = true;

    try {
      const [summary, dates, top, recent] = await Promise.all([
        api('/api/admin/summary'),
        api('/api/admin/dates?days=30'),
        api('/api/admin/leaderboard?limit=10'),
        api('/api/admin/recent?limit=20'),
      ]);

      renderSummary(summary);
      renderTop(top);
      renderRecent(recent);

      const known = dates.some((item) => item.date === state.selectedDate);
      state.selectedDate = known ? state.selectedDate : (dates[0]?.date || null);
      renderDates(dates);
      await loadDaily(state.selectedDate);
      await loadHealth();
    } catch (error) {
      if (error.unauthorized) {
        handleUnauthorized();
        return;
      }
      showToast(`加载失败：${error.message}`);
    } finally {
      state.loading = false;
      el.refreshBtn.disabled = false;
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    if (!el.autoRefresh.checked) return;

    state.refreshTimer = window.setInterval(() => {
      if (!document.hidden) void loadAll();
    }, REFRESH_MS);

    state.healthTimer = window.setInterval(() => {
      if (!document.hidden) void loadHealth();
    }, REFRESH_MS * 3);
  }

  function stopAutoRefresh() {
    clearInterval(state.refreshTimer);
    clearInterval(state.healthTimer);
    state.refreshTimer = 0;
    state.healthTimer = 0;
  }

  el.refreshBtn.addEventListener('click', () => {
    void loadAll();
  });

  el.autoRefresh.addEventListener('change', () => {
    if (!el.dashboard.hidden) startAutoRefresh();
  });

  /* ---------- 启动 ---------- */

  (async () => {
    state.token = readToken();
    if (!state.token) {
      showGate('');
      return;
    }

    try {
      if (await verifyToken(state.token)) {
        showDashboard();
        await loadAll();
        startAutoRefresh();
        return;
      }
    } catch {
      /* 后端没起来也先去登录门 */
    }

    state.token = '';
    writeToken('');
    showGate('');
  })();
})();
