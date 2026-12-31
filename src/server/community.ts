import { poolCoins, poolConcaveShare, poolWeight } from '../shared/report-pool';
import type { GameServices, Request, Response } from './service-types';

export function createCommunity(services: Pick<GameServices,
  'FRIENDLY_BADGE_TTL_MS' | 'FRIENDLY_MAX_VISITORS' | 'FRIENDLY_MIN_DURATION_MIN' | 'FRIENDLY_MIN_VISITORS'
  | 'FRIENDLY_REWARD_PER_VISITOR_MULT' | 'LEDGER_MAX_ROWS' | 'MODELS' | 'REACTION_DAILY_ACTOR_LIMIT'
  | 'REACTION_DAILY_TARGET_LIMIT' | 'REACTION_REWARD_MIN' | 'REACTION_REWARD_MULT' | 'REPORT_POOL_FLOOR'
  | 'WEEKLY_REPORT_PIN_MS' | 'beijingDayStartMs' | 'beijingWeekStartMs' | 'beijingMonthStartMs' | 'beijingYearStartMs' | 'db' | 'fail'
  | 'SELL_REFUND_RATE'
  | 'fleetEconomyIndex' | 'fleetLicenseAssetValue' | 'localDayKey' | 'localWeekKey' | 'modelOf'
  | 'ok' | 'purgeExpiredCars' | 'pushFeed' | 'pushLedger' | 'readBody' | 'requireUser' | 'sendSse'
  | 'trimHistory' | 'uid'
>) {
  const {
    FRIENDLY_BADGE_TTL_MS, FRIENDLY_MAX_VISITORS, FRIENDLY_MIN_DURATION_MIN, FRIENDLY_MIN_VISITORS,
    FRIENDLY_REWARD_PER_VISITOR_MULT, LEDGER_MAX_ROWS, MODELS, REACTION_DAILY_ACTOR_LIMIT,
    REACTION_DAILY_TARGET_LIMIT, REACTION_REWARD_MIN, REACTION_REWARD_MULT, REPORT_POOL_FLOOR,
    WEEKLY_REPORT_PIN_MS, SELL_REFUND_RATE, beijingDayStartMs, beijingWeekStartMs, beijingMonthStartMs, beijingYearStartMs, db, fail,
    fleetEconomyIndex, fleetLicenseAssetValue, localDayKey, localWeekKey, modelOf,
    ok, purgeExpiredCars, pushFeed, pushLedger, readBody, requireUser, sendSse, trimHistory, uid
  } = services;

  const REACTION_TYPES = new Set(['cheer', 'escape', 'mercy', 'revenge', 'respect']);

  function friendlyLotStatus(playerId: string, now = Date.now()) {
    const todayStart = beijingDayStartMs(now);
    const yStart = todayStart - dayMs;
    const yKey = localDayKey(yStart);
    const existing = db.get<{ eligibleCount: number; rewardCoins: number; claimedAt: number }>(
      'SELECT eligibleCount, rewardCoins, claimedAt FROM friendly_lot_days WHERE playerId = ? AND dayKey = ?',
      playerId, yKey
    );
    if (existing) {
      return {
        dayKey: yKey,
        eligibleCount: existing.eligibleCount,
        rewardCoins: existing.rewardCoins,
        claimed: existing.claimedAt > 0,
        claimable: existing.rewardCoins > 0 && existing.claimedAt === 0
      };
    }
    const p = db.get<{ maxActiveCars: number; lastSeenAt: number; lastLoginAt: number; lastActionAt?: number }>(
      'SELECT maxActiveCars, lastSeenAt, lastLoginAt, lastActionAt FROM players WHERE id = ?', playerId
    );
    if (!p) return null;
    // 校验昨日是否本人主动活跃（防僵尸号躺赚，同时避免今日登录覆盖时间戳反伤正常玩家）：
    // 1) meta 中记录的昨日主动活跃标记 activeDay:<playerId>:<yKey>
    // 2) 昨日主动行为记录（停车/取车/举报/派遣/互动发起/购道具/发消息/主动类流水，排除被动收款流水）
    // 3) 兼容历史数据与单测：若今日尚未覆盖时间戳，仍接受昨日窗口内的登录/在线/操作时间
    const hasActiveDayMark = Boolean(db.get(
      'SELECT 1 FROM meta WHERE key = ? LIMIT 1',
      `activeDay:${playerId}:${yKey}`
    ));
    const hadActiveLedger = Boolean(db.get(
      `SELECT 1 FROM ledger
       WHERE playerId = ? AND createdAt >= ? AND createdAt < ?
         AND type IN ('BUY_CAR', 'SELL_CAR', 'BUY_ITEM', 'EXPAND_FLEET', 'DISPATCH_REWARD', 'POKEDEX_REWARD', 'TEMP_ABANDON', 'CONE_UNLOCK', 'BOUNTY_REWARD', 'PARK_INCOME')
       LIMIT 1`,
      playerId, yStart, todayStart
    ));
    const hadActiveAction = hasActiveDayMark || hadActiveLedger
      || Boolean(db.get('SELECT 1 FROM cars WHERE playerId = ? AND lastParkAt >= ? AND lastParkAt < ? LIMIT 1', playerId, yStart, todayStart))
      || Boolean(db.get(
        "SELECT 1 FROM parking_history WHERE visitorId = ? AND ((parkedAt >= ? AND parkedAt < ?) OR (leftAt >= ? AND leftAt < ? AND exitReason = 'unpark')) LIMIT 1",
        playerId, yStart, todayStart, yStart, todayStart
      ))
      || Boolean(db.get('SELECT 1 FROM reports WHERE reporterId = ? AND createdAt >= ? AND createdAt < ? LIMIT 1', playerId, yStart, todayStart))
      || Boolean(db.get(
        'SELECT 1 FROM car_dispatches WHERE playerId = ? AND ((startedAt >= ? AND startedAt < ?) OR (claimedAt >= ? AND claimedAt < ?)) LIMIT 1',
        playerId, yStart, todayStart, yStart, todayStart
      ))
      || Boolean(db.get('SELECT 1 FROM feed_reactions WHERE playerId = ? AND createdAt >= ? AND createdAt < ? LIMIT 1', playerId, yStart, todayStart))
      || Boolean(db.get('SELECT 1 FROM shop_purchases WHERE playerId = ? AND createdAt >= ? AND createdAt < ? LIMIT 1', playerId, yStart, todayStart))
      || Boolean(db.get('SELECT 1 FROM messages WHERE "from" = ? AND createdAt >= ? AND createdAt < ? LIMIT 1', playerId, yStart, todayStart));
    const inYesterday = (ts: number | undefined) => Number(ts || 0) >= yStart && Number(ts || 0) < todayStart;
    const wasActive = hadActiveAction || inYesterday(p.lastSeenAt) || inYesterday(p.lastLoginAt) || inYesterday(p.lastActionAt);
    if (!wasActive) {
      return { dayKey: yKey, eligibleCount: 0, rewardCoins: 0, claimed: false, claimable: false };
    }
    // 校验昨日 0 贴条（同时查流水正向贴条与停车记录中的 ticket 离场，防止 0 元贴条绕过）
    const ticketsGiven = db.get<{ c: number }>(
      "SELECT count(*) AS c FROM ledger WHERE playerId = ? AND type = 'TICKET_FINE' AND amount > 0 AND createdAt >= ? AND createdAt < ?",
      playerId, yStart, todayStart
    )?.c ?? 0;
    const ticketHistories = db.get<{ c: number }>(
      "SELECT count(*) AS c FROM parking_history WHERE hostId = ? AND exitReason = 'ticket' AND leftAt >= ? AND leftAt < ?",
      playerId, yStart, todayStart
    )?.c ?? 0;
    if (ticketsGiven > 0 || ticketHistories > 0) {
      return { dayKey: yKey, eligibleCount: 0, rewardCoins: 0, claimed: false, claimable: false };
    }
    // 统计昨日 >= 60m 且正常/代驾离场（不含被举报）的不同活跃好友数
    const visitors = db.get<{ c: number }>(
      `SELECT count(DISTINCT h.visitorId) AS c
       FROM parking_history h JOIN players vp ON vp.id = h.visitorId
       WHERE h.hostId = ? AND h.visitorId != ? AND vp.status = 'active'
         AND h.leftAt >= ? AND h.leftAt < ?
         AND h.durationMin >= ? AND h.exitReason IN ('unpark', 'valet')`,
      playerId, playerId, yStart, todayStart, FRIENDLY_MIN_DURATION_MIN
    )?.c ?? 0;
    if (visitors < FRIENDLY_MIN_VISITORS) {
      return { dayKey: yKey, eligibleCount: visitors, rewardCoins: 0, claimed: false, claimable: false };
    }
    const capped = Math.min(FRIENDLY_MAX_VISITORS, visitors);
    const eIndex = fleetEconomyIndex(playerId, p.maxActiveCars || 2);
    const rewardCoins = Math.round(eIndex * FRIENDLY_REWARD_PER_VISITOR_MULT * capped / 10) * 10;
    return { dayKey: yKey, eligibleCount: capped, rewardCoins, claimed: false, claimable: rewardCoins > 0 };
  }

  function claimFriendlyReward(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const now = Date.now();
    const status = friendlyLotStatus(player.id, now);
    if (!status || !status.claimable) {
      return fail(res, 409, status?.claimed ? '昨日口碑补贴已领取' : '昨日暂未达到友善车场补贴条件');
    }
    const badgeUntil = now + FRIENDLY_BADGE_TTL_MS;
    const coins = db.transaction(() => {
      const done = db.get<{ claimedAt: number }>(
        'SELECT claimedAt FROM friendly_lot_days WHERE playerId = ? AND dayKey = ?',
        player.id, status.dayKey
      );
      if (done && done.claimedAt > 0) throw Object.assign(new Error('昨日口碑补贴已领取'), { status: 409 });
      db.run(
        `INSERT INTO friendly_lot_days (playerId, dayKey, eligibleCount, rewardCoins, claimedAt)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(playerId, dayKey) DO UPDATE SET claimedAt = excluded.claimedAt, rewardCoins = excluded.rewardCoins, eligibleCount = excluded.eligibleCount`,
        player.id, status.dayKey, status.eligibleCount, status.rewardCoins, now
      );
      db.run('UPDATE players SET coins = coins + ?, friendlyRewardDay = ?, friendlyBadgeUntil = ? WHERE id = ?',
        status.rewardCoins, status.dayKey, badgeUntil, player.id);
      pushLedger(player.id, 'FRIENDLY_LOT_REWARD', status.rewardCoins, 'friendly-' + status.dayKey, now);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)!.coins;
    });
    return ok(res, {
      dayKey: status.dayKey,
      eligibleCount: status.eligibleCount,
      rewardCoins: status.rewardCoins,
      friendlyBadgeUntil: badgeUntil,
      coins
    });
  }

  function resolveReactionTarget(row: { type: string; actorId: string | null; targetId: string | null }): string | null {
    // 执法受罚类事件的主角归受害者，避免围观安慰反手补贴高频执法者
    if (row.type === 'BIG_TICKET' || row.type === 'REVENGE_TICKET' || row.type === 'BIG_REPORT') {
      return row.targetId || row.actorId;
    }
    if (!row.actorId) return row.targetId;
    return row.actorId;
  }

  function reactionRewardFor(playerId: string): number {
    const p = db.get<{ maxActiveCars: number }>('SELECT maxActiveCars FROM players WHERE id = ?', playerId);
    const e = fleetEconomyIndex(playerId, p?.maxActiveCars || 2);
    return Math.max(REACTION_REWARD_MIN, Math.round(e * REACTION_REWARD_MULT / 50) * 50);
  }

  async function reactFeed(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const feedId = String(b.feedId || '').trim();
    const reaction = String(b.reaction || '').trim();
    if (!feedId || !REACTION_TYPES.has(reaction)) return fail(res, 400, '互动类型无效');
    const row = db.get<{ id: string; type: string; actorId: string | null; targetId: string | null }>(
      'SELECT id, type, actorId, targetId FROM feed WHERE id = ?', feedId
    );
    if (!row) return fail(res, 404, '该条动态已过期');
    const targetPlayerId = resolveReactionTarget(row);
    if (targetPlayerId === player.id) return fail(res, 400, '不能给自己的动态互动');
    const now = Date.now();
    const dayKey = localDayKey(now);
    const result = db.transaction(() => {
      if (db.get('SELECT 1 FROM feed_reactions WHERE feedId = ? AND playerId = ?', feedId, player.id)) {
        throw Object.assign(new Error('你已经互动过这条动态了'), { status: 409 });
      }
      const actorUsed = db.get<{ c: number }>(
        'SELECT count(*) AS c FROM feed_reactions WHERE playerId = ? AND dayKey = ? AND rewardedActor > 0',
        player.id, dayKey
      )?.c ?? 0;
      const actorReward = actorUsed < REACTION_DAILY_ACTOR_LIMIT ? reactionRewardFor(player.id) : 0;
      if (actorReward === 0) {
        const unpaidCount = db.get<{ c: number }>(
          'SELECT count(*) AS c FROM feed_reactions WHERE playerId = ? AND dayKey = ? AND rewardedActor = 0',
          player.id, dayKey
        )?.c ?? 0;
        if (unpaidCount >= 15) {
          throw Object.assign(new Error('今日免费表态次数已达上限，明天再来吧'), { status: 429 });
        }
      }

      let targetReward = 0;
      let targetActive = false;
      let targetName: string | null = null;
      if (targetPlayerId) {
        const tRow = db.get<{ id: string; username: string }>(
          "SELECT id, username FROM players WHERE id = ? AND status = 'active'", targetPlayerId
        );
        if (tRow) {
          targetActive = true;
          targetName = tRow.username;
          const targetUsed = db.get<{ c: number }>(
            'SELECT count(*) AS c FROM feed_reactions WHERE targetPlayerId = ? AND dayKey = ? AND rewardedTarget > 0',
            targetPlayerId, dayKey
          )?.c ?? 0;
          if (targetUsed < REACTION_DAILY_TARGET_LIMIT) {
            targetReward = reactionRewardFor(targetPlayerId);
          }
        }
      }
      db.run(
        `INSERT INTO feed_reactions (id, feedId, playerId, targetPlayerId, reaction, dayKey, rewardedActor, rewardedTarget, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid('fr'), feedId, player.id, targetActive ? targetPlayerId : null, reaction, dayKey, actorReward, targetReward, now
      );
      if (actorReward > 0) {
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', actorReward, player.id);
        pushLedger(player.id, 'FEED_REACTION', actorReward, feedId, now, targetName);
      }
      if (targetReward > 0 && targetPlayerId) {
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', targetReward, targetPlayerId);
        pushLedger(targetPlayerId, 'FEED_REACTION', targetReward, feedId, now, player.username);
      }
      if (actorReward > 0 || targetReward > 0) trimHistory('ledger', LEDGER_MAX_ROWS);
      const coins = db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)!.coins;
      return { reaction, actorReward, targetReward, coins };
    });
    sendSse({ type: 'feed' });
    return ok(res, result);
  }

  const dayMs = 86400000;
  const cutoverAt = Number(db.get("SELECT value FROM meta WHERE key = 'economy43CutoverAt'")?.value ?? 0);

  function reportBoard(start: number) {
    const penalties = new Map<string, number>();
    for (const p of db.all<{ playerId: string; total: number }>(
      `SELECT playerId, coalesce(sum(amount), 0) AS total
       FROM report_credit_penalties
       WHERE createdAt >= ? AND createdAt < ?
       GROUP BY playerId`,
      start, start + dayMs
    )) {
      penalties.set(p.playerId, p.total);
    }
    return db.all(`SELECT p.id, p.username, count(*) AS reports, sum(r.fineAmount) AS totalFine,
      sum(CASE WHEN r.poolCredit > 0 THEN r.poolCredit WHEN r.createdAt < ? THEN r.fineAmount ELSE 0 END) AS rawCredit,
      count(CASE WHEN r.createdAt < ? THEN 1 END) AS legacyReports FROM reports r JOIN players p ON p.id = r.reporterId
      WHERE r.createdAt >= ? AND r.createdAt < ? AND p.status = 'active' GROUP BY p.id`, cutoverAt, cutoverAt, start, start + dayMs)
      .map(row => {
        const creditPenalty = penalties.get(row.id) ?? 0;
        const totalCredit = Math.max(0, (row.rawCredit || 0) - creditPenalty);
        return { ...row, totalCredit, creditPenalty, nickname: row.username };
      })
      .sort((a, b) =>
        b.totalCredit - a.totalCredit ||
        b.totalFine - a.totalFine ||
        b.reports - a.reports ||
        String(a.id).localeCompare(String(b.id))
      )
      .map((row, i) => ({ ...row, rank: i + 1 }));
  }

  function previewPool(start: number) {
    const board = reportBoard(start);
    const totalCredit = board.reduce((sum, row) => sum + row.totalCredit, 0);
    const { basis, newestReportAt } = db.get(`SELECT coalesce(sum(fineAmount),0) AS basis, max(createdAt) AS newestReportAt
      FROM reports WHERE createdAt >= ? AND createdAt < ?`, start, start + dayMs);
    const direct = db.get('SELECT coalesce(sum(amount),0) AS n FROM report_pool_deposits WHERE createdAt >= ? AND createdAt < ?',
      start, start + dayMs).n;
    const opening = db.get('SELECT closing FROM report_pool_days WHERE day = ?', localDayKey(start - dayMs))?.closing ?? 0;
    // 纯旧日补发沿用原取整和保底。切换日的旧份额与新份额共用一个奖池。
    const legacyOnly = newestReportAt !== null && newestReportAt < cutoverAt && direct === 0;
    const countWeight = totalCredit === 0 || (legacyOnly && basis === 0);
    const weightOf = (row: { totalCredit: number; legacyReports: number }) =>
      countWeight ? row.legacyReports : legacyOnly ? row.totalCredit : poolWeight(row.totalCredit);
    const totalWeight = board.reduce((sum, row) => sum + weightOf(row), 0);
    const added = legacyOnly ? Math.floor(basis * 0.70) : poolCoins(basis) + direct;
    const released = totalWeight && !legacyOnly ? Math.min(opening, added) : 0;
    // 新口径保底补贴受当日入池 2 倍封顶（防极小额假举报套出 3000 保底）；纯旧日补发沿用原保底。
    const effectiveFloor = legacyOnly ? REPORT_POOL_FLOOR : Math.min(REPORT_POOL_FLOOR, added * 2);
    const distributable = !totalWeight ? 0 : legacyOnly && countWeight
      ? REPORT_POOL_FLOOR : Math.max(effectiveFloor, added + released);
    const awards = board.map(({ legacyReports, ...row }) => {
      const weight = weightOf({ totalCredit: row.totalCredit, legacyReports });
      const reward = legacyOnly && totalWeight
        ? Math.floor(distributable * (weight / totalWeight))
        : poolConcaveShare(distributable, weight, totalWeight);
      return { ...row, reward };
    });
    const paid = awards.reduce((sum, row) => sum + row.reward, 0);
    // 仅计入实际发出的保底补贴，避免单人封顶导致未发出的补贴滚入明日结转。
    const subsidy = legacyOnly
      ? Math.max(0, distributable - added - released)
      : Math.max(0, paid - (added + released));
    const closing = opening + added + subsidy - paid;
    return { awards, distributable, basis, direct, totalCredit, summary: { opening, added, released, subsidy, paid, closing } };
  }

  function dividendEstimate(viewerId: string, time: number) {
    settleReportRewards(time);
    const pool = previewPool(beijingDayStartMs(time));
    const mine = pool.awards.find(row => row.id === viewerId);
    const myOldWeight = mine ? poolWeight(mine.totalCredit) : 0;
    const baseTotalWeight = pool.awards.reduce((sum, row) => sum + poolWeight(row.totalCredit), 0);
    return (basis: number, credit: number) => {
      const myNewWeight = poolWeight((mine?.totalCredit ?? 0) + credit);
      const totalWeight = baseTotalWeight - myOldWeight + myNewWeight;
      if (totalWeight <= 0) return 0;
      const added = poolCoins(pool.basis + basis) + pool.direct;
      const effectiveFloor = Math.min(REPORT_POOL_FLOOR, added * 2);
      const amount = Math.max(effectiveFloor, added + Math.min(pool.summary.opening, added));
      return poolConcaveShare(amount, myNewWeight, totalWeight) - (mine?.reward ?? 0);
    };
  }

  function settleReportRewards(now: number) {
    const today = beijingDayStartMs(now);
    const last = db.get("SELECT value FROM meta WHERE key = 'reportRewardDay'")?.value;
    const first = last ? Date.parse(last + 'T00:00:00+08:00') + dayMs : Math.min(today - dayMs, beijingDayStartMs(
      db.get(`SELECT min(createdAt) AS first FROM (
        SELECT min(createdAt) AS createdAt FROM reports UNION ALL
        SELECT min(createdAt) FROM report_pool_deposits)`).first ?? today - dayMs));
    for (let start = first; start < today; start += dayMs) {
      const day = localDayKey(start);
      const rewarded = db.transaction(() => {
        if (db.get('SELECT day FROM report_pool_days WHERE day = ?', day)) return [];
        const { awards, summary } = previewPool(start);
        const { opening, added, released, subsidy, paid, closing } = summary;
        const winners = awards.filter(row => row.reward > 0);
        for (const row of winners) {
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', row.reward, row.id);
          pushLedger(row.id, 'REPORT_REWARD', row.reward, 'daily-' + day, now);
        }
        db.run('INSERT INTO report_pool_days(day,opening,added,released,subsidy,paid,closing,awards) VALUES (?,?,?,?,?,?,?,?)',
          day, opening, added, released, subsidy, paid, closing, JSON.stringify(awards));
        db.run("INSERT OR REPLACE INTO meta VALUES ('reportRewardDay', ?)", day);
        if (winners.length) {
          const top = winners[0];
          pushFeed('REPORT_REWARD', null, top.username, null, null,
            `${day} 举报分红：${top.username} 获得 ${top.reward.toLocaleString('zh-CN')} 金币，${winners.length} 人共获 ${paid.toLocaleString('zh-CN')} 金币`, now);
          trimHistory('ledger', LEDGER_MAX_ROWS);
        }
        return winners;
      });
      if (rewarded.length) {
        sendSse({ type: 'report-reward', list: rewarded });
        sendSse({ type: 'feed' });
      }
    }
  }

  function settleWeeklyReport(now: number) {
    const weekKey = localWeekKey(now);
    const last = db.get("SELECT value FROM meta WHERE key = 'weeklyReportKey'")?.value;
    if (last === weekKey) return null;
    const thisMon = beijingWeekStartMs(now);
    const prevMon = thisMon - 7 * 24 * 3600 * 1000;

    const topEarner = db.get(`SELECT p.id, p.username, sum(l.amount) AS total
      FROM ledger l JOIN players p ON p.id = l.playerId
      WHERE l.type IN ('PARK_INCOME', 'NIGHT_CRUISE_BONUS') AND l.amount > 0 AND l.createdAt >= ? AND l.createdAt < ? AND p.status = 'active'
      GROUP BY l.playerId ORDER BY total DESC LIMIT 1`, prevMon, thisMon);
    const topTicketer = db.get(`SELECT p.id, p.username, count(*) AS cnt, sum(l.amount) AS total
      FROM ledger l JOIN players p ON p.id = l.playerId
      WHERE l.type = 'TICKET_FINE' AND l.amount > 0 AND l.createdAt >= ? AND l.createdAt < ? AND p.status = 'active'
      GROUP BY l.playerId ORDER BY total DESC, cnt DESC LIMIT 1`, prevMon, thisMon);
    const topVictim = db.get(`SELECT p.id, p.username, sum(-l.amount) AS total
      FROM ledger l JOIN players p ON p.id = l.playerId
      WHERE l.type IN ('TICKET_FINE', 'REPORT_FINE') AND l.amount < 0 AND l.createdAt >= ? AND l.createdAt < ? AND p.status = 'active'
      GROUP BY l.playerId ORDER BY total DESC LIMIT 1`, prevMon, thisMon);

    let text = null;
    db.transaction(() => {
      db.run("INSERT OR REPLACE INTO meta VALUES ('weeklyReportKey', ?)", weekKey);
      if (topEarner || topTicketer || topVictim) {
        const earnerStr = topEarner ? `${topEarner.username}(+${topEarner.total.toLocaleString('zh-CN')})` : '暂无';
        const ticketerStr = topTicketer ? `${topTicketer.username}(${topTicketer.cnt}单/+${topTicketer.total.toLocaleString('zh-CN')})` : '暂无';
        const victimStr = topVictim ? `${topVictim.username}(-${topVictim.total.toLocaleString('zh-CN')})` : '暂无';
        text = `📰【本周朋友局小报】收益王：${earnerStr} ｜ 贴条狂魔：${ticketerStr} ｜ 最大冤种：${victimStr}`;
        pushFeed('WEEKLY_REPORT', topEarner?.id || null, topEarner?.username || '社区小报',
          topVictim?.id || null, topVictim?.username || null, text, now);
      }
    });
    if (text) sendSse({ type: 'feed' });
    return text;
  }

  function leaderboard(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const nowMs = Date.now();
    purgeExpiredCars(nowMs);
    settleReportRewards(nowMs);
    const players = db.all("SELECT id, username, parkName, coins, maxActiveCars, createdAt FROM players WHERE status = 'active'");
    const carsByPlayer = new Map<string, { modelId: string }[]>();
    for (const c of db.all<{ playerId: string; modelId: string }>(
      "SELECT c.playerId, c.modelId FROM cars c JOIN players p ON p.id = c.playerId WHERE p.status = 'active' AND c.expiresAt = 0"
    )) {
      let arr = carsByPlayer.get(c.playerId);
      if (!arr) { arr = []; carsByPlayer.set(c.playerId, arr); }
      arr.push(c);
    }
    const withAsset = players.map(p => {
      const fleetAsset = fleetLicenseAssetValue(p.maxActiveCars);
      const permCars = carsByPlayer.get(p.id) || [];
      const asset = p.coins + fleetAsset + permCars.reduce((sum, c) => sum + modelOf(c).price, 0);
      const models = permCars.map(modelOf);
      const best = models.sort((x, y) => y.price - x.price)[0] || MODELS[0];
      return {
        id: p.id, username: p.username, nickname: p.username, parkName: p.parkName || '',
        coins: p.coins, asset, bestModel: best.name, createdAt: p.createdAt
      };
    });
    const cash = [...withAsset].sort((a, b) => b.coins - a.coins || a.createdAt - b.createdAt)
      .slice(0, 20).map((p, i) => ({ ...p, rank: i + 1 }));
    const asset = [...withAsset].sort((a, b) => b.asset - a.asset || a.createdAt - b.createdAt)
      .slice(0, 20).map((p, i) => ({ ...p, rank: i + 1 }));
    // 受罚榜：今日（北京时间）被贴/被举报的罚单都记在受害者账下（负数），聚合出最惨车主。
    // 排除贴条人/举报人自己的正数奖励行，只统计受害者一侧；每天 00:00 清零重算。
    const victims = db.all<{ id: string; username: string; nickname: string; tickets: number; reportCount: number; totalFine: number }>(
      `SELECT l.playerId AS id, p.username AS username, p.username AS nickname,
        SUM(CASE WHEN l.type = 'TICKET_FINE' THEN 1 ELSE 0 END) AS tickets,
        SUM(CASE WHEN l.type = 'REPORT_FINE' THEN 1 ELSE 0 END) AS reportCount,
        SUM(-l.amount) AS totalFine
      FROM ledger l JOIN players p ON p.id = l.playerId
      WHERE l.type IN ('TICKET_FINE', 'REPORT_FINE') AND l.amount < 0 AND p.status = 'active'
        AND l.createdAt >= ?
      GROUP BY l.playerId ORDER BY totalFine DESC LIMIT 20`,
      beijingDayStartMs(nowMs)
    ).map((row, i) => ({ ...row, rank: i + 1 }));
    // 累计受罚榜：流水会滚动裁剪，不能直接查 ledger；被贴次数与累计罚金取 player_stats（触发器随入账累加），
    // 被举报次数取 reports 全量（该表从不清理）。永不清零，排序口径与今日榜一致（按罚金）。
    const victimsAll = db.all<{ id: string; username: string; nickname: string; tickets: number; reportCount: number; totalFine: number }>(
      `SELECT p.id, p.username, p.username AS nickname,
        coalesce(s.ticketsReceived, 0) AS tickets,
        coalesce(rc.reportCount, 0) AS reportCount,
        coalesce(s.fineTotal, 0) AS totalFine
      FROM players p
      LEFT JOIN player_stats s ON s.playerId = p.id
      LEFT JOIN (SELECT carOwnerId, count(*) AS reportCount FROM reports GROUP BY carOwnerId) rc ON rc.carOwnerId = p.id
      WHERE p.status = 'active' AND coalesce(s.ticketsReceived, 0) + coalesce(rc.reportCount, 0) > 0
      ORDER BY totalFine DESC, tickets + reportCount DESC, p.id LIMIT 20`
    ).map((row, i) => ({ ...row, rank: i + 1 }));
    // 累计举报榜：次数/贡献从 reports 全量聚合（排序口径与今日榜一致：按贡献），累计分红取 player_stats 实发总额。
    const rewards = new Map(db.all<{ playerId: string; total: number }>(
      'SELECT playerId, reportRewards AS total FROM player_stats').map(row => [row.playerId, row.total]));
    const creditPenalties = new Map(db.all<{ playerId: string; total: number }>(
      'SELECT playerId, coalesce(sum(amount), 0) AS total FROM report_credit_penalties GROUP BY playerId'
    ).map(row => [row.playerId, row.total]));
    const reportsAll = db.all<{ id: string; username: string; reports: number; totalFine: number; totalCredit: number }>(
      `SELECT p.id, p.username, count(*) AS reports, sum(r.fineAmount) AS totalFine,
        sum(CASE WHEN r.poolCredit > 0 THEN r.poolCredit WHEN r.createdAt < ? THEN r.fineAmount ELSE 0 END) AS totalCredit
      FROM reports r JOIN players p ON p.id = r.reporterId
      WHERE p.status = 'active' GROUP BY p.id`, cutoverAt)
      .map(row => ({
        ...row,
        totalCredit: Math.max(0, row.totalCredit - (creditPenalties.get(row.id) ?? 0)),
        nickname: row.username,
        reward: rewards.get(row.id) ?? 0
      }))
      .sort((a, b) => b.totalCredit - a.totalCredit || b.totalFine - a.totalFine || b.reports - a.reports || a.id.localeCompare(b.id))
      .slice(0, 20).map((row, i) => ({ ...row, rank: i + 1 }));
    const todayStart = beijingDayStartMs(nowMs);
    const { awards: todayReports, distributable: todayPool, summary: todayPoolSummary } = previewPool(todayStart);
    const myReportsToday = db.get('SELECT count(*) AS c FROM reports WHERE reporterId = ? AND createdAt >= ?',
      player.id, todayStart).c;
    return ok(res, {
      cash, asset, todayReports, reportsAll, victims, victimsAll, todayPool, todayPoolSummary,
      myReportsToday, reportDailyLimit: null
    });
  }

  const FEED_CATEGORIES: Record<string, readonly string[]> = {
    enforce: ['BIG_TICKET', 'REVENGE_TICKET', 'BIG_REPORT', 'REPORT_DRIFT', 'REPORT_FAIL', 'REPORT_STREAK', 'SHIELD_BLOCK'],
    fun: ['CONE_LOCK', 'PARTY_GIFT', 'SPECIAL_SKILL', 'DISPATCH_BONUS', 'EVENT_GIFT', 'VALET_RETURN'],
    fleet: ['BUY_CAR', 'SELL_CAR', 'EXPAND_FLEET', 'POKEDEX_MILESTONE', 'REPORT_REWARD', 'WEEKLY_REPORT', 'PUBLIC_LOT_EXPAND', 'PUBLIC_LOT_SHRINK', 'AUTO_ARCHIVE', 'RENAME']
  };

  function feedData(
    viewer: { id: string },
    now = Date.now(),
    opts?: { limit?: number; before?: number; beforeId?: string; category?: string }
  ) {
    const rawLimit = Number(opts?.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 20;
    const before = Number(opts?.before);
    const hasBefore = Number.isFinite(before) && before > 0;
    const beforeId = String(opts?.beforeId || '').trim();
    const rawCat = String(opts?.category || 'all').trim();
    const category = rawCat === 'mine' || rawCat in FEED_CATEGORIES ? rawCat : 'all';

    const includePinned = !hasBefore && (category === 'all' || category === 'fleet' || category === 'mine');
    const pinnedCandidate = includePinned
      ? db.get(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
          FROM feed WHERE type = 'WEEKLY_REPORT' AND createdAt >= ? ORDER BY createdAt DESC, rowid DESC LIMIT 1`, now - WEEKLY_REPORT_PIN_MS)
      : null;
    const pinnedRow = pinnedCandidate && (category !== 'mine' || pinnedCandidate.actorId === viewer.id || pinnedCandidate.targetId === viewer.id)
      ? pinnedCandidate
      : null;

    // CAR_TICKET / CAR_REPORT 是小额监测事件，只用于微信提醒，不上公开动态（否则刷掉榜位）
    const conds: string[] = ["type NOT IN ('CAR_TICKET', 'CAR_REPORT')"];
    const args: (string | number)[] = [];
    if (category === 'mine') {
      conds.push('(actorId = ? OR targetId = ?)');
      args.push(viewer.id, viewer.id);
    } else if (category in FEED_CATEGORIES) {
      const types = FEED_CATEGORIES[category];
      conds.push(`type IN (${types.map(() => '?').join(',')})`);
      args.push(...types);
    }
    if (hasBefore) {
      const anchor = beforeId ? db.get<{ rowid: number }>('SELECT rowid FROM feed WHERE id = ?', beforeId) : null;
      if (anchor) {
        conds.push('(createdAt < ? OR (createdAt = ? AND rowid < ?))');
        args.push(before, before, anchor.rowid);
      } else {
        conds.push('createdAt < ?');
        args.push(before);
      }
    }
    const where = conds.join(' AND ');
    const fetched = db.all(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
      FROM feed WHERE ${where} ORDER BY createdAt DESC, rowid DESC LIMIT ?`, ...args, limit + 1);
    const hasMore = fetched.length > limit;
    const rows = hasMore ? fetched.slice(0, limit) : fetched;
    const lastRow = rows[rows.length - 1];
    const nextBefore = hasMore && lastRow ? lastRow.createdAt : 0;
    const nextBeforeId = hasMore && lastRow ? lastRow.id : '';

    const list = [];
    if (pinnedRow) list.push({ ...pinnedRow, pinned: true });
    for (const r of rows) {
      if (pinnedRow && r.id === pinnedRow.id) continue;
      list.push({ ...r, pinned: false });
    }
    const feedIds = list.map(item => item.id);
    const reactionMap = new Map<string, { counts: Record<string, number>; total: number; myReaction: string | null; recentActors: string[] }>();
    if (feedIds.length) {
      const placeholders = feedIds.map(() => '?').join(',');
      const rxRows = db.all<{ feedId: string; playerId: string; username: string; reaction: string }>(
        `SELECT r.feedId, r.playerId, p.username, r.reaction
         FROM feed_reactions r JOIN players p ON p.id = r.playerId
         WHERE r.feedId IN (${placeholders}) ORDER BY r.createdAt DESC`,
        ...feedIds
      );
      for (const rx of rxRows) {
        let entry = reactionMap.get(rx.feedId);
        if (!entry) {
          entry = { counts: {}, total: 0, myReaction: null, recentActors: [] };
          reactionMap.set(rx.feedId, entry);
        }
        entry.counts[rx.reaction] = (entry.counts[rx.reaction] || 0) + 1;
        entry.total++;
        if (rx.playerId === viewer.id) entry.myReaction = rx.reaction;
        if (entry.recentActors.length < 3 && !entry.recentActors.includes(rx.username)) {
          entry.recentActors.push(rx.username);
        }
      }
    }
    const enriched = list.map(item => ({
      ...item,
      reactionTargetId: resolveReactionTarget(item),
      reactions: reactionMap.get(item.id) || { counts: {}, total: 0, myReaction: null, recentActors: [] }
    }));
    return { list: enriched, hasMore, nextBefore, nextBeforeId };
  }

  function feed(req: Request, res: Response, url: URL) {
    const viewer = requireUser(req, url, res);
    if (!viewer) return;
    const limitParam = url.searchParams.get('limit');
    const beforeParam = url.searchParams.get('before');
    const beforeId = url.searchParams.get('beforeId') || '';
    const category = url.searchParams.get('category') || 'all';
    const limit = limitParam ? Number(limitParam) : 30;
    const before = beforeParam ? Number(beforeParam) : undefined;
    return ok(res, feedData(viewer, Date.now(), { limit, before, beforeId, category }));
  }

  // 流水页按时间窗查询：period=today/yesterday/week/month/year/all 或 custom(start,end 毫秒)。
  // 列表与盈亏分析同窗：列表限量展示，summary 对全窗 SQL 聚合（不受列表条数限制影响）。
  const LEDGER_PAGE_SIZE = 200;
  const LEDGER_CUSTOM_MAX_MS = 366 * 86400000;

  function ledger(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const now = Date.now();
    const period = url.searchParams.get('period') || '';
    let start = -Infinity;
    let end = Infinity;
    if (period === 'today') {
      start = beijingDayStartMs(now);
    } else if (period === 'yesterday') {
      start = beijingDayStartMs(now) - dayMs;
      end = start + dayMs;
    } else if (period === 'week') {
      start = beijingWeekStartMs(now);
    } else if (period === 'month') {
      start = beijingMonthStartMs(now);
    } else if (period === 'year') {
      start = beijingYearStartMs(now);
    } else if (period === 'custom') {
      const s = Number(url.searchParams.get('start'));
      const e = Number(url.searchParams.get('end'));
      if (!Number.isFinite(s) || !Number.isFinite(e) || s <= 0 || e <= s) return fail(res, 400, '自定义时间无效');
      if (e - s > LEDGER_CUSTOM_MAX_MS) return fail(res, 400, '自定义时间最长一年');
      start = s;
      end = e;
    }
    const windowed = period !== '';

    const conds = ['playerId = ?'];
    const args: (string | number)[] = [player.id];
    if (start > -Infinity) { conds.push('createdAt >= ?'); args.push(start); }
    if (end < Infinity) { conds.push('createdAt < ?'); args.push(end); }
    const where = conds.join(' AND ');

    // 无 period 的旧调用（bootstrap 快照只要最新列表）跳过聚合，保持原有成本
    if (!windowed) {
      const list = db.all(`SELECT id, type, amount, createdAt, counterpartyNickname FROM ledger
        WHERE ${where} ORDER BY createdAt DESC, rowid DESC LIMIT 100`, player.id);
      return ok(res, { list, total: list.length, truncated: false, summary: null });
    }

    const summary = db.get(`SELECT
        COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS incomeTotal,
        COALESCE(SUM(CASE WHEN amount > 0 THEN 1 ELSE 0 END), 0) AS incomeCount,
        COALESCE(SUM(CASE WHEN amount < 0 THEN amount ELSE 0 END), 0) AS expenseTotal,
        COALESCE(SUM(CASE WHEN amount < 0 THEN 1 ELSE 0 END), 0) AS expenseCount
      FROM ledger WHERE ${where}`, ...args);
    const typeRows = db.all(`SELECT type,
        SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS inTotal,
        SUM(CASE WHEN amount < 0 THEN amount ELSE 0 END) AS outTotal,
        SUM(CASE WHEN amount > 0 THEN 1 ELSE 0 END) AS inCount,
        SUM(CASE WHEN amount < 0 THEN 1 ELSE 0 END) AS outCount
      FROM ledger WHERE ${where} GROUP BY type`, ...args);
    const incomeTop = typeRows.filter(r => (r.inTotal || 0) > 0)
      .sort((a, b) => b.inTotal - a.inTotal).slice(0, 3)
      .map(r => ({ type: r.type, total: r.inTotal, count: r.inCount }));
    const expenseTop = typeRows.filter(r => (r.outTotal || 0) < 0)
      .sort((a, b) => a.outTotal - b.outTotal).slice(0, 3)
      .map(r => ({ type: r.type, total: r.outTotal, count: r.outCount }));

    // 资产涨跌：期末总资产（现金 + 永久车估值 + 名额执照，同财富榜口径）与时段变动。
    // 变动 = 净盈亏 回补 窗口内买车/扩执照（现金转资产，不算下跌），
    // 扣除「窗口前买入、窗口内卖掉」的车按目录折价率反推的原价（真·资产缩水）；
    // 窗口内一买一卖的车互抵不计（NOT EXISTS 排除），卖车折扣券与极老流水裁剪会带来少量估算误差。
    const permCars = db.all<{ modelId: string; effectivePrice?: number; createdAt: number }>(
      'SELECT modelId, effectivePrice, createdAt FROM cars WHERE playerId = ? AND expiresAt = 0', player.id);
    const vehicleValue = permCars.reduce((sum, c) => sum + modelOf(c).price, 0);
    const licenseValue = fleetLicenseAssetValue(player.maxActiveCars);
    const endTotal = player.coins + vehicleValue + licenseValue;
    const windowBought = start > -Infinity
      ? permCars.filter(c => c.createdAt >= start && (end === Infinity || c.createdAt < end))
      : permCars; // 累计窗期初为 0，现存车全部回补
    const boughtVehicle = windowBought.reduce((sum, c) => sum + modelOf(c).price, 0);
    const licenseGain = db.get<{ total: number }>(
      `SELECT COALESCE(SUM(-amount), 0) AS total FROM ledger WHERE ${where} AND type = 'EXPAND_FLEET' AND amount < 0`, ...args)!.total;
    let preSoldSql = `SELECT COALESCE(SUM(l.amount), 0) AS total
      FROM ledger l WHERE l.playerId = ? AND l.type = 'SELL_CAR' AND l.amount > 0`;
    const preArgs: (string | number)[] = [player.id];
    if (start > -Infinity) { preSoldSql += ' AND l.createdAt >= ?'; preArgs.push(start); }
    else { preSoldSql += ' AND l.createdAt >= ?'; preArgs.push(-8640000000000000); }
    if (end < Infinity) { preSoldSql += ' AND l.createdAt < ?'; preArgs.push(end); }
    else { preSoldSql += ' AND l.createdAt < ?'; preArgs.push(8640000000000000); }
    preSoldSql += ` AND NOT EXISTS (SELECT 1 FROM ledger b WHERE b.playerId = l.playerId
      AND b.type = 'BUY_CAR' AND b.ref = l.ref AND b.createdAt >= ? AND b.createdAt < ?)`;
    preArgs.push(start > -Infinity ? start : -8640000000000000, end < Infinity ? end : 8640000000000000);
    const preSoldRefund = db.get<{ total: number }>(preSoldSql, ...preArgs)!.total;
    const assetChange = Math.round(summary.incomeTotal + summary.expenseTotal + boughtVehicle + licenseGain
      - preSoldRefund / SELL_REFUND_RATE);

    const list = db.all(`SELECT id, type, amount, createdAt, counterpartyNickname FROM ledger
      WHERE ${where} ORDER BY createdAt DESC, rowid DESC LIMIT ${LEDGER_PAGE_SIZE}`, ...args);
    const total = db.get<{ c: number }>(`SELECT count(*) AS c FROM ledger WHERE ${where}`, ...args)?.c ?? 0;

    return ok(res, {
      list,
      total,
      truncated: total > list.length,
      summary: {
        incomeTotal: summary.incomeTotal, incomeCount: summary.incomeCount,
        expenseTotal: summary.expenseTotal, expenseCount: summary.expenseCount,
        net: summary.incomeTotal + summary.expenseTotal,
        incomeTop, expenseTop,
        assetChange: { change: assetChange, endTotal }
      }
    });
  }

  // 经济纠纷页：我与每位好友的四向对账（我贴TA / TA贴我 / 我举报TA / TA举报我）。
  // 贴条取 ticket_pairs 累计表（v26 起实时累加，存量按留存记录回填）；
  // 举报直接聚合 reports 全量（该表从不清理，开服以来精确），金额口径为车主实扣罚金 actualFine。
  function disputes(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    type PairStat = { count: number; fine: number; lastAt: number };
    const statOf = (r?: PairStat): { count: number; fine: number } => ({ count: r?.count || 0, fine: r?.fine || 0 });
    const ticketsGiven = new Map(db.all<PairStat & { id: string }>(
      'SELECT visitorId AS id, tickets AS count, fineTotal AS fine, lastAt FROM ticket_pairs WHERE hostId = ?', player.id
    ).map(r => [r.id, r]));
    const ticketsTaken = new Map(db.all<PairStat & { id: string }>(
      'SELECT hostId AS id, tickets AS count, fineTotal AS fine, lastAt FROM ticket_pairs WHERE visitorId = ?', player.id
    ).map(r => [r.id, r]));
    const reportsMade = new Map(db.all<PairStat & { id: string }>(
      `SELECT carOwnerId AS id, count(*) AS count, coalesce(sum(actualFine), 0) AS fine, max(createdAt) AS lastAt
       FROM reports WHERE reporterId = ? GROUP BY carOwnerId`, player.id
    ).map(r => [r.id, r]));
    const reportsTaken = new Map(db.all<PairStat & { id: string }>(
      `SELECT reporterId AS id, count(*) AS count, coalesce(sum(actualFine), 0) AS fine, max(createdAt) AS lastAt
       FROM reports WHERE carOwnerId = ? GROUP BY reporterId`, player.id
    ).map(r => [r.id, r]));
    const totalOf = (row: { myTickets: { fine: number }; theirTickets: { fine: number }; myReports: { fine: number }; theirReports: { fine: number } }) =>
      row.myTickets.fine + row.theirTickets.fine + row.myReports.fine + row.theirReports.fine;
    const list = db.all<{ id: string; username: string; parkName: string }>(
      "SELECT id, username, parkName FROM players WHERE status = 'active' AND id != ?", player.id
    ).map(f => {
      const given = ticketsGiven.get(f.id);
      const taken = ticketsTaken.get(f.id);
      const made = reportsMade.get(f.id);
      const recv = reportsTaken.get(f.id);
      const row = {
        id: f.id, username: f.username, parkName: f.parkName || '',
        myTickets: statOf(given), theirTickets: statOf(taken),
        myReports: statOf(made), theirReports: statOf(recv),
        lastAt: Math.max(given?.lastAt || 0, taken?.lastAt || 0, made?.lastAt || 0, recv?.lastAt || 0)
      };
      return { ...row, total: totalOf(row) };
    })
      .sort((a, b) => b.total - a.total || b.lastAt - a.lastAt || a.username.localeCompare(b.username, 'zh'));
    return ok(res, { list });
  }

  function messagesData(player: { id: string }) {
    const list = db.all(`SELECT m.id, m."from" AS fromId, p.username AS "from", m.text, m.createdAt
      FROM messages m JOIN players p ON p.id = m."from" WHERE m."to" = ? ORDER BY m.createdAt DESC, m.rowid DESC LIMIT 20`, player.id);
    return { list };
  }

  function messages(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, messagesData(player));
  }

  function cleanupExpiredData(now = Date.now()) {
    const dayKey = localDayKey(now);
    const lastCleanup = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'lastCleanupDay'")?.value;
    if (lastCleanup === dayKey) return;
    const cutoffDay = localDayKey(now - 7 * 86400000);
    db.transaction(() => {
      db.run('DELETE FROM active_effects WHERE expiresAt <= ?', now - 3600000);
      db.run('DELETE FROM lot_cooldowns WHERE untilAt <= ?', now - 3600000);
      db.run('DELETE FROM feed_reactions WHERE feedId NOT IN (SELECT id FROM feed)');
      db.run("DELETE FROM meta WHERE (key LIKE 'sp02Valet:%' OR key LIKE 'xmasAirdrop:%' OR key LIKE 'partyGiftRecv:%' OR key LIKE 'activeDay:%') AND substr(key, -10) < ?", cutoffDay);
      db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('lastCleanupDay', ?)", dayKey);
    });
  }

  return { dividendEstimate, settleReportRewards, settleWeeklyReport, friendlyLotStatus, claimFriendlyReward, reactFeed, leaderboard, feedData, feed, ledger, disputes, messagesData, messages, cleanupExpiredData };
}
