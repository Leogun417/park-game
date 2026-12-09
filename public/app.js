'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

let token = localStorage.getItem('q_token') || '';
let adminToken = localStorage.getItem('q_admin_token') || '';
let me = null;
let models = [];
let baseRate = 20;
let cars = [];
let slots = [];
let rank = [];
let ledger = [];
let messages = [];
let overview = null;
let es = null;
let currentTab = 'home';

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const useAdmin = path.startsWith('/api/admin/') && path !== '/api/admin/login';
  const t = useAdmin ? adminToken : token;
  if (t) headers.Authorization = 'Bearer ' + t;
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* 空响应 */ }
  if (!res.ok) throw new Error(data.error || ('请求失败 ' + res.status));
  return data;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmt(ts) {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function carImg(m, cls) {
  if (!m || !m.image) return '';
  return '<img class="' + (cls || 'car-thumb') + '" src="' + esc(m.image) +
    '" alt="' + esc(m.name) + '" loading="lazy" onerror="this.style.display=\'none\'">';
}

function toast(msg, warn) {
  const box = $('#toast-area');
  const el = document.createElement('div');
  el.className = 'toast' + (warn ? ' warn' : '');
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function authMsg(msg) {
  $('#auth-msg').textContent = msg || '';
}

function setAuthTab(name) {
  $$('[data-auth]').forEach(b => b.classList.toggle('active', b.dataset.auth === name));
  ['enter', 'admin'].forEach(n => {
    $('#form-' + n).classList.toggle('hidden', n !== name);
  });
  authMsg('');
}

function updateHeader() {
  if (!me) return;
  $('#me-nick').textContent = me.nickname;
  $('#me-coins').textContent = me.coins.toLocaleString('zh-CN');
}

function switchTab(name) {
  currentTab = name;
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
}

function localLogout() {
  token = '';
  adminToken = '';
  localStorage.removeItem('q_token');
  localStorage.removeItem('q_admin_token');
  if (es) { es.close(); es = null; }
  $('#app').classList.add('hidden');
  $('#admin-page').classList.add('hidden');
  $('#auth').classList.remove('hidden');
}

// ---------------- 登录 / 初始化 ----------------

async function enterApp() {
  const d = await api('/api/me');
  me = d.player;
  $('#auth').classList.add('hidden');
  $('#admin-page').classList.add('hidden');
  $('#app').classList.remove('hidden');
  updateHeader();
  await loadAll();
  connectSse();
}

async function loadAll() {
  if (!token) return;
  try {
    const [meD, carsD, slotsD, rankD, ledgerD, msgD] = await Promise.all([
      api('/api/me'), api('/api/cars'), api('/api/slots'),
      api('/api/leaderboard'), api('/api/ledger'), api('/api/messages')
    ]);
    me = meD.player;
    cars = carsD.cars;
    models = carsD.models;
    baseRate = carsD.baseRate || 20;
    slots = slotsD.slots;
    rank = rankD.list;
    ledger = ledgerD.list;
    messages = msgD.list;
    updateHeader();
    renderAll();
    if (adminToken) await loadAdmin();
  } catch (e) {
    if (e.message.includes('登录')) {
      localLogout();
      authMsg('登录已过期，请重新登录');
    }
  }
}

async function loadAdmin() {
  try {
    overview = await api('/api/admin/overview');
  } catch (e) {
    overview = null;
  }
  renderAdminPage();
}

// 管理台可见时刷新管理数据，否则刷新玩家数据
function refreshAdminView() {
  if ($('#admin-page').classList.contains('hidden')) loadAll();
  else loadAdmin();
}

// ---------------- 管理台（独立于玩家账号） ----------------

function showAdminPage() {
  $('#auth').classList.add('hidden');
  $('#app').classList.add('hidden');
  $('#admin-page').classList.remove('hidden');
  loadAdmin();
}

function hideAdminPage() {
  $('#admin-page').classList.add('hidden');
  if (me) {
    $('#app').classList.remove('hidden');
  } else {
    $('#auth').classList.remove('hidden');
    setAuthTab('enter');
  }
}

async function copyCode(code) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(code);
    } else {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    toast('已复制 ' + code);
  } catch (e) {
    toast('复制失败，请长按选中手动复制', true);
  }
}

function connectSse() {
  if (es) es.close();
  es = new EventSource('/api/events?token=' + encodeURIComponent(token));
  es.onmessage = (e) => {
    let d;
    try { d = JSON.parse(e.data); } catch (err) { return; }
    if (d.type === 'income') {
      toast('💰 停车收益 +' + d.amount + '（共 ' + d.total + '）');
    } else if (d.type === 'parked') {
      toast('🅿️ ' + d.by + ' 停进了你的 ' + (d.slotIndex + 1) + ' 号位' + (d.self ? '（自己的车位）' : ''), d.self);
    } else if (d.type === 'ticketed') {
      toast('🧾 ' + d.by + ' 贴了你的条' + (d.fine ? '，罚金 ' + d.fine : '') + (d.message ? '：' + d.message : ''));
    } else if (d.type === 'adjust') {
      toast('🎁 管理员调整 ' + (d.amount > 0 ? '+' : '') + d.amount);
    }
    loadAll();
  };
}

// ---------------- 渲染 ----------------

function renderAll() {
  if (!me) return;
  renderHome();
  renderLots();
  renderGarage();
  renderRank();
  renderLedger();
  renderSettings();
}

function renderHome() {
  const mySlots = slots.filter(s => s.ownerId === me.id);
  const idleCars = cars.filter(c => c.status === 'IDLE');
  const occupiedByOthers = mySlots.filter(s => s.car && s.car.ownerId !== me.id);
  const myParked = cars.filter(c => c.status === 'PARKED');

  let html = '<h2>我的停车场 <span class="hint">每人 3 个车位 · 自己的车都能停</span></h2>';
  html += '<div class="stat-line"><span>空闲车辆 <b>' + idleCars.length + '</b></span>' +
    '<span>停车中 <b>' + myParked.length + '</b></span>' +
    '<span>被占车位 <b>' + occupiedByOthers.length + '/3</b></span></div>';
  html += '<div class="grid cols-3">';

  mySlots.forEach(s => {
    if (!s.car) {
      html += '<div class="card empty"><div class="title">' + (s.index + 1) + ' 号位 <span class="badge">空位</span></div>' +
        '<div class="sub">可以停自己的车，也可以等朋友来停</div>' +
        '<div class="actions"><button class="btn primary" data-park-slot="' + s.id + '">去停车</button></div></div>';
    } else {
      const c = s.car;
      const self = c.ownerId === me.id;
      html += '<div class="card"><div class="title">' + (s.index + 1) + ' 号位 ' +
        '<span class="badge ' + (self ? 'self' : 'parked') + '">' + (self ? '自己的车' : '被占') + '</span></div>' +
        '<div class="row"><span>' + carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' + '</span><span class="sub">' + esc(c.ownerNickname) + '</span></div>' +
        '<div class="row"><span class="sub">已产生</span><b>' + c.accruedCoin + ' 金币</b></div>' +
        '<div class="row"><span class="sub">计息</span><span class="sub">' + c.settledMinutes + '/480 分钟</span></div>';
      if (!self) {
        html += '<div class="actions"><button class="btn danger" data-ticket="' + s.id + '">贴条赶走</button></div>';
      }
      html += '</div>';
    }
  });
  html += '</div>';

  html += '<h2>我的车 <span class="hint">多辆车可以同时停在不同车位</span></h2>';
  html += '<div class="grid cols-2">';
  cars.forEach(c => {
    const m = c.model;
    html += '<div class="card"><div class="title">' + carImg(m, 'car-thumb') + '<span class="car-name">' + esc(m.name) + '</span>' +
      '<span class="badge ' + (c.status === 'IDLE' ? 'idle' : 'parked') + '">' +
      (c.status === 'IDLE' ? '空闲' : '停放中') + '</span></div>' +
      '<div class="stat-line"><span>收益系数 <b>×' + m.multiplier + '</b></span>' +
      '<span>预计 <b>' + (baseRate * m.multiplier).toFixed(1) + ' 金币/分钟</b></span></div>';
    if (c.status === 'PARKED') {
      html += '<div class="sub">停在 ' + esc(c.parkedAtOwner) + ' 的 ' + (c.slotIndex + 1) + ' 号位 · 已赚 ' + c.accruedCoin + ' 金币' +
        (c.factor === 0 ? ' · 自己的车位无收益' : '') + '</div>';
    } else {
      html += '<div class="actions"><button class="btn primary" data-park-car="' + c.id + '">找车位停下</button></div>';
    }
    html += '</div>';
  });
  html += '</div>';

  html += '<h2>最近留言</h2>';
  if (!messages.length) {
    html += '<div class="card empty-state">还没有人给你留言</div>';
  } else {
    html += '<div class="card"><table><thead><tr><th>来自</th><th>内容</th><th>时间</th></tr></thead><tbody>';
    messages.slice(0, 5).forEach(m => {
      html += '<tr><td>' + esc(m.from) + '</td><td>' + esc(m.text) + '</td><td>' + fmt(m.createdAt) + '</td></tr>';
    });
    html += '</tbody></table></div>';
  }

  $('#tab-home').innerHTML = html;
}

function renderLots() {
  const groups = {};
  slots.forEach(s => {
    const key = s.ownerId;
    if (!groups[key]) groups[key] = { name: s.ownerNickname, list: [] };
    groups[key].list.push(s);
  });

  let html = '<h2>全部车位 <span class="hint">点空位停车 · 点自己车位上的车贴条</span></h2>';
  Object.keys(groups).forEach(oid => {
    const g = groups[oid];
    html += '<div class="card" style="margin-bottom:12px"><div class="title">' +
      (oid === me.id ? '我（' + esc(g.name) + '）' : esc(g.name)) + '</div>';
    g.list.sort((a, b) => a.index - b.index).forEach(s => {
      if (!s.car) {
        html += '<div class="row"><span>' + (s.index + 1) + ' 号位 · <span class="badge idle">空位</span></span>' +
          '<button class="btn primary" data-park-slot="' + s.id + '">停车</button></div>';
      } else {
        const c = s.car;
        const mineSlot = s.ownerId === me.id;
        html += '<div class="row"><span>' + (s.index + 1) + ' 号位 · ' + carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' +
          ' <span class="sub">(' + esc(c.ownerNickname) + ')</span></span>';
        if (mineSlot) html += '<button class="btn danger" data-ticket="' + s.id + '">贴条</button>';
        html += '</div>';
      }
    });
    html += '</div>';
  });
  $('#tab-lots').innerHTML = html;
}

function renderGarage() {
  let html = '<h2>我的车库 <span class="hint">买车后自动入库，随时可停</span></h2><div class="grid cols-2">';
  cars.forEach(c => {
    html += '<div class="card"><div class="title">' + carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' +
      '<span class="badge ' + (c.status === 'IDLE' ? 'idle' : 'parked') + '">' +
      (c.status === 'IDLE' ? '空闲' : '停放中') + '</span></div>' +
      '<div class="stat-line"><span>系数 <b>×' + c.model.multiplier + '</b></span>' +
      '<span>已入库 <b>' + fmt(c.createdAt) + '</b></span></div></div>';
  });
  html += '</div>';

  html += '<h2>车市 <span class="hint">越贵的车赚钱越快 · 共 ' + models.length + ' 款</span></h2><div class="grid cols-3">';
  models.forEach(m => {
    const owned = cars.filter(c => c.modelId === m.id).length;
    const limit = owned >= 3;
    const afford = me.coins >= m.price;
    html += '<div class="card car-market-card">' + carImg(m, 'car-thumb big') +
      '<div class="title"><span class="car-name">' + esc(m.name) + '</span></div>' +
      '<div class="stat-line"><span>价格 <b>' + m.price.toLocaleString('zh-CN') + '</b></span>' +
      '<span>系数 <b>×' + m.multiplier + '</b></span></div>' +
      '<div class="sub">预计 ' + (baseRate * m.multiplier).toFixed(1) + ' 金币/分钟 · 8 小时封顶 ' +
      Math.floor(480 * baseRate * m.multiplier).toLocaleString('zh-CN') + '</div>' +
      '<div class="actions"><span class="badge">已拥有 ' + owned + '/3</span>' +
      '<button class="btn primary" data-buy="' + m.id + '"' + (afford && !limit ? '' : ' disabled') + '>' +
      (limit ? '已达上限' : afford ? '购买' : '金币不足') + '</button></div></div>';
  });
  html += '</div>';
  $('#tab-garage').innerHTML = html;
}

function renderRank() {
  let html = '<h2>金币排行榜</h2>';
  if (!rank.length) return $('#tab-rank').innerHTML = html + '<div class="empty-state">还没有玩家</div>';
  html += '<div class="card"><table><thead><tr><th>排名</th><th>昵称</th><th>金币</th><th>最好的车</th></tr></thead><tbody>';
  rank.forEach(r => {
    html += '<tr><td>' + (r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : r.rank) + '</td>' +
      '<td>' + esc(r.nickname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
      '<td><b>' + r.coins.toLocaleString('zh-CN') + '</b></td><td>' + esc(r.bestModel) + '</td></tr>';
  });
  html += '</tbody></table></div>';
  $('#tab-rank').innerHTML = html;
}

const LEDGER_NAME = {
  PARK_INCOME: '停车收益', TICKET_FINE: '贴条罚金', BUY_CAR: '买车', ADMIN_ADJUST: '管理员调整'
};

function renderLedger() {
  let html = '<h2>金币流水 <span class="hint">最近 100 条</span></h2>';
  if (!ledger.length) return $('#tab-ledger').innerHTML = html + '<div class="empty-state">暂无流水</div>';
  html += '<div class="card"><table><thead><tr><th>时间</th><th>类型</th><th>金额</th></tr></thead><tbody>';
  ledger.forEach(l => {
    const positive = l.amount > 0;
    html += '<tr><td>' + fmt(l.createdAt) + '</td><td>' + (LEDGER_NAME[l.type] || l.type) + '</td>' +
      '<td style="color:' + (positive ? 'var(--green)' : 'var(--red)') + ';font-weight:700">' +
      (positive ? '+' : '') + l.amount + '</td></tr>';
  });
  html += '</tbody></table></div>';
  $('#tab-ledger').innerHTML = html;
}

function renderSettings() {
  const canChange = !me.nicknameChangedAt || Date.now() - me.nicknameChangedAt >= 30 * 24 * 3600 * 1000;
  $('#tab-settings').innerHTML =
    '<h2>设置</h2><div class="card" style="max-width:460px">' +
    '<div class="title">修改昵称</div>' +
    '<div class="sub">上次修改：' + (me.nicknameChangedAt ? fmt(me.nicknameChangedAt) : '从未') + ' · 30 天一次</div>' +
    '<div class="actions"><input id="new-nick" class="inline-input" maxlength="12" value="' + esc(me.nickname) + '">' +
    '<button class="btn primary" id="btn-nick"' + (canChange ? '' : ' disabled') + '>保存</button></div>' +
    (canChange ? '' : '<div class="sub" style="margin-top:8px">冷却中，暂时不能修改</div>') +
    '</div>' +
    (adminToken ? '<div class="card" style="max-width:460px"><div class="title">管理台</div>' +
      '<div class="sub">生成邀请码、调整金币、强制结算</div>' +
      '<div class="actions"><button class="btn" id="btn-open-admin">进入管理台</button></div></div>' : '');
}

function renderAdminPage() {
  const codesBox = $('#adm-codes');
  const playersBox = $('#adm-players');
  if (!overview) {
    codesBox.innerHTML = '<div class="empty-state">加载中…</div>';
    playersBox.innerHTML = '<div class="empty-state">加载中…</div>';
    return;
  }

  const all = overview.invites || [];
  const unused = all.filter(i => !i.usedBy);
  const used = all.filter(i => i.usedBy);
  $('#adm-unused').textContent = unused.length;
  $('#adm-used').textContent = used.length;

  // 新的排前面，最多渲染 200 个避免 DOM 膨胀
  const shown = all.slice(-200).reverse();
  codesBox.innerHTML = shown.length
    ? shown.map(i => '<span class="code-box' + (i.usedBy ? ' used' : '') + '" data-code="' + esc(i.code) + '"' +
      ' title="' + (i.usedBy ? '已被使用' : '点击复制') + '">' + esc(i.code) + '</span>').join('')
    : '<div class="empty-state">还没有邀请码，点上面「生成邀请码」</div>';

  let html = '<table><thead><tr><th>昵称</th><th>金币</th><th>车</th><th>占车位</th><th>调整</th><th>重置</th></tr></thead><tbody>';
  (overview.players || []).forEach(p => {
    html += '<tr><td>' + esc(p.nickname) + '</td><td>' + p.coins + '</td><td>' + p.carCount + '</td><td>' + p.usedSlots + '/3</td>' +
      '<td><input class="inline-input adm-amount" data-pid="' + p.id + '" type="number" value="100" style="width:70px">' +
      ' <button class="btn adm-adjust" data-pid="' + p.id + '">+</button>' +
      ' <button class="btn adm-adjust" data-pid="' + p.id + '" data-neg="1">−</button></td>' +
      '<td><button class="btn danger adm-reset" data-pid="' + p.id + '">重置</button></td></tr>';
  });
  if (!overview.players || !overview.players.length) {
    html += '<tr><td colspan="6" class="sub">还没有玩家</td></tr>';
  }
  html += '</tbody></table>';
  playersBox.innerHTML = html;
}

// ---------------- 弹窗 ----------------

function openModal(html) {
  $('#modal-box').innerHTML = html;
  $('#modal-mask').classList.remove('hidden');
}

function closeModal() {
  $('#modal-mask').classList.add('hidden');
  $('#modal-box').innerHTML = '';
}

function openParkModal(carId, slotId) {
  const idleCars = cars.filter(c => c.status === 'IDLE');
  const emptySlots = slots.filter(s => !s.car);
  if (!idleCars.length) return toast('没有空闲车辆，先去车库买一辆', true);
  if (!emptySlots.length) return toast('暂时没有空车位', true);

  const selectedCar = carId && idleCars.some(c => c.id === carId) ? carId : idleCars[0].id;
  const selectedSlot = slotId && emptySlots.some(s => s.id === slotId) ? slotId : emptySlots[0].id;

  let html = '<h3>找车位停车</h3>' +
    '<label>选择车辆<select id="park-car">' + idleCars.map(c =>
      '<option value="' + c.id + '"' + (c.id === selectedCar ? ' selected' : '') + '>' +
      esc(c.model.name) + '（×' + c.model.multiplier + '）</option>').join('') + '</select></label>' +
    '<label>选择车位<select id="park-slot">' + emptySlots.map(s =>
      '<option value="' + s.id + '"' + (s.id === selectedSlot ? ' selected' : '') + '>' +
      esc(s.ownerNickname) + ' 的 ' + (s.index + 1) + ' 号位' +
      (s.ownerId === me.id ? '（自己的车位，无收益）' : '') + '</option>').join('') + '</select></label>' +
    '<div class="sub">停好后每分钟自动结算，最多计 8 小时。</div>' +
    '<div class="actions"><button class="btn" id="modal-cancel">取消</button>' +
    '<button class="btn primary" id="park-confirm">确认停车</button></div>';
  openModal(html);
  $('#modal-cancel').onclick = closeModal;
  $('#park-confirm').onclick = async () => {
    try {
      await api('/api/park', {
        method: 'POST',
        body: { carId: $('#park-car').value, slotId: $('#park-slot').value }
      });
      toast('停车成功，开始赚钱啦');
      closeModal();
      loadAll();
    } catch (e) { toast(e.message, true); }
  };
}

function openTicketModal(slotId) {
  const s = slots.find(x => x.id === slotId);
  if (!s || !s.car) return;
  const fine = Math.floor(s.car.accruedCoin * 0.5);
  let html = '<h3>贴条 · ' + (s.index + 1) + ' 号位</h3>' +
    '<div class="sub">' + esc(s.car.ownerNickname) + ' 的 ' + esc(s.car.model.name) +
    ' 停在这里，已赚 ' + s.car.accruedCoin + ' 金币，可收罚金 ' + fine + ' 金币。</div>' +
    '<label>留句话（可选）<input id="ticket-msg" maxlength="80" placeholder="比如：下次别停我车位了"></label>' +
    '<div class="actions"><button class="btn" id="modal-cancel">取消</button>' +
    '<button class="btn danger" id="ticket-confirm">贴条赶走</button></div>';
  openModal(html);
  $('#modal-cancel').onclick = closeModal;
  $('#ticket-confirm').onclick = async () => {
    try {
      const d = await api('/api/ticket', { method: 'POST', body: { slotId, message: $('#ticket-msg').value } });
      toast('贴条成功，罚金 +' + d.fine);
      closeModal();
      loadAll();
    } catch (e) { toast(e.message, true); }
  };
}

// ---------------- 事件绑定 ----------------

function bind() {
  $$('[data-auth]').forEach(b => b.onclick = () => setAuthTab(b.dataset.auth));

  $('#form-enter').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    const isNew = !!(body.inviteCode || '').trim();
    try {
      const d = await api(isNew ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body });
      token = d.token;
      localStorage.setItem('q_token', token);
      await enterApp();
      toast(isNew ? '欢迎加入，先去抢个车位吧' : '欢迎回来');
    } catch (err) { authMsg(err.message); }
  };

  $('#form-admin').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const d = await api('/api/admin/login', { method: 'POST', body });
      adminToken = d.token;
      localStorage.setItem('q_admin_token', adminToken);
      e.target.reset();
      showAdminPage();
      toast('已进入管理台');
    } catch (err) {
      authMsg(err.message);
    } finally {
      btn.disabled = false;
    }
  };

  $('#btn-admin-back').onclick = hideAdminPage;

  $('#btn-admin-logout').onclick = async () => {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    adminToken = '';
    localStorage.removeItem('q_admin_token');
    $('#admin-page').classList.add('hidden');
    if (me) $('#app').classList.remove('hidden');
    else { $('#auth').classList.remove('hidden'); setAuthTab('enter'); }
    toast('已退出管理台');
  };

  $('#btn-logout').onclick = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    localLogout();
  };

  $$('.tabs button[data-tab]').forEach(b => b.onclick = () => switchTab(b.dataset.tab));

  document.addEventListener('click', async (e) => {
    const t = e.target;
    const parkCar = t.closest('[data-park-car]');
    const parkSlot = t.closest('[data-park-slot]');
    const ticket = t.closest('[data-ticket]');
    const buy = t.closest('[data-buy]');
    const gen = t.closest('#adm-gen');
    const codeBox = t.closest('.code-box[data-code]');
    const adjust = t.closest('.adm-adjust');
    const reset = t.closest('.adm-reset');
    const settleBtn = t.closest('#adm-settle');
    const openAdmin = t.closest('#btn-open-admin');
    const nickBtn = t.closest('#btn-nick');

    if (codeBox) {
      copyCode(codeBox.dataset.code);
    } else if (openAdmin) {
      showAdminPage();
    } else if (parkCar) openParkModal(parkCar.dataset.parkCar, null);
    else if (parkSlot) openParkModal(null, parkSlot.dataset.parkSlot);
    else if (ticket) openTicketModal(ticket.dataset.ticket);
    else if (buy) {
      try {
        await api('/api/cars/buy', { method: 'POST', body: { modelId: buy.dataset.buy } });
        toast('买车成功，已入库');
        loadAll();
      } catch (err) { toast(err.message, true); }
    } else if (gen) {
      try {
        const n = Math.min(50, Math.max(1, Number($('#adm-count').value) || 1));
        const d = await api('/api/admin/invites', { method: 'POST', body: { count: n } });
        toast('生成 ' + d.codes.length + ' 个邀请码');
        await loadAdmin();
      } catch (err) { toast(err.message, true); }
    } else if (adjust) {
      try {
        const pid = adjust.dataset.pid;
        const input = document.querySelector('.adm-amount[data-pid="' + pid + '"]');
        const val = Math.abs(Number(input.value) || 0);
        const amount = adjust.dataset.neg ? -val : val;
        await api('/api/admin/players/' + pid + '/adjust', { method: 'POST', body: { amount } });
        toast('已调整 ' + amount);
        await refreshAdminView();
      } catch (err) { toast(err.message, true); }
    } else if (reset) {
      if (!confirm('确认重置该玩家？将清空金币、车辆和流水。')) return;
      try {
        await api('/api/admin/players/' + reset.dataset.pid + '/reset', { method: 'POST', body: {} });
        toast('已重置');
        await refreshAdminView();
      } catch (err) { toast(err.message, true); }
    } else if (settleBtn) {
      try {
        await api('/api/admin/settle', { method: 'POST', body: {} });
        toast('结算完成');
        await refreshAdminView();
      } catch (err) { toast(err.message, true); }
    } else if (nickBtn) {
      try {
        const d = await api('/api/me/nickname', { method: 'POST', body: { nickname: $('#new-nick').value } });
        me = d.player;
        updateHeader();
        renderSettings();
        toast('昵称已修改');
      } catch (err) { toast(err.message, true); }
    }
  });

  $('#modal-mask').onclick = (e) => {
    if (e.target.id === 'modal-mask') closeModal();
  };
}

async function init() {
  bind();
  if (token) {
    try {
      await enterApp();
      return;
    } catch (e) {
      localLogout();
      authMsg('登录已过期，请重新登录');
    }
  }
  // 没有玩家身份时，只要有管理员口令就直接进管理台
  if (adminToken) {
    try {
      await api('/api/admin/overview');
      showAdminPage();
      return;
    } catch (e) {
      adminToken = '';
      localStorage.removeItem('q_admin_token');
    }
  }
  setAuthTab('enter');
}

init();
