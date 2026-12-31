import { BOUNTY_EARLY_RATE, PUBLIC_SLOT_MULTIPLIER, RECENT_ENFORCEMENT_WINDOW_MS, enforcementQuote, MINUTE_MS, nightReportProfile, pokedexProgress, REPORT_BIG_FISH_BONUS_MAX, REPORT_BIG_FISH_BONUS_START, REPORT_SUCCESS_RATE_3H } from '../shared/economy';
import { PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_OPEN, isPublicLotId } from '../shared/public-lots';
import { isStinkActive, specialModsForCar } from '../shared/special-cars';
import type { PublicLotSummary } from './public-lots';
import type { GameServices, Request, Response } from './service-types';

export function createParkingViews(services: Pick<GameServices,
  'BOUNTY_INFORMANT_SHARE' | 'BOUNTY_MIN_PARKED_MS' | 'CAP_MINUTES' | 'EXIT_LOT_COOLDOWN_MS' | 'HOTSPOT_COUNT'
  | 'HOTSPOT_MULTIPLIER' | 'HOTSPOT_REFRESH_HOUR' | 'MODELS' | 'OVERTIME_CAP_MINUTES' | 'PRIME_SLOT_INDEX'
  | 'PRIME_SLOT_MULTIPLIER' | 'REPORT_BIG_FISH_MS' | 'REPORT_COOLDOWN_MS' | 'REPORT_EARLY_FINE_RATE'
  | 'REPORT_FAIL_COOLDOWN_MS' | 'REPORT_MIN_PARKED' | 'SAFE_PARK_MINUTES' | 'TICKET_COOLDOWN'
  | 'TICKET_DAILY_FULL_LIMIT' | 'TICKET_EXTRA_SHARE' | 'TICKET_HOST_SHARE' | 'carView' | 'carsWithContext'
  | 'crypto' | 'db' | 'displayParkName' | 'localDayKey' | 'modelOf' | 'ok' | 'purgeExpiredCars'
  | 'fleetEconomyIndex' | 'requireUser' | 'slotMultiplier'
> & {
  dividendEstimate(viewerId: string, time: number): (basis: number, credit: number) => number;
  hasActiveEscort(playerId: string, time: number): boolean;
  getPublicLotSummary?: (time?: number) => PublicLotSummary;
}) {
  const {
    BOUNTY_INFORMANT_SHARE, BOUNTY_MIN_PARKED_MS, CAP_MINUTES, EXIT_LOT_COOLDOWN_MS, HOTSPOT_COUNT,
    HOTSPOT_MULTIPLIER, HOTSPOT_REFRESH_HOUR, MODELS, OVERTIME_CAP_MINUTES, PRIME_SLOT_INDEX, PRIME_SLOT_MULTIPLIER,
    REPORT_BIG_FISH_MS, REPORT_COOLDOWN_MS, REPORT_EARLY_FINE_RATE, REPORT_FAIL_COOLDOWN_MS, REPORT_MIN_PARKED,
    SAFE_PARK_MINUTES, TICKET_COOLDOWN, TICKET_DAILY_FULL_LIMIT, TICKET_EXTRA_SHARE, TICKET_HOST_SHARE,
    carView, carsWithContext, crypto, db, displayParkName, localDayKey, modelOf, ok, purgeExpiredCars,
    requireUser, slotMultiplier
  } = services;

  function hotspotDayKey(time: number) {
    return localDayKey(time - HOTSPOT_REFRESH_HOUR * 3600 * 1000);
  }

  function parseJsonIdList(raw: string | undefined): string[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }

  // 每日北京时间 08:00 选举黄金商圈：全员随机轮庄（本轮未轮到过者优先）+ 跨轮强制回避昨日连任
  function getDailyHotspots(now = Date.now()) {
    const dayKey = hotspotDayKey(now);
    const allActive = db.all("SELECT id, username, parkName, createdAt, lastLoginAt, lastSeenAt FROM players WHERE status = 'active'");
    if (!allActive.length) return [];
    const activeMap = new Map(allActive.map(p => [p.id, p]));
    const storedDay = db.get("SELECT value FROM meta WHERE key = 'hotspotDay'")?.value;
    const storedIds = parseJsonIdList(db.get("SELECT value FROM meta WHERE key = 'hotspotIds'")?.value);
    const isNewDay = storedDay !== dayKey;
    let pickedIds: string[] = !isNewDay ? storedIds.filter(id => activeMap.has(id)) : [];
    const targetCount = Math.min(HOTSPOT_COUNT, allActive.length);
    if (pickedIds.length < targetCount) {
      const cutoff = now - 7 * 24 * 3600 * 1000;
      const recent = allActive.filter(p => Math.max(p.lastSeenAt || 0, p.lastLoginAt || 0, p.createdAt || 0) >= cutoff);
      const pool = recent.length >= targetCount ? recent : allActive;
      const poolIdSet = new Set(pool.map(p => p.id));

      const prevIds = isNewDay
        ? storedIds
        : parseJsonIdList(db.get("SELECT value FROM meta WHERE key = 'hotspotPrevIds'")?.value);
      const prevSet = new Set(prevIds);
      let usedInRound = new Set(parseJsonIdList(db.get("SELECT value FROM meta WHERE key = 'hotspotRoundUsed'")?.value)
        .filter(id => poolIdSet.has(id)));

      const hashSort = (list: typeof pool) => [...list].sort((a, b) => {
        const ha = crypto.createHash('sha256').update(dayKey + ':' + a.id).digest('hex');
        const hb = crypto.createHash('sha256').update(dayKey + ':' + b.id).digest('hex');
        return ha.localeCompare(hb);
      });

      const alreadyPicked = new Set(pickedIds);
      const takeFrom = (candidates: typeof pool) => {
        for (const p of hashSort(candidates)) {
          if (pickedIds.length >= targetCount) break;
          if (alreadyPicked.has(p.id)) continue;
          pickedIds.push(p.id);
          alreadyPicked.add(p.id);
        }
      };

      // 第 1 梯队：本轮未当选过 且 昨日未连任
      takeFrom(pool.filter(p => !usedInRound.has(p.id) && !prevSet.has(p.id) && !alreadyPicked.has(p.id)));
      // 本轮剩余未选者不足时开启新一轮轮庄，仍强制回避昨日 2 人（彻底杜绝跨轮连任）
      if (pickedIds.length < targetCount) {
        usedInRound = new Set(pickedIds);
        takeFrom(pool.filter(p => !prevSet.has(p.id) && !alreadyPicked.has(p.id)));
      }
      // 极小人数（<= 3 人）兜底
      if (pickedIds.length < targetCount) {
        takeFrom(pool.filter(p => !alreadyPicked.has(p.id)));
      }

      for (const id of pickedIds) usedInRound.add(id);
      const nextRoundUsed = usedInRound.size >= pool.length ? [] : [...usedInRound];
      db.transaction(() => {
        if (isNewDay && storedIds.length) {
          db.run("INSERT OR REPLACE INTO meta VALUES ('hotspotPrevIds', ?)", JSON.stringify(storedIds));
        }
        db.run("INSERT OR REPLACE INTO meta VALUES ('hotspotDay', ?)", dayKey);
        db.run("INSERT OR REPLACE INTO meta VALUES ('hotspotIds', ?)", JSON.stringify(pickedIds));
        db.run("INSERT OR REPLACE INTO meta VALUES ('hotspotRoundUsed', ?)", JSON.stringify(nextRoundUsed));
      });
    }
    return pickedIds.map(id => {
      const p = activeMap.get(id)!;
      return {
        id: p.id, username: p.username, parkName: p.parkName || '',
        displayParkName: displayParkName(p.username, p.parkName)
      };
    });
  }

  function getTopRival(playerId: string) {
    const row = db.get<{
      id: string; username: string; parkName: string;
      count: number; ticketCount: number; reportCount: number;
      receivedFine: number; dealtFine: number; revengeCount: number; netFine: number;
    }>(
      `WITH their_tickets AS (
         SELECT hostId AS peerId, tickets AS cnt, fineTotal AS fine
         FROM ticket_pairs WHERE visitorId = ?
       ),
       their_reports AS (
         SELECT reporterId AS peerId, count(*) AS cnt, coalesce(sum(actualFine), 0) AS fine
         FROM reports WHERE carOwnerId = ? GROUP BY reporterId
       ),
       my_tickets AS (
         SELECT visitorId AS peerId, tickets AS cnt, fineTotal AS fine
         FROM ticket_pairs WHERE hostId = ?
       ),
       my_reports AS (
         SELECT carOwnerId AS peerId, count(*) AS cnt, coalesce(sum(actualFine), 0) AS fine
         FROM reports WHERE reporterId = ? GROUP BY carOwnerId
       ),
       peers AS (
         SELECT peerId FROM their_tickets
         UNION
         SELECT peerId FROM their_reports
       )
       SELECT p.id, p.username, p.parkName,
         coalesce(tt.cnt, 0) AS ticketCount,
         coalesce(tr.cnt, 0) AS reportCount,
         (coalesce(tt.cnt, 0) + coalesce(tr.cnt, 0)) AS count,
         (coalesce(tt.fine, 0) + coalesce(tr.fine, 0)) AS receivedFine,
         (coalesce(mt.cnt, 0) + coalesce(mr.cnt, 0)) AS revengeCount,
         (coalesce(mt.fine, 0) + coalesce(mr.fine, 0)) AS dealtFine,
         (coalesce(tt.fine, 0) + coalesce(tr.fine, 0) - coalesce(mt.fine, 0) - coalesce(mr.fine, 0)) AS netFine
       FROM peers pr
       JOIN players p ON p.id = pr.peerId AND p.status = 'active' AND p.id != ?
       LEFT JOIN their_tickets tt ON tt.peerId = p.id
       LEFT JOIN their_reports tr ON tr.peerId = p.id
       LEFT JOIN my_tickets mt ON mt.peerId = p.id
       LEFT JOIN my_reports mr ON mr.peerId = p.id
       WHERE (coalesce(tt.fine, 0) + coalesce(tr.fine, 0) - coalesce(mt.fine, 0) - coalesce(mr.fine, 0)) > 0
       ORDER BY netFine DESC, receivedFine DESC, count DESC, p.username ASC
       LIMIT 1`,
      playerId, playerId, playerId, playerId, playerId
    );
    if (!row) return null;
    return {
      id: row.id, username: row.username, parkName: row.parkName || '',
      displayParkName: displayParkName(row.username, row.parkName),
      count: row.count, ticketCount: row.ticketCount || 0, reportCount: row.reportCount || 0,
      totalFine: row.netFine,
      receivedFine: row.receivedFine,
      dealtFine: row.dealtFine || 0,
      revengeCount: row.revengeCount || 0
    };
  }

  function allSlots(viewerId: string | null = null, hotspotSet: ReadonlySet<string> | null = null) {
    const time = Date.now();
    const viewerRow = viewerId
      ? db.get<{ maxActiveCars: number; reportFailDay: string; reportFailCount: number }>(
        'SELECT maxActiveCars, reportFailDay, reportFailCount FROM players WHERE id = ?', viewerId
      )
      : undefined;
    const reporterIndex = viewerId ? services.fleetEconomyIndex(viewerId, viewerRow?.maxActiveCars || 2) : undefined;
    const todayKey = localDayKey(time);
    const dailyEarlyFailCount = viewerRow && viewerRow.reportFailDay === todayKey ? (viewerRow.reportFailCount || 0) : 0;
    const rawBountyEntry = viewerId ? db.get(`SELECT json_extract(bountyPrices, '$[0]') AS price FROM player_items
      WHERE playerId = ? AND itemId = 'bounty' AND qty > 0`, viewerId)?.price : undefined;
    const bountyPrice = rawBountyEntry !== undefined && rawBountyEntry !== null ? Math.abs(Number(rawBountyEntry)) : undefined;
    const estimate = viewerId ? services.dividendEstimate(viewerId, time) : null;
    const hSet = hotspotSet || new Set(getDailyHotspots(time).map(h => h.id));
    const parkedRows = db.all(carsWithContext + " WHERE c.parkedSlotId IS NOT NULL AND owner.status = 'active'");
    const stinkLots = new Set<string>();
    for (const c of parkedRows) {
      if (c.modelId === 'sp06' && c.parkedAtOwnerId && c.playerId !== c.parkedAtOwnerId && isStinkActive(c.parkedAt, time)) {
        stinkLots.add(c.parkedAtOwnerId);
      }
    }
    const parked = new Map(parkedRows.map(car => [car.parkedSlotId, carView(car)]));
    const cones = new Map();
    for (const row of db.all("SELECT * FROM active_effects WHERE scopeType = 'slot' AND effectType = 'CONE' AND expiresAt > ?", time)) {
      let payload: { mode?: string; byUsername?: string; message?: string; rewardCoins?: number } = {};
      try { payload = JSON.parse(row.payloadJson || '{}'); } catch { /* ignore */ }
      const mode = payload.mode === 'welcome' ? 'welcome' : 'block';
      cones.set(row.targetId, {
        id: row.id, ownerId: row.ownerId, mode, byUsername: payload.byUsername || '好友',
        message: payload.message || (mode === 'welcome' ? '欢迎来停，满 1h 享 +10% 奖励！' : '施工中，请绕行'),
        rewardCoins: Number(payload.rewardCoins || 0),
        createdAt: row.createdAt, expiresAt: row.expiresAt
      });
    }
    const activeShields = new Map<string, { expiresAt: number }>();
    for (const row of db.all("SELECT targetId, expiresAt FROM active_effects WHERE scopeType = 'car' AND effectType = 'SHIELD_ACTIVE' AND expiresAt > ?", time)) {
      activeShields.set(row.targetId, { expiresAt: row.expiresAt });
    }
    const escortActiveSet = new Set(
      db.all<{ id: string }>('SELECT id FROM players WHERE escortDiscountLeft > 0 AND escortExpiresAt > ?', time).map(r => r.id)
    );
    const insuredCars = new Set(db.all("SELECT targetId FROM active_effects WHERE scopeType = 'car' AND effectType = 'INSURE' AND expiresAt > ?", time).map(row => row.targetId));
    const myCarEffects = new Map();
    if (viewerId) {
      for (const row of db.all("SELECT targetId, effectType, expiresAt FROM active_effects WHERE scopeType = 'car' AND ownerId = ? AND expiresAt > ?", viewerId, time)) {
        myCarEffects.set(row.targetId, { type: row.effectType, expiresAt: row.expiresAt });
      }
    }
    const rawSlots = db.all<{ id: string; index: number; ownerId: string; ownerUsername: string; ownerParkName: string; ownerStatus: string; ownerUnlockedModels: string }>(
      `SELECT s.id, s."index", p.id AS ownerId, p.username AS ownerUsername, p.parkName AS ownerParkName, p.status AS ownerStatus, p.unlockedModels AS ownerUnlockedModels
       FROM slots s JOIN players p ON p.id = s.playerId
       WHERE p.status IN ('active', ?, ?)
       ORDER BY p.username, s."index"`,
      PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING
    );
    // 车位主的图鉴进度（称号 + 已解锁车型数）：拜访好友时名牌下方展示，按车位主去重计算
    const ownerPokedexMap = new Map<string, { title: string; count: number }>();
    const ownerPokedexFor = (ownerId: string, rawUnlocked: string) => {
      let info = ownerPokedexMap.get(ownerId);
      if (!info) {
        const count = [...new Set(String(rawUnlocked || '').split(',').filter(Boolean))].length;
        info = { count, title: pokedexProgress(count, MODELS.length, []).current?.title || '新玩家' };
        ownerPokedexMap.set(ownerId, info);
      }
      return info;
    };
    // 正在收缩中的公共车场仅在仍有在停车辆时保留展示，全部离开后立即隐藏
    const drainingWithCars = new Set<string>();
    for (const slot of rawSlots) {
      if (slot.ownerStatus === PUBLIC_LOT_STATUS_DRAINING && parked.has(slot.id)) {
        drainingWithCars.add(slot.ownerId);
      }
    }
    return rawSlots
      .filter(slot => slot.ownerStatus !== PUBLIC_LOT_STATUS_DRAINING || drainingWithCars.has(slot.ownerId))
      .map(slot => {
        const isPublic = isPublicLotId(slot.ownerId);
        const isDraining = slot.ownerStatus === PUBLIC_LOT_STATUS_DRAINING;
        const car = parked.get(slot.id) || null;
        if (car && car.playerId !== slot.ownerId) {
          const isInsured = insuredCars.has(car.id);
          const hasShield = activeShields.has(car.id);
          const stink = !hasShield && !(isInsured && time - car.parkedAt < 360 * MINUTE_MS) && stinkLots.has(slot.ownerId);
          const mods = specialModsForCar(car.modelId, stink);
          car.ticketPenalty = enforcementQuote({
            bountyPrice: viewerId !== car.playerId && viewerId !== slot.ownerId && !hasShield ? bountyPrice : undefined,
            ...modelOf(car), reporterIndex, dailyEarlyFailCount, driftUsed: car.driftUntil > 0, driftCount: car.driftCount || (car.driftUntil > 0 ? 1 : 0), mods,
            nightProfile: nightReportProfile(time), parkedMs: time - car.parkedAt, boostBps: car.boostBps,
            insured: isInsured, escortDiscount: escortActiveSet.has(car.playerId),
            isPrime: isPublic || slot.index === PRIME_SLOT_INDEX
          });
        }
        if (car) {
          const bounty = car.ticketPenalty?.bounty;
          if (bounty && estimate) bounty.estimatedDividendDelta = estimate(bounty.poolBasis, bounty.poolCredit);
          const q = car.ticketPenalty?.report;
          if (q && Math.max(car.hiddenUntil || 0, car.driftUntil) > time) q.reportable = false;
          if (q?.reportable && estimate && viewerId !== car.playerId && viewerId !== slot.ownerId) {
            q.estimatedDividendDelta = estimate(q.poolBasis, q.poolCredit);
          }
          car.activeShield = activeShields.get(car.id) || null;
          if (viewerId && car.playerId === viewerId) {
            car.myEffect = myCarEffects.get(car.id) || null;
          }
        }
        const isHotspot = !isPublic && hSet.has(slot.ownerId);
        const isPrime = !isPublic && slot.index === PRIME_SLOT_INDEX;
        const ownerPdx = isPublic ? null : ownerPokedexFor(slot.ownerId, slot.ownerUnlockedModels);
        return {
          id: slot.id,
          index: slot.index,
          ownerId: slot.ownerId,
          ownerUsername: slot.ownerUsername,
          ownerParkName: slot.ownerParkName,
          ownerNickname: slot.ownerUsername,
          ownerDisplayParkName: isPublic ? slot.ownerUsername : displayParkName(slot.ownerUsername, slot.ownerParkName),
          ownerPokedexTitle: ownerPdx?.title || '',
          ownerPokedexCount: ownerPdx?.count ?? 0,
          isPublic,
          isDraining,
          isHotspot,
          isPrime,
          slotMultiplier: Number(slotMultiplier(isHotspot, isPrime, isPublic).toFixed(4)),
          cone: cones.get(slot.id) || null,
          car
        };
      });
  }

  function slotsData(player: { id: string; reportCdClearedAt?: number }, time = Date.now()) {
    const hotspots = getDailyHotspots(time);
    const hotspotSet = new Set(hotspots.map(h => h.id));
    const slots = allSlots(player.id, hotspotSet).sort((a, b) =>
      Number(b.ownerId === player.id) - Number(a.ownerId === player.id) ||
      Number(Boolean(a.isPublic)) - Number(Boolean(b.isPublic)) ||
      a.ownerUsername.localeCompare(b.ownerUsername, 'zh') || a.index - b.index);
    const cooldownRows = db.all('SELECT hostId, untilAt FROM lot_cooldowns WHERE playerId = ? AND untilAt > ?', player.id, time);
    const lotCooldowns = Object.fromEntries(cooldownRows.map(r => [r.hostId, r.untilAt]));
    const lastReportAt = db.get<{ lastAt: number | null }>(
      "SELECT max(createdAt) AS lastAt FROM reports WHERE reporterId = ? AND id NOT LIKE 'rb_%'",
      player.id
    )?.lastAt ?? 0;
    const clearedAt = player.reportCdClearedAt || 0;
    const successCdUntil = lastReportAt && lastReportAt > clearedAt && lastReportAt + REPORT_COOLDOWN_MS > time
      ? lastReportAt + REPORT_COOLDOWN_MS : 0;
    const failCdUntil = db.get<{ expiresAt: number }>(
      "SELECT expiresAt FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_FAIL_CD' AND expiresAt > ?",
      'report_fail:' + player.id, time
    )?.expiresAt ?? 0;
    const reportCooldownUntil = Math.max(successCdUntil, failCdUntil);
    const reportCoffeeActive = Boolean(db.get(
      "SELECT 1 FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_COFFEE' AND expiresAt > ?",
      'report_coffee:' + player.id, time
    ));

    // 汇总每位玩家的车辆公开动态（精简载荷不重复传完整 model 字典，不暴露私密道具）
    const activeShields = new Map<string, { expiresAt: number }>();
    for (const row of db.all("SELECT targetId, expiresAt FROM active_effects WHERE scopeType = 'car' AND effectType = 'SHIELD_ACTIVE' AND expiresAt > ?", time)) {
      activeShields.set(row.targetId, { expiresAt: row.expiresAt });
    }
    const ownerCars: Record<string, object[]> = {};
    for (const row of db.all(carsWithContext + " WHERE owner.status = 'active' ORDER BY c.parkedSlotId IS NULL, c.parkedAt ASC, c.createdAt ASC")) {
      const m = modelOf(row);
      const boost = (row.factor || 0) / 10000;
      const lean = {
        id: row.id, playerId: row.playerId, modelId: row.modelId,
        status: row.parkedSlotId ? 'PARKED' : row.dispatchId ? 'DISPATCHED' : 'IDLE',
        dispatch: row.dispatchId ? {
          id: row.dispatchId,
          missionId: row.dispatchMissionId || '',
          endsAt: row.dispatchEndsAt || 0
        } : null,
        driftUntil: row.driftUntil, hiddenUntil: row.hiddenUntil || 0, valetAt: row.valetAt, parkingId: row.parkingId, parkedSlotId: row.parkedSlotId || null,
        parkedAtOwnerId: row.parkedAtOwnerId || null,
        parkedAtOwner: row.parkedAtOwner || '',
        slotIndex: row.slotIndex ?? null,
        accruedCoin: row.accruedCoin,
        settledMinutes: row.settledMinutes,
        factor: row.factor > 0 ? Number((m.multiplier * boost).toFixed(2)) : 0,
        parkedAt: row.parkedAt,
        expiresAt: row.expiresAt || 0,
        activeShield: activeShields.get(row.id) || null
      };
      if (!ownerCars[row.playerId]) ownerCars[row.playerId] = [];
      ownerCars[row.playerId].push(lean);
    }

    // 精准统计近 3 天「贴过我」与「举报过我」的好友 ID（不截断在最近 100 条流水）
    const recentSince = time - RECENT_ENFORCEMENT_WINDOW_MS;
    const ticketedMeIds = db.all<{ id: string }>(`SELECT DISTINCT p.id FROM ledger l
      JOIN players p ON p.username = l.counterpartyNickname AND p.status = 'active'
      WHERE l.playerId = ? AND l.type = 'TICKET_FINE' AND l.amount < 0 AND l.createdAt >= ? AND p.id != ?`, player.id, recentSince, player.id)
      .map(r => r.id);
    const reportedMeSet = new Set<string>();
    for (const r of db.all<{ id: string }>(`SELECT DISTINCT r.reporterId AS id FROM reports r
      JOIN players p ON p.id = r.reporterId AND p.status = 'active'
      WHERE r.carOwnerId = ? AND r.createdAt >= ? AND r.reporterId != ?`, player.id, recentSince, player.id)) {
      reportedMeSet.add(r.id);
    }
    for (const r of db.all<{ id: string }>(`SELECT DISTINCT p.id FROM ledger l
      JOIN players p ON p.username = l.counterpartyNickname AND p.status = 'active'
      WHERE l.playerId = ? AND l.type = 'REPORT_FINE' AND l.amount < 0 AND l.createdAt >= ? AND p.id != ?`, player.id, recentSince, player.id)) {
      reportedMeSet.add(r.id);
    }
    const reportedMeIds = [...reportedMeSet];

    return {
      slots, ownerCars, ticketedMeIds, reportedMeIds, hotspots, hotspotMultiplier: HOTSPOT_MULTIPLIER,
      primeSlotMultiplier: PRIME_SLOT_MULTIPLIER, publicSlotMultiplier: PUBLIC_SLOT_MULTIPLIER,
      publicLotSummary: services.getPublicLotSummary ? services.getPublicLotSummary(time) : null,
      lotCooldowns, exitLotCooldownMs: EXIT_LOT_COOLDOWN_MS,
      reportCooldownUntil,
      reportCoffeeActive,
      ticketRule: {
        safeMinutes: SAFE_PARK_MINUTES, capMinutes: CAP_MINUTES, overtimeCapMinutes: OVERTIME_CAP_MINUTES,
        hostShare: TICKET_HOST_SHARE, extraShare: TICKET_EXTRA_SHARE,
        dailyFullLimit: TICKET_DAILY_FULL_LIMIT, cooldownSec: Math.round(TICKET_COOLDOWN / 1000),
        reportMinMinutes: Math.round(REPORT_MIN_PARKED / 60000),
        reportBigFishMinutes: Math.round(REPORT_BIG_FISH_MS / 60000),
        reportEarlyRate: REPORT_EARLY_FINE_RATE,
        reportCooldownMinutes: Math.round(REPORT_COOLDOWN_MS / 60000),
        reportFailCooldownMinutes: Math.round(REPORT_FAIL_COOLDOWN_MS / 60000),
        reportSuccessMinRate: REPORT_SUCCESS_RATE_3H,
        reportBigFishBonusStart: REPORT_BIG_FISH_BONUS_START,
        reportBigFishBonusMax: REPORT_BIG_FISH_BONUS_MAX,
        bountyMinMinutes: Math.round(BOUNTY_MIN_PARKED_MS / 60000),
        bountyEarlyRate: BOUNTY_EARLY_RATE, bountyInformantRate: BOUNTY_INFORMANT_SHARE
      }
    };
  }

  function slots(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    purgeExpiredCars(time);
    return ok(res, slotsData(player, time));
  }

  function parkingHistory(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const list = db.all(`SELECT id, slotIndex, visitorId, visitorUsername, modelId, parkedAt, leftAt,
      durationMin, earnedCoin, fineAmount, valetFee, CASE WHEN valetFee > 0 THEN 'valet' ELSE exitReason END AS exitReason
      FROM parking_history WHERE hostId = ? ORDER BY leftAt DESC, rowid DESC LIMIT 50`, player.id)
      .map(r => ({ ...r, modelName: modelOf(r).name }));
    return ok(res, { list });
  }

  return { hotspotDayKey, getDailyHotspots, getTopRival, allSlots, slotsData, slots, parkingHistory };
}
