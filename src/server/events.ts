import {
  formatDiscountLabel, getActiveEvent, SEASONAL_EVENTS, voucherTierDef,
  type SeasonalEvent, type VoucherKind, type VoucherTier
} from '../shared/events';
import type { CarModel, GameServices, Request, Response } from './service-types';

const DISABLED_EVENTS_KEY = 'disabledSeasonalEvents';
const TIER_ORDER: Record<VoucherTier, number> = { prism: 3, gold: 2, silver: 1 };

export interface EventVoucherRow {
  id: string;
  eventId: string;
  playerId: string;
  kind: VoucherKind;
  tier: VoucherTier;
  rate: number;
  status: 'AVAILABLE' | 'USED' | 'MERGED' | 'CASHED';
  source: string;
  createdAt: number;
  usedAt: number;
  usedRef: string;
}

export interface EventVoucherView {
  id: string;
  eventId: string;
  kind: VoucherKind;
  tier: VoucherTier;
  tierName: string;
  icon: string;
  rate: number;
  label: string;
  cashoutCoins: number;
  source: string;
  createdAt: number;
}

export interface MarketDiscountInput {
  type?: string;
  voucherId?: string;
}

export function createEvents(services: Pick<GameServices,
  'LEDGER_MAX_ROWS' | 'beijingDayStartMs' | 'createCar' | 'crypto' | 'db' | 'fail' | 'fleetEconomyIndex'
  | 'localDayKey' | 'modelOf' | 'ok' | 'pushFeed' | 'pushLedger' | 'readBody' | 'requireAdmin'
  | 'requireUser' | 'sendSse' | 'trimHistory' | 'uid'
>) {
  const {
    LEDGER_MAX_ROWS, beijingDayStartMs, createCar, crypto, db, fail, fleetEconomyIndex,
    localDayKey, modelOf, ok, pushFeed, pushLedger, readBody, requireAdmin, requireUser,
    sendSse, trimHistory, uid
  } = services;

  function disabledEventIds(): string[] {
    const raw = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', DISABLED_EVENTS_KEY)?.value || '';
    return raw.split(',').map(s => s.trim()).filter(Boolean);
  }

  function activeEvent(now = Date.now()): SeasonalEvent | null {
    return getActiveEvent(now, disabledEventIds());
  }

  function eventById(eventId: string): SeasonalEvent | undefined {
    return SEASONAL_EVENTS.find(e => e.id === eventId);
  }

  function cashoutForTier(ev: SeasonalEvent | undefined, tier: VoucherTier, eValue: number): number {
    const def = voucherTierDef(ev?.marketPromo, tier);
    if (!def) return 500;
    return Math.max(def.cashoutMin, Math.round((eValue * def.cashoutMultE) / 100) * 100);
  }

  function viewVoucher(row: EventVoucherRow, ev: SeasonalEvent | undefined, eValue: number): EventVoucherView {
    const def = voucherTierDef(ev?.marketPromo, row.tier);
    return {
      id: row.id,
      eventId: row.eventId,
      kind: row.kind,
      tier: row.tier,
      tierName: def?.name || row.tier,
      icon: def?.icon || '🎟️',
      rate: row.rate,
      label: formatDiscountLabel(row.kind, row.rate),
      cashoutCoins: cashoutForTier(ev, row.tier, eValue),
      source: row.source,
      createdAt: row.createdAt
    };
  }

  function pickVoucherTier(ev: SeasonalEvent, boosted: boolean): VoucherTier {
    const tiers = ev.marketPromo?.tiers || [];
    const total = tiers.reduce((sum, t) => sum + (boosted ? t.boostedWeight : t.weight), 0);
    if (total <= 0) return 'silver';
    let r = crypto.randomInt(0, total);
    for (const t of tiers) {
      const w = boosted ? t.boostedWeight : t.weight;
      if (r < w) return t.tier;
      r -= w;
    }
    return tiers[0].tier;
  }

  function grantEventVoucher(
    playerId: string,
    eventId: string,
    opts: { kind?: VoucherKind; tier?: VoucherTier; boosted?: boolean; source: string },
    time = Date.now()
  ): EventVoucherView | null {
    const ev = eventById(eventId);
    if (!ev?.marketPromo) return null;
    const tier = opts.tier || pickVoucherTier(ev, Boolean(opts.boosted));
    const kind: VoucherKind = opts.kind || (crypto.randomInt(0, 2) === 0 ? 'buy' : 'sell');
    const def = voucherTierDef(ev.marketPromo, tier) || ev.marketPromo.tiers[0];
    const rate = kind === 'buy' ? def.buyRate : def.sellRate;
    const id = uid('vch');
    db.run(
      `INSERT INTO event_vouchers (id, eventId, playerId, kind, tier, rate, status, source, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, 'AVAILABLE', ?, ?)`,
      id, ev.id, playerId, kind, def.tier, rate, opts.source, time
    );
    const player = db.get<{ maxActiveCars?: number }>('SELECT maxActiveCars FROM players WHERE id = ?', playerId);
    const eValue = fleetEconomyIndex(playerId, player?.maxActiveCars || 2);
    return viewVoucher({
      id, eventId: ev.id, playerId, kind, tier: def.tier, rate,
      status: 'AVAILABLE', source: opts.source, createdAt: time, usedAt: 0, usedRef: ''
    }, ev, eValue);
  }

  function promoUsedCount(eventId: string, kind: VoucherKind, playerId: string): number {
    const key = `eventPromo:${eventId}:${kind}:${playerId}`;
    return Math.max(0, Number(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value || 0));
  }

  function hasDailyActivity(playerId: string, time: number): boolean {
    const dayStart = beijingDayStartMs(time);
    const dayKey = localDayKey(time);
    if (db.get('SELECT 1 FROM cars WHERE playerId = ? AND (parkedAt >= ? OR lastParkAt >= ?) LIMIT 1', playerId, dayStart, dayStart)) return true;
    if (db.get('SELECT 1 FROM parking_history WHERE visitorId = ? AND leftAt >= ? LIMIT 1', playerId, dayStart)) return true;
    if (db.get('SELECT 1 FROM reports WHERE reporterId = ? AND createdAt >= ? LIMIT 1', playerId, dayStart)) return true;
    if (db.get('SELECT 1 FROM feed_reactions WHERE playerId = ? AND createdAt >= ? LIMIT 1', playerId, dayStart)) return true;
    if (db.get('SELECT 1 FROM car_dispatches WHERE playerId = ? AND dayKey = ? LIMIT 1', playerId, dayKey)) return true;
    if (db.get(
      `SELECT 1 FROM ledger WHERE playerId = ? AND createdAt >= ?
       AND type IN ('PARK_INCOME', 'TICKET_REWARD', 'REPORT_REWARD', 'BOUNTY_REWARD', 'DISPATCH_REWARD', 'PARTY_GIFT_SEND') LIMIT 1`,
      playerId, dayStart
    )) return true;
    return false;
  }

  function consumeBuyDiscount(
    playerId: string,
    model: CarModel,
    discount: MarketDiscountInput | undefined,
    time: number
  ): { rate: number; finalPrice: number; savedCoins: number; label: string; tier?: VoucherTier; ref: string } | null {
    if (!discount || !discount.type || discount.type === 'none') return null;
    const ev = activeEvent(time);
    if (!ev?.marketPromo) {
      throw Object.assign(new Error('当前没有生效的购车优惠活动'), { status: 400 });
    }
    const promo = ev.marketPromo;
    if (discount.type === 'promo') {
      const used = promoUsedCount(ev.id, 'buy', playerId);
      if (used >= promo.buyLimit) {
        throw Object.assign(new Error('普惠购车折扣次数已用完'), { status: 409 });
      }
      db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', `eventPromo:${ev.id}:buy:${playerId}`, String(used + 1));
      const finalPrice = Math.floor(model.price * promo.buyRate);
      return {
        rate: promo.buyRate,
        finalPrice,
        savedCoins: Math.max(0, model.price - finalPrice),
        label: `普惠 ${formatDiscountLabel('buy', promo.buyRate)}`,
        ref: `promo:${ev.id}`
      };
    }
    if (discount.type === 'voucher') {
      const voucherId = String(discount.voucherId || '');
      if (!voucherId) throw Object.assign(new Error('请选择要使用的焕新券'), { status: 400 });
      const row = db.get<EventVoucherRow>(
        'SELECT * FROM event_vouchers WHERE id = ? AND playerId = ? AND eventId = ?',
        voucherId, playerId, ev.id
      );
      if (!row || row.status !== 'AVAILABLE') {
        throw Object.assign(new Error('该焕新券不存在或已使用'), { status: 409 });
      }
      if (row.kind !== 'buy') {
        throw Object.assign(new Error('该券为卖车券，不可用于购车'), { status: 400 });
      }
      const updated = db.run(
        "UPDATE event_vouchers SET status = 'USED', usedAt = ?, usedRef = ? WHERE id = ? AND status = 'AVAILABLE'",
        time, model.id, row.id
      );
      if (!updated.changes) throw Object.assign(new Error('该焕新券已被使用'), { status: 409 });
      const def = voucherTierDef(promo, row.tier);
      const finalPrice = Math.floor(model.price * row.rate);
      return {
        rate: row.rate,
        finalPrice,
        savedCoins: Math.max(0, model.price - finalPrice),
        label: `${def?.icon || '🎟️'} ${def?.name || row.tier}（${formatDiscountLabel('buy', row.rate)}）`,
        tier: row.tier,
        ref: row.id
      };
    }
    throw Object.assign(new Error('不支持的优惠类型'), { status: 400 });
  }

  function consumeSellDiscount(
    playerId: string,
    car: { id: string; createdAt: number },
    model: CarModel,
    baseRefundRate: number,
    discount: MarketDiscountInput | undefined,
    time: number
  ): { rate: number; refund: number; bonusCoins: number; label: string; tier?: VoucherTier; ref: string } | null {
    if (!discount || !discount.type || discount.type === 'none') return null;
    const ev = activeEvent(time);
    if (!ev?.marketPromo) {
      throw Object.assign(new Error('当前没有生效的卖车加成活动'), { status: 400 });
    }
    const promo = ev.marketPromo;
    if (promo.sellOldCarsOnly && car.createdAt >= ev.startAt) {
      throw Object.assign(new Error('活动期间购入的新车不可使用高价卖车优惠（仅限活动前老车置换）'), { status: 400 });
    }
    const baseRefund = Math.floor(model.price * baseRefundRate);
    if (discount.type === 'promo') {
      const used = promoUsedCount(ev.id, 'sell', playerId);
      if (used >= promo.sellLimit) {
        throw Object.assign(new Error('普惠高价卖车次数已用完'), { status: 409 });
      }
      db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', `eventPromo:${ev.id}:sell:${playerId}`, String(used + 1));
      const refund = Math.floor(model.price * promo.sellRate);
      return {
        rate: promo.sellRate,
        refund,
        bonusCoins: Math.max(0, refund - baseRefund),
        label: `普惠 ${formatDiscountLabel('sell', promo.sellRate)}`,
        ref: `promo:${ev.id}`
      };
    }
    if (discount.type === 'voucher') {
      const voucherId = String(discount.voucherId || '');
      if (!voucherId) throw Object.assign(new Error('请选择要使用的焕新券'), { status: 400 });
      const row = db.get<EventVoucherRow>(
        'SELECT * FROM event_vouchers WHERE id = ? AND playerId = ? AND eventId = ?',
        voucherId, playerId, ev.id
      );
      if (!row || row.status !== 'AVAILABLE') {
        throw Object.assign(new Error('该焕新券不存在或已使用'), { status: 409 });
      }
      if (row.kind !== 'sell') {
        throw Object.assign(new Error('该券为买车券，不可用于卖车'), { status: 400 });
      }
      const updated = db.run(
        "UPDATE event_vouchers SET status = 'USED', usedAt = ?, usedRef = ? WHERE id = ? AND status = 'AVAILABLE'",
        time, model.id, row.id
      );
      if (!updated.changes) throw Object.assign(new Error('该焕新券已被使用'), { status: 409 });
      const def = voucherTierDef(promo, row.tier);
      const refund = Math.floor(model.price * row.rate);
      return {
        rate: row.rate,
        refund,
        bonusCoins: Math.max(0, refund - baseRefund),
        label: `${def?.icon || '🎟️'} ${def?.name || row.tier}（${formatDiscountLabel('sell', row.rate)}）`,
        tier: row.tier,
        ref: row.id
      };
    }
    throw Object.assign(new Error('不支持的优惠类型'), { status: 400 });
  }

  function eventPayloadForPlayer(playerId: string, now = Date.now()) {
    const ev = activeEvent(now);
    if (!ev) return null;
    const gift = ev.loginGift;
    const claimKey = gift ? `eventGift:${ev.id}:${playerId}` : '';
    const claimed = Boolean(claimKey && db.get('SELECT 1 FROM meta WHERE key = ?', claimKey));
    const inGiftWindow = Boolean(gift && now >= gift.startAt && now <= gift.endAt);

    let marketPromoPayload = null;
    if (ev.marketPromo) {
      const promo = ev.marketPromo;
      const buyUsed = promoUsedCount(ev.id, 'buy', playerId);
      const sellUsed = promoUsedCount(ev.id, 'sell', playerId);
      const dayKey = localDayKey(now);
      const dailyClaimKey = `eventDaily:${ev.id}:${playerId}:${dayKey}`;
      const dailyClaimed = Boolean(db.get('SELECT 1 FROM meta WHERE key = ?', dailyClaimKey));
      const dailyEligible = dailyClaimed ? true : hasDailyActivity(playerId, now);
      const player = db.get<{ maxActiveCars?: number }>('SELECT maxActiveCars FROM players WHERE id = ?', playerId);
      const eValue = fleetEconomyIndex(playerId, player?.maxActiveCars || 2);
      const rows = db.all<EventVoucherRow>(
        "SELECT * FROM event_vouchers WHERE playerId = ? AND eventId = ? AND status = 'AVAILABLE' ORDER BY createdAt ASC",
        playerId, ev.id
      );
      const vouchers = rows
        .map(r => viewVoucher(r, ev, eValue))
        .sort((a, b) => (TIER_ORDER[b.tier] - TIER_ORDER[a.tier]) || a.kind.localeCompare(b.kind) || a.createdAt - b.createdAt);
      const tierCounts = { silver: 0, gold: 0, prism: 0 };
      for (const v of vouchers) tierCounts[v.tier]++;
      marketPromoPayload = {
        buyRate: promo.buyRate,
        buyLimit: promo.buyLimit,
        buyUsed,
        buyRemaining: Math.max(0, promo.buyLimit - buyUsed),
        sellRate: promo.sellRate,
        sellLimit: promo.sellLimit,
        sellUsed,
        sellRemaining: Math.max(0, promo.sellLimit - sellUsed),
        sellOldCarsOnly: promo.sellOldCarsOnly,
        eventStartAt: ev.startAt,
        mergeCount: promo.mergeCount,
        dailyTaskTitle: promo.dailyTaskTitle,
        dailyTaskDesc: promo.dailyTaskDesc,
        dailyEligible,
        dailyClaimed,
        dailyClaimable: dailyEligible && !dailyClaimed,
        vouchers,
        tierCounts
      };
    }

    return {
      id: ev.id,
      name: ev.name,
      shortBadge: ev.shortBadge,
      banner: ev.banner,
      themeClass: ev.themeClass,
      landscapeBg: ev.landscapeBg,
      portraitBg: ev.portraitBg,
      snow: ev.snow,
      fireworks: Boolean(ev.fireworks),
      startAt: ev.startAt,
      endAt: ev.endAt,
      loginGiftClaimed: claimed,
      loginGiftClaimable: inGiftWindow && !claimed,
      loginGift: gift ? {
        startAt: gift.startAt,
        endAt: gift.endAt,
        title: gift.title,
        desc: gift.desc,
        openLabel: gift.openLabel || '活动期内开放领取',
        inWindow: inGiftWindow
      } : null,
      marketPromo: marketPromoPayload
    };
  }

  function eventOverview(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, { event: eventPayloadForPlayer(player.id, Date.now()) });
  }

  async function eventClaimGift(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    const ev = activeEvent(time);
    if (!ev?.loginGift) return fail(res, 404, '当前没有可领取的节日礼包');
    const gift = ev.loginGift;
    if (time < gift.startAt) return fail(res, 400, `${gift.title}将于 ${gift.openLabel || '指定时间'} 开放领取`);
    if (time > gift.endAt) return fail(res, 400, '礼包领取时段已结束');

    const claimKey = `eventGift:${ev.id}:${player.id}`;
    const result = db.transaction(() => {
      if (db.get('SELECT 1 FROM meta WHERE key = ?', claimKey)) {
        throw Object.assign(new Error(`你已经领过「${gift.title}」了`), { status: 409 });
      }
      const eValue = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
      const giftCoins = Math.max(2000, Math.round((eValue * gift.coinMultE) / 100) * 100);
      db.run('INSERT INTO meta (key, value) VALUES (?, ?)', claimKey, String(time));
      const fresh = db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)!;
      const coins = fresh.coins + giftCoins;
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);

      let tempCarName = '';
      let tempCarHours = 0;
      let voucher: EventVoucherView | null = null;

      if (gift.tempCarModelId && gift.tempCarHours) {
        createCar(player.id, gift.tempCarModelId, time, time + gift.tempCarHours * 3600_000, 'event_gift');
        tempCarName = modelOf({ modelId: gift.tempCarModelId }).name;
        tempCarHours = gift.tempCarHours;
      }
      if (gift.voucherTier) {
        voucher = grantEventVoucher(player.id, ev.id, { tier: gift.voucherTier, source: 'login_gift' }, time);
      }

      pushLedger(player.id, 'EVENT_GIFT', giftCoins, ev.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);

      const extras: string[] = [];
      if (tempCarName) extras.push(`${tempCarHours} 小时「${tempCarName}」体验车`);
      if (voucher) extras.push(`${voucher.icon}「${voucher.tierName} · ${voucher.label}」`);
      const extraText = extras.length ? `与 ${extras.join('、')}` : '';
      pushFeed('EVENT_GIFT', player.id, player.username, null, null,
        `🎁 ${player.username} 拆开了「${gift.title}」，获赠 +${giftCoins.toLocaleString('zh-CN')} 金币${extraText}！`, time);
      return { coins, giftCoins, tempCarName, tempCarHours, voucher };
    });
    sendSse({ type: 'feed' });
    return ok(res, { ...result, event: eventPayloadForPlayer(player.id, time) });
  }

  async function eventClaimDaily(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    const ev = activeEvent(time);
    if (!ev?.marketPromo) return fail(res, 404, '当前没有进行中的焕新活跃签活动');
    const dayKey = localDayKey(time);
    const claimKey = `eventDaily:${ev.id}:${player.id}:${dayKey}`;

    let feedPushed = false;
    const voucher = db.transaction(() => {
      if (db.get('SELECT 1 FROM meta WHERE key = ?', claimKey)) {
        throw Object.assign(new Error('今日焕新活跃签已领取，明天再来！'), { status: 409 });
      }
      if (!hasDailyActivity(player.id, time)) {
        throw Object.assign(new Error('今日尚未完成互动（停车、贴条、举报、点赞或派遣任选其一即可解锁）'), { status: 400 });
      }
      db.run('INSERT INTO meta (key, value) VALUES (?, ?)', claimKey, String(time));
      const granted = grantEventVoucher(player.id, ev.id, { source: 'daily_task' }, time)!;
      if (granted.tier === 'prism') {
        pushFeed('EVENT_GIFT', player.id, player.username, null, null,
          `🧧 欧气爆棚！${player.username} 在每日焕新活跃签一发抽中 ${granted.icon}「${granted.tierName} · ${granted.label}」！`, time);
        feedPushed = true;
      }
      return granted;
    });
    if (feedPushed) sendSse({ type: 'feed' });
    return ok(res, { voucher, event: eventPayloadForPlayer(player.id, time) });
  }

  async function eventMergeVouchers(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const tier = String(b.tier || '') as VoucherTier;
    if (tier !== 'silver' && tier !== 'gold') {
      return fail(res, 400, '仅支持使用银券或金券进行 3 合 1 升级');
    }
    const time = Date.now();
    const ev = activeEvent(time);
    if (!ev?.marketPromo) return fail(res, 404, '当前没有进行中的焕新活动');
    const need = ev.marketPromo.mergeCount || 3;
    const nextTier: VoucherTier = tier === 'silver' ? 'gold' : 'prism';

    let feedPushed = false;
    const result = db.transaction(() => {
      const rows = db.all<EventVoucherRow>(
        "SELECT * FROM event_vouchers WHERE playerId = ? AND eventId = ? AND tier = ? AND status = 'AVAILABLE' ORDER BY createdAt ASC LIMIT ?",
        player.id, ev.id, tier, need
      );
      if (rows.length < need) {
        throw Object.assign(new Error(`需要 ${need} 张同档可用券才能合成升级（当前仅 ${rows.length} 张）`), { status: 400 });
      }
      const mergedIds = rows.map(r => r.id);
      for (const id of mergedIds) {
        db.run("UPDATE event_vouchers SET status = 'MERGED', usedAt = ?, usedRef = ? WHERE id = ?", time, nextTier, id);
      }
      const granted = grantEventVoucher(player.id, ev.id, { tier: nextTier, source: 'merge' }, time)!;
      if (granted.tier === 'prism') {
        pushFeed('EVENT_GIFT', player.id, player.username, null, null,
          `✨ ${player.username} 3 合 1 炼出头彩 ${granted.icon}「${granted.tierName} · ${granted.label}」！`, time);
        feedPushed = true;
      }
      return { voucher: granted, mergedIds };
    });
    if (feedPushed) sendSse({ type: 'feed' });
    return ok(res, { ...result, event: eventPayloadForPlayer(player.id, time) });
  }

  async function eventCashoutVoucher(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const voucherId = String(b.voucherId || '');
    if (!voucherId) return fail(res, 400, '请选择要折现的焕新券');
    const time = Date.now();
    const ev = activeEvent(time);
    if (!ev?.marketPromo) return fail(res, 404, '当前没有进行中的焕新活动');

    const result = db.transaction(() => {
      const row = db.get<EventVoucherRow>(
        'SELECT * FROM event_vouchers WHERE id = ? AND playerId = ? AND eventId = ?',
        voucherId, player.id, ev.id
      );
      if (!row || row.status !== 'AVAILABLE') {
        throw Object.assign(new Error('该焕新券不存在或已使用'), { status: 409 });
      }
      const eValue = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
      const cashoutCoins = cashoutForTier(ev, row.tier, eValue);
      const updated = db.run(
        "UPDATE event_vouchers SET status = 'CASHED', usedAt = ?, usedRef = 'cashout' WHERE id = ? AND status = 'AVAILABLE'",
        time, row.id
      );
      if (!updated.changes) throw Object.assign(new Error('该焕新券已被使用'), { status: 409 });
      const fresh = db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)!;
      const coins = fresh.coins + cashoutCoins;
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      pushLedger(player.id, 'EVENT_VOUCHER_CASHOUT', cashoutCoins, row.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return { coins, cashoutCoins, voucherId: row.id };
    });
    return ok(res, { ...result, event: eventPayloadForPlayer(player.id, time) });
  }

  async function adminToggleEvent(req: Request, res: Response, url: URL) {
    if (!requireAdmin(req, url, res)) return;
    const b = await readBody(req);
    const eventId = String(b.eventId || '');
    const enabled = Boolean(b.enabled);
    if (!SEASONAL_EVENTS.some(e => e.id === eventId)) return fail(res, 400, '活动不存在');
    const set = new Set(disabledEventIds());
    if (enabled) set.delete(eventId);
    else set.add(eventId);
    db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', DISABLED_EVENTS_KEY, [...set].join(','));
    sendSse({ type: 'refresh' });
    return ok(res, { eventId, enabled, disabled: [...set] });
  }

  return {
    activeEvent,
    grantEventVoucher,
    consumeBuyDiscount,
    consumeSellDiscount,
    eventPayloadForPlayer,
    eventOverview,
    eventClaimGift,
    eventClaimDaily,
    eventMergeVouchers,
    eventCashoutVoucher,
    adminToggleEvent
  };
}
