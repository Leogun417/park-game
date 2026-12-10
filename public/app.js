import { ParkingScene, escapeMarkup as esc, vehicleImage as carImg } from './parking-scene.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

let token = localStorage.getItem('q_token') || '';
let adminToken = localStorage.getItem('q_admin_token') || '';
let me = null;
let models = [];
let baseRate = 20;
let maxPerModel = 2;
let sellRefundRate = 0.6;
let slot3Price = 120000;
let cars = [];
let slots = [];
let hotspots = [];
let topRival = null;
let lotCooldowns = {};
let rank = [];
let ledger = [];
let messages = [];
let parkingHistory = [];
let shopState = { economyIndex: 16000, coneUnlockFee: 800, items: [] };
let feed = [];
let overview = null;
const adminSelected = new Set();
let es = null;
let lastSseActivityAt = 0;
let lastLoadAt = 0;
let pollTimer = 0;
let currentTab = 'home';
let homeNoteTab = 'messages';
let rankTab = 'asset';
let ledgerTab = 'ledger';
let marketSubTab = 'cars';
let marketFilter = 'all';
let friendsFilter = 'vacancy';
let muted = localStorage.getItem('q_muted') === '1';
let briefingShown = false;
let announcementState = null;
let announcementChecked = false;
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
  $('#me-nick').textContent = me.username || me.nickname;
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
  me = null;
  cars = [];
  slots = [];
  adminSelected.clear();
  localStorage.removeItem('q_token');
  localStorage.removeItem('q_admin_token');
  if (es) { es.close(); es = null; }
  clearTimeout(refreshTimer);
  clearInterval(pollTimer);
  pollTimer = 0;
  closeModal();
  activeLotOwnerId = '';
  hotspots = [];
  topRival = null;
  lotCooldowns = {};
  parkingHistory = [];
  shopState = { economyIndex: 16000, coneUnlockFee: 800, items: [] };
  marketSubTab = 'cars';
  marketFilter = 'all';
  friendsFilter = 'vacancy';
  homeNoteTab = 'messages';
  rankTab = 'asset';
  ledgerTab = 'ledger';
  feed = [];
  briefingShown = false;
  announcementState = null;
  announcementChecked = false;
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
  startLightPoll();
  checkAnnouncementAndBriefing();
}

function startLightPoll() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (!token || document.hidden || $('#app').classList.contains('hidden') || loading) return;
    const sessionToken = token;
    const revision = lotRevision;
    try {
      const [meD, carsD, slotsD] = await Promise.all([api('/api/me'), api('/api/cars'), api('/api/slots')]);
      if (sessionToken !== token) return;
      me = meD.player;
      topRival = meD.topRival || null;
      cars = carsD.cars;
      models = carsD.models;
      baseRate = carsD.baseRate || 20;
      if (revision === lotRevision) {
        slots = slotsD.slots;
        hotspots = slotsD.hotspots || [];
        lotCooldowns = slotsD.lotCooldowns || {};
        ticketRule = slotsD.ticketRule;
        if (vehicleDetail) updateVehicleDetail(slots.find(slot => slot.id === vehicleDetail.slotId));
        updateHeader();
        const friends = friendLots();
        renderParkingLot(friends);
        renderHomeCars();
        renderFriends(friends);
      } else {
        scheduleRefresh();
      }
    } catch { /* ignore transient poll errors */ }
  }, 45000);
}

function scheduleRefresh(immediate = false) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(loadAll, immediate ? 0 : 100);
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
    const [meD, carsD, slotsD, rankD, ledgerD, msgD, feedD, histD, shopD] = await Promise.all([
      api('/api/me'), api('/api/cars'), api('/api/slots'),
      api('/api/leaderboard'), api('/api/ledger'), api('/api/messages'), api('/api/feed'),
      api('/api/parking-history'), api('/api/shop')
    ]);
    if (sessionToken !== token) return;
    lastLoadAt = Date.now();
    me = meD.player;
    topRival = meD.topRival || null;
    cars = carsD.cars;
    models = carsD.models;
    baseRate = carsD.baseRate || 20;
    maxPerModel = carsD.maxPerModel || 2;
    sellRefundRate = carsD.sellRefundRate || 0.6;
    slot3Price = carsD.slot3Price || 120000;
    if (revision === lotRevision) {
      slots = slotsD.slots;
      hotspots = slotsD.hotspots || [];
      lotCooldowns = slotsD.lotCooldowns || {};
      ticketRule = slotsD.ticketRule;
      if (vehicleDetail) updateVehicleDetail(slots.find(slot => slot.id === vehicleDetail.slotId));
    } else {
      reloadRequested = true;
    }
    rank = rankD;
    ledger = ledgerD.list;
    messages = msgD.list;
    feed = feedD.list || [];
    parkingHistory = histD.list || [];
    shopState = shopD || shopState;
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
  if (token && me) {
    $('#app').classList.remove('hidden');
    loadAll();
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
  if (!token) return;
  lastSseActivityAt = Date.now();
  es = new EventSource('/api/events?token=' + encodeURIComponent(token));
  es.onopen = () => {
    lastSseActivityAt = Date.now();
    scheduleRefresh();
  };
  es.addEventListener('ping', () => {
    lastSseActivityAt = Date.now();
  });
  es.onmessage = (e) => {
    lastSseActivityAt = Date.now();
    let d;
    try { d = JSON.parse(e.data); } catch { return; }
    if (d.type === 'movement') {
      showMovement(d);
      const applied = applyMovement(d);
      if (d.reason === 'park' && d.lotOwnerId === me.id && d.carOwnerId !== me.id) {
        toast(d.by + ' 将「' + d.model.name + '」停进了你的 ' + (d.slotIndex + 1) + ' 号车位' +
          (d.message ? ' · 「' + d.message + '」' : ''), false, 8000);
      }
      // 乐观更新失败（本地状态已过期）或正在围观该车场 / 朋友列表，均强制全量对齐
      if (!applied || d.lotOwnerId === activeLotOwnerId || currentTab === 'friends') {
        scheduleRefresh();
        return;
      }
      if (d.lotOwnerId !== me.id && d.carOwnerId !== me.id) return;
    } else if (d.type === 'income') {
      toast('停车收益挂账 +' + d.amount + ' 金币（回车库时结算）');
    } else if (d.type === 'report-reward') {
      const myUser = me.username || me.nickname;
      (d.list || []).forEach(w => {
        if ((w.username || w.nickname) === myUser) toast('举报榜第 ' + w.rank + ' 名（' + w.reports + ' 次举报）获奖 ' + w.reward.toLocaleString('zh-CN') + ' 金币');
      });
      scheduleRefresh();
    } else if (d.type === 'ticketed') {
      const notice = d.reason === 'shield'
        ? d.by + ' 试图动你的「' + d.modelName + '」，已被【你知道我爸是谁吗】弹飞并平安回库！'
        : d.reason === 'ticket' ? d.by + ' 给你的「' + d.modelName + '」贴了条，车辆已回库' : d.by;
      toast(notice +
        (d.fine ? '，罚款 −' + d.fine.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.income ? '，停车收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.message ? ' · ' + d.message : ''), d.reason !== 'shield', 8000);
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
  if (!document.hidden && currentTab === 'home' && !$('#app').classList.contains('hidden')) parkingScene.play(event);
}

function applyMovement(event) {
  const slot = slots.find(s => s.id === event.slotId);
  if (!slot) return false;
  const previous = slot.car?.id;
  if (event.direction === 'in') {
    if (previous === event.carId) return true;
    slot.car = {
      id: event.carId, playerId: event.carOwnerId, ownerNickname: event.by, model: event.model,
      accruedCoin: 0, factor: event.carOwnerId === event.lotOwnerId ? 0 : event.model.multiplier,
      parkedAt: Date.now(), settledMinutes: 0
    };
  } else {
    if (!previous) return true;
    if (previous !== event.carId) return false;
    slot.car = null;
  }
  lotRevision++;
  if (vehicleDetail?.slotId === slot.id) updateVehicleDetail(slot);
  const friends = friendLots();
  renderParkingLot(friends);
  renderFriends(friends);
  return true;
}

function handleForegroundResume() {
  if (!token || document.hidden || $('#app').classList.contains('hidden')) return;
  parkingScene.clearAnimations();
  if (!es || es.readyState === EventSource.CLOSED || Date.now() - lastSseActivityAt > 35000) {
    connectSse();
  }
  scheduleRefresh(true);
}

function finishMovement(event) {
  closeModal();
  openParkingLot(event.lotOwnerId);
  showMovement(event);
  applyMovement(event);
  scheduleRefresh();
}

function playerNameToId(username) {
  if (!username) return '';
  const slot = slots.find(s => (s.ownerUsername || s.ownerNickname) === username);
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
  const minMs = (ticketRule?.reportMinMinutes ?? 180) * 60000;
  return Boolean(slot?.car && slot.ownerId !== me?.id && slot.car.playerId !== me?.id &&
    slot.car.parkedAt && Date.now() - slot.car.parkedAt >= minMs);
}

function modelStyleBadge(m) {
  const code = m.style || 'B';
  const label = m.styleInfo?.badge || (code === 'S' ? '🛡️ 稳健' : code === 'A' ? '⚡ 激进' : '⚖️ 均衡');
  return '<span class="badge style-' + esc(code) + '">T' + (m.tier || 1) + ' · ' + esc(label) + '</span>';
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
  const locked = list.filter(s => !s.car && s.cone).length;
  const free = list.filter(s => !s.car && !s.cone).length;
  return free + ' 个空位 / ' + list.length + ' 个车位' + (locked ? '（' + locked + ' 个施工锁）' : '');
}

function openParkingLot(ownerId) {
  const animateThumbnail = currentTab === 'home' && !$('#friend-carousel').classList.contains('hidden') &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches;
  activeLotOwnerId = ownerId;
  renderParkingLot(friendLots());
  switchTab('home');
  centerActiveFriendThumbnail(animateThumbnail ? 'smooth' : 'instant');
}

const EXIT_REASON_TEXT = {
  unpark: '主动开走',
  ticket: '被你贴条',
  report: '被路人举报',
  shield: '金牌逃生',
  admin: '系统清理'
};

function renderHistoryItems(list, limit) {
  if (!list.length) return '<p class="lot-empty">还没有外来车辆来访记录</p>';
  return list.slice(0, limit).map(h => {
    const dur = h.durationMin >= 60
      ? Math.floor(h.durationMin / 60) + ' 小时 ' + (h.durationMin % 60 ? (h.durationMin % 60) + ' 分' : '')
      : Math.max(1, h.durationMin) + ' 分钟';
    const reasonBadge = h.exitReason === 'ticket'
      ? '<span class="badge parked">被贴 +' + h.fineAmount.toLocaleString('zh-CN') + '</span>'
      : h.exitReason === 'report'
        ? '<span class="badge warn">被举报</span>'
        : h.exitReason === 'shield'
          ? '<span class="badge self">金牌逃生</span>'
          : '<span class="badge">' + esc(EXIT_REASON_TEXT[h.exitReason] || h.exitReason) + '</span>';
    return '<div class="history-item"><div class="history-head"><b>' + nickAction(h.visitorId, h.visitorUsername) + '</b>' + reasonBadge + '</div>' +
      '<p>' + esc(h.modelName) + ' · ' + (h.slotIndex + 1) + ' 号位 · 停了 ' + dur +
      (h.earnedCoin ? ' · 赚走 ' + h.earnedCoin.toLocaleString('zh-CN') : '') + '</p>' +
      '<small>' + fmt(h.leftAt) + '</small></div>';
  }).join('');
}

function renderHotspotBanners() {
  const html = hotspots.length
    ? '<strong>🔥 今日黄金商圈（1.25× 收益）</strong>' + hotspots.map(h => {
      const isMe = me && h.id === me.id;
      const label = h.displayParkName + (isMe ? '（我家）' : '');
      return '<button type="button" class="hotspot-chip" data-visit-player="' + esc(h.id) + '">' + esc(label) + '</button>';
    }).join('')
    : '';
  for (const id of ['#hotspot-banner', '#friends-hotspot-banner']) {
    const el = $(id);
    if (!el) continue;
    el.innerHTML = html;
    el.classList.toggle('hidden', !html);
  }
}

function renderParkingLot(friends) {
  renderHotspotBanners();
  const activeIndex = friends.findIndex(friend => friend.id === activeLotOwnerId);
  const visited = friends[activeIndex];
  const isMine = !visited;
  activeLotOwnerId = visited?.id ?? me.id;
  const shown = lotSlots(activeLotOwnerId);
  const foreignCount = slots.filter(s => s.ownerId === me.id && s.car && s.car.playerId !== me.id).length;
  const homeBadge = $('#tab-home-badge');
  if (homeBadge) {
    homeBadge.textContent = String(foreignCount);
    homeBadge.classList.toggle('hidden', foreignCount === 0);
  }
  const myTitle = me.parkName ? me.parkName : '我的停车场';
  const isLotHot = hotspots.some(h => h.id === activeLotOwnerId);
  $('#lot-title').textContent = (isMine ? myTitle : visited.displayParkName) + (isLotHot ? ' 🔥1.25×' : '');
  $('#lot-count').textContent = (isMine ? '' : '车场主：' + visited.name + ' · ') + lotCount(shown);
  $('#lot-navigation').textContent = isMine ? '拜访车场' : '返回我的';
  $('#lot-next-smart').disabled = !friends.length;
  $('#lot-messages').classList.toggle('hidden', !isMine);
  parkingScene.show(activeLotOwnerId, shown, me.id);
  renderFriendLotNavigation(friends, activeIndex);

  $$('[data-home-note]').forEach(btn => {
    const active = btn.dataset.homeNote === homeNoteTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('#home-messages').classList.toggle('hidden', homeNoteTab !== 'messages');
  $('#home-history').classList.toggle('hidden', homeNoteTab !== 'history');

  $('#home-messages').innerHTML = messages.length
    ? messages.slice(0, 5).map(m => '<div class="lot-note"><b>' + nickAction(m.fromId, m.from) + '</b><p>' +
      esc(m.text) + '</p><small>' + fmt(m.createdAt) + '</small></div>').join('')
    : '<p class="lot-empty">还没有留言</p>';
  $('#home-history').innerHTML = renderHistoryItems(parkingHistory, 8);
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
  const rivalEl = $('#rival-banner');
  if (rivalEl) {
    if (topRival) {
      rivalEl.innerHTML = '<span>⚔️ 头号宿敌：<b>' + esc(topRival.username) + '</b>（贴你 ' + topRival.count + ' 次 / -' +
        topRival.totalFine.toLocaleString('zh-CN') + '）</span>' +
        '<button type="button" class="nick-link" data-visit-player="' + esc(topRival.id) + '">去报仇 ↗</button>';
      rivalEl.classList.remove('hidden');
    } else {
      rivalEl.innerHTML = '';
      rivalEl.classList.add('hidden');
    }
  }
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
    const cls = 'feed-item' + (item.pinned ? ' is-pinned' : '') + (item.type === 'REVENGE_TICKET' ? ' is-revenge' : '');
    const pinBadge = item.pinned ? '<span class="feed-pin-tag">📌 置顶</span>' : '';
    return '<div class="' + cls + '"><p>' + pinBadge + esc(item.text) + '</p><div class="feed-meta"><small>' +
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
  const grouped = new Map();
  for (const slot of slots) {
    if (slot.ownerId === me.id) continue;
    if (!grouped.has(slot.ownerId)) grouped.set(slot.ownerId, []);
    grouped.get(slot.ownerId).push(slot);
  }
  const revenge = revengeNicknames();
  return Array.from(grouped, ([id, spots]) => {
    spots.sort((a, b) => a.index - b.index);
    const name = spots[0].ownerUsername || spots[0].ownerNickname;
    const parkName = spots[0].ownerParkName || '';
    const displayParkName = spots[0].ownerDisplayParkName || (parkName || name + '的停车场');
    const initial = [...name][0] || '';
    const available = spots.filter(s => !s.car && !s.cone).length;
    const primeVacant = Boolean(spots[0] && !spots[0].car && !spots[0].cone);
    const myParked = spots.filter(s => s.car?.playerId === me.id).length;
    const reportable = spots.filter(isSlotReportable).length;
    const isHotspot = spots.some(s => s.isHotspot);
    const isTopRival = Boolean(topRival && topRival.id === id);
    return { id, name, parkName, displayParkName, initial, spots, available, primeVacant, myParked, reportable, isHotspot, isTopRival, isRevenge: revenge.has(name) };
  });
}

function visitNextFriend() {
  const entries = [...friendLots()];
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

function renderFriends(allFriends = friendLots()) {
  $$('[data-friends-filter]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.friendsFilter === friendsFilter));
  });
  const list = $('#friends-list');
  if (!allFriends.length) {
    $('#friends-count').textContent = '';
    list.innerHTML = '<p class="friends-empty">还没有朋友加入。朋友注册后会出现在这里。</p>';
    return;
  }

  let items = [...allFriends];
  if (friendsFilter === 'reportable') items = items.filter(f => f.reportable > 0);
  else if (friendsFilter === 'revenge') items = items.filter(f => f.isRevenge);

  if (friendsFilter === 'vacancy') {
    items.sort((a, b) => Number(b.isHotspot) - Number(a.isHotspot) || b.available - a.available || b.reportable - a.reportable || a.name.localeCompare(b.name, 'zh'));
  } else if (friendsFilter === 'reportable') {
    items.sort((a, b) => b.reportable - a.reportable || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
  } else if (friendsFilter === 'revenge') {
    items.sort((a, b) => Number(b.isTopRival) - Number(a.isTopRival) || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
  } else {
    items.sort((a, b) => Number(b.isHotspot) - Number(a.isHotspot) || a.name.localeCompare(b.name, 'zh'));
  }

  $('#friends-count').textContent = items.length + ' / ' + allFriends.length + ' 位朋友';
  if (!items.length) {
    const msg = friendsFilter === 'reportable'
      ? '暂无可举报车辆的好友（需停满 3 小时）'
      : friendsFilter === 'revenge'
        ? '近期流水中没有贴过你或举报过你的好友'
        : '暂无符合条件的朋友';
    list.innerHTML = '<p class="friends-empty">' + msg + '</p>';
    return;
  }

  list.innerHTML = items.map(f => {
    const initial = [...f.name][0] || '';
    const tags = [];
    if (f.isHotspot) tags.push('<span class="badge hot">🔥 黄金商圈 1.25×</span>');
    if (f.primeVacant) tags.push('<span class="badge hot">👑 1号旺位空</span>');
    if (f.isTopRival) tags.push('<span class="badge rival">⚔️ 头号宿敌</span>');
    if (f.myParked) tags.push('<span class="badge parked">我停了 ' + f.myParked + ' 辆</span>');
    if (f.reportable) tags.push('<span class="badge warn">可举报 ' + f.reportable + '</span>');
    if (f.isRevenge && !f.isTopRival) tags.push('<span class="badge self">曾贴过我</span>');
    const statuses = f.spots.map(s => {
      const canReport = isSlotReportable(s);
      const isPrime = Boolean(s.isPrime ?? s.index === 0);
      return '<span class="friend-slot ' + (s.car ? 'is-occupied' : '') + (canReport ? ' is-reportable' : '') + '">' +
        '<small>' + (isPrime ? '👑' : '') + (s.index + 1) + ' 号位' + (canReport ? ' · 可举报' : s.cone ? ' · 施工锁' : isPrime ? ' · 1.15×' : '') + '</small>' +
        '<strong>' + (s.car ? esc(s.car.model.name) : s.cone ? '🚧 施工中' : '空位') + '</strong></span>';
    }).join('');
    return '<button type="button" class="friend-card" data-friend-id="' + esc(f.id) + '">' +
      '<span class="friend-card-header"><span class="friend-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
      '<span class="friend-identity"><strong>' + esc(f.parkName || f.name) +
      (f.parkName ? '<span class="park-sub-owner">(' + esc(f.name) + ')</span>' : '') + '</strong>' +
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
  const bonusPct = me.pokedexBonusPct ?? Math.min(5, Math.floor((unlocked.size / totalModels) * 5));
  const activeCount = cars.filter(c => c.status === 'PARKED').length;
  const maxActive = me.maxActiveCars || 2;
  const maxLimit = me.maxActiveCarsLimit || 4;
  const nextExp = me.nextExpansion || (maxActive === 2 ? { next: 3, price: slot3Price } : maxActive === 3 ? { next: 4, price: 450000 } : null);
  const canExpand = Boolean(nextExp && maxActive < maxLimit);
  const canAffordExpand = Boolean(nextExp && me.coins >= nextExp.price);
  const canSell = cars.length > 1;
  let html = '<h2>我的车库 <span class="hint">空闲车辆支持按 ' + Math.round(sellRefundRate * 100) + '% 二手回收</span></h2>' +
    '<div class="card fleet-quota-card"><div><strong>同时出车上限：' + activeCount + ' / ' + maxActive + ' 辆</strong>' +
    '<div class="sub">' + (canExpand
      ? '决定你最多同时派出几辆车停放（含自停，与自家院子 3 个车位无关）。可解锁第 ' + nextExp.next + ' 辆出车名额（封顶 ' + maxLimit + ' 辆，执照费全额计入总资产）'
      : '已解锁最高 ' + maxLimit + ' 辆同时出车上限，四车齐发！') + '</div></div>' +
    (canExpand
      ? '<button type="button" class="btn primary" id="btn-expand-fleet"' + (canAffordExpand ? '' : ' disabled') + '>' +
        (canAffordExpand ? '解锁第 ' + nextExp.next + ' 辆出车名额 (' + nextExp.price.toLocaleString('zh-CN') + ')' : '需 ' + nextExp.price.toLocaleString('zh-CN') + ' 金币') + '</button>'
      : '<span class="badge idle">已满额</span>') + '</div>' +
    '<div class="card pokedex-card"><div class="pokedex-head"><strong>车型图鉴</strong>' +
    '<span>已点亮 <b>' + unlocked.size + '</b> / ' + totalModels + ' 款（' + pct + '% · 停车收益加成 <b>+' + bonusPct + '%</b>）</span></div>' +
    '<div class="pokedex-bar" aria-hidden="true"><span style="width:' + pct + '%"></span></div></div>' +
    '<div class="grid cols-2">';
  cars.forEach(c => {
    const full = c.status === 'PARKED' && isCarFull(c);
    const refund = Math.floor(c.model.price * sellRefundRate);
    const sellBtn = c.status === 'IDLE'
      ? '<button type="button" class="btn danger" data-sell-car="' + esc(c.id) + '"' +
        (canSell ? '' : ' disabled title="至少保留 1 辆车"') + '>' +
        (canSell ? '二手卖出 (+' + refund.toLocaleString('zh-CN') + ')' : '至少保留 1 辆') + '</button>'
      : '';
    html += '<div class="card"><div class="title">' + carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' +
      modelStyleBadge(c.model) +
      (full ? '<span class="badge warn">已满载·快回库</span>' : '') +
      '<span class="badge ' + (c.status === 'IDLE' ? 'idle' : 'parked') + '">' +
      (c.status === 'IDLE' ? '空闲' : '停放中') + '</span></div>' +
      '<div class="stat-line"><span>8h 满产 <b>' + (c.model.inc8h || c.model.maxIncome).toLocaleString('zh-CN') + '</b></span>' +
      '<span>8h 罚金 <b>' + (c.model.fine8h || 0).toLocaleString('zh-CN') + '</b></span></div>' +
      '<div class="actions"><button class="btn" ' +
      (c.status === 'IDLE' ? 'data-park-car' : 'data-car-details') + '="' + esc(c.id) + '">' +
      (c.status === 'IDLE' ? '去停车' : '查看详情') + '</button>' + sellBtn + '</div></div>';
  });
  html += '</div>';
  $('#tab-garage').innerHTML = html;
}

function shopItem(id) {
  return (shopState.items || []).find(it => it.id === id) || null;
}

function renderMarket() {
  $$('[data-market-sub]').forEach(btn => {
    const active = btn.dataset.marketSub === marketSubTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('#market-cars-pane').classList.toggle('hidden', marketSubTab !== 'cars');
  $('#market-items-pane').classList.toggle('hidden', marketSubTab !== 'items');

  if (marketSubTab === 'items') {
    const items = shopState.items || [];
    $('#shop-items-sub').textContent = '当前主力车队基准产值 E = ' + (shopState.economyIndex || 16000).toLocaleString('zh-CN') + ' · 道具价格按车队实力动态锚定';
    $('#shop-items-grid').innerHTML = items.map(it => {
      const periodText = it.period === 'week' ? '本周剩余 ' : '今日剩余 ';
      const fullBag = it.qty >= it.bagCap;
      const limitOut = it.remainingLimit <= 0;
      const lackCoins = me.coins < it.price;
      const disabled = fullBag || limitOut || lackCoins;
      const reason = fullBag ? '背包已满' : limitOut ? '限购已满' : lackCoins ? '金币不足' : '购买';
      return '<div class="card shop-item-card"><div class="title"><span>' + esc(it.icon) + ' ' + esc(it.name) + '</span>' +
        '<span class="badge ' + (it.qty ? 'idle' : '') + '">背包 ' + it.qty + '/' + it.bagCap + '</span></div>' +
        '<p class="shop-item-desc">' + esc(it.summary) + '</p>' +
        '<div class="stat-line"><span>售价 <b>' + it.price.toLocaleString('zh-CN') + '</b></span>' +
        '<span>' + periodText + '<b>' + it.remainingLimit + '/' + it.limit + '</b></span></div>' +
        '<div class="actions"><button type="button" class="btn primary" data-buy-item="' + esc(it.id) + '"' +
        (disabled ? ' disabled' : '') + '>' + reason + '</button></div></div>';
    }).join('') || '<p class="empty-state">暂无道具</p>';
    return;
  }

  $$('[data-market-filter]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.marketFilter === marketFilter));
  });
  const cards = [];
  for (const m of models) {
    const owned = cars.filter(c => c.modelId === m.id).length;
    const limit = owned >= maxPerModel;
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
    const inc8h = m.inc8h || m.maxIncome;
    const r1 = Math.round(inc8h * 0.45 / 4);
    const r2 = Math.round(inc8h * 0.55 / 4);
    cards.push('<div class="card car-market-card">' + carImg(m, 'car-thumb big') +
      '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' + modelStyleBadge(m) + '</div>' +
      '<div class="stat-line"><span>价格 <b>' + m.price.toLocaleString('zh-CN') + '</b></span>' +
      '<span>8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b></span></div>' +
      '<div class="sub">时薪：前 4h ' + r1.toLocaleString('zh-CN') + '/时 → 后 4h ' + r2.toLocaleString('zh-CN') + '/时</div>' +
      '<div class="sub">8h 贴条罚金上限 ' + (m.fine8h || 0).toLocaleString('zh-CN') + '（' + Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%） · 回收 ' +
      Math.floor(m.price * sellRefundRate).toLocaleString('zh-CN') + '</div>' +
      '<div class="actions"><span class="badge">已拥有 ' + owned + '/' + maxPerModel + '</span>' +
      action + '</div></div>');
  }
  $('#market-count').textContent = '共 ' + cards.length + ' 款';
  $('#market-cars').innerHTML = cards.join('') || '<p class="empty-state">暂无符合条件的车型</p>';
}

function renderRank() {
  if (!rank || !rank.cash) return $('#tab-rank').innerHTML = '<h2>排行榜</h2><div class="empty-state">还没有玩家</div>';
  const fmtNum = n => n.toLocaleString('zh-CN');
  const tabsHtml = '<div class="sub-tabs" role="tablist" aria-label="排行榜切换">' + [
    { id: 'asset', label: '🏆 总资产榜' },
    { id: 'cash', label: '💰 现金榜' },
    { id: 'todayReports', label: '🚨 今日举报榜' },
    { id: 'reports', label: '🏅 昨日举报奖' }
  ].map(t => '<button type="button" class="sub-tab' + (rankTab === t.id ? ' active' : '') +
    '" data-rank-tab="' + t.id + '" role="tab" aria-selected="' + String(rankTab === t.id) + '">' + t.label + '</button>').join('') + '</div>';

  const board = (title, unit, list, valueKey) => {
    let html = '<h2>' + title + '</h2><div class="card"><table><thead><tr><th>排名</th><th>玩家</th><th>最好的车</th><th>' + unit + '</th></tr></thead><tbody>';
    list.forEach(r => {
      const uname = r.username || r.nickname;
      html += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
        '<td>' + nickAction(r.id, uname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
        '<td>' + esc(r.bestModel) + '</td><td><b>' + fmtNum(r[valueKey]) + '</b></td></tr>';
    });
    html += '</tbody></table></div>';
    return html;
  };

  let bodyHtml = '';
  if (rankTab === 'asset') {
    bodyHtml = board('总资产排行榜', '总资产', rank.asset, 'asset');
  } else if (rankTab === 'cash') {
    bodyHtml = board('现金排行榜', '现金', rank.cash, 'coins');
  } else if (rankTab === 'todayReports') {
    const todayReps = rank.todayReports || [];
    const poolStr = rank.todayPool ? ' · 今日充公池 ' + fmtNum(rank.todayPool) : '';
    bodyHtml = '<h2>今日实时举报榜 <span class="hint">今日已用 ' + (rank.myReportsToday ?? 0) + ' / ' +
      (rank.reportDailyLimit ?? 5) + ' 次' + poolStr + '</span></h2><div class="card">';
    if (!todayReps.length) {
      bodyHtml += '<div class="empty-state">今日暂无人举报，停满 3 小时的外来车即可举报（6h+ 为大肥鱼）</div>';
    } else {
      bodyHtml += '<table><thead><tr><th>名次</th><th>玩家</th><th>举报次数</th><th>贡献充公额</th></tr></thead><tbody>';
      todayReps.forEach(r => {
        const uname = r.username || r.nickname;
        bodyHtml += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
          '<td>' + nickAction(r.id, uname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
          '<td>' + r.reports + ' 次</td><td><b>' + fmtNum(r.totalFine || 0) + '</b></td></tr>';
      });
      bodyHtml += '</tbody></table>';
    }
    bodyHtml += '</div>';
  } else {
    const reps = rank.reports || [];
    bodyHtml = '<h2>昨日举报奖</h2><div class="card">';
    if (!reps.length) {
      bodyHtml += '<div class="empty-state">昨日无人举报，快去巡逻抓停满 3 小时以上的外来车吧</div>';
    } else {
      bodyHtml += '<table><thead><tr><th>名次</th><th>玩家</th><th>贡献充公</th><th>昨日分红</th></tr></thead><tbody>';
      reps.forEach(r => {
        const uname = r.username || r.nickname;
        bodyHtml += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
          '<td>' + nickAction(r.id, uname) + (r.id === me.id ? ' <span class="badge">我</span>' : '') + '</td>' +
          '<td>' + fmtNum(r.totalFine || 0) + ' (' + r.reports + '次)</td><td><b>' + fmtNum(r.reward) + '</b></td></tr>';
      });
      bodyHtml += '</tbody></table>';
    }
    bodyHtml += '</div>';
  }
  const note = '<p class="sub" style="margin-top:10px">总资产 = 现金 + 全部车辆估值 + 同时出车名额执照（第3辆12万 / 第4辆45万）。停满 3 小时可举报（6h+ 为大肥鱼），每日凌晨将昨日充公总额的 70% 按 Top 5 贡献充公额加权分红。</p>';
  $('#tab-rank').innerHTML = tabsHtml + bodyHtml + note;
}

const LEDGER_NAME = {
  PARK_INCOME: '停车收益', TICKET_FINE: '贴条罚金', REPORT_FINE: '举报罚金', REPORT_REWARD: '举报榜奖励',
  BUY_CAR: '买车', SELL_CAR: '二手卖车', ADMIN_ADJUST: '管理员调整', MIGRATION_REFUND: '版本升级原价退车',
  EXPAND_FLEET: '解锁出车名额', BUY_ITEM: '购买道具', ITEM_REFUND: '道具安抚金', BOUNTY_REWARD: '悬赏线人费',
  CONE_UNLOCK: '拆除反光锥'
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
  const tabsHtml = '<div class="sub-tabs" role="tablist" aria-label="记录切换">' +
    '<button type="button" class="sub-tab' + (ledgerTab === 'ledger' ? ' active' : '') + '" data-ledger-tab="ledger" role="tab" aria-selected="' + String(ledgerTab === 'ledger') + '">📜 金币流水</button>' +
    '<button type="button" class="sub-tab' + (ledgerTab === 'history' ? ' active' : '') + '" data-ledger-tab="history" role="tab" aria-selected="' + String(ledgerTab === 'history') + '">🚗 停我家记录 (' + parkingHistory.length + ')</button>' +
    '</div>';
  if (ledgerTab === 'history') {
    let html = tabsHtml + '<h2>停我家车位的历史记录 <span class="hint">最近 50 条外来车来访</span></h2>';
    if (!parkingHistory.length) return $('#tab-ledger').innerHTML = html + '<div class="empty-state">还没有外来车辆来访记录</div>';
    html += '<div class="card"><table><thead><tr><th>离场时间</th><th>访客与车辆</th><th>时长 / 赚走</th><th>离场方式</th></tr></thead><tbody>';
    parkingHistory.forEach(h => {
      const dur = h.durationMin >= 60
        ? Math.floor(h.durationMin / 60) + 'h' + (h.durationMin % 60 ? (h.durationMin % 60) + 'm' : '')
        : Math.max(1, h.durationMin) + 'm';
      html += '<tr><td>' + fmt(h.leftAt) + '</td><td>' + nickAction(h.visitorId, h.visitorUsername) +
        '<small class="ledger-source">' + esc(h.modelName) + ' · ' + (h.slotIndex + 1) + ' 号位</small></td>' +
        '<td>' + dur + '<small class="ledger-source">赚走 ' + h.earnedCoin.toLocaleString('zh-CN') + '</small></td>' +
        '<td>' + esc(EXIT_REASON_TEXT[h.exitReason] || h.exitReason) +
        (h.fineAmount ? '<small class="ledger-source">罚金 ' + h.fineAmount.toLocaleString('zh-CN') + '</small>' : '') + '</td></tr>';
    });
    html += '</tbody></table></div>';
    $('#tab-ledger').innerHTML = html;
    return;
  }
  let html = tabsHtml + '<h2>金币流水 <span class="hint">最近 100 条</span></h2>';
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
  const uname = me.username || me.nickname;
  const canRename = me.canChangeUsername ?? !(me.usernameChanged >= 1);
  const renameBlock = canRename
    ? '<div class="sub">当前登录用户名：<b>' + esc(uname) + '</b>（新版开放 <b>1 次</b>自助改名机会，修改后登录用新用户名，原 4 位 PIN 不变）</div>' +
      '<div class="actions"><input id="new-username" class="inline-input wide" maxlength="12" placeholder="输入新用户名（1–12字）" value="' + esc(uname) + '">' +
      '<button class="btn primary" id="btn-change-username">修改用户名 (仅1次)</button></div>'
    : '<div class="sub">登录用户名（已使用改名机会，如需再改请联系管理员）：<b>' + esc(uname) + '</b></div>';
  $('#tab-settings').innerHTML =
    '<h2>设置</h2><div class="card" style="max-width:460px">' +
    '<div class="title">登录用户名（身份标识）</div>' +
    renameBlock +
    '</div>' +
    '<div class="card" style="max-width:460px;margin-top:12px">' +
    '<div class="title">停车场名称</div>' +
    '<div class="sub">可随时修改（最多 16 字，留空恢复默认“' + esc(uname) + '的停车场”）</div>' +
    '<div class="actions"><input id="new-park-name" class="inline-input wide" maxlength="16" placeholder="' + esc(uname) + '的停车场" value="' + esc(me.parkName || '') + '">' +
    '<button class="btn primary" id="btn-park-name">保存</button></div>' +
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
    '<div class="card" style="max-width:460px;margin-top:12px">' +
    '<div class="title">版本与更新公告</div>' +
    '<div class="sub">' + (announcementState?.latest ? '当前版本 v' + esc(announcementState.latest.version) + ' · ' + esc(announcementState.latest.date) : '随时查看最新玩法说明与更新内容') + '</div>' +
    '<div class="actions"><button type="button" class="btn" id="btn-view-announcement">📜 查看更新公告</button></div></div>' +
    (adminToken ? '<div class="card" style="max-width:460px;margin-top:12px"><div class="title">管理台</div>' +
      '<div class="sub">生成邀请码、批量管理、赠送车辆</div>' +
      '<div class="actions"><button class="btn" id="btn-open-admin">进入管理台</button></div></div>' : '');
}

const ADMIN_ACTIONS = [
  { id: 'rename', label: '修改用户名', hint: '管理员可无限制帮单个玩家修改登录用户名（不消耗其自助改名机会，原 4 位 PIN 不变）。' },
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
  const isRename = actionId === 'rename';
  if (isRename && players.length !== 1) {
    toast('修改用户名一次只能选择 1 位玩家', true);
    return;
  }
  const isDelete = actionId === 'delete';
  const isGift = actionId === 'gift';
  const giftModels = overview.models || [];
  const expected = isDelete ? (players.length === 1 ? players[0].nickname : '确认删除') : '';
  let fields = '';
  if (isRename) {
    fields = '<label class="dialog-field">新用户名（1–12 字）<input name="username" maxlength="12" value="' +
      esc(players[0].nickname) + '" autocomplete="off" required></label>';
  } else if (actionId === 'adjust') {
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
    if (isRename) body.username = form.elements.username.value.trim();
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
      toast(isRename ? '已将「' + result.oldUsername + '」改名为「' + result.username + '」'
        : isGift ? '已给 ' + result.count + ' 位玩家赠送 ' + result.giftedCount + ' 辆车'
          : action.label + '完成 · ' + result.count + ' 位玩家');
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

async function markAnnouncementSeen(version) {
  if (!version) return;
  try {
    await api('/api/announcement/seen', { method: 'POST', body: { version } });
    if (announcementState) {
      announcementState.seenVersion = version;
      announcementState.shouldShow = false;
    }
  } catch { /* ignore */ }
}

function renderReleaseSections(rel) {
  return (rel.sections || []).map(sec =>
    '<div class="release-section"><h3>' + esc(sec.heading) + '</h3><ul>' +
    (sec.items || []).map(line => '<li>' + esc(line) + '</li>').join('') +
    '</ul></div>'
  ).join('');
}

function openAnnouncementModal(rel, history = [], options = {}) {
  if (!rel) return;
  const past = (history || []).filter(item => item.version !== rel.version);
  const historyHtml = past.length
    ? '<details class="release-history"><summary>往期更新记录（' + past.length + '）</summary>' +
      past.map(item =>
        '<div class="release-past-item"><h4>v' + esc(item.version) + ' · ' + esc(item.title) +
        ' <small>' + esc(item.date || '') + '</small></h4>' + renderReleaseSections(item) + '</div>'
      ).join('') + '</details>'
    : '';
  const body =
    '<div class="release-meta"><span class="badge hot">v' + esc(rel.version) + '</span>' +
    (rel.date ? '<small>' + esc(rel.date) + '</small>' : '') +
    (rel.subtitle ? '<span class="release-sub">' + esc(rel.subtitle) + '</span>' : '') + '</div>' +
    '<div class="release-body">' + renderReleaseSections(rel) + historyHtml + '</div>' +
    '<footer class="parking-dialog-footer"><p>随时可点击顶部「📢」或在「设置」中再次查看</p>' +
    '<button type="button" class="dialog-action" id="announcement-ack">我知道了</button></footer>';
  openModal(rel.title || '更新公告', body);
  modalCloseHook = () => {
    if (options.markSeenOnClose) markAnnouncementSeen(rel.version);
    if (options.onAfterClose) options.onAfterClose();
  };
  $('#announcement-ack').onclick = closeModal;
}

async function checkAnnouncementAndBriefing() {
  if (!token) return;
  if (announcementChecked) {
    checkBriefing();
    return;
  }
  announcementChecked = true;
  try {
    const d = await api('/api/announcement');
    announcementState = d;
    if (currentTab === 'settings') renderSettings();
    if (d.shouldShow && d.latest) {
      openAnnouncementModal(d.latest, d.history || [], {
        markSeenOnClose: true,
        onAfterClose: () => checkBriefing()
      });
      return;
    }
  } catch { /* ignore */ }
  checkBriefing();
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
  const refund = Math.floor(car.model.price * sellRefundRate);
  openModal('确认二手卖出',
    '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + '</h3>' +
    '<p>新车价格：' + car.model.price.toLocaleString('zh-CN') + ' 金币</p>' +
    '<p>' + Math.round(sellRefundRate * 100) + '% 回收可得：<b>+' + refund.toLocaleString('zh-CN') + ' 金币</b></p></div></section>' +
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
  const title = slot.ownerDisplayParkName || (slot.ownerNickname + '的停车场');
  return title + ' · ' + (slot.index + 1) + ' 号位';
}

function lotCooldownSeconds(ownerId) {
  const until = lotCooldowns[ownerId];
  if (!until) return 0;
  const left = until - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

function cooldownSeconds(car, slot) {
  if (!slot) return 0;
  if (slot.ownerId !== me?.id) return lotCooldownSeconds(slot.ownerId);
  if (!car || car.lastSlotId !== slot.id || !car.lastParkAt) return 0;
  const left = 60000 - (Date.now() - car.lastParkAt);
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

function fmtCooldownSec(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? (m + '分' + (s ? s + '秒' : '')) : (s + '秒');
}

const PARK_PHRASES = ['顺路借停一会~', '求不贴条，马上开走', '给你院子加点人气'];
const TICKET_PHRASES = ['交保护费了！', '车位费结一下~', '停太久了哥', '借你油费一用', '下次停远点😄', '贴条手下留情'];

function openParkModal(carId, slotId) {
  const idleCars = cars.filter(c => c.status === 'IDLE')
    .sort((a, b) => (b.model.inc8h || b.model.maxIncome) - (a.model.inc8h || a.model.maxIncome) || a.createdAt - b.createdAt);
  const activeCount = cars.filter(c => c.status === 'PARKED').length;
  const maxActive = me.maxActiveCars || 2;
  const nextExp = me.nextExpansion;
  if (activeCount >= maxActive) {
    return toast('已达同时出车上限（' + maxActive + ' 辆）' + (nextExp ? '，可在车库解锁第 ' + nextExp.next + ' 辆出车名额' : ''), true);
  }
  const emptySlots = slots.filter(s => !s.car && !s.cone);
  if (!idleCars.length) return toast('没有空闲车辆，先去商店买一辆', true);
  if (!emptySlots.length) return toast('暂时没有空车位', true);

  const fixedSlot = emptySlots.find(s => s.id === slotId);
  if (slotId && !fixedSlot) return toast('这个车位已被占用或施工锁定', true);
  const selectedCar = idleCars.find(c => c.id === carId) || idleCars[0];
  const revenge = revengeNicknames();
  const vacantByOwner = new Map();
  for (const s of emptySlots) vacantByOwner.set(s.ownerId, (vacantByOwner.get(s.ownerId) || 0) + 1);
  if (!fixedSlot) {
    const slotBoost = s => (s.isHotspot ? 1.25 : 1) * ((s.isPrime ?? s.index === 0) ? 1.15 : 1);
    emptySlots.sort((a, b) =>
      Number(a.ownerId === me.id) - Number(b.ownerId === me.id) ||
      Number(lotCooldownSeconds(a.ownerId) > 0) - Number(lotCooldownSeconds(b.ownerId) > 0) ||
      slotBoost(b) - slotBoost(a) ||
      Number(revenge.has(b.ownerUsername || b.ownerNickname)) - Number(revenge.has(a.ownerUsername || a.ownerNickname)) ||
      (vacantByOwner.get(b.ownerId) || 0) - (vacantByOwner.get(a.ownerId) || 0) ||
      (a.ownerUsername || a.ownerNickname).localeCompare(b.ownerUsername || b.ownerNickname, 'zh') || a.index - b.index);
  }
  const slotOptionText = (s, car) => {
    const parts = [];
    const ownerName = s.ownerUsername || s.ownerNickname;
    const isPrime = Boolean(s.isPrime ?? s.index === 0);
    if (s.ownerId === me.id) parts.push('自家 · 无收益');
    else {
      if (s.isHotspot && isPrime) parts.push('🔥👑1.44×');
      else if (s.isHotspot) parts.push('🔥1.25×');
      else if (isPrime) parts.push('👑旺位1.15×');
      if (revenge.has(ownerName)) parts.push('曾贴过我');
      parts.push('空' + (vacantByOwner.get(s.ownerId) || 1));
    }
    const cd = cooldownSeconds(car, s);
    if (cd > 0) parts.push('冷却中 ' + fmtCooldownSec(cd));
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
    '<small>' + esc(c.model.styleInfo?.badge || '') + ' · 8h ' + (c.model.inc8h || c.model.maxIncome).toLocaleString('zh-CN') + '</small></span></label>').join('');
  const parkMsgBlock = '<div id="park-msg-wrap" class="park-msg-wrap">' +
    '<label class="dialog-field">借停留言（可选，发给车位主）<input id="park-msg" maxlength="40" placeholder="顺路借停一会~"></label>' +
    '<div class="quick-phrases">' + PARK_PHRASES.map(p =>
      '<button type="button" class="phrase-chip" data-phrase="' + esc(p) + '" data-phrase-target="#park-msg">' + esc(p) + '</button>'
    ).join('') + '</div></div>';

  const coneItem = shopItem('cone');
  const coneBtn = (fixedSlot && fixedSlot.ownerId !== me.id && coneItem && coneItem.qty > 0)
    ? '<div class="detail-item-bar"><span>背包有 🚧 路霸反光锥 ×' + coneItem.qty + '</span>' +
      '<button type="button" class="btn" id="switch-to-cone">改为插锥锁位 2h</button></div>'
    : '';

  openModal('选一辆车', '<form id="park-form">' + target +
    '<fieldset class="pick-vehicles"><legend class="visually-hidden">空闲车辆</legend>' + choices + '</fieldset>' +
    parkMsgBlock + coneBtn +
    '<footer class="parking-dialog-footer"><p id="park-estimate"></p>' +
    '<button class="dialog-action" id="park-confirm">确认停车</button></footer></form>');
  const coneSwitch = $('#switch-to-cone');
  if (coneSwitch && fixedSlot) {
    coneSwitch.onclick = () => openPlaceConeModal(fixedSlot);
  }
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
    const isPrime = Boolean(slot.isPrime ?? slot.index === 0);
    const mult = (slot.isHotspot ? 1.25 : 1) * (isPrime ? 1.15 : 1);
    const est8hNum = Math.round((car.model.inc8h || car.model.maxIncome) * mult);
    const est8h = est8hNum.toLocaleString('zh-CN');
    const ratePair = '（前4h ' + Math.round(est8hNum * 0.45 / 4).toLocaleString('zh-CN') + '/时 → 后4h ' +
      Math.round(est8hNum * 0.55 / 4).toLocaleString('zh-CN') + '/时）';
    $('#park-estimate').textContent = cd > 0
      ? (slot.ownerId === me.id
        ? '冷却中：同一车位需间隔 60 秒（还剩 ' + cd + ' 秒）'
        : '驶离冷却中：5 分钟内本账号车辆不可再停该车场（还剩 ' + fmtCooldownSec(cd) + '）')
      : slot.ownerId === me.id ? '自家车位无收益（仍占用同时出车名额）'
        : (slot.isHotspot && isPrime ? '🔥👑 黄金商圈 1 号旺位 1.44×！8h 满产 ' + est8h + ratePair
          : slot.isHotspot ? '🔥 黄金商圈 1.25×！8h 满产 ' + est8h + ratePair
            : isPrime ? '👑 1 号黄金旺位 1.15×！8h 满产 ' + est8h + ratePair
              : '8h 满产 ' + est8h + ratePair);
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
      toast(d.self ? '已停入自家车位'
        : (d.isHotspot && d.isPrime) ? '🔥👑 抢到黄金商圈 1 号旺位，享 1.44× 顶级收益！'
          : d.isHotspot ? '🔥 停入今日黄金商圈，享 1.25× 收益！'
            : d.isPrime ? '👑 抢到 1 号黄金旺位，享 1.15× 收益！'
              : '停车成功，开始赚金币');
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
    const isHostView = slot.ownerId === me.id && car.playerId !== me.id;
    let text;
    if (car.ticketPenalty.inSafeWindow) {
      const leftMin = Math.ceil((car.ticketPenalty.safeLeftMs || 60000) / 60000);
      text = '落位保护中（还差 ' + leftMin + ' 分钟）';
    } else if (isHostView) {
      const share = (me.dailyTicketCount || 0) < (me.dailyTicketLimit || 6) ? (ticketRule?.hostShare ?? 0.85) : (ticketRule?.extraShare ?? 0.15);
      const hostGain = Math.floor(car.ticketPenalty.amount * share);
      text = hostGain.toLocaleString('zh-CN') + ' 金币（罚单 ' + car.ticketPenalty.amount.toLocaleString('zh-CN') + '）';
    } else {
      text = car.ticketPenalty.amount.toLocaleString('zh-CN') + ' 金币';
    }
    if (quote.textContent !== text) quote.textContent = text;
    const ticketBtn = $('#ticket-confirm');
    if (ticketBtn) ticketBtn.disabled = Boolean(car.ticketPenalty.inSafeWindow);
  }
  const rule = $('#ticket-rule-text');
  if (rule && ticketRule) {
    rule.textContent = '停入前 ' + (ticketRule.safeMinutes ?? 10) + ' 分钟保护期 0 罚金；10m–8h 按凸曲线 8h罚金 × (0.18u + 0.82u^2.4) 递增（前 2h 不到上限 10%，停越久越陡），8–12h 超时滞留最高涨至 1.35×。车位主前 ' +
      (ticketRule.dailyFullLimit ?? 6) + ' 单得 85%（15% 市政税销毁），第 7 单起得 15%。';
  }
  const baseInc8h = car.model.inc8h || car.model.maxIncome;
  const boost = (car.boostBps || 10000) / 10000;
  const est8h = Math.floor(baseInc8h * boost);
  const ratePhase1 = Math.round(est8h * 0.45 / 4);
  const ratePhase2 = Math.round(est8h * 0.55 / 4);
  const time = car.parkedAt ? fmt(car.parkedAt) : '正在同步';
  const full = isCarFull(car);
  const now = Date.now();
  const parkedMs = car.parkedAt ? Math.max(0, now - car.parkedAt) : (car.settledMinutes ?? 0) * 60000;
  const curRate = car.factor <= 0 || full ? 0 : (parkedMs >= 240 * 60000 ? ratePhase2 : ratePhase1);
  const reportMinMs = (ticketRule?.reportMinMinutes ?? 180) * 60000;
  const bigFishMs = (ticketRule?.reportBigFishMinutes ?? 360) * 60000;
  const notes = [];
  if (car.factor > 0) {
    if (full) notes.push('已满 8 小时封顶，收益不再增长，超时滞留罚金持续上涨！');
    else if (parkedMs >= 240 * 60000) notes.push('黄金加速期（1.10×，后半程快 22%）· 距 8h 封顶还剩约 ' + fmtDuration(480 * 60000 - parkedMs));
    else notes.push('稳产期（0.90×）· 满 4h 后时薪涨至 ' + ratePhase2.toLocaleString('zh-CN') + '/时');
  }
  if (slot.ownerId !== car.playerId) {
    if (parkedMs < (ticketRule?.safeMinutes ?? 10) * 60000) {
      notes.push('10 分钟落位保护中');
    } else if (parkedMs >= bigFishMs) {
      notes.push('已满 6 小时大肥鱼，可被全额举报');
    } else if (parkedMs >= reportMinMs) {
      notes.push('已满 3 小时，可被路人举报（85% 罚金）');
    } else {
      notes.push('距可被举报（3h）还剩约 ' + Math.ceil((reportMinMs - parkedMs) / 60000) + ' 分钟');
    }
  }
  $('#vehicle-detail-stats').innerHTML = '<dl class="vehicle-metrics">' +
    '<div class="metric-earned"><dt>当前挂账收益</dt><dd>' + car.accruedCoin.toLocaleString('zh-CN') + ' <small>金币（回库入账）</small></dd></div>' +
    '<div><dt>当前时薪</dt><dd>' + curRate.toLocaleString('zh-CN') + ' <small>金币/时</small></dd></div>' +
    '<div class="' + (full ? 'metric-warn' : '') + '"><dt>已停放</dt><dd>' + ((car.settledMinutes ?? 0) / 60).toFixed(1) + ' <small>/ 8 小时</small></dd></div></dl>' +
    '<p class="vehicle-parked-at">停入时间 <time>' + time + '</time></p>' +
    (notes.length ? '<p class="vehicle-status-note">' + esc(notes.join(' · ')) + '</p>' : '');
  const formulaEl = $('#vehicle-formula-text');
  if (formulaEl) {
    if (car.factor > 0) {
      formulaEl.innerHTML =
        '<p><b>预计 8h 满产</b>：<code>' + baseInc8h.toLocaleString('zh-CN') + ' × ' + boost.toFixed(2) + ' = ' + est8h.toLocaleString('zh-CN') + '</code>（倍率含图鉴、1 号旺位与商圈加成）。</p>' +
        '<p><b>前 0–4h（占 45%）</b>：<code>满产 × 45% × (分钟/240)</code>，约 <b>' + ratePhase1.toLocaleString('zh-CN') + ' 金币/时</b>（均时薪的 0.90×）。</p>' +
        '<p><b>后 4–8h（占 55%）</b>：<code>满产 × [45% + 55% × (超出分钟/240)]</code>，飙至 <b>' + ratePhase2.toLocaleString('zh-CN') + ' 金币/时</b>（比前半程快 22%）。</p>' +
        '<p><b>贴条/举报罚金</b>：前 10 分钟 0 罚金；10m–8h 按 <code>' + (car.model.fine8h || 0).toLocaleString('zh-CN') + ' × (0.18u + 0.82u^2.4)</code> 递增（前 2h 不到上限 10%）；超 8h 最高 1.35×。</p>';
    } else {
      formulaEl.innerHTML = '<p>停在自家车位不产生金币收益（但仍占用同时出车名额），也不会被贴条或举报。</p>';
    }
  }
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
      if (slot?.car?.id !== current.carId) {
        scheduleRefresh();
        return;
      }
      const next = slot.car.ticketPenalty?.refreshInMs;
      if ($('#ticket-quote-amount') && Number.isFinite(next)) delay = Math.min(delay, next + 120);
    }
  } catch { /* Keep the last displayed values until the next refresh. */ }
  if (vehicleDetail === current) {
    clearTimeout(detailTimer);
    detailTimer = setTimeout(refreshVehicleDetail, delay);
  }
}

function openPlaceConeModal(slot) {
  openModal('🚧 插路霸反光锥',
    '<p class="parking-target">' + esc(slotLabel(slot)) + '（锁定 2 小时，禁停任何车辆）</p>' +
    '<form id="cone-form"><label class="dialog-field" style="margin-top:10px">施工挑衅告示（最多 24 字，同步上朋友圈）' +
    '<input id="cone-msg" maxlength="24" placeholder="今日铺沥青，闲人免进！" value="今日铺沥青，闲人免进！"></label>' +
    '<footer class="parking-dialog-footer"><p>每院同时限锁 1 位，1h 后车位主可免费踢飞</p>' +
    '<button class="dialog-action danger" id="cone-confirm">砸下反光锥</button></footer></form>');
  $('#cone-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#cone-confirm');
    btn.disabled = true;
    try {
      await api('/api/items/use', { method: 'POST', body: { itemId: 'cone', targetId: slot.id, extra: { message: $('#cone-msg').value } } });
      closeModal();
      toast('🚧 反光锥已砸下，告示已发朋友圈！');
      await loadAll();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, true);
    }
  };
}

function openConeModal(slot) {
  const cone = slot.cone;
  const isHost = slot.ownerId === me.id;
  const now = Date.now();
  const leftMs = Math.max(0, cone.expiresAt - now);
  const canFree = now - cone.createdAt >= 60 * 60 * 1000;
  const freeLeftMin = Math.ceil((60 * 60 * 1000 - (now - cone.createdAt)) / 60000);
  const fee = shopState.coneUnlockFee || 800;
  openModal('🚧 车位施工锁定中',
    '<p class="parking-target">' + esc(slotLabel(slot)) + '</p>' +
    '<p style="margin:12px 0 4px"><strong>' + nickAction(cone.ownerId, cone.byUsername) + '</strong> 留下施工牌匾：</p>' +
    '<div class="card" style="background:#fff7e6;border-color:#f59e0b"><b>「' + esc(cone.message) + '」</b></div>' +
    '<p class="vehicle-status-note" style="margin-top:10px">距自动解除还剩约 ' + fmtDuration(leftMs) + '</p>' +
    (isHost
      ? '<footer class="parking-dialog-footer">' +
        '<button type="button" class="btn" id="cone-unlock-free"' + (canFree ? '' : ' disabled') + '>' +
        (canFree ? '免费一脚踢飞' : '满 1h 可免费踢（还差 ' + freeLeftMin + 'm）') + '</button>' +
        '<button type="button" class="dialog-action" id="cone-unlock-paid">花 ' + fee.toLocaleString('zh-CN') + ' 立刻拆</button></footer>'
      : '<footer class="parking-dialog-footer"><p>该车位施工中，暂不可停车</p></footer>'));
  if (isHost) {
    const runUnlock = async (mode, btn) => {
      btn.disabled = true;
      try {
        const d = await api('/api/slots/unlock', { method: 'POST', body: { slotId: slot.id, mode } });
        closeModal();
        toast(d.fee ? '已花 ' + d.fee.toLocaleString('zh-CN') + ' 金币拆除反光锥' : '已免费一脚踢飞反光锥！');
        await loadAll();
      } catch (err) {
        btn.disabled = false;
        toast(err.message, true);
      }
    };
    const freeBtn = $('#cone-unlock-free');
    if (freeBtn) freeBtn.onclick = () => runUnlock('free', freeBtn);
    const paidBtn = $('#cone-unlock-paid');
    if (paidBtn) paidBtn.onclick = () => runUnlock('paid', paidBtn);
  }
}

function openVehicleDetails(slot) {
  const car = slot.car;
  const ownCar = car.playerId === me.id;
  const canTicket = !ownCar && slot.ownerId === me.id;
  const now = Date.now();
  const parkedMs = Math.max(0, now - (car.parkedAt || 0));
  let itemBar = '';
  let actions = '';
  if (ownCar) {
    if (slot.ownerId !== me.id) {
      if (car.myEffect?.type === 'SHIELD') {
        itemBar = '<div class="detail-item-bar"><span class="badge self">👑 已激活「你知道我爸是谁吗」</span><small>8h 内被贴/举报免罚并自动平安回库</small></div>';
      } else if (car.myEffect?.type === 'INSURE') {
        itemBar = '<div class="detail-item-bar"><span class="badge idle">🧾 已投保「防破防违停险」</span><small>被贴/举报罚单直接减免 60%</small></div>';
      } else {
        const btns = [];
        const ins = shopItem('insure');
        const shd = shopItem('shield');
        if (ins && ins.qty > 0 && parkedMs <= 60 * 60 * 1000) {
          btns.push('<button type="button" class="btn" id="use-insure-btn">🧾 投保违停险 (余' + ins.qty + ')</button>');
        }
        if (shd && shd.qty > 0 && parkedMs <= 30 * 60 * 1000) {
          btns.push('<button type="button" class="btn primary" id="use-shield-btn">👑 激活「你知道我爸是谁吗」</button>');
        }
        if (btns.length) itemBar = '<div class="detail-item-bar">' + btns.join('') + '</div>';
      }
    }
    actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions">' +
      (slot.ownerId !== me.id ? ticketQuote('当前贴条罚金') : '<p>回车库时统一结算停车收益</p>') +
      '<button type="button" class="dialog-action" id="unpark-confirm">开回车库</button></footer>';
  } else if (canTicket) {
    actions = '<form id="vehicle-detail-actions"><label class="dialog-field">留言（可选）<input id="ticket-msg" maxlength="80"></label>' +
      '<div class="quick-phrases">' + TICKET_PHRASES.map(p =>
        '<button type="button" class="phrase-chip" data-phrase="' + esc(p) + '" data-phrase-target="#ticket-msg">' + esc(p) + '</button>'
      ).join('') + '</div>' +
      '<footer class="parking-dialog-footer">' + ticketQuote('现在贴条到手') +
      '<button class="dialog-action danger" id="ticket-confirm">贴条赶走</button></footer></form>';
  } else {
    const reportMinMs = (ticketRule?.reportMinMinutes ?? 180) * 60000;
    const bigFishMs = (ticketRule?.reportBigFishMinutes ?? 360) * 60000;
    const ready = parkedMs >= reportMinMs;
    const isBigFish = parkedMs >= bigFishMs;
    const leftMin = Math.ceil((reportMinMs - parkedMs) / 60000);
    const bounty = shopItem('bounty');
    if (bounty && bounty.qty > 0 && parkedMs >= 5 * 60 * 60 * 1000) {
      const estBase = car.ticketPenalty?.amount || 0;
      const estScaled = isBigFish ? estBase : Math.round(estBase * (ticketRule?.reportEarlyRate ?? 0.85));
      const estFee = Math.min(Math.floor(estScaled * 0.30), Math.round((bounty.lastPaidPrice || bounty.price) * 3));
      itemBar = '<div class="detail-item-bar"><span>📸 随手拍加急单（余' + bounty.qty + ' · 不占免费举报）</span>' +
        '<button type="button" class="btn primary" id="use-bounty-btn">立即抓捕（预计线人费 +' + estFee.toLocaleString('zh-CN') + '）</button></div>';
    }
    actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions"><p>' + (ready
      ? (isBigFish
        ? '🐟 大肥鱼！已停满 6 小时，举报将按 100%+ 罚金充公进入次日充公贡献奖池（每日 5 次）。'
        : '已停满 3 小时，可举报赶走（3–6h 按 85% 罚金充公，满 6h 为全额大肥鱼；每日 5 次）。')
      : '该车停放未满 3 小时，满 3 小时后可举报（还差约 ' + leftMin + ' 分钟）。') + '</p>' +
      (ready ? '<button class="dialog-action danger" id="report-confirm">' + (isBigFish ? '举报大肥鱼' : '举报赶走') + '</button>' : '') + '</footer>';
  }

  openModal('车辆详情',
    '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + ' ' + modelStyleBadge(car.model) + '</h3><p>车主 · ' + nickAction(car.playerId, car.ownerNickname) + '</p>' +
    '<p>' + nickAction(slot.ownerId, slot.ownerNickname, slotLabel(slot)) + '</p></div></section>' +
    '<div id="vehicle-detail-stats" aria-live="polite"></div>' +
    '<details class="formula-box" id="vehicle-formula-box"><summary>📐 查看本车收益与罚金公式</summary><div class="formula-lines" id="vehicle-formula-text"></div></details>' +
    itemBar + actions);
  vehicleDetail = { slotId: slot.id, carId: car.id };
  updateVehicleDetail(slot);
  refreshVehicleDetail();

  const useInsureBtn = $('#use-insure-btn');
  if (useInsureBtn) useInsureBtn.onclick = async () => {
    useInsureBtn.disabled = true;
    try {
      await api('/api/items/use', { method: 'POST', body: { itemId: 'insure', targetId: car.id } });
      closeModal();
      toast('🧾 防破防违停险已生效，被贴/举报罚单直接减免 60%！');
      await loadAll();
    } catch (err) { useInsureBtn.disabled = false; toast(err.message, true); }
  };

  const useShieldBtn = $('#use-shield-btn');
  if (useShieldBtn) useShieldBtn.onclick = async () => {
    useShieldBtn.disabled = true;
    try {
      await api('/api/items/use', { method: 'POST', body: { itemId: 'shield', targetId: car.id } });
      closeModal();
      toast('👑「你知道我爸是谁吗」已悄悄激活！8h 内免罚自动平安回库');
      await loadAll();
    } catch (err) { useShieldBtn.disabled = false; toast(err.message, true); }
  };

  const useBountyBtn = $('#use-bounty-btn');
  if (useBountyBtn) useBountyBtn.onclick = async () => {
    useBountyBtn.disabled = true;
    try {
      const d = await api('/api/items/use', { method: 'POST', body: { itemId: 'bounty', targetId: slot.id } });
      toast(d.shielded
        ? '对方亮出【你知道我爸是谁吗】溜了！你获得安抚费 +' + (d.consolation || 0).toLocaleString('zh-CN')
        : '📸 随手拍拿下！现场线人费 +' + (d.informantFee || 0).toLocaleString('zh-CN') + ' 金币');
      finishMovement(d.event);
    } catch (err) { useBountyBtn.disabled = false; toast(err.message, true); }
  };

  const reportBtn = $('#report-confirm');
  if (reportBtn) reportBtn.onclick = async () => {
    reportBtn.disabled = true;
    try {
      const d = await api('/api/report', { method: 'POST', body: { slotId: slot.id, carId: car.id } });
      toast(d.shielded
        ? '对方亮出【你知道我爸是谁吗】平安溜了！你获得安抚费 +' + (d.consolation || 0).toLocaleString('zh-CN') + '（不扣举报次数）'
        : '举报成功，车主罚款 ' + d.fine.toLocaleString('zh-CN') + ' 已充公；今日剩余举报次数 ' + d.creditsLeft);
      finishMovement(d.event);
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
        toast(d.shielded
          ? '对方甩出【你知道我爸是谁吗】免罚溜了！你获得安抚费 +' + (d.consolation || 0).toLocaleString('zh-CN') + '（不扣今日贴条次数）'
          : (d.isRevenge ? '⚔️ 君子报仇！给头号宿敌贴了大条，到手 +' : '贴条成功，到手 +') + (d.hostReward ?? d.fine).toLocaleString('zh-CN') + ' 金币（罚单 ' + d.fine.toLocaleString('zh-CN') + (d.insured ? '，对方用险砍了60%' : '') + '，今日 ' + d.dailyTicketCount + '/' + d.dailyTicketLimit + '）');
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
  if (slot.cone) openConeModal(slot);
  else if (slot.car) openVehicleDetails(slot);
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
  $('#lot-next-smart').onclick = visitNextFriend;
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
        // 老玩家首次在新环境登录：锁定用户名，转入补设 PIN 模式
        pinSetupMode = true;
        $('#form-enter input[name="username"]').readOnly = true;
        $('#form-enter input[name="inviteCode"]').closest('label').classList.add('hidden');
        pinLabel.focus();
        authMsg('该用户名首次在此设备登录，请设置 4 位 PIN 后进入');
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
    if (token && me) {
      $('#app').classList.remove('hidden');
      loadAll();
    } else {
      $('#auth').classList.remove('hidden');
      setAuthTab('enter');
    }
    toast('已退出管理台');
  };

  $('#btn-logout').onclick = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    localLogout();
  };

  $$('.tabs button[data-tab]').forEach(b => b.onclick = () => {
    switchTab(b.dataset.tab);
    if (Date.now() - lastLoadAt > 3000 || b.dataset.tab === 'friends' || b.dataset.tab === 'market') {
      scheduleRefresh();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) handleForegroundResume();
  });
  window.addEventListener('focus', handleForegroundResume);
  window.addEventListener('pageshow', (e) => { if (e.persisted) handleForegroundResume(); });
  window.addEventListener('online', handleForegroundResume);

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
    const homeNoteBtn = t.closest('[data-home-note]');
    const rankTabBtn = t.closest('[data-rank-tab]');
    const ledgerTabBtn = t.closest('[data-ledger-tab]');
    const marketSubBtn = t.closest('[data-market-sub]');
    const buyItemBtn = t.closest('[data-buy-item]');
    const phraseBtn = t.closest('[data-phrase]');
    const sellCar = t.closest('[data-sell-car]');
    const toggleMute = t.closest('#btn-toggle-mute');
    const viewAnnouncement = t.closest('#btn-view-announcement, #btn-announcement');
    const parkCar = t.closest('[data-park-car]');
    const sceneSlot = t.closest('[data-scene-slot]');
    const detail = t.closest('[data-car-details]');
    const friend = t.closest('[data-friend-id]');
    const buy = t.closest('[data-buy]');
    const gen = t.closest('#adm-gen');
    const codeBox = t.closest('.code-box[data-code]');
    const settleBtn = t.closest('#adm-settle');
    const openAdmin = t.closest('#btn-open-admin');
    const changeUsernameBtn = t.closest('#btn-change-username');
    const parkNameBtn = t.closest('#btn-park-name');
    const expandFleetBtn = t.closest('#btn-expand-fleet');

    if (visitPlayer) {
      closeModal();
      openParkingLot(visitPlayer.dataset.visitPlayer);
      scheduleRefresh();
    } else if (homeNoteBtn) {
      homeNoteTab = homeNoteBtn.dataset.homeNote;
      renderParkingLot(friendLots());
    } else if (rankTabBtn) {
      rankTab = rankTabBtn.dataset.rankTab;
      renderRank();
    } else if (ledgerTabBtn) {
      ledgerTab = ledgerTabBtn.dataset.ledgerTab;
      renderLedger();
    } else if (marketSubBtn) {
      marketSubTab = marketSubBtn.dataset.marketSub;
      renderMarket();
    } else if (buyItemBtn) {
      buyItemBtn.disabled = true;
      try {
        const d = await api('/api/shop/buy', { method: 'POST', body: { itemId: buyItemBtn.dataset.buyItem } });
        toast('已购买「' + d.itemName + '」（花费 ' + d.price.toLocaleString('zh-CN') + ' 金币）');
        await loadAll();
      } catch (err) {
        buyItemBtn.disabled = false;
        toast(err.message, true);
      }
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
    } else if (viewAnnouncement) {
      try {
        const d = announcementState || await api('/api/announcement');
        announcementState = d;
        if (!d.latest) return toast('暂无更新公告');
        openAnnouncementModal(d.latest, d.history || [], { markSeenOnClose: d.shouldShow });
      } catch (err) { toast(err.message, true); }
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
    } else if (expandFleetBtn) {
      expandFleetBtn.disabled = true;
      try {
        const d = await api('/api/me/expand-fleet', { method: 'POST', body: {} });
        toast('已解锁第 ' + d.maxActiveCars + ' 辆同时出车名额，现在可同时派出 ' + d.maxActiveCars + ' 辆车！');
        await loadAll();
      } catch (err) {
        expandFleetBtn.disabled = false;
        toast(err.message, true);
      }
    } else if (changeUsernameBtn) {
      const nextName = ($('#new-username')?.value || '').trim().slice(0, 12);
      const curName = me.username || me.nickname;
      if (!nextName) return toast('请输入新用户名（1–12 字）', true);
      if (nextName === curName) return toast('新用户名不能与当前用户名相同', true);
      openModal('确认修改登录用户名',
        '<p>确定将登录用户名从 <b>「' + esc(curName) + '」</b> 修改为 <b>「' + esc(nextName) + '」</b> 吗？</p>' +
        '<p class="vehicle-status-note">每人仅有 <b>1 次</b>自助修改机会；修改后下次登录请使用新用户名，原有 4 位 PIN 保持不变。</p>' +
        '<footer class="parking-dialog-footer"><button type="button" class="btn" id="rename-cancel">再想想</button>' +
        '<button type="button" class="dialog-action" id="rename-confirm">确认修改</button></footer>');
      $('#rename-cancel').onclick = closeModal;
      $('#rename-confirm').onclick = async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const d = await api('/api/me/username', { method: 'POST', body: { username: nextName } });
          me = d.player;
          closeModal();
          updateHeader();
          renderSettings();
          toast('用户名已修改为「' + me.username + '」（原 PIN 保持不变）');
          scheduleRefresh();
        } catch (err) {
          btn.disabled = false;
          toast(err.message, true);
        }
      };
    } else if (parkNameBtn) {
      try {
        const d = await api('/api/me/park-name', { method: 'POST', body: { parkName: $('#new-park-name').value } });
        me = d.player;
        updateHeader();
        renderSettings();
        toast(me.parkName ? '停车场名称已改为「' + me.parkName + '」' : '已恢复默认停车场名称');
        scheduleRefresh();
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
