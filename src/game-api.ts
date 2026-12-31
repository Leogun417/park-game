import type { enforcementQuote } from './shared/economy.js';
import type { MovementEvent } from './shared/movement.js';
import type { CarModel, FleetExpansion, FleetPlayer, OwnedCar } from './garage.js';
import type { ShopState } from './item-shop.js';
import type { LedgerEntry, LedgerSummary } from './ledger.js';
import type { ParkingHistoryEntry } from './parking-history.js';
import type { SceneSlot } from './parking-scene.js';

export interface GamePlayer extends FleetPlayer {
  id: string;
  username: string;
  nickname: string;
  parkName: string;
  usernameChanged: number;
  canChangeUsername: boolean;
  dailyTicketCount: number;
  dailyTicketLimit: number;
  escortActive?: boolean;
  escortExpiresAt?: number;
  hasValetVoucher?: boolean;
  valetVoucherExpiresAt?: number;
  friendlyBadgeActive?: boolean;
  friendlyBadgeUntil?: number;
  wxBound?: boolean;
  wxNotifyOff?: string[];
}

export interface GameCar extends OwnedCar {
  playerId: string;
  ownerNickname: string;
  accruedCoin: number;
  boostBps: number;
  createdAt: number;
  parkingId: string | null;
  parkedSlotId: string | null;
  parkedAtOwnerId?: string | null;
  parkedAtOwner: string;
  parkedAtParkName: string;
  slotIndex: number | null;
  lastSlotId: string | null;
  lastParkAt: number;
  activeShield?: { expiresAt: number } | null;
}

export type TicketPenalty = ReturnType<typeof enforcementQuote>;

export interface GameSlot extends SceneSlot {
  ownerDisplayParkName: string;
  ownerPokedexTitle: string;
  ownerPokedexCount: number;
  car: (Pick<GameCar, 'id' | 'valetAt' | 'parkingId' | 'playerId' | 'ownerNickname' | 'model' | 'accruedCoin' | 'factor' | 'parkedAt' | 'settledMinutes'> &
    Partial<Pick<GameCar, 'expiresAt' | 'boostBps' | 'driftUntil' | 'hiddenUntil' | 'activeShield' | 'valetMode' | 'valetFree' | 'valetDiscount'>> &
    Pick<NonNullable<SceneSlot['car']>, 'myEffect'> & { ticketPenalty?: TicketPenalty }) | null;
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

interface PoolSummary {
  opening: number;
  added: number;
  released: number;
  subsidy: number;
  paid: number;
  closing: number;
}

interface RankedReporter {
  id: string;
  username: string;
  nickname: string;
  rank: number;
  reports: number;
  totalFine: number;
  totalCredit?: number;
  reward?: number;
}

interface RankedVictim {
  id: string;
  username: string;
  nickname: string;
  rank: number;
  tickets: number;
  reportCount: number;
  totalFine: number;
}

interface List<T> { list: T[] }

export interface DisputeStat { count: number; fine: number }
export interface DisputeRow {
  id: string;
  username: string;
  parkName: string;
  /** 我贴TA：TA 停在我车位被我贴条的累计次数与罚金总额 */
  myTickets: DisputeStat;
  /** TA贴我：我的车停在 TA 车位被贴条的累计次数与罚金总额 */
  theirTickets: DisputeStat;
  /** 我举报TA：我成功举报 TA 车辆的累计次数与 TA 实扣罚金总额 */
  myReports: DisputeStat;
  /** TA举报我：TA 成功举报我车辆的累计次数与我实扣罚金总额 */
  theirReports: DisputeStat;
  /** 最近一次双方任一冲突事件的时间戳（无冲突为 0） */
  lastAt: number;
  /** 四向罚金合计，用于列表排序（客户端可复算） */
  total: number;
}

export interface TicketRule {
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
  reportCooldownMinutes?: number;
  reportFailCooldownMinutes?: number;
  reportSuccessMinRate?: number;
  reportBigFishBonusStart?: number;
  reportBigFishBonusMax?: number;
  bountyMinMinutes?: number;
  bountyEarlyRate?: number;
  bountyInformantRate?: number;
}

export interface Release {
  version: string;
  /** 同一版本号的第几次发布。>1 时会让已读过旧文案的玩家重新看到公告。 */
  revision?: number;
  date?: string;
  /** 标记为大版本 / 重要活动公告；在 pinUntil 有效期内会优先展示并独立记录已读。 */
  featured?: boolean;
  /** 置顶有效期截止时间（ISO 字符串，含时区，如 '2026-12-25T23:59:59+08:00'）。过期后自动退回往期记录。 */
  pinUntil?: string;
  /** 置顶 Tab 与常驻胶囊上的简短标签，如 '🎄 圣诞狂欢局'。 */
  featuredLabel?: string;
  title: string;
  subtitle?: string;
  /** 公告顶部的一行提示，例如「本次仅修订文案」。 */
  notice?: string;
  sections: { heading: string; items: string[]; details?: { title: string; items: string[] }[] }[];
  details?: { title: string; items: string[] }[];
}

type Message = { id: string; fromId: string; from: string; text: string; createdAt: number };
type BriefingFine = { counterpartyNickname: string | null; amount: number; createdAt: number };
type Login = { token: string; player: GamePlayer };
export interface AdminOverview {
  invites: { code: string; usedBy: string | null }[];
  players: { id: string; nickname: string; status?: string; coins: number; carCount: number; tempCarCount: number; tempCarMaxExpiresAt: number; usedSlots: number }[];
  models: CarModel[];
  maxPerModel: number;
  events?: { id: string; name: string; banner: string; startAt: number; endAt: number; enabled: boolean; activeNow: boolean }[];
}

export interface DispatchEntry {
  id: string;
  carId: string;
  modelId: string;
  modelName: string;
  missionId: string;
  missionName: string;
  missionIcon: string;
  status: 'ACTIVE' | 'CLAIMED' | 'CANCELLED';
  startedAt: number;
  endsAt: number;
  claimedAt: number;
  ready: boolean;
  remainingMs: number;
  expectedCoins: number;
  bonusChance: number;
  bonusLabel: string;
  rewardCoins: number;
  rewardSummary: string;
}

export interface EventVoucherItem {
  id: string;
  eventId: string;
  kind: 'buy' | 'sell';
  tier: 'silver' | 'gold' | 'prism';
  tierName: string;
  icon: string;
  rate: number;
  label: string;
  cashoutCoins: number;
  source: string;
  createdAt: number;
}

export interface ActiveEventMarketPromo {
  buyRate: number;
  buyLimit: number;
  buyUsed: number;
  buyRemaining: number;
  sellRate: number;
  sellLimit: number;
  sellUsed: number;
  sellRemaining: number;
  sellOldCarsOnly: boolean;
  eventStartAt: number;
  mergeCount: number;
  dailyTaskTitle: string;
  dailyTaskDesc: string;
  dailyEligible: boolean;
  dailyClaimed: boolean;
  dailyClaimable: boolean;
  vouchers: EventVoucherItem[];
  tierCounts: { silver: number; gold: number; prism: number };
}

export interface ActiveEventPayload {
  id: string;
  name: string;
  shortBadge: string;
  banner: string;
  themeClass: string;
  landscapeBg: string;
  portraitBg: string;
  snow: boolean;
  fireworks?: boolean;
  startAt: number;
  endAt: number;
  loginGiftClaimed: boolean;
  loginGiftClaimable: boolean;
  loginGift: {
    startAt: number;
    endAt: number;
    title: string;
    desc: string;
    openLabel?: string;
    inWindow: boolean;
  } | null;
  marketPromo?: ActiveEventMarketPromo | null;
}

export interface DispatchState {
  dailyLimit: number;
  usedToday: number;
  remainingToday: number;
  maxConcurrent: number;
  activeCount: number;
  claimableCount: number;
  tier?: {
    level: number;
    title: string;
    maxConcurrent: number;
    dailyLimit: number;
    distinctModels: number;
    distinctTiers: number;
    highestTier: number;
    next: {
      level: number;
      title: string;
      minModels: number;
      minTiers: number;
      minHighestTier: number;
      maxConcurrent: number;
      dailyLimit: number;
    } | null;
  };
  dispatchedCarIdsToday?: string[];
  usedTodayByMission?: Record<string, number>;
  activeByMission?: Record<string, number>;
  active: DispatchEntry[];
  history: DispatchEntry[];
  missions?: readonly {
    id: string; icon: string; name: string; tagline: string; flavor: string;
    minTier: number; durationMinutes: number; goldRatio: number;
    bonusBaseChance: number; bonusPerExtraTier: number; bonusMaxChance: number; bonusLabel: string;
    dailyLimit: number; maxConcurrent: number;
  }[];
}

export interface ApiResponses {
  '/api/auth/login': Login;
  '/api/auth/register': Login;
  '/api/auth/setup-pin': Login;
  '/api/admin/login': { token: string };
  '/api/admin/overview': AdminOverview;
  '/api/admin/invites': { codes: string[] };
  '/api/admin/players/batch': { count: number; giftedCount?: number; renewedCount?: number; expiresAt?: number; modelName?: string; oldUsername?: string; username?: string };
  '/api/announcement': {
    latest: Release | null;
    featured: Release | null;
    history: Release[];
    seenVersion: string;
    featuredSeenVersion: string;
    latestShouldShow: boolean;
    featuredShouldShow: boolean;
    shouldShow: boolean;
    initialTab: 'featured' | 'latest';
  };
  '/api/briefing': {
    hasUpdates: boolean;
    tickets: BriefingFine[];
    reports: BriefingFine[];
    rewards: { amount: number; createdAt: number }[];
    parkedOnMe: { carOwnerId: string; carOwnerNickname: string; slotIndex: number; modelName: string }[];
    fullCars: { hostId: string; hostNickname: string; modelName: string; accruedCoin: number }[];
    messages: Message[];
  };
  '/api/me/username': { player: GamePlayer };
  '/api/me/park-name': { player: GamePlayer };
  '/api/me/wechat-bind-code': { code: string; expiresAt: number };
  '/api/me/wechat-unbind': { ok: true };
  '/api/me/wechat-prefs': { ok: true; off: string[] };
  '/api/admin/wx-templates': { ok: boolean; types?: string[]; templates?: Record<string, string>;
    credentials?: { callbackToken: string; appId: string; appSecret: string; gameUrl: string } };
  '/api/admin/wx-qrcode': { ok: boolean; url: string };
  '/api/admin/events/toggle': { eventId: string; enabled: boolean; disabled: string[] };
  '/api/me': {
    player: GamePlayer;
    topRival: (ParkOwner & {
      count: number; ticketCount?: number; reportCount?: number;
      totalFine: number; receivedFine?: number; dealtFine?: number; revengeCount?: number;
    }) | null;
    activeEvent?: ActiveEventPayload | null;
    friendlyLot?: { dayKey: string; eligibleCount: number; rewardCoins: number; claimed: boolean; claimable: boolean } | null;
  };
  '/api/bootstrap': {
    account: ApiResponses['/api/me'];
    fleet: ApiResponses['/api/cars'];
    lots: ApiResponses['/api/slots'];
    feed?: ApiResponses['/api/feed'];
    messages?: ApiResponses['/api/messages'];
    shop?: ApiResponses['/api/shop'];
  };
  '/api/cars': {
    cars: GameCar[];
    models: CarModel[];
    specialModels?: CarModel[];
    baseRate: number;
    maxPerModel: number;
    sellRefundRate: number;
    slot3Price: number;
    dispatch?: DispatchState | null;
  };
  '/api/slots': {
    slots: GameSlot[];
    ownerCars?: Record<string, GameCar[]>;
    ticketedMeIds?: string[];
    reportedMeIds?: string[];
    hotspots: ParkOwner[];
    lotCooldowns: Record<string, number>;
    reportCooldownUntil?: number;
    ticketRule: TicketRule;
  };
  '/api/leaderboard': {
    cash: RankedPlayer[];
    asset: RankedPlayer[];
    todayReports: RankedReporter[];
    reportsAll: RankedReporter[];
    victims: RankedVictim[];
    victimsAll: RankedVictim[];
    todayPool: number;
    todayPoolSummary: PoolSummary;
    myReportsToday: number;
    reportDailyLimit: number | null;
  };
  '/api/ledger': List<LedgerEntry> & {
    total?: number;
    truncated?: boolean;
    summary?: LedgerSummary | null;
  };
  '/api/disputes': List<DisputeRow>;
  '/api/messages': List<Message>;
  '/api/feed': List<{
    id: string; type: string; actorId: string | null; actorNickname: string;
    targetId: string | null; targetNickname: string | null; text: string; createdAt: number; pinned: boolean;
    reactionTargetId?: string | null;
    reactions?: { counts: Record<string, number>; total: number; myReaction: string | null; recentActors: string[] };
  }> & {
    hasMore?: boolean;
    nextBefore?: number;
    nextBeforeId?: string;
  };
  '/api/feed/react': { reaction: string; actorReward: number; targetReward: number; coins: number };
  '/api/friendly/claim': { dayKey: string; eligibleCount: number; rewardCoins: number; friendlyBadgeUntil: number; coins: number };
  '/api/parking-history': List<ParkingHistoryEntry>;
  '/api/shop': ShopState;
  '/api/park': { valetAt: number; parkingId: string; self: boolean; isPublic?: boolean; isHotspot: boolean; isPrime: boolean; factor: number; income: number; outEvent?: MovementEvent<CarModel>; event: MovementEvent<CarModel> };
  '/api/unpark': { income: number; event: MovementEvent<CarModel> };
  '/api/unpark-all': { count: number; income: number; events: MovementEvent<CarModel>[] };
  '/api/report': {
    driftUntil?: number;
    drifted?: boolean;
    nightStealth?: boolean;
    driftCharmTriggered?: boolean;
    failed?: boolean;
    waiverApplied?: boolean;
    baseFailureFine?: number;
    failureFine?: number;
    compensation?: number;
    poolDeposit?: number;
    failTier?: number;
    failMultiplier?: number;
    failCooldownMinutes?: number;
    creditPenalty?: number;
    dailyEarlyFailCount?: number;
    hiddenUntil?: number;
    message?: string;
    successRate?: number;
    shielded: boolean;
    shieldActive?: boolean;
    shieldExpiresAt?: number;
    consolation?: number;
    fine: number;
    instantReward?: number;
    instantRewardRate?: number;
    fineRate?: number;
    creditMultiplier?: number;
    poolCredit?: number;
    todayCount: number;
    reportCooldownUntil?: number;
    nightRelocated?: boolean;
    relocateHostName?: string;
    relocateSlotIndex?: number;
    relocateEvent?: MovementEvent<CarModel>;
    event?: MovementEvent<CarModel>;
  };
  '/api/ticket': {
    shielded: boolean;
    shieldActive?: boolean;
    shieldExpiresAt?: number;
    consolation?: number;
    isRevenge?: boolean;
    insured?: boolean;
    fine: number;
    hostReward: number;
    dailyTicketCount: number;
    dailyTicketLimit: number;
    nightRelocated?: boolean;
    relocateHostName?: string;
    relocateSlotIndex?: number;
    relocateEvent?: MovementEvent<CarModel>;
    event?: MovementEvent<CarModel>;
  };
  '/api/items/use': {
    shielded?: boolean;
    shieldActive?: boolean;
    shieldExpiresAt?: number;
    consolation?: number;
    informantFee?: number;
    poolCredit?: number;
    fine?: number;
    coffeeActive?: boolean;
    reportCooldownUntil?: number;
    rewardedCount?: number;
    totalPaid?: number;
    hostUsername?: string;
    event?: MovementEvent<CarModel>;
  };
  '/api/slots/unlock': { fee: number; coins: number };
  '/api/cars/buy': { coins: number; paidPrice?: number; savedCoins?: number; discountLabel?: string };
  '/api/cars/sell': { coins: number; refund: number; bonusCoins?: number; modelName: string; discountLabel?: string };
  '/api/cars/abandon-temp': { coins: number; refund: number; modelName: string };
  '/api/event': { event: ActiveEventPayload | null };
  '/api/event/claim-gift': { coins: number; giftCoins: number; tempCarName: string; tempCarHours: number; voucher?: EventVoucherItem | null; event: ActiveEventPayload | null };
  '/api/event/claim-daily': { voucher: EventVoucherItem; event: ActiveEventPayload | null };
  '/api/event/vouchers/merge': { voucher: EventVoucherItem; mergedIds: string[]; event: ActiveEventPayload | null };
  '/api/event/vouchers/cashout': { coins: number; cashoutCoins: number; voucherId: string; event: ActiveEventPayload | null };
  '/api/pokedex/claim': { coins: number; reward: number; claimedCounts: number[]; pokedexClaimed: number[]; highestTitle: string; bonusPct: number };
  '/api/dispatch': DispatchState;
  '/api/dispatch/start': { dispatch: { id: string; modelName: string; missionName: string; endsAt: number; expectedCoins: number }; state: DispatchState };
  '/api/dispatch/claim': { coins: number; rewardCoins: number; bonusType: string; bonusName: string; summary: string; missionName: string; modelName: string; state: DispatchState };
  '/api/dispatch/cancel': { state: DispatchState };
  '/api/me/expand-fleet': { coins: number; maxActiveCars: number; nextExpansion: FleetExpansion | null };
  '/api/shop/claim': { itemName: string };
  '/api/shop/buy': { coins: number; price: number; qty: number; itemName: string };
}

export interface CoreSnapshot {
  account: ApiResponses['/api/me'];
  fleet: ApiResponses['/api/cars'];
  lots: ApiResponses['/api/slots'];
}

export interface GameSnapshot extends CoreSnapshot {
  rank?: ApiResponses['/api/leaderboard'];
  ledger?: ApiResponses['/api/ledger'];
  messages: ApiResponses['/api/messages'];
  feed: ApiResponses['/api/feed'];
  history?: ApiResponses['/api/parking-history'];
  shop: ApiResponses['/api/shop'];
}

interface RequestOptions { method?: string; body?: object }

let initialBuild: string | null = null;
let updateNotified = false;
let updateHandler: (() => void) | null = null;
let actionNonce = '';
let pendingChallenge: Promise<boolean> | null = null;

export function onAppUpdate(handler: () => void): void {
  updateHandler = handler;
  if (updateNotified) handler();
}

interface SecurityChallenge {
  id: string;
  question: string;
  expiresAt: number;
}

function promptSecurityChallenge(challenge: SecurityChallenge, verify: (id: string, answer: string) => Promise<void>): Promise<boolean> {
  if (pendingChallenge) return pendingChallenge;
  pendingChallenge = new Promise<boolean>((resolve) => {
    if (typeof document === 'undefined') {
      resolve(false);
      return;
    }
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.62);display:flex;align-items:center;justify-content:center;padding:16px;';
    overlay.innerHTML =
      '<div style="background:#fff;color:#0f172a;border-radius:14px;padding:18px 20px;max-width:320px;width:100%;box-shadow:0 16px 40px rgba(0,0,0,.28);">' +
      '<div style="font-weight:700;font-size:16px;margin-bottom:6px">安全验证</div>' +
      '<div style="font-size:13px;color:#475569;margin-bottom:12px">检测到操作频率异常，请输入下方算式结果以继续：</div>' +
      '<div style="font-size:22px;font-weight:700;text-align:center;letter-spacing:1px;padding:10px;background:#f1f5f9;border-radius:10px;margin-bottom:12px">' +
      challenge.question.replace(/[<>&"]/g, '') + '</div>' +
      '<form id="sec-chl-form">' +
      '<input id="sec-chl-input" type="number" inputmode="numeric" required placeholder="输入计算结果" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:16px;margin-bottom:8px">' +
      '<div id="sec-chl-err" style="font-size:12px;color:#dc2626;min-height:18px;margin-bottom:8px"></div>' +
      '<div style="display:flex;gap:8px;justify-content:flex-end">' +
      '<button type="button" id="sec-chl-cancel" class="btn">取消</button>' +
      '<button type="submit" id="sec-chl-ok" class="btn primary">验证</button>' +
      '</div></form></div>';
    document.body.appendChild(overlay);
    const input = overlay.querySelector<HTMLInputElement>('#sec-chl-input')!;
    const errEl = overlay.querySelector<HTMLElement>('#sec-chl-err')!;
    const okBtn = overlay.querySelector<HTMLButtonElement>('#sec-chl-ok')!;
    const cleanup = (passed: boolean) => {
      overlay.remove();
      resolve(passed);
    };
    overlay.querySelector<HTMLButtonElement>('#sec-chl-cancel')!.onclick = () => cleanup(false);
    overlay.querySelector<HTMLFormElement>('#sec-chl-form')!.onsubmit = async (ev) => {
      ev.preventDefault();
      errEl.textContent = '';
      okBtn.disabled = true;
      try {
        await verify(challenge.id, input.value.trim());
        cleanup(true);
      } catch (e) {
        okBtn.disabled = false;
        errEl.textContent = e instanceof Error ? e.message : '验证失败';
        input.focus();
      }
    };
    input.focus();
  }).finally(() => { pendingChallenge = null; });
  return pendingChallenge;
}

export function createGameApi(
  getTokens: () => { token: string; adminToken: string },
  getExtraTabs?: () => { rank: boolean; ledger: boolean; history: boolean }
) {
  function request<Path extends keyof ApiResponses>(path: Path, options?: RequestOptions): Promise<ApiResponses[Path]>;
  function request(path: string, options?: RequestOptions): Promise<unknown>;
  function request(path: string, options: RequestOptions = {}): Promise<unknown> {
    return sendRequest(path, options, 0);
  }
  async function sendRequest(path: string, options: RequestOptions = {}, _attempt = 0): Promise<unknown> {
    const method = options.method || 'GET';
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const { token, adminToken } = getTokens();
    const useAdmin = path.startsWith('/api/admin/') && path !== '/api/admin/login';
    const credential = useAdmin ? adminToken : token;
    if (credential) headers.set('Authorization', 'Bearer ' + credential);
    if (!useAdmin && method === 'POST' && actionNonce && !path.startsWith('/api/auth/')) {
      headers.set('X-Action-Nonce', actionNonce);
    }
    const response = await fetch(path, {
      method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    const nextNonce = response.headers?.get?.('X-Action-Nonce');
    if (nextNonce) actionNonce = nextNonce;
    const build = response.headers?.get?.('X-App-Build');
    if (build) {
      if (initialBuild === null) initialBuild = build;
      else if (build !== initialBuild && !updateNotified) {
        updateNotified = true;
        updateHandler?.();
      }
    }
    let data: unknown = {};
    try { data = await response.json(); } catch { /* Some responses have no body. */ }
    if (!response.ok) {
      const rec = data && typeof data === 'object' ? data as Record<string, unknown> : null;
      if (response.status === 403 && rec?.code === 'NONCE_EXPIRED' && !useAdmin && _attempt === 0 && path !== '/api/me') {
        await sendRequest('/api/me', {}, 1);
        return sendRequest(path, options, 1);
      }
      if (response.status === 428 && rec?.code === 'CHALLENGE_REQUIRED' && rec.challenge && _attempt === 0) {
        const ch = rec.challenge as SecurityChallenge;
        const passed = await promptSecurityChallenge(ch, async (challengeId, answer) => {
          await sendRequest('/api/security/verify', { method: 'POST', body: { challengeId, answer } }, 1);
        });
        if (passed) return sendRequest(path, options, 1);
      }
      const message = rec && typeof rec.error === 'string'
        ? rec.error : '请求失败 ' + response.status;
      throw new Error(message);
    }
    return data;
  }

  async function readCore(): Promise<CoreSnapshot> {
    const d = await request('/api/bootstrap?scope=core') as ApiResponses['/api/bootstrap'];
    return { account: d.account, fleet: d.fleet, lots: d.lots };
  }

  async function readAll(): Promise<GameSnapshot> {
    const extra = getExtraTabs?.() || { rank: false, ledger: false, history: false };
    const [boot, rank, history] = await Promise.all([
      request('/api/bootstrap'),
      extra.rank ? request('/api/leaderboard') : Promise.resolve(undefined),
      extra.history ? request('/api/parking-history') : Promise.resolve(undefined)
    ]);
    return {
      account: boot.account,
      fleet: boot.fleet,
      lots: boot.lots,
      feed: boot.feed || { list: [] },
      messages: boot.messages || { list: [] },
      shop: boot.shop || { economyIndex: 16000, coneUnlockFee: 800, items: [] },
      rank, ledger: undefined, history
    };
  }

  return { request, readCore, readAll };
}
