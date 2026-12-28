import { PRIME_SLOT_INDEX, parkingBoostBps, slotMultiplier } from '../shared/economy';
import { PUBLIC_LOT_STATUS_OPEN, isPublicLotId } from '../shared/public-lots';
import type { MovementEvent } from '../shared/movement';
import type { CarModel, CarRow, GameServices, Request, Response, SlotRow } from './service-types';

type SettleSafeExitPerks = (
  car: CarRow,
  slot: SlotRow,
  gross: number,
  exitTime: number,
  ownerUsername: string
) => { visitorBonus: number; shieldRefund: number };

export interface InactiveScanResult {
  skipped: boolean;
  dayKey: string;
  archivedIds: string[];
  relocated: Array<{ carId: string; ownerId: string; fromHostId: string; toHostId: string; toSlotId: string; income: number }>;
  returned: Array<{ carId: string; ownerId: string; fromHostId: string; income: number }>;
}

export function createInactiveArchive(services: Pick<GameServices,
  'INACTIVE_ARCHIVE_MS' | 'LEDGER_MAX_ROWS' | 'carsWithContext' | 'crypto' | 'db' | 'localDayKey'
  | 'modelOf' | 'movement' | 'ok' | 'pokedexBonusPct' | 'purgeExpiredCars' | 'pushFeed'
  | 'recordParkingHistory' | 'releaseCar' | 'requireAdmin' | 'sendSse' | 'settleToWallet' | 'settleNightCruiseBonus'
  | 'streams' | 'trimHistory' | 'uid'
> & {
  settleSafeExitPerks: SettleSafeExitPerks;
  isHotspotHost?: (playerId: string, time: number) => boolean;
  syncPublicLots?: (now?: number, options?: { broadcast?: boolean }) => unknown;
}) {
  const {
    INACTIVE_ARCHIVE_MS, LEDGER_MAX_ROWS, carsWithContext, crypto, db, localDayKey,
    modelOf, movement, ok, pokedexBonusPct, purgeExpiredCars, pushFeed,
    recordParkingHistory, releaseCar, requireAdmin, sendSse, settleToWallet, settleNightCruiseBonus,
    streams, trimHistory, uid, settleSafeExitPerks
  } = services;

  function parseUnlockedCount(raw: unknown): number {
    if (!raw || typeof raw !== 'string') return 0;
    return raw.split(',').filter(Boolean).length;
  }

  function findRelocateSlot(playerId: string, oldHostId: string, time: number, hotspotIds: ReadonlySet<string>): SlotRow | null {
    const queryCandidates = (respectCooldown: boolean) => respectCooldown
      ? db.all<SlotRow>(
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
        )
      : db.all<SlotRow>(
          `SELECT s.* FROM slots s
           JOIN players p ON p.id = s.playerId
           LEFT JOIN cars c ON c.parkedSlotId = s.id
           WHERE p.status IN ('active', ?)
             AND s.playerId != ?
             AND s.playerId != ?
             AND c.id IS NULL`,
          PUBLIC_LOT_STATUS_OPEN, playerId, oldHostId
        );

    const blockedSlotIds = new Set<string>();
    for (const row of db.all<{ targetId: string; payloadJson: string }>(
      "SELECT targetId, payloadJson FROM active_effects WHERE scopeType = 'slot' AND effectType = 'CONE' AND expiresAt > ?", time
    )) {
      let mode = '';
      try { mode = JSON.parse(row.payloadJson || '{}').mode || ''; } catch { /* ignore */ }
      if (mode !== 'welcome') blockedSlotIds.add(row.targetId);
    }

    const pickFrom = (candidates: SlotRow[]) => {
      const open = candidates.filter(s => !blockedSlotIds.has(s.id));
      if (!open.length) return null;
      const isHot = (hostId: string) => !isPublicLotId(hostId) && hotspotIds.has(hostId);
      // 优先好友非热点普通位 -> 非热点旺位 -> 热点普通位 -> 热点旺位 -> 公共车场空位兜底
      const tier1 = open.filter(s => !isPublicLotId(s.playerId) && !isHot(s.playerId) && s.index > PRIME_SLOT_INDEX);
      const tier2 = open.filter(s => !isPublicLotId(s.playerId) && !isHot(s.playerId) && s.index === PRIME_SLOT_INDEX);
      const tier3 = open.filter(s => !isPublicLotId(s.playerId) && isHot(s.playerId) && s.index > PRIME_SLOT_INDEX);
      const tier4 = open.filter(s => !isPublicLotId(s.playerId) && isHot(s.playerId) && s.index === PRIME_SLOT_INDEX);
      const tier5 = open.filter(s => isPublicLotId(s.playerId));
      const pool = tier1.length ? tier1 : tier2.length ? tier2 : tier3.length ? tier3 : tier4.length ? tier4 : tier5;
      if (!pool.length) return null;
      return pool[crypto.randomInt(0, pool.length)];
    };

    return pickFrom(queryCandidates(true)) ?? pickFrom(queryCandidates(false));
  }

  function scanInactivePlayers(now = Date.now(), options: { force?: boolean } = {}): InactiveScanResult {
    const force = Boolean(options.force);
    const dayKey = localDayKey(now);
    if (!force) {
      const lastDay = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'inactiveArchiveScanDay'")?.value;
      if (lastDay === dayKey) {
        return { skipped: true, dayKey, archivedIds: [], relocated: [], returned: [] };
      }
    }

    purgeExpiredCars(now);

    // 在进入事务前读取当前热点集合，避免事务内触发 getDailyHotspots 的嵌套 db.transaction
    const hotspotIds = new Set<string>(
      db.all<{ id: string }>("SELECT id FROM players WHERE status = 'active'")
        .map(p => p.id)
        .filter(id => Boolean(services.isHotspotHost?.(id, now)))
    );

    const cutoff = now - INACTIVE_ARCHIVE_MS;
    const moveEvents: MovementEvent<CarModel>[] = [];
    const relocated: InactiveScanResult['relocated'] = [];
    const returned: InactiveScanResult['returned'] = [];
    let archivedIds: string[] = [];
    let skipped = false;

    db.transaction(() => {
      if (!force) {
        const lastDay = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'inactiveArchiveScanDay'")?.value;
        if (lastDay === dayKey) {
          skipped = true;
          return;
        }
      }
      db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('inactiveArchiveScanDay', ?)", dayKey);

      const inactive = db.all<{ id: string; username: string }>(
        `SELECT id, username FROM players
         WHERE status = 'active'
           AND MAX(lastActionAt, lastLoginAt, createdAt) < ?
         ORDER BY createdAt, id`,
        cutoff
      );
      if (!inactive.length) return;

      const inactiveMap = new Map(inactive.map(p => [p.id, p.username]));
      archivedIds = inactive.map(p => p.id);

      // 1) 先统一标记为 archived 并失效旧会话，避免同批次待封存车场被误选为安置空位
      for (const p of inactive) {
        db.run("UPDATE players SET status = 'archived' WHERE id = ?", p.id);
        db.run('DELETE FROM sessions WHERE playerId = ?', p.id);
      }

      // 2) 结算并释放被封存玩家自己停在外面的车（同时腾出活跃好友车场的车位供后续安置）
      for (const p of inactive) {
        const ownParked = db.all<CarRow>(carsWithContext + ' WHERE c.playerId = ? AND c.parkedSlotId IS NOT NULL', p.id);
        for (const car of ownParked) {
          const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
          const gross = settleToWallet(car, now);
          if (slot && slot.playerId !== car.playerId) {
            const perks = settleSafeExitPerks(car, slot, gross, now, p.username);
            const nightBonus = settleNightCruiseBonus(car, slot, gross, now);
            recordParkingHistory(slot, car, p.username, now, gross + perks.visitorBonus + nightBonus, 0, 'admin');
          }
          releaseCar(car.id);
          if (slot) moveEvents.push({ ...movement(slot, car, 'out', 'archive'), by: '系统' });
        }
      }

      // 3) 处理停在被封存车场上的外来车辆：结算当前收益后自动寻找其他活跃车场空位安置，无空位则回库
      for (const host of inactive) {
        const visitorCars = db.all<CarRow>(
          carsWithContext + `
            WHERE s.playerId = ? AND c.playerId != ?
            ORDER BY c.parkedAt ASC, c.id ASC`,
          host.id, host.id
        );
        for (const car of visitorCars) {
          if (inactiveMap.has(car.playerId)) continue;
          const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
          if (!slot) continue;
          const ownerName = car.ownerUsername || '好友';
          const modelName = modelOf(car).name;
          const gross = settleToWallet(car, now);
          const perks = settleSafeExitPerks(car, slot, gross, now, ownerName);
          const nightBonus = settleNightCruiseBonus(car, slot, gross, now);
          const totalIncome = gross + perks.visitorBonus + nightBonus;
          recordParkingHistory(slot, car, ownerName, now, totalIncome, 0, 'admin');
          releaseCar(car.id);
          moveEvents.push({ ...movement(slot, car, 'out', 'archive'), by: '系统' });

          const nextSlot = findRelocateSlot(car.playerId, host.id, now, hotspotIds);
          if (nextSlot) {
            const ownerRow = db.get<{ unlockedModels: string }>('SELECT unlockedModels FROM players WHERE id = ?', car.playerId);
            const bonusPct = pokedexBonusPct(parseUnlockedCount(ownerRow?.unlockedModels));
            const isPublic = isPublicLotId(nextSlot.playerId);
            const isHot = !isPublic && hotspotIds.has(nextSlot.playerId);
            const isPrime = !isPublic && nextSlot.index === PRIME_SLOT_INDEX;
            const factor = parkingBoostBps(slotMultiplier(isHot, isPrime, isPublic), bonusPct);
            const newParkingId = uid('park');
            db.run(`UPDATE cars SET valetAt = 0, valetMode = 'return', valetFree = 0, parkingId = ?, parkedSlotId = ?,
              parkedAt = ?, lastSettleAt = ?, settledMinutes = 0, accruedCoin = 0, factor = ?, lastSlotId = ?, lastParkAt = ?
              WHERE id = ?`,
            newParkingId, nextSlot.id, now, now, factor, nextSlot.id, now, car.id);
            const nextHostName = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', nextSlot.playerId)?.username || '好友';
            const incomeNote = totalIncome > 0 ? `（已结算 +${totalIncome.toLocaleString('zh-CN')} 金币）` : '';
            pushFeed('AUTO_ARCHIVE', null, '系统', car.playerId, ownerName,
              `📦 ${host.username} 超过 1 天未活动已封存，${ownerName} 的 ${modelName}${incomeNote}已自动安置到 ${nextHostName} 的 ${nextSlot.index + 1} 号位`, now);
            moveEvents.push({ ...movement(nextSlot, { ...car, parkingId: newParkingId, valetAt: 0 }, 'in', 'park'), by: '系统' });
            relocated.push({ carId: car.id, ownerId: car.playerId, fromHostId: host.id, toHostId: nextSlot.playerId, toSlotId: nextSlot.id, income: totalIncome });
          } else {
            const incomeNote = totalIncome > 0 ? `（已结算 +${totalIncome.toLocaleString('zh-CN')} 金币）` : '';
            pushFeed('AUTO_ARCHIVE', null, '系统', car.playerId, ownerName,
              `📦 ${host.username} 超过 1 天未活动已封存，暂无空闲车位，${ownerName} 的 ${modelName}${incomeNote}已安全回库`, now);
            returned.push({ carId: car.id, ownerId: car.playerId, fromHostId: host.id, income: totalIncome });
          }
        }
      }

      trimHistory('ledger', LEDGER_MAX_ROWS);
    });

    if (skipped) {
      return { skipped: true, dayKey, archivedIds: [], relocated: [], returned: [] };
    }

    if (archivedIds.length) {
      const archivedSet = new Set(archivedIds);
      for (const [res, client] of streams) {
        if (archivedSet.has(client.playerId)) {
          streams.delete(res);
          try { res.end(); } catch { /* ignore */ }
        }
      }
      sendSse({ type: 'refresh' });
      if (relocated.length || returned.length) sendSse({ type: 'feed' });
      for (const ev of moveEvents) sendSse(ev);
      services.syncPublicLots?.(now);
    }

    return { skipped: false, dayKey, archivedIds, relocated, returned };
  }

  function adminScanInactive(req: Request, res: Response, url: URL) {
    if (!requireAdmin(req, url, res)) return;
    const summary = scanInactivePlayers(Date.now(), { force: true });
    return ok(res, {
      dayKey: summary.dayKey,
      archivedCount: summary.archivedIds.length,
      archivedIds: summary.archivedIds,
      relocatedCount: summary.relocated.length,
      relocated: summary.relocated,
      returnedCount: summary.returned.length,
      returned: summary.returned
    });
  }

  return { scanInactivePlayers, adminScanInactive };
}
