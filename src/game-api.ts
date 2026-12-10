import type { CarModel, FleetExpansion, FleetPlayer, OwnedCar } from './garage.js';
import type { ShopState } from './item-shop.js';
import type { LedgerEntry } from './ledger.js';
import type { ParkingHistoryEntry } from './parking-history.js';
import type { SceneSlot } from './parking-scene.js';

interface GamePlayer extends FleetPlayer {
  id: string;
  username: string;
  nickname: string;
  parkName: string;
  usernameChanged: number;
  canChangeUsername: boolean;
  dailyTicketCount: number;
  dailyTicketLimit: number;
}

interface GameCar extends OwnedCar {
  playerId: string;
  ownerNickname: string;
  accruedCoin: number;
  boostBps: number;
  createdAt: number;
  parkedSlotId: string | null;
  parkedAtOwner: string;
  parkedAtParkName: string;
  slotIndex: number | null;
  lastSlotId: string | null;
  lastParkAt: number;
}

interface TicketPenalty {
  amount: number;
  refreshInMs: number | null;
  inSafeWindow: boolean;
  safeLeftMs: number;
  isOvertime: boolean;
}

interface GameSlot extends SceneSlot {
  ownerDisplayParkName: string;
  car: (GameCar & Pick<NonNullable<SceneSlot['car']>, 'myEffect'> & { ticketPenalty?: TicketPenalty }) | null;
}

interface ParkOwner {
  id: string;
  username: string;
  parkName: string;
  displayParkName: string;
}

interface RankedPlayer {
  id: string;
  username: string;
  nickname: string;
  rank: number;
  coins: number;
  asset: number;
  bestModel: string;
}

interface RankedReporter {
  id: string;
  username: string;
  nickname: string;
  rank: number;
  reports: number;
  totalFine: number;
  reward?: number;
}

interface List<T> { list: T[] }

interface ApiResponses {
  '/api/me': { player: GamePlayer; topRival: (ParkOwner & { count: number; totalFine: number }) | null };
  '/api/cars': {
    cars: GameCar[];
    models: CarModel[];
    baseRate: number;
    maxPerModel: number;
    sellRefundRate: number;
    slot3Price: number;
  };
  '/api/slots': {
    slots: GameSlot[];
    hotspots: ParkOwner[];
    lotCooldowns: Record<string, number>;
    ticketRule: {
      safeMinutes: number;
      capMinutes: number;
      overtimeCapMinutes: number;
      hostShare: number;
      extraShare: number;
      dailyFullLimit: number;
      cooldownSec: number;
      reportMinMinutes: number;
      reportBigFishMinutes: number;
      reportEarlyRate: number;
    };
  };
  '/api/leaderboard': {
    cash: RankedPlayer[];
    asset: RankedPlayer[];
    reports: RankedReporter[];
    todayReports: RankedReporter[];
    todayPool: number;
    myReportsToday: number;
    reportDailyLimit: number | null;
  };
  '/api/ledger': List<LedgerEntry>;
  '/api/messages': List<{ id: string; fromId: string; from: string; text: string; createdAt: number }>;
  '/api/feed': List<{
    id: string; type: string; actorId: string | null; actorNickname: string;
    targetId: string | null; targetNickname: string | null; text: string; createdAt: number; pinned: boolean;
  }>;
  '/api/parking-history': List<ParkingHistoryEntry>;
  '/api/shop': ShopState;
  '/api/cars/buy': { coins: number };
  '/api/cars/sell': { coins: number; refund: number; modelName: string };
  '/api/me/expand-fleet': { coins: number; maxActiveCars: number; nextExpansion: FleetExpansion | null };
  '/api/shop/buy': { coins: number; price: number; qty: number; itemName: string };
}

export interface CoreSnapshot {
  account: ApiResponses['/api/me'];
  fleet: ApiResponses['/api/cars'];
  lots: ApiResponses['/api/slots'];
}

export interface GameSnapshot extends CoreSnapshot {
  rank: ApiResponses['/api/leaderboard'];
  ledger: ApiResponses['/api/ledger'];
  messages: ApiResponses['/api/messages'];
  feed: ApiResponses['/api/feed'];
  history: ApiResponses['/api/parking-history'];
  shop: ApiResponses['/api/shop'];
}

interface RequestOptions { method?: string; body?: object }

export function createGameApi(getTokens: () => { token: string; adminToken: string }) {
  function request<Path extends keyof ApiResponses>(path: Path, options?: RequestOptions): Promise<ApiResponses[Path]>;
  function request(path: string, options?: RequestOptions): Promise<unknown>;
  async function request(path: string, options: RequestOptions = {}): Promise<unknown> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const { token, adminToken } = getTokens();
    const useAdmin = path.startsWith('/api/admin/') && path !== '/api/admin/login';
    const credential = useAdmin ? adminToken : token;
    if (credential) headers.set('Authorization', 'Bearer ' + credential);
    const response = await fetch(path, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    let data: unknown = {};
    try { data = await response.json(); } catch { /* Some responses have no body. */ }
    if (!response.ok) {
      const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error : '请求失败 ' + response.status;
      throw new Error(message);
    }
    return data;
  }

  async function readCore(): Promise<CoreSnapshot> {
    const [account, fleet, lots] = await Promise.all([
      request('/api/me'), request('/api/cars'), request('/api/slots')
    ]);
    return { account, fleet, lots };
  }

  async function readAll(): Promise<GameSnapshot> {
    const [core, rank, ledger, messages, feed, history, shop] = await Promise.all([
      readCore(), request('/api/leaderboard'), request('/api/ledger'), request('/api/messages'),
      request('/api/feed'), request('/api/parking-history'), request('/api/shop')
    ]);
    return { ...core, rank, ledger, messages, feed, history, shop };
  }

  return { request, readCore, readAll };
}
