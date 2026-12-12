import { legacyParkingIncomeAt, modelOf } from './catalog';
import { createParkingRecords } from './parking-records';
import type { CarRow, GameServices, SlotRow } from './service-types';
import { claimReturn } from './shop';
import { clearParking } from './vehicle-settlement';

// Called inside the schema upgrade transaction, before the server accepts requests.
export function returnLegacyCars(db: GameServices['db'], time: number, uid: GameServices['uid']) {
  const { pushLedger, recordParkingHistory } = createParkingRecords({ db, uid });
  for (const car of db.all<CarRow>(`SELECT c.*, p.username AS ownerUsername FROM cars c
    JOIN players p ON c.playerId = p.id WHERE c.parkedSlotId IS NOT NULL`)) {
    const slot = db.get<SlotRow & { username: string }>(`SELECT s.*, p.username FROM slots s
      JOIN players p ON p.id = s.playerId WHERE s.id = ?`, car.parkedSlotId)!;
    if (slot.playerId !== car.playerId) {
      const end = Math.min(time, car.expiresAt || Infinity);
      const minutes = Math.floor((end - car.parkedAt) / 60000);
      const due = legacyParkingIncomeAt(modelOf(car), car.factor, minutes);
      // accruedCoin is a pending balance. Top it up to the cumulative quote only once.
      const income = Math.max(car.accruedCoin, due);
      if (income > 0) {
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', income, car.playerId);
        pushLedger(car.playerId, 'PARK_INCOME', income, car.id, end, slot.username);
      }
      recordParkingHistory(slot, car, car.ownerUsername!, end, income, 0, 'admin', true);
    }
    const effects = db.all(`SELECT id, effectType, payloadJson FROM active_effects
      WHERE scopeType='car' AND targetId=? AND ownerId=? AND expiresAt>? AND effectType IN ('INSURE','SHIELD')`,
    car.id, car.playerId, time);
    for (const effect of effects) {
      const itemId = effect.effectType === 'INSURE' ? 'insure' : 'shield';
      const paid = JSON.parse(effect.payloadJson).lastPaidPrice ?? 0;
      db.run('INSERT INTO item_returns(id,playerId,itemId,paid) VALUES (?,?,?,?)', effect.id, car.playerId, itemId, paid);
      claimReturn(db, car.playerId, effect.id, time);
    }
    clearParking(db, car.id);
  }
  db.run('DELETE FROM cars WHERE expiresAt > 0 AND expiresAt <= ?', time);
}
