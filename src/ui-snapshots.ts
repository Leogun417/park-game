import type { CoreSnapshot, GameSnapshot, GameSlot, TicketRule } from './game-api.js';
import type { UiState } from './ui-state.js';
import type { createLotsUi } from './lots-ui.js';

interface SnapshotViews {
  lots: ReturnType<typeof createLotsUi>;
  updateParkingView(slots: GameSlot[], rule: TicketRule | null): void;
  updateHeader(): void;
  renderHomeCars(): void;
  renderFeed(): void;
  renderGarage(): void;
  renderMarket(): void;
  renderRank(): void;
  renderLedger(): void;
  renderSettings(): void;
}

export function createSnapshotRenderer(state: UiState, {
  lots, updateParkingView, updateHeader, renderHomeCars, renderFeed, renderGarage,
  renderMarket, renderRank, renderLedger, renderSettings
}: SnapshotViews) {
  const { friendLots, renderParkingLot, renderFriends } = lots;

  function applyCoreSnapshot({ account, fleet, lots }: CoreSnapshot) {
    state.me = account.player;
    state.topRival = account.topRival || null;
    state.cars = fleet.cars;
    state.models = fleet.models;
    state.baseRate = fleet.baseRate || 20;
    state.maxPerModel = fleet.maxPerModel || 2;
    state.sellRefundRate = fleet.sellRefundRate || 0.6;
    state.slot3Price = fleet.slot3Price || 120000;
    state.slots = lots.slots;
    state.ownerCars = lots.ownerCars || {};
    state.ticketedMeIds = lots.ticketedMeIds || [];
    state.reportedMeIds = lots.reportedMeIds || [];
    state.hotspots = lots.hotspots || [];
    state.lotCooldowns = lots.lotCooldowns || {};
    state.reportCooldownUntil = lots.reportCooldownUntil || 0;
    state.ticketRule = lots.ticketRule;
    updateParkingView(state.slots, state.ticketRule);
    updateHeader();
  }

  function renderCoreSnapshot(snapshot: CoreSnapshot) {
    applyCoreSnapshot(snapshot);
    const friends = friendLots();
    renderParkingLot(friends);
    renderHomeCars();
    renderFriends(friends);
  }

  function renderGameSnapshot(snapshot: GameSnapshot) {
    applyCoreSnapshot(snapshot);
    state.rank = snapshot.rank;
    state.ledger = snapshot.ledger.list;
    state.messages = snapshot.messages.list;
    state.feed = snapshot.feed.list || [];
    state.parkingHistory = snapshot.history.list || [];
    state.shopState = snapshot.shop || state.shopState;
    renderAll();
  }

  function renderAll() {
    if (!state.me) return;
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

  return { renderCoreSnapshot, renderGameSnapshot };
}
