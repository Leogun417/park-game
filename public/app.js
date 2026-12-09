import { ParkingScene, escapeMarkup as esc, vehicleImage as carImg } from './parking-scene.js';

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
let activeLotOwnerId = '';
let refreshTimer = 0;
let loading = false;
let reloadRequested = false;
let lotRevision = 0;
let vehicleDetail = null;
let detailTimer = 0;

const parkingScene = new ParkingScene($('#parking-scene'));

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

function fmt(ts) {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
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
  clearTimeout(refreshTimer);
  closeModal();
  activeLotOwnerId = '';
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
  switchTab('home');
  await loadAll();
  connectSse();
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(loadAll, 100);
}

async function loadAll() {
  if (!token) return;
  if (loading) {
    reloadRequested = true;
    return;
  }
  loading = true;
  const sessionToken = token;
  const revision = lotRevision;
  try {
    const [meD, carsD, slotsD, rankD, ledgerD, msgD] = await Promise.all([
      api('/api/me'), api('/api/cars'), api('/api/slots'),
      api('/api/leaderboard'), api('/api/ledger'), api('/api/messages')
    ]);
    if (sessionToken !== token) return;
    me = meD.player;
    cars = carsD.cars;
    models = carsD.models;
    baseRate = carsD.baseRate || 20;
    if (revision === lotRevision) {
      slots = slotsD.slots;
      if (vehicleDetail) updateVehicleDetail(slots.find(slot => slot.id === vehicleDetail.slotId));
    }
    rank = rankD;
    ledger = ledgerD.list;
    messages = msgD.list;
    updateHeader();
    renderAll();
  } catch (e) {
    if (sessionToken === token && e.message.includes('登录')) {
      localLogout();
      authMsg('登录已过期，请重新登录');
    }
  } finally {
    loading = false;
    if (reloadRequested) {
      reloadRequested = false;
      scheduleRefresh();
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
  es.onopen = scheduleRefresh;
  es.onmessage = (e) => {
    let d;
    try { d = JSON.parse(e.data); } catch { return; }
    if (d.type === 'movement') {
      showMovement(d);
      applyMovement(d);
      if (d.reason === 'park' && d.lotOwnerId === me.id && d.carOwnerId !== me.id) {
        toast(d.by + ' 停进了你的 ' + (d.slotIndex + 1) + ' 号位');
      }
      if (d.lotOwnerId !== me.id && d.carOwnerId !== me.id) return;
    } else if (d.type === 'income') {
      toast('停车收益挂账 +' + d.amount + ' 金币（回车库时结算）');
    } else if (d.type === 'report-reward') {
      (d.list || []).forEach(w => {
        if (w.nickname === me.nickname) toast('举报榜第 ' + w.rank + ' 名（' + w.reports + ' 次举报）获奖 ' + w.reward.toLocaleString('zh-CN') + ' 金币');
      });
      scheduleRefresh();
    } else if (d.type === 'ticketed') {
      toast(d.by + (d.income ? ' 结算了你的停车收益 +' + d.income.toLocaleString('zh-CN') : '') +
        (d.fine ? '，罚款 -' + d.fine.toLocaleString('zh-CN') : '') + (d.message ? ' · ' + d.message : ''));
    } else if (d.type === 'adjust') {
      toast('管理员调整 ' + (d.amount > 0 ? '+' : '') + d.amount);
    }
    scheduleRefresh();
  };
}

function showMovement(event) {
  if (currentTab === 'home' && !$('#app').classList.contains('hidden')) parkingScene.play(event);
}

function applyMovement(event) {
  const slot = slots.find(s => s.id === event.slotId);
  const previous = slot?.car?.id;
  if (!slot || (event.direction === 'in' ? previous === event.carId : previous !== event.carId)) return;
  slot.car = event.direction === 'in' ? {
    id: event.carId, playerId: event.carOwnerId, ownerNickname: event.by, model: event.model,
    accruedCoin: 0, factor: event.carOwnerId === event.lotOwnerId ? 0 : event.model.multiplier
  } : null;
  lotRevision++;
  if (vehicleDetail?.slotId === slot.id) updateVehicleDetail(slot);
  renderParkingLot();
  renderFriends();
}

function finishMovement(event) {
  closeModal();
  openParkingLot(event.lotOwnerId);
  showMovement(event);
  applyMovement(event);
  scheduleRefresh();
}

function renderAll() {
  if (!me) return;
  renderParkingLot();
  renderFriends();
  renderGarage();
  renderRank();
  renderLedger();
  renderSettings();
}

function lotSlots(ownerId) {
  return slots.filter(s => s.ownerId === ownerId).sort((a, b) => a.index - b.index);
}

function lotCount(list) {
  return list.filter(s => !s.car).length + ' 个空位 / ' + list.length + ' 个车位';
}

function openParkingLot(ownerId) {
  activeLotOwnerId = ownerId;
  renderParkingLot();
  switchTab('home');
}

function renderParkingLot() {
  const shown = lotSlots(activeLotOwnerId || me.id);
  const owner = shown[0];
  const isMine = !owner || owner.ownerId === me.id;
  $('#lot-title').textContent = isMine ? '我的停车场' : owner.ownerNickname + '的停车场';
  $('#lot-count').textContent = lotCount(shown);
  $('#lot-navigation').textContent = isMine ? '拜访车场' : '返回我的';
  $('#lot-messages').classList.toggle('hidden', !isMine);
  parkingScene.show(owner?.ownerId || me.id, shown);

  $('#home-cars').innerHTML = cars.map(c => {
    const parked = c.status === 'PARKED';
    const state = parked ? '停在 ' + esc(c.parkedAtOwner) + ' · ' + (c.slotIndex + 1) + ' 号位' : '待出发';
    const action = parked ? 'data-car-details' : 'data-park-car';
    return '<div class="lot-car">' + carImg(c.model, 'lot-car-art', true) +
      '<div class="lot-car-text"><b>' + esc(c.model.name) + '</b><small>' + state + '</small></div>' +
      '<button class="lot-link" type="button" ' + action + '="' + esc(c.id) + '">' +
      (parked ? '详情' : '去停车') + '</button></div>';
  }).join('');

  $('#home-messages').innerHTML = messages.length
    ? messages.slice(0, 5).map(m => '<div class="lot-note"><b>' + esc(m.from) + '</b><p>' + esc(m.text) +
      '</p><small>' + fmt(m.createdAt) + '</small></div>').join('')
    : '<p class="lot-empty">还没有留言</p>';
}

function renderFriends() {
  const friends = new Map();
  for (const slot of slots) {
    if (slot.ownerId === me.id) continue;
    if (!friends.has(slot.ownerId)) friends.set(slot.ownerId, []);
    friends.get(slot.ownerId).push(slot);
  }
  $('#friends-count').textContent = friends.size ? friends.size + ' 位朋友' : '';
  const list = $('#friends-list');
  if (!friends.size) {
    list.innerHTML = '<p class="friends-empty">还没有朋友加入。朋友注册后会出现在这里。</p>';
    return;
  }

  list.innerHTML = Array.from(friends, ([id, spots]) => {
    const name = spots[0].ownerNickname;
    const initial = [...name][0] || '';
    const available = spots.filter(s => !s.car).length;
    const statuses = spots.map(s => '<span class="friend-slot ' + (s.car ? 'is-occupied' : '') + '">' +
      '<small>' + (s.index + 1) + ' 号位</small>' +
      '<strong>' + (s.car ? esc(s.car.model.name) : '空位') + '</strong></span>').join('');
    return '<button type="button" class="friend-card" data-friend-id="' + esc(id) + '">' +
      '<span class="friend-card-header"><span class="friend-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
      '<span class="friend-identity"><strong>' + esc(name) + '</strong>' +
      '<small>剩余 ' + available + ' / ' + spots.length + ' 个车位</small></span>' +
      '<span class="friend-visit">拜访 <span aria-hidden="true">↗</span></span></span>' +
      '<span class="friend-slots">' + statuses + '</span></button>';
  }).join('');
}

function renderGarage() {
  let html = '<h2>我的车库 <span class="hint">买车后自动入库，随时可停</span></h2><div class="grid cols-2">';
  cars.forEach(c => {
    html += '<div class="card"><div class="title">' + carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' +
      '<span class="badge ' + (c.status === 'IDLE' ? 'idle' : 'parked') + '">' +
      (c.status === 'IDLE' ? '空闲' : '停放中') + '</span></div>' +
      '<div class="stat-line"><span>系数 <b>×' + c.model.multiplier + '</b></span>' +
      '<span>已入库 <b>' + fmt(c.createdAt) + '</b></span></div>' +
      '<div class="actions"><button class="btn" ' +
      (c.status === 'IDLE' ? 'data-park-car' : 'data-car-details') + '="' + esc(c.id) + '">' +
      (c.status === 'IDLE' ? '去停车' : '查看详情') + '</button></div></div>';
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
      m.maxIncome.toLocaleString('zh-CN') + '</div>' +
      '<div class="actions"><span class="badge">已拥有 ' + owned + '/3</span>' +
      '<button class="btn primary" data-buy="' + m.id + '"' + (afford && !limit ? '' : ' disabled') + '>' +
      (limit ? '已达上限' : afford ? '购买' : '金币不足') + '</button></div></div>';
  });
  html += '</div>';
  $('#tab-garage').innerHTML = html;
}

function renderRank() {
  if (!rank || !rank.cash) return $('#tab-rank').innerHTML = '<h2>排行榜</h2><div class="empty-state">还没有玩家</div>';
  const fmt = n => n.toLocaleString('zh-CN');
  const board = (title, unit, list, valueKey) => {
    let html = '<h2>' + title + '</h2><div class="card"><table><thead><tr><th>排名</th><th>昵称</th><th>最好的车</th><th>' + unit + '</th></tr></thead><tbody>';
    list.forEach(r => {
      html += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
        '<td>' + esc(r.nickname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
        '<td>' + esc(r.bestModel) + '</td><td><b>' + fmt(r[valueKey]) + '</b></td></tr>';
    });
    html += '</tbody></table></div>';
    return html;
  };
  let reportHtml = '<h2>昨日举报榜</h2><div class="card">';
  const reps = rank.reports || [];
  if (!reps.length) {
    reportHtml += '<div class="empty-state">昨日无人举报，快去把停满 2 小时的外来车举报赶走吧</div>';
  } else {
    reportHtml += '<table><thead><tr><th>名次</th><th>昵称</th><th>举报次数</th><th>昨日奖励</th></tr></thead><tbody>';
    reps.forEach(r => {
      reportHtml += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
        '<td>' + esc(r.nickname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
        '<td>' + r.reports + ' 次</td><td><b>' + fmt(r.reward) + '</b></td></tr>';
    });
    reportHtml += '</tbody></table>';
  }
  reportHtml += '</div>';
  const note = '<p class="sub" style="margin-top:10px">总资产 = 现金 + 全部车辆价值。举报停满 2 小时的外来车可得积分（每日计 5 次），' +
    '每日凌晨按昨日举报次数排名：前 5 名按当日现金 3% / 2.4% / 1.8% / 1.2% / 0.6% 获得奖励。</p>';
  $('#tab-rank').innerHTML = board('现金排行榜', '现金', rank.cash, 'coins') +
    board('总资产排行榜', '总资产', rank.asset, 'asset') + reportHtml + note;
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
      '<td><button class="btn adm-resetpin" data-pid="' + p.id + '">重置PIN</button> ' +
      '<button class="btn danger adm-reset" data-pid="' + p.id + '">重置</button> ' +
      '<button class="btn danger adm-delete" data-pid="' + p.id + '" data-nick="' + p.nickname + '">删除</button></td></tr>';
  });
  if (!overview.players || !overview.players.length) {
    html += '<tr><td colspan="6" class="sub">还没有玩家</td></tr>';
  }
  html += '</tbody></table>';
  playersBox.innerHTML = html;
}

// ---------------- 弹窗 ----------------

function openModal(title, content) {
  const modal = $('#modal-box');
  $('#modal-content').innerHTML = '<header class="parking-dialog-header"><h2 id="modal-title">' + esc(title) +
    '</h2><button type="button" class="dialog-close" aria-label="关闭" id="modal-cancel">×</button></header>' +
    content;
  $('#modal-cancel').onclick = closeModal;
  modal.showModal();
}

function closeModal() {
  clearInterval(detailTimer);
  vehicleDetail = null;
  $('#modal-box').close();
  $('#modal-content').replaceChildren();
}

function slotLabel(slot) {
  return slot.ownerNickname + '的停车场 · ' + (slot.index + 1) + ' 号位';
}

function openParkModal(carId, slotId) {
  const idleCars = cars.filter(c => c.status === 'IDLE');
  const emptySlots = slots.filter(s => !s.car);
  if (!idleCars.length) return toast('没有空闲车辆，先去车库买一辆', true);
  if (!emptySlots.length) return toast('暂时没有空车位', true);

  const fixedSlot = emptySlots.find(s => s.id === slotId);
  if (slotId && !fixedSlot) return toast('这个车位已被占用', true);
  const selectedCar = idleCars.find(c => c.id === carId) || idleCars[0];
  const target = fixedSlot
    ? '<p class="parking-target">' + esc(slotLabel(fixedSlot)) + '</p>'
    : '<label class="dialog-field">停车场<select id="park-slot">' + emptySlots.map(s =>
      '<option value="' + esc(s.id) + '">' + esc(slotLabel(s)) + '</option>').join('') + '</select></label>';
  const choices = idleCars.map(c =>
    '<label class="pick-option"><input type="radio" name="park-car" value="' + esc(c.id) + '"' +
    (c.id === selectedCar.id ? ' checked' : '') + '><span class="pick-card">' +
    carImg(c.model, 'pick-car-art', true) + '<strong>' + esc(c.model.name) + '</strong>' +
    '<small>收益系数 ×' + c.model.multiplier + '</small></span></label>').join('');

  openModal('选一辆车', '<form id="park-form">' + target +
    '<fieldset class="pick-vehicles"><legend class="visually-hidden">空闲车辆</legend>' + choices + '</fieldset>' +
    '<footer class="parking-dialog-footer"><p id="park-estimate"></p>' +
    '<button class="dialog-action" id="park-confirm">确认停车</button></footer></form>');
  const form = $('#park-form');
  const selected = () => ({
    car: idleCars.find(c => c.id === form.querySelector('[name="park-car"]:checked').value),
    slot: fixedSlot || emptySlots.find(s => s.id === $('#park-slot').value)
  });
  function updateEstimate() {
    const { car, slot } = selected();
    const minuteRate = car.model.multiplier * baseRate;
    $('#park-estimate').textContent = slot.ownerId === me.id ? '自家车位无收益' :
      minuteRate.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' 金币 / 分钟 · 最多 8 小时';
  }
  updateEstimate();
  form.onchange = updateEstimate;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = $('#park-confirm');
    const { car, slot } = selected();
    button.disabled = true;
    try {
      const d = await api('/api/park', { method: 'POST', body: { carId: car.id, slotId: slot.id } });
      toast(d.self ? '已停入自家车位' : '停车成功，开始赚金币');
      finishMovement(d.event);
    } catch (error) {
      button.disabled = false;
      toast(error.message, true);
      scheduleRefresh();
    }
  };
}

function updateVehicleDetail(slot) {
  const car = slot?.car;
  const current = car?.id === vehicleDetail.carId;
  const actions = $('#vehicle-detail-actions');
  if (actions) actions.classList.toggle('hidden', !current);
  if (!current) {
    $('#vehicle-detail-stats').textContent = '车辆已离开该车位';
    return;
  }
  const rate = (baseRate * car.factor).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
  const time = car.parkedAt ? fmt(car.parkedAt) : '正在同步';
  $('#vehicle-detail-stats').innerHTML = '<dl class="vehicle-metrics">' +
    '<div class="metric-earned"><dt>已结算收益</dt><dd>' + car.accruedCoin.toLocaleString('zh-CN') + ' <small>金币</small></dd></div>' +
    '<div><dt>每分钟收益</dt><dd>' + rate + ' <small>金币</small></dd></div>' +
    '<div><dt>已停放</dt><dd>' + ((car.settledMinutes ?? 0) / 60).toFixed(1) + ' <small>/ 8 小时</small></dd></div>' +
    '<div><dt>待结算收益</dt><dd>' + (car.accruedCoin ?? 0).toLocaleString('zh-CN') + ' <small>金币</small></dd></div></dl>' +
    '<p class="vehicle-parked-at">停入时间 <time>' + time + '</time></p>';
}

async function refreshVehicleDetail() {
  const current = vehicleDetail;
  if (!current) return;
  const revision = lotRevision;
  try {
    const state = await api('/api/slots');
    if (vehicleDetail === current && revision === lotRevision) {
      updateVehicleDetail(state.slots.find(slot => slot.id === current.slotId));
    }
  } catch { /* Keep the last displayed values until the next refresh. */ }
}

function openVehicleDetails(slot) {
  const car = slot.car;
  const ownCar = car.playerId === me.id;
  const canTicket = !ownCar && slot.ownerId === me.id;
  let actions = '';
  if (ownCar) {
    actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions">' +
      '<p>回车库时统一结算停车收益</p><button type="button" class="dialog-action" id="unpark-confirm">开回车库</button></footer>';
  } else if (canTicket) {
    actions = '<form id="vehicle-detail-actions"><label class="dialog-field">留言（可选）<input id="ticket-msg" maxlength="80"></label>' +
      '<footer class="parking-dialog-footer"><p>罚款 = 停放收益的一半 与 车辆价值 0.8% 取高者（越高级的车罚款越重）</p>' +
      '<button class="dialog-action danger" id="ticket-confirm">贴条赶走</button></footer></form>';
  } else {
    const parkedMs = Date.now() - (car.parkedAt || 0);
    const ready = parkedMs >= 2 * 60 * 60 * 1000;
    const leftMin = Math.ceil((2 * 60 * 60 * 1000 - parkedMs) / 60000);
    actions = '<footer class="parking-dialog-footer"><p>' + (ready
      ? '该车已停放超过 2 小时。举报等同贴条：车主按贴条罚款（高级车罚款更重），但车位主收益充公，你获得 1 次举报积分（每日计 5 次）。'
      : '该车停放未满 2 小时，满 2 小时后可举报（还差约 ' + leftMin + ' 分钟）。') + '</p>' +
      (ready ? '<button class="dialog-action danger" id="report-confirm">举报赶走</button>' : '') + '</footer>';
  }

  openModal('车辆详情',
    '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + '</h3><p>车主 · ' + esc(car.ownerNickname) + '</p>' +
    '<p>' + esc(slotLabel(slot)) + '</p></div></section>' +
    '<div id="vehicle-detail-stats" aria-live="polite"></div>' + actions);
  vehicleDetail = { slotId: slot.id, carId: car.id };
  updateVehicleDetail(slot);
  refreshVehicleDetail();
  detailTimer = setInterval(refreshVehicleDetail, 30000);

  const reportBtn = $('#report-confirm');
  if (reportBtn) reportBtn.onclick = async () => {
    reportBtn.disabled = true;
    try {
      const d = await api('/api/report', { method: 'POST', body: { slotId: slot.id, carId: car.id } });
      closeModal();
      toast('举报成功，车主罚款 ' + d.fine.toLocaleString('zh-CN') + ' 已充公；今日剩余举报次数 ' + d.creditsLeft);
      scheduleRefresh();
    } catch (err) { toast(err.message, true); reportBtn.disabled = false; }
  };

  if (ownCar) {
    $('#unpark-confirm').onclick = async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      try {
        const d = await api('/api/unpark', { method: 'POST', body: { carId: car.id, slotId: slot.id } });
        toast(d.income ? '已回车库，结算停车收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : '车辆已开回车库');
        finishMovement(d.event);
      } catch (error) {
        button.disabled = false;
        toast(error.message, true);
        refreshVehicleDetail();
      }
    };
  } else if (canTicket) {
    $('#vehicle-detail-actions').onsubmit = async (e) => {
      e.preventDefault();
      const button = $('#ticket-confirm');
      button.disabled = true;
      try {
        const d = await api('/api/ticket', {
          method: 'POST', body: { slotId: slot.id, carId: car.id, message: $('#ticket-msg').value }
        });
        toast('贴条成功，罚金 +' + d.fine);
        finishMovement(d.event);
      } catch (error) {
        button.disabled = false;
        toast(error.message, true);
        refreshVehicleDetail();
      }
    };
  }
}

function selectSceneSlot(slotId) {
  const slot = slots.find(s => s.id === slotId);
  if (!slot) return;
  if (slot.car) openVehicleDetails(slot);
  else openParkModal(null, slotId);
}

// ---------------- 事件绑定 ----------------

function bind() {
  $$('[data-auth]').forEach(b => b.onclick = () => setAuthTab(b.dataset.auth));
  $('#lot-navigation').onclick = () => {
    if (activeLotOwnerId && activeLotOwnerId !== me.id) openParkingLot(me.id);
    else switchTab('friends');
    scheduleRefresh();
  };

  let pinSetupMode = false;
  const pinLabel = $('#pin-label input');
  $('#form-enter').addEventListener('input', () => {
    const body = Object.fromEntries(new FormData($('#form-enter')).entries());
    const isNew = !!(body.inviteCode || '').trim();
    pinLabel.placeholder = pinSetupMode ? '设定 4 位数字 PIN'
      : isNew ? '新朋友在此设定你的 4 位 PIN' : '输入你的 4 位数字 PIN';
    $('#enter-btn').textContent = pinSetupMode ? '设置 PIN 并进入' : '进入';
  });
  $('#form-enter').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    const isNew = !!(body.inviteCode || '').trim();
    try {
      const path = pinSetupMode ? '/api/auth/setup-pin' : isNew ? '/api/auth/register' : '/api/auth/login';
      const d = await api(path, { method: 'POST', body });
      token = d.token;
      localStorage.setItem('q_token', token);
      pinSetupMode = false;
      await enterApp();
      toast(isNew && !pinSetupMode ? '欢迎加入，先去抢个车位吧' : '欢迎回来');
    } catch (err) {
      if (err.message === 'NEED_PIN_SETUP') {
        // 老玩家首次在新环境登录：锁定昵称，转入补设 PIN 模式
        pinSetupMode = true;
        $('#form-enter input[name="nickname"]').readOnly = true;
        $('#form-enter input[name="inviteCode"]').closest('label').classList.add('hidden');
        pinLabel.focus();
        authMsg('该昵称首次在此设备登录，请设置 4 位 PIN 后进入');
        return;
      }
      authMsg(err.message);
    }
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

  $$('.tabs button[data-tab]').forEach(b => b.onclick = () => {
    switchTab(b.dataset.tab);
    if (b.dataset.tab === 'friends') scheduleRefresh();
  });

  document.addEventListener('click', async (e) => {
    const t = e.target;
    const parkCar = t.closest('[data-park-car]');
    const sceneSlot = t.closest('[data-scene-slot]');
    const detail = t.closest('[data-car-details]');
    const friend = t.closest('[data-friend-id]');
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
    } else if (friend) {
      openParkingLot(friend.dataset.friendId);
      scheduleRefresh();
    } else if (sceneSlot) selectSceneSlot(sceneSlot.dataset.sceneSlot);
    else if (detail) {
      const slot = slots.find(s => s.car?.id === detail.dataset.carDetails);
      if (slot) openVehicleDetails(slot);
    }
    else if (parkCar) openParkModal(parkCar.dataset.parkCar, null);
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
    } else if (t.closest('.adm-resetpin')) {
      const pinBtn = t.closest('.adm-resetpin');
      if (!confirm('确认重置该玩家的 PIN？重置后他下次登录时需重新设置。')) return;
      try {
        await api('/api/admin/reset-pin', { method: 'POST', body: { playerId: pinBtn.dataset.pid } });
        toast('PIN 已重置');
      } catch (err) { toast(err.message, true); }
    } else if (t.closest('.adm-delete')) {
      const del = t.closest('.adm-delete');
      const nick = del.dataset.nick;
      const typed = prompt('危险操作！将永久删除账号「' + nick + '」的全部数据：\n金币、车辆、车位、流水、登录态，且不可恢复。\n如确认，请输入该玩家昵称：');
      if (typed === null) return;
      if (typed.trim() !== nick) { toast('昵称不匹配，已取消', true); return; }
      try {
        await api('/api/admin/players/' + del.dataset.pid + '/delete', { method: 'POST', body: {} });
        toast('账号「' + nick + '」已删除');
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

  const modal = $('#modal-box');
  modal.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeModal();
  });
  modal.onclick = (event) => {
    if (event.target === modal) closeModal();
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
