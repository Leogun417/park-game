import { MINUTE_MS, reportQuote } from '../shared/economy';
import type { ActiveEffect, CarModel, CarRow, GameServices, PlayerRow, Request, Response, SlotRow } from './service-types';

export function createItemEffects(services: Pick<GameServices,
  'BOUNTY_INFORMANT_SHARE' | 'BOUNTY_MIN_PARKED_MS' | 'CAP_MINUTES' | 'CONE_DURATION_MS' | 'CONE_FREE_KICK_MS'
  | 'CONE_HOST_CD_MS' | 'INSURE_MAX_AGE_MS' | 'ITEM_MAP' | 'LEDGER_MAX_ROWS' | 'REPORT_BIG_FISH_MS'
  | 'REPORT_POOL_RETURN_RATE' | 'SHIELD_MAX_AGE_MS' | 'SHIELD_PAIR_CD_MS' | 'db' | 'fail'
  | 'fleetEconomyIndex' | 'itemPriceForPlayer' | 'modelOf' | 'movement' | 'ok' | 'pushFeed' | 'pushLedger'
  | 'readBody' | 'recordExitCooldown' | 'recordParkingHistory' | 'releaseCar' | 'requireUser' | 'sendSse'
  | 'purgeExpiredCars' | 'settleToWallet' | 'ticketPenalty' | 'trimHistory' | 'uid'
>) {
  const {
    BOUNTY_INFORMANT_SHARE, BOUNTY_MIN_PARKED_MS, CAP_MINUTES, CONE_DURATION_MS, CONE_FREE_KICK_MS,
    CONE_HOST_CD_MS, INSURE_MAX_AGE_MS, ITEM_MAP, LEDGER_MAX_ROWS, REPORT_BIG_FISH_MS,
    REPORT_POOL_RETURN_RATE, SHIELD_MAX_AGE_MS, SHIELD_PAIR_CD_MS, db, fail, fleetEconomyIndex,
    itemPriceForPlayer, modelOf, movement, ok, pushFeed, pushLedger, readBody, recordExitCooldown,
    recordParkingHistory, releaseCar, requireUser, sendSse, purgeExpiredCars, settleToWallet, ticketPenalty, trimHistory, uid
  } = services;

  function getActiveCarEffect(carId: string, time: number) {
    const row = db.get(`SELECT * FROM active_effects WHERE scopeType = 'car' AND targetId = ? AND expiresAt > ?
      ORDER BY createdAt DESC LIMIT 1`, carId, time);
    if (!row) return null;
    let payload: { byUsername?: string; message?: string; lastPaidPrice?: number } = {};
    try { payload = JSON.parse(row.payloadJson || '{}'); } catch { /* ignore */ }
    return { ...row, payload };
  }

  function getActiveSlotCone(slotId: string, time: number) {
    const row = db.get(`SELECT * FROM active_effects WHERE scopeType = 'slot' AND targetId = ? AND effectType = 'CONE' AND expiresAt > ?
      ORDER BY createdAt DESC LIMIT 1`, slotId, time);
    if (!row) return null;
    let payload: { byUsername?: string; message?: string; lastPaidPrice?: number } = {};
    try { payload = JSON.parse(row.payloadJson || '{}'); } catch { /* ignore */ }
    return {
      id: row.id, ownerId: row.ownerId, byUsername: payload.byUsername || '好友',
      message: payload.message || '施工中，请绕行',
      createdAt: row.createdAt, expiresAt: row.expiresAt
    };
  }

  function applyInsuranceDiscount(rawFine: number, model: CarModel, carEffect: ActiveEffect | null) {
    if (!carEffect || carEffect.effectType !== 'INSURE' || rawFine <= 0) return { fine: rawFine, insured: false };
    const baseCap = model.fine8h;
    const normalPart = Math.min(rawFine, baseCap);
    const overtimePart = Math.max(0, rawFine - baseCap);
    const fine = Math.round(normalPart * 0.40) + overtimePart;
    return { fine, insured: true };
  }

  function triggerShieldEscape(slot: SlotRow, car: CarRow, actor: Pick<PlayerRow, 'id' | 'username'>, time: number, actorKind: 'ticket' | 'report') {
    const carEffect = getActiveCarEffect(car.id, time);
    if (!carEffect || carEffect.effectType !== 'SHIELD') return null;
    const carOwner = db.get('SELECT * FROM players WHERE id = ?', car.playerId);
    const ownerE = fleetEconomyIndex(car.playerId, carOwner?.maxActiveCars || 2);
    const paid = carEffect.payload?.lastPaidPrice || itemPriceForPlayer(ITEM_MAP.shield, ownerE);
    const consolation = Math.min(Math.round(ownerE * 0.12), Math.round(paid * 0.25));
    // 免疫本次贴条或举报，原地开启公开金牌护盾直至停满 8 小时（不回库、不扣钱）
    db.run("UPDATE active_effects SET effectType = 'SHIELD_ACTIVE' WHERE id = ?", carEffect.id);
    if (consolation > 0) {
      db.run('UPDATE players SET coins = coins + ? WHERE id = ?', consolation, actor.id);
      pushLedger(actor.id, 'ITEM_REFUND', consolation, car.id, time, carOwner?.username || null);
    }
    const pairKey = car.playerId + ':' + slot.playerId;
    db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'SHIELD_CD'", pairKey);
    db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
      VALUES (?, 'pair', ?, ?, 'SHIELD_CD', '{}', ?, ?)`,
    uid('ef'), pairKey, car.playerId, time + SHIELD_PAIR_CD_MS, time);
    const actionWord = actorKind === 'report' ? '举报' : '贴条';
    pushFeed('SHIELD_BLOCK', car.playerId, carOwner?.username || '好友', actor.id, actor.username,
      `👑 ${actor.username} 试图${actionWord} ${carOwner?.username || '好友'} 的 ${modelOf(car).name}，对方亮出【你知道我爸是谁吗】免疫本次${actionWord}并开启金牌护盾，安全停满 8 小时！`, time);
    trimHistory('ledger', LEDGER_MAX_ROWS);
    return {
      income: 0, consolation, shieldActive: true, shieldExpiresAt: carEffect.expiresAt,
      carOwnerUsername: carOwner?.username || '好友'
    };
  }

  async function itemsUse(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const itemId = String(b.itemId || '');
    const item = ITEM_MAP[itemId];
    if (!item) return fail(res, 400, '道具不存在');
    const targetId = String(b.targetId || '');
    const extra = (b.extra && typeof b.extra === 'object') ? b.extra : {};
    const time = Date.now();
    purgeExpiredCars(time);
    const inv = db.get('SELECT qty, lastPaidPrice FROM player_items WHERE playerId = ? AND itemId = ?', player.id, itemId);
    if (!inv || inv.qty <= 0) return fail(res, 400, '背包中没有「' + item.name + '」');

    if (itemId === 'insure' || itemId === 'shield') {
      const car = db.get('SELECT * FROM cars WHERE id = ? AND playerId = ?', targetId, player.id);
      if (!car?.parkingId || b.parkingId !== car.parkingId) return fail(res, 409, '停放状态已变化，请刷新');
      const slot = db.get('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
      if (!slot || slot.playerId === player.id) return fail(res, 400, '自家车位不会挨贴条，无需使用该道具');
      const parkedMs = Math.max(0, time - car.parkedAt);
      if (itemId === 'insure' && parkedMs > INSURE_MAX_AGE_MS) {
        return fail(res, 400, '防破防违停险须在停入 1 小时内投保');
      }
      if (itemId === 'shield' && parkedMs > SHIELD_MAX_AGE_MS) {
        return fail(res, 400, '「你知道我爸是谁吗」须在停入 30 分钟内激活');
      }
      if (getActiveCarEffect(car.id, time)) {
        return fail(res, 409, '该车已挂载防护道具，同车不可叠加');
      }
      if (itemId === 'shield') {
        const pairKey = player.id + ':' + slot.playerId;
        const pairCd = db.get("SELECT expiresAt FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'SHIELD_CD' AND expiresAt > ?", pairKey, time);
        if (pairCd) {
          const leftH = Math.ceil((pairCd.expiresAt - time) / 3600000);
          return fail(res, 400, '同一好友车场 48 小时内只能触发一次金牌（还剩约 ' + leftH + ' 小时）');
        }
      }
      const effectType = itemId === 'insure' ? 'INSURE' : 'SHIELD';
      const expiresAt = itemId === 'insure' ? (car.parkedAt + 24 * 3600 * 1000) : (car.parkedAt + CAP_MINUTES * 60000);
      db.transaction(() => {
        db.run('UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = ? AND qty > 0', player.id, itemId);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'car', ?, ?, ?, ?, ?, ?)`,
        uid('ef'), car.id, player.id, effectType, JSON.stringify({ lastPaidPrice: inv.lastPaidPrice }), expiresAt, time);
      });
      return ok(res, { itemId, carId: car.id, effectType, expiresAt });
    }

    if (itemId === 'cone') {
      const slot = db.get('SELECT * FROM slots WHERE id = ?', targetId);
      if (!slot) return fail(res, 400, '车位不存在');
      if (slot.playerId === player.id) return fail(res, 400, '不能给自己家车位插反光锥');
      if (db.get('SELECT 1 FROM cars WHERE parkedSlotId = ?', slot.id)) return fail(res, 409, '只能锁空车位');
      if (getActiveSlotCone(slot.id, time)) return fail(res, 409, '该车位已被施工锁定');
      const hostSlots = db.all('SELECT id FROM slots WHERE playerId = ?', slot.playerId);
      if (hostSlots.some(s => getActiveSlotCone(s.id, time))) {
        return fail(res, 409, '每位好友同时最多被锁 1 个车位');
      }
      const hostCdKey = 'cone:' + slot.playerId;
      const hostCd = db.get("SELECT expiresAt FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'CONE_HOST_CD' AND expiresAt > ?", hostCdKey, time);
      if (hostCd) {
        return fail(res, 429, '该好友 24 小时内已被锁过 1 次，放他一马吧');
      }
      const msg = String(('message' in extra ? extra.message : '') || '').trim().slice(0, 24) || '今日铺沥青，闲人免进！';
      const host = db.get('SELECT username FROM players WHERE id = ?', slot.playerId);
      const expiresAt = time + CONE_DURATION_MS;
      db.transaction(() => {
        db.run('UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = ? AND qty > 0', player.id, itemId);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'slot', ?, ?, 'CONE', ?, ?, ?)`,
        uid('ef'), slot.id, player.id, JSON.stringify({ byUsername: player.username, message: msg }), expiresAt, time);
        db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'CONE_HOST_CD'", hostCdKey);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'pair', ?, ?, 'CONE_HOST_CD', '{}', ?, ?)`,
        uid('ef'), hostCdKey, player.id, time + CONE_HOST_CD_MS, time);
        pushFeed('CONE_LOCK', player.id, player.username, slot.playerId, host?.username || null,
          `${player.username} 往 ${host?.username || '好友'} 的 ${slot.index + 1} 号位砸了路霸反光锥：「${msg}」`, time);
      });
      sendSse({ type: 'refresh' });
      sendSse({ type: 'feed' });
      return ok(res, { itemId, slotId: slot.id, expiresAt, message: msg });
    }

    if (itemId === 'bounty') {
      const slot = db.get('SELECT * FROM slots WHERE id = ?', targetId);
      if (!slot) return fail(res, 400, '车位不存在');
      if (slot.playerId === player.id) return fail(res, 400, '自家车位请直接贴条');
      const car = db.get('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
      if (!car?.parkingId || b.parkingId !== car.parkingId) return fail(res, 409, '停放状态已变化，请刷新');
      if (car.playerId === player.id) return fail(res, 400, '不能举报自己的车');
      const parkedMs = time - car.parkedAt;
      if (parkedMs < BOUNTY_MIN_PARKED_MS) {
        const minH = Math.round(BOUNTY_MIN_PARKED_MS / 3600000);
        const left = Math.ceil((BOUNTY_MIN_PARKED_MS - parkedMs) / MINUTE_MS);
        return fail(res, 400, '随手拍加急单需停满 ' + minH + ' 小时才可用（还差 ' + left + ' 分钟）');
      }
      const existingEffect = getActiveCarEffect(car.id, time);
      if (existingEffect?.effectType === 'SHIELD_ACTIVE') {
        const leftMin = Math.max(1, Math.ceil((existingEffect.expiresAt - time) / MINUTE_MS));
        return fail(res, 409, '该车【你知道我爸是谁吗】金牌护盾生效中，免疫举报（还剩约 ' + leftMin + ' 分钟满 8h）');
      }
      const isBigFish = parkedMs >= REPORT_BIG_FISH_MS;
      const result = db.transaction(() => {
        db.run('UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = ? AND qty > 0', player.id, itemId);
        const shieldRes = triggerShieldEscape(slot, car, player, time, 'report');
        if (shieldRes) return { shielded: true as const, ...shieldRes };
        const income = settleToWallet(car, time);
        const carEffect = getActiveCarEffect(car.id, time);
        // 随手拍加急单跳过 3–6h 养鱼折算，直接按 100% 全额罚金执法，无视且不触发 30 分钟举报冷却
        const base = ticketPenalty(car, time).amount;
        const { fine: amount, insured } = applyInsuranceDiscount(base, modelOf(car), carEffect);
        const carOwner = db.get('SELECT username FROM players WHERE id = ?', car.playerId);
        const paidRef = inv.lastPaidPrice || itemPriceForPlayer(item, fleetEconomyIndex(player.id, player.maxActiveCars || 2));
        const informantFee = Math.min(Math.floor(amount * BOUNTY_INFORMANT_SHARE), Math.round(paidRef * 3));
        const maxPoolPayout = Math.max(0, Math.floor(amount * REPORT_POOL_RETURN_RATE) - informantFee);
        const poolBasis = Math.floor(maxPoolPayout / REPORT_POOL_RETURN_RATE);
        const quote = reportQuote(amount, parkedMs);
        const poolCredit = Math.round(poolBasis * quote.creditMultiplier);
        if (amount > 0) {
          db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
          pushLedger(car.playerId, 'REPORT_FINE', -amount, car.id, time, player.username);
        }
        if (informantFee > 0) {
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', informantFee, player.id);
          pushLedger(player.id, 'BOUNTY_REWARD', informantFee, car.id, time, carOwner?.username || null);
        }
        pushFeed('BIG_REPORT', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 使用「随手拍加急单」全额拿下 ${carOwner?.username || '好友'} 的 ${modelOf(car).name}，现场赚取线人费 ${informantFee.toLocaleString('zh-CN')} 金币！`, time);
        recordExitCooldown(car.playerId, slot.playerId, time);
        recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'report');
        releaseCar(car.id);
        db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
        db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          uid('rb'), player.id, car.playerId, slot.playerId, slot.id, time, poolBasis, poolCredit);
        trimHistory('ledger', LEDGER_MAX_ROWS);
        return { shielded: false as const, fine: amount, informantFee, insured, income, isBigFish, poolCredit };
      });
      if (result.shielded) {
        sendSse({ type: 'refresh' });
        sendSse({ type: 'ticketed', reason: 'shield', by: player.username + '（随手拍）', modelName: modelOf(car).name,
          fine: 0, income: 0, message: '【你知道我爸是谁吗】免疫随手拍并开启金牌护盾，安全停满 8 小时！' }, car.playerId);
        sendSse({ type: 'feed' });
        return ok(res, result);
      }
      const event = { ...movement(slot, car, 'out', 'report'), by: player.username };
      sendSse(event);
      sendSse({ type: 'ticketed', by: player.username + '（随手拍）', fine: result.fine, income: result.income,
        message: result.insured ? '违停保单生效帮你砍掉了 60% 罚单！' : '你的车被随手拍加急单全额举报赶走' }, car.playerId);
      sendSse({ type: 'feed' });
      return ok(res, { ...result, event });
    }
  }

  async function slotsUnlock(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const slot = db.get('SELECT * FROM slots WHERE id = ?', String(b.slotId || ''));
    if (!slot) return fail(res, 400, '车位不存在');
    if (slot.playerId !== player.id) return fail(res, 403, '只能拆除自己车位的反光锥');
    const time = Date.now();
    const cone = getActiveSlotCone(slot.id, time);
    if (!cone) return fail(res, 404, '该车位没有施工反光锥');
    const mode = b.mode === 'paid' ? 'paid' : 'free';
    if (mode === 'free') {
      if (time - cone.createdAt < CONE_FREE_KICK_MS) {
        const leftMin = Math.ceil((CONE_FREE_KICK_MS - (time - cone.createdAt)) / 60000);
        return fail(res, 400, '反光锥放满 1 小时后可免费踢飞（还差 ' + leftMin + ' 分钟）');
      }
      db.run('DELETE FROM active_effects WHERE id = ?', cone.id);
      sendSse({ type: 'refresh' });
      return ok(res, { fee: 0 });
    }
    const fee = Math.max(500, Math.round((fleetEconomyIndex(player.id, player.maxActiveCars || 2) * 0.05) / 100) * 100);
    if (player.coins < fee) return fail(res, 400, '金币不足，拆桩需 ' + fee.toLocaleString('zh-CN') + ' 金币');
    const coins = player.coins - fee;
    db.transaction(() => {
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      db.run('DELETE FROM active_effects WHERE id = ?', cone.id);
      pushLedger(player.id, 'CONE_UNLOCK', -fee, slot.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
    });
    sendSse({ type: 'refresh' });
    return ok(res, { fee, coins });
  }

  return { getActiveCarEffect, getActiveSlotCone, applyInsuranceDiscount, triggerShieldEscape, itemsUse, slotsUnlock };
}
