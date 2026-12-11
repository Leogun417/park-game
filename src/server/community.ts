import type { GameServices, Request, Response } from './service-types';

export function createCommunity(services: Pick<GameServices,
  'LEDGER_MAX_ROWS' | 'MODELS' | 'REPORT_POOL_FLOOR' | 'REPORT_POOL_RETURN_RATE' | 'WEEKLY_REPORT_PIN_MS'
  | 'db' | 'fleetLicenseAssetValue' | 'localDayKey' | 'localWeekKey' | 'modelOf' | 'ok' | 'purgeExpiredCars'
  | 'pushFeed' | 'pushLedger' | 'requireUser' | 'sendSse' | 'trimHistory'
>) {
  const {
    LEDGER_MAX_ROWS, MODELS, REPORT_POOL_FLOOR, REPORT_POOL_RETURN_RATE, WEEKLY_REPORT_PIN_MS, db,
    fleetLicenseAssetValue, localDayKey, localWeekKey, modelOf, ok, purgeExpiredCars, pushFeed, pushLedger,
    requireUser, sendSse, trimHistory
  } = services;

  function settleReportRewards(now: number) {
    const y = new Date(now - 24 * 60 * 60 * 1000);
    const yKey = localDayKey(y.getTime());
    const last = db.get("SELECT value FROM meta WHERE key = 'reportRewardDay'")?.value;
    if (last === yKey) return;
    const yStart = new Date(y.getFullYear(), y.getMonth(), y.getDate()).getTime();
    const yEnd = yStart + 24 * 60 * 60 * 1000;
    const rows = db.all(`SELECT r.reporterId, count(*) AS c, coalesce(sum(r.fineAmount), 0) AS totalFine,
      coalesce(sum(CASE WHEN r.poolCredit > 0 THEN r.poolCredit ELSE r.fineAmount END), 0) AS totalCredit
      FROM reports r JOIN players p ON p.id = r.reporterId
      WHERE r.createdAt >= ? AND r.createdAt < ? AND p.status = 'active'
      GROUP BY r.reporterId
      ORDER BY totalCredit DESC, totalFine DESC, c DESC, min(r.createdAt) ASC`, yStart, yEnd);
    if (!rows.length) {
      db.run("INSERT OR REPLACE INTO meta VALUES ('reportRewardDay', ?)", yKey);
      return;
    }
    const totalConfiscated = db.get(`SELECT coalesce(sum(fineAmount), 0) AS s FROM reports
      WHERE createdAt >= ? AND createdAt < ?`, yStart, yEnd).s;
    const allCreditSum = rows.reduce((s, r) => s + r.totalCredit, 0);
    const allCountSum = rows.reduce((s, r) => s + r.c, 0);
    const useCreditWeight = totalConfiscated > 0 && allCreditSum > 0;
    const distributable = useCreditWeight
      ? Math.max(REPORT_POOL_FLOOR, Math.floor(totalConfiscated * REPORT_POOL_RETURN_RATE))
      : REPORT_POOL_FLOOR;

    const rewarded: { rank: number; username: string; nickname: string; reports: number; totalFine: number; totalCredit: number; reward: number }[] = [];
    db.transaction(() => {
      rows.forEach((row, i) => {
        const p = db.get("SELECT id, username FROM players WHERE id = ? AND status = 'active'", row.reporterId);
        if (!p) return;
        const weight = useCreditWeight ? (row.totalCredit / allCreditSum) : (row.c / allCountSum);
        const reward = Math.floor(distributable * weight);
        if (reward <= 0) return;
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', reward, p.id);
        pushLedger(p.id, 'REPORT_REWARD', reward, 'daily-' + yKey, now);
        rewarded.push({ rank: i + 1, username: p.username, nickname: p.username, reports: row.c, totalFine: row.totalFine, totalCredit: row.totalCredit, reward });
      });
      db.run("INSERT OR REPLACE INTO meta VALUES ('reportRewardDay', ?)", yKey);
      if (rewarded.length) {
        const top = rewarded[0];
        pushFeed('REPORT_REWARD', null, top.username, null, null,
          `昨日举报分红池揭晓：${top.username} 领跑贡献榜获分红 ${top.reward.toLocaleString('zh-CN')} 金币（全员奖池 ${distributable.toLocaleString('zh-CN')}，共 ${rewarded.length} 位参与者瓜分）`, now);
      }
      trimHistory('ledger', LEDGER_MAX_ROWS);
    });
    if (rewarded.length) {
      sendSse({ type: 'report-reward', list: rewarded });
      sendSse({ type: 'feed' });
    }
  }

  function settleWeeklyReport(now: number) {
    const weekKey = localWeekKey(now);
    const last = db.get("SELECT value FROM meta WHERE key = 'weeklyReportKey'")?.value;
    if (last === weekKey) return null;
    const d = new Date(now);
    const dayOffset = (d.getDay() + 6) % 7; // Monday = 0
    const thisMon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayOffset).getTime();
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
    purgeExpiredCars(Date.now());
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
    const now = new Date();
    const y = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const yStart = new Date(y.getFullYear(), y.getMonth(), y.getDate()).getTime();
    const yKey = localDayKey(y.getTime());
    const topReports = db.all(`SELECT p.id, p.username, count(*) AS c, coalesce(sum(r.fineAmount), 0) AS totalFine,
      coalesce(sum(CASE WHEN r.poolCredit > 0 THEN r.poolCredit ELSE r.fineAmount END), 0) AS totalCredit FROM reports r
      JOIN players p ON p.id = r.reporterId
      WHERE r.createdAt >= ? AND r.createdAt < ? AND p.status = 'active' GROUP BY r.reporterId
      ORDER BY totalCredit DESC, totalFine DESC, c DESC, min(r.createdAt) LIMIT 10`, yStart, yStart + 24 * 60 * 60 * 1000);
    const rewardRows = db.all("SELECT playerId, amount FROM ledger WHERE type = 'REPORT_REWARD' AND ref = ?", 'daily-' + yKey);
    const rewardMap = Object.fromEntries(rewardRows.map(row => [row.playerId, row.amount]));
    const reports = topReports.map((row, i) => ({
      id: row.id, username: row.username, nickname: row.username, rank: i + 1,
      reports: row.c, totalFine: row.totalFine, totalCredit: row.totalCredit, reward: rewardMap[row.id] || 0
    }));
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const todayReports = db.all(`SELECT p.id, p.username, count(*) AS c, coalesce(sum(r.fineAmount), 0) AS totalFine,
      coalesce(sum(CASE WHEN r.poolCredit > 0 THEN r.poolCredit ELSE r.fineAmount END), 0) AS totalCredit FROM reports r
      JOIN players p ON p.id = r.reporterId
      WHERE r.createdAt >= ? AND p.status = 'active' GROUP BY r.reporterId
      ORDER BY totalCredit DESC, totalFine DESC, c DESC, min(r.createdAt) LIMIT 10`, todayStart).map((row, i) => ({
      id: row.id, username: row.username, nickname: row.username, rank: i + 1,
      reports: row.c, totalFine: row.totalFine, totalCredit: row.totalCredit
    }));
    const todayPool = Math.floor(
      db.get('SELECT coalesce(sum(fineAmount), 0) AS s FROM reports WHERE createdAt >= ?', todayStart).s * REPORT_POOL_RETURN_RATE
    );
    const myReportsToday = db.get('SELECT count(*) AS c FROM reports WHERE reporterId = ? AND createdAt >= ?',
      player.id, todayStart).c;
    return ok(res, {
      cash, asset, reports, todayReports, todayPool,
      myReportsToday, reportDailyLimit: null
    });
  }

  function feed(req: Request, res: Response, url: URL) {
    if (!requireUser(req, url, res)) return;
    const now = Date.now();
    const pinnedRow = db.get(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
      FROM feed WHERE type = 'WEEKLY_REPORT' AND createdAt >= ? ORDER BY rowid DESC LIMIT 1`, now - WEEKLY_REPORT_PIN_MS);
    const rows = db.all(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
      FROM feed ORDER BY rowid DESC LIMIT 30`);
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

  return { settleReportRewards, settleWeeklyReport, leaderboard, feed, ledger, messages };
}
