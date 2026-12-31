import { $, bindDelegatedClicks } from './generated/ui-dom.js';
import { createUiShell, fmt, fmtDuration, isCarFull, modelStyleBadge, toast } from './generated/ui-shell.js';
import { ledgerCustomWindowMs } from './generated/ledger.js';
import { createLiveUi } from './generated/live-ui.js';
import { createSnapshotRenderer } from './generated/ui-snapshots.js';
import { createLotsUi } from './generated/lots-ui.js';
import { createCommunityUi } from './generated/community-ui.js';
import { createFleetUi } from './generated/fleet-ui.js';
import { createAdminUi } from './generated/admin-ui.js';
import { createAccountUi } from './generated/account-ui.js';
import { createNoticesUi } from './generated/notices-ui.js';
import { createUiState } from './generated/ui-state.js';
import { createParkingUi } from './generated/parking-ui.js';
import { ParkingScene } from './generated/parking-scene.js';
import { createGameApi } from './generated/game-api.js';
import { createGameSync } from './generated/game-sync.js';

const state = createUiState();
const parkingScene = new ParkingScene($('#parking-scene'));
parkingScene.setMuted(state.muted);

const gameApi = createGameApi(
  () => ({ token: state.token, adminToken: state.adminToken }),
  () => ({
    rank: state.currentTab === 'rank',
    ledger: state.currentTab === 'ledger',
    history: state.currentTab === 'ledger' ||
      (state.currentTab === 'home' && state.homeNoteTab === 'history')
  })
);
const api = gameApi.request;
const sync = createGameSync({
  getToken: () => state.token,
  isVisible: () => !document.hidden && !$('#app').classList.contains('hidden'),
  readCore: gameApi.readCore,
  readAll: gameApi.readAll,
  onCore: snapshot => snapshots.renderCoreSnapshot(snapshot),
  onFull: snapshot => {
    snapshots.renderGameSnapshot(snapshot);
    if (state.currentTab === 'ledger') {
      void loadLedgerView(false);
      if (state.ledgerTab === 'disputes') void ensureTabData('disputes');
    }
  },
  onEvent: event => {
    if (
      event.type === 'ticketed' ||
      event.type === 'feed' ||
      (event.type === 'movement' && (event.reason === 'ticket' || event.reason === 'report'))
    ) {
      lazyLoadedAt.disputes = 0;
    }
    liveUi.handleGameEvent(event);
  },
  onError: error => {
    if (error instanceof Error && error.message.includes('登录')) {
      accountUi.localLogout();
      accountUi.authMsg('登录已过期，请重新登录');
    }
  }
});
const { scheduleRefresh, loadAll } = sync;
const lazyLoadedAt = { rank: 0, ledger: 0, ledgerView: 0, history: 0, disputes: 0 };
let ledgerReqSeq = 0;
let feedReqSeq = 0;
let disputesReqSeq = 0;
function resetLazyCache() {
  lazyLoadedAt.rank = 0;
  lazyLoadedAt.ledger = 0;
  lazyLoadedAt.ledgerView = 0;
  lazyLoadedAt.history = 0;
  lazyLoadedAt.disputes = 0;
  ledgerReqSeq++;
  feedReqSeq++;
  disputesReqSeq++;
  state.disputes = [];
  state.disputesLoading = false;
  state.feedCategory = 'all';
  state.feedHasMore = false;
  state.feedNextBefore = 0;
  state.feedNextBeforeId = '';
  state.feedLoading = false;
  state.feedLatestFingerprint = '';
  state.feedLastSeenId = '';
}
async function loadFeedView(append = false) {
  if (!state.token) return;
  if (append && (!state.feedHasMore || !state.feedNextBefore || state.feedLoading)) return;
  const seq = ++feedReqSeq;
  state.feedLoading = true;
  communityUi.renderFeed();
  try {
    const params = new URLSearchParams({
      limit: '30',
      category: state.feedCategory || 'all'
    });
    if (append && state.feedNextBefore > 0) {
      params.set('before', String(state.feedNextBefore));
      if (state.feedNextBeforeId) params.set('beforeId', state.feedNextBeforeId);
    }
    const d = await api('/api/feed?' + params.toString());
    if (seq !== feedReqSeq) return;
    const incoming = d.list || [];
    if (append) {
      const seen = new Set(state.feed.map(item => item.id));
      state.feed = [...state.feed, ...incoming.filter(item => !seen.has(item.id))];
    } else {
      state.feed = incoming;
    }
    state.feedHasMore = Boolean(d.hasMore);
    state.feedNextBefore = d.nextBefore || 0;
    state.feedNextBeforeId = d.nextBeforeId || '';
  } catch (err) {
    if (seq !== feedReqSeq) return;
    toast(err instanceof Error ? err.message : '加载动态失败', true);
  } finally {
    if (seq === feedReqSeq) {
      state.feedLoading = false;
      communityUi.renderFeed();
    }
  }
}
// 流水页按当前时段查询：列表限量展示，summary 由服务端对全时段 SQL 聚合
function ledgerQueryPath() {
  const params = new URLSearchParams({ period: state.ledgerPeriod });
  if (state.ledgerPeriod === 'custom') {
    const win = ledgerCustomWindowMs(state.ledgerCustomStart, state.ledgerCustomEnd);
    if (win) {
      params.set('start', String(win.start));
      params.set('end', String(win.end));
    }
  }
  return '/api/ledger?' + params.toString();
}
async function loadLedgerView(force = false) {
  if (!state.token) return;
  const now = Date.now();
  if (!force && now - lazyLoadedAt.ledgerView < 3000) return;
  lazyLoadedAt.ledgerView = now;
  const seq = ++ledgerReqSeq;
  try {
    const d = await api(ledgerQueryPath());
    if (seq !== ledgerReqSeq) return;
    state.ledgerView = {
      list: d.list || [],
      summary: d.summary || null,
      total: d.total || (d.list || []).length,
      truncated: Boolean(d.truncated)
    };
    if (state.currentTab === 'ledger') communityUi.renderLedger();
  } catch (err) {
    if (seq !== ledgerReqSeq) return;
    lazyLoadedAt.ledgerView = 0;
    // 用户主动触发的查询失败必须可感知：服务端老进程不认 period 参数、断网、掉登录都表现为「点了没变化」
    if (force) toast(err instanceof Error ? err.message : '流水查询失败', true);
  }
}
async function ensureTabData(kind) {
  if (!state.token) return;
  const now = Date.now();
  if (now - lazyLoadedAt[kind] < 3000) return;
  lazyLoadedAt[kind] = now;
  try {
    if (kind === 'rank') {
      state.rank = await api('/api/leaderboard');
      if (state.currentTab === 'rank') communityUi.renderRank();
    } else if (kind === 'ledger') {
      state.ledger = (await api('/api/ledger')).list;
      if (state.currentTab === 'ledger') communityUi.renderLedger();
    } else if (kind === 'history') {
      state.parkingHistory = (await api('/api/parking-history')).list || [];
      if (state.currentTab === 'home') lotsUi.renderParkingLot(lotsUi.friendLots());
      if (state.currentTab === 'ledger') communityUi.renderLedger();
    } else if (kind === 'disputes') {
      const seq = ++disputesReqSeq;
      state.disputesLoading = true;
      if (state.ledgerTab === 'disputes' && state.currentTab === 'ledger') communityUi.renderLedger();
      try {
        const d = await api('/api/disputes');
        if (seq !== disputesReqSeq) return;
        state.disputes = d.list || [];
      } catch {
        if (seq !== disputesReqSeq) return;
        lazyLoadedAt.disputes = 0;
      } finally {
        if (seq === disputesReqSeq) {
          state.disputesLoading = false;
          if (state.ledgerTab === 'disputes' && state.currentTab === 'ledger') communityUi.renderLedger();
        }
      }
    }
  } catch { lazyLoadedAt[kind] = 0; }
}

const shell = createUiShell(state, parkingScene, () => parkingUi.closeDetails(), tab => {
  if (tab === 'feed-open') {
    communityUi.renderFeed();
    return;
  }
  snapshots.renderTab(tab);
  if (tab === 'rank') void ensureTabData('rank');
  if (tab === 'ledger') {
    void loadLedgerView();
    // 「停我家记录」页签的条数角标需要访客数据，进面板就预取，不必先点过去
    void ensureTabData('history');
    // 「经济纠纷」页签同理预取对账数据
    void ensureTabData('disputes');
  }
});
const { openModal, closeModal, switchTab, syncMuteUi, updateHeader } = shell;

const lotsUi = createLotsUi({
  fmt, parkingScene, scheduleRefresh, state, switchTab, toast, closeModal,
  onLotSwitch: () => parkingUi.renderHomeCars(),
  onOpenHistory: () => { void ensureTabData('history'); }
});
const { nickAction, isActiveOther, revengeNicknames } = lotsUi;
const communityUi = createCommunityUi({
  api, fmt, isActiveOther, nickAction, state, toast, updateHeader, loadAll,
  onOpenHistory: () => { void ensureTabData('history'); },
  onOpenDisputes: () => { void ensureTabData('disputes'); },
  reloadLedger: loadLedgerView,
  reloadFeed: loadFeedView
});
const fleetUi = createFleetUi({ api, closeModal, isCarFull, loadAll, modelStyleBadge, openModal, state, toast });
const accountUi = createAccountUi({
  api, checkAnnouncementAndBriefing: () => noticesUi.checkAnnouncementAndBriefing(),
  closeModal, loadAll, state, switchTab, sync, syncMuteUi, updateHeader, toast, openModal, scheduleRefresh,
  onReset: () => { resetLazyCache(); shell.resetShell(); }
});
const adminUi = createAdminUi({
  api, closeModal, loadAll, openModal, setAuthTab: accountUi.setAuthTab, state, toast, authMsg: accountUi.authMsg
});
const noticesUi = createNoticesUi({
  api, closeModal, fmt, nickAction, openModal, renderSettings: accountUi.renderSettings, state, toast
});
const liveUi = createLiveUi({
  state, parkingScene, sync, toast, closeModal, lots: lotsUi,
  updateMovedSlot: slot => parkingUi.updateMovedSlot(slot),
  renderHomeCars: () => parkingUi.renderHomeCars(),
  renderGarage: () => fleetUi.renderGarage()
});
const parkingUi = createParkingUi({
  view: () => state, api, sync, openModal, closeModal, updateHeader, ...liveUi,
  fmt, fmtDuration, toast, nickAction, modelStyleBadge, revengeNicknames, isCarFull
});
const snapshots = createSnapshotRenderer(state, {
  lots: lotsUi, updateParkingView: parkingUi.updateParkingView,
  updateHeader, updateFeedDot: shell.updateFeedDot, renderHomeCars: parkingUi.renderHomeCars,
  ...communityUi, ...fleetUi, renderSettings: accountUi.renderSettings
});

function bind() {
  accountUi.bindControls();
  adminUi.bindControls();
  lotsUi.bindControls();
  fleetUi.bindControls();
  parkingUi.bindControls();
  communityUi.bindControls();
  shell.bindControls(sync, liveUi.handleForegroundResume);
  bindDelegatedClicks([
    ...lotsUi.clicks, ...communityUi.clicks, ...fleetUi.clicks, ...parkingUi.clicks,
    { selector: '#btn-toggle-mute', run: shell.toggleMute },
    ...noticesUi.clicks, ...adminUi.clicks, ...accountUi.clicks
  ]);
}

async function init() {
  bind();
  if (state.token) {
    try {
      await accountUi.enterApp();
      return;
    } catch {
      accountUi.localLogout();
      accountUi.authMsg('登录已过期，请重新登录');
    }
  }
  if (state.adminToken) {
    try {
      await api('/api/admin/overview');
      adminUi.showAdminPage();
      return;
    } catch {
      state.adminToken = '';
      localStorage.removeItem('q_admin_token');
    }
  }
  accountUi.setAuthTab('enter');
}

void init();
