import { valetFee, type ValetMode } from '../shared/valet';
import { MINUTE_MS, PRIME_SLOT_INDEX, nightCruiseBonusAmount, parkingBoostBps, slotMultiplier } from '../shared/economy';
import { PUBLIC_LOT_STATUS_OPEN, isPublicLotId } from '../shared/public-lots';
import { isSpecialModelId, SPECIAL_MODEL_MAP } from '../shared/special-cars';
import type { MovementEvent } from '../shared/movement';
import type { CarModel, CarRow, GameServices, SlotRow } from './service-types';

export function clearParking(db: GameServices['db'], carId: string) {
  db.run(`UPDATE cars SET driftUntil = 0, driftCount = 0, valetAt = 0, valetMode = 'return', valetFree = 0, valetDiscount = 0, parkingId = NULL, parkedSlotId = NULL, parkedAt = 0, lastSettleAt = 0,
    settledMinutes = 0, accruedCoin = 0, factor = 0 WHERE id = ?`, carId);
  db.run("DELETE FROM active_effects WHERE scopeType = 'car' AND targetId = ?", carId);
}

export function createVehicleSettlement(services: Pick<GameServices,
  'recordExitCooldown' | 'CAP_MINUTES' | 'CONE_HOST_CD_MS' | 'CONE_MIN_PARK_MINUTES' | 'CONE_VISITOR_BONUS_PCT'
  | 'LEDGER_MAX_ROWS' | 'SHIELD_SAFE_REFUND_RATE' | 'carsWithContext' | 'crypto' | 'db' | 'fleetEconomyIndex' | 'localDayKey'
  | 'modelOf' | 'parkingIncomeAt' | 'pokedexBonusPct' | 'pushFeed' | 'pushLedger' | 'recordParkingHistory'
  | 'sendSse' | 'trimHistory' | 'uid'
> & {
  isHotspotHost?: (playerId: string, time: number) => boolean;
  getHotspotIds?: (time: number) => Set<string>;
  syncPublicLots?: (now?: number, options?: { broadcast?: boolean }) => unknown;
}) {
  const {
    recordExitCooldown, CAP_MINUTES, CONE_HOST_CD_MS, CONE_MIN_PARK_MINUTES, CONE_VISITOR_BONUS_PCT,
    LEDGER_MAX_ROWS, SHIELD_SAFE_REFUND_RATE, carsWithContext, crypto, db, fleetEconomyIndex, localDayKey,
    modelOf, parkingIncomeAt, pokedexBonusPct, pushFeed, pushLedger, recordParkingHistory, sendSse, trimHistory, uid
  } = services;

  function parseUnlockedCount(raw: unknown): number {
    if (!raw || typeof raw !== 'string') return 0;
    return raw.split(',').filter(Boolean).length;
  }

  /** 安全离场时的附加福利结算：未触发护盾 25% 保费回扣 + 迎宾招财牌双边结算 */
  function settleSafeExitPerks(car: CarRow, slot: SlotRow, gross: number, exitTime: number, ownerUsername: string) {
    let visitorBonus = 0;
    let shieldRefund = 0;
    // 1) 未触发的暗盾平安离开，退还 25% 购价（零通胀，系统仍净回收 75%）
    const shieldEffect = db.get<{ id: string; payloadJson: string }>(
      "SELECT id, payloadJson FROM active_effects WHERE scopeType = 'car' AND targetId = ? AND effectType = 'SHIELD' AND expiresAt > ? LIMIT 1",
      car.id, exitTime
    );
    if (shieldEffect && slot.playerId !== car.playerId) {
      let paid = 0;
      try { paid = Number(JSON.parse(shieldEffect.payloadJson || '{}').lastPaidPrice || 0); } catch { /* ignore */ }
      if (paid > 0) {
        shieldRefund = Math.round(paid * SHIELD_SAFE_REFUND_RATE);
        if (shieldRefund > 0) {
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', shieldRefund, car.playerId);
          pushLedger(car.playerId, 'ITEM_REFUND', shieldRefund, car.id, exitTime);
        }
      }
    }

    // 2) 迎宾招财牌结算：仅当好友停满 >= 60 分钟且安全离开时触发，未满 60m 不加成且不耗牌
    const parkedMin = Math.floor(Math.max(0, exitTime - car.parkedAt) / MINUTE_MS);
    if (slot.playerId !== car.playerId && parkedMin >= CONE_MIN_PARK_MINUTES) {
      const cone = db.get<{ id: string; ownerId: string; payloadJson: string }>(
        "SELECT id, ownerId, payloadJson FROM active_effects WHERE scopeType = 'slot' AND targetId = ? AND effectType = 'CONE' AND expiresAt > ? ORDER BY createdAt DESC LIMIT 1",
        slot.id, exitTime
      );
      if (cone && cone.ownerId === slot.playerId) {
        let payload: { mode?: string; rewardCoins?: number; byUsername?: string } = {};
        try { payload = JSON.parse(cone.payloadJson || '{}'); } catch { /* ignore */ }
        if (payload.mode === 'welcome') {
          const pairKey = `welcome:${slot.playerId}:${car.playerId}`;
          const pairCd = db.get(
            "SELECT 1 FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'WELCOME_PAIR_CD' AND expiresAt > ?",
            pairKey, exitTime
          );
          if (!pairCd) {
            visitorBonus = Math.floor(gross * CONE_VISITOR_BONUS_PCT / 100);
            const hostReward = Math.max(0, Math.round(Number(payload.rewardCoins || 0)));
            if (visitorBonus > 0) {
              db.run('UPDATE players SET coins = coins + ? WHERE id = ?', visitorBonus, car.playerId);
              pushLedger(car.playerId, 'WELCOME_BONUS', visitorBonus, car.id, exitTime, payload.byUsername || null);
            }
            if (hostReward > 0) {
              db.run('UPDATE players SET coins = coins + ? WHERE id = ?', hostReward, slot.playerId);
              pushLedger(slot.playerId, 'WELCOME_FEE', hostReward, slot.id, exitTime, ownerUsername);
            }
            db.run('DELETE FROM active_effects WHERE id = ?', cone.id);
            db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'WELCOME_PAIR_CD'", pairKey);
            db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
              VALUES (?, 'pair', ?, ?, 'WELCOME_PAIR_CD', '{}', ?, ?)`,
            uid('ef'), pairKey, slot.playerId, exitTime + CONE_HOST_CD_MS, exitTime);
          }
        }
      }
    }
    return { visitorBonus, shieldRefund };
  }

  function findValetRelocateSlot(playerId: string, oldHostId: string, time: number, hotspotIds?: ReadonlySet<string>): SlotRow | null {
    const candidates = db.all<SlotRow>(
      `SELECT s.* FROM slots s
       JOIN players p ON p.id = s.playerId
       LEFT JOIN cars c ON c.parkedSlotId = s.id
       LEFT JOIN lot_cooldowns cd ON cd.playerId = ? AND cd.hostId = s.playerId AND cd.untilAt > ?
       WHERE p.status IN ('active', ?)
         AND s.playerId != ?
         AND s.playerId != ?
         AND c.id IS NULL
         AND cd.untilAt IS NULL`,
      playerId, time, PUBLIC_LOT_STATUS_OPEN, playerId, oldHostId
    );
    if (!candidates.length) return null;
    // 过滤掉旧版“锁位反光锥”（非 welcome 模式）
    const blockedSlotIds = new Set<string>();
    for (const row of db.all<{ targetId: string; payloadJson: string }>(
      "SELECT targetId, payloadJson FROM active_effects WHERE scopeType = 'slot' AND effectType = 'CONE' AND expiresAt > ?", time
    )) {
      let mode = '';
      try { mode = JSON.parse(row.payloadJson || '{}').mode || ''; } catch { /* ignore */ }
      if (mode !== 'welcome') blockedSlotIds.add(row.targetId);
    }
    const open = candidates.filter(s => !blockedSlotIds.has(s.id));
    if (!open.length) return null;
    const hotSet = hotspotIds ?? services.getHotspotIds?.(time);
    const isHot = (hostId: string) => !isPublicLotId(hostId) && (hotSet ? hotSet.has(hostId) : Boolean(services.isHotspotHost?.(hostId, time)));
    // 优先好友非热点普通位 -> 非热点旺位 -> 热点普通位 -> 公共车场空位兜底（绝不抢热点旺位）
    const tier1 = open.filter(s => !isPublicLotId(s.playerId) && !isHot(s.playerId) && s.index > PRIME_SLOT_INDEX);
    const tier2 = open.filter(s => !isPublicLotId(s.playerId) && !isHot(s.playerId) && s.index === PRIME_SLOT_INDEX);
    const tier3 = open.filter(s => !isPublicLotId(s.playerId) && isHot(s.playerId) && s.index > PRIME_SLOT_INDEX);
    const tier4 = open.filter(s => isPublicLotId(s.playerId));
    const pool = tier1.length ? tier1 : tier2.length ? tier2 : tier3.length ? tier3 : tier4;
    if (!pool.length) return null;
    return pool[crypto.randomInt(0, pool.length)];
  }

  function settleCar(car: CarRow, time: number) {
    const cutoff = Math.min(time, car.expiresAt || Infinity, car.valetAt || Infinity);
    const delta = Math.floor((cutoff - car.lastSettleAt) / 60000);
    const minutes = Math.min(delta, CAP_MINUTES - car.settledMinutes);
    if (minutes <= 0) return 0;

    const totalMinutes = car.settledMinutes + minutes;
    const model = modelOf(car);
    // 按车型性格曲线累计差值入账：任意结算间隔与老车升级过渡均严格单调正向
    const totalIncome = (n: number) => parkingIncomeAt(model.inc8h, car.factor || 0, n, model.style);
    const income = totalIncome(totalMinutes) - totalIncome(car.settledMinutes);
    db.run(`UPDATE cars SET settledMinutes = ?, accruedCoin = accruedCoin + ?,
      lastSettleAt = lastSettleAt + ? WHERE id = ?`,
    totalMinutes, income, minutes * 60000, car.id);
    return income;
  }

  function settleToWallet(car: CarRow, time: number) {
    const income = settleCar(car, time);
    const total = Math.floor(car.accruedCoin) + income;
    if (total > 0) {
      const host = db.get('SELECT p.username FROM slots s JOIN players p ON p.id = s.playerId WHERE s.id = ?', car.parkedSlotId);
      db.run('UPDATE players SET coins = coins + ? WHERE id = ?', total, car.playerId);
      pushLedger(car.playerId, 'PARK_INCOME', total, car.id, time, host?.username ?? null);
    }
    return total;
  }

  /** 稳健/均衡夜间巡航补贴：不可剥夺，离场必发（不计入罚金基数、公共车场不发、限定/体验车折半） */
  function settleNightCruiseBonus(car: CarRow, slot: SlotRow | null | undefined, baseIncome: number, exitTime: number) {
    if (!slot || slot.playerId === car.playerId || baseIncome <= 0) return 0;
    const isPublic = isPublicLotId(slot.playerId);
    if (isPublic) return 0;
    const model = modelOf(car);
    const isTempOrSpecial = Boolean((car.expiresAt && car.expiresAt > 0) || isSpecialModelId(car.modelId));
    const { amount } = nightCruiseBonusAmount({
      style: model.style,
      income: baseIncome,
      parkedAt: car.parkedAt,
      exitTime,
      isPublic,
      isTempOrSpecial,
      capMinutes: CAP_MINUTES
    });
    if (amount > 0) {
      const host = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', slot.playerId);
      db.run('UPDATE players SET coins = coins + ? WHERE id = ?', amount, car.playerId);
      pushLedger(car.playerId, 'NIGHT_CRUISE_BONUS', amount, car.id, exitTime, host?.username ?? null);
    }
    return amount;
  }

  function settle(playerIds: ReadonlySet<string> | undefined = undefined) {
    const time = Date.now();
    purgeExpiredCars(time);
    const changes = db.transaction(() => {
      const totals = new Map<string, number>();
      for (const car of db.all<CarRow>(`SELECT * FROM cars WHERE parkedSlotId IS NOT NULL
        AND settledMinutes < ? AND lastSettleAt <= ?`, CAP_MINUTES, time - 60000)) {
        if (playerIds && !playerIds.has(car.playerId)) continue;
        const income = settleCar(car, time);
        if (income) totals.set(car.playerId, (totals.get(car.playerId) || 0) + income);
      }
      if (totals.size) trimHistory('ledger', LEDGER_MAX_ROWS);
      return totals;
    });
    for (const [playerId, amount] of changes) {
      sendSse({ type: 'income', amount, total: db.get('SELECT coins FROM players WHERE id = ?', playerId).coins }, playerId);
    }
  }

  const releaseCar = (carId: string) => clearParking(db, carId);

  function movement<Reason extends string>(slot: SlotRow, car: CarRow, direction: MovementEvent<CarModel>['direction'], reason: Reason) {
    return {
      type: 'movement' as const, id: uid('move'), direction, reason, slotId: slot.id, slotIndex: slot.index,
      lotOwnerId: slot.playerId, valetAt: car.valetAt,
      valetMode: (car.valetMode === 'relocate' ? 'relocate' : 'return') as ValetMode,
      valetFree: Boolean(car.valetFree),
      expiresAt: car.expiresAt || 0, parkingId: car.parkingId, carId: car.id, carOwnerId: car.playerId, model: modelOf(car)
    };
  }

  function purgeExpiredCars(now = Date.now()) {
    const expired = db.all<CarRow>(carsWithContext + `
      WHERE (c.expiresAt > 0 AND c.expiresAt <= ?) OR (c.valetAt > 0 AND c.valetAt <= ?)
      ORDER BY CASE WHEN c.expiresAt = 0 THEN c.valetAt WHEN c.valetAt = 0 THEN c.expiresAt
        ELSE MIN(c.expiresAt, c.valetAt) END, c.valetAt > 0 AND (c.expiresAt = 0 OR c.expiresAt > c.valetAt)`, now, now);
    if (!expired.length) return 0;
    // 在进入外层事务前预取一次当日热点，避免 08:00 跨日换届在事务内重入事务，并消除 N+1 热点查询
    const hasRelocate = expired.some(c => c.valetAt > 0 && c.valetMode === 'relocate');
    const hotspotIds = hasRelocate ? services.getHotspotIds?.(now) : undefined;
    const returns: MovementEvent<CarModel>[] = [];
    const notifications: { playerId: string; modelName: string; income: number; moveEvent: MovementEvent<CarModel> | null }[] = [];
    db.transaction(() => {
      for (const car of expired) {
        let income = 0;
        let moveEvent: MovementEvent<CarModel> | null = null;
        if (car.parkedSlotId) {
          const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
          if (slot && car.valetAt && (!car.expiresAt || car.valetAt < car.expiresAt)) {
            const ownerName = car.ownerUsername || '好友';
            const gross = settleToWallet(car, car.valetAt);
            const requestedMode: ValetMode = car.valetMode === 'relocate' ? 'relocate' : 'return';
            const isFreeValet = Boolean(car.valetFree);
            const parkedMin = Math.floor((car.valetAt - car.parkedAt) / 60000);
            let skillBonus = 0;
            if (car.modelId === 'sp02' && slot.playerId !== car.playerId && parkedMin >= SPECIAL_MODEL_MAP.sp02.skill.params.escortMinMinutes && gross > 0) {
              const bonus = Math.floor(gross * SPECIAL_MODEL_MAP.sp02.skill.params.escortBonusRate);
              if (bonus > 0) {
                skillBonus = bonus;
                db.run('UPDATE players SET coins = coins + ? WHERE id = ?', bonus, car.playerId);
                pushLedger(car.playerId, 'SKILL_BONUS', bonus, 'sp02-escort', car.valetAt);
              }
            } else if (car.modelId === 'sp_xmas' && slot.playerId !== car.playerId && parkedMin >= SPECIAL_MODEL_MAP.sp_xmas.skill.params.minMinutes && gross > 0) {
              const p = SPECIAL_MODEL_MAP.sp_xmas.skill.params;
              const dayKey = localDayKey(car.valetAt);
              const usedKey = `xmasAirdrop:${car.playerId}:${dayKey}`;
              const used = Number(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', usedKey)?.value || 0);
              if (used < p.dailyLimit) {
                db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', usedKey, String(used + 1));
                const bonus = Math.floor(gross * p.ownerBonusRate);
                const hostRow = !isPublicLotId(slot.playerId)
                  ? db.get<{ username: string; maxActiveCars: number }>('SELECT username, maxActiveCars FROM players WHERE id = ?', slot.playerId)
                  : null;
                const hostCap = hostRow ? Math.round(fleetEconomyIndex(slot.playerId, hostRow.maxActiveCars || 2) * p.hostGiftCapRate) : 0;
                const hostGift = hostRow ? Math.min(hostCap, Math.floor(gross * p.hostGiftRate)) : 0;
                if (bonus > 0) {
                  skillBonus = bonus;
                  db.run('UPDATE players SET coins = coins + ? WHERE id = ?', bonus, car.playerId);
                  pushLedger(car.playerId, 'SKILL_BONUS', bonus, 'sp_xmas-bonus', car.valetAt);
                }
                if (hostGift > 0 && hostRow) {
                  const hostName = hostRow.username || '好友';
                  db.run('UPDATE players SET coins = coins + ? WHERE id = ?', hostGift, slot.playerId);
                  pushLedger(slot.playerId, 'SKILL_BONUS', hostGift, 'sp_xmas-socks', car.valetAt, ownerName);
                  pushFeed('SPECIAL_SKILL', car.playerId, ownerName, slot.playerId, hostName,
                    `🎅 ${ownerName} 的涡轮雪橇由代驾离场时从 ${hostName} 家烟囱塞进一笔 +${hostGift.toLocaleString('zh-CN')} 金币的圣诞袜小礼！`, car.valetAt);
                }
              }
            }
            const perks = settleSafeExitPerks(car, slot, gross, car.valetAt, ownerName);
            const nightBonus = settleNightCruiseBonus(car, slot, gross, car.valetAt);
            const cooldownBase = requestedMode === 'relocate' ? Math.max(car.valetAt, now) : car.valetAt;
            recordExitCooldown(car.playerId, slot.playerId, cooldownBase);

            const canRelocate = requestedMode === 'relocate' && (!car.expiresAt || car.expiresAt > now);
            const nextSlot = canRelocate ? findValetRelocateSlot(car.playerId, slot.playerId, now, hotspotIds) : null;
            const effectiveMode: ValetMode = nextSlot ? 'relocate' : 'return';
            const fee = isFreeValet ? 0 : valetFee(gross, effectiveMode, car.valetDiscount || 0);
            if (fee > 0) {
              db.run('UPDATE players SET coins = coins - ? WHERE id = ?', fee, car.playerId);
              pushLedger(car.playerId, 'VALET_FEE', -fee, car.id, car.valetAt);
            }
            recordParkingHistory(slot, car, ownerName, car.valetAt, gross + skillBonus + perks.visitorBonus + nightBonus, 0, 'valet', false, fee);
            releaseCar(car.id);
            returns.push({ ...movement(slot, car, 'out', 'valet'), by: '代驾' });

            const nightBonusNote = nightBonus > 0 ? `，🌙 夜间巡航补贴 +${nightBonus.toLocaleString('zh-CN')}` : '';
            if (nextSlot) {
              const ownerRow = db.get<{ unlockedModels: string }>('SELECT unlockedModels FROM players WHERE id = ?', car.playerId);
              const bonusPct = pokedexBonusPct(parseUnlockedCount(ownerRow?.unlockedModels));
              const isPublic = isPublicLotId(nextSlot.playerId);
              const isHot = !isPublic && (hotspotIds ? hotspotIds.has(nextSlot.playerId) : Boolean(services.isHotspotHost?.(nextSlot.playerId, now)));
              const isPrime = !isPublic && nextSlot.index === PRIME_SLOT_INDEX;
              const factor = parkingBoostBps(slotMultiplier(isHot, isPrime, isPublic), bonusPct);
              const newParkingId = uid('park');
              db.run(`UPDATE cars SET valetAt = 0, valetMode = 'return', valetFree = 0, parkingId = ?, parkedSlotId = ?,
                parkedAt = ?, lastSettleAt = ?, settledMinutes = 0, accruedCoin = 0, factor = ?, lastSlotId = ?, lastParkAt = ?
                WHERE id = ?`,
              newParkingId, nextSlot.id, now, now, factor, nextSlot.id, now, car.id);
              const nextHostName = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', nextSlot.playerId)?.username || '好友';
              pushFeed('VALET_RETURN', null, '系统', car.playerId, ownerName,
                `🚕 预约代驾已结算 ${ownerName} 的 ${modelOf(car).name}（收入 ${gross.toLocaleString('zh-CN')}${nightBonusNote}，代驾费 ${fee.toLocaleString('zh-CN')}），并自动挪至 ${nextHostName} 的 ${nextSlot.index + 1} 号位续停！`, car.valetAt);
              returns.push({ ...movement(nextSlot, { ...car, parkingId: newParkingId, valetAt: 0 }, 'in', 'park'), by: '代驾' });
            } else {
              const fallbackNote = requestedMode === 'relocate' ? '未找到合适空位，已送回库（按回库 8% 计费）' : '已送回库';
              pushFeed('VALET_RETURN', null, '系统', car.playerId, ownerName,
                `🛵 预约代驾${fallbackNote}：${ownerName} 的 ${modelOf(car).name}（本趟收入 ${gross.toLocaleString('zh-CN')}${nightBonusNote}，代驾费 ${fee.toLocaleString('zh-CN')}）`, car.valetAt);
            }
            if (!car.expiresAt || car.expiresAt > now) continue;
          } else {
            income = settleToWallet(car, car.expiresAt);
            const ownerName = car.ownerUsername || '好友';
            const perks = slot && slot.playerId !== car.playerId
              ? settleSafeExitPerks(car, slot, income, car.expiresAt, ownerName)
              : { visitorBonus: 0, shieldRefund: 0 };
            const nightBonus = slot && slot.playerId !== car.playerId
              ? settleNightCruiseBonus(car, slot, income, car.expiresAt)
              : 0;
            if (slot && slot.playerId !== car.playerId) {
              recordParkingHistory(slot, car, ownerName, car.expiresAt, income + perks.visitorBonus + nightBonus, 0, 'admin');
            }
            income += nightBonus;
            if (slot) moveEvent = { ...movement(slot, car, 'out', 'expired'), by: '系统' };
          }
        }
        db.run("DELETE FROM active_effects WHERE scopeType = 'car' AND targetId = ?", car.id);
        db.run('DELETE FROM cars WHERE id = ?', car.id);
        notifications.push({ playerId: car.playerId, modelName: modelOf(car).name, income, moveEvent });
      }
      trimHistory('ledger', LEDGER_MAX_ROWS);
    });
    for (const n of notifications) {
      if (n.moveEvent) sendSse(n.moveEvent);
      sendSse({ type: 'car-expired', modelName: n.modelName, income: n.income }, n.playerId);
    }
    for (const event of returns) sendSse(event);
    if (notifications.length || returns.length) services.syncPublicLots?.(now);
    return notifications.length;
  }

  return { settleCar, settleToWallet, settleNightCruiseBonus, settle, settleSafeExitPerks, findValetRelocateSlot, releaseCar, movement, purgeExpiredCars };
}
