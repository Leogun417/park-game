import { ALL_MODELS } from './catalog';
import { SEASONAL_EVENTS } from '../shared/events';
import { PUBLIC_LOT_STATUS_CLOSED, PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_OPEN, isPublicLotId } from '../shared/public-lots';
import type { PublicLotSummary } from './public-lots';
import type { CarModel, PlayerRow, GameServices, Request, RequestBody, Response } from './service-types';

const MAX_TEMP_CAR_DEADLINE_MS = 366 * 24 * 3600000;

export function createPlayerAdmin(services: Pick<GameServices,
  'LEDGER_MAX_ROWS' | 'MAX_PER_MODEL' | 'MODELS' | 'allSlots' | 'countCars' | 'createCar' | 'createStarter'
  | 'db' | 'fail' | 'ok' | 'purgeExpiredCars' | 'pushLedger' | 'readBody' | 'releaseCar'
  | 'renamePlayerAccount' | 'requireAdmin' | 'seedInvites' | 'sendSse' | 'settle' | 'settleToWallet'
  | 'streams' | 'trimHistory'
> & {
  syncPublicLots?: (now?: number, options?: { broadcast?: boolean }) => unknown;
  getPublicLotSummary?: (now?: number) => PublicLotSummary;
}) {
  const {
    LEDGER_MAX_ROWS, MAX_PER_MODEL, MODELS, allSlots, countCars, createCar, createStarter, db, fail, ok,
    purgeExpiredCars, pushLedger, readBody, releaseCar, renamePlayerAccount, requireAdmin, seedInvites,
    sendSse, settle, settleToWallet, streams, trimHistory
  } = services;

  function clearPlayerAssets(playerId: string, time: number, affectedIds: ReadonlySet<string>) {
    for (const car of db.all(`SELECT c.* FROM cars c JOIN slots s ON c.parkedSlotId = s.id
      WHERE s.playerId = ? AND c.playerId != ?`, playerId, playerId)) {
      if (!affectedIds.has(car.playerId)) settleToWallet(car, time);
      releaseCar(car.id);
    }
    db.run("DELETE FROM active_effects WHERE ownerId = ? OR (scopeType = 'slot' AND targetId IN (SELECT id FROM slots WHERE playerId = ?))", playerId, playerId);
    db.run('DELETE FROM lot_cooldowns WHERE playerId = ? OR hostId = ?', playerId, playerId);
    db.run('DELETE FROM parking_history WHERE hostId = ?', playerId);
    db.run('DELETE FROM ticket_pairs WHERE hostId = ? OR visitorId = ?', playerId, playerId);
    db.run('UPDATE parking_history SET visitorId = NULL WHERE visitorId = ?', playerId);
    db.run('DELETE FROM item_returns WHERE playerId = ?', playerId);
    db.run('DELETE FROM player_items WHERE playerId = ?', playerId);
    db.run('DELETE FROM shop_purchases WHERE playerId = ?', playerId);
    db.run('DELETE FROM car_dispatches WHERE playerId = ?', playerId);
    db.run('DELETE FROM event_vouchers WHERE playerId = ?', playerId);
    db.run('DELETE FROM cars WHERE playerId = ?', playerId);
    db.run('DELETE FROM slots WHERE playerId = ?', playerId);
    db.run('DELETE FROM ledger WHERE playerId = ?', playerId);
    db.run('DELETE FROM messages WHERE "to" = ? OR "from" = ?', playerId, playerId);
    db.run('DELETE FROM player_stats WHERE playerId = ?', playerId);
    db.run('DELETE FROM feed_reactions WHERE playerId = ? OR targetPlayerId = ?', playerId, playerId);
    db.run('DELETE FROM friendly_lot_days WHERE playerId = ?', playerId);
    db.run('DELETE FROM report_credit_penalties WHERE playerId = ?', playerId);
    db.run('DELETE FROM report_hides WHERE reporterId = ? OR ownerId = ?', playerId, playerId);
  }

  function managePlayers(res: Response, action: unknown, playerIds: unknown, body: RequestBody) {
    if (typeof action !== 'string' || !['adjust', 'reset-pin', 'reset', 'delete', 'settle', 'gift', 'renew', 'rename', 'archive', 'unarchive', 'kick', 'ban', 'unban'].includes(action)) {
      return fail(res, 400, '请选择有效的管理操作');
    }
    if (!Array.isArray(playerIds) || !playerIds.length || playerIds.some(id => typeof id !== 'string' || !id)) {
      return fail(res, 400, '请选择至少一名玩家');
    }
    const time = Date.now();
    purgeExpiredCars(time);
    const ids = new Set<string>(playerIds);
    if ([...ids].some(id => isPublicLotId(id))) {
      return fail(res, 400, '公共车场由系统自动调度，不支持玩家管理操作');
    }
    const players = [...ids].map(id => db.get<Pick<PlayerRow, 'id' | 'username' | 'coins' | 'pinSalt' | 'usernameChanged'>>('SELECT id, username, coins, pinSalt, usernameChanged FROM players WHERE id = ?', id));
    const targets = players.filter(player => player !== undefined);
    if (targets.length !== ids.size) return fail(res, 404, '有玩家已不存在，请刷新管理台');

    const result: { count: number; coins?: number; giftedCount?: number; renewedCount?: number; expiresAt?: number; modelName?: string; username?: string; nickname?: string; oldUsername?: string } = { count: targets.length };
    if (action === 'settle') {
      settle(ids);
      return ok(res, result);
    }

    let amount = 0, quantity = 0, newUsername = '', expiresAt = 0;
    let model: CarModel | undefined;
    const renewCars = new Map<string, { id: string; expiresAt: number }[]>();
    if (action === 'rename') {
      if (targets.length !== 1) return fail(res, 400, '修改用户名一次只能选择 1 位玩家');
      newUsername = String(body.username ?? body.nickname ?? '').trim().slice(0, 12);
      if (!newUsername) return fail(res, 400, '请输入新用户名（1–12 字）');
      if (newUsername === targets[0].username) return fail(res, 400, '新用户名与当前相同');
      if (db.get('SELECT 1 FROM players WHERE username = ? AND id != ?', newUsername, targets[0].id)) {
        return fail(res, 409, '该用户名已被其他玩家占用');
      }
    } else if (action === 'adjust') {
      amount = Number(body.amount);
      if (!amount || !Number.isSafeInteger(amount) || targets.some(p => !Number.isSafeInteger(p.coins + amount))) {
        return fail(res, 400, '请输入有效的非零整数金额');
      }
    } else if (action === 'gift') {
      model = ALL_MODELS.find(m => m.id === body.modelId);
      quantity = Number(body.quantity ?? 1);
      const rawExpiresAt = body.expiresAt;
      expiresAt = (rawExpiresAt === undefined || rawExpiresAt === null || rawExpiresAt === '') ? 0 : Number(rawExpiresAt);
      if (rawExpiresAt === undefined && body.durationHours !== undefined) {
        return fail(res, 400, '赠送已改为选择截止时间，请刷新管理台后重试');
      }
      if (!model) return fail(res, 400, '请选择存在的车型');
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PER_MODEL) {
        return fail(res, 400, '每位玩家的赠送数量必须为 1–' + MAX_PER_MODEL + ' 辆');
      }
      if (!Number.isSafeInteger(expiresAt) || expiresAt < 0) {
        return fail(res, 400, '限时赠送截止时间无效');
      }
      if (expiresAt > 0 && expiresAt <= time) {
        return fail(res, 400, '限时赠送截止时间必须晚于当前时间');
      }
      if (expiresAt > time + MAX_TEMP_CAR_DEADLINE_MS) {
        return fail(res, 400, '限时赠送截止时间不能超过一年后');
      }
      const modelId = model.id;
      const full = targets.filter(p => countCars(p.id, modelId) + quantity > MAX_PER_MODEL);
      if (full.length) return fail(res, 409, full.map(p => p.username).join('、') +
        '的同款车型将超过 ' + MAX_PER_MODEL + ' 辆，本次未赠送任何车辆');
    } else if (action === 'renew') {
      const rawModelId = String(body.modelId ?? '');
      model = rawModelId ? ALL_MODELS.find(m => m.id === rawModelId) : undefined;
      if (rawModelId && !model) return fail(res, 400, '请选择存在的车型');
      if (body.expiresAt === undefined && body.durationHours !== undefined) {
        return fail(res, 400, '体验车时间重设已改为选择截止时间，请刷新管理台后重试');
      }
      expiresAt = Number(body.expiresAt);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= time) {
        return fail(res, 400, '新的截止时间必须晚于当前时间');
      }
      if (expiresAt > time + MAX_TEMP_CAR_DEADLINE_MS) {
        return fail(res, 400, '新的截止时间不能超过一年后');
      }
      const missing: string[] = [];
      for (const player of targets) {
        const cars = model
          ? db.all<{ id: string; expiresAt: number }>('SELECT id, expiresAt FROM cars WHERE playerId = ? AND expiresAt > ? AND modelId = ?', player.id, time, model.id)
          : db.all<{ id: string; expiresAt: number }>('SELECT id, expiresAt FROM cars WHERE playerId = ? AND expiresAt > ?', player.id, time);
        if (!cars.length) missing.push(player.username);
        else renewCars.set(player.id, cars);
      }
      if (missing.length) {
        return fail(res, 409, missing.join('、') + (model ? '没有「' + model.name + '」的限时体验车' : '没有限时体验车') + '，本次未重设');
      }
    }

    db.transaction(() => {
      for (const player of targets) {
        if (action === 'rename') {
          renamePlayerAccount(player, newUsername, { consumeSelfQuota: false, time });
        } else if (action === 'adjust') {
          const coins = player.coins + amount;
          db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
          pushLedger(player.id, 'ADMIN_ADJUST', amount, null, time);
        } else if (action === 'gift' && model) {
          for (let i = 0; i < quantity; i++) createCar(player.id, model.id, time, expiresAt);
        } else if (action === 'renew') {
          for (const car of renewCars.get(player.id) || []) {
            db.run('UPDATE cars SET expiresAt = ? WHERE id = ? AND expiresAt > 0', expiresAt, car.id);
          }
        } else if (action === 'reset-pin') {
          db.run('UPDATE players SET pinHash = NULL, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?', player.id);
          db.run('DELETE FROM sessions WHERE playerId = ?', player.id);
        } else if (action === 'archive') {
          // 封存：不删除玩家任何历史数据，但将停在其车场的外来车与该玩家停在外面的车结算回库，避免锁死车位或暴露入口
          for (const car of db.all(`SELECT c.* FROM cars c JOIN slots s ON c.parkedSlotId = s.id
            WHERE s.playerId = ? AND c.playerId != ?`, player.id, player.id)) {
            settleToWallet(car, time);
            releaseCar(car.id);
          }
          for (const car of db.all('SELECT * FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id)) {
            settleToWallet(car, time);
            releaseCar(car.id);
          }
          db.run("UPDATE players SET status = 'archived' WHERE id = ?", player.id);
          db.run('DELETE FROM sessions WHERE playerId = ?', player.id);
        } else if (action === 'unarchive') {
          db.run("UPDATE players SET status = 'active', lastActionAt = ? WHERE id = ?", time, player.id);
        } else if (action === 'kick') {
          db.run('DELETE FROM sessions WHERE playerId = ?', player.id);
        } else if (action === 'ban') {
          for (const car of db.all(`SELECT c.* FROM cars c JOIN slots s ON c.parkedSlotId = s.id
            WHERE s.playerId = ? AND c.playerId != ?`, player.id, player.id)) {
            settleToWallet(car, time);
            releaseCar(car.id);
          }
          for (const car of db.all('SELECT * FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id)) {
            settleToWallet(car, time);
            releaseCar(car.id);
          }
          db.run("UPDATE players SET status = 'banned' WHERE id = ?", player.id);
          db.run('DELETE FROM sessions WHERE playerId = ?', player.id);
        } else if (action === 'unban') {
          db.run("UPDATE players SET status = 'active', lastActionAt = ? WHERE id = ? AND status = 'banned'", time, player.id);
        } else {
          clearPlayerAssets(player.id, time, ids);
          if (action === 'reset') {
            db.run('DELETE FROM reports WHERE reporterId = ?', player.id);
            createStarter(player.id, time);
            db.run(`UPDATE players SET coins = 0, parkName = '', nicknameChangedAt = 0, lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ?,
              unlockedModels = ?, pokedexClaimed = '', maxActiveCars = 2, valetDay = '', valetUsed = 0,
              dailyTicketCount = 0, dailyTicketDay = '', economyIndex = 0, reportFailDay = '', reportFailCount = 0, reportLuckBps = 0, reportCdClearedAt = 0
              WHERE id = ?`,
            time, time, time, MODELS[0].id, player.id);
          } else {
            db.run('DELETE FROM sessions WHERE playerId = ?', player.id);
            db.run('DELETE FROM reports WHERE reporterId = ?', player.id);
            db.run('DELETE FROM wx_bind_codes WHERE playerId = ?', player.id);
            db.run('DELETE FROM security_events WHERE playerId = ?', player.id);
            db.run('DELETE FROM meta WHERE key = ? OR key = ? OR key = ? OR key LIKE ? OR key LIKE ? OR key LIKE ? OR key LIKE ? OR key LIKE ? OR key LIKE ? OR key LIKE ?',
              'releaseSeen:' + player.id, 'featuredSeen:' + player.id, 'wxPrefs:' + player.id,
              'eventGift:%:' + player.id, 'partyGiftRecv:' + player.id + ':%',
              'xmasAirdrop:' + player.id + ':%', 'sp02Valet:' + player.id + ':%',
              'activeDay:' + player.id + ':%', 'eventPromo:%:' + player.id, 'eventDaily:%:' + player.id + ':%');
            db.run('UPDATE feed SET actorId = NULL WHERE actorId = ?', player.id);
            db.run('UPDATE feed SET targetId = NULL WHERE targetId = ?', player.id);
            db.run('UPDATE invites SET usedBy = NULL WHERE usedBy = ?', player.id);
            db.run('DELETE FROM players WHERE id = ?', player.id);
          }
        }
      }
      if (['adjust', 'reset', 'delete', 'archive', 'ban'].includes(action)) trimHistory('ledger', LEDGER_MAX_ROWS);
    });

    if (action === 'adjust') {
      for (const player of targets) {
        sendSse({ type: 'adjust', amount, total: player.coins + amount }, player.id);
      }
      if (targets.length === 1) result.coins = targets[0].coins + amount;
    } else if (action === 'gift' && model) {
      services.syncPublicLots?.(time);
      for (const player of targets) {
        sendSse({ type: 'gift', name: model.name, count: quantity, expiresAt }, player.id);
      }
      result.giftedCount = targets.length * quantity;
      result.expiresAt = expiresAt;
    } else if (action === 'renew') {
      let renewedCount = 0;
      for (const player of targets) {
        const count = renewCars.get(player.id)?.length || 0;
        renewedCount += count;
        sendSse({ type: 'renew', name: model?.name || '', count, expiresAt }, player.id);
      }
      result.renewedCount = renewedCount;
      result.expiresAt = expiresAt;
      if (model) result.modelName = model.name;
    } else if (action === 'rename') {
      sendSse({ type: 'refresh' });
      sendSse({ type: 'feed' });
      result.username = newUsername;
      result.nickname = newUsername;
      result.oldUsername = targets[0].username;
      return ok(res, result);
    } else if (action === 'reset' || action === 'delete' || action === 'archive' || action === 'unarchive' || action === 'reset-pin' || action === 'kick' || action === 'ban' || action === 'unban') {
      if (action !== 'reset-pin' && action !== 'kick') {
        services.syncPublicLots?.(time, { broadcast: false });
        sendSse({ type: 'refresh' });
      }
      if (action === 'delete' || action === 'archive' || action === 'reset-pin' || action === 'kick' || action === 'ban') {
        for (const [res, client] of streams) {
          if (ids.has(client.playerId)) {
            streams.delete(res);
            try { res.end(); } catch { /* ignore */ }
          }
        }
      }
    }
    if (targets.length === 1) {
      result.username = targets[0].username;
      result.nickname = targets[0].username;
    }
    return ok(res, result);
  }

  async function adminInvites(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    if (!requireAdmin(req, url, res)) return;
    const count = Math.min(50, Math.max(1, Math.trunc(Number(b.count)) || 1));
    const codes = db.transaction(() => seedInvites(count, Date.now()));
    return ok(res, { codes });
  }

  function adminOverview(req: Request, res: Response, url: URL) {
    if (!requireAdmin(req, url, res)) return;
    purgeExpiredCars(Date.now());
    const players = db.all(`SELECT p.id, p.username, p.username AS nickname, p.parkName, p.status, p.usernameChanged, p.coins, p.maxActiveCars, p.createdAt, p.lastActionAt,
      (SELECT count(*) FROM cars c WHERE c.playerId = p.id) AS carCount,
      (SELECT count(*) FROM cars c WHERE c.playerId = p.id AND c.expiresAt > 0) AS tempCarCount,
      COALESCE((SELECT MAX(c.expiresAt) FROM cars c WHERE c.playerId = p.id AND c.expiresAt > 0), 0) AS tempCarMaxExpiresAt,
      (SELECT count(*) FROM slots s JOIN cars c ON c.parkedSlotId = s.id WHERE s.playerId = p.id) AS usedSlots
      FROM players p WHERE p.status NOT IN (?, ?, ?) ORDER BY p.createdAt, p.id`,
      PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_CLOSED);
    const invites = db.all('SELECT code, usedBy, expiresAt FROM invites WHERE usedBy IS NOT NULL OR expiresAt > ? ORDER BY rowid', Date.now());
    const disabledRaw = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'disabledSeasonalEvents'")?.value || '';
    const disabledSet = new Set(disabledRaw.split(',').map(s => s.trim()).filter(Boolean));
    const now = Date.now();
    const events = SEASONAL_EVENTS.map(ev => ({
      id: ev.id,
      name: ev.name,
      banner: ev.banner,
      startAt: ev.startAt,
      endAt: ev.endAt,
      enabled: !disabledSet.has(ev.id),
      activeNow: !disabledSet.has(ev.id) && now >= ev.startAt && now <= ev.endAt
    }));
    return ok(res, {
      players, slots: allSlots(), invites, models: ALL_MODELS, maxPerModel: MAX_PER_MODEL, events,
      publicLots: services.getPublicLotSummary ? services.getPublicLotSummary(now) : null
    });
  }

  function adminSettle(req: Request, res: Response, url: URL) {
    if (!requireAdmin(req, url, res)) return;
    settle();
    return ok(res);
  }

  async function playerActions(req: Request, res: Response, url: URL, match: RegExpMatchArray | null) {
    if (!requireAdmin(req, url, res)) return;
    const body = await readBody(req);
    if (match) return managePlayers(res, match[2], [match[1]], body);
    if (url.pathname === '/api/admin/reset-pin') return managePlayers(res, 'reset-pin', [body.playerId], body);
    return managePlayers(res, body.action, body.playerIds, body);
  }

  return { clearPlayerAssets, managePlayers, adminInvites, adminOverview, adminSettle, playerActions };
}
