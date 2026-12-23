import { BOOST_BPS } from '../shared/economy';
import { modelOf } from './catalog';
import type { CarRow } from './service-types';

export const BEIJING_OFFSET_MS = 8 * 3600 * 1000;

function beijingDateParts(time: number) {
  const d = new Date(time + BEIJING_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    dayOfWeek: d.getUTCDay()
  };
}

// 统一按北京时间（UTC+8，无夏令时）切日/切周，彻底避免 Docker UTC 容器偏移 8 小时
export function localDayKey(time: number) {
  const { year, month, day } = beijingDateParts(time);
  return year + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}

export function beijingDayStartMs(time: number) {
  const { year, month, day } = beijingDateParts(time);
  return Date.UTC(year, month, day) - BEIJING_OFFSET_MS;
}

export function beijingWeekStartMs(time: number) {
  const { year, month, day, dayOfWeek } = beijingDateParts(time);
  const offset = (dayOfWeek + 6) % 7; // Monday = 0
  return Date.UTC(year, month, day - offset) - BEIJING_OFFSET_MS;
}

export function beijingMonthStartMs(time: number) {
  const { year, month } = beijingDateParts(time);
  return Date.UTC(year, month, 1) - BEIJING_OFFSET_MS;
}

export function beijingYearStartMs(time: number) {
  const { year } = beijingDateParts(time);
  return Date.UTC(year, 0, 1) - BEIJING_OFFSET_MS;
}

export function localWeekKey(time: number) {
  return localDayKey(beijingWeekStartMs(time));
}

export function displayParkName(username: string, parkName: string | null | undefined) {
  const custom = String(parkName || '').trim();
  return custom || (username + '的停车场');
}

export const carsWithContext = `
  SELECT c.*, (SELECT MAX(hiddenUntil) FROM report_hides h WHERE h.parkingId = c.parkingId) AS hiddenUntil,
    d.id AS dispatchId, d.missionId AS dispatchMissionId, d.endsAt AS dispatchEndsAt, d.rewardCoins AS dispatchRewardCoins,
    owner.username AS ownerUsername, host.id AS parkedAtOwnerId, host.username AS parkedAtOwner,
    host.parkName AS parkedAtParkName, s."index" AS slotIndex
  FROM cars c JOIN players owner ON owner.id = c.playerId
  LEFT JOIN slots s ON s.id = c.parkedSlotId LEFT JOIN players host ON host.id = s.playerId
  LEFT JOIN car_dispatches d ON d.carId = c.id AND d.status = 'ACTIVE'`;

export function carView(car: CarRow) {
  const m = modelOf(car);
  const boost = (car.factor || 0) / BOOST_BPS;
  return {
    id: car.id, playerId: car.playerId, ownerId: car.playerId,
    ownerUsername: car.ownerUsername, ownerNickname: car.ownerUsername,
    modelId: car.modelId, model: m, createdAt: car.createdAt,
    status: car.parkedSlotId ? 'PARKED' : car.dispatchId ? 'DISPATCHED' : 'IDLE',
    dispatch: car.dispatchId ? {
      id: car.dispatchId,
      missionId: car.dispatchMissionId || '',
      endsAt: car.dispatchEndsAt || 0,
      rewardCoins: car.dispatchRewardCoins || 0
    } : null,
    accruedCoin: car.accruedCoin,
    settledMinutes: car.settledMinutes, factor: car.factor > 0 ? Number((m.multiplier * boost).toFixed(2)) : 0,
    boostBps: car.factor || 0, parkedAt: car.parkedAt,
    driftUntil: car.driftUntil, driftCount: car.driftCount || 0, effectivePrice: car.effectivePrice || 0, hiddenUntil: car.hiddenUntil || 0,
    valetAt: car.valetAt, valetMode: (car.valetMode === 'relocate' ? 'relocate' : 'return') as 'relocate' | 'return', valetFree: Boolean(car.valetFree), valetDiscount: car.valetDiscount || 0,
    parkingId: car.parkingId, parkedSlotId: car.parkedSlotId, parkedAtOwnerId: car.parkedAtOwnerId || null,
    parkedAtOwner: car.parkedAtOwner || '',
    parkedAtParkName: car.parkedAtOwner ? displayParkName(car.parkedAtOwner, car.parkedAtParkName) : '',
    slotIndex: car.slotIndex,
    lastSlotId: car.lastSlotId || null, lastParkAt: car.lastParkAt || 0,
    expiresAt: car.expiresAt || 0, isTemporary: Boolean(car.expiresAt && car.expiresAt > 0)
  };
}
