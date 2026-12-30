import {
  CAP_MINUTES, OVERTIME_CAP_MINUTES, SAFE_PARK_MINUTES, PRIME_SLOT_INDEX, PRIME_SLOT_MULTIPLIER, HOTSPOT_MULTIPLIER,
  TICKET_DAILY_FULL_LIMIT, TICKET_HOST_SHARE, TICKET_EXTRA_SHARE, slotMultiplier, parkingIncomeAt
} from '../shared/economy';
import { MODELS, nextFleetExpansion, fleetLicenseAssetValue, modelOf, pokedexBonusPct } from './catalog';
import { beijingDayStartMs, beijingWeekStartMs, beijingMonthStartMs, beijingYearStartMs, carView, carsWithContext, displayParkName, localDayKey, localWeekKey } from './vehicle-views';
import { createParkingRecords } from './parking-records';
import { createVehicleSettlement } from './vehicle-settlement';
import { createFleet } from './fleet';
import { createDispatch } from './dispatch';
import { createEvents } from './events';
import { createShop, SHOP_ITEMS, ITEM_MAP } from './shop';
import { createItemEffects } from './item-effects';
import { createParkingViews } from './parking-views';
import { createCommunity } from './community';
import { createAccounts } from './accounts';
import { createPlayerAdmin } from './player-admin';
import { createInactiveArchive } from './inactive-archive';
import { createPublicLots } from './public-lots';
import { createNotices } from './notices';
import { createParkingActions } from './parking';
import { createWechatChannel } from './wechat';
import { createAntiBot } from './anti-bot';
import { PUBLIC_LOT_STATUS_CLOSED, PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_OPEN } from '../shared/public-lots';
import * as rules from './rules';
import type { GameServices } from './service-types';

type Infrastructure = Pick<GameServices,
  'db' | 'crypto' | 'uid' | 'ok' | 'fail' | 'readBody' | 'getToken' | 'requireUser' |
  'requireAdmin' | 'closeStream' | 'streams' | 'sendSse' | 'RELEASES' |
  'wxCallbackToken' | 'wxAppId' | 'wxAppSecret' | 'wxTemplateId' | 'wxTemplateMap' | 'wxGameUrl'
>;

export function createGameServices(infra: Infrastructure, adminPin: string | undefined) {
  const { db, crypto } = infra;
  const records = createParkingRecords(infra);
  const base = {
    ...infra, ...rules, ...records, MODELS, nextFleetExpansion, fleetLicenseAssetValue, modelOf,
    pokedexBonusPct, carView, carsWithContext, displayParkName, localDayKey, localWeekKey, beijingDayStartMs, beijingWeekStartMs, beijingMonthStartMs, beijingYearStartMs,
    CAP_MINUTES, OVERTIME_CAP_MINUTES, SAFE_PARK_MINUTES, PRIME_SLOT_INDEX, PRIME_SLOT_MULTIPLIER,
    HOTSPOT_MULTIPLIER, TICKET_DAILY_FULL_LIMIT, TICKET_HOST_SHARE, TICKET_EXTRA_SHARE,
    slotMultiplier, parkingIncomeAt, SHOP_ITEMS, ITEM_MAP
  };

  // 微信测试号通道：pushFeed 是全部社交事件（贴条/举报/护盾/分红/周报等）的统一出口，
  // 写库与 SSE 之后把定向事件转给已绑定玩家私信提醒；通知队列纯内存、事务外异步发送，绝不阻塞玩法。
  const wechat = createWechatChannel({
    callbackToken: infra.wxCallbackToken, appid: infra.wxAppId, secret: infra.wxAppSecret,
    templateId: infra.wxTemplateId, templateMap: infra.wxTemplateMap, gameUrl: infra.wxGameUrl,
    db, requireUser: infra.requireUser, requireAdmin: infra.requireAdmin, ok: infra.ok, fail: infra.fail, readBody: infra.readBody,
    makeCode: () => crypto.randomBytes(4).toString('hex').toUpperCase(),
    sha1: value => crypto.createHash('sha1').update(value).digest('hex'),
    log: (...args: unknown[]) => console.error(...args)
  });
  const recordsPushFeed = records.pushFeed.bind(records);
  base.pushFeed = (type: string, actorId: string | null, actorName: string, targetId: string | null,
    targetName: string | null, text: string, time: number) => {
    recordsPushFeed(type, actorId, actorName, targetId, targetName, text, time);
    const dispatchWechat = () => wechat.onFeedEvent({ type, actorId, targetId, text, time });
    if (db.onAfterCommit) db.onAfterCommit(dispatchWechat);
    else dispatchWechat();
  };

  let viewsRef: ReturnType<typeof createParkingViews> | null = null;
  const publicLots = createPublicLots(base);
  const shop = createShop(base);
  const vehicles = createVehicleSettlement({
    ...base, ...shop,
    isHotspotHost: (playerId, time) => Boolean(viewsRef?.getDailyHotspots(time).some(host => host.id === playerId)),
    getHotspotIds: (time) => new Set((viewsRef?.getDailyHotspots(time) || []).map(host => host.id)),
    syncPublicLots: publicLots.syncPublicLots
  });
  let dispatchRef: ReturnType<typeof createDispatch> | null = null;
  let eventsRef: ReturnType<typeof createEvents> | null = null;
  const fleet = createFleet({
    ...base, ...vehicles,
    getDispatchState: (playerId, time) => dispatchRef?.getDispatchState(playerId, time),
    syncPublicLots: publicLots.syncPublicLots,
    bumpEconomyIndexUp: shop.bumpEconomyIndexUp,
    consumeBuyDiscount: (playerId, model, discount, time) => eventsRef?.consumeBuyDiscount(playerId, model, discount, time) || null,
    consumeSellDiscount: (playerId, car, model, baseRefundRate, discount, time) =>
      eventsRef?.consumeSellDiscount(playerId, car, model, baseRefundRate, discount, time) || null
  });
  const events = createEvents({ ...base, ...fleet, ...shop });
  eventsRef = events;
  const antiBot = createAntiBot({ db, crypto, uid: infra.uid, streams: infra.streams });
  const dispatch = createDispatch({
    ...base, ...vehicles, ...fleet, ...shop,
    activeEvent: events.activeEvent,
    grantEventVoucher: events.grantEventVoucher,
    onFastDispatchClaim: antiBot.recordSuperhumanDispatchClaim
  });
  dispatchRef = dispatch;
  const items = createItemEffects({ ...base, ...vehicles, ...shop, syncPublicLots: publicLots.syncPublicLots });
  const community = createCommunity({ ...base, ...vehicles, ...shop });
  const views = createParkingViews({
    ...base, ...vehicles, ...shop,
    dividendEstimate: community.dividendEstimate,
    hasActiveEscort: items.hasActiveEscort,
    getPublicLotSummary: publicLots.getPublicLotSummary
  });
  viewsRef = views;
  const accounts = createAccounts({
    ...base, ...fleet, purgeExpiredCars: vehicles.purgeExpiredCars, getTopRival: views.getTopRival,
    getAdminPin: () => startup.pin, eventPayloadForPlayer: events.eventPayloadForPlayer,
    friendlyLotStatus: community.friendlyLotStatus,
    syncPublicLots: publicLots.syncPublicLots,
    maxSessionsPerUser: antiBot.MAX_SESSIONS_PER_USER,
    onAuthSuccess: antiBot.recordLogin
  });
  const admin = createPlayerAdmin({
    ...base, ...vehicles, ...fleet, ...views, ...accounts,
    syncPublicLots: publicLots.syncPublicLots,
    getPublicLotSummary: publicLots.getPublicLotSummary
  });
  const inactiveArchive = createInactiveArchive({
    ...base, ...vehicles,
    isHotspotHost: (playerId, time) => views.getDailyHotspots(time).some(host => host.id === playerId),
    syncPublicLots: publicLots.syncPublicLots
  });
  const notices = createNotices(base);
  const { seedInvites } = accounts;

  const startup = db.transaction(() => {
    const time = Date.now();
    const empty = !db.get(
      'SELECT 1 FROM players WHERE status NOT IN (?, ?, ?) LIMIT 1',
      PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_CLOSED
    );
    const activeInvite = db.get('SELECT 1 FROM invites WHERE usedBy IS NULL AND expiresAt > ? LIMIT 1', time);
    const codes = empty && !activeInvite ? seedInvites(8, time) : [];
    const previousPinHash = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'adminPinHash'")?.value;
    const previousPin = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'adminPin'")?.value;
    const generatedPin = !adminPin && !previousPinHash && !previousPin ? crypto.randomBytes(9).toString('base64url') : null;
    let storedPin = previousPinHash || previousPin || '';
    if (generatedPin) {
      const pinSalt = crypto.randomBytes(16).toString('hex');
      storedPin = 'scrypt:' + pinSalt + ':' + crypto.scryptSync(generatedPin, pinSalt, 32).toString('hex');
      db.run("INSERT INTO meta VALUES ('adminPinHash', ?)", storedPin);
    }
    return { codes, generatedPin, pin: adminPin || storedPin };
  });

  const parking = createParkingActions({
    ...base, ...vehicles, ...items, ...shop, getTopRival: views.getTopRival,
    randomInt: (min, max) => crypto.randomInt(min, max),
    limits: {
      parkCooldownMs: rules.PARK_COOLDOWN,
      ticketCooldownMs: rules.TICKET_COOLDOWN,
      ledgerMaxRows: rules.LEDGER_MAX_ROWS,
      messagesMaxRows: rules.MESSAGES_MAX_ROWS,
      historyMaxRows: rules.HISTORY_MAX_ROWS,
      reportMinParkedMs: rules.REPORT_MIN_PARKED,
      reportBigFishMs: rules.REPORT_BIG_FISH_MS,
      reportCooldownMs: rules.REPORT_COOLDOWN_MS,
      reportFailCooldownMs: rules.REPORT_FAIL_COOLDOWN_MS,
      reportEarlyFineRate: rules.REPORT_EARLY_FINE_RATE,
      reportStreakMilestone: rules.REPORT_STREAK_MILESTONE,
      bigFineFeedThreshold: rules.BIG_FINE_FEED_THRESHOLD
    },
    playerPokedexBonus: unlocked => pokedexBonusPct(fleet.parseUnlocked(unlocked).length),
    isHotspotHost: (playerId, time) => views.getDailyHotspots(time).some(host => host.id === playerId),
    getHotspotIds: (time) => new Set(views.getDailyHotspots(time).map(host => host.id)),
    syncPublicLots: publicLots.syncPublicLots,
    onFastEvictRepark: antiBot.recordSuperhumanEvictRepark
  });

  return { vehicles, fleet, dispatch, events, shop, items, views, community, accounts, admin, inactiveArchive, publicLots, notices, parking, startup, wechat, antiBot };
}
