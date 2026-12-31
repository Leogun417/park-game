import type { ActiveEventPayload, ApiResponses, DispatchState, GamePlayer, GameCar, GameSlot, TicketRule } from './game-api.js';
import type { CarModel } from './garage.js';
import type { MarketFilter } from './car-market.js';
import type { LedgerView } from './ledger.js';

export interface UiState {
  token: string;
  adminToken: string;
  me: GamePlayer | null;
  models: CarModel[];
  specialModels: CarModel[];
  baseRate: number;
  maxPerModel: number;
  sellRefundRate: number;
  slot3Price: number;
  cars: GameCar[];
  dispatchState: DispatchState | null;
  activeEvent: ActiveEventPayload | null;
  friendlyLot: ApiResponses['/api/me']['friendlyLot'];
  slots: GameSlot[];
  ownerCars: Record<string, GameCar[]>;
  ticketedMeIds: string[];
  reportedMeIds: string[];
  hotspots: ApiResponses['/api/slots']['hotspots'];
  topRival: ApiResponses['/api/me']['topRival'];
  lotCooldowns: Record<string, number>;
  reportCooldownUntil: number;
  reportCoffeeActive: boolean;
  rank: ApiResponses['/api/leaderboard'] | null;
  disputes: ApiResponses['/api/disputes']['list'];
  disputesLoading: boolean;
  ledger: ApiResponses['/api/ledger']['list'];
  messages: ApiResponses['/api/messages']['list'];
  parkingHistory: ApiResponses['/api/parking-history']['list'];
  shopState: ApiResponses['/api/shop'];
  feed: ApiResponses['/api/feed']['list'];
  feedCategory: string;
  feedHasMore: boolean;
  feedNextBefore: number;
  feedNextBeforeId: string;
  feedLoading: boolean;
  feedLatestFingerprint: string;
  feedLastSeenId: string;
  overview: ApiResponses['/api/admin/overview'] | null;
  adminSelected: Set<string>;
  currentTab: string;
  homeNoteTab: string;
  garageSubTab: string;
  rankTab: string;
  ledgerTab: string;
  ledgerFilter: string;
  ledgerPeriod: string;
  ledgerCustomStart: string;
  ledgerCustomEnd: string;
  ledgerView: LedgerView;
  marketSubTab: string;
  marketFilter: MarketFilter;
  marketBuyDiscountKey: string;
  friendsFilter: string;
  muted: boolean;
  briefingShown: boolean;
  announcementState: ApiResponses['/api/announcement'] | null;
  announcementChecked: boolean;
  modalCloseHook: (() => void) | null;
  activeLotOwnerId: string;
  lotBackStack: string[];
  ticketRule: TicketRule | null;
}

export function createUiState(): UiState {
  return {
    token: localStorage.getItem('q_token') || '',
    adminToken: localStorage.getItem('q_admin_token') || '',
    me: null,
    models: [],
    specialModels: [],
    baseRate: 20,
    maxPerModel: 2,
    sellRefundRate: 0.6,
    slot3Price: 120000,
    cars: [],
    dispatchState: null,
    activeEvent: null,
    friendlyLot: null,
    slots: [],
    ownerCars: {},
    ticketedMeIds: [],
    reportedMeIds: [],
    hotspots: [],
    topRival: null,
    lotCooldowns: {},
    reportCooldownUntil: 0,
    reportCoffeeActive: false,
    rank: null,
    disputes: [],
    disputesLoading: false,
    ledger: [],
    messages: [],
    parkingHistory: [],
    shopState: { economyIndex: 16000, coneUnlockFee: 800, items: [] },
    feed: [],
    feedCategory: 'all',
    feedHasMore: false,
    feedNextBefore: 0,
    feedNextBeforeId: '',
    feedLoading: false,
    feedLatestFingerprint: '',
    feedLastSeenId: '',
    overview: null,
    adminSelected: new Set(),
    currentTab: 'home',
    homeNoteTab: 'feed',
    garageSubTab: 'cars',
    rankTab: 'asset',
    ledgerTab: 'ledger',
    ledgerFilter: 'all',
    ledgerPeriod: 'today',
    ledgerCustomStart: '',
    ledgerCustomEnd: '',
    ledgerView: { list: [], summary: null, total: 0, truncated: false },
    marketSubTab: 'cars',
    marketFilter: 'all',
    marketBuyDiscountKey: 'auto',
    friendsFilter: 'vacancy',
    muted: localStorage.getItem('q_muted') === '1',
    briefingShown: false,
    announcementState: null,
    announcementChecked: false,
    modalCloseHook: null,
    activeLotOwnerId: '',
    lotBackStack: [],
    ticketRule: null
  };
}
