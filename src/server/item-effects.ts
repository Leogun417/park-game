import { MINUTE_MS, PRIME_SLOT_INDEX, daylightMinutes, enforcementQuote, reportQuote } from '../shared/economy';
import { poolCoins } from '../shared/report-pool';
import { PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_OPEN, isPublicLotId } from '../shared/public-lots';
import type { CarRow, GameServices, PlayerRow, Request, Response, SlotRow } from './service-types';

export function createItemEffects(services: Pick<GameServices,
  'BOUNTY_MIN_PARKED_MS' | 'CAP_MINUTES' | 'CONE_DURATION_MS' | 'CONE_FREE_KICK_MS'
  | 'CONE_HOST_CD_MS' | 'CONE_HOST_REWARD_MULT' | 'ESCORT_COOLDOWN_MS' | 'ESCORT_DURATION_MS'
  | 'ESCORT_MIN_DISTINCT_REPORTERS' | 'ESCORT_MIN_REPORTS' | 'ESCORT_WINDOW_MS'
  | 'INSURE_MAX_AGE_MS' | 'ITEM_MAP' | 'LEDGER_MAX_ROWS'
  | 'SHIELD_MAX_AGE_MS' | 'SHIELD_PAIR_CD_MS' | 'VALET_VOUCHER_TTL_MS' | 'db' | 'fail'
  | 'fleetEconomyIndex' | 'itemPriceForPlayer' | 'modelOf' | 'movement' | 'ok' | 'pushFeed' | 'pushLedger'
  | 'readBody' | 'recordExitCooldown' | 'recordMunicipalIncome' | 'recordParkingHistory' | 'releaseCar' | 'requireUser' | 'sendSse'
  | 'purgeExpiredCars' | 'settleToWallet' | 'trimHistory' | 'uid'
> & { syncPublicLots?: (now?: number, options?: { broadcast?: boolean }) => unknown }) {
  const {
    BOUNTY_MIN_PARKED_MS, CAP_MINUTES, CONE_DURATION_MS, CONE_FREE_KICK_MS,
    CONE_HOST_CD_MS, CONE_HOST_REWARD_MULT, ESCORT_COOLDOWN_MS, ESCORT_DURATION_MS,
    ESCORT_MIN_DISTINCT_REPORTERS, ESCORT_MIN_REPORTS, ESCORT_WINDOW_MS,
    INSURE_MAX_AGE_MS, ITEM_MAP, LEDGER_MAX_ROWS,
    SHIELD_MAX_AGE_MS, SHIELD_PAIR_CD_MS, VALET_VOUCHER_TTL_MS, db, fail, fleetEconomyIndex,
    itemPriceForPlayer, modelOf, movement, ok, pushFeed, pushLedger, readBody, recordExitCooldown,
    recordMunicipalIncome, recordParkingHistory, releaseCar, requireUser, sendSse, purgeExpiredCars, settleToWallet, trimHistory, uid
  } = services;

  function hasActiveEscort(playerId: string, time: number): boolean {
    const row = db.get<{ escortDiscountLeft: number; escortExpiresAt: number }>(
      'SELECT escortDiscountLeft, escortExpiresAt FROM players WHERE id = ?', playerId
    );
    return Boolean(row && (row.escortDiscountLeft || 0) > 0 && (row.escortExpiresAt || 0) > time);
  }

  function maybeTriggerEscort(carOwnerId: string, time: number): boolean {
    const owner = db.get<{ id: string; escortCooldownUntil: number }>(
      'SELECT id, escortCooldownUntil FROM players WHERE id = ?', carOwnerId
    );
    if (!owner || (owner.escortCooldownUntil || 0) > time) return false;
    const stats = db.get<{ total: number; distinctReporters: number }>(
      `SELECT count(*) AS total, count(DISTINCT reporterId) AS distinctReporters
       FROM reports WHERE carOwnerId = ? AND createdAt > ? AND actualFine > 0`,
      carOwnerId, time - ESCORT_WINDOW_MS
    );
    if (!stats || stats.total < ESCORT_MIN_REPORTS || stats.distinctReporters < ESCORT_MIN_DISTINCT_REPORTERS) {
      return false;
    }
    db.run(
      `UPDATE players SET escortDiscountLeft = 1, escortExpiresAt = ?, escortCooldownUntil = ?, valetVoucherExpiresAt = ?
       WHERE id = ?`,
      time + ESCORT_DURATION_MS, time + ESCORT_COOLDOWN_MS, time + VALET_VOUCHER_TTL_MS, carOwnerId
    );
    return true;
  }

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
    let payload: { mode?: string; byUsername?: string; message?: string; lastPaidPrice?: number; rewardCoins?: number } = {};
    try { payload = JSON.parse(row.payloadJson || '{}'); } catch { /* ignore */ }
    const mode = payload.mode === 'welcome' ? 'welcome' : 'block';
    return {
      id: row.id, ownerId: row.ownerId, mode, byUsername: payload.byUsername || '好友',
      message: payload.message || (mode === 'welcome' ? '欢迎来停，满1h享+10%奖励！' : '施工中，请绕行'),
      rewardCoins: Number(payload.rewardCoins || 0),
      createdAt: row.createdAt, expiresAt: row.expiresAt
    };
  }

  function triggerShieldEscape(
    slot: SlotRow, car: CarRow, actor: Pick<PlayerRow, 'id' | 'username'>, time: number,
    actorKind: 'ticket' | 'report', paidBountyPrice = 0
  ) {
    const carEffect = getActiveCarEffect(car.id, time);
    if (!carEffect || carEffect.effectType !== 'SHIELD') return null;
    const carOwner = db.get('SELECT * FROM players WHERE id = ?', car.playerId);
    const ownerE = fleetEconomyIndex(car.playerId, carOwner?.maxActiveCars || 2);
    const paid = carEffect.payload?.lastPaidPrice || itemPriceForPlayer(ITEM_MAP.shield, ownerE);
    const baseConsolation = Math.min(Math.round(ownerE * 0.12), Math.round(paid * 0.25));
    // 随手拍加急单撞上暗盾时，慰问金保底覆盖随手拍购价，避免举报人净亏
    const consolation = paidBountyPrice > 0 ? Math.max(paidBountyPrice, baseConsolation) : baseConsolation;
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
        return fail(res, 400, '「你知道我爸是谁吗」须在停入 1 小时内激活');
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
      const slot = db.get("SELECT s.* FROM slots s JOIN players p ON p.id = s.playerId WHERE s.id = ? AND p.status = 'active'", targetId);
      if (!slot) return fail(res, 400, '车位不存在');
      if (slot.playerId !== player.id) return fail(res, 400, '迎宾招财牌只能挂在自家空车位上');
      if (db.get('SELECT 1 FROM cars WHERE parkedSlotId = ?', slot.id)) return fail(res, 409, '只能挂在空车位上');
      if (getActiveSlotCone(slot.id, time)) return fail(res, 409, '该车位已挂有招牌');
      const hostSlots = db.all('SELECT id FROM slots WHERE playerId = ?', player.id);
      if (hostSlots.some(s => getActiveSlotCone(s.id, time))) {
        return fail(res, 409, '自家车场同时最多挂 1 个迎宾招财牌');
      }
      const msg = String(('message' in extra ? extra.message : '') || '').trim().slice(0, 24) || '欢迎来停，满 1h 享 +10% 奖励！';
      const eIndex = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
      const rewardCoins = Math.max(500, Math.round((eIndex * CONE_HOST_REWARD_MULT) / 100) * 100);
      const expiresAt = time + CONE_DURATION_MS;
      db.transaction(() => {
        db.run('UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = ? AND qty > 0', player.id, itemId);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'slot', ?, ?, 'CONE', ?, ?, ?)`,
        uid('ef'), slot.id, player.id, JSON.stringify({ mode: 'welcome', byUsername: player.username, message: msg, rewardCoins }), expiresAt, time);
        pushFeed('CONE_LOCK', player.id, player.username, null, null,
          `🏮 ${player.username} 在自家 ${slot.index + 1} 号位挂起了「迎宾招财牌」：「${msg}」（好友停满 1h 安全离开 +10% 奖励）`, time);
      });
      sendSse({ type: 'refresh' });
      sendSse({ type: 'feed' });
      return ok(res, { itemId, slotId: slot.id, expiresAt, message: msg, rewardCoins, mode: 'welcome' });
    }

    if (itemId === 'bounty') {
      const slot = db.get(
        `SELECT s.* FROM slots s JOIN players p ON p.id = s.playerId
         WHERE s.id = ? AND p.status IN ('active', ?, ?)`,
        targetId, PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING
      );
      if (!slot) return fail(res, 400, '车位不存在');
      if (slot.playerId === player.id) return fail(res, 400, '自家车位请直接贴条');
      const car = db.get('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
      if (!car?.parkingId || b.parkingId !== car.parkingId) return fail(res, 409, '停放状态已变化，请刷新');
      if (car.playerId === player.id) return fail(res, 400, '不能举报自己的车');
      if (car.playerId === slot.playerId) return fail(res, 400, '自家车位不接受举报');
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
      const isPrime = isPublicLotId(slot.playerId) || slot.index === PRIME_SLOT_INDEX;
      const stage = reportQuote(0, parkedMs, { style: modelOf(car).style, isPrime }).stage;
      if (b.reportStage !== stage) return fail(res, 409, '随手拍阶段已变化，请重新确认报价');
      const result = db.transaction(() => {
        const paidRef = db.get(`SELECT json_extract(bountyPrices, '$[0]') AS price FROM player_items
          WHERE playerId = ? AND itemId = 'bounty' AND qty > 0 AND json_array_length(bountyPrices) = qty`, player.id)?.price;
        if (paidRef == null || paidRef !== b.bountyPrice) throw Object.assign(new Error('随手拍库存已变化，请刷新'), { status: 409 });
        db.run(`UPDATE player_items SET qty = qty - 1, bountyPrices = json_remove(bountyPrices, '$[0]')
          WHERE playerId = ? AND itemId = 'bounty'`, player.id);
        const shieldRes = triggerShieldEscape(slot, car, player, time, 'report', paidRef);
        if (shieldRes) return { shielded: true as const, ...shieldRes };
        const income = settleToWallet(car, time);
        const { bountyFine: amount, insured, report: { isBigFish }, bounty } = enforcementQuote({
          ...modelOf(car), parkedMs, bountyPrice: paidRef, lightMinutes: daylightMinutes(time), isPrime, boostBps: car.factor, income,
          insured: existingEffect?.effectType === 'INSURE',
          escortDiscount: hasActiveEscort(car.playerId, time)
        });
        const carOwner = db.get('SELECT username FROM players WHERE id = ?', car.playerId);
        if (!bounty) throw new Error('随手拍报价缺失');
        const { informantFee, poolBasis, poolCredit, escortApplied } = bounty;
        if (escortApplied) {
          db.run('UPDATE players SET escortDiscountLeft = MAX(0, escortDiscountLeft - 1) WHERE id = ?', car.playerId);
        }
        if (amount > 0) {
          db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
          pushLedger(car.playerId, 'REPORT_FINE', -amount, car.id, time, player.username);
        }
        if (informantFee > 0) {
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', informantFee, player.id);
          pushLedger(player.id, 'BOUNTY_REWARD', informantFee, car.id, time, carOwner?.username || null);
        }
        pushFeed('BIG_REPORT', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 使用「随手拍加急单」全额拿下 ${carOwner?.username || '好友'} 的 ${modelOf(car).name}，现场赚取线人费 ${informantFee.toLocaleString('zh-CN')} 金币${escortApplied ? '（护航减半）' : ''}！`, time);
        recordExitCooldown(car.playerId, slot.playerId, time);
        recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'report');
        releaseCar(car.id);
        db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
        db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          uid('rb'), player.id, car.playerId, slot.playerId, slot.id, time, poolBasis, poolCredit, amount);
        const municipalTax = Math.max(0, amount - informantFee - poolCoins(poolBasis));
        if (municipalTax > 0) {
          recordMunicipalIncome('BOUNTY_TAX', municipalTax, player.id, car.id, time, '随手拍市政留存');
        }
        const escortTriggered = maybeTriggerEscort(car.playerId, time);
        trimHistory('ledger', LEDGER_MAX_ROWS);
        return { shielded: false as const, fine: amount, paidPrice: paidRef, feeCap: bounty.feeCap, informantFee, poolBasis, poolCredit, insured, escortApplied, escortTriggered, income, isBigFish };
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
        message: (result.insured ? '违停保单生效帮你砍掉了 60% 罚单！' : result.escortApplied ? '🛡️ 轻量护航生效，本次正常罚金减半！' : '你的车被随手拍加急单全额举报赶走') +
          (result.escortTriggered ? ' 触发【轻量护航】：下次被举报减半 + 获赠免费代驾券 ×1！' : '') }, car.playerId);
      sendSse({ type: 'feed' });
      services.syncPublicLots?.(time);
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
    if (cone.mode === 'welcome') {
      db.run('DELETE FROM active_effects WHERE id = ?', cone.id);
      sendSse({ type: 'refresh' });
      return ok(res, { fee: 0 });
    }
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

  return { hasActiveEscort, maybeTriggerEscort, getActiveCarEffect, getActiveSlotCone, triggerShieldEscape, itemsUse, slotsUnlock };
}
