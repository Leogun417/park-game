import { PUBLIC_SLOT_MULTIPLIER } from '../shared/economy';
import {
  PUBLIC_LOT_MAX_COUNT,
  PUBLIC_LOT_SLOTS_PER_LOT,
  PUBLIC_LOT_STATUS_CLOSED,
  PUBLIC_LOT_STATUS_DRAINING,
  PUBLIC_LOT_STATUS_OPEN,
  isPublicLotId,
  planPublicLotCount,
  publicLotIdForIndex,
  publicLotNameForIndex,
  type PublicLotDemandMetrics,
  type PublicLotPlan
} from '../shared/public-lots';
import type { GameServices } from './service-types';

export interface PublicLotSummary {
  openLots: number;
  drainingLots: number;
  openSlots: number;
  occupiedPublicSlots: number;
  multiplier: number;
  activePlayers: number;
  playerSlots: number;
  maxDemandCars: number;
  parkedCars: number;
  openVacantSlots: number;
  targetOpenLots: number;
  reason: PublicLotPlan['reason'];
}

export interface SyncPublicLotsResult {
  changed: boolean;
  openedIds: string[];
  drainingIds: string[];
  closedIds: string[];
  summary: PublicLotSummary;
}

function lotIndexOf(id: string): number {
  const n = Number(id.slice('public_lot_'.length));
  return Number.isInteger(n) && n > 0 ? n : 999;
}

function formatLotNames(ids: string[]): string {
  const sorted = [...ids].sort((a, b) => lotIndexOf(a) - lotIndexOf(b));
  const indices = sorted.map(lotIndexOf);
  if (indices.length === 1) return publicLotNameForIndex(indices[0]);
  return '市政公共车场 ' + indices.map(n => n + ' 号').join('、');
}

export function createPublicLots(services: Pick<GameServices, 'db' | 'pushFeed' | 'sendSse'>) {
  const { db, pushFeed, sendSse } = services;

  function collectMetrics(now: number): PublicLotDemandMetrics {
    const activePlayers = db.get<{ c: number }>(
      "SELECT count(*) AS c FROM players WHERE status = 'active'"
    )?.c ?? 0;

    const playerSlots = db.get<{ c: number }>(
      `SELECT count(*) AS c FROM slots s
       JOIN players p ON p.id = s.playerId
       WHERE p.status = 'active'`
    )?.c ?? 0;

    const demandRows = db.all<{ maxActiveCars: number; ownedCars: number }>(
      `SELECT p.maxActiveCars,
              (SELECT count(*) FROM cars c WHERE c.playerId = p.id AND (c.expiresAt = 0 OR c.expiresAt > ?)) AS ownedCars
       FROM players p
       WHERE p.status = 'active'`,
      now
    );
    let maxDemandCars = 0;
    for (const r of demandRows) {
      maxDemandCars += Math.min(r.ownedCars || 0, r.maxActiveCars || 2);
    }

    const parkedCars = db.get<{ c: number }>(
      `SELECT count(*) AS c FROM cars c
       JOIN players p ON p.id = c.playerId
       WHERE p.status = 'active' AND c.parkedSlotId IS NOT NULL`
    )?.c ?? 0;

    const blockedSlotIds = new Set<string>();
    for (const row of db.all<{ targetId: string; payloadJson: string }>(
      "SELECT targetId, payloadJson FROM active_effects WHERE scopeType = 'slot' AND effectType = 'CONE' AND expiresAt > ?",
      now
    )) {
      let mode = '';
      try { mode = JSON.parse(row.payloadJson || '{}').mode || ''; } catch { /* ignore */ }
      if (mode !== 'welcome') blockedSlotIds.add(row.targetId);
    }

    const openEmptyRows = db.all<{ id: string }>(
      `SELECT s.id FROM slots s
       JOIN players p ON p.id = s.playerId
       LEFT JOIN cars c ON c.parkedSlotId = s.id
       WHERE p.status IN ('active', ?) AND c.id IS NULL`,
      PUBLIC_LOT_STATUS_OPEN
    );
    let openVacantSlots = 0;
    for (const row of openEmptyRows) {
      if (!blockedSlotIds.has(row.id)) openVacantSlots += 1;
    }

    const currentOpenLots = db.get<{ c: number }>(
      'SELECT count(*) AS c FROM players WHERE status = ?',
      PUBLIC_LOT_STATUS_OPEN
    )?.c ?? 0;

    return {
      activePlayers,
      playerSlots,
      maxDemandCars,
      parkedCars,
      openVacantSlots,
      currentOpenLots
    };
  }

  function ensurePublicLotRecord(index: number, now: number): string {
    const id = publicLotIdForIndex(index);
    const name = publicLotNameForIndex(index);
    const existing = db.get<{ id: string; status: string }>('SELECT id, status FROM players WHERE id = ?', id);
    if (!existing) {
      db.run(
        `INSERT INTO players (id, username, parkName, coins, status, createdAt, lastLoginAt, nicknameChangedAt, pinHash, pinSalt, lastSeenAt, unlockedModels)
         VALUES (?, ?, ?, 0, ?, ?, ?, 0, NULL, '', 0, '')`,
        id, name, name, PUBLIC_LOT_STATUS_OPEN, now, now
      );
      for (let i = 0; i < PUBLIC_LOT_SLOTS_PER_LOT; i++) {
        db.run(
          'INSERT OR IGNORE INTO slots (id, playerId, "index", lastTicketAt) VALUES (?, ?, ?, 0)',
          `s_pub_${index}_${i}`, id, i
        );
      }
    } else if (existing.status !== PUBLIC_LOT_STATUS_OPEN) {
      db.run('UPDATE players SET status = ?, username = ?, parkName = ? WHERE id = ?',
        PUBLIC_LOT_STATUS_OPEN, name, name, id);
    }
    return id;
  }

  function buildSummary(now: number, plan?: PublicLotPlan, metrics?: PublicLotDemandMetrics): PublicLotSummary {
    const m = metrics ?? collectMetrics(now);
    const p = plan ?? planPublicLotCount(m);
    const openLots = db.get<{ c: number }>(
      'SELECT count(*) AS c FROM players WHERE status = ?',
      PUBLIC_LOT_STATUS_OPEN
    )?.c ?? 0;
    const drainingLots = db.get<{ c: number }>(
      'SELECT count(*) AS c FROM players WHERE status = ?',
      PUBLIC_LOT_STATUS_DRAINING
    )?.c ?? 0;
    const occupiedPublicSlots = db.get<{ c: number }>(
      `SELECT count(*) AS c FROM cars c
       JOIN slots s ON s.id = c.parkedSlotId
       JOIN players p ON p.id = s.playerId
       WHERE p.status IN (?, ?)`,
      PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING
    )?.c ?? 0;

    return {
      openLots,
      drainingLots,
      openSlots: openLots * PUBLIC_LOT_SLOTS_PER_LOT,
      occupiedPublicSlots,
      multiplier: PUBLIC_SLOT_MULTIPLIER,
      activePlayers: m.activePlayers,
      playerSlots: m.playerSlots,
      maxDemandCars: m.maxDemandCars,
      parkedCars: m.parkedCars,
      openVacantSlots: m.openVacantSlots,
      targetOpenLots: p.targetOpenLots,
      reason: p.reason
    };
  }

  function syncPublicLots(now = Date.now(), options: { broadcast?: boolean } = {}): SyncPublicLotsResult {
    const openedIds: string[] = [];
    const drainingIds: string[] = [];
    const closedIds: string[] = [];
    const drainedClosedIds: string[] = [];
    const directClosedIds: string[] = [];

    // 快速只读预检：绝大多数时刻供需无变化且无空置 draining 车场，避免空转 BEGIN IMMEDIATE 独占写锁
    const preDrainingEmpty = db.get<{ c: number }>(
      `SELECT count(*) AS c FROM players p
       WHERE p.status = ?
         AND NOT EXISTS (
           SELECT 1 FROM slots s JOIN cars c ON c.parkedSlotId = s.id WHERE s.playerId = p.id
         )`,
      PUBLIC_LOT_STATUS_DRAINING
    )?.c ?? 0;
    const preMetrics = collectMetrics(now);
    const prePlan = planPublicLotCount(preMetrics);
    if (preDrainingEmpty === 0 && prePlan.targetOpenLots === preMetrics.currentOpenLots) {
      return {
        changed: false,
        openedIds,
        drainingIds,
        closedIds,
        summary: buildSummary(now, prePlan, preMetrics)
      };
    }

    const summary = db.transaction(() => {
      // 1) 清理已完全清空的 draining 公共车场 -> closed
      const drainingRows = db.all<{ id: string; parkedCount: number }>(
        `SELECT p.id, count(c.id) AS parkedCount
         FROM players p
         LEFT JOIN slots s ON s.playerId = p.id
         LEFT JOIN cars c ON c.parkedSlotId = s.id
         WHERE p.status = ?
         GROUP BY p.id`,
        PUBLIC_LOT_STATUS_DRAINING
      );
      for (const row of drainingRows) {
        if (row.parkedCount === 0) {
          db.run('UPDATE players SET status = ? WHERE id = ?', PUBLIC_LOT_STATUS_CLOSED, row.id);
          closedIds.push(row.id);
          drainedClosedIds.push(row.id);
        }
      }

      // 2) 采集当前供需并规划目标开放车场数
      const metrics = collectMetrics(now);
      const plan = planPublicLotCount(metrics);
      let openCount = metrics.currentOpenLots;

      // 3) 扩容：优先复用正在 draining 的公共车场，其次按编号 1..MAX 复用 closed 或新建
      if (plan.targetOpenLots > openCount) {
        const stillDraining = db.all<{ id: string }>(
          'SELECT id FROM players WHERE status = ?',
          PUBLIC_LOT_STATUS_DRAINING
        ).sort((a, b) => lotIndexOf(a.id) - lotIndexOf(b.id));

        for (const row of stillDraining) {
          if (openCount >= plan.targetOpenLots) break;
          db.run('UPDATE players SET status = ? WHERE id = ?', PUBLIC_LOT_STATUS_OPEN, row.id);
          openedIds.push(row.id);
          openCount += 1;
        }

        const alreadyOpen = new Set(
          db.all<{ id: string }>('SELECT id FROM players WHERE status = ?', PUBLIC_LOT_STATUS_OPEN).map(r => r.id)
        );
        for (let idx = 1; idx <= PUBLIC_LOT_MAX_COUNT && openCount < plan.targetOpenLots; idx++) {
          const id = publicLotIdForIndex(idx);
          if (alreadyOpen.has(id)) continue;
          ensurePublicLotRecord(idx, now);
          alreadyOpen.add(id);
          openedIds.push(id);
          openCount += 1;
        }
      } else if (plan.targetOpenLots < openCount) {
        // 4) 缩容：优先关闭完全空闲且编号最大的车场；若都有车则将编号最大者置为 draining（绝不踢车）
        const openRows = db.all<{ id: string; parkedCount: number }>(
          `SELECT p.id, count(c.id) AS parkedCount
           FROM players p
           LEFT JOIN slots s ON s.playerId = p.id
           LEFT JOIN cars c ON c.parkedSlotId = s.id
           WHERE p.status = ?
           GROUP BY p.id`,
          PUBLIC_LOT_STATUS_OPEN
        );
        openRows.sort((a, b) => Number(a.parkedCount > 0) - Number(b.parkedCount > 0) || lotIndexOf(b.id) - lotIndexOf(a.id));

        let toShrink = openCount - plan.targetOpenLots;
        for (const row of openRows) {
          if (toShrink <= 0) break;
          if (row.parkedCount === 0) {
            db.run('UPDATE players SET status = ? WHERE id = ?', PUBLIC_LOT_STATUS_CLOSED, row.id);
            closedIds.push(row.id);
            directClosedIds.push(row.id);
          } else {
            db.run('UPDATE players SET status = ? WHERE id = ?', PUBLIC_LOT_STATUS_DRAINING, row.id);
            drainingIds.push(row.id);
          }
          toShrink -= 1;
        }
      }

      const finalMetrics = collectMetrics(now);
      const nextSummary = buildSummary(now, plan, finalMetrics);

      // 5) 将动态扩容 / 缩容变化写入社区动态，让全体玩家都能看到
      const openedSet = new Set(openedIds);
      const effectiveDrainedClosed = drainedClosedIds.filter(id => !openedSet.has(id));

      if (openedIds.length > 0) {
        const addedSlots = openedIds.length * PUBLIC_LOT_SLOTS_PER_LOT;
        const reasonText = plan.reason === 'emergency_vacancy'
          ? '全服可用空位告急'
          : '全服车位需求上升';
        pushFeed(
          'PUBLIC_LOT_EXPAND',
          null,
          '系统',
          null,
          null,
          `市政公共车场动态扩容：${reasonText}，新开放 ${formatLotNames(openedIds)}（+${addedSlots} 车位，现共开放 ${nextSummary.openLots} 个）`,
          now
        );
      }

      if (directClosedIds.length > 0 || drainingIds.length > 0) {
        const actions: string[] = [];
        if (directClosedIds.length > 0) {
          actions.push(`已关闭空闲的 ${formatLotNames(directClosedIds)}（-${directClosedIds.length * PUBLIC_LOT_SLOTS_PER_LOT} 车位）`);
        }
        if (drainingIds.length > 0) {
          actions.push(`${formatLotNames(drainingIds)} 进入撤场中（暂不接受新停，车辆离场后自动关闭）`);
        }
        pushFeed(
          'PUBLIC_LOT_SHRINK',
          null,
          '系统',
          null,
          null,
          `市政公共车场动态缩容：全服车位趋于宽裕，${actions.join('，')}，现共开放 ${nextSummary.openLots} 个`,
          now
        );
      }

      if (effectiveDrainedClosed.length > 0) {
        pushFeed(
          'PUBLIC_LOT_SHRINK',
          null,
          '系统',
          null,
          null,
          `市政公共车场撤场完成：${formatLotNames(effectiveDrainedClosed)} 内车辆已全部离场并正式关闭（现共开放 ${nextSummary.openLots} 个）`,
          now
        );
      }

      return nextSummary;
    });

    const changed = openedIds.length > 0 || drainingIds.length > 0 || closedIds.length > 0;
    if (changed && options.broadcast !== false) {
      sendSse({ type: 'refresh' });
    }
    return { changed, openedIds, drainingIds, closedIds, summary };
  }

  function getPublicLotSummary(now = Date.now()): PublicLotSummary {
    return buildSummary(now);
  }

  return {
    syncPublicLots,
    getPublicLotSummary,
    isPublicLotId
  };
}
