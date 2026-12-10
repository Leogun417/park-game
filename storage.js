'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const schema = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE players (
    id TEXT PRIMARY KEY, nickname TEXT NOT NULL UNIQUE, coins INTEGER NOT NULL,
    status TEXT NOT NULL, createdAt INTEGER NOT NULL, lastLoginAt INTEGER NOT NULL,
    nicknameChangedAt INTEGER NOT NULL, pinHash TEXT, pinFailCount INTEGER NOT NULL DEFAULT 0,
    pinLockUntil INTEGER NOT NULL DEFAULT 0, lastSeenAt INTEGER NOT NULL DEFAULT 0,
    unlockedModels TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE TABLE slots (
    id TEXT PRIMARY KEY, playerId TEXT NOT NULL REFERENCES players(id),
    "index" INTEGER NOT NULL CHECK ("index" BETWEEN 0 AND 2),
    lastTicketAt INTEGER NOT NULL DEFAULT 0, UNIQUE (playerId, "index")
  ) STRICT;
  CREATE TABLE cars (
    id TEXT PRIMARY KEY, playerId TEXT NOT NULL REFERENCES players(id), modelId TEXT NOT NULL,
    parkedSlotId TEXT UNIQUE REFERENCES slots(id), parkedAt INTEGER NOT NULL DEFAULT 0,
    lastSettleAt INTEGER NOT NULL DEFAULT 0, settledMinutes INTEGER NOT NULL DEFAULT 0,
    accruedCoin INTEGER NOT NULL DEFAULT 0, factor INTEGER NOT NULL DEFAULT 0,
    lastSlotId TEXT, lastParkAt INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX cars_player ON cars(playerId, modelId);
  CREATE TABLE invites (
    code TEXT PRIMARY KEY, usedBy TEXT REFERENCES players(id),
    createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    token TEXT PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
    playerId TEXT REFERENCES players(id), createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_expiry ON sessions(expiresAt);
  CREATE TABLE ledger (
    id TEXT PRIMARY KEY, playerId TEXT NOT NULL REFERENCES players(id),
    type TEXT NOT NULL, amount INTEGER NOT NULL, ref TEXT, createdAt INTEGER NOT NULL,
    counterpartyNickname TEXT
  ) STRICT;
  CREATE INDEX ledger_player ON ledger(playerId, createdAt);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY, "from" TEXT NOT NULL REFERENCES players(id),
    "to" TEXT NOT NULL REFERENCES players(id), text TEXT NOT NULL, createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX messages_recipient ON messages("to", createdAt);
  CREATE TABLE reports (
    id TEXT PRIMARY KEY, reporterId TEXT NOT NULL REFERENCES players(id),
    carOwnerId TEXT NOT NULL, hostId TEXT NOT NULL, slotId TEXT,
    createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX reports_reporter ON reports(reporterId, createdAt);
  CREATE TABLE feed (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    actorId TEXT,
    actorNickname TEXT NOT NULL,
    targetId TEXT,
    targetNickname TEXT,
    text TEXT NOT NULL,
    createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX feed_created ON feed(createdAt);
`;

function backfillPlayerMeta(db) {
  db.run('UPDATE players SET lastSeenAt = lastLoginAt WHERE lastSeenAt = 0');
  for (const player of db.all('SELECT id, unlockedModels FROM players')) {
    const unlocked = new Set(String(player.unlockedModels || '').split(',').filter(Boolean));
    for (const row of db.all('SELECT DISTINCT modelId FROM cars WHERE playerId = ?', player.id)) {
      if (row.modelId) unlocked.add(row.modelId);
    }
    for (const row of db.all("SELECT DISTINCT ref AS modelId FROM ledger WHERE playerId = ? AND type = 'BUY_CAR' AND ref IS NOT NULL", player.id)) {
      if (row.modelId) unlocked.add(row.modelId);
    }
    db.run('UPDATE players SET unlockedModels = ? WHERE id = ?', [...unlocked].join(','), player.id);
  }
}

function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const databasePath = path.join(dir, 'park.sqlite');
  fs.closeSync(fs.openSync(databasePath, 'a', 0o600));
  const connection = new DatabaseSync(databasePath, {
    enableForeignKeyConstraints: true,
    timeout: 1000
  });
  const statements = new Map();

  function statement(sql) {
    if (!statements.has(sql)) statements.set(sql, connection.prepare(sql));
    return statements.get(sql);
  }

  const db = {
    get: (sql, ...params) => statement(sql).get(...params),
    all: (sql, ...params) => statement(sql).all(...params),
    run: (sql, ...params) => statement(sql).run(...params),
    close: () => connection.close(),
    transaction(work) {
      connection.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        connection.exec('COMMIT');
        return result;
      } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
      }
    }
  };

  try {
    db.transaction(() => {
      const { user_version: version } = db.get('PRAGMA user_version');
      if (version < 0 || version > 5) throw new Error('数据库版本比当前程序更新');
      if (version === 5) return;
      if (version === 0) {
        connection.exec(schema);
        const legacyPath = path.join(dir, 'data.json');
        if (fs.existsSync(legacyPath)) importLegacy(db, JSON.parse(fs.readFileSync(legacyPath, 'utf8')));
        backfillPlayerMeta(db);
        connection.exec('PRAGMA user_version = 5');
        return;
      }
      if (version < 2) {
        // 老玩家的 pinHash 为空，下次登录时补设。
        connection.exec(`ALTER TABLE players ADD COLUMN pinHash TEXT`);
        connection.exec(`ALTER TABLE players ADD COLUMN pinFailCount INTEGER NOT NULL DEFAULT 0`);
        connection.exec(`ALTER TABLE players ADD COLUMN pinLockUntil INTEGER NOT NULL DEFAULT 0`);
      }
      if (version < 3) {
        connection.exec(`CREATE TABLE reports (
          id TEXT PRIMARY KEY, reporterId TEXT NOT NULL REFERENCES players(id),
          carOwnerId TEXT NOT NULL, hostId TEXT NOT NULL, slotId TEXT,
          createdAt INTEGER NOT NULL
        ) STRICT`);
        connection.exec(`CREATE INDEX reports_reporter ON reports(reporterId, createdAt)`);
      }
      if (version < 4) {
        connection.exec('ALTER TABLE ledger ADD COLUMN counterpartyNickname TEXT');
      }
      if (version < 5) {
        connection.exec('ALTER TABLE players ADD COLUMN lastSeenAt INTEGER NOT NULL DEFAULT 0');
        connection.exec("ALTER TABLE players ADD COLUMN unlockedModels TEXT NOT NULL DEFAULT ''");
        connection.exec(`CREATE TABLE feed (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          actorId TEXT,
          actorNickname TEXT NOT NULL,
          targetId TEXT,
          targetNickname TEXT,
          text TEXT NOT NULL,
          createdAt INTEGER NOT NULL
        ) STRICT`);
        connection.exec(`CREATE INDEX feed_created ON feed(createdAt)`);
        backfillPlayerMeta(db);
      }
      connection.exec('PRAGMA user_version = 5');
    });
    return db;
  } catch (error) {
    connection.close();
    throw error;
  }
}

function importLegacy(db, legacy) {
  const tables = ['players', 'slots', 'cars', 'invites', 'sessions', 'ledger', 'messages'];
  if (!legacy || tables.some(table => !Array.isArray(legacy[table]))) {
    throw new Error('旧存档格式无效，已取消迁移');
  }

  for (const p of legacy.players) {
    db.run(`INSERT INTO players (id, nickname, coins, status, createdAt, lastLoginAt, nicknameChangedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
      p.id, p.nickname, p.coins, p.status || 'active', p.createdAt,
      p.lastLoginAt || p.createdAt, p.nicknameChangedAt || 0);
  }
  const slots = new Map(legacy.slots.map(s => [s.id, s]));
  for (const s of slots.values()) {
    db.run('INSERT INTO slots VALUES (?, ?, ?, ?)', s.id, s.playerId, s.index, s.lastTicketAt || 0);
  }
  for (const c of legacy.cars) {
    // Old resets could leave either side of the two-way reference dangling.
    const parked = c.status === 'PARKED' && slots.get(c.parkedSlotId)?.carId === c.id;
    db.run(`INSERT INTO cars (id, playerId, modelId, parkedSlotId, parkedAt, lastSettleAt,
      settledMinutes, accruedCoin, factor, lastSlotId, lastParkAt, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.id, c.playerId, c.modelId, parked ? c.parkedSlotId : null,
    parked ? c.parkedAt || 0 : 0, parked ? c.lastSettleAt || c.parkedAt || 0 : 0,
    parked ? c.settledMinutes || 0 : 0, parked ? c.accruedCoin || 0 : 0,
    parked ? Math.round((c.factor || 0) * 100) : 0, c.lastSlotId || null,
    c.lastParkAt || 0, c.createdAt);
  }
  const now = Date.now();
  for (const i of legacy.invites) {
    if (i.usedBy || i.expiresAt > now) {
      db.run('INSERT INTO invites VALUES (?, ?, ?, ?)', i.code, i.usedBy || null, i.createdAt, i.expiresAt);
    }
  }
  for (const s of legacy.sessions) {
    if (s.expiresAt > now) {
      db.run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', s.token, s.role, s.playerId || null,
        s.createdAt, s.expiresAt);
    }
  }
  for (const l of legacy.ledger) {
    db.run('INSERT INTO ledger (id, playerId, type, amount, ref, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      l.id, l.playerId, l.type, l.amount, l.ref || null, l.createdAt);
  }
  for (const m of legacy.messages) {
    db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)', m.id, m.from, m.to, m.text, m.createdAt);
  }
  if (legacy.meta?.adminPin) {
    db.run("INSERT INTO meta VALUES ('adminPin', ?)", String(legacy.meta.adminPin));
  }
}

module.exports = { openStore };
