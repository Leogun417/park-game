import { getActiveEvent, SEASONAL_EVENTS } from '../shared/events';
import type { GameServices, Request, Response } from './service-types';

const DISABLED_EVENTS_KEY = 'disabledSeasonalEvents';

export function createEvents(services: Pick<GameServices,
  'LEDGER_MAX_ROWS' | 'createCar' | 'db' | 'fail' | 'fleetEconomyIndex' | 'modelOf'
  | 'ok' | 'pushFeed' | 'pushLedger' | 'readBody' | 'requireAdmin' | 'requireUser' | 'sendSse' | 'trimHistory'
>) {
  const {
    LEDGER_MAX_ROWS, createCar, db, fail, fleetEconomyIndex, modelOf, ok, pushFeed, pushLedger,
    readBody, requireAdmin, requireUser, sendSse, trimHistory
  } = services;

  function disabledEventIds(): string[] {
    const raw = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', DISABLED_EVENTS_KEY)?.value || '';
    return raw.split(',').map(s => s.trim()).filter(Boolean);
  }

  function activeEvent(now = Date.now()) {
    return getActiveEvent(now, disabledEventIds());
  }

  function eventPayloadForPlayer(playerId: string, now = Date.now()) {
    const ev = activeEvent(now);
    if (!ev) return null;
    const gift = ev.loginGift;
    const claimKey = gift ? `eventGift:${ev.id}:${playerId}` : '';
    const claimed = Boolean(claimKey && db.get('SELECT 1 FROM meta WHERE key = ?', claimKey));
    const inGiftWindow = Boolean(gift && now >= gift.startAt && now <= gift.endAt);
    return {
      id: ev.id,
      name: ev.name,
      shortBadge: ev.shortBadge,
      banner: ev.banner,
      themeClass: ev.themeClass,
      landscapeBg: ev.landscapeBg,
      portraitBg: ev.portraitBg,
      snow: ev.snow,
      startAt: ev.startAt,
      endAt: ev.endAt,
      loginGiftClaimed: claimed,
      loginGiftClaimable: inGiftWindow && !claimed,
      loginGift: gift ? {
        startAt: gift.startAt,
        endAt: gift.endAt,
        title: gift.title,
        desc: gift.desc,
        inWindow: inGiftWindow
      } : null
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
    if (time < gift.startAt) return fail(res, 400, '圣诞大礼包将于平安夜（12 月 24 日 00:00）开放领取');
    if (time > gift.endAt) return fail(res, 400, '礼包领取时段已结束');

    const claimKey = `eventGift:${ev.id}:${player.id}`;
    const result = db.transaction(() => {
      if (db.get('SELECT 1 FROM meta WHERE key = ?', claimKey)) {
        throw Object.assign(new Error('你已经领过这份圣诞大礼包了'), { status: 409 });
      }
      const eValue = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
      const giftCoins = Math.max(2000, Math.round((eValue * gift.coinMultE) / 100) * 100);
      db.run('INSERT INTO meta (key, value) VALUES (?, ?)', claimKey, String(time));
      const fresh = db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)!;
      const coins = fresh.coins + giftCoins;
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      createCar(player.id, gift.tempCarModelId, time, time + gift.tempCarHours * 3600_000, 'event_gift');
      const model = modelOf({ modelId: gift.tempCarModelId });
      pushLedger(player.id, 'EVENT_GIFT', giftCoins, ev.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('EVENT_GIFT', player.id, player.username, null, null,
        `🎅 ${player.username} 拆开了「${gift.title}」，获赠 +${giftCoins.toLocaleString('zh-CN')} 金币与 ${gift.tempCarHours} 小时「${model.name}」体验车！`, time);
      return { coins, giftCoins, tempCarName: model.name, tempCarHours: gift.tempCarHours };
    });
    sendSse({ type: 'feed' });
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

  return { activeEvent, eventPayloadForPlayer, eventOverview, eventClaimGift, adminToggleEvent };
}
