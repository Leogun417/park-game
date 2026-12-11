import { $, bindDelegatedClicks } from './generated/ui-dom.js';
import { createUiShell, fmt, fmtDuration, isCarFull, modelStyleBadge, toast } from './generated/ui-shell.js';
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

const gameApi = createGameApi(() => ({ token: state.token, adminToken: state.adminToken }));
const api = gameApi.request;
const sync = createGameSync({
  getToken: () => state.token,
  isVisible: () => !document.hidden && !$('#app').classList.contains('hidden'),
  readCore: gameApi.readCore,
  readAll: gameApi.readAll,
  onCore: snapshot => snapshots.renderCoreSnapshot(snapshot),
  onFull: snapshot => snapshots.renderGameSnapshot(snapshot),
  onEvent: event => liveUi.handleGameEvent(event),
  onError: error => {
    if (error instanceof Error && error.message.includes('登录')) {
      accountUi.localLogout();
      accountUi.authMsg('登录已过期，请重新登录');
    }
  }
});
const { scheduleRefresh, loadAll } = sync;
const shell = createUiShell(state, parkingScene, () => parkingUi.closeDetails());
const { openModal, closeModal, switchTab, syncMuteUi, updateHeader } = shell;

const lotsUi = createLotsUi({
  fmt, parkingScene, scheduleRefresh, state, switchTab, toast, closeModal,
  onLotSwitch: () => parkingUi.renderHomeCars()
});
const { nickAction, isActiveOther, revengeNicknames } = lotsUi;
const communityUi = createCommunityUi({ fmt, isActiveOther, nickAction, state });
const fleetUi = createFleetUi({ api, closeModal, isCarFull, loadAll, modelStyleBadge, openModal, state, toast });
const accountUi = createAccountUi({
  api, checkAnnouncementAndBriefing: () => noticesUi.checkAnnouncementAndBriefing(),
  closeModal, loadAll, state, switchTab, sync, syncMuteUi, updateHeader, toast, openModal, scheduleRefresh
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
  renderHomeCars: () => parkingUi.renderHomeCars()
});
const parkingUi = createParkingUi({
  view: () => state, api, sync, openModal, closeModal, ...liveUi,
  fmt, fmtDuration, toast, nickAction, modelStyleBadge, revengeNicknames, isCarFull
});
const snapshots = createSnapshotRenderer(state, {
  lots: lotsUi, updateParkingView: parkingUi.updateParkingView,
  updateHeader, renderHomeCars: parkingUi.renderHomeCars,
  ...communityUi, ...fleetUi, renderSettings: accountUi.renderSettings
});

function bind() {
  accountUi.bindControls();
  adminUi.bindControls();
  lotsUi.bindControls();
  fleetUi.bindControls();
  parkingUi.bindControls();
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
