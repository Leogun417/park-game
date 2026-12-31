'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const LEGACY_CAR_PRICES = {
  m01: 32800, m02: 69800, m16: 98000, m03: 99800, m17: 115800,
  m18: 129900, m19: 135800, m20: 149900, m06: 209800, m05: 215900,
  m04: 231900, m08: 249800, m21: 263500, m07: 269800, m09: 289800,
  m10: 298000, m12: 332000, m11: 359900, m13: 429000, m22: 449900,
  m24: 688000, m23: 928000, m14: 1298000, m25: 2580000, m15: 10000000
};

const schema = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE players (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, parkName TEXT NOT NULL DEFAULT '',
    coins INTEGER NOT NULL, status TEXT NOT NULL, createdAt INTEGER NOT NULL,
    lastLoginAt INTEGER NOT NULL, nicknameChangedAt INTEGER NOT NULL DEFAULT 0,
    pinHash TEXT, pinFailCount INTEGER NOT NULL DEFAULT 0, pinLockUntil INTEGER NOT NULL DEFAULT 0,
    lastSeenAt INTEGER NOT NULL DEFAULT 0, unlockedModels TEXT NOT NULL DEFAULT '',
    maxActiveCars INTEGER NOT NULL DEFAULT 2, dailyTicketCount INTEGER NOT NULL DEFAULT 0,
    dailyTicketDay TEXT NOT NULL DEFAULT '', pinSalt TEXT NOT NULL DEFAULT '',
    usernameChanged INTEGER NOT NULL DEFAULT 0, pokedexClaimed TEXT NOT NULL DEFAULT '',
    wxOpenid TEXT NOT NULL DEFAULT '', wxNotifyOff TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE TABLE wx_bind_codes (
    code TEXT PRIMARY KEY,
    playerId TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX wx_bind_codes_player ON wx_bind_codes(playerId, expiresAt);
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
    lastSlotId TEXT, lastParkAt INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL DEFAULT 0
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
    createdAt INTEGER NOT NULL, fineAmount INTEGER NOT NULL DEFAULT 0,
    poolCredit INTEGER NOT NULL DEFAULT 0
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
  CREATE TABLE lot_cooldowns (
    playerId TEXT NOT NULL REFERENCES players(id),
    hostId TEXT NOT NULL REFERENCES players(id),
    untilAt INTEGER NOT NULL,
    PRIMARY KEY (playerId, hostId)
  ) STRICT;
  CREATE TABLE parking_history (
    id TEXT PRIMARY KEY,
    hostId TEXT NOT NULL REFERENCES players(id),
    slotId TEXT NOT NULL,
    slotIndex INTEGER NOT NULL,
    visitorId TEXT,
    visitorUsername TEXT NOT NULL,
    carId TEXT NOT NULL,
    modelId TEXT NOT NULL,
    parkedAt INTEGER NOT NULL,
    leftAt INTEGER NOT NULL,
    durationMin INTEGER NOT NULL,
    earnedCoin INTEGER NOT NULL DEFAULT 0,
    fineAmount INTEGER NOT NULL DEFAULT 0,
    exitReason TEXT NOT NULL CHECK (exitReason IN ('unpark', 'ticket', 'report', 'shield', 'admin'))
  ) STRICT;
  CREATE INDEX parking_history_host ON parking_history(hostId, leftAt);
  CREATE TABLE player_items (
    playerId TEXT NOT NULL REFERENCES players(id),
    itemId TEXT NOT NULL,
    qty INTEGER NOT NULL DEFAULT 0,
    lastPaidPrice INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (playerId, itemId)
  ) STRICT;
  CREATE TABLE shop_purchases (
    id TEXT PRIMARY KEY,
    playerId TEXT NOT NULL REFERENCES players(id),
    itemId TEXT NOT NULL,
    periodKey TEXT NOT NULL,
    qty INTEGER NOT NULL,
    spent INTEGER NOT NULL,
    createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX shop_purchases_period ON shop_purchases(playerId, itemId, periodKey);
  CREATE TABLE active_effects (
    id TEXT PRIMARY KEY,
    scopeType TEXT NOT NULL CHECK (scopeType IN ('car', 'slot', 'pair')),
    targetId TEXT NOT NULL,
    ownerId TEXT NOT NULL REFERENCES players(id),
    effectType TEXT NOT NULL,
    payloadJson TEXT NOT NULL DEFAULT '{}',
    expiresAt INTEGER NOT NULL,
    createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX active_effects_lookup ON active_effects(scopeType, targetId, expiresAt);
`;

const v6NewTables = `
  CREATE TABLE lot_cooldowns (
    playerId TEXT NOT NULL REFERENCES players(id),
    hostId TEXT NOT NULL REFERENCES players(id),
    untilAt INTEGER NOT NULL,
    PRIMARY KEY (playerId, hostId)
  ) STRICT;
  CREATE TABLE parking_history (
    id TEXT PRIMARY KEY,
    hostId TEXT NOT NULL REFERENCES players(id),
    slotId TEXT NOT NULL,
    slotIndex INTEGER NOT NULL,
    visitorId TEXT,
    visitorUsername TEXT NOT NULL,
    carId TEXT NOT NULL,
    modelId TEXT NOT NULL,
    parkedAt INTEGER NOT NULL,
    leftAt INTEGER NOT NULL,
    durationMin INTEGER NOT NULL,
    earnedCoin INTEGER NOT NULL DEFAULT 0,
    fineAmount INTEGER NOT NULL DEFAULT 0,
    exitReason TEXT NOT NULL CHECK (exitReason IN ('unpark', 'ticket', 'report', 'shield', 'admin'))
  ) STRICT;
  CREATE INDEX parking_history_host ON parking_history(hostId, leftAt);
  CREATE TABLE player_items (
    playerId TEXT NOT NULL REFERENCES players(id),
    itemId TEXT NOT NULL,
    qty INTEGER NOT NULL DEFAULT 0,
    lastPaidPrice INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (playerId, itemId)
  ) STRICT;
  CREATE TABLE shop_purchases (
    id TEXT PRIMARY KEY,
    playerId TEXT NOT NULL REFERENCES players(id),
    itemId TEXT NOT NULL,
    periodKey TEXT NOT NULL,
    qty INTEGER NOT NULL,
    spent INTEGER NOT NULL,
    createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX shop_purchases_period ON shop_purchases(playerId, itemId, periodKey);
  CREATE TABLE active_effects (
    id TEXT PRIMARY KEY,
    scopeType TEXT NOT NULL CHECK (scopeType IN ('car', 'slot', 'pair')),
    targetId TEXT NOT NULL,
    ownerId TEXT NOT NULL REFERENCES players(id),
    effectType TEXT NOT NULL,
    payloadJson TEXT NOT NULL DEFAULT '{}',
    expiresAt INTEGER NOT NULL,
    createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX active_effects_lookup ON active_effects(scopeType, targetId, expiresAt);
`;

function migUid(prefix) {
  return prefix + '_' + crypto.randomBytes(10).toString('hex');
}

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

// 老存档迁移至 v6：
// 1. 名下超过 2 辆车的玩家，按原版购车原价依次回收最贵的车并现金返还到账户（在停车先结清已挂账收益，保留图鉴点亮）；
// 2. 其余仍在停放中的外来老车，将 factor 归一化为万分比 10000（1.00x），平滑过渡到新两段曲线。
function migrateLegacyFleetToV6(db) {
  const now = Date.now();
  for (const player of db.all('SELECT id, unlockedModels FROM players')) {
    const cars = db.all('SELECT * FROM cars WHERE playerId = ? ORDER BY createdAt DESC, id DESC', player.id);
    if (cars.length > 2) {
      const unlocked = new Set(String(player.unlockedModels || '').split(',').filter(Boolean));
      for (const c of cars) if (c.modelId) unlocked.add(c.modelId);
      const sorted = [...cars].sort((a, b) =>
        (LEGACY_CAR_PRICES[b.modelId] || 32800) - (LEGACY_CAR_PRICES[a.modelId] || 32800) ||
        b.createdAt - a.createdAt || b.id.localeCompare(a.id));
      let excess = sorted.length - 2;
      for (let i = 0; i < excess; i++) {
        const car = sorted[i];
        const refund = LEGACY_CAR_PRICES[car.modelId] || 32800;
        const accrued = car.parkedSlotId && car.accruedCoin > 0 ? Math.floor(car.accruedCoin) : 0;
        if (accrued > 0) {
          const host = db.get('SELECT p.username FROM slots s JOIN players p ON p.id = s.playerId WHERE s.id = ?', car.parkedSlotId);
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', accrued, player.id);
          db.run(`INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname)
            VALUES (?, ?, 'PARK_INCOME', ?, ?, ?, ?)`,
          migUid('l'), player.id, accrued, car.id, now, host?.username ?? null);
        }
        db.run('DELETE FROM cars WHERE id = ?', car.id);
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', refund, player.id);
        db.run(`INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname)
          VALUES (?, ?, 'MIGRATION_REFUND', ?, ?, ?, NULL)`,
        migUid('l'), player.id, refund, car.modelId, now);
      }
      db.run('UPDATE players SET unlockedModels = ? WHERE id = ?', [...unlocked].join(','), player.id);
    }
  }
  db.run('UPDATE cars SET factor = 10000 WHERE parkedSlotId IS NOT NULL AND factor > 0');
}

function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const databasePath = path.join(dir, 'park.sqlite');
  fs.closeSync(fs.openSync(databasePath, 'a', 0o600));
  const connection = new DatabaseSync(databasePath, {
    enableForeignKeyConstraints: true,
    timeout: 5000
  });
  connection.exec('PRAGMA journal_mode = WAL');
  connection.exec('PRAGMA synchronous = NORMAL');
  connection.exec('PRAGMA busy_timeout = 5000');
  const statements = new Map();
  let txDepth = 0;
  let afterCommitCallbacks = [];

  function statement(sql) {
    if (!statements.has(sql)) statements.set(sql, connection.prepare(sql));
    return statements.get(sql);
  }

  const db = {
    get: (sql, ...params) => statement(sql).get(...params),
    all: (sql, ...params) => statement(sql).all(...params),
    run: (sql, ...params) => statement(sql).run(...params),
    close: () => connection.close(),
    onAfterCommit(fn) {
      if (txDepth > 0) afterCommitCallbacks.push(fn);
      else fn();
    },
    transaction(work) {
      const depth = txDepth;
      if (depth === 0) {
        connection.exec('BEGIN IMMEDIATE');
      } else {
        connection.exec(`SAVEPOINT sp_${depth}`);
      }
      txDepth = depth + 1;
      try {
        const result = work();
        if (depth === 0) {
          connection.exec('COMMIT');
        } else {
          connection.exec(`RELEASE SAVEPOINT sp_${depth}`);
        }
        txDepth = depth;
        if (depth === 0 && afterCommitCallbacks.length) {
          const pending = afterCommitCallbacks;
          afterCommitCallbacks = [];
          for (const cb of pending) {
            try { cb(); } catch (err) { console.error('[afterCommit]', err); }
          }
        }
        return result;
      } catch (error) {
        txDepth = depth;
        if (depth === 0) {
          afterCommitCallbacks = [];
          try { connection.exec('ROLLBACK'); } catch { /* ignore */ }
        } else {
          try {
            connection.exec(`ROLLBACK TO SAVEPOINT sp_${depth}`);
            connection.exec(`RELEASE SAVEPOINT sp_${depth}`);
          } catch { /* ignore */ }
        }
        throw error;
      }
    }
  };

  try {
    db.transaction(() => {
      const { user_version: version } = db.get('PRAGMA user_version');
      if (version < 0 || version > 29) throw new Error('数据库版本比当前程序更新');
      if (version === 29) return;
      connection.exec(`
        CREATE TABLE IF NOT EXISTS report_hides (
          parkingId TEXT NOT NULL, reporterId TEXT NOT NULL, ownerId TEXT NOT NULL,
          createdAt INTEGER NOT NULL, hiddenUntil INTEGER NOT NULL, PRIMARY KEY(parkingId, createdAt)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS hides_pair ON report_hides(reporterId, ownerId, createdAt);
        CREATE TABLE IF NOT EXISTS report_pool_deposits (
          id TEXT PRIMARY KEY, createdAt INTEGER NOT NULL, amount INTEGER NOT NULL CHECK(amount >= 0)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS deposits_created ON report_pool_deposits(createdAt);
        CREATE TABLE IF NOT EXISTS report_pool_days (
          day TEXT PRIMARY KEY, opening INTEGER NOT NULL, added INTEGER NOT NULL,
          released INTEGER NOT NULL, subsidy INTEGER NOT NULL, paid INTEGER NOT NULL,
          closing INTEGER NOT NULL, awards TEXT NOT NULL,
          CHECK(opening + added + subsidy = paid + closing)
        ) STRICT;
      `);
      function upgradeParking() {
        if (!db.all('PRAGMA table_info(cars)').some(c => c.name === 'driftUntil')) {
          connection.exec('ALTER TABLE cars ADD COLUMN driftUntil INTEGER NOT NULL DEFAULT 0');
        }
        connection.exec(`CREATE TABLE IF NOT EXISTS item_returns (
          id TEXT PRIMARY KEY, playerId TEXT NOT NULL REFERENCES players(id),
          itemId TEXT NOT NULL, paid INTEGER NOT NULL, claimedAt INTEGER
        ) STRICT`);
        if (!db.all('PRAGMA table_info(player_items)').some(c => c.name === 'bountyPrices')) {
          connection.exec("ALTER TABLE player_items ADD COLUMN bountyPrices TEXT NOT NULL DEFAULT '[]'");
        }
        // 旧背包只记最近购价，升级时一次锁定每张旧单，重启保留已排好的顺序。
        for (const row of db.all(`SELECT playerId, qty, lastPaidPrice FROM player_items
          WHERE itemId = 'bounty' AND qty > 0 AND bountyPrices = '[]'`)) {
          db.run("UPDATE player_items SET bountyPrices = ? WHERE playerId = ? AND itemId = 'bounty'",
            JSON.stringify(Array(row.qty).fill(row.lastPaidPrice)), row.playerId);
        }
        if (!db.all('PRAGMA table_info(parking_history)').some(c => c.name === 'valetFee')) {
          connection.exec('ALTER TABLE parking_history ADD COLUMN valetFee INTEGER NOT NULL DEFAULT 0');
        }
        if (!db.all('PRAGMA table_info(cars)').some(c => c.name === 'valetAt')) {
          connection.exec('ALTER TABLE cars ADD COLUMN valetAt INTEGER NOT NULL DEFAULT 0');
        }
        if (!db.all('PRAGMA table_info(players)').some(c => c.name === 'valetDay')) {
          connection.exec("ALTER TABLE players ADD COLUMN valetDay TEXT NOT NULL DEFAULT ''");
          connection.exec('ALTER TABLE players ADD COLUMN valetUsed INTEGER NOT NULL DEFAULT 0');
        }
        if (!db.all('PRAGMA table_info(cars)').some(c => c.name === 'parkingId')) {
          connection.exec('ALTER TABLE cars ADD COLUMN parkingId TEXT');
        }
        db.run("UPDATE cars SET parkingId = 'park_' || hex(randomblob(16)) WHERE parkedSlotId IS NOT NULL AND parkingId IS NULL");
        connection.exec('CREATE UNIQUE INDEX IF NOT EXISTS cars_parking_id ON cars(parkingId)');
        connection.exec('CREATE INDEX IF NOT EXISTS reports_created ON reports(createdAt)');
        if (version > 0 && !db.get("SELECT 1 FROM meta WHERE key = 'economy43CutoverAt'")) {
          const time = Date.now();
          const { returnLegacyCars } = require('./runtime/server/economy-cutover');
          returnLegacyCars(db, time, prefix => prefix + '_' + crypto.randomBytes(12).toString('hex'));
          db.run("INSERT INTO meta VALUES ('economy43CutoverAt', ?)", String(time));
        }
      }
      // 微信测试号通道：players.wxOpenid 存绑定关系；wx_bind_codes 为 10 分钟一次性绑定码。
      // 绑定码表刻意不加外键（短时效表，避免与管理台删号产生约束耦合），过期码在生成新码时顺手清理。
      function upgradeWechat(v) {
        const columns = () => db.all('PRAGMA table_info(players)').map(c => c.name);
        if (v < 12) {
          if (!columns().includes('wxOpenid')) {
            connection.exec("ALTER TABLE players ADD COLUMN wxOpenid TEXT NOT NULL DEFAULT ''");
          }
          connection.exec(`CREATE TABLE IF NOT EXISTS wx_bind_codes (
            code TEXT PRIMARY KEY,
            playerId TEXT NOT NULL,
            createdAt INTEGER NOT NULL,
            expiresAt INTEGER NOT NULL
          ) STRICT`);
          connection.exec('CREATE INDEX IF NOT EXISTS wx_bind_codes_player ON wx_bind_codes(playerId, expiresAt)');
        }
        // 微信提醒的玩家级开关：wxNotifyOff 为逗号分隔的“不接收类型”列表（空 = 全部接收）
        if (v < 13 && !columns().includes('wxNotifyOff')) {
          connection.exec("ALTER TABLE players ADD COLUMN wxNotifyOff TEXT NOT NULL DEFAULT ''");
        }
      }
      // 每日零点锁定的商店经济基准：economyIndex / economyIndexDay
      function upgradeEconomyIndex(v) {
        if (v >= 14) return;
        const columns = db.all('PRAGMA table_info(players)').map(c => c.name);
        if (!columns.includes('economyIndex')) {
          connection.exec('ALTER TABLE players ADD COLUMN economyIndex INTEGER NOT NULL DEFAULT 0');
        }
        if (!columns.includes('economyIndexDay')) {
          connection.exec("ALTER TABLE players ADD COLUMN economyIndexDay TEXT NOT NULL DEFAULT ''");
        }
      }
      // 累计榜统计：ledger 会滚动裁剪（只留最近 LEDGER_MAX_ROWS 条），累计口径不能直接查流水。
      // player_stats 由触发器在罚单/分红入账时同步累加；被举报次数不入表，榜单实时取 reports 全量（该表从不清理）。
      function upgradePlayerStats(v) {
        if (v >= 15) return;
        connection.exec(`
          CREATE TABLE IF NOT EXISTS player_stats (
            playerId TEXT PRIMARY KEY REFERENCES players(id),
            ticketsReceived INTEGER NOT NULL DEFAULT 0,
            fineTotal INTEGER NOT NULL DEFAULT 0,
            reportRewards INTEGER NOT NULL DEFAULT 0
          ) STRICT;
        `);
        // 触发器建在 ledger 上，极老的简表存档可能没有 ledger，先确认表存在再挂。
        const hasLedger = db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ledger'").length > 0;
        if (hasLedger) {
          connection.exec(`
            CREATE TRIGGER IF NOT EXISTS ledger_stats_fines AFTER INSERT ON ledger
              WHEN new.type IN ('TICKET_FINE', 'REPORT_FINE') AND new.amount < 0 BEGIN
              INSERT INTO player_stats (playerId, ticketsReceived, fineTotal, reportRewards)
              VALUES (new.playerId, new.type = 'TICKET_FINE', -new.amount, 0)
              ON CONFLICT(playerId) DO UPDATE SET
                ticketsReceived = ticketsReceived + (new.type = 'TICKET_FINE'),
                fineTotal = fineTotal - new.amount;
            END;
            CREATE TRIGGER IF NOT EXISTS ledger_stats_reward AFTER INSERT ON ledger
              WHEN new.type = 'REPORT_REWARD' BEGIN
              INSERT INTO player_stats (playerId, ticketsReceived, fineTotal, reportRewards)
              VALUES (new.playerId, 0, 0, new.amount)
              ON CONFLICT(playerId) DO UPDATE SET reportRewards = reportRewards + new.amount;
            END;
          `);
          if (!db.get("SELECT 1 FROM meta WHERE key = 'playerStatsSeeded'")) {
            // 存量一次性播种：被裁剪掉的早期流水无法追溯，能查到多少算多少；已播种过则跳过，避免重复累加。
            db.run(`INSERT INTO player_stats (playerId, ticketsReceived, fineTotal, reportRewards)
              SELECT playerId,
                count(CASE WHEN type = 'TICKET_FINE' AND amount < 0 THEN 1 END),
                coalesce(sum(CASE WHEN type IN ('TICKET_FINE', 'REPORT_FINE') AND amount < 0 THEN -amount END), 0),
                coalesce(sum(CASE WHEN type = 'REPORT_REWARD' THEN amount END), 0)
              FROM ledger GROUP BY playerId`);
            db.run("INSERT OR IGNORE INTO meta VALUES ('playerStatsSeeded', '1')");
          }
        }
      }
      function upgradeDispatches(v) {
        if (v < 16) {
          connection.exec(`CREATE TABLE IF NOT EXISTS car_dispatches (
            id TEXT PRIMARY KEY,
            playerId TEXT NOT NULL REFERENCES players(id),
            carId TEXT NOT NULL,
            missionId TEXT NOT NULL,
            dayKey TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CLAIMED', 'CANCELLED')),
            startedAt INTEGER NOT NULL,
            endsAt INTEGER NOT NULL,
            claimedAt INTEGER NOT NULL DEFAULT 0,
            rewardCoins INTEGER NOT NULL DEFAULT 0,
            rewardSummary TEXT NOT NULL DEFAULT ''
          ) STRICT`);
          connection.exec('CREATE INDEX IF NOT EXISTS car_dispatches_player ON car_dispatches(playerId, dayKey, status)');
          connection.exec('CREATE INDEX IF NOT EXISTS car_dispatches_car ON car_dispatches(carId, status)');
          connection.exec("CREATE UNIQUE INDEX IF NOT EXISTS car_dispatches_active_car ON car_dispatches(carId) WHERE status = 'ACTIVE'");
        }
      }
      function upgradeSpecialCars(v) {
        if (v < 17) {
          const carCols = db.all('PRAGMA table_info(cars)').map(c => c.name);
          if (!carCols.includes('effectivePrice')) {
            connection.exec('ALTER TABLE cars ADD COLUMN effectivePrice INTEGER NOT NULL DEFAULT 0');
          }
          if (!carCols.includes('driftCount')) {
            connection.exec('ALTER TABLE cars ADD COLUMN driftCount INTEGER NOT NULL DEFAULT 0');
          }
          const playerCols = db.all('PRAGMA table_info(players)').map(c => c.name);
          if (!playerCols.includes('specialUnlocked')) {
            connection.exec("ALTER TABLE players ADD COLUMN specialUnlocked TEXT NOT NULL DEFAULT ''");
          }
        }
      }
      function upgradeV18(v) {
        if (v >= 18) return;
        const reportCols = db.all('PRAGMA table_info(reports)').map(c => c.name);
        if (!reportCols.includes('actualFine')) {
          connection.exec('ALTER TABLE reports ADD COLUMN actualFine INTEGER NOT NULL DEFAULT 0');
          db.run('UPDATE reports SET actualFine = fineAmount WHERE actualFine = 0 AND fineAmount > 0');
        }
        connection.exec('CREATE INDEX IF NOT EXISTS reports_owner ON reports(carOwnerId, createdAt)');

        const carCols = db.all('PRAGMA table_info(cars)').map(c => c.name);
        if (!carCols.includes('valetMode')) {
          connection.exec("ALTER TABLE cars ADD COLUMN valetMode TEXT NOT NULL DEFAULT 'return'");
        }
        if (!carCols.includes('valetFree')) {
          connection.exec('ALTER TABLE cars ADD COLUMN valetFree INTEGER NOT NULL DEFAULT 0');
        }

        const playerCols = db.all('PRAGMA table_info(players)').map(c => c.name);
        if (!playerCols.includes('escortDiscountLeft')) {
          connection.exec('ALTER TABLE players ADD COLUMN escortDiscountLeft INTEGER NOT NULL DEFAULT 0');
        }
        if (!playerCols.includes('escortExpiresAt')) {
          connection.exec('ALTER TABLE players ADD COLUMN escortExpiresAt INTEGER NOT NULL DEFAULT 0');
        }
        if (!playerCols.includes('escortCooldownUntil')) {
          connection.exec('ALTER TABLE players ADD COLUMN escortCooldownUntil INTEGER NOT NULL DEFAULT 0');
        }
        if (!playerCols.includes('valetVoucherExpiresAt')) {
          connection.exec('ALTER TABLE players ADD COLUMN valetVoucherExpiresAt INTEGER NOT NULL DEFAULT 0');
        }
        if (!playerCols.includes('friendlyRewardDay')) {
          connection.exec("ALTER TABLE players ADD COLUMN friendlyRewardDay TEXT NOT NULL DEFAULT ''");
        }
        if (!playerCols.includes('friendlyBadgeUntil')) {
          connection.exec('ALTER TABLE players ADD COLUMN friendlyBadgeUntil INTEGER NOT NULL DEFAULT 0');
        }

        connection.exec(`CREATE TABLE IF NOT EXISTS feed_reactions (
          id TEXT PRIMARY KEY,
          feedId TEXT NOT NULL,
          playerId TEXT NOT NULL REFERENCES players(id),
          targetPlayerId TEXT,
          reaction TEXT NOT NULL,
          dayKey TEXT NOT NULL,
          rewardedActor INTEGER NOT NULL DEFAULT 0,
          rewardedTarget INTEGER NOT NULL DEFAULT 0,
          createdAt INTEGER NOT NULL,
          UNIQUE(feedId, playerId)
        ) STRICT`);
        connection.exec('CREATE INDEX IF NOT EXISTS feed_reactions_feed ON feed_reactions(feedId)');
        connection.exec('CREATE INDEX IF NOT EXISTS feed_reactions_day ON feed_reactions(playerId, dayKey)');
        connection.exec('CREATE INDEX IF NOT EXISTS feed_reactions_target_day ON feed_reactions(targetPlayerId, dayKey)');

        connection.exec(`CREATE TABLE IF NOT EXISTS friendly_lot_days (
          playerId TEXT NOT NULL REFERENCES players(id),
          dayKey TEXT NOT NULL,
          eligibleCount INTEGER NOT NULL DEFAULT 0,
          rewardCoins INTEGER NOT NULL DEFAULT 0,
          claimedAt INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (playerId, dayKey)
        ) STRICT`);
      }
      function upgradeV19(fromVersion) {
        if (fromVersion >= 19) return;
        const playerCols = db.all('PRAGMA table_info(players)').map(c => c.name);
        if (!playerCols.includes('lastActionAt')) {
          connection.exec('ALTER TABLE players ADD COLUMN lastActionAt INTEGER NOT NULL DEFAULT 0');
        }
        // 回填历史玩家的最近动作时间，避免升级后首次扫描误封活跃玩家
        const tables = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(r => r.name));
        const exprs = ['createdAt', 'lastLoginAt', 'lastSeenAt'];
        if (tables.has('ledger')) exprs.push('COALESCE((SELECT MAX(createdAt) FROM ledger WHERE playerId = players.id), 0)');
        if (tables.has('cars')) exprs.push('COALESCE((SELECT MAX(lastParkAt) FROM cars WHERE playerId = players.id), 0)');
        if (tables.has('reports')) exprs.push('COALESCE((SELECT MAX(createdAt) FROM reports WHERE reporterId = players.id), 0)');
        if (tables.has('shop_purchases')) exprs.push('COALESCE((SELECT MAX(createdAt) FROM shop_purchases WHERE playerId = players.id), 0)');
        if (tables.has('car_dispatches')) exprs.push('COALESCE((SELECT MAX(startedAt) FROM car_dispatches WHERE playerId = players.id), 0)');
        if (tables.has('feed_reactions')) exprs.push('COALESCE((SELECT MAX(createdAt) FROM feed_reactions WHERE playerId = players.id), 0)');
        db.run(`UPDATE players SET lastActionAt = MAX(${exprs.join(', ')}) WHERE lastActionAt = 0`);
      }
      function upgradeV20(fromVersion) {
        if (fromVersion >= 20) return;
        const playerCols = db.all('PRAGMA table_info(players)').map(c => c.name);
        if (!playerCols.includes('reportFailDay')) {
          connection.exec("ALTER TABLE players ADD COLUMN reportFailDay TEXT NOT NULL DEFAULT ''");
        }
        if (!playerCols.includes('reportFailCount')) {
          connection.exec('ALTER TABLE players ADD COLUMN reportFailCount INTEGER NOT NULL DEFAULT 0');
        }
        connection.exec(`CREATE TABLE IF NOT EXISTS report_credit_penalties (
          id TEXT PRIMARY KEY,
          playerId TEXT NOT NULL REFERENCES players(id),
          amount INTEGER NOT NULL,
          failTier INTEGER NOT NULL,
          createdAt INTEGER NOT NULL
        ) STRICT`);
        connection.exec('CREATE INDEX IF NOT EXISTS report_credit_penalties_player ON report_credit_penalties(playerId, createdAt)');
        connection.exec(`CREATE TABLE IF NOT EXISTS municipal_treasury (
          id TEXT PRIMARY KEY,
          sourceType TEXT NOT NULL,
          amount INTEGER NOT NULL,
          actorId TEXT,
          refId TEXT,
          note TEXT NOT NULL DEFAULT '',
          createdAt INTEGER NOT NULL
        ) STRICT`);
        connection.exec('CREATE INDEX IF NOT EXISTS municipal_treasury_created ON municipal_treasury(createdAt)');
        connection.exec('CREATE INDEX IF NOT EXISTS municipal_treasury_source ON municipal_treasury(sourceType, createdAt)');
      }
      function upgradeV21(fromVersion) {
        if (fromVersion >= 21) return;
        const carCols = db.all('PRAGMA table_info(cars)').map(c => c.name);
        if (!carCols.includes('valetDiscount')) {
          connection.exec('ALTER TABLE cars ADD COLUMN valetDiscount INTEGER NOT NULL DEFAULT 0');
        }
        const playerCols = db.all('PRAGMA table_info(players)').map(c => c.name);
        if (!playerCols.includes('reportCdClearedAt')) {
          connection.exec('ALTER TABLE players ADD COLUMN reportCdClearedAt INTEGER NOT NULL DEFAULT 0');
        }
        const hasDispatch = db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'car_dispatches'").length > 0;
        if (hasDispatch) {
          const dspCols = db.all('PRAGMA table_info(car_dispatches)').map(c => c.name);
          if (!dspCols.includes('luckBoost')) {
            connection.exec('ALTER TABLE car_dispatches ADD COLUMN luckBoost INTEGER NOT NULL DEFAULT 0');
          }
        }
      }
      function upgradeV22(fromVersion) {
        if (fromVersion >= 22) return;
        const carCols = db.all('PRAGMA table_info(cars)').map(c => c.name);
        if (!carCols.includes('source')) {
          connection.exec("ALTER TABLE cars ADD COLUMN source TEXT NOT NULL DEFAULT ''");
        }
        // 回填已领取节日礼包体验车的来源标记，避免后续派遣继续误折现
        db.run(`UPDATE cars SET source = 'event_gift'
          WHERE source = '' AND expiresAt > 0
            AND EXISTS (
              SELECT 1 FROM meta m
              WHERE m.key LIKE 'eventGift:%:' || cars.playerId
                AND CAST(m.value AS INTEGER) = cars.createdAt
            )`);
        if (fromVersion > 0 && !db.get("SELECT 1 FROM meta WHERE key = 'xmas2026DispatchCompensatedAt'")) {
          const hasDispatch = db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'car_dispatches'").length > 0;
          const time = Date.now();
          let compensated = [];
          if (hasDispatch) {
            const { compensateXmasGiftDispatchConversions } = require('./runtime/server/dispatch');
            compensated = compensateXmasGiftDispatchConversions(
              db,
              time,
              prefix => prefix + '_' + crypto.randomBytes(12).toString('hex'),
              (min, max) => crypto.randomInt(min, max)
            );
          }
          db.run(
            "INSERT INTO meta (key, value) VALUES ('xmas2026DispatchCompensatedAt', ?)",
            JSON.stringify({ at: time, compensated })
          );
        }
      }
      function upgradeV23(fromVersion) {
        if (fromVersion >= 23) return;
        const tables = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(r => r.name));
        if (tables.has('cars')) {
          connection.exec('CREATE INDEX IF NOT EXISTS cars_expires ON cars(expiresAt) WHERE expiresAt > 0');
          connection.exec('CREATE INDEX IF NOT EXISTS cars_valet ON cars(valetAt) WHERE valetAt > 0');
        }
        if (tables.has('active_effects')) {
          connection.exec('CREATE INDEX IF NOT EXISTS active_effects_scope_type_exp ON active_effects(scopeType, effectType, expiresAt)');
        }
        if (tables.has('car_dispatches')) {
          connection.exec('CREATE INDEX IF NOT EXISTS car_dispatches_player_status ON car_dispatches(playerId, status, claimedAt)');
        }
        if (tables.has('report_credit_penalties')) {
          connection.exec('CREATE INDEX IF NOT EXISTS report_credit_penalties_created ON report_credit_penalties(createdAt)');
        }
        if (tables.has('ledger')) {
          connection.exec('CREATE INDEX IF NOT EXISTS ledger_type_created ON ledger(type, createdAt)');
        }
        if (tables.has('item_returns')) {
          connection.exec('CREATE INDEX IF NOT EXISTS item_returns_player_claimed ON item_returns(playerId, claimedAt)');
        }
      }
      function upgradeV24(fromVersion) {
        if (fromVersion >= 24) return;
        connection.exec(`
          CREATE TABLE IF NOT EXISTS event_vouchers (
            id TEXT PRIMARY KEY,
            eventId TEXT NOT NULL,
            playerId TEXT NOT NULL REFERENCES players(id),
            kind TEXT NOT NULL CHECK (kind IN ('buy', 'sell')),
            tier TEXT NOT NULL CHECK (tier IN ('silver', 'gold', 'prism')),
            rate REAL NOT NULL,
            status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'USED', 'MERGED', 'CASHED')),
            source TEXT NOT NULL DEFAULT '',
            createdAt INTEGER NOT NULL,
            usedAt INTEGER NOT NULL DEFAULT 0,
            usedRef TEXT NOT NULL DEFAULT ''
          ) STRICT;
          CREATE INDEX IF NOT EXISTS event_vouchers_player_event ON event_vouchers(playerId, eventId, status);
        `);
      }
      function upgradeV25(fromVersion) {
        if (fromVersion >= 25 && db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'security_events'")) return;
        connection.exec(`
          CREATE TABLE IF NOT EXISTS security_events (
            id TEXT PRIMARY KEY,
            playerId TEXT,
            eventType TEXT NOT NULL,
            riskDelta INTEGER NOT NULL DEFAULT 0,
            ip TEXT NOT NULL DEFAULT '',
            userAgent TEXT NOT NULL DEFAULT '',
            path TEXT NOT NULL DEFAULT '',
            detailJson TEXT NOT NULL DEFAULT '{}',
            createdAt INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX IF NOT EXISTS security_events_created ON security_events(createdAt);
          CREATE INDEX IF NOT EXISTS security_events_player ON security_events(playerId, createdAt);
        `);
      }
      function upgradeV26(fromVersion) {
        if (fromVersion >= 26) return;
        const playerCols = db.all('PRAGMA table_info(players)').map(c => c.name);
        if (!playerCols.includes('reportLuckBps')) {
          connection.exec('ALTER TABLE players ADD COLUMN reportLuckBps INTEGER NOT NULL DEFAULT 0');
        }
      }
      // 经济纠纷页：贴条 pairwise 累计表。举报方向直接查 reports 全量（该表从不清理），
      // 贴条方向 parking_history 只留最近 HISTORY_MAX_ROWS，无法支撑累计口径，
      // 故新建 ticket_pairs 由贴条事件实时累加；存量老库按留存记录一次性回填（仅回填仍在 players 中的有效 ID）。
      function upgradeV27(fromVersion) {
        if (fromVersion >= 27) return;
        connection.exec(`
          CREATE TABLE IF NOT EXISTS ticket_pairs (
            hostId TEXT NOT NULL REFERENCES players(id),
            visitorId TEXT NOT NULL REFERENCES players(id),
            tickets INTEGER NOT NULL DEFAULT 0,
            fineTotal INTEGER NOT NULL DEFAULT 0,
            lastAt INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (hostId, visitorId)
          ) STRICT;
          CREATE INDEX IF NOT EXISTS ticket_pairs_visitor ON ticket_pairs(visitorId);
        `);
        const hasParkingHistory = db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'parking_history'").length > 0;
        // 极老简表存档的 parking_history 可能还是 (id, playerId, createdAt) 老形状，没有贴条维度可回填，直接跳过
        const historyCols = hasParkingHistory ? db.all('PRAGMA table_info(parking_history)').map(c => c.name) : [];
        const hasTicketColumns = historyCols.includes('hostId') && historyCols.includes('exitReason') && historyCols.includes('visitorId');
        if (fromVersion > 0 && hasTicketColumns) {
          db.run(`INSERT INTO ticket_pairs (hostId, visitorId, tickets, fineTotal, lastAt)
            SELECT hostId, visitorId, count(*), sum(fineAmount), max(leftAt)
            FROM parking_history
            WHERE exitReason = 'ticket' AND fineAmount > 0 AND visitorId IS NOT NULL AND hostId != visitorId
              AND EXISTS (SELECT 1 FROM players p WHERE p.id = parking_history.hostId)
              AND EXISTS (SELECT 1 FROM players p WHERE p.id = parking_history.visitorId)
            GROUP BY hostId, visitorId`);
        }
      }
      function upgradeV28(fromVersion) {
        if (fromVersion >= 28) return;
        if (fromVersion > 0 && !db.get("SELECT 1 FROM meta WHERE key = 'reportPrdTodayBackfilledAt'")) {
          const time = Date.now();
          const { backfillTodayReportLuck } = require('./runtime/server/economy-cutover');
          const summary = backfillTodayReportLuck(db, time);
          db.run(
            "INSERT INTO meta (key, value) VALUES ('reportPrdTodayBackfilledAt', ?)",
            JSON.stringify({ at: time, ...summary })
          );
        }
      }
      // 与头号宿敌并轨：补齐尚在 ledger 中、但已滚出 parking_history 的早期贴条对账记录，
      // 并修正尚有对应 REPORT_FINE 流水可核对的早期 reports.actualFine。
      function upgradeV29(fromVersion) {
        if (fromVersion >= 29) return;
        if (fromVersion <= 0) return;
        const tables = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(r => r.name));
        if (!tables.has('ledger') || !tables.has('players')) return;
        const ledgerCols = db.all('PRAGMA table_info(ledger)').map(c => c.name);
        if (tables.has('reports')) {
          const reportCols = db.all('PRAGMA table_info(reports)').map(c => c.name);
          if (reportCols.includes('actualFine') && reportCols.includes('fineAmount')) {
            db.run(`UPDATE reports
              SET actualFine = (
                SELECT -l.amount FROM ledger l
                WHERE l.playerId = reports.carOwnerId
                  AND l.type = 'REPORT_FINE'
                  AND l.amount < 0
                  AND l.createdAt = reports.createdAt
                ORDER BY l.rowid DESC
                LIMIT 1
              )
              WHERE actualFine <= fineAmount
                AND EXISTS (
                  SELECT 1 FROM ledger l
                  WHERE l.playerId = reports.carOwnerId
                    AND l.type = 'REPORT_FINE'
                    AND l.amount < 0
                    AND l.createdAt = reports.createdAt
                    AND -l.amount > reports.actualFine
                )`);
          }
        }
        if (tables.has('ticket_pairs') && ledgerCols.includes('counterpartyNickname')) {
          const historyCols = tables.has('parking_history')
            ? db.all('PRAGMA table_info(parking_history)').map(c => c.name)
            : [];
          const hasTicketHistory =
            historyCols.includes('hostId') &&
            historyCols.includes('visitorId') &&
            historyCols.includes('leftAt') &&
            historyCols.includes('exitReason');
          const notInHistoryClause = hasTicketHistory
            ? `AND NOT EXISTS (
                SELECT 1 FROM parking_history ph
                WHERE ph.hostId = host.id
                  AND ph.visitorId = l.playerId
                  AND ph.leftAt = l.createdAt
                  AND ph.exitReason = 'ticket'
              )`
            : '';
          db.run(`INSERT INTO ticket_pairs (hostId, visitorId, tickets, fineTotal, lastAt)
            SELECT host.id, l.playerId, count(*), sum(-l.amount), max(l.createdAt)
            FROM ledger l
            JOIN players visitor ON visitor.id = l.playerId
            JOIN players host ON host.username = l.counterpartyNickname
            WHERE l.type = 'TICKET_FINE' AND l.amount < 0 AND l.counterpartyNickname IS NOT NULL
              AND host.id != l.playerId
              ${notInHistoryClause}
            GROUP BY host.id, l.playerId
            ON CONFLICT(hostId, visitorId) DO UPDATE SET
              tickets = ticket_pairs.tickets + excluded.tickets,
              fineTotal = ticket_pairs.fineTotal + excluded.fineTotal,
              lastAt = MAX(ticket_pairs.lastAt, excluded.lastAt)`);
        }
      }
      function runAllUpgrades(fromVersion) {
        upgradeSpecialCars(fromVersion);
        upgradeV18(fromVersion);
        upgradeV21(fromVersion);
        upgradeParking();
        upgradeWechat(fromVersion);
        upgradeEconomyIndex(fromVersion);
        upgradePlayerStats(fromVersion);
        upgradeDispatches(fromVersion);
        upgradeV19(fromVersion);
        upgradeV20(fromVersion);
        upgradeV21(fromVersion);
        upgradeV22(fromVersion);
        upgradeV23(fromVersion);
        upgradeV24(fromVersion);
        upgradeV25(fromVersion);
        upgradeV26(fromVersion);
        upgradeV27(fromVersion);
        upgradeV28(fromVersion);
        upgradeV29(fromVersion);
        connection.exec('PRAGMA user_version = 29');
      }
      if (version >= 10) {
        runAllUpgrades(version);
        return;
      }
      if (version === 0) {
        connection.exec(schema);
        const legacyPath = path.join(dir, 'data.json');
        if (fs.existsSync(legacyPath)) {
          importLegacy(db, JSON.parse(fs.readFileSync(legacyPath, 'utf8')));
          backfillPlayerMeta(db);
          migrateLegacyFleetToV6(db);
          db.run("UPDATE players SET pinSalt = username WHERE pinSalt = ''");
        } else {
          backfillPlayerMeta(db);
        }
        runAllUpgrades(version);
        return;
      }
      if (version < 2) {
        // 老玩家的 pinHash 为空，下次登录时补设。
        connection.exec('ALTER TABLE players ADD COLUMN pinHash TEXT');
        connection.exec('ALTER TABLE players ADD COLUMN pinFailCount INTEGER NOT NULL DEFAULT 0');
        connection.exec('ALTER TABLE players ADD COLUMN pinLockUntil INTEGER NOT NULL DEFAULT 0');
      }
      if (version < 3) {
        connection.exec(`CREATE TABLE reports (
          id TEXT PRIMARY KEY, reporterId TEXT NOT NULL REFERENCES players(id),
          carOwnerId TEXT NOT NULL, hostId TEXT NOT NULL, slotId TEXT,
          createdAt INTEGER NOT NULL
        ) STRICT`);
        connection.exec('CREATE INDEX reports_reporter ON reports(reporterId, createdAt)');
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
        connection.exec('CREATE INDEX feed_created ON feed(createdAt)');
        backfillPlayerMeta(db);
      }
      if (version < 6) {
        connection.exec('ALTER TABLE players RENAME COLUMN nickname TO username');
        connection.exec("ALTER TABLE players ADD COLUMN parkName TEXT NOT NULL DEFAULT ''");
        connection.exec('ALTER TABLE players ADD COLUMN maxActiveCars INTEGER NOT NULL DEFAULT 2');
        connection.exec('ALTER TABLE players ADD COLUMN dailyTicketCount INTEGER NOT NULL DEFAULT 0');
        connection.exec("ALTER TABLE players ADD COLUMN dailyTicketDay TEXT NOT NULL DEFAULT ''");
        connection.exec('ALTER TABLE reports ADD COLUMN fineAmount INTEGER NOT NULL DEFAULT 0');
        connection.exec(v6NewTables);
        backfillPlayerMeta(db);
        migrateLegacyFleetToV6(db);
      }
      if (version < 7) {
        connection.exec("ALTER TABLE players ADD COLUMN pinSalt TEXT NOT NULL DEFAULT ''");
        connection.exec('ALTER TABLE players ADD COLUMN usernameChanged INTEGER NOT NULL DEFAULT 0');
        db.run("UPDATE players SET pinSalt = username WHERE pinSalt = ''");
      }
      if (version < 8) {
        connection.exec('ALTER TABLE cars ADD COLUMN expiresAt INTEGER NOT NULL DEFAULT 0');
      }
      if (version < 9) {
        connection.exec('ALTER TABLE reports ADD COLUMN poolCredit INTEGER NOT NULL DEFAULT 0');
        db.run('UPDATE reports SET poolCredit = fineAmount WHERE poolCredit = 0 AND fineAmount > 0');
      }
      if (version < 10) {
        connection.exec("ALTER TABLE players ADD COLUMN pokedexClaimed TEXT NOT NULL DEFAULT ''");
      }
      runAllUpgrades(version);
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
    db.run(`INSERT INTO players (id, username, parkName, coins, status, createdAt, lastLoginAt, nicknameChangedAt)
      VALUES (?, ?, '', ?, ?, ?, ?, ?)`,
      p.id, p.username || p.nickname, p.coins, p.status || 'active', p.createdAt,
      p.lastLoginAt || p.createdAt, p.nicknameChangedAt || 0);
  }
  const slots = new Map(legacy.slots.map(s => [s.id, s]));
  for (const s of slots.values()) {
    db.run('INSERT INTO slots VALUES (?, ?, ?, ?)', s.id, s.playerId, s.index, s.lastTicketAt || 0);
  }
  for (const c of legacy.cars) {
    // Old resets could leave either side of the two-way reference dangling.
    const parked = c.status === 'PARKED' && slots.get(c.parkedSlotId)?.carId === c.id;
    const isSelf = parked && slots.get(c.parkedSlotId)?.playerId === c.playerId;
    db.run(`INSERT INTO cars (id, playerId, modelId, parkedSlotId, parkedAt, lastSettleAt,
      settledMinutes, accruedCoin, factor, lastSlotId, lastParkAt, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.id, c.playerId, c.modelId, parked ? c.parkedSlotId : null,
    parked ? c.parkedAt || 0 : 0, parked ? c.lastSettleAt || c.parkedAt || 0 : 0,
    parked ? c.settledMinutes || 0 : 0, parked ? c.accruedCoin || 0 : 0,
    parked ? (isSelf || !c.factor ? 0 : 10000) : 0, c.lastSlotId || null,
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

module.exports = { openStore, LEGACY_CAR_PRICES };
