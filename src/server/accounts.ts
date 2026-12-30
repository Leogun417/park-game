import { valetRemaining } from '../shared/valet';
import { PUBLIC_LOT_STATUS_CLOSED, PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_OPEN } from '../shared/public-lots';
import type { GameServices, PlayerRow, Request, Response } from './service-types';

export function createAccounts(services: Pick<GameServices,
  'MAX_ACTIVE_CARS_LIMIT' | 'MODELS' | 'PARK_NAME_COOLDOWN' | 'SLOT3_PRICE' | 'TICKET_DAILY_FULL_LIMIT'
  | 'purgeExpiredCars' | 'TOKEN_TTL' | 'closeStream' | 'createStarter' | 'crypto' | 'db' | 'displayParkName' | 'fail'
  | 'getToken' | 'getTopRival' | 'localDayKey' | 'nextFleetExpansion' | 'ok' | 'parseUnlocked'
  | 'pokedexBonusPct' | 'pushFeed' | 'readBody' | 'requireUser' | 'sendSse' | 'uid' | 'getAdminPin'
> & {
  eventPayloadForPlayer?: (playerId: string, time?: number) => unknown;
  friendlyLotStatus?: (playerId: string, time?: number) => unknown;
  syncPublicLots?: (now?: number, options?: { broadcast?: boolean }) => unknown;
  maxSessionsPerUser?: number;
  onAuthSuccess?: (playerId: string, req: Request, eventType: 'LOGIN' | 'REGISTER', time: number) => void;
}) {
  const {
    MAX_ACTIVE_CARS_LIMIT, MODELS, PARK_NAME_COOLDOWN, SLOT3_PRICE, TICKET_DAILY_FULL_LIMIT, TOKEN_TTL,
    purgeExpiredCars, closeStream, createStarter, crypto, db, displayParkName, fail, getToken, getTopRival, localDayKey,
    nextFleetExpansion, ok, parseUnlocked, pokedexBonusPct, pushFeed, readBody, requireUser, sendSse, uid,
    getAdminPin
  } = services;

  function seedInvites(count: number, time: number) {
    db.run('DELETE FROM invites WHERE usedBy IS NULL AND expiresAt <= ?', time);
    const codes = [];
    while (codes.length < count) {
      const code = crypto.randomBytes(4).toString('hex').toUpperCase();
      if (db.run('INSERT OR IGNORE INTO invites VALUES (?, NULL, ?, ?)',
        code, time, time + TOKEN_TTL).changes) codes.push(code);
    }
    return codes;
  }

  function hashPin(username: string, pin: unknown) {
    return crypto.scryptSync(String(pin), 'qcw:' + String(username), 16).toString('hex');
  }

  function newSession(role: 'user' | 'admin', playerId: string | null, time: number) {
    db.run('DELETE FROM sessions WHERE expiresAt <= ?', time);
    const maxSessions = services.maxSessionsPerUser ?? 3;
    if (role === 'user' && playerId && maxSessions > 0) {
      const existing = db.all<{ token: string }>(
        "SELECT token FROM sessions WHERE role = 'user' AND playerId = ? ORDER BY createdAt ASC, rowid ASC",
        playerId
      );
      if (existing.length >= maxSessions) {
        const evict = existing.slice(0, existing.length - maxSessions + 1);
        for (const row of evict) {
          db.run('DELETE FROM sessions WHERE token = ?', row.token);
          closeStream(row.token);
        }
      }
    }
    const token = uid(role === 'admin' ? 'a' : 't');
    db.run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', token, role, playerId, time, time + TOKEN_TTL);
    return token;
  }

  function playerPinSalt(player: Pick<PlayerRow, 'username' | 'pinSalt'>) {
    return player.pinSalt || player.username;
  }

  function renamePlayerAccount(player: Pick<PlayerRow, 'id' | 'username' | 'pinSalt'>, newUsername: string, { consumeSelfQuota, time }: { consumeSelfQuota: boolean; time: number }) {
    const oldUsername = player.username;
    const salt = playerPinSalt(player);
    db.run(`UPDATE players SET username = ?, pinSalt = ?, usernameChanged = CASE WHEN ? THEN 1 ELSE usernameChanged END
      WHERE id = ?`, newUsername, salt, consumeSelfQuota ? 1 : 0, player.id);
    db.run('UPDATE ledger SET counterpartyNickname = ? WHERE counterpartyNickname = ?', newUsername, oldUsername);
    db.run('UPDATE parking_history SET visitorUsername = ? WHERE visitorId = ?', newUsername, player.id);
    db.run('UPDATE feed SET actorNickname = ? WHERE actorId = ?', newUsername, player.id);
    db.run('UPDATE feed SET targetNickname = ? WHERE targetId = ?', newUsername, player.id);
    pushFeed('RENAME', player.id, newUsername, null, null,
      `「${oldUsername}」已更名为「${newUsername}」`, time);
  }

  function publicPlayer(p: PlayerRow) {
    const unlockedModels = parseUnlocked(p.unlockedModels);
    const pokedexClaimed = [...new Set(String(p.pokedexClaimed || '').split(',').map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const now = Date.now();
    const today = localDayKey(now);
    const maxActiveCars = p.maxActiveCars || 2;
    const usernameChanged = Number(p.usernameChanged || 0);
    const escortActive = (p.escortDiscountLeft || 0) > 0 && (p.escortExpiresAt || 0) > now;
    const hasValetVoucher = (p.valetVoucherExpiresAt || 0) > now;
    const hasFriendlyBadge = (p.friendlyBadgeUntil || 0) > now;
    return {
      id: p.id, username: p.username, nickname: p.username, parkName: p.parkName || '',
      displayParkName: displayParkName(p.username, p.parkName),
      usernameChanged, canChangeUsername: usernameChanged < 1,
      coins: p.coins, maxActiveCars,
      maxActiveCarsLimit: MAX_ACTIVE_CARS_LIMIT,
      nextExpansion: nextFleetExpansion(maxActiveCars),
      slot3Price: SLOT3_PRICE,
      valetRemaining: valetRemaining(p, today),
      escortActive,
      escortExpiresAt: escortActive ? (p.escortExpiresAt || 0) : 0,
      hasValetVoucher,
      valetVoucherExpiresAt: hasValetVoucher ? (p.valetVoucherExpiresAt || 0) : 0,
      friendlyBadgeActive: hasFriendlyBadge,
      friendlyBadgeUntil: hasFriendlyBadge ? (p.friendlyBadgeUntil || 0) : 0,
      dailyTicketCount: p.dailyTicketDay === today ? (p.dailyTicketCount || 0) : 0,
      dailyTicketLimit: TICKET_DAILY_FULL_LIMIT,
      pokedexBonusPct: pokedexBonusPct(unlockedModels.length),
      pokedexClaimed,
      createdAt: p.createdAt, nicknameChangedAt: p.nicknameChangedAt,
      unlockedModels,
      wxBound: Boolean(p.wxOpenid),
      wxNotifyOff: String(p.wxNotifyOff || '').split(',').filter(Boolean),
      lastSeenAt: p.lastSeenAt || 0
    };
  }

  async function authRegister(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const code = String(b.inviteCode || '').trim().toUpperCase();
    const username = String(b.username ?? b.nickname ?? '').trim().slice(0, 12);
    if (!username) return fail(res, 400, '请输入用户名');
    if (username.startsWith('市政公共车场')) return fail(res, 400, '该名称为系统保留名称，请换一个');
    const pin = String(b.pin || '').trim();
    if (!/^\d{4}$/.test(pin)) return fail(res, 400, '请设置 4 位数字 PIN');

    const time = Date.now();
    const invite = db.get('SELECT code FROM invites WHERE code = ? AND usedBy IS NULL AND expiresAt > ?', code, time);
    if (!invite) return fail(res, 400, '邀请码无效或已过期');
    if (db.get('SELECT 1 FROM players WHERE username = ?', username)) return fail(res, 400, '用户名已被占用');
    if (db.get(
      'SELECT count(*) AS count FROM players WHERE status NOT IN (?, ?, ?)',
      PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_CLOSED
    ).count >= 30) return fail(res, 409, '朋友局人数已满');

    const id = uid('p');
    const token = db.transaction(() => {
      db.run(`INSERT INTO players (id, username, parkName, coins, status, createdAt, lastLoginAt, nicknameChangedAt, pinHash, pinSalt, lastSeenAt, lastActionAt, unlockedModels)
        VALUES (?, ?, '', 0, 'active', ?, ?, 0, ?, ?, ?, ?, ?)`,
      id, username, time, time, hashPin(username, pin), username, time, time, MODELS[0].id);
      db.run('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', `activeDay:${id}:${localDayKey(time)}`, '1');
      createStarter(id, time);
      db.run('UPDATE invites SET usedBy = ? WHERE code = ?', id, code);
      return newSession('user', id, time);
    });
    const player = publicPlayer(db.get<PlayerRow>('SELECT * FROM players WHERE id = ?', id)!);
    services.onAuthSuccess?.(id, req, 'REGISTER', time);
    services.syncPublicLots?.(time, { broadcast: false });
    sendSse({ type: 'refresh' });
    return ok(res, { token, player });
  }

  async function authLogin(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const username = String(b.username ?? b.nickname ?? '').trim();
    if (!username) return fail(res, 400, '请输入用户名');
    const player = db.get("SELECT * FROM players WHERE username = ? AND status IN ('active', 'archived', 'banned')", username);
    if (!player) return fail(res, 401, '没有这个用户名，新朋友请填邀请码注册');
    if (player.status === 'banned') return fail(res, 403, '该账号已被暂停使用，请联系管理员');
    const time = Date.now();
    // 老玩家（PIN 上线前注册）首次在新环境登录：先补设 PIN
    if (!player.pinHash) return fail(res, 409, 'NEED_PIN_SETUP');
    if (player.pinLockUntil > time) {
      return fail(res, 429, 'PIN 错误次数过多，请 ' + Math.ceil((player.pinLockUntil - time) / 60000) + ' 分钟后再试');
    }
    if (hashPin(playerPinSalt(player), String(b.pin || '').trim()) !== player.pinHash) {
      const fails = player.pinFailCount + 1;
      const lock = fails >= 5 ? time + 10 * 60 * 1000 : 0;
      db.run('UPDATE players SET pinFailCount = ?, pinLockUntil = ? WHERE id = ?', fails, lock, player.id);
      return fail(res, 403, lock ? 'PIN 连续错误 5 次，已锁定 10 分钟' : 'PIN 不正确（' + fails + '/5）');
    }
    const wasArchived = player.status === 'archived';
    const token = db.transaction(() => {
      db.run("UPDATE players SET status = 'active', lastLoginAt = ?, lastActionAt = ?, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?", time, time, player.id);
      db.run('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', `activeDay:${player.id}:${localDayKey(time)}`, '1');
      return newSession('user', player.id, time);
    });
    purgeExpiredCars(time);
    services.onAuthSuccess?.(player.id, req, 'LOGIN', time);
    if (wasArchived) {
      services.syncPublicLots?.(time, { broadcast: false });
      sendSse({ type: 'refresh' });
    }
    return ok(res, { token, player: publicPlayer(db.get<PlayerRow>('SELECT * FROM players WHERE id = ?', player.id)!) });
  }

  async function authSetupPin(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const username = String(b.username ?? b.nickname ?? '').trim();
    const pin = String(b.pin || '').trim();
    if (!username) return fail(res, 400, '请输入用户名');
    if (!/^\d{4}$/.test(pin)) return fail(res, 400, 'PIN 需为 4 位数字');
    const player = db.get("SELECT * FROM players WHERE username = ? AND status IN ('active', 'archived')", username);
    if (!player) return fail(res, 404, '玩家不存在');
    if (player.pinHash) return fail(res, 403, '该用户名已设置过 PIN，请直接登录或联系房主重置');
    const time = Date.now();
    const salt = playerPinSalt(player);
    const wasArchived = player.status === 'archived';
    const token = db.transaction(() => {
      db.run("UPDATE players SET status = 'active', pinHash = ?, pinSalt = ?, lastLoginAt = ?, lastActionAt = ?, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?",
        hashPin(salt, pin), salt, time, time, player.id);
      db.run('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', `activeDay:${player.id}:${localDayKey(time)}`, '1');
      return newSession('user', player.id, time);
    });
    purgeExpiredCars(time);
    services.onAuthSuccess?.(player.id, req, 'LOGIN', time);
    if (wasArchived) {
      services.syncPublicLots?.(time, { broadcast: false });
      sendSse({ type: 'refresh' });
    }
    return ok(res, { token, player: publicPlayer(db.get<PlayerRow>('SELECT * FROM players WHERE id = ?', player.id)!) });
  }

  async function adminLogin(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const time = Date.now();
    const inputPin = String(b.pin || '');
    const expected = getAdminPin();
    const constantTimeEqual = (a: string, c: string) => {
      if (a.length !== c.length) return false;
      let diff = 0;
      for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ c.charCodeAt(i);
      return diff === 0;
    };
    const verifySecret = (candidate: string, target: string) => {
      if (target.startsWith('scrypt:')) {
        const parts = target.split(':');
        if (parts.length !== 3) return false;
        const derivedHex = crypto.scryptSync(candidate, parts[1], 32).toString('hex');
        return constantTimeEqual(derivedHex, parts[2]);
      }
      return constantTimeEqual(candidate, target);
    };
    const outcome = db.transaction(() => {
      const lockUntil = Number(db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'adminPinLockUntil'")?.value || 0);
      if (lockUntil > time) {
        return { locked: true as const, minutes: Math.ceil((lockUntil - time) / 60000) };
      }
      if (!verifySecret(inputPin, expected)) {
        const prevFails = Number(db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'adminPinFailCount'")?.value || 0);
        const fails = prevFails + 1;
        const nextLock = fails >= 5 ? time + 15 * 60 * 1000 : 0;
        db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('adminPinFailCount', ?)", String(nextLock ? 0 : fails));
        db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('adminPinLockUntil', ?)", String(nextLock));
        return { ok: false as const, fails, lockedNow: Boolean(nextLock) };
      }
      db.run("DELETE FROM meta WHERE key IN ('adminPinFailCount', 'adminPinLockUntil')");
      return { ok: true as const, token: newSession('admin', null, time) };
    });
    if ('locked' in outcome && outcome.locked) {
      return fail(res, 429, '管理员口令错误次数过多，请 ' + outcome.minutes + ' 分钟后再试');
    }
    if (!outcome.ok) {
      return fail(res, 403, outcome.lockedNow ? '管理员口令连续错误 5 次，已锁定 15 分钟' : '管理员口令不正确（' + outcome.fails + '/5）');
    }
    return ok(res, { token: outcome.token });
  }

  function authLogout(req: Request, res: Response, url: URL) {
    const token = getToken(req, url);
    const role = url.pathname.startsWith('/api/admin/') ? 'admin' : 'user';
    if (token) {
      db.run('DELETE FROM sessions WHERE token = ? AND role = ?', token, role);
      closeStream(token);
    }
    return ok(res);
  }

  function meData(player: PlayerRow, now = Date.now()) {
    return {
      player: publicPlayer(player),
      topRival: getTopRival(player.id),
      activeEvent: services.eventPayloadForPlayer ? services.eventPayloadForPlayer(player.id, now) : null,
      friendlyLot: services.friendlyLotStatus ? services.friendlyLotStatus(player.id, now) : null
    };
  }

  function me(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (player) return ok(res, meData(player, Date.now()));
    return;
  }

  function meNickname(req: Request, res: Response, url: URL) {
    if (!requireUser(req, url, res)) return;
    return fail(res, 400, '请在设置页使用「修改用户名」（每人 1 次机会）或「修改停车场名称」');
  }

  async function meUsername(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    if (Number(player.usernameChanged || 0) >= 1) {
      return fail(res, 400, '每人仅有 1 次自助修改用户名的机会，如需再次修改请联系管理员');
    }
    const newUsername = String(b.username ?? b.nickname ?? '').trim().slice(0, 12);
    if (!newUsername) return fail(res, 400, '请输入新用户名（1–12 字）');
    if (newUsername.startsWith('市政公共车场')) return fail(res, 400, '该名称为系统保留名称，请换一个');
    if (newUsername === player.username) return fail(res, 400, '新用户名不能与当前用户名相同');
    if (db.get('SELECT 1 FROM players WHERE username = ? AND id != ?', newUsername, player.id)) {
      return fail(res, 409, '该用户名已被占用，请换一个');
    }
    const time = Date.now();
    db.transaction(() => {
      renamePlayerAccount(player, newUsername, { consumeSelfQuota: true, time });
    });
    const updated = db.get('SELECT * FROM players WHERE id = ?', player.id);
    sendSse({ type: 'refresh' });
    sendSse({ type: 'feed' });
    return ok(res, { player: publicPlayer(updated) });
  }

  async function meParkName(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    if (player.nicknameChangedAt && time - player.nicknameChangedAt < PARK_NAME_COOLDOWN) {
      return fail(res, 429, '操作太快了，请稍等几秒再改');
    }
    const parkName = String(b.parkName ?? '').trim().slice(0, 16);
    db.run('UPDATE players SET parkName = ?, nicknameChangedAt = ? WHERE id = ?', parkName, time, player.id);
    sendSse({ type: 'refresh' });
    return ok(res, { player: publicPlayer({ ...player, parkName, nicknameChangedAt: time }) });
  }

  async function mePin(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const authed = requireUser(req, url, res);
    if (!authed) return;
    const currentToken = getToken(req, url);
    const oldPin = String(b.oldPin || '').trim();
    const newPin = String(b.newPin || '').trim();
    if (!/^\d{4}$/.test(newPin)) return fail(res, 400, '新 PIN 需为 4 位数字');
    if (oldPin === newPin) return fail(res, 400, '新 PIN 不能与当前 PIN 相同');
    const time = Date.now();
    const outcome = db.transaction(() => {
      const player = db.get<PlayerRow>("SELECT * FROM players WHERE id = ? AND status = 'active'", authed.id);
      if (!player) return { status: 401, error: '请先登录' };
      if (player.pinLockUntil > time) {
        return { status: 429, error: 'PIN 错误次数过多，请 ' + Math.ceil((player.pinLockUntil - time) / 60000) + ' 分钟后再试' };
      }
      if (!player.pinHash) return { status: 400, error: '请先通过登录页设置初始 PIN' };
      const salt = playerPinSalt(player);
      if (hashPin(salt, oldPin) !== player.pinHash) {
        const fails = Number(player.pinFailCount || 0) + 1;
        const lock = fails >= 5 ? time + 10 * 60 * 1000 : 0;
        db.run('UPDATE players SET pinFailCount = ?, pinLockUntil = ? WHERE id = ?', fails, lock, player.id);
        return { status: 403, error: lock ? '当前 PIN 连续错误 5 次，已锁定 10 分钟' : '当前 PIN 不正确（' + fails + '/5）' };
      }
      const otherTokens = currentToken
        ? db.all<{ token: string }>('SELECT token FROM sessions WHERE playerId = ? AND token != ?', player.id, currentToken).map(r => r.token)
        : [];
      db.run('UPDATE players SET pinHash = ?, pinSalt = ?, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?',
        hashPin(salt, newPin), salt, player.id);
      if (currentToken) {
        db.run('DELETE FROM sessions WHERE playerId = ? AND token != ?', player.id, currentToken);
      }
      return { status: 200, otherTokens };
    });
    if (outcome.status !== 200) return fail(res, outcome.status, outcome.error!);
    for (const tok of outcome.otherTokens || []) closeStream(tok);
    return ok(res);
  }

  return { seedInvites, hashPin, newSession, playerPinSalt, renamePlayerAccount, publicPlayer, authRegister, authLogin, authSetupPin, adminLogin, authLogout, meData, me, meNickname, meUsername, meParkName, mePin };
}
