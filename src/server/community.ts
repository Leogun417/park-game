import { poolCoins, poolConcaveShare, poolWeight } from '../shared/report-pool';
import type { GameServices, Request, Response } from './service-types';

export function createCommunity(services: Pick<GameServices,
  'LEDGER_MAX_ROWS' | 'MODELS' | 'REPORT_POOL_FLOOR' | 'WEEKLY_REPORT_PIN_MS'
  | 'beijingDayStartMs' | 'beijingWeekStartMs' | 'db' | 'fleetLicenseAssetValue' | 'localDayKey'
  | 'localWeekKey' | 'modelOf' | 'ok' | 'purgeExpiredCars' | 'pushFeed' | 'pushLedger' | 'requireUser'
  | 'sendSse' | 'trimHistory'
>) {
  const {
    LEDGER_MAX_ROWS, MODELS, REPORT_POOL_FLOOR, WEEKLY_REPORT_PIN_MS,
    beijingDayStartMs, beijingWeekStartMs, db, fleetLicenseAssetValue, localDayKey, localWeekKey,
    modelOf, ok, purgeExpiredCars, pushFeed, pushLedger, requireUser, sendSse, trimHistory
  } = services;

  const dayMs = 86400000;
  const cutoverAt = Number(db.get("SELECT value FROM meta WHERE key = 'economy43CutoverAt'")?.value ?? 0);

  function reportBoard(start: number) {
    return db.all(`SELECT p.id, p.username, count(*) AS reports, sum(r.fineAmount) AS totalFine,
      sum(CASE WHEN r.poolCredit > 0 THEN r.poolCredit WHEN r.createdAt < ? THEN r.fineAmount ELSE 0 END) AS totalCredit,
      count(CASE WHEN r.createdAt < ? THEN 1 END) AS legacyReports FROM reports r JOIN players p ON p.id = r.reporterId
      WHERE r.createdAt >= ? AND r.createdAt < ? AND p.status = 'active' GROUP BY p.id
      ORDER BY totalCredit DESC, totalFine DESC, reports DESC, min(r.createdAt), p.id`, cutoverAt, cutoverAt, start, start + dayMs)
      .map((row, i) => ({ ...row, rank: i + 1, nickname: row.username }));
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
    const distributable = !totalWeight ? 0 : legacyOnly && countWeight
      ? REPORT_POOL_FLOOR : Math.max(REPORT_POOL_FLOOR, added + released);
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
      const amount = Math.max(REPORT_POOL_FLOOR, added + Math.min(pool.summary.opening, added));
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
      WHERE l.type = 'PARK_INCOME' AND l.amount > 0 AND l.createdAt >= ? AND l.createdAt < ? AND p.status = 'active'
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
    const withAsset = players.map(p => {
      const fleetAsset = fleetLicenseAssetValue(p.maxActiveCars);
      const permCars = db.all('SELECT modelId FROM cars WHERE playerId = ? AND expiresAt = 0', p.id);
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
    const reportsAll = db.all<{ id: string; username: string; reports: number; totalFine: number; totalCredit: number }>(
      `SELECT p.id, p.username, count(*) AS reports, sum(r.fineAmount) AS totalFine,
        sum(CASE WHEN r.poolCredit > 0 THEN r.poolCredit WHEN r.createdAt < ? THEN r.fineAmount ELSE 0 END) AS totalCredit
      FROM reports r JOIN players p ON p.id = r.reporterId
      WHERE p.status = 'active' GROUP BY p.id
      ORDER BY totalCredit DESC, totalFine DESC, reports DESC, p.id`, cutoverAt)
      .map(row => ({ ...row, nickname: row.username, reward: rewards.get(row.id) ?? 0 }))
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

  function feed(req: Request, res: Response, url: URL) {
    if (!requireUser(req, url, res)) return;
    const now = Date.now();
    const pinnedRow = db.get(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
      FROM feed WHERE type = 'WEEKLY_REPORT' AND createdAt >= ? ORDER BY rowid DESC LIMIT 1`, now - WEEKLY_REPORT_PIN_MS);
    // CAR_TICKET / CAR_REPORT 是小额监测事件，只用于微信提醒，不上公开动态（否则刷掉 30 条榜位）
    const rows = db.all(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
      FROM feed WHERE type NOT IN ('CAR_TICKET', 'CAR_REPORT') ORDER BY rowid DESC LIMIT 30`);
    const list = [];
    if (pinnedRow) list.push({ ...pinnedRow, pinned: true });
    for (const r of rows) {
      if (pinnedRow && r.id === pinnedRow.id) continue;
      list.push({ ...r, pinned: false });
    }
    return ok(res, { list });
  }

  function ledger(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const list = db.all(`SELECT id, type, amount, createdAt, counterpartyNickname FROM ledger
      WHERE playerId = ? ORDER BY rowid DESC LIMIT 100`, player.id);
    return ok(res, { list });
  }

  function messages(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const list = db.all(`SELECT m.id, m."from" AS fromId, p.username AS "from", m.text, m.createdAt
      FROM messages m JOIN players p ON p.id = m."from" WHERE m."to" = ? ORDER BY m.rowid DESC LIMIT 20`, player.id);
    return ok(res, { list });
  }

  return { dividendEstimate, settleReportRewards, settleWeeklyReport, leaderboard, feed, ledger, messages };
}
