import {
  PRIME_SLOT_INDEX, applyReportPrd, enforcementQuote, nextReportLuckBps, nightReportProfile
} from '../shared/economy';
import { isPublicLotId } from '../shared/public-lots';
import { specialModsForCar } from '../shared/special-cars';
import { legacyParkingIncomeAt, modelOf } from './catalog';
import { createParkingRecords } from './parking-records';
import type { CarRow, GameServices, SlotRow } from './service-types';
import { claimReturn } from './shop';
import { clearParking } from './vehicle-settlement';
import { beijingDayStartMs } from './vehicle-views';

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

interface ReplayEvent {
  createdAt: number;
  seq: number;
  succeeded: boolean;
  active: boolean;
  baseCond: number;
}

// Called inside v28 migration transaction to replay today's free report history into players.reportLuckBps.
export function backfillTodayReportLuck(db: GameServices['db'], now = Date.now()) {
  const dayStart = beijingDayStartMs(now);
  const dayEnd = dayStart + 86_400_000;
  const tableSet = new Set(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map(r => r.name));
  if (!tableSet.has('players')) return { dayStart, updatedPlayers: 0, events: 0 };
  const playerCols = db.all<{ name: string }>('PRAGMA table_info(players)').map(c => c.name);
  if (!playerCols.includes('reportLuckBps')) return { dayStart, updatedPlayers: 0, events: 0 };

  const playerIds = new Set(db.all<{ id: string }>('SELECT id FROM players').map(r => r.id));
  const hasReports = tableSet.has('reports');
  const hasLedger = tableSet.has('ledger');
  const hasCars = tableSet.has('cars');
  const hasSlots = tableSet.has('slots');
  const historyCols = tableSet.has('parking_history')
    ? db.all<{ name: string }>('PRAGMA table_info(parking_history)').map(c => c.name)
    : [];
  const hasHistory =
    historyCols.includes('hostId') &&
    historyCols.includes('slotIndex') &&
    historyCols.includes('carId') &&
    historyCols.includes('modelId') &&
    historyCols.includes('parkedAt') &&
    historyCols.includes('leftAt') &&
    historyCols.includes('exitReason');

  const eventsByPlayer = new Map<string, ReplayEvent[]>();
  const pushEvent = (playerId: string, ev: ReplayEvent) => {
    if (!playerIds.has(playerId)) return;
    let list = eventsByPlayer.get(playerId);
    if (!list) {
      list = [];
      eventsByPlayer.set(playerId, list);
    }
    list.push(ev);
  };

  let seq = 0;

  // 1) 今日免费举报成功（排除 rb_ 随手拍加急单）
  if (hasReports) {
    const reports = db.all<{
      reporterId: string;
      carOwnerId: string;
      hostId: string;
      createdAt: number;
      poolCredit: number;
    }>(
      `SELECT reporterId, carOwnerId, hostId, createdAt, poolCredit
       FROM reports
       WHERE createdAt >= ? AND createdAt <= ? AND id NOT LIKE 'rb_%'
       ORDER BY createdAt ASC, rowid ASC`,
      dayStart, dayEnd
    );
    for (const r of reports) {
      const ph = hasHistory
        ? db.get<{ hostId: string; slotIndex: number; modelId: string; parkedAt: number; leftAt: number }>(
          `SELECT hostId, slotIndex, modelId, parkedAt, leftAt
           FROM parking_history
           WHERE hostId = ? AND leftAt = ? AND exitReason = 'report'
             AND (visitorId = ? OR visitorId IS NULL)
           ORDER BY rowid DESC LIMIT 1`,
          r.hostId, r.createdAt, r.carOwnerId
        )
        : undefined;
      if (ph) {
        const model = modelOf({ modelId: ph.modelId });
        const q = enforcementQuote({
          ...model,
          parkedMs: Math.max(0, ph.leftAt - ph.parkedAt),
          boostBps: 10000,
          isPrime: isPublicLotId(ph.hostId) || ph.slotIndex === PRIME_SLOT_INDEX,
          mods: specialModsForCar(ph.modelId, false),
          nightProfile: nightReportProfile(r.createdAt)
        }).report;
        const prd = applyReportPrd(q.successRate, q.driftRate, 0);
        pushEvent(r.reporterId, {
          createdAt: r.createdAt,
          seq: seq++,
          succeeded: true,
          active: prd.active,
          baseCond: prd.baseCond
        });
      } else {
        const night = nightReportProfile(r.createdAt);
        const isBigFish = Number(r.poolCredit || 0) > 0;
        const active = isBigFish ? night.isNight : true;
        const baseCond = isBigFish ? night.successCap : 0.50 * night.successCap;
        pushEvent(r.reporterId, {
          createdAt: r.createdAt,
          seq: seq++,
          succeeded: true,
          active,
          baseCond
        });
      }
    }
  }

  // 2) 今日免费举报普通失败（免责券失败不写入 REPORT_FAILURE，天然排除）
  if (hasLedger) {
    const failures = db.all<{ playerId: string; ref: string | null; createdAt: number }>(
      `SELECT playerId, ref, createdAt
       FROM ledger
       WHERE type = 'REPORT_FAILURE' AND amount < 0 AND createdAt >= ? AND createdAt <= ?
       ORDER BY createdAt ASC, rowid ASC`,
      dayStart, dayEnd
    );
    for (const f of failures) {
      let stay: { hostId: string; slotIndex: number; modelId: string; parkedAt: number } | undefined;
      if (f.ref && hasHistory) {
        stay = db.get<{ hostId: string; slotIndex: number; modelId: string; parkedAt: number }>(
          `SELECT hostId, slotIndex, modelId, parkedAt
           FROM parking_history
           WHERE carId = ? AND parkedAt <= ? AND leftAt >= ?
           ORDER BY parkedAt DESC LIMIT 1`,
          f.ref, f.createdAt, f.createdAt
        );
      }
      if (!stay && f.ref && hasCars && hasSlots) {
        stay = db.get<{ hostId: string; slotIndex: number; modelId: string; parkedAt: number }>(
          `SELECT s.playerId AS hostId, s."index" AS slotIndex, c.modelId, c.parkedAt
           FROM cars c JOIN slots s ON s.id = c.parkedSlotId
           WHERE c.id = ? AND c.parkedAt > 0 AND c.parkedAt <= ?`,
          f.ref, f.createdAt
        );
      }
      if (stay) {
        const model = modelOf({ modelId: stay.modelId });
        const night = nightReportProfile(f.createdAt);
        const q = enforcementQuote({
          ...model,
          parkedMs: Math.max(0, f.createdAt - stay.parkedAt),
          boostBps: 10000,
          isPrime: isPublicLotId(stay.hostId) || stay.slotIndex === PRIME_SLOT_INDEX,
          mods: specialModsForCar(stay.modelId, false),
          nightProfile: night
        }).report;
        const prd = applyReportPrd(q.successRate, q.driftRate, 0);
        const baseCond = prd.active ? prd.baseCond : (night.isNight ? night.successCap : 0.55);
        pushEvent(f.playerId, {
          createdAt: f.createdAt,
          seq: seq++,
          succeeded: false,
          active: true,
          baseCond
        });
      } else {
        const carRow = f.ref && hasCars
          ? db.get<{ modelId: string }>('SELECT modelId FROM cars WHERE id = ?', f.ref)
          : undefined;
        const style = carRow ? modelOf({ modelId: carRow.modelId }).style : undefined;
        const night = nightReportProfile(f.createdAt);
        const baseCond = (style === 'A' ? 0.44 : 0.55) * night.successCap;
        pushEvent(f.playerId, {
          createdAt: f.createdAt,
          seq: seq++,
          succeeded: false,
          active: true,
          baseCond
        });
      }
    }
  }

  let updatedPlayers = 0;
  let totalEvents = 0;
  for (const [playerId, list] of eventsByPlayer) {
    list.sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
    let luckBps = 0;
    for (const ev of list) {
      if (!ev.active) continue;
      luckBps = nextReportLuckBps(luckBps, ev.baseCond, ev.succeeded);
      totalEvents++;
    }
    if (luckBps !== 0) {
      db.run('UPDATE players SET reportLuckBps = ? WHERE id = ?', luckBps, playerId);
      updatedPlayers++;
    }
  }
  return { dayStart, updatedPlayers, events: totalEvents };
}
