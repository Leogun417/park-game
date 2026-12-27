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
  const isReleasePublished = (rel: { showFrom?: string }, now: number) => {
    if (!rel.showFrom) return true;
    const from = Date.parse(rel.showFrom);
    return Number.isFinite(from) ? now >= from : true;
  };
  const publishedReleases = (now: number) => RELEASES.filter(r => isReleasePublished(r, now));
  const isFeaturedActive = (rel: { featured?: boolean; pinUntil?: string }, now: number) => {
    if (!rel.featured) return false;
    if (!rel.pinUntil) return true;
    const until = Date.parse(rel.pinUntil);
    return Number.isFinite(until) ? now <= until : true;
  };
  const currentReleases = (now: number) => {
    const published = publishedReleases(now);
    const latest = published[0] || null;
    const featuredCandidate = published.find(r => isFeaturedActive(r, now)) || null;
    const featured = featuredCandidate && (!latest || featuredCandidate.version !== latest.version)
      ? featuredCandidate
      : null;
    return { latest, featured, published };
  };

  function latestPublishedRelease(now = Date.now()) {
    return publishedReleases(now)[0] || null;
  }

  function announcement(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const { latest, featured, published } = currentReleases(Date.now());
    const releaseSeenKey = db.get('SELECT value FROM meta WHERE key = ?', 'releaseSeen:' + player.id)?.value || '';
    const featuredSeenKey = db.get('SELECT value FROM meta WHERE key = ?', 'featuredSeen:' + player.id)?.value || '';
    const latestShouldShow = Boolean(latest && releaseSeenKey !== noticeKey(latest));
    // 兼容历史已读：若玩家在旧版机制下已通过 releaseSeen 看过该大版本同 revision，不再重复打扰。
    const featuredShouldShow = Boolean(
      featured &&
      featuredSeenKey !== noticeKey(featured) &&
      releaseSeenKey !== noticeKey(featured)
    );
    const shouldShow = latestShouldShow || featuredShouldShow;
    const initialTab: 'featured' | 'latest' = featuredShouldShow ? 'featured' : 'latest';
    return ok(res, {
      latest,
      featured,
      history: published,
      seenVersion: versionOfKey(releaseSeenKey),
      featuredSeenVersion: versionOfKey(featuredSeenKey),
      latestShouldShow,
      featuredShouldShow,
      shouldShow,
      initialTab
    });
  }

  async function announcementSeen(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const { latest, featured, published } = currentReleases(Date.now());
    const rawList: string[] = Array.isArray(b.versions)
      ? [...new Set(b.versions.map((v: unknown) => String(v || '').trim()).filter(Boolean))].slice(0, 20)
      : [];
    if (!rawList.length) {
      const single = String(b.version || latest?.version || '').trim();
      if (single) rawList.push(single);
    }
    const targets = rawList.map(v => published.find(r => r.version === v));
    if (!rawList.length || targets.some(r => !r)) {
      return fail(res, 400, '公告版本号无效');
    }
    let releaseSeenKey = db.get('SELECT value FROM meta WHERE key = ?', 'releaseSeen:' + player.id)?.value || '';
    let featuredSeenKey = db.get('SELECT value FROM meta WHERE key = ?', 'featuredSeen:' + player.id)?.value || '';
    const markedVersions: string[] = [];
    db.transaction(() => {
      for (const rel of targets) {
        if (!rel) continue;
        const key = noticeKey(rel);
        const isFeatured = Boolean(featured && rel.version === featured.version);
        const isLatest = Boolean(latest && rel.version === latest.version);
        if (isFeatured) {
          db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'featuredSeen:' + player.id, key);
          featuredSeenKey = key;
        }
        if (isLatest || !isFeatured) {
          db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'releaseSeen:' + player.id, key);
          releaseSeenKey = key;
        }
        if (!markedVersions.includes(rel.version)) markedVersions.push(rel.version);
      }
    });
    return ok(res, {
      seenVersion: versionOfKey(releaseSeenKey),
      featuredSeenVersion: versionOfKey(featuredSeenKey),
      versions: markedVersions
    });
  }

  return { briefing, meSeen, announcement, announcementSeen, latestPublishedRelease };
}
