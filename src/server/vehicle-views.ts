import { BOOST_BPS, parkingFine } from '../shared/economy';
import { modelOf } from './catalog';
import type { CarRow } from './service-types';

export function localDayKey(time: number) {
  const d = new Date(time);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function localWeekKey(time: number) {
  const d = new Date(time);
  const day = (d.getDay() + 6) % 7; // Monday = 0
  const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  return localDayKey(mon.getTime());
}

export function displayParkName(username: string, parkName: string | null | undefined) {
  const custom = String(parkName || '').trim();
  return custom || (username + '的停车场');
}

export const carsWithContext = `
  SELECT c.*, owner.username AS ownerUsername, host.id AS parkedAtOwnerId, host.username AS parkedAtOwner,
    host.parkName AS parkedAtParkName, s."index" AS slotIndex
  FROM cars c JOIN players owner ON owner.id = c.playerId
  LEFT JOIN slots s ON s.id = c.parkedSlotId LEFT JOIN players host ON host.id = s.playerId`;

export function carView(car: CarRow) {
  const m = modelOf(car);
  const boost = (car.factor || 0) / BOOST_BPS;
  return {
    id: car.id, playerId: car.playerId, ownerId: car.playerId,
    ownerUsername: car.ownerUsername, ownerNickname: car.ownerUsername,
    modelId: car.modelId, model: m, createdAt: car.createdAt,
    status: car.parkedSlotId ? 'PARKED' : 'IDLE', accruedCoin: car.accruedCoin,
    settledMinutes: car.settledMinutes, factor: car.factor > 0 ? Number((m.multiplier * boost).toFixed(2)) : 0,
    boostBps: car.factor || 0, parkedAt: car.parkedAt,
    parkedSlotId: car.parkedSlotId, parkedAtOwnerId: car.parkedAtOwnerId || null,
    parkedAtOwner: car.parkedAtOwner || '',
    parkedAtParkName: car.parkedAtOwner ? displayParkName(car.parkedAtOwner, car.parkedAtParkName) : '',
    slotIndex: car.slotIndex,
    lastSlotId: car.lastSlotId || null, lastParkAt: car.lastParkAt || 0,
    expiresAt: car.expiresAt || 0, isTemporary: Boolean(car.expiresAt && car.expiresAt > 0)
  };
}

export function ticketPenalty(car: Pick<CarRow, 'modelId' | 'parkedAt'>, time: number) {
  return parkingFine(modelOf(car).fine8h, time - car.parkedAt);
}
