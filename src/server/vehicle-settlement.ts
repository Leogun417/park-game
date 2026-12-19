import { valetFee } from '../shared/valet';
import { SPECIAL_MODEL_MAP } from '../shared/special-cars';
import type { MovementEvent } from '../shared/movement';
import type { CarModel, CarRow, GameServices, SlotRow } from './service-types';

export function clearParking(db: GameServices['db'], carId: string) {
  db.run(`UPDATE cars SET driftUntil = 0, driftCount = 0, valetAt = 0, parkingId = NULL, parkedSlotId = NULL, parkedAt = 0, lastSettleAt = 0,
    settledMinutes = 0, accruedCoin = 0, factor = 0 WHERE id = ?`, carId);
  db.run("DELETE FROM active_effects WHERE scopeType = 'car' AND targetId = ?", carId);
}

export function createVehicleSettlement(services: Pick<GameServices,
  'recordExitCooldown' | 'CAP_MINUTES' | 'LEDGER_MAX_ROWS' | 'carsWithContext' | 'db' | 'modelOf' | 'parkingIncomeAt' | 'pushFeed' | 'pushLedger' | 'recordParkingHistory' | 'sendSse' | 'trimHistory' | 'uid'
>) {
  const { recordExitCooldown, CAP_MINUTES, LEDGER_MAX_ROWS, carsWithContext, db, modelOf, parkingIncomeAt, pushFeed, pushLedger, recordParkingHistory, sendSse, trimHistory, uid } = services;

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
      lotOwnerId: slot.playerId, valetAt: car.valetAt, parkingId: car.parkingId, carId: car.id, carOwnerId: car.playerId, model: modelOf(car)
    };
  }

  function purgeExpiredCars(now = Date.now()) {
    const expired = db.all<CarRow>(carsWithContext + `
      WHERE (c.expiresAt > 0 AND c.expiresAt <= ?) OR (c.valetAt > 0 AND c.valetAt <= ?)
      ORDER BY CASE WHEN c.expiresAt = 0 THEN c.valetAt WHEN c.valetAt = 0 THEN c.expiresAt
        ELSE MIN(c.expiresAt, c.valetAt) END, c.valetAt > 0 AND (c.expiresAt = 0 OR c.expiresAt > c.valetAt)`, now, now);
    if (!expired.length) return 0;
    const returns: MovementEvent<CarModel>[] = [];
    const notifications: { playerId: string; modelName: string; income: number; moveEvent: MovementEvent<CarModel> | null }[] = [];
    db.transaction(() => {
      for (const car of expired) {
        let income = 0;
        let moveEvent: MovementEvent<CarModel> | null = null;
        if (car.parkedSlotId) {
          const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
          if (slot && car.valetAt && (!car.expiresAt || car.valetAt < car.expiresAt)) {
            const gross = settleToWallet(car, car.valetAt);
            const isFreeValet = car.modelId === 'sp02';
            const fee = isFreeValet ? 0 : valetFee(gross);
            if (fee > 0) {
              db.run('UPDATE players SET coins = coins - ? WHERE id = ?', fee, car.playerId);
              pushLedger(car.playerId, 'VALET_FEE', -fee, car.id, car.valetAt);
            }
            const parkedMin = Math.floor((car.valetAt - car.parkedAt) / 60000);
            let bonus = 0;
            if (car.modelId === 'sp02' && slot.playerId !== car.playerId && parkedMin >= SPECIAL_MODEL_MAP.sp02.skill.params.escortMinMinutes && gross > 0) {
              bonus = Math.floor(gross * SPECIAL_MODEL_MAP.sp02.skill.params.escortBonusRate);
              if (bonus > 0) {
                db.run('UPDATE players SET coins = coins + ? WHERE id = ?', bonus, car.playerId);
                pushLedger(car.playerId, 'SKILL_BONUS', bonus, 'sp02-escort', car.valetAt);
              }
            } else if (car.modelId === 'sp_xmas' && slot.playerId !== car.playerId && parkedMin >= SPECIAL_MODEL_MAP.sp_xmas.skill.params.minMinutes && gross > 0) {
              bonus = Math.floor(gross * SPECIAL_MODEL_MAP.sp_xmas.skill.params.ownerBonusRate);
              if (bonus > 0) {
                db.run('UPDATE players SET coins = coins + ? WHERE id = ?', bonus, car.playerId);
                pushLedger(car.playerId, 'SKILL_BONUS', bonus, 'sp_xmas-bonus', car.valetAt);
              }
            }
            recordExitCooldown(car.playerId, slot.playerId, car.valetAt);
            recordParkingHistory(slot, car, car.ownerUsername || '好友', car.valetAt, gross, 0, 'valet', false, fee);
            releaseCar(car.id);
            // 代驾回库是玩家提前约好的异步动作，当时多半不在游戏里，需要主动提醒本人
            pushFeed('VALET_RETURN', null, '系统', car.playerId, car.ownerUsername || null,
              `🛵 预约代驾已把 ${car.ownerUsername || '好友'} 的 ${modelOf(car).name} 送回库（本趟收入 ${gross.toLocaleString('zh-CN')}，代驾费 ${fee.toLocaleString('zh-CN')}）`, car.valetAt);
            returns.push({ ...movement(slot, car, 'out', 'valet'), by: '代驾' });
            if (!car.expiresAt || car.expiresAt > now) continue;
          } else {
            income = settleToWallet(car, car.expiresAt);
            if (slot && slot.playerId !== car.playerId) {
              recordParkingHistory(slot, car, car.ownerUsername || '好友', car.expiresAt, income, 0, 'admin');
            }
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
    return notifications.length;
  }

  return { settleCar, settleToWallet, settle, releaseCar, movement, purgeExpiredCars };
}
