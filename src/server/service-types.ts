import type { enforcementQuote, parkingIncomeAt, slotMultiplier } from '../shared/economy';
import type { MovementEvent } from '../shared/movement';

type SqlValue = string | number | null | Uint8Array;

// Dynamic projections are still supported for legacy queries. Domain reads can
// declare their row shape at the query site.
export interface GameDatabase {
  get<Row = any>(sql: string, ...params: SqlValue[]): Row | undefined;
  all<Row = any>(sql: string, ...params: SqlValue[]): Row[];
  run(sql: string, ...params: SqlValue[]): { changes: number | bigint };
  transaction<Result>(work: () => Result): Result;
  onAfterCommit?: (fn: () => void) => void;
}

export interface CarRow {
  id: string;
  playerId: string;
  modelId: string;
  driftUntil: number;
  hiddenUntil?: number;
  valetAt: number;
  valetMode?: string;
  valetFree?: number;
  valetDiscount?: number;
  parkingId: string | null;
  parkedSlotId: string | null;
  parkedAt: number;
  lastSettleAt: number;
  lastSlotId: string | null;
  lastParkAt: number;
  settledMinutes: number;
  accruedCoin: number;
  factor: number;
  expiresAt: number;
  effectivePrice?: number;
  source?: string;
  driftCount?: number;
  ownerUsername?: string;
  parkedAtOwnerId?: string | null;
  parkedAtOwner?: string | null;
  parkedAtParkName?: string | null;
  slotIndex?: number | null;
  dispatchId?: string | null;
  dispatchMissionId?: string | null;
  dispatchEndsAt?: number | null;
  dispatchRewardCoins?: number | null;
  createdAt: number;
}

export interface SlotRow {
  id: string;
  playerId: string;
  index: number;
  lastTicketAt: number;
}

export interface PlayerRow {
  id: string;
  username: string;
  coins: number;
  status: string;
  maxActiveCars: number;
  pinSalt: string;
  pinHash: string | null;
  pinLockUntil: number;
  pinFailCount: number;
  usernameChanged: number;
  parkName: string;
  createdAt: number;
  lastLoginAt: number;
  lastSeenAt: number;
  lastActionAt?: number;
  nicknameChangedAt: number;
  valetDay: string;
  valetUsed: number;
  escortDiscountLeft?: number;
  escortExpiresAt?: number;
  escortCooldownUntil?: number;
  valetVoucherExpiresAt?: number;
  friendlyRewardDay?: string;
  friendlyBadgeUntil?: number;
  dailyTicketDay: string;
  dailyTicketCount: number;
  reportFailDay?: string;
  reportFailCount?: number;
  reportLuckBps?: number;
  reportCdClearedAt?: number;
  unlockedModels: string;
  pokedexClaimed?: string;
  wxOpenid?: string;
  wxNotifyOff?: string;
}

export interface CarModel {
  id: string;
  name: string;
  price: number;
  inc8h: number;
  maxIncome: number;
  fine8h: number;
  multiplier: number;
  sellRefund: number;
  tier: number;
  style: string;
  image: string;
  showcaseImage: string;
  purchasable?: boolean;
  special?: boolean;
  skill?: {
    id: string;
    icon: string;
    name: string;
    category: 'buff' | 'prank' | 'social';
    summary: string;
    params: Readonly<Record<string, number>>;
  };
}

export interface ShopItem {
  id: string;
  name: string;
  icon: string;
  period: 'day' | 'week';
  mult: number;
  limit: number;
  bagCap: number;
  summary: string;
  purchasable?: boolean;
  category?: 'defense' | 'offense' | 'limited';
  sourceNote?: string;
  convertMult?: number;
}

export interface ActiveEffect {
  effectType: string;
  payload?: { lastPaidPrice?: number };
}

export interface Request {
  method?: string;
}

export interface Response {
  end(): void;
}

export type RequestBody = Record<string, unknown>;
type Expansion = { next: number; price: number };
type ParkingOwner = { id: string; username: string; parkName: string; displayParkName: string };
type TicketPenalty = ReturnType<typeof enforcementQuote>;
type CarView = Pick<CarRow, 'id' | 'playerId' | 'modelId' | 'parkedAt'> & {
  boostBps: number;
  driftUntil: number;
  driftCount?: number;
  effectivePrice?: number;
  hiddenUntil?: number;
  ticketPenalty?: TicketPenalty;
  myEffect?: { type: string; expiresAt: number } | null;
  activeShield?: { expiresAt: number } | null;
};
type Movement = Omit<MovementEvent<CarModel>, 'by' | 'message'>;

export interface GameServices {
  db: GameDatabase;
  crypto: {
    randomInt(min: number, max: number): number;
    randomBytes(size: number): { toString(encoding: string): string };
    scryptSync(value: string, salt: string, keyLength: number): { toString(encoding: string): string };
    createHash(algorithm: string): { update(value: string): { digest(encoding: string): string } };
  };
  streams: Map<Response, { playerId: string }>;
  getAdminPin(): string;
  RELEASES: ReadonlyArray<{
    version: string;
    title?: string;
    revision?: number;
    showFrom?: string;
    featured?: boolean;
    pinUntil?: string;
    featuredLabel?: string;
  }>;
  /** 微信测试号通道配置（来自 WXP_* 环境变量，详见 src/server/wechat.ts 头注释） */
  wxCallbackToken?: string;
  wxAppId?: string;
  wxAppSecret?: string;
  wxTemplateId?: string;
  /** 按事件类型的模板 ID（WXP_TPL_<TYPE>），缺省回退 wxTemplateId */
  wxTemplateMap?: Partial<Record<string, string>>;
  wxGameUrl?: string;
  MODELS: readonly CarModel[];
  ITEM_MAP: Readonly<Record<string, ShopItem>>;
  SHOP_ITEMS: readonly ShopItem[];
  FLEET_EXPANSIONS: Readonly<Record<number, Expansion>>;
  BASE_INC8H_ANCHOR: number;
  BASE_RATE: number;
  BOUNTY_INFORMANT_SHARE: number;
  BOUNTY_MIN_PARKED_MS: number;
  CAP_MINUTES: number;
  CONE_DURATION_MS: number;
  CONE_FREE_KICK_MS: number;
  CONE_HOST_CD_MS: number;
  CONE_MIN_PARK_MINUTES: number;
  CONE_VISITOR_BONUS_PCT: number;
  CONE_HOST_REWARD_MULT: number;
  ESCORT_WINDOW_MS: number;
  ESCORT_MIN_REPORTS: number;
  ESCORT_MIN_DISTINCT_REPORTERS: number;
  ESCORT_DURATION_MS: number;
  ESCORT_COOLDOWN_MS: number;
  VALET_VOUCHER_TTL_MS: number;
  FRIENDLY_MIN_VISITORS: number;
  FRIENDLY_MAX_VISITORS: number;
  FRIENDLY_MIN_DURATION_MIN: number;
  FRIENDLY_REWARD_PER_VISITOR_MULT: number;
  FRIENDLY_BADGE_TTL_MS: number;
  REACTION_DAILY_ACTOR_LIMIT: number;
  REACTION_DAILY_TARGET_LIMIT: number;
  REACTION_REWARD_MIN: number;
  REACTION_REWARD_MULT: number;
  EXIT_LOT_COOLDOWN_MS: number;
  HOTSPOT_COUNT: number;
  HOTSPOT_MULTIPLIER: number;
  HOTSPOT_REFRESH_HOUR: number;
  INACTIVE_ARCHIVE_MS: number;
  INSURE_MAX_AGE_MS: number;
  LEDGER_MAX_ROWS: number;
  MAX_ACTIVE_CARS_LIMIT: number;
  MAX_PER_MODEL: number;
  OVERTIME_CAP_MINUTES: number;
  PARK_NAME_COOLDOWN: number;
  PRIME_SLOT_INDEX: number;
  PRIME_SLOT_MULTIPLIER: number;
  REPORT_BIG_FISH_MS: number;
  REPORT_COOLDOWN_MS: number;
  REPORT_EARLY_FINE_RATE: number;
  REPORT_FAIL_COOLDOWN_MS: number;
  REPORT_MIN_PARKED: number;
  REPORT_POOL_FLOOR: number;
  SAFE_PARK_MINUTES: number;
  SELL_REFUND_RATE: number;
  SHIELD_MAX_AGE_MS: number;
  SHIELD_PAIR_CD_MS: number;
  SHIELD_SAFE_REFUND_RATE: number;
  SLOT3_PRICE: number;
  SLOT_PER_PLAYER: number;
  TICKET_COOLDOWN: number;
  TICKET_DAILY_FULL_LIMIT: number;
  TICKET_EXTRA_SHARE: number;
  TICKET_HOST_SHARE: number;
  TOKEN_TTL: number;
  WEEKLY_REPORT_PIN_MS: number;
  allSlots(): unknown[];
  carView(car: CarRow): CarView;
  carsWithContext: string;
  closeStream(token: string): void;
  countCars(playerId: string, modelId: string): number;
  createCar(playerId: string, modelId: string, time: number, expiresAt?: number, source?: string): void;
  createStarter(playerId: string, time: number): void;
  displayParkName(username: string, parkName: string | null): string;
  fail(response: Response, status: number, message: string): void;
  fleetEconomyIndex(playerId: string, cap: number): number;
  fleetLicenseAssetValue(cap: number): number;
  getToken(req: Request, url: URL): string;
  getTopRival(playerId: string): (ParkingOwner & {
    count: number; ticketCount: number; reportCount: number;
    totalFine: number; receivedFine: number; dealtFine: number; revengeCount: number;
  }) | null;
  itemPriceForPlayer(item: ShopItem, value: number): number;
  localDayKey(time: number): string;
  localWeekKey(time: number): string;
  beijingDayStartMs(time: number): number;
  beijingWeekStartMs(time: number): number;
  beijingMonthStartMs(time: number): number;
  beijingYearStartMs(time: number): number;
  modelOf(car: Pick<CarRow, 'modelId'>): CarModel;
  movement(slot: SlotRow, car: CarRow, direction: Movement['direction'], reason: string): Movement;
  nextFleetExpansion(cap: number): Expansion | null;
  ok(response: Response, data?: object): void;
  parkingIncomeAt: typeof parkingIncomeAt;
  parseUnlocked(raw: unknown): string[];
  pokedexBonusPct(count: number): number;
  purgeExpiredCars(time?: number): number;
  recordMunicipalIncome(sourceType: 'TICKET_TAX' | 'REPORT_TAX' | 'BOUNTY_TAX' | 'REPORT_FAIL_PENALTY', amount: number, actorId: string | null, refId: string | null, time: number, note?: string): void;
  pushFeed(type: string, actorId: string | null, actorName: string, targetId: string | null, targetName: string | null, text: string, time: number): void;
  pushLedger(playerId: string, type: string, amount: number, ref: string | null, time: number, counterparty?: string | null): void;
  readBody(req: Request): Promise<RequestBody>;
  recordExitCooldown(playerId: string, hostId: string, time: number): void;
  recordParkingHistory(slot: SlotRow, car: CarRow, username: string, time: number, income: number, fine: number, reason: string, skipTrim?: boolean, valetFee?: number): void;
  recordTicketFine(hostId: string, visitorId: string, fine: number, time: number): void;
  releaseCar(carId: string): void;
  renamePlayerAccount(player: Pick<PlayerRow, 'id' | 'username' | 'pinSalt'>, username: string, options: { consumeSelfQuota: boolean; time: number }): void;
  requireAdmin(req: Request, url: URL, res: Response): object | undefined;
  requireUser(req: Request, url: URL, res: Response): PlayerRow | undefined;
  seedInvites(count: number, time: number): string[];
  sendSse(event: object, playerId?: string): void;
  settle(playerIds?: ReadonlySet<string>): void;
  settleToWallet(car: CarRow, time: number): number;
  settleNightCruiseBonus(car: CarRow, slot: SlotRow | null | undefined, baseIncome: number, exitTime: number): number;
  slotMultiplier: typeof slotMultiplier;
  trimHistory(table: string, maxRows: number): void;
  uid(prefix: string): string;
}
