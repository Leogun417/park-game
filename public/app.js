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
let feed = [];
let overview = null;
const adminSelected = new Set();
let es = null;
let currentTab = 'home';
let marketFilter = 'all';
let friendsFilter = 'vacancy';
let muted = localStorage.getItem('q_muted') === '1';
let briefingShown = false;
let modalCloseHook = null;
let activeLotOwnerId = '';
let refreshTimer = 0;
let loading = false;
let reloadRequested = false;
let lotRevision = 0;
let vehicleDetail = null;
let detailTimer = 0;
let ticketRule = null;
let unparkingAll = false;

const parkingScene = new ParkingScene($('#parking-scene'));
parkingScene.setMuted(muted);

function syncMuteUi() {
  parkingScene.setMuted(muted);
  localStorage.setItem('q_muted', muted ? '1' : '0');
  const btn = $('#btn-mute');
  if (btn) {
    btn.textContent = muted ? '🔇' : '🔊';
    btn.setAttribute('aria-pressed', String(muted));
    btn.title = muted ? '音效已静音，点击开启' : '音效已开启，点击静音';
  }
  const settingsBtn = $('#btn-toggle-mute');
  if (settingsBtn) settingsBtn.textContent = muted ? '开启音效' : '关闭音效';
  const settingsState = $('#settings-mute-state');
  if (settingsState) {
    settingsState.textContent = muted
      ? '当前：已静音（点击开启进出场提示音）'
      : '当前：已开启（停车与离场播放提示音）';
  }
}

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

function toast(msg, warn, duration = 3600) {
  const box = $('#toast-area');
  const el = document.createElement('div');
  el.className = 'toast' + (warn ? ' warn' : '');
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), duration);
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
  adminSelected.clear();
  localStorage.removeItem('q_token');
  localStorage.removeItem('q_admin_token');
  if (es) { es.close(); es = null; }
  clearTimeout(refreshTimer);
  closeModal();
  activeLotOwnerId = '';
  marketFilter = 'all';
  friendsFilter = 'vacancy';
  feed = [];
  briefingShown = false;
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
  syncMuteUi();
  switchTab('home');
  await loadAll();
  connectSse();
  checkBriefing();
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
    const [meD, carsD, slotsD, rankD, ledgerD, msgD, feedD] = await Promise.all([
      api('/api/me'), api('/api/cars'), api('/api/slots'),
      api('/api/leaderboard'), api('/api/ledger'), api('/api/messages'), api('/api/feed')
    ]);
    if (sessionToken !== token) return;
    me = meD.player;
    cars = carsD.cars;
    models = carsD.models;
    baseRate = carsD.baseRate || 20;
    if (revision === lotRevision) {
      slots = slotsD.slots;
      ticketRule = slotsD.ticketRule;
      if (vehicleDetail) updateVehicleDetail(slots.find(slot => slot.id === vehicleDetail.slotId));
    }
    rank = rankD;
    ledger = ledgerD.list;
    messages = msgD.list;
    feed = feedD.list || [];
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
  return $('#admin-page').classList.contains('hidden') ? loadAll() : loadAdmin();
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

async function copyCode(code, message = '已复制邀请码') {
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
    toast(message);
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
        toast(d.by + ' 将「' + d.model.name + '」停进了你的 ' + (d.slotIndex + 1) + ' 号车位' +
          (d.message ? ' · 「' + d.message + '」' : ''), false, 8000);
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
      const notice = d.reason === 'ticket' ? d.by + ' 给你的「' + d.modelName + '」贴了条，车辆已回库' : d.by;
      toast(notice +
        (d.fine ? '，罚款 −' + d.fine.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.income ? '，停车收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.message ? ' · ' + d.message : ''), true, 8000);
    } else if (d.type === 'adjust') {
      toast('管理员调整 ' + (d.amount > 0 ? '+' : '') + d.amount);
    } else if (d.type === 'gift') {
      toast('收到管理员赠送的 ' + d.name + ' × ' + d.count + '，已入库');
    } else if (d.type === 'feed') {
      /* refresh below */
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
    accruedCoin: 0, factor: event.carOwnerId === event.lotOwnerId ? 0 : event.model.multiplier,
    parkedAt: Date.now(), settledMinutes: 0
  } : null;
  lotRevision++;
  if (vehicleDetail?.slotId === slot.id) updateVehicleDetail(slot);
  const friends = friendLots();
  renderParkingLot(friends);
  renderFriends(friends);
}

function finishMovement(event) {
  closeModal();
  openParkingLot(event.lotOwnerId);
  showMovement(event);
  applyMovement(event);
  scheduleRefresh();
}

function playerNameToId(nickname) {
  if (!nickname) return '';
  const slot = slots.find(s => s.ownerNickname === nickname);
  return slot && slot.ownerId !== me?.id ? slot.ownerId : '';
}

function isActiveOther(playerId) {
  return Boolean(playerId && playerId !== me?.id && slots.some(s => s.ownerId === playerId));
}

function nickAction(playerId, nickname, label = nickname) {
  const id = isActiveOther(playerId) ? playerId : playerNameToId(nickname);
  if (!id) return esc(label);
  return '<button type="button" class="nick-link" data-visit-player="' + esc(id) + '">' + esc(label) + '</button>';
}

function isCarFull(car) {
  return Boolean(car && car.factor > 0 && ((car.settledMinutes ?? 0) >= 480 ||
    (car.parkedAt && Date.now() - car.parkedAt >= 480 * 60000)));
}

function isSlotReportable(slot) {
  return Boolean(slot?.car && slot.ownerId !== me?.id && slot.car.playerId !== me?.id &&
    slot.car.parkedAt && Date.now() - slot.car.parkedAt >= 2 * 60 * 60 * 1000);
}

function revengeNicknames() {
  const set = new Set();
  for (const l of ledger) {
    if ((l.type === 'TICKET_FINE' || l.type === 'REPORT_FINE') && l.amount < 0 && l.counterpartyNickname) {
      set.add(l.counterpartyNickname);
    }
  }
  return set;
}

function fmtDuration(ms) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? (h + ' 小时 ' + (m ? m + ' 分钟' : '')) : (m + ' 分钟');
}

function renderAll() {
  if (!me) return;
  const friends = friendLots();
  renderParkingLot(friends);
  renderHomeCars();
  renderFriends(friends);
  renderFeed();
  renderGarage();
  renderMarket();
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
  const animateThumbnail = currentTab === 'home' && !$('#friend-carousel').classList.contains('hidden') &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches;
  activeLotOwnerId = ownerId;
  renderParkingLot(friendLots());
  switchTab('home');
  centerActiveFriendThumbnail(animateThumbnail ? 'smooth' : 'instant');
}

function renderParkingLot() {
  const shown = lotSlots(activeLotOwnerId || me.id);
  const owner = shown[0];
  const isMine = !owner || owner.ownerId === me.id;
  const foreignCount = slots.filter(s => s.ownerId === me.id && s.car && s.car.playerId !== me.id).length;
  const homeBadge = $('#tab-home-badge');
  if (homeBadge) {
    homeBadge.textContent = String(foreignCount);
    homeBadge.classList.toggle('hidden', foreignCount === 0);
  }
  $('#lot-title').textContent = isMine ? '我的停车场' : owner.ownerNickname + '的停车场';
function renderParkingLot(friends) {
  const activeIndex = friends.findIndex(friend => friend.id === activeLotOwnerId);
  const visited = friends[activeIndex];
  const isMine = !visited;
  activeLotOwnerId = visited?.id ?? me.id;
  const shown = lotSlots(activeLotOwnerId);
  $('#lot-title').textContent = isMine ? '我的停车场' : visited.name + '的停车场';
  $('#lot-count').textContent = lotCount(shown);
  $('#lot-navigation').textContent = isMine ? '拜访车场' : '返回我的';
  $('#lot-next').disabled = !slots.some(s => s.ownerId !== me.id);
  $('#lot-messages').classList.toggle('hidden', !isMine);
  parkingScene.show(owner?.ownerId || me.id, shown, me.id);
  parkingScene.show(activeLotOwnerId, shown);
  renderFriendLotNavigation(friends, activeIndex);

  $('#home-messages').innerHTML = messages.length
    ? messages.slice(0, 5).map(m => '<div class="lot-note"><b>' + nickAction(m.fromId, m.from) + '</b><p>' +
      esc(m.text) + '</p><small>' + fmt(m.createdAt) + '</small></div>').join('')
    : '<p class="lot-empty">还没有留言</p>';
}

function renderFriendLotNavigation(friends, activeIndex) {
  const carousel = $('#friend-carousel');
  const visiting = activeIndex >= 0;
  $('#lot-scene-arrows').classList.toggle('hidden', !visiting);
  carousel.classList.toggle('hidden', !visiting);
  if (!visiting) return;

  const previous = $('#lot-previous');
  const next = $('#lot-next');
  previous.dataset.friendId = friends[activeIndex - 1]?.id ?? '';
  next.dataset.friendId = friends[activeIndex + 1]?.id ?? '';
  previous.disabled = !previous.dataset.friendId;
  next.disabled = !next.dataset.friendId;

  const orderChanged = carousel.childElementCount !== friends.length ||
    friends.some((friend, index) => carousel.children[index].dataset.friendId !== friend.id);
  if (orderChanged) {
    carousel.innerHTML = friends.map(({ id }) =>
      '<button type="button" class="friend-thumbnail" data-friend-id="' + esc(id) + '">' +
      '<span class="friend-avatar" aria-hidden="true"></span>' +
      '<span class="friend-identity"><strong></strong><small></small></span></button>'
    ).join('');
  }
  friends.forEach(({ name, initial, available, spots }, index) => {
    const card = carousel.children[index];
    card.setAttribute('aria-current', String(index === activeIndex));
    card.querySelector('.friend-avatar').textContent = initial;
    card.querySelector('strong').textContent = name;
    card.querySelector('small').textContent = '剩余 ' + available + ' / ' + spots.length;
  });
  if (orderChanged) centerActiveFriendThumbnail();
}

function centerActiveFriendThumbnail(behavior = 'instant') {
  const carousel = $('#friend-carousel');
  const current = carousel.querySelector('[aria-current="true"]');
  if (!current || !carousel.clientWidth) return;
  const left = current.offsetLeft + (current.offsetWidth - carousel.clientWidth) / 2;
  carousel.scrollTo({ left, behavior });
}

function renderFeed() {
  const box = $('#home-feed');
  if (!box) return;
  if (!feed.length) {
    box.innerHTML = '<p class="lot-empty">暂无社区动态</p>';
    return;
  }
  box.innerHTML = feed.slice(0, 8).map(item => {
    const links = [];
    if (isActiveOther(item.actorId)) {
      links.push('<button type="button" class="nick-link" data-visit-player="' + esc(item.actorId) + '">拜访 ' +
        esc(item.actorNickname) + '</button>');
    }
    if (isActiveOther(item.targetId) && item.targetId !== item.actorId && item.targetNickname) {
      links.push('<button type="button" class="nick-link" data-visit-player="' + esc(item.targetId) + '">去 ' +
        esc(item.targetNickname) + ' 车场</button>');
    }
    return '<div class="feed-item"><p>' + esc(item.text) + '</p><div class="feed-meta"><small>' +
      fmt(item.createdAt) + '</small>' + (links.length ? '<span class="feed-links">' + links.join(' · ') + '</span>' : '') +
      '</div></div>';
  }).join('');
}

function updateUnparkAllButton() {
  const button = $('#unpark-all');
  button.disabled = unparkingAll || !cars.some(car => car.status === 'PARKED');
  button.textContent = unparkingAll ? '回库中…' : '一键回库';
}

function renderHomeCars() {
  const income = cars.reduce((sum, car) => sum + car.accruedCoin, 0);
  $('#home-car-income').textContent = income.toLocaleString('zh-CN');
  updateUnparkAllButton();
  $('#home-cars').innerHTML = cars.map(c => {
    const parked = c.status === 'PARKED';
    const full = parked && isCarFull(c);
    const state = parked ? '停在 ' + esc(c.parkedAtOwner) + ' · ' + (c.slotIndex + 1) + ' 号位' : '待出发';
    const action = parked ? 'data-car-details' : 'data-park-car';
    return '<div class="lot-car">' + carImg(c.model, 'lot-car-art', true) +
      '<div class="lot-car-text"><b>' + esc(c.model.name) +
      (full ? ' <span class="badge warn">已满载·快回库</span>' : '') + '</b><small>' + state + '</small>' +
      '<span class="lot-car-income">收益 ' + c.accruedCoin.toLocaleString('zh-CN') + ' 金币</span></div>' +
      '<button class="lot-link" type="button" ' + action + '="' + esc(c.id) + '">' +
      (parked ? '详情' : '去停车') + '</button></div>';
  }).join('') || '<p class="lot-empty">暂无车辆</p>';
}

async function unparkAll() {
  const sessionToken = token;
  unparkingAll = true;
  updateUnparkAllButton();
  try {
    const { count, income, events } = await api('/api/unpark-all', { method: 'POST' });
    if (sessionToken !== token) return;
    for (const event of events) {
      showMovement(event);
      applyMovement(event);
    }
    toast(count ? '已回库 ' + count + ' 辆车，结算停车收益 ' + income.toLocaleString('zh-CN') + ' 金币' : '没有待回库的车辆');
    await loadAll();
  } catch (error) {
    if (sessionToken === token) {
      toast(error.message, true);
      scheduleRefresh();
    }
  } finally {
    unparkingAll = false;
    updateUnparkAllButton();
  }
}

function friendLots() {
  const friends = new Map();
function friendEntries() {
  const grouped = new Map();
  for (const slot of slots) {
    if (slot.ownerId === me.id) continue;
    if (!grouped.has(slot.ownerId)) grouped.set(slot.ownerId, []);
    grouped.get(slot.ownerId).push(slot);
  }
  return Array.from(friends, ([id, spots]) => {
    const name = spots[0].ownerNickname;
    const initial = [...name][0] || '';
    const available = spots.filter(s => !s.car).length;
    return { id, spots, name, initial, available };
  });
}

function renderFriends(friends) {
  $('#friends-count').textContent = friends.length ? friends.length + ' 位朋友' : '';
  const list = $('#friends-list');
  if (!friends.length) {
    list.innerHTML = '<p class="friends-empty">还没有朋友加入。朋友注册后会出现在这里。</p>';
    return;
  }

  list.innerHTML = friends.map(({ id, spots, name, initial, available }) => {
    const statuses = spots.map(s => '<span class="friend-slot ' + (s.car ? 'is-occupied' : '') + '">' +
      '<small>' + (s.index + 1) + ' 号位</small>' +
      '<strong>' + (s.car ? esc(s.car.model.name) : '空位') + '</strong></span>').join('');
    return '<button type="button" class="friend-card" data-friend-id="' + esc(id) + '">' +
  const revenge = revengeNicknames();
  return Array.from(grouped, ([id, spots]) => {
    spots.sort((a, b) => a.index - b.index);
    const name = spots[0].ownerNickname;
    const available = spots.filter(s => !s.car).length;
    const myParked = spots.filter(s => s.car?.playerId === me.id).length;
    const reportable = spots.filter(isSlotReportable).length;
    return { id, name, spots, available, myParked, reportable, isRevenge: revenge.has(name) };
  });
}

function visitNextFriend() {
  const entries = friendEntries();
  if (!entries.length) return toast('还没有其他朋友加入', true);
  entries.sort((a, b) =>
    Number(b.available > 0) - Number(a.available > 0) ||
    Number(b.reportable > 0) - Number(a.reportable > 0) ||
    b.available - a.available ||
    b.reportable - a.reportable ||
    a.name.localeCompare(b.name, 'zh'));
  const currentIdx = entries.findIndex(item => item.id === activeLotOwnerId);
  const next = entries[(currentIdx + 1) % entries.length];
  openParkingLot(next.id);
  scheduleRefresh();
}

function renderFriends() {
  $$('[data-friends-filter]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.friendsFilter === friendsFilter));
  });
  const allFriends = friendEntries();
  const list = $('#friends-list');
  if (!allFriends.length) {
    $('#friends-count').textContent = '';
    list.innerHTML = '<p class="friends-empty">还没有朋友加入。朋友注册后会出现在这里。</p>';
    return;
  }

  let items = allFriends;
  if (friendsFilter === 'reportable') items = items.filter(f => f.reportable > 0);
  else if (friendsFilter === 'revenge') items = items.filter(f => f.isRevenge);

  if (friendsFilter === 'vacancy') {
    items.sort((a, b) => b.available - a.available || b.reportable - a.reportable || a.name.localeCompare(b.name, 'zh'));
  } else if (friendsFilter === 'reportable') {
    items.sort((a, b) => b.reportable - a.reportable || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
  } else if (friendsFilter === 'revenge') {
    items.sort((a, b) => b.available - a.available || a.name.localeCompare(b.name, 'zh'));
  } else {
    items.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }

  $('#friends-count').textContent = items.length + ' / ' + allFriends.length + ' 位朋友';
  if (!items.length) {
    const msg = friendsFilter === 'reportable'
      ? '暂无可举报车辆的好友（需停满 2 小时）'
      : friendsFilter === 'revenge'
        ? '近期流水中没有贴过你或举报过你的好友'
        : '暂无符合条件的朋友';
    list.innerHTML = '<p class="friends-empty">' + msg + '</p>';
    return;
  }

  list.innerHTML = items.map(f => {
    const initial = [...f.name][0] || '';
    const tags = [];
    if (f.myParked) tags.push('<span class="badge parked">我停了 ' + f.myParked + ' 辆</span>');
    if (f.reportable) tags.push('<span class="badge warn">可举报 ' + f.reportable + '</span>');
    if (f.isRevenge) tags.push('<span class="badge self">曾贴过我</span>');
    const statuses = f.spots.map(s => {
      const canReport = isSlotReportable(s);
      return '<span class="friend-slot ' + (s.car ? 'is-occupied' : '') + (canReport ? ' is-reportable' : '') + '">' +
        '<small>' + (s.index + 1) + ' 号位' + (canReport ? ' · 可举报' : '') + '</small>' +
        '<strong>' + (s.car ? esc(s.car.model.name) : '空位') + '</strong></span>';
    }).join('');
    return '<button type="button" class="friend-card" data-friend-id="' + esc(f.id) + '">' +
      '<span class="friend-card-header"><span class="friend-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
      '<span class="friend-identity"><strong>' + esc(f.name) + '</strong>' +
      '<small>剩余 ' + f.available + ' / ' + f.spots.length + ' 个车位</small></span>' +
      '<span class="friend-visit">拜访 <span aria-hidden="true">↗</span></span></span>' +
      (tags.length ? '<span class="friend-tags">' + tags.join('') + '</span>' : '') +
      '<span class="friend-slots">' + statuses + '</span></button>';
  }).join('');
}

function renderGarage() {
  const unlocked = new Set(me.unlockedModels || []);
  for (const c of cars) unlocked.add(c.modelId);
  const totalModels = models.length || 25;
  const pct = Math.min(100, Math.round((unlocked.size / totalModels) * 100));
  const canSell = cars.length > 1;
  let html = '<h2>我的车库 <span class="hint">买车后自动入库，空闲车辆支持按 50% 二手回收</span></h2>' +
    '<div class="card pokedex-card"><div class="pokedex-head"><strong>车型图鉴</strong>' +
    '<span>已点亮 <b>' + unlocked.size + '</b> / ' + totalModels + ' 款（' + pct + '%）</span></div>' +
    '<div class="pokedex-bar" aria-hidden="true"><span style="width:' + pct + '%"></span></div></div>' +
    '<div class="grid cols-2">';
  cars.forEach(c => {
    const full = c.status === 'PARKED' && isCarFull(c);
    const refund = Math.floor(c.model.price * 0.5);
    const sellBtn = c.status === 'IDLE'
      ? '<button type="button" class="btn danger" data-sell-car="' + esc(c.id) + '"' +
        (canSell ? '' : ' disabled title="至少保留 1 辆车"') + '>' +
        (canSell ? '二手卖出 (+' + refund.toLocaleString('zh-CN') + ')' : '至少保留 1 辆') + '</button>'
      : '';
    html += '<div class="card"><div class="title">' + carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' +
      (full ? '<span class="badge warn">已满载·快回库</span>' : '') +
      '<span class="badge ' + (c.status === 'IDLE' ? 'idle' : 'parked') + '">' +
      (c.status === 'IDLE' ? '空闲' : '停放中') + '</span></div>' +
      '<div class="stat-line"><span>系数 <b>×' + c.model.multiplier + '</b></span>' +
      '<span>已入库 <b>' + fmt(c.createdAt) + '</b></span></div>' +
      '<div class="actions"><button class="btn" ' +
      (c.status === 'IDLE' ? 'data-park-car' : 'data-car-details') + '="' + esc(c.id) + '">' +
      (c.status === 'IDLE' ? '去停车' : '查看详情') + '</button>' + sellBtn + '</div></div>';
  });
  html += '</div>';
  $('#tab-garage').innerHTML = html;
}

function renderMarket() {
  $$('[data-market-filter]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.marketFilter === marketFilter));
  });
  const cards = [];
  for (const m of models) {
    const owned = cars.filter(c => c.modelId === m.id).length;
    const limit = owned >= 3;
    const shortfall = Math.max(0, m.price - me.coins);
    const canBuy = !limit && shortfall === 0;
    if (marketFilter === 'available' && !canBuy) continue;
    if (marketFilter === 'unavailable' && canBuy) continue;

    const reasons = [];
    if (limit) reasons.push('已达同款上限');
    if (shortfall) reasons.push('还差 ' + shortfall.toLocaleString('zh-CN') + ' 金币');
    const action = canBuy
      ? '<button type="button" class="btn primary" data-buy="' + esc(m.id) + '">购买</button>'
      : '<span class="market-unavailable">' + reasons.join(' · ') + '</span>';
    cards.push('<div class="card car-market-card">' + carImg(m, 'car-thumb big') +
      '<div class="title"><span class="car-name">' + esc(m.name) + '</span></div>' +
      '<div class="stat-line"><span>价格 <b>' + m.price.toLocaleString('zh-CN') + '</b></span>' +
      '<span>系数 <b>×' + m.multiplier + '</b></span></div>' +
      '<div class="sub">预计 ' + (baseRate * m.multiplier).toFixed(1) + ' 金币/分钟 · 8 小时封顶 ' +
      m.maxIncome.toLocaleString('zh-CN') + '</div>' +
      '<div class="actions"><span class="badge">已拥有 ' + owned + '/3</span>' +
      action + '</div></div>');
  }
  $('#market-count').textContent = '共 ' + cards.length + ' 款';
  $('#market-cars').innerHTML = cards.join('') || '<p class="empty-state">暂无符合条件的车型</p>';
}

function renderRank() {
  if (!rank || !rank.cash) return $('#tab-rank').innerHTML = '<h2>排行榜</h2><div class="empty-state">还没有玩家</div>';
  const fmt = n => n.toLocaleString('zh-CN');
  const board = (title, unit, list, valueKey) => {
    let html = '<h2>' + title + '</h2><div class="card"><table><thead><tr><th>排名</th><th>昵称</th><th>最好的车</th><th>' + unit + '</th></tr></thead><tbody>';
    list.forEach(r => {
      html += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
        '<td>' + nickAction(r.id, r.nickname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
        '<td>' + esc(r.bestModel) + '</td><td><b>' + fmt(r[valueKey]) + '</b></td></tr>';
    });
    html += '</tbody></table></div>';
    return html;
  };
  const todayReps = rank.todayReports || [];
  let todayHtml = '<h2>今日实时举报榜 <span class="hint">今日已用 ' + (rank.myReportsToday ?? 0) + ' / ' +
    (rank.reportDailyLimit ?? 5) + ' 次</span></h2><div class="card">';
  if (!todayReps.length) {
    todayHtml += '<div class="empty-state">今日暂无人举报，停满 2 小时的外来车即可举报</div>';
  } else {
    todayHtml += '<table><thead><tr><th>名次</th><th>昵称</th><th>今日举报</th></tr></thead><tbody>';
    todayReps.forEach(r => {
      todayHtml += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
        '<td>' + nickAction(r.id, r.nickname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
        '<td><b>' + r.reports + ' 次</b></td></tr>';
    });
    todayHtml += '</tbody></table>';
  }
  todayHtml += '</div>';
  let reportHtml = '<h2>昨日举报榜</h2><div class="card">';
  const reps = rank.reports || [];
  if (!reps.length) {
    reportHtml += '<div class="empty-state">昨日无人举报，快去把停满 2 小时的外来车举报赶走吧</div>';
  } else {
    reportHtml += '<table><thead><tr><th>名次</th><th>昵称</th><th>举报次数</th><th>昨日奖励</th></tr></thead><tbody>';
    reps.forEach(r => {
      reportHtml += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
        '<td>' + nickAction(r.id, r.nickname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
        '<td>' + r.reports + ' 次</td><td><b>' + fmt(r.reward) + '</b></td></tr>';
    });
    reportHtml += '</tbody></table>';
  }
  reportHtml += '</div>';
  const note = '<p class="sub" style="margin-top:10px">总资产 = 现金 + 全部车辆价值。举报停满 2 小时的外来车可得积分（每日计 5 次），' +
    '每日凌晨按昨日举报次数排名：前 5 名按当日现金 3% / 2.4% / 1.8% / 1.2% / 0.6% 获得奖励。</p>';
  $('#tab-rank').innerHTML = board('现金排行榜', '现金', rank.cash, 'coins') +
    board('总资产排行榜', '总资产', rank.asset, 'asset') + todayHtml + reportHtml + note;
}

const LEDGER_NAME = {
  PARK_INCOME: '停车收益', TICKET_FINE: '贴条罚金', REPORT_FINE: '举报罚金', REPORT_REWARD: '举报榜奖励',
  BUY_CAR: '买车', SELL_CAR: '二手卖车', ADMIN_ADJUST: '管理员调整'
};

function ledgerSource(entry) {
  const name = entry.counterpartyNickname;
  if (entry.type === 'PARK_INCOME') return name ? '来自「' + nickAction('', name) + '」的停车场' : '车场未记录';
  if (entry.type === 'TICKET_FINE') {
    if (entry.amount > 0) return name ? '来自「' + nickAction('', name) + '」的车辆' : '车主未记录';
    return name ? '由「' + nickAction('', name) + '」贴条' : '贴条人未记录';
  }
  if (entry.type === 'REPORT_FINE') return name ? '由「' + nickAction('', name) + '」举报' : '举报人未记录';
  return '';
}

function renderLedger() {
  let html = '<h2>金币流水 <span class="hint">最近 100 条</span></h2>';
  if (!ledger.length) return $('#tab-ledger').innerHTML = html + '<div class="empty-state">暂无流水</div>';
  html += '<div class="card"><table><thead><tr><th>时间</th><th>类型</th><th>金额</th></tr></thead><tbody>';
  ledger.forEach(l => {
    const positive = l.amount > 0;
    const source = ledgerSource(l);
    html += '<tr><td>' + fmt(l.createdAt) + '</td><td>' + esc(LEDGER_NAME[l.type] || l.type) +
      (source ? '<small class="ledger-source">' + source + '</small>' : '') + '</td>' +
      '<td class="ledger-amount" style="color:' + (positive ? 'var(--green)' : 'var(--red)') + '">' +
      (positive ? '+' : '') + l.amount.toLocaleString('zh-CN') + '</td></tr>';
  });
  html += '</tbody></table></div>';
  $('#tab-ledger').innerHTML = html;
}

function renderSettings() {
  const canChange = !me.nicknameChangedAt || Date.now() - me.nicknameChangedAt >= 30 * 60 * 1000;
  $('#tab-settings').innerHTML =
    '<h2>设置</h2><div class="card" style="max-width:460px">' +
    '<div class="title">修改昵称</div>' +
    '<div class="sub">上次修改：' + (me.nicknameChangedAt ? fmt(me.nicknameChangedAt) : '从未') + ' · 30 分钟一次</div>' +
    '<div class="actions"><input id="new-nick" class="inline-input" maxlength="12" value="' + esc(me.nickname) + '">' +
    '<button class="btn primary" id="btn-nick"' + (canChange ? '' : ' disabled') + '>保存</button></div>' +
    (canChange ? '' : '<div class="sub" style="margin-top:8px">冷却中，暂时不能修改</div>') +
    '</div>' +
    '<div class="card" style="max-width:460px;margin-top:12px">' +
    '<div class="title">修改登录 PIN</div>' +
    '<div class="sub">输入当前 4 位 PIN 并设置新 PIN</div>' +
    '<form id="form-change-pin" class="settings-pin-form">' +
    '<input name="oldPin" type="password" inputmode="numeric" maxlength="4" placeholder="当前 PIN" required>' +
    '<input name="newPin" type="password" inputmode="numeric" maxlength="4" placeholder="新 4 位 PIN" required>' +
    '<input name="confirmPin" type="password" inputmode="numeric" maxlength="4" placeholder="确认新 PIN" required>' +
    '<button class="btn primary" type="submit">更新 PIN</button></form></div>' +
    '<div class="card" style="max-width:460px;margin-top:12px">' +
    '<div class="title">音效设置</div>' +
    '<div class="sub" id="settings-mute-state">' +
    (muted ? '当前：已静音（点击开启进出场提示音）' : '当前：已开启（停车与离场播放提示音）') + '</div>' +
    '<div class="actions"><button type="button" class="btn" id="btn-toggle-mute">' +
    (muted ? '开启音效' : '关闭音效') + '</button></div></div>' +
    (adminToken ? '<div class="card" style="max-width:460px;margin-top:12px"><div class="title">管理台</div>' +
      '<div class="sub">生成邀请码、批量管理、赠送车辆</div>' +
      '<div class="actions"><button class="btn" id="btn-open-admin">进入管理台</button></div></div>' : '');
}

const ADMIN_ACTIONS = [
  { id: 'adjust', label: '调整金币', hint: '给每位玩家应用同一个金币增减数额。' },
  { id: 'gift', label: '送车', hint: '车辆直接入库，金币保持原值。同款持有上限也适用于赠送。' },
  { id: 'settle', label: '立即结算', hint: '立即更新这些玩家的停车挂账收益。车辆离场时收益进入钱包。' },
  { id: 'reset-pin', label: '重置 PIN', hint: '玩家下次登录时需要重新设置 PIN。' },
  { id: 'reset', label: '重置玩家', hint: '清空所选玩家的金币、车辆和流水，重新发放初始车辆与车位。' },
  { id: 'delete', label: '删除账号', hint: '永久删除所选玩家的账号、金币、车辆、车位、流水和登录态。' }
];

function adminActionOptions(placeholder) {
  return '<option value="">' + esc(placeholder) + '</option>' +
    ADMIN_ACTIONS.map(action => '<option value="' + action.id + '">' + action.label + '</option>').join('');
}

function syncAdminSelection() {
  const total = overview?.players.length || 0;
  const checked = adminSelected.size;
  const selectAll = $('#adm-select-all');
  if (selectAll) {
    selectAll.checked = total > 0 && checked === total;
    selectAll.indeterminate = checked > 0 && checked < total;
  }
  $('#adm-selection').textContent = '已选 ' + checked + ' 位玩家';
  const action = $('#adm-batch-action');
  action.disabled = !checked;
  $('#adm-batch-open').disabled = !checked || !action.value;
}

function renderAdminPage() {
  const codesBox = $('#adm-codes');
  const playersBox = $('#adm-players');
  if (!overview) {
    adminSelected.clear();
    $('#adm-copy-unused').disabled = true;
    codesBox.innerHTML = '<div class="empty-state">加载中…</div>';
    playersBox.innerHTML = '<div class="empty-state">加载中…</div>';
    syncAdminSelection();
    return;
  }

  const all = overview.invites || [];
  const unused = all.filter(i => !i.usedBy);
  $('#adm-unused').textContent = unused.length;
  $('#adm-used').textContent = all.length - unused.length;
  $('#adm-copy-unused').disabled = !unused.length;

  // 新的排前面，最多渲染 200 个避免 DOM 膨胀
  const shown = all.slice(-200).reverse();
  codesBox.innerHTML = shown.length
    ? shown.map(i => '<span class="code-box' + (i.usedBy ? ' used' : '') + '" data-code="' + esc(i.code) + '"' +
      ' title="' + (i.usedBy ? '已被使用' : '点击复制') + '">' + esc(i.code) + '</span>').join('')
    : '<div class="empty-state">还没有邀请码，点上面「生成邀请码」</div>';

  const players = overview.players || [];
  const activeIds = new Set(players.map(p => p.id));
  for (const id of adminSelected) {
    if (!activeIds.has(id)) adminSelected.delete(id);
  }
  if (!players.length) {
    playersBox.innerHTML = '<div class="empty-state">还没有玩家</div>';
  } else {
    const options = adminActionOptions('选择操作');
    playersBox.innerHTML = '<table><thead><tr>' +
      '<th><input type="checkbox" id="adm-select-all" aria-label="全选玩家"></th>' +
      '<th>昵称</th><th>金币</th><th>车辆</th><th>占车位</th><th>操作</th></tr></thead><tbody>' +
      players.map(p => '<tr><td><input type="checkbox" data-admin-player="' + esc(p.id) +
        '" aria-label="选择 ' + esc(p.nickname) + '"' + (adminSelected.has(p.id) ? ' checked' : '') + '></td>' +
        '<td>' + esc(p.nickname) + '</td><td>' + p.coins.toLocaleString('zh-CN') + '</td><td>' +
        p.carCount + '</td><td>' + p.usedSlots + '/3</td>' +
        '<td><select class="admin-row-action" data-admin-row="' + esc(p.id) + '" aria-label="' +
        esc(p.nickname) + '的管理操作">' + options + '</select></td></tr>').join('') +
      '</tbody></table>';
  }
  syncAdminSelection();
}

function openAdminAction(actionId, playerIds) {
  const action = ADMIN_ACTIONS.find(item => item.id === actionId);
  const players = overview?.players.filter(p => playerIds.has(p.id)) || [];
  if (!action || !players.length) return;
  const isDelete = actionId === 'delete';
  const isGift = actionId === 'gift';
  const giftModels = overview.models || [];
  const expected = isDelete ? (players.length === 1 ? players[0].nickname : '确认删除') : '';
  let fields = '';
  if (actionId === 'adjust') {
    fields = '<label class="dialog-field">每人调整金币<input type="number" name="amount" step="1" ' +
      'placeholder="正数加金币，负数扣金币" required></label>';
  } else if (isGift) {
    fields = '<label class="dialog-field">车型<select name="modelId" required>' +
      '<option value="">请选择车型</option>' + giftModels.map(model =>
        '<option value="' + esc(model.id) + '">' + esc(model.name) + '</option>').join('') +
      '</select></label><div class="admin-gift-preview hidden"></div>' +
      '<label class="dialog-field">每人赠送数量<input type="number" name="quantity" min="1" max="' +
      overview.maxPerModel + '" step="1" value="1" required></label>';
  } else if (isDelete) {
    fields = '<label class="dialog-field">输入「' + esc(expected) +
      '」确认删除<input name="confirmation" autocomplete="off" required></label>';
  }

  openModal(action.label, '<form id="admin-action-form">' +
    '<p class="admin-action-recipients">对象（' + players.length + ' 位）：' +
    players.map(p => esc(p.nickname)).join('、') + '</p>' +
    '<p class="admin-action-hint">' + action.hint + '</p>' + fields +
    '<p id="admin-action-error" class="msg hidden" role="alert"></p>' +
    '<footer class="parking-dialog-footer"><button class="dialog-action' +
    (isDelete || actionId === 'reset' ? ' danger' : '') + '">确认' + action.label + '</button></footer></form>');

  const form = $('#admin-action-form');
  const errorBox = $('#admin-action-error');
  const showError = (message) => {
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
  };
  if (isGift) {
    form.elements.modelId.onchange = (e) => {
      const model = giftModels.find(item => item.id === e.target.value);
      const preview = form.querySelector('.admin-gift-preview');
      preview.innerHTML = model ? carImg(model, 'admin-gift-car', true) + '<strong>' + esc(model.name) + '</strong>' : '';
      preview.classList.toggle('hidden', !model);
    };
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    errorBox.classList.add('hidden');
    const body = { action: actionId, playerIds: players.map(p => p.id) };
    if (isDelete && form.elements.confirmation.value.trim() !== expected) {
      showError('确认内容不匹配');
      return;
    }
    if (actionId === 'adjust') body.amount = Number(form.elements.amount.value);
    if (isGift) {
      body.modelId = form.elements.modelId.value;
      body.quantity = Number(form.elements.quantity.value);
    }
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const result = await api('/api/admin/players/batch', { method: 'POST', body });
      if (form.isConnected) closeModal();
      toast(isGift ? '已给 ' + result.count + ' 位玩家赠送 ' + result.giftedCount + ' 辆车' :
        action.label + '完成 · ' + result.count + ' 位玩家');
      await refreshAdminView();
    } catch (error) {
      button.disabled = false;
      showError(error.message);
    }
  };
}

// ---------------- 弹窗 ----------------

function openModal(title, content) {
  modalCloseHook = null;
  const modal = $('#modal-box');
  $('#modal-content').innerHTML = '<header class="parking-dialog-header"><h2 id="modal-title">' + esc(title) +
    '</h2><button type="button" class="dialog-close" aria-label="关闭" id="modal-cancel">×</button></header>' +
    content;
  $('#modal-cancel').onclick = closeModal;
  modal.showModal();
}

function closeModal() {
  clearTimeout(detailTimer);
  vehicleDetail = null;
  const hook = modalCloseHook;
  modalCloseHook = null;
  $('#modal-box').close();
  $('#modal-content').replaceChildren();
  if (hook) hook();
}

async function markBriefingSeen() {
  try { await api('/api/me/seen', { method: 'POST', body: {} }); } catch { /* ignore */ }
}

function openBriefingModal(b) {
  const items = [];
  for (const t of b.tickets || []) {
    items.push('<li>被 ' + nickAction('', t.counterpartyNickname, t.counterpartyNickname || '好友') +
      ' 贴条，罚款 <b>−' + Math.abs(t.amount).toLocaleString('zh-CN') + '</b> 金币 <small>' + fmt(t.createdAt) + '</small></li>');
  }
  for (const r of b.reports || []) {
    items.push('<li>被 ' + nickAction('', r.counterpartyNickname, r.counterpartyNickname || '好友') +
      ' 举报，罚款 <b>−' + Math.abs(r.amount).toLocaleString('zh-CN') + '</b> 金币（充公） <small>' + fmt(r.createdAt) + '</small></li>');
  }
  for (const w of b.rewards || []) {
    items.push('<li>昨日举报榜发奖：获得 <b>+' + w.amount.toLocaleString('zh-CN') + '</b> 金币 <small>' + fmt(w.createdAt) + '</small></li>');
  }
  for (const p of b.parkedOnMe || []) {
    items.push('<li>' + nickAction(p.carOwnerId, p.carOwnerNickname) + ' 把「' + esc(p.modelName) +
      '」停进了你的 ' + (p.slotIndex + 1) + ' 号位</li>');
  }
  for (const c of b.fullCars || []) {
    items.push('<li>你的「' + esc(c.modelName) + '」在 ' + nickAction(c.hostId, c.hostNickname) +
      ' 家已停满 8 小时（挂账 <b>' + c.accruedCoin.toLocaleString('zh-CN') + '</b> 金币）</li>');
  }
  for (const m of b.messages || []) {
    items.push('<li>' + nickAction(m.fromId, m.from) + ' 留言：「' + esc(m.text) + '」 <small>' + fmt(m.createdAt) + '</small></li>');
  }
  openModal('你离开期间发生了什么',
    '<ul class="briefing-list">' + items.join('') + '</ul>' +
    '<footer class="parking-dialog-footer"><p>点击好友昵称可直接拜访车场</p>' +
    '<button type="button" class="dialog-action" id="briefing-ack">我知道了</button></footer>');
  modalCloseHook = markBriefingSeen;
  $('#briefing-ack').onclick = closeModal;
}

async function checkBriefing() {
  if (briefingShown || !token) return;
  briefingShown = true;
  try {
    const b = await api('/api/briefing');
    if (!b.hasUpdates) {
      await markBriefingSeen();
      return;
    }
    openBriefingModal(b);
  } catch { /* ignore */ }
}

function openSellModal(carId) {
  const car = cars.find(c => c.id === carId && c.status === 'IDLE');
  if (!car) return toast('只能卖出空闲车辆', true);
  if (cars.length <= 1) return toast('至少保留 1 辆车，无法卖出', true);
  const refund = Math.floor(car.model.price * 0.5);
  openModal('确认二手卖出',
    '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + '</h3>' +
    '<p>新车价格：' + car.model.price.toLocaleString('zh-CN') + ' 金币</p>' +
    '<p>50% 回收可得：<b>+' + refund.toLocaleString('zh-CN') + ' 金币</b></p></div></section>' +
    '<p class="vehicle-status-note">卖出后该车型图鉴仍保持点亮状态，操作不可撤销。</p>' +
    '<footer class="parking-dialog-footer"><p>出售前请确认车内无挂账收益</p>' +
    '<button type="button" class="dialog-action danger" id="sell-confirm">确认卖出</button></footer>');
  $('#sell-confirm').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const d = await api('/api/cars/sell', { method: 'POST', body: { carId: car.id } });
      closeModal();
      toast('已卖出 ' + d.modelName + '，回收 +' + d.refund.toLocaleString('zh-CN') + ' 金币');
      await loadAll();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, true);
    }
  };
}

function slotLabel(slot) {
  return slot.ownerNickname + '的停车场 · ' + (slot.index + 1) + ' 号位';
}

function cooldownSeconds(car, slot) {
  if (!car || !slot || car.lastSlotId !== slot.id || !car.lastParkAt) return 0;
  const left = 60000 - (Date.now() - car.lastParkAt);
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

const PARK_PHRASES = ['顺路借停一会~', '求不贴条，马上开走', '给你院子加点人气'];
const TICKET_PHRASES = ['交保护费了！', '车位费结一下~', '停太久了哥', '借你油费一用', '下次停远点😄', '贴条手下留情'];

function openParkModal(carId, slotId) {
  const idleCars = cars.filter(c => c.status === 'IDLE')
    .sort((a, b) => b.model.multiplier - a.model.multiplier || a.createdAt - b.createdAt);
  const emptySlots = slots.filter(s => !s.car);
  if (!idleCars.length) return toast('没有空闲车辆，先去车库买一辆', true);
  if (!emptySlots.length) return toast('暂时没有空车位', true);

  const fixedSlot = emptySlots.find(s => s.id === slotId);
  if (slotId && !fixedSlot) return toast('这个车位已被占用', true);
  const selectedCar = idleCars.find(c => c.id === carId) || idleCars[0];
  const revenge = revengeNicknames();
  const vacantByOwner = new Map();
  for (const s of emptySlots) vacantByOwner.set(s.ownerId, (vacantByOwner.get(s.ownerId) || 0) + 1);
  if (!fixedSlot) {
    emptySlots.sort((a, b) =>
      Number(a.ownerId === me.id) - Number(b.ownerId === me.id) ||
      Number(revenge.has(b.ownerNickname)) - Number(revenge.has(a.ownerNickname)) ||
      (vacantByOwner.get(b.ownerId) || 0) - (vacantByOwner.get(a.ownerId) || 0) ||
      a.ownerNickname.localeCompare(b.ownerNickname, 'zh') || a.index - b.index);
  }
  const slotOptionText = (s, car) => {
    const parts = [];
    if (s.ownerId === me.id) parts.push('自家 · 无收益');
    else {
      if (revenge.has(s.ownerNickname)) parts.push('曾贴过我');
      parts.push('空' + (vacantByOwner.get(s.ownerId) || 1));
    }
    const cd = cooldownSeconds(car, s);
    if (cd > 0) parts.push('冷却中 ' + cd + 's');
    return slotLabel(s) + '（' + parts.join(' · ') + '）';
  };
  const target = fixedSlot
    ? '<p class="parking-target">' + esc(slotLabel(fixedSlot)) + '</p>'
    : '<label class="dialog-field">停车场<select id="park-slot">' + emptySlots.map(s =>
      '<option value="' + esc(s.id) + '">' + esc(slotOptionText(s, selectedCar)) + '</option>').join('') + '</select></label>';
  const choices = idleCars.map(c =>
    '<label class="pick-option"><input type="radio" name="park-car" value="' + esc(c.id) + '"' +
    (c.id === selectedCar.id ? ' checked' : '') + '><span class="pick-card">' +
    carImg(c.model, 'pick-car-art', true) + '<strong>' + esc(c.model.name) + '</strong>' +
    '<small>收益系数 ×' + c.model.multiplier + '</small></span></label>').join('');
  const parkMsgBlock = '<div id="park-msg-wrap" class="park-msg-wrap">' +
    '<label class="dialog-field">借停留言（可选，发给车位主）<input id="park-msg" maxlength="40" placeholder="顺路借停一会~"></label>' +
    '<div class="quick-phrases">' + PARK_PHRASES.map(p =>
      '<button type="button" class="phrase-chip" data-phrase="' + esc(p) + '" data-phrase-target="#park-msg">' + esc(p) + '</button>'
    ).join('') + '</div></div>';

  openModal('选一辆车', '<form id="park-form">' + target +
    '<fieldset class="pick-vehicles"><legend class="visually-hidden">空闲车辆</legend>' + choices + '</fieldset>' +
    parkMsgBlock +
    '<footer class="parking-dialog-footer"><p id="park-estimate"></p>' +
    '<button class="dialog-action" id="park-confirm">确认停车</button></footer></form>');
  const form = $('#park-form');
  const selected = () => ({
    car: idleCars.find(c => c.id === form.querySelector('[name="park-car"]:checked').value),
    slot: fixedSlot || emptySlots.find(s => s.id === $('#park-slot').value)
  });
  function updateEstimate() {
    const { car, slot } = selected();
    const slotSelect = $('#park-slot');
    if (slotSelect) {
      for (const option of slotSelect.options) {
        const s = emptySlots.find(item => item.id === option.value);
        if (s) option.textContent = slotOptionText(s, car);
      }
    }
    $('#park-msg-wrap').classList.toggle('hidden', slot.ownerId === me.id);
    const cd = cooldownSeconds(car, slot);
    const minuteRate = car.model.multiplier * baseRate;
    $('#park-estimate').textContent = cd > 0
      ? '冷却中：同一车位需间隔 60 秒（还剩 ' + cd + ' 秒）'
      : slot.ownerId === me.id ? '自家车位无收益'
        : minuteRate.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' 金币 / 分钟 · 最多 8 小时';
  }
  updateEstimate();
  form.onchange = updateEstimate;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = $('#park-confirm');
    const { car, slot } = selected();
    button.disabled = true;
    try {
      const message = slot.ownerId === me.id ? '' : ($('#park-msg')?.value || '');
      const d = await api('/api/park', { method: 'POST', body: { carId: car.id, slotId: slot.id, message } });
      toast(d.self ? '已停入自家车位' : '停车成功，开始赚金币');
      finishMovement(d.event);
    } catch (error) {
      button.disabled = false;
      toast(error.message, true);
      scheduleRefresh();
    }
  };
}

function ticketQuote(label) {
  return '<div class="ticket-quote"><span class="ticket-quote-label">' + esc(label) + '</span>' +
    '<strong id="ticket-quote-amount" aria-live="polite">计算中…</strong>' +
    '<details class="ticket-rule"><summary aria-label="罚金计算规则">?</summary>' +
    '<p id="ticket-rule-text">正在同步计算规则…</p></details></div>';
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
  const quote = $('#ticket-quote-amount');
  if (quote && car.ticketPenalty) {
    const amount = car.ticketPenalty.amount.toLocaleString('zh-CN') + ' 金币';
    if (quote.textContent !== amount) quote.textContent = amount;
  }
  const rule = $('#ticket-rule-text');
  if (rule && ticketRule) {
    rule.textContent = '罚金 = ' + ticketRule.priceFactor + ' × √车价 ×（已停整分钟数 ÷ ' +
      ticketRule.capMinutes + '），四舍五入。停车满 ' + ticketRule.capMinutes / 60 +
      ' 小时后封顶。贴条时，罚金从车主金币扣除，转给车位主人。';
  }
  const rate = (baseRate * car.factor).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
  const time = car.parkedAt ? fmt(car.parkedAt) : '正在同步';
  const full = isCarFull(car);
  const now = Date.now();
  const parkedMs = car.parkedAt ? Math.max(0, now - car.parkedAt) : (car.settledMinutes ?? 0) * 60000;
  const notes = [];
  if (car.factor > 0) {
    notes.push(full
      ? '已满 8 小时封顶，收益不再增长，建议开回车库'
      : '距 8 小时封顶还剩约 ' + fmtDuration(Math.max(0, 480 * 60000 - parkedMs)));
  }
  if (slot.ownerId !== car.playerId) {
    notes.push(parkedMs >= 2 * 60 * 60 * 1000
      ? '已停满 2 小时，可被其他玩家举报'
      : '距可被举报还剩约 ' + Math.ceil((2 * 60 * 60 * 1000 - parkedMs) / 60000) + ' 分钟');
  }
  $('#vehicle-detail-stats').innerHTML = '<dl class="vehicle-metrics">' +
    '<div class="metric-earned"><dt>当前挂账收益</dt><dd>' + car.accruedCoin.toLocaleString('zh-CN') + ' <small>金币（回库入账）</small></dd></div>' +
    '<div><dt>每分钟收益</dt><dd>' + rate + ' <small>金币</small></dd></div>' +
    '<div class="' + (full ? 'metric-warn' : '') + '"><dt>已停放</dt><dd>' + ((car.settledMinutes ?? 0) / 60).toFixed(1) + ' <small>/ 8 小时</small></dd></div></dl>' +
    '<p class="vehicle-parked-at">停入时间 <time>' + time + '</time></p>' +
    (notes.length ? '<p class="vehicle-status-note">' + esc(notes.join(' · ')) + '</p>' : '');
}

async function refreshVehicleDetail() {
  clearTimeout(detailTimer);
  const current = vehicleDetail;
  if (!current) return;
  const revision = lotRevision;
  let delay = 30000;
  try {
    const state = await api('/api/slots');
    if (vehicleDetail === current && revision === lotRevision) {
      const slot = state.slots.find(slot => slot.id === current.slotId);
      ticketRule = state.ticketRule;
      updateVehicleDetail(slot);
      if (slot?.car?.id !== current.carId) return;
      const next = slot.car.ticketPenalty?.refreshInMs;
      if ($('#ticket-quote-amount') && Number.isFinite(next)) delay = Math.min(delay, next + 120);
    }
  } catch { /* Keep the last displayed values until the next refresh. */ }
  if (vehicleDetail === current) {
    clearTimeout(detailTimer);
    detailTimer = setTimeout(refreshVehicleDetail, delay);
  }
}

function openVehicleDetails(slot) {
  const car = slot.car;
  const ownCar = car.playerId === me.id;
  const canTicket = !ownCar && slot.ownerId === me.id;
  let actions = '';
  if (ownCar) {
    actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions">' +
      (slot.ownerId !== me.id ? ticketQuote('当前贴条罚金') : '<p>回车库时统一结算停车收益</p>') +
      '<button type="button" class="dialog-action" id="unpark-confirm">开回车库</button></footer>';
  } else if (canTicket) {
    actions = '<form id="vehicle-detail-actions"><label class="dialog-field">留言（可选）<input id="ticket-msg" maxlength="80"></label>' +
      '<div class="quick-phrases">' + TICKET_PHRASES.map(p =>
        '<button type="button" class="phrase-chip" data-phrase="' + esc(p) + '" data-phrase-target="#ticket-msg">' + esc(p) + '</button>'
      ).join('') + '</div>' +
      '<footer class="parking-dialog-footer">' + ticketQuote('现在贴条可得') +
      '<button class="dialog-action danger" id="ticket-confirm">贴条赶走</button></footer></form>';
  } else {
    const parkedMs = Date.now() - (car.parkedAt || 0);
    const ready = parkedMs >= 2 * 60 * 60 * 1000;
    const leftMin = Math.ceil((2 * 60 * 60 * 1000 - parkedMs) / 60000);
    actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions"><p>' + (ready
      ? '该车已停放超过 2 小时。举报等同贴条：车主按贴条规则支付罚金，但车位主收益充公，你获得 1 次举报积分（每日计 5 次）。'
      : '该车停放未满 2 小时，满 2 小时后可举报（还差约 ' + leftMin + ' 分钟）。') + '</p>' +
      (ready ? '<button class="dialog-action danger" id="report-confirm">举报赶走</button>' : '') + '</footer>';
  }

  openModal('车辆详情',
    '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + '</h3><p>车主 · ' + nickAction(car.playerId, car.ownerNickname) + '</p>' +
    '<p>' + nickAction(slot.ownerId, slot.ownerNickname, slotLabel(slot)) + '</p></div></section>' +
    '<div id="vehicle-detail-stats" aria-live="polite"></div>' + actions);
  vehicleDetail = { slotId: slot.id, carId: car.id };
  updateVehicleDetail(slot);
  refreshVehicleDetail();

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
  $('#btn-mute').onclick = () => {
    muted = !muted;
    syncMuteUi();
    toast(muted ? '已开启静音模式' : '已开启音效');
  };
  $('#lot-next').onclick = visitNextFriend;
  let carouselWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width;
    if (carouselWidth === width) return;
    carouselWidth = width;
    centerActiveFriendThumbnail();
  }).observe($('#friend-carousel'));

  $('#lot-navigation').onclick = () => {
    if (activeLotOwnerId && activeLotOwnerId !== me.id) openParkingLot(me.id);
    else switchTab('friends');
    scheduleRefresh();
  };
  $('#unpark-all').onclick = unparkAll;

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
      adminSelected.clear();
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

  $('#adm-batch-action').innerHTML = adminActionOptions('选择批量操作');
  $('#adm-batch-action').onchange = syncAdminSelection;
  $('#adm-batch-open').onclick = () => openAdminAction($('#adm-batch-action').value, adminSelected);
  $('#adm-copy-unused').onclick = () => {
    const codes = overview.invites.filter(item => !item.usedBy).map(item => item.code);
    copyCode(codes.join('\n'), '已复制 ' + codes.length + ' 个未用邀请码');
  };
  $('#adm-players').onchange = (event) => {
    const field = event.target;
    if (field.id === 'adm-select-all') {
      adminSelected.clear();
      for (const checkbox of $$('[data-admin-player]')) {
        checkbox.checked = field.checked;
        if (field.checked) adminSelected.add(checkbox.dataset.adminPlayer);
      }
    } else if (field.matches('[data-admin-player]')) {
      if (field.checked) adminSelected.add(field.dataset.adminPlayer);
      else adminSelected.delete(field.dataset.adminPlayer);
    } else if (field.matches('[data-admin-row]')) {
      const action = field.value;
      field.value = '';
      openAdminAction(action, new Set([field.dataset.adminRow]));
    }
    syncAdminSelection();
  };

  $('#btn-admin-back').onclick = hideAdminPage;

  $('#btn-admin-logout').onclick = async () => {
    adminSelected.clear();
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
    if (b.dataset.tab === 'friends' || b.dataset.tab === 'market') scheduleRefresh();
  });

  $$('[data-market-filter]').forEach(button => {
    button.onclick = () => {
      marketFilter = button.dataset.marketFilter;
      renderMarket();
    };
  });

  $$('[data-friends-filter]').forEach(button => {
    button.onclick = () => {
      friendsFilter = button.dataset.friendsFilter;
      renderFriends();
    };
  });

  document.addEventListener('submit', async (e) => {
    if (e.target.id !== 'form-change-pin') return;
    e.preventDefault();
    const form = e.target;
    const oldPin = form.elements.oldPin.value.trim();
    const newPin = form.elements.newPin.value.trim();
    const confirmPin = form.elements.confirmPin.value.trim();
    if (!/^\d{4}$/.test(newPin)) return toast('新 PIN 需为 4 位数字', true);
    if (newPin !== confirmPin) return toast('两次输入的新 PIN 不一致', true);
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await api('/api/me/pin', { method: 'POST', body: { oldPin, newPin } });
      form.reset();
      toast('PIN 已修改，下次登录请使用新 PIN');
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  document.addEventListener('click', async (e) => {
    const t = e.target;
    const visitPlayer = t.closest('[data-visit-player]');
    const phraseBtn = t.closest('[data-phrase]');
    const sellCar = t.closest('[data-sell-car]');
    const toggleMute = t.closest('#btn-toggle-mute');
    const parkCar = t.closest('[data-park-car]');
    const sceneSlot = t.closest('[data-scene-slot]');
    const detail = t.closest('[data-car-details]');
    const friend = t.closest('[data-friend-id]');
    const buy = t.closest('[data-buy]');
    const gen = t.closest('#adm-gen');
    const codeBox = t.closest('.code-box[data-code]');
    const settleBtn = t.closest('#adm-settle');
    const openAdmin = t.closest('#btn-open-admin');
    const nickBtn = t.closest('#btn-nick');

    if (visitPlayer) {
      closeModal();
      openParkingLot(visitPlayer.dataset.visitPlayer);
      scheduleRefresh();
    } else if (phraseBtn) {
      const input = $(phraseBtn.dataset.phraseTarget);
      if (input) {
        input.value = phraseBtn.dataset.phrase;
        input.focus();
      }
    } else if (sellCar) {
      openSellModal(sellCar.dataset.sellCar);
    } else if (toggleMute) {
      muted = !muted;
      syncMuteUi();
      toast(muted ? '已开启静音模式' : '已开启音效');
    } else if (codeBox) {
      copyCode(codeBox.dataset.code);
    } else if (openAdmin) {
      showAdminPage();
    } else if (friend?.dataset.friendId) {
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
    } else if (settleBtn) {
      try {
        await api('/api/admin/settle', { method: 'POST', body: {} });
        toast('全员结算完成');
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
