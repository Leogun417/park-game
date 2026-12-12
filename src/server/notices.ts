import type { GameServices, Request, Response } from './service-types';

export function createNotices(services: Pick<GameServices,
  'CAP_MINUTES' | 'RELEASES' | 'db' | 'displayParkName' | 'fail' | 'modelOf' | 'ok' | 'readBody'
  | 'requireUser'
>) {
  const {
    CAP_MINUTES, RELEASES, db, displayParkName, fail, modelOf, ok, readBody, requireUser
  } = services;

  function briefing(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    const since = player.lastSeenAt || player.lastLoginAt || player.createdAt;
    const tickets = db.all(`SELECT id, amount, counterpartyNickname, createdAt FROM ledger
      WHERE playerId = ? AND type = 'TICKET_FINE' AND amount < 0 AND createdAt > ?
      ORDER BY rowid DESC LIMIT 10`, player.id, since);
    const reports = db.all(`SELECT id, amount, counterpartyNickname, createdAt FROM ledger
      WHERE playerId = ? AND type = 'REPORT_FINE' AND amount < 0 AND createdAt > ?
      ORDER BY rowid DESC LIMIT 10`, player.id, since);
    const rewards = db.all(`SELECT id, amount, ref, createdAt FROM ledger
      WHERE playerId = ? AND type = 'REPORT_REWARD' AND createdAt > ?
      ORDER BY rowid DESC LIMIT 5`, player.id, since);
    const messages = db.all(`SELECT m.id, m."from" AS fromId, p.username AS "from", m.text, m.createdAt
      FROM messages m JOIN players p ON p.id = m."from"
      WHERE m."to" = ? AND m.createdAt > ? ORDER BY m.rowid DESC LIMIT 10`, player.id, since);
    const parkedOnMe = db.all(`SELECT s."index" AS slotIndex, c.playerId AS carOwnerId, p.username AS carOwnerNickname, c.modelId, c.parkedAt
      FROM cars c JOIN slots s ON s.id = c.parkedSlotId JOIN players p ON p.id = c.playerId
      WHERE s.playerId = ? AND c.playerId != ? AND c.parkedAt > ? ORDER BY c.parkedAt DESC`,
    player.id, player.id, since).map(r => ({
      slotIndex: r.slotIndex, carOwnerId: r.carOwnerId, carOwnerNickname: r.carOwnerNickname,
      modelName: modelOf(r).name, parkedAt: r.parkedAt
    }));
    const fullCars = db.all(`SELECT c.id, c.modelId, c.accruedCoin, c.settledMinutes, c.parkedAt, s."index" AS slotIndex,
      host.id AS hostId, host.username AS hostNickname, host.parkName AS hostParkName
      FROM cars c JOIN slots s ON s.id = c.parkedSlotId JOIN players host ON host.id = s.playerId
      WHERE c.playerId = ? AND c.parkedSlotId IS NOT NULL AND c.factor > 0
        AND (c.settledMinutes >= ? OR (? - c.parkedAt) >= ?)`,
    player.id, CAP_MINUTES, time, CAP_MINUTES * 60000).map(r => ({
      id: r.id, modelName: modelOf(r).name, accruedCoin: r.accruedCoin,
      slotIndex: r.slotIndex, hostId: r.hostId, hostNickname: r.hostNickname,
      hostDisplayParkName: displayParkName(r.hostNickname, r.hostParkName)
    }));
    const hasUpdates = Boolean(tickets.length || reports.length || rewards.length ||
      messages.length || parkedOnMe.length || fullCars.length);
    return ok(res, { since, hasUpdates, tickets, reports, rewards, messages, parkedOnMe, fullCars });
  }

  function meSeen(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const lastSeenAt = Date.now();
    db.run('UPDATE players SET lastSeenAt = ? WHERE id = ?', lastSeenAt, player.id);
    return ok(res, { lastSeenAt });
  }

  // 同一版本号可能只改文案再发一次：已读键带上 revision，旧读者会重新看到一次公告。
  const noticeKey = (rel: { version: string; revision?: number }) =>
    (rel.revision ?? 1) > 1 ? rel.version + '#' + rel.revision : rel.version;
  const versionOfKey = (key: string) => key.split('#')[0];

  function announcement(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const latest = RELEASES[0] || null;
    const seenKey = db.get('SELECT value FROM meta WHERE key = ?', 'releaseSeen:' + player.id)?.value || '';
    return ok(res, {
      latest,
      history: RELEASES,
      seenVersion: versionOfKey(seenKey),
      shouldShow: Boolean(latest && seenKey !== noticeKey(latest))
    });
  }

  async function announcementSeen(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const reqVersion = String(b.version || RELEASES[0]?.version || '').trim();
    const rel = RELEASES.find(r => r.version === reqVersion);
    if (!reqVersion || !rel) {
      return fail(res, 400, '公告版本号无效');
    }
    db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'releaseSeen:' + player.id, noticeKey(rel));
    return ok(res, { seenVersion: reqVersion });
  }

  return { briefing, meSeen, announcement, announcementSeen };
}
