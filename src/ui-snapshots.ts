import { setTabBadge } from './ui-dom.js';
import { pokedexProgress } from './shared/economy.js';
import { setActiveSeasonalVisual } from './parking-scene.js';
import type { CoreSnapshot, GameSnapshot, GameSlot, TicketRule } from './game-api.js';
import type { UiState } from './ui-state.js';
import type { createLotsUi } from './lots-ui.js';

interface SnapshotViews {
  lots: ReturnType<typeof createLotsUi>;
  updateParkingView(slots: GameSlot[], rule: TicketRule | null): void;
  updateHeader(): void;
  updateFeedDot(): void;
  renderHomeCars(): void;
  renderFeed(): void;
  renderGarage(): void;
  renderMarket(): void;
  renderRank(): void;
  renderLedger(): void;
  renderSettings(): void;
}

const ALL_TABS = ['home', 'friends', 'garage', 'market', 'rank', 'ledger', 'settings'] as const;

export function createSnapshotRenderer(state: UiState, {
  lots, updateParkingView, updateHeader, updateFeedDot, renderHomeCars, renderFeed, renderGarage,
  renderMarket, renderRank, renderLedger, renderSettings
}: SnapshotViews) {
  const { friendLots, renderParkingLot, renderFriends } = lots;
  const dirtyTabs = new Set<string>(ALL_TABS);

  function updateTabBadges() {
    const me = state.me;
    if (!me) return;
    const foreignCount = state.slots.filter(s => s.ownerId === me.id && s.car && s.car.playerId !== me.id).length;
    setTabBadge('home', foreignCount);
    const unlocked = new Set(me.unlockedModels || []);
    for (const c of state.cars) if (!c.expiresAt) unlocked.add(c.modelId);
    const pdx = pokedexProgress(unlocked.size, state.models.length || 36, me.pokedexClaimed || []);
    const eventBadge = (state.activeEvent?.loginGiftClaimable ? 1 : 0) + (state.activeEvent?.marketPromo?.dailyClaimable ? 1 : 0);
    setTabBadge('garage', pdx.claimableCount + (state.dispatchState?.claimableCount || 0) + eventBadge);
  }

  function applyCoreSnapshot({ account, fleet, lots }: CoreSnapshot) {
    state.me = account.player;
    state.topRival = account.topRival || null;
    state.activeEvent = account.activeEvent || null;
    state.friendlyLot = account.friendlyLot || null;
    setActiveSeasonalVisual(state.activeEvent);
    state.cars = fleet.cars;
    state.dispatchState = fleet.dispatch || null;
    state.models = fleet.models;
    state.specialModels = fleet.specialModels || [];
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
    state.reportCoffeeActive = Boolean((lots as { reportCoffeeActive?: boolean }).reportCoffeeActive);
    state.ticketRule = lots.ticketRule;
    updateParkingView(state.slots, state.ticketRule);
    updateHeader();
    updateTabBadges();
  }

  function renderTab(tab: string, force = false) {
    if (!state.me) return;
    if (!force && !dirtyTabs.has(tab)) return;
    dirtyTabs.delete(tab);
    if (tab === 'home') {
      const friends = friendLots();
      renderParkingLot(friends);
      renderHomeCars();
      renderFeed();
    } else if (tab === 'friends') {
      renderFriends(friendLots());
    } else if (tab === 'garage') {
      renderGarage();
    } else if (tab === 'market') {
      renderMarket();
    } else if (tab === 'rank') {
      renderRank();
    } else if (tab === 'ledger') {
      renderLedger();
    } else if (tab === 'settings') {
      renderSettings();
    }
  }

  function markAllDirty() {
    for (const t of ALL_TABS) dirtyTabs.add(t);
  }

  function renderCoreSnapshot(snapshot: CoreSnapshot) {
    applyCoreSnapshot(snapshot);
    markAllDirty();
    renderTab(state.currentTab || 'home', true);
  }

  function renderGameSnapshot(snapshot: GameSnapshot) {
    applyCoreSnapshot(snapshot);
    if (snapshot.rank) state.rank = snapshot.rank;
    if (snapshot.ledger) state.ledger = snapshot.ledger.list;
    if (snapshot.messages) state.messages = snapshot.messages.list;
    if (snapshot.feed) {
      const freshList = snapshot.feed.list || [];
      const pinnedId = freshList.find(f => f.pinned)?.id || '';
      const newestId = freshList.find(f => !f.pinned)?.id || '';
      state.feedLatestFingerprint = pinnedId + '|' + newestId;
      if (state.feedCategory === 'all') {
        const isFirstPageOnly = state.feed.length <= 21;
        if (isFirstPageOnly) {
          state.feed = freshList;
          state.feedHasMore = Boolean(snapshot.feed.hasMore);
          state.feedNextBefore = snapshot.feed.nextBefore || 0;
          state.feedNextBeforeId = snapshot.feed.nextBeforeId || '';
        } else {
          // 保留用户已翻阅的更早分页，仅在顶部合并新动态并刷新已有条目的互动状态
          const freshById = new Map(freshList.map(item => [item.id, item]));
          const existingIds = new Set(state.feed.map(item => item.id));
          const added = freshList.filter(item => !existingIds.has(item.id));
          const updatedOld = state.feed.map(item => freshById.get(item.id) || item);
          const merged = [...added, ...updatedOld];
          // 确保置顶周报唯一且在最前
          const pinned = merged.find(item => item.pinned);
          const rest = merged.filter(item => !item.pinned && (!pinned || item.id !== pinned.id));
          state.feed = pinned ? [pinned, ...rest] : rest;
        }
      } else {
        // 当前处于分类筛选时，仅同步已在列表中的条目互动计数，避免覆盖筛选结果
        const freshById = new Map(freshList.map(item => [item.id, item]));
        state.feed = state.feed.map(item => freshById.get(item.id) || item);
      }
    }
    if (snapshot.history) state.parkingHistory = snapshot.history.list || [];
    if (snapshot.shop) {
      state.shopState = snapshot.shop;
      if (snapshot.shop.reportCoffeeActive !== undefined) {
        state.reportCoffeeActive = Boolean(snapshot.shop.reportCoffeeActive);
      }
    }
    markAllDirty();
    renderTab(state.currentTab || 'home', true);
    // updateHeader 在 applyCoreSnapshot 里跑，那时 feed 还是旧列表；
    // 动态红点必须等新 feed 落地后再算一次，否则 SSE 推新动态时红点慢一拍
    updateFeedDot();
  }

  return { renderCoreSnapshot, renderGameSnapshot, renderTab };
}
