'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openStore } = require('../storage');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-storage-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'data.json');
  const time = Date.now();
  const save = data => fs.writeFileSync(legacy, JSON.stringify(data));
  return { dir, legacy, time, save };
}

function legacyData(time) {
  return {
    players: [
      { id: 'p_a', nickname: '甲', coins: 101, status: 'active', createdAt: time },
      { id: 'p_b', nickname: '乙', coins: 29, status: 'active', createdAt: time }
    ],
    slots: [
      { id: 'slot_a', playerId: 'p_a', index: 0, carId: 'deleted' },
      { id: 'slot_b', playerId: 'p_b', index: 0, carId: 'car_a' }
    ],
    cars: [
      { id: 'car_a', playerId: 'p_a', modelId: 'm01', status: 'PARKED', parkedSlotId: 'slot_b',
        parkedAt: time - 60_000, lastSettleAt: time, settledMinutes: 1, factor: 2.9, accruedCoin: 58, createdAt: time },
      { id: 'car_b', playerId: 'p_b', modelId: 'm03', status: 'PARKED', parkedSlotId: 'deleted', createdAt: time }
    ],
    invites: [
      { code: 'VALID', usedBy: null, createdAt: time, expiresAt: time + 60_000 },
      { code: 'REDEEMED', usedBy: 'p_b', createdAt: time - 120_000, expiresAt: time - 60_000 }
    ],
    sessions: [{ token: 'legacy-session', role: 'user', playerId: 'p_a', createdAt: time, expiresAt: time + 60_000 }],
    ledger: [{ id: 'l_a', playerId: 'p_a', type: 'PARK_INCOME', amount: 58, ref: 'car_a', createdAt: time }],
    messages: [{ id: 'm_a', from: 'p_b', to: 'p_a', text: '朋友局', createdAt: time }],
    meta: { adminPin: 'test-pin' }
  };
}

test('旧存档迁移保留余额、有效停车、凭据和历史，清除悬空引用', t => {
  const { dir, legacy, time, save } = fixture(t);
  save(legacyData(time));
  const original = fs.readFileSync(legacy, 'utf8');
  const db = openStore(dir);
  try {
    assert.equal(db.get("SELECT coins FROM players WHERE id = 'p_a'").coins, 101);
    const a = db.get("SELECT * FROM cars WHERE id = 'car_a'");
    assert.equal(a.parkedSlotId, 'slot_b');
    assert.equal(a.factor, 10000);
    assert.equal(a.accruedCoin, 58);
    assert.equal(db.get("SELECT parkedSlotId FROM cars WHERE id = 'car_b'").parkedSlotId, null);
    assert.equal(db.all('SELECT code FROM invites').length, 2);
    assert.equal(db.get('SELECT token FROM sessions').token, 'legacy-session');
    assert.equal(db.get('SELECT text FROM messages').text, '朋友局');
    assert.equal(db.get('SELECT amount FROM ledger').amount, 58);
    assert.equal(db.get("SELECT value FROM meta WHERE key = 'adminPin'").value, 'test-pin');
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
    db.run("UPDATE players SET coins = 555 WHERE id = 'p_a'");
  } finally {
    db.close();
  }
  assert.equal(fs.readFileSync(legacy, 'utf8'), original);

  const reopened = openStore(dir);
  try {
    assert.equal(reopened.get("SELECT coins FROM players WHERE id = 'p_a'").coins, 555);
  } finally {
    reopened.close();
  }
});

test('损坏的 JSON 不会被覆盖，修复后可以重试导入', t => {
  const { dir, legacy, time, save } = fixture(t);
  fs.writeFileSync(legacy, 'invalid json');
  assert.throws(() => openStore(dir), SyntaxError);
  assert.equal(fs.readFileSync(legacy, 'utf8'), 'invalid json');
  save(legacyData(time));
  const db = openStore(dir);
  try {
    assert.equal(db.get('SELECT count(*) AS count FROM players').count, 2);
  } finally {
    db.close();
  }
});

test('旧 SQLite v3 升级至 v7：保留原金额、重命名 username、补充新表与 pinSalt', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    previous.run('DROP TABLE lot_cooldowns');
    previous.run('DROP TABLE parking_history');
    previous.run('DROP TABLE player_items');
    previous.run('DROP TABLE shop_purchases');
    previous.run('DROP TABLE active_effects');
    previous.run('ALTER TABLE reports DROP COLUMN poolCredit');
    previous.run('ALTER TABLE reports DROP COLUMN fineAmount');
    previous.run('DROP INDEX IF EXISTS cars_expires');
    previous.run('ALTER TABLE cars DROP COLUMN expiresAt');
    previous.run('ALTER TABLE players DROP COLUMN pokedexClaimed');
    previous.run('ALTER TABLE players DROP COLUMN pinSalt');
    previous.run('ALTER TABLE players DROP COLUMN usernameChanged');
    previous.run('ALTER TABLE players DROP COLUMN parkName');
    previous.run('ALTER TABLE players DROP COLUMN maxActiveCars');
    previous.run('ALTER TABLE players DROP COLUMN dailyTicketCount');
    previous.run('ALTER TABLE players DROP COLUMN dailyTicketDay');
    previous.run('ALTER TABLE players RENAME COLUMN username TO nickname');
    previous.run('ALTER TABLE ledger DROP COLUMN counterpartyNickname');
    previous.run('ALTER TABLE players DROP COLUMN lastSeenAt');
    previous.run('ALTER TABLE players DROP COLUMN unlockedModels');
    previous.run('DROP TABLE feed');
    previous.run('ALTER TABLE players DROP COLUMN wxOpenid');
    previous.run('ALTER TABLE players DROP COLUMN wxNotifyOff');
    previous.run('DROP TABLE wx_bind_codes');
    previous.run('PRAGMA user_version = 3');
  } finally {
    previous.close();
  }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const entry = upgraded.get("SELECT amount, ref, counterpartyNickname FROM ledger WHERE id = 'l_a'");
    assert.equal(entry.amount, 58);
    assert.equal(entry.ref, 'car_a');
    assert.equal(entry.counterpartyNickname, null);
    const playerA = upgraded.get("SELECT username, parkName, maxActiveCars, lastSeenAt, lastLoginAt, unlockedModels, pinSalt, usernameChanged FROM players WHERE id = 'p_a'");
    assert.equal(playerA.username, '甲');
    assert.equal(playerA.parkName, '');
    assert.equal(playerA.maxActiveCars, 2);
    assert.equal(playerA.lastSeenAt, playerA.lastLoginAt);
    assert.equal(playerA.unlockedModels, 'm01');
    assert.equal(playerA.pinSalt, '甲');
    assert.equal(playerA.usernameChanged, 0);
    assert.equal(upgraded.all('SELECT id FROM feed').length, 0);
    assert.equal(upgraded.all('PRAGMA foreign_key_check').length, 0);
  } finally {
    upgraded.close();
  }
});

test('v5 升级到 v7：超 2 辆车按原价回收最贵车并现金返还、保留图鉴并归一化在停车 factor', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    // 还原到 v5 结构并塞入 3 辆车（m01 32800、m02 69800、m16 98000，其中最贵的 m16 在停且带 120 挂账）
    previous.run('DROP TABLE lot_cooldowns');
    previous.run('DROP TABLE parking_history');
    previous.run('DROP TABLE player_items');
    previous.run('DROP TABLE shop_purchases');
    previous.run('DROP TABLE active_effects');
    previous.run('ALTER TABLE reports DROP COLUMN poolCredit');
    previous.run('ALTER TABLE reports DROP COLUMN fineAmount');
    previous.run('DROP INDEX IF EXISTS cars_expires');
    previous.run('ALTER TABLE cars DROP COLUMN expiresAt');
    previous.run('ALTER TABLE players DROP COLUMN pokedexClaimed');
    previous.run('ALTER TABLE players DROP COLUMN pinSalt');
    previous.run('ALTER TABLE players DROP COLUMN usernameChanged');
    previous.run('ALTER TABLE players DROP COLUMN parkName');
    previous.run('ALTER TABLE players DROP COLUMN maxActiveCars');
    previous.run('ALTER TABLE players DROP COLUMN dailyTicketCount');
    previous.run('ALTER TABLE players DROP COLUMN dailyTicketDay');
    previous.run('ALTER TABLE players RENAME COLUMN username TO nickname');
    previous.run("UPDATE cars SET factor = 290 WHERE id = 'car_a'");
    previous.run("INSERT INTO slots VALUES ('slot_b2', 'p_b', 1, 0)");
    previous.run(`INSERT INTO cars (id, playerId, modelId, parkedSlotId, parkedAt, lastSettleAt,
      settledMinutes, accruedCoin, factor, lastSlotId, lastParkAt, createdAt)
      VALUES ('car_a2', 'p_a', 'm02', NULL, 0, 0, 0, 0, 0, NULL, 0, ?)`, time + 1);
    previous.run(`INSERT INTO cars (id, playerId, modelId, parkedSlotId, parkedAt, lastSettleAt,
      settledMinutes, accruedCoin, factor, lastSlotId, lastParkAt, createdAt)
      VALUES ('car_a3', 'p_a', 'm16', 'slot_b2', ?, ?, 2, 120, 530, 'slot_b2', ?, ?)`, time, time, time, time + 2);
    previous.run('ALTER TABLE players DROP COLUMN wxOpenid');
    previous.run('ALTER TABLE players DROP COLUMN wxNotifyOff');
    previous.run('DROP TABLE wx_bind_codes');
    previous.run('PRAGMA user_version = 5');
  } finally {
    previous.close();
  }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const pA = upgraded.get("SELECT username, coins, unlockedModels, pinSalt, usernameChanged FROM players WHERE id = 'p_a'");
    assert.equal(pA.username, '甲');
    assert.equal(pA.pinSalt, '甲');
    assert.equal(pA.usernameChanged, 0);
    // 原 101 + 挂账 120 + m16 原价 98000 + 统一回库结清 car_a 的 58 = 98279
    assert.equal(pA.coins, 101 + 120 + 98000 + 58);
    const remainingCars = upgraded.all("SELECT id, modelId, factor FROM cars WHERE playerId = 'p_a' ORDER BY id");
    assert.equal(remainingCars.length, 2);
    assert.deepEqual(remainingCars.map(c => c.modelId), ['m01', 'm02']);
    // car_a 已统一回库，停车状态与倍率清零
    assert.equal(remainingCars.find(c => c.id === 'car_a').factor, 0);
    assert.equal(upgraded.get("SELECT parkedSlotId FROM cars WHERE id = 'car_a'").parkedSlotId, null);
    // 图鉴仍保留 m16 点亮
    assert.deepEqual(pA.unlockedModels.split(',').sort(), ['m01', 'm02', 'm16']);
    const refundLedger = upgraded.get("SELECT amount, ref FROM ledger WHERE playerId = 'p_a' AND type = 'MIGRATION_REFUND'");
    assert.equal(refundLedger.amount, 98000);
    assert.equal(refundLedger.ref, 'm16');
    assert.equal(upgraded.all('PRAGMA foreign_key_check').length, 0);
  } finally {
    upgraded.close();
  }
});

test('v6 升级到 v7：无损补齐 pinSalt 与 usernameChanged 字段', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    previous.run('ALTER TABLE players DROP COLUMN pokedexClaimed');
    previous.run('ALTER TABLE players DROP COLUMN pinSalt');
    previous.run('ALTER TABLE players DROP COLUMN usernameChanged');
    previous.run('DROP INDEX IF EXISTS cars_expires');
    previous.run('ALTER TABLE cars DROP COLUMN expiresAt');
    previous.run('ALTER TABLE reports DROP COLUMN poolCredit');
    previous.run('ALTER TABLE players DROP COLUMN wxOpenid');
    previous.run('ALTER TABLE players DROP COLUMN wxNotifyOff');
    previous.run('DROP TABLE wx_bind_codes');
    previous.run('PRAGMA user_version = 6');
  } finally {
    previous.close();
  }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const pA = upgraded.get("SELECT username, pinSalt, usernameChanged FROM players WHERE id = 'p_a'");
    assert.equal(pA.username, '甲');
    assert.equal(pA.pinSalt, '甲');
    assert.equal(pA.usernameChanged, 0);
    assert.equal(upgraded.all('PRAGMA foreign_key_check').length, 0);
  } finally {
    upgraded.close();
  }
});

test('v7 升级到 v8：无损补齐 cars.expiresAt 字段默认 0（永久车辆）', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    previous.run('ALTER TABLE players DROP COLUMN pokedexClaimed');
    previous.run('DROP INDEX IF EXISTS cars_expires');
    previous.run('ALTER TABLE cars DROP COLUMN expiresAt');
    previous.run('ALTER TABLE reports DROP COLUMN poolCredit');
    previous.run('ALTER TABLE players DROP COLUMN wxOpenid');
    previous.run('ALTER TABLE players DROP COLUMN wxNotifyOff');
    previous.run('DROP TABLE wx_bind_codes');
    previous.run('PRAGMA user_version = 7');
  } finally {
    previous.close();
  }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const car = upgraded.get("SELECT id, expiresAt FROM cars WHERE id = 'car_a'");
    assert.equal(car.expiresAt, 0);
    assert.equal(upgraded.all('PRAGMA foreign_key_check').length, 0);
  } finally {
    upgraded.close();
  }
});

test('v8 升级到 v11：无损补齐 reports.poolCredit 与 players.pokedexClaimed', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    previous.run('ALTER TABLE players DROP COLUMN pokedexClaimed');
    previous.run('ALTER TABLE reports DROP COLUMN poolCredit');
    previous.run(`INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount)
      VALUES ('r_old', 'p_a', 'p_b', 'p_b', 'slot_b', ?, 4321)`, time);
    previous.run('ALTER TABLE players DROP COLUMN wxOpenid');
    previous.run('ALTER TABLE players DROP COLUMN wxNotifyOff');
    previous.run('DROP TABLE wx_bind_codes');
    previous.run('PRAGMA user_version = 8');
  } finally {
    previous.close();
  }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const rep = upgraded.get("SELECT fineAmount, poolCredit FROM reports WHERE id = 'r_old'");
    assert.equal(rep.fineAmount, 4321);
    assert.equal(rep.poolCredit, 4321);
    const pA = upgraded.get("SELECT pokedexClaimed FROM players WHERE id = 'p_a'");
    assert.equal(pA.pokedexClaimed, '');
    assert.equal(upgraded.all('PRAGMA foreign_key_check').length, 0);
  } finally {
    upgraded.close();
  }
});

test('占位唯一且事务失败后金币与停车关系保持原值', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const db = openStore(dir);
  try {
    assert.throws(() => db.transaction(() => {
      db.run("UPDATE players SET coins = 0 WHERE id = 'p_b'");
      db.run("UPDATE cars SET parkedSlotId = 'slot_b' WHERE id = 'car_b'");
    }), /UNIQUE/);
    assert.equal(db.get("SELECT coins FROM players WHERE id = 'p_b'").coins, 29);
    assert.equal(db.get("SELECT parkedSlotId FROM cars WHERE id = 'car_b'").parkedSlotId, null);
    assert.throws(() => db.run("DELETE FROM slots WHERE id = 'slot_b'"), /FOREIGN KEY/);
  } finally {
    db.close();
  }
});

test('备份可打开且保留数据，重复使用路径时不覆盖文件', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const live = openStore(dir);
  try {
    const backupDir = path.join(dir, 'restore');
    fs.mkdirSync(backupDir);
    const destination = path.join(backupDir, 'park.sqlite');
    const script = path.join(__dirname, '..', 'backup.js');
    const options = { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' };
    const first = spawnSync(process.execPath, [script, destination], options);
    assert.equal(first.status, 0, first.stderr);
    live.run("UPDATE players SET coins = 999 WHERE id = 'p_a'");
    const second = spawnSync(process.execPath, [script, destination], options);
    assert.equal(second.status, 1);
    const restored = openStore(backupDir);
    try {
      assert.equal(restored.get("SELECT coins FROM players WHERE id = 'p_a'").coins, 101);
      assert.equal(restored.get('PRAGMA integrity_check').integrity_check, 'ok');
    } finally {
      restored.close();
    }
  } finally {
    live.close();
  }
});

test('v10 升级及重启保留旧分红完成日期和新增的入池流水', t => {
  const { dir } = fixture(t);
  let db = openStore(dir);
  try {
    db.run('DROP TABLE IF EXISTS report_pool_days');
    db.run('DROP TABLE IF EXISTS report_pool_deposits');
    db.run("INSERT INTO meta VALUES ('reportRewardDay','2026-03-04')");
    db.run('PRAGMA user_version = 10');
    db.close();
    db = openStore(dir);
    db.run("INSERT INTO report_pool_deposits(id, createdAt, amount) VALUES ('failure', 1, 101)");
    db.close();
    db = openStore(dir);
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    assert.equal(db.get("SELECT value FROM meta WHERE key='reportRewardDay'").value, '2026-03-04');
    assert.equal(db.get('SELECT amount FROM report_pool_deposits').amount, 101);
    assert.equal(db.get('SELECT count(*) AS n FROM report_pool_days').n, 0);
  } finally { db.close(); }
});

test('v15 累计榜迁移：存量罚单与分红播种进 player_stats，触发器随后续入账累加', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  let db = openStore(dir);
  try {
    // 模拟真实 v14 旧库：先插入存量罚单/分红流水，再拆掉 v15 结构、清播种标记、降级版本
    db.run("INSERT INTO ledger VALUES ('l_t1', 'p_a', 'TICKET_FINE', -500, 'car_a', ?, '乙')", time);
    db.run("INSERT INTO ledger VALUES ('l_t2', 'p_b', 'TICKET_FINE', -300, 'car_b', ?, '甲')", time);
    db.run("INSERT INTO ledger VALUES ('l_r1', 'p_b', 'REPORT_FINE', -200, 'car_a', ?, '甲')", time);
    db.run("INSERT INTO ledger VALUES ('l_w1', 'p_a', 'REPORT_REWARD', 1200, 'daily-x', ?, NULL)", time);
    db.run('DROP TRIGGER ledger_stats_fines');
    db.run('DROP TRIGGER ledger_stats_reward');
    db.run('DROP TABLE player_stats');
    db.run("DELETE FROM meta WHERE key = 'playerStatsSeeded'");
    db.run('PRAGMA user_version = 14');
  } finally { db.close(); }
  db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    assert.deepEqual(db.all('SELECT playerId, ticketsReceived, fineTotal, reportRewards FROM player_stats ORDER BY playerId').map(Object.values),
      [['p_a', 1, 500, 1200], ['p_b', 1, 500, 0]]);
    // 后续入账由触发器累加（此后流水可被裁剪，累计不丢）
    db.run("INSERT INTO ledger VALUES ('l_t3', 'p_a', 'TICKET_FINE', -100, 'car_a', ?, '乙')", time);
    db.run("INSERT INTO ledger VALUES ('l_w2', 'p_a', 'REPORT_REWARD', 300, 'daily-y', ?, NULL)", time);
    assert.deepEqual({ ...db.get("SELECT ticketsReceived, fineTotal, reportRewards FROM player_stats WHERE playerId = 'p_a'") },
      { ticketsReceived: 2, fineTotal: 600, reportRewards: 1500 });
    // 贴条人自己的正数奖励行不计数
    db.run("INSERT INTO ledger VALUES ('l_h1', 'p_b', 'TICKET_FINE', 150, 'car_b', ?, '甲')", time);
    assert.equal(db.get("SELECT ticketsReceived FROM player_stats WHERE playerId = 'p_b'").ticketsReceived, 1);
  } finally { db.close(); }
  // 重启不重复播种
  const store = openStore(dir);
  try {
    assert.deepEqual({ ...store.get("SELECT ticketsReceived, fineTotal FROM player_stats WHERE playerId = 'p_a'") },
      { ticketsReceived: 2, fineTotal: 600 });
    assert.equal(store.get("SELECT value FROM meta WHERE key = 'playerStatsSeeded'").value, '1');
  } finally { store.close(); }
});

function oldParking(t) {
  const { dir, time, save } = fixture(t);
  t.mock.method(Date, 'now', () => time);
  save(legacyData(time));
  const previous = openStore(dir);
  previous.run('DROP INDEX cars_parking_id');
  previous.run('ALTER TABLE cars DROP COLUMN parkingId');
  previous.run("UPDATE cars SET modelId='m04', factor=10000, parkedAt=?, lastSettleAt=?, settledMinutes=150, accruedCoin=10000 WHERE id='car_a'",
    time - 240 * 60000, time - 90 * 60000);
  previous.run('PRAGMA user_version = 10');
  return { dir, time, previous };
}

test('版本 10 统一回库补计 6696，重启保留重新停入的身份、余额和凭据', t => {
  const { dir, time, previous } = oldParking(t);
  previous.close();
  const db = openStore(dir);
  try {
    assert.equal(db.get("SELECT coins FROM players WHERE id='p_a'").coins, 16797);
    assert.equal(db.get("SELECT parkedSlotId FROM cars WHERE id='car_a'").parkedSlotId, null);
    assert.deepEqual({ ...db.get('SELECT durationMin,earnedCoin,fineAmount,valetFee,leftAt FROM parking_history') },
      { durationMin: 240, earnedCoin: 16696, fineAmount: 0, valetFee: 0, leftAt: time });
    assert.equal(db.get('SELECT count(*) n FROM lot_cooldowns').n, 0);
    db.run("UPDATE cars SET parkingId='new', parkedSlotId='slot_b', parkedAt=? WHERE id='car_a'", time);
  } finally { db.close(); }
  const store = openStore(dir);
  try {
    assert.equal(store.get("SELECT parkingId FROM cars WHERE id='car_a'").parkingId, 'new');
    assert.equal(store.get("SELECT coins FROM players WHERE id='p_a'").coins, 16797);
    assert.equal(store.get('SELECT token FROM sessions').token, 'legacy-session');
    assert.deepEqual(store.all('SELECT amount FROM ledger ORDER BY rowid').map(r => r.amount), [58, 16696]);
    assert.equal(store.get('PRAGMA user_version').user_version, 29);
  } finally { store.close(); }
});

test('版本 9 老库升级同样执行统一回库', t => {
  const { dir, time, previous } = oldParking(t);
  previous.run('ALTER TABLE players DROP COLUMN pokedexClaimed');
  previous.run('PRAGMA user_version = 9');
  previous.close();
  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    assert.equal(db.get("SELECT value FROM meta WHERE key='economy43CutoverAt'").value, String(time));
    assert.equal(db.get("SELECT coins FROM players WHERE id='p_a'").coins, 16797);
    assert.equal(db.get('SELECT count(*) n FROM cars WHERE parkedSlotId IS NOT NULL').n, 0);
  } finally { db.close(); }
});

test('v10 两张旧随手拍都锁定原最近购价，重启不重复补单', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    previous.run('ALTER TABLE player_items DROP COLUMN bountyPrices');
    previous.run("INSERT INTO player_items VALUES ('p_a', 'bounty', 2, 2200)");
    previous.run('PRAGMA user_version = 10');
  } finally { previous.close(); }
  for (let restart = 0; restart < 2; restart++) {
    const db = openStore(dir);
    try {
      const stock = db.get("SELECT * FROM player_items WHERE playerId = 'p_a' AND itemId = 'bounty'");
      assert.equal(stock.qty, 2);
      assert.deepEqual(JSON.parse(stock.bountyPrices), [2200, 2200]);
    } finally { db.close(); }
  }
});

test('老库增补代驾字段，重启保留预约时刻和停入日次数', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const old = openStore(dir);
  try {
    old.run('DROP INDEX IF EXISTS cars_valet');
    old.run('ALTER TABLE cars DROP COLUMN valetAt');
    old.run('ALTER TABLE players DROP COLUMN valetDay');
    old.run('ALTER TABLE players DROP COLUMN valetUsed');
    old.run('ALTER TABLE parking_history DROP COLUMN valetFee');
    old.run('PRAGMA user_version = 10');
  } finally {
    old.close();
  }
  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get("SELECT valetAt FROM cars WHERE id = 'car_a'").valetAt, 0);
    assert.equal(upgraded.get("SELECT valetUsed FROM players WHERE id = 'p_a'").valetUsed, 0);
    upgraded.run("UPDATE cars SET valetAt = ? WHERE id = 'car_a'", time);
    upgraded.run("UPDATE players SET valetDay = '2026-11-01', valetUsed = 1 WHERE id = 'p_a'");
  } finally {
    upgraded.close();
  }
  const reopened = openStore(dir);
  try {
    assert.equal(reopened.get("SELECT valetAt FROM cars WHERE id = 'car_a'").valetAt, time);
    const player = reopened.get("SELECT * FROM players WHERE id = 'p_a'");
    assert.equal(player.valetDay, '2026-11-01');
    assert.equal(player.valetUsed, 1);
  } finally {
    reopened.close();
  }
});

test('切换时过期体验车截断回收，有效体验车保留期限，自停不计收入，朋友位按停入倍率封顶', t => {
  const { dir, time, previous } = oldParking(t);
  const hour = 3600000;
  previous.run("UPDATE cars SET expiresAt=?, parkedAt=? WHERE id='car_a'", time - hour, time - 5 * hour);
  previous.run("UPDATE cars SET parkedSlotId='slot_a', parkedAt=?, factor=12000, expiresAt=? WHERE id='car_b'", time - 10 * hour, time + hour);
  previous.run("INSERT INTO slots(id,playerId,\"index\") VALUES('self','p_a',1)");
  previous.run("INSERT INTO cars(id,playerId,modelId,parkedSlotId,parkedAt,createdAt,accruedCoin) VALUES('self','p_a','m04','self',?,?,100)", time-hour,time-hour);
  previous.run("UPDATE cars SET modelId='m04' WHERE id='car_b'");
  previous.close();
  const db = openStore(dir);
  try {
    assert.equal(db.get("SELECT id FROM cars WHERE id='car_a'"), undefined);
    assert.equal(db.get("SELECT expiresAt FROM cars WHERE id='car_b'").expiresAt, time + hour);
    assert.equal(db.get("SELECT coins FROM players WHERE id='p_a'").coins, 16797);
    assert.equal(db.get("SELECT coins FROM players WHERE id='p_b'").coins, 43349);
    assert.equal(db.get("SELECT leftAt FROM parking_history WHERE carId='car_a'").leftAt, time - hour);
    assert.equal(db.get('SELECT count(*) n FROM cars WHERE parkedSlotId IS NOT NULL').n, 0);
  } finally { db.close(); }
});

test('回库完成标记失败时全量回滚，重试只补有效保险并保留车位与同场冷却', t => {
  const { dir, time, previous } = oldParking(t);
  for (const [scope, target, type, ttl] of [
    ['car', 'car_a', 'INSURE', 60000], ['car', 'car_a', 'SHIELD_ACTIVE', 60000],
    ['car', 'car_a', 'SHIELD', 0], ['slot', 'slot_a', 'CONE', 60000],
    ['pair', 'p_a:p_b', 'SHIELD_CD', 48 * 3600000]
  ]) {
    previous.run("INSERT INTO active_effects VALUES (?,?,?,'p_a',?,'{}',?,?)", type, scope, target, type, time + ttl, time-1000);
  }
  previous.run("INSERT INTO lot_cooldowns VALUES ('p_a','p_b',?)", time + 1000);
  previous.run(`CREATE TRIGGER cutover_failure BEFORE INSERT ON meta WHEN NEW.key='economy43CutoverAt'
    BEGIN SELECT RAISE(ABORT, 'cutover failure'); END`);
  previous.close();
  assert.throws(() => openStore(dir), /cutover failure/);
  const raw = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'park.sqlite'));
  try {
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 10);
    assert.equal(raw.prepare("SELECT coins FROM players WHERE id='p_a'").get().coins, 101);
    assert.equal(raw.prepare("SELECT parkedSlotId FROM cars WHERE id='car_a'").get().parkedSlotId, 'slot_b');
    assert.equal(raw.prepare('SELECT count(*) n FROM ledger').get().n, 1);
    assert.equal(raw.prepare('SELECT count(*) n FROM player_items').get().n, 0);
    assert.equal(raw.prepare('SELECT count(*) n FROM active_effects').get().n, 5);
    raw.exec('DROP TRIGGER cutover_failure');
  } finally { raw.close(); }
  const db = openStore(dir);
  try {
    assert.equal(db.get("SELECT coins FROM players WHERE id='p_a'").coins, 16797);
    assert.deepEqual(db.all('SELECT itemId,qty FROM player_items').map(Object.values), [['insure', 1]]);
    assert.deepEqual(db.all('SELECT effectType FROM active_effects ORDER BY effectType').map(r=>r.effectType), ['CONE','SHIELD_CD']);
    assert.equal(db.get('SELECT untilAt FROM lot_cooldowns').untilAt, time + 1000);
    assert.equal(db.get("SELECT value FROM meta WHERE key='economy43CutoverAt'").value, String(time));
  } finally { db.close(); }
});

test('v10 增补隐匿记录，重启保留配对与时间', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const old = openStore(dir);
  try {
    old.run('DROP TABLE report_hides');
    old.run('ALTER TABLE cars DROP COLUMN driftUntil');
    old.run('PRAGMA user_version = 10');
  } finally { old.close(); }
  for (let restart = 0; restart < 2; restart++) {
    const db = openStore(dir);
    try {
      assert.equal(db.get("SELECT driftUntil FROM cars WHERE id = 'car_a'").driftUntil, 0);
      if (!restart) db.run("INSERT INTO report_hides VALUES ('park', 'p_c', 'p_a', ?, ?)", time, time + 3600000);
      assert.equal(db.get("SELECT hiddenUntil FROM report_hides WHERE reporterId = 'p_c' AND ownerId = 'p_a'").hiddenUntil, time + 3600000);
    } finally { db.close(); }
  }
});

test('v10 存档平滑迁移到 v13：新增 wxOpenid、绑定码表与提醒开关，数据无损', t => {
  const { dir } = fixture(t);
  const { DatabaseSync } = require('node:sqlite');
  const v10 = new DatabaseSync(path.join(dir, 'park.sqlite'));
  v10.exec(`CREATE TABLE players (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, parkName TEXT NOT NULL DEFAULT '',
    coins INTEGER NOT NULL, status TEXT NOT NULL, createdAt INTEGER NOT NULL,
    lastLoginAt INTEGER NOT NULL, nicknameChangedAt INTEGER NOT NULL DEFAULT 0,
    pinHash TEXT, pinFailCount INTEGER NOT NULL DEFAULT 0, pinLockUntil INTEGER NOT NULL DEFAULT 0,
    lastSeenAt INTEGER NOT NULL DEFAULT 0, unlockedModels TEXT NOT NULL DEFAULT '',
    maxActiveCars INTEGER NOT NULL DEFAULT 2, dailyTicketCount INTEGER NOT NULL DEFAULT 0,
    dailyTicketDay TEXT NOT NULL DEFAULT '', pinSalt TEXT NOT NULL DEFAULT '',
    usernameChanged INTEGER NOT NULL DEFAULT 0, pokedexClaimed TEXT NOT NULL DEFAULT ''
  ) STRICT`);
  v10.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
  v10.exec(`CREATE TABLE cars (
    id TEXT PRIMARY KEY, playerId TEXT NOT NULL, modelId TEXT NOT NULL, parkedSlotId TEXT,
    parkedAt INTEGER NOT NULL DEFAULT 0, lastSettleAt INTEGER NOT NULL DEFAULT 0,
    settledMinutes INTEGER NOT NULL DEFAULT 0, accruedCoin INTEGER NOT NULL DEFAULT 0,
    factor INTEGER NOT NULL DEFAULT 0, lastSlotId TEXT, lastParkAt INTEGER NOT NULL DEFAULT 0,
    createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL DEFAULT 0
  ) STRICT`);
  v10.exec(`CREATE TABLE player_items (
    playerId TEXT NOT NULL, itemId TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 0,
    lastPaidPrice INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(playerId, itemId)
  ) STRICT`);
  v10.exec(`CREATE TABLE parking_history (
    id TEXT PRIMARY KEY, playerId TEXT NOT NULL, createdAt INTEGER NOT NULL
  ) STRICT`);
  v10.exec(`CREATE TABLE reports (
    id TEXT PRIMARY KEY, reporterId TEXT NOT NULL, carOwnerId TEXT NOT NULL, hostId TEXT NOT NULL,
    slotId TEXT, createdAt INTEGER NOT NULL, fineAmount INTEGER NOT NULL DEFAULT 0,
    poolCredit INTEGER NOT NULL DEFAULT 0
  ) STRICT`);
  v10.exec("INSERT INTO players (id, username, coins, status, createdAt, lastLoginAt) VALUES ('p_x', '老玩家', 777, 'active', 1, 1)");
  v10.exec('PRAGMA user_version = 10');
  v10.close();

  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    assert.equal(db.get("SELECT coins FROM players WHERE id = 'p_x'").coins, 777);
    assert.equal(db.get("SELECT username FROM players WHERE id = 'p_x'").username, '老玩家');
    assert.equal(db.get("SELECT wxOpenid FROM players WHERE id = 'p_x'").wxOpenid, '');
    assert.equal(db.get("SELECT wxNotifyOff FROM players WHERE id = 'p_x'").wxNotifyOff, '');
    assert.equal(db.get("SELECT economyIndex, economyIndexDay FROM players WHERE id = 'p_x'").economyIndex, 0);
    assert.equal(db.get("SELECT economyIndex, economyIndexDay FROM players WHERE id = 'p_x'").economyIndexDay, '');
    assert.equal(db.all('SELECT 1 FROM wx_bind_codes').length, 0);
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
    // 绑定码写入/过期清理可用
    db.run("INSERT INTO wx_bind_codes (code, playerId, createdAt, expiresAt) VALUES ('ABCD1234', 'p_x', 0, 9999999999999)");
    db.run("INSERT INTO wx_bind_codes (code, playerId, createdAt, expiresAt) VALUES ('EXPIRED1', 'p_x', 0, 1)");
    assert.equal(db.get("SELECT playerId FROM wx_bind_codes WHERE code = 'ABCD1234'").playerId, 'p_x');
    db.run('DELETE FROM wx_bind_codes WHERE expiresAt < ?', 2);
    assert.equal(db.all('SELECT 1 FROM wx_bind_codes').length, 1, '只清理过期码');
  } finally {
    db.close();
  }
});

test('v15 升级到 v16：无损新建 car_dispatches 表并支持派遣记录读写', t => {
  const { dir, save } = fixture(t);
  const time = Date.parse('2026-12-19T10:00:00+08:00');
  save(legacyData(time));
  const v15 = openStore(dir);
  let coinsBefore;
  try {
    v15.run("INSERT OR IGNORE INTO meta VALUES ('economy43CutoverAt', ?)", String(time));
    coinsBefore = v15.get("SELECT coins FROM players WHERE id = 'p_a'").coins;
    v15.run('DROP TABLE car_dispatches');
    v15.run('PRAGMA user_version = 15');
  } finally { v15.close(); }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    assert.equal(upgraded.get("SELECT coins FROM players WHERE id = 'p_a'").coins, coinsBefore);
    upgraded.run(
      "INSERT INTO car_dispatches (id, playerId, carId, missionId, dayKey, status, startedAt, endsAt) VALUES ('d1', 'p_a', 'car_a', 'freight', '2026-12-19', 'ACTIVE', ?, ?)",
      time, time + 7200000
    );
    const row = upgraded.get("SELECT status, missionId FROM car_dispatches WHERE id = 'd1'");
    assert.deepEqual({ ...row }, { status: 'ACTIVE', missionId: 'freight' });
  } finally { upgraded.close(); }
});

test('v16 升级到 v17：无损新增 effectivePrice、driftCount 与 specialUnlocked 字段', t => {
  const { dir, save } = fixture(t);
  const time = Date.parse('2026-12-19T12:00:00+08:00');
  save(legacyData(time));
  const v16 = openStore(dir);
  try {
    v16.run("INSERT OR IGNORE INTO meta VALUES ('economy43CutoverAt', ?)", String(time));
    v16.run('ALTER TABLE cars DROP COLUMN effectivePrice');
    v16.run('ALTER TABLE cars DROP COLUMN driftCount');
    v16.run('ALTER TABLE players DROP COLUMN specialUnlocked');
    v16.run('PRAGMA user_version = 16');
  } finally { v16.close(); }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const car = upgraded.get("SELECT effectivePrice, driftCount FROM cars WHERE id = 'car_a'");
    assert.deepEqual({ ...car }, { effectivePrice: 0, driftCount: 0 });
    const p = upgraded.get("SELECT specialUnlocked FROM players WHERE id = 'p_a'");
    assert.equal(p.specialUnlocked, '');
  } finally { upgraded.close(); }
});


test('v17 升级到 v18：无损新增护航、代驾模式、实扣罚金、互动表与友善车场表', t => {
  const { dir, save } = fixture(t);
  const time = Date.parse('2026-12-19T12:00:00+08:00');
  save(legacyData(time));
  const v17 = openStore(dir);
  try {
    v17.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES ('r_old', 'p_a', 'p_b', 'p_a', 'slot_a', ?, 2400, 2400)", time);
    v17.run('DROP TABLE IF EXISTS feed_reactions');
    v17.run('DROP TABLE IF EXISTS friendly_lot_days');
    v17.run('ALTER TABLE reports DROP COLUMN actualFine');
    v17.run('ALTER TABLE cars DROP COLUMN valetMode');
    v17.run('ALTER TABLE cars DROP COLUMN valetFree');
    v17.run('ALTER TABLE players DROP COLUMN escortDiscountLeft');
    v17.run('ALTER TABLE players DROP COLUMN escortExpiresAt');
    v17.run('ALTER TABLE players DROP COLUMN escortCooldownUntil');
    v17.run('ALTER TABLE players DROP COLUMN valetVoucherExpiresAt');
    v17.run('ALTER TABLE players DROP COLUMN friendlyRewardDay');
    v17.run('ALTER TABLE players DROP COLUMN friendlyBadgeUntil');
    v17.run('PRAGMA user_version = 17');
  } finally { v17.close(); }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    assert.equal(upgraded.get("SELECT actualFine FROM reports WHERE id = 'r_old'").actualFine, 2400);
    const car = upgraded.get("SELECT valetMode, valetFree FROM cars WHERE id = 'car_a'");
    assert.deepEqual({ ...car }, { valetMode: 'return', valetFree: 0 });
    const p = upgraded.get("SELECT escortDiscountLeft, valetVoucherExpiresAt, friendlyRewardDay FROM players WHERE id = 'p_a'");
    assert.deepEqual({ ...p }, { escortDiscountLeft: 0, valetVoucherExpiresAt: 0, friendlyRewardDay: '' });
    assert.ok(upgraded.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feed_reactions'"));
    assert.ok(upgraded.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'friendly_lot_days'"));
  } finally { upgraded.close(); }
});

test('v18 升级到 v19：无损新增 lastActionAt 字段并按历史活动时间回填', t => {
  const { dir, save } = fixture(t);
  const time = Date.parse('2026-12-20T12:00:00+08:00');
  save(legacyData(time));
  const v18 = openStore(dir);
  try {
    v18.run("INSERT OR IGNORE INTO meta VALUES ('economy43CutoverAt', ?)", String(time));
    v18.run("UPDATE players SET createdAt = ?, lastLoginAt = ?, lastSeenAt = ? WHERE id = 'p_a'",
      time - 72 * 3600000, time - 48 * 3600000, time - 48 * 3600000);
    v18.run("UPDATE ledger SET createdAt = ? WHERE playerId = 'p_a'", time - 2 * 3600000);
    v18.run('ALTER TABLE players DROP COLUMN lastActionAt');
    v18.run('PRAGMA user_version = 18');
  } finally { v18.close(); }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const a = upgraded.get("SELECT lastActionAt FROM players WHERE id = 'p_a'");
    const b = upgraded.get("SELECT lastActionAt FROM players WHERE id = 'p_b'");
    assert.equal(a.lastActionAt, time - 2 * 3600000);
    assert.equal(b.lastActionAt, time);
  } finally { upgraded.close(); }
});

test('v19 升级到 v20：无损新增早报失误档位字段、分红贡献扣减表与市政金库表', t => {
  const { dir, save } = fixture(t);
  const time = Date.parse('2026-12-23T12:00:00+08:00');
  save(legacyData(time));
  const v19 = openStore(dir);
  try {
    v19.run('DROP TABLE IF EXISTS report_credit_penalties');
    v19.run('DROP TABLE IF EXISTS municipal_treasury');
    v19.run('ALTER TABLE players DROP COLUMN reportFailDay');
    v19.run('ALTER TABLE players DROP COLUMN reportFailCount');
    v19.run('PRAGMA user_version = 19');
  } finally { v19.close(); }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const p = upgraded.get("SELECT reportFailDay, reportFailCount FROM players WHERE id = 'p_a'");
    assert.deepEqual({ ...p }, { reportFailDay: '', reportFailCount: 0 });
    assert.ok(upgraded.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'report_credit_penalties'"));
    assert.ok(upgraded.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'municipal_treasury'"));
  } finally { upgraded.close(); }
});

test('v20 升级到 v21：无损新增金牌代驾折扣、举报冷却清零时间与副业幸运符标记字段', t => {
  const { dir, save } = fixture(t);
  const time = Date.parse('2026-12-23T15:00:00+08:00');
  save(legacyData(time));
  const v20 = openStore(dir);
  try {
    v20.run('ALTER TABLE cars DROP COLUMN valetDiscount');
    v20.run('ALTER TABLE players DROP COLUMN reportCdClearedAt');
    v20.run('ALTER TABLE car_dispatches DROP COLUMN luckBoost');
    v20.run('PRAGMA user_version = 20');
  } finally { v20.close(); }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    const car = upgraded.get("SELECT valetDiscount FROM cars WHERE id = 'car_a'");
    const player = upgraded.get("SELECT reportCdClearedAt FROM players WHERE id = 'p_a'");
    const dspCols = upgraded.all('PRAGMA table_info(car_dispatches)').map(c => c.name);
    assert.equal(car.valetDiscount, 0);
    assert.equal(player.reportCdClearedAt, 0);
    assert.ok(dspCols.includes('luckBoost'));
  } finally { upgraded.close(); }
});

test('v21 升级到 v22：新增 cars.source 回填礼包车，并为今日因圣诞雪橇导致派遣误折现的玩家补发 8h 特殊车', t => {
  const { dir, save } = fixture(t);
  const giftTime = Date.parse('2026-12-24T09:00:00+08:00');
  const nowTime = Date.parse('2026-12-24T18:00:00+08:00');
  t.mock.method(Date, 'now', () => nowTime);
  save(legacyData(giftTime - 24 * 3600_000));
  const v21 = openStore(dir);
  try {
    v21.run("INSERT OR IGNORE INTO meta VALUES ('economy43CutoverAt', ?)", String(giftTime - 24 * 3600_000));
    // 玩家 p_a：领了圣诞礼包（12h 雪橇）后，派遣抽到特殊车被误折现 -> 应补发 1 辆 8h 特殊限定车
    v21.run("INSERT INTO meta (key, value) VALUES ('eventGift:xmas_2026:p_a', ?)", String(giftTime));
    v21.run(`INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice)
      VALUES ('car_xmas_a', 'p_a', 'sp_xmas', ?, ?, 80000)`, giftTime, giftTime + 12 * 3600_000);
    v21.run(`INSERT INTO car_dispatches (id, playerId, carId, missionId, dayKey, status, startedAt, endsAt, claimedAt, rewardCoins, rewardSummary)
      VALUES ('dsp_a1', 'p_a', 'car_a', 'xmas_delivery', '2026-12-24', 'CLAIMED', ?, ?, ?, 6000, ?)`,
      giftTime - 2 * 3600_000, giftTime + 2 * 3600_000, giftTime + 2 * 3600_000,
      '保底酬劳 +3,200 金币 · 限定体验券（当前已有体验车，自动折现 +2,800 金币）');
    // 同一玩家如果当日有多次误折现，只补发 1 辆
    v21.run(`INSERT INTO car_dispatches (id, playerId, carId, missionId, dayKey, status, startedAt, endsAt, claimedAt, rewardCoins, rewardSummary)
      VALUES ('dsp_a2', 'p_a', 'car_a', 'freight', '2026-12-24', 'CLAIMED', ?, ?, ?, 4000, ?)`,
      giftTime + 3 * 3600_000, giftTime + 5 * 3600_000, giftTime + 5 * 3600_000,
      '保底酬劳 +1,600 金币 · 限定体验券（当前已有体验车，自动折现 +2,400 金币）');

    // 玩家 p_b：领了圣诞礼包，但在误折现前 1 小时已经通过派遣喜提了一辆 8h 特殊车 -> 属于正常去重，不应补发
    v21.run("INSERT INTO meta (key, value) VALUES ('eventGift:xmas_2026:p_b', ?)", String(giftTime));
    v21.run(`INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice)
      VALUES ('car_xmas_b', 'p_b', 'sp_xmas', ?, ?, 115000)`, giftTime, giftTime + 12 * 3600_000);
    v21.run(`INSERT INTO car_dispatches (id, playerId, carId, missionId, dayKey, status, startedAt, endsAt, claimedAt, rewardCoins, rewardSummary)
      VALUES ('dsp_b1', 'p_b', 'car_b', 'freight', '2026-12-24', 'CLAIMED', ?, ?, ?, 2000, ?)`,
      giftTime - 3 * 3600_000, giftTime - 1 * 3600_000, giftTime - 1 * 3600_000,
      '保底酬劳 +2,000 金币 · 喜提 8 小时特殊限定车 🌀「秋名山五菱·漂移版」');
    v21.run(`INSERT INTO car_dispatches (id, playerId, carId, missionId, dayKey, status, startedAt, endsAt, claimedAt, rewardCoins, rewardSummary)
      VALUES ('dsp_b2', 'p_b', 'car_b', 'night_ride', '2026-12-24', 'CLAIMED', ?, ?, ?, 5000, ?)`,
      giftTime - 2 * 3600_000, giftTime + 2 * 3600_000, giftTime + 2 * 3600_000,
      '保底酬劳 +3,000 金币 · 限定体验券（当前已有体验车，自动折现 +2,000 金币）');

    v21.run("DELETE FROM meta WHERE key = 'xmas2026DispatchCompensatedAt'");
    v21.run('ALTER TABLE cars DROP COLUMN source');
    v21.run('PRAGMA user_version = 21');
  } finally { v21.close(); }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 29);
    // 1. 圣诞雪橇车已回填 source = 'event_gift'
    assert.equal(upgraded.get("SELECT source FROM cars WHERE id = 'car_xmas_a'").source, 'event_gift');
    assert.equal(upgraded.get("SELECT source FROM cars WHERE id = 'car_xmas_b'").source, 'event_gift');
    assert.equal(upgraded.get("SELECT source FROM cars WHERE id = 'car_a'").source, '');

    // 2. p_a 获得 1 辆补发的 8h 特殊限定车（sp01~sp06），且写入 specialUnlocked 与 feed
    const compCarsA = upgraded.all("SELECT * FROM cars WHERE playerId = 'p_a' AND source = 'dispatch'");
    assert.equal(compCarsA.length, 1);
    assert.match(compCarsA[0].modelId, /^sp0[1-6]$/);
    assert.equal(compCarsA[0].expiresAt, nowTime + 8 * 3600_000);
    assert.ok(compCarsA[0].effectivePrice >= 69800);
    const unlockedA = upgraded.get("SELECT specialUnlocked FROM players WHERE id = 'p_a'").specialUnlocked;
    assert.ok(unlockedA.split(',').includes(compCarsA[0].modelId));
    const feedA = upgraded.all("SELECT text FROM feed WHERE actorId = 'p_a' AND type = 'DISPATCH_BONUS'");
    assert.equal(feedA.length, 1);
    assert.match(feedA[0].text, /系统补发/);

    // 3. p_b 未被误补发
    const compCarsB = upgraded.all("SELECT * FROM cars WHERE playerId = 'p_b' AND source = 'dispatch'");
    assert.equal(compCarsB.length, 0);

    // 4. 审计日志已记录在 meta 中
    const metaRec = JSON.parse(upgraded.get("SELECT value FROM meta WHERE key = 'xmas2026DispatchCompensatedAt'").value);
    assert.equal(metaRec.compensated.length, 1);
    assert.equal(metaRec.compensated[0].playerId, 'p_a');
  } finally { upgraded.close(); }

  // 再次打开库不重复补发
  const reopened = openStore(dir);
  try {
    assert.equal(reopened.all("SELECT * FROM cars WHERE playerId = 'p_a' AND source = 'dispatch'").length, 1);
  } finally { reopened.close(); }
});

test('v22 升级到 v23：补建高频索引、启用 WAL、支持嵌套 SAVEPOINT 事务与 onAfterCommit 钩子', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v23-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v22 = openStore(dir);
  try {
    v22.run('DROP INDEX IF EXISTS cars_expires');
    v22.run('DROP INDEX IF EXISTS cars_valet');
    v22.run('DROP INDEX IF EXISTS active_effects_scope_type_exp');
    v22.run('DROP INDEX IF EXISTS car_dispatches_player_status');
    v22.run('DROP INDEX IF EXISTS report_credit_penalties_created');
    v22.run('DROP INDEX IF EXISTS ledger_type_created');
    v22.run('DROP INDEX IF EXISTS item_returns_player_claimed');
    v22.run('PRAGMA user_version = 22');
  } finally { v22.close(); }

  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    assert.equal(String(db.get('PRAGMA journal_mode').journal_mode).toLowerCase(), 'wal');
    const idxNames = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'index'").map(r => r.name));
    for (const idx of [
      'cars_expires', 'cars_valet', 'active_effects_scope_type_exp',
      'car_dispatches_player_status', 'report_credit_penalties_created',
      'ledger_type_created', 'item_returns_player_claimed'
    ]) {
      assert.ok(idxNames.has(idx), '缺少索引 ' + idx);
    }

    // 嵌套 SAVEPOINT 事务：内层成功提交 + 内层失败仅回滚 savepoint
    const committedHooks = [];
    db.transaction(() => {
      db.run("INSERT OR REPLACE INTO meta VALUES ('outer_k', '1')");
      db.onAfterCommit(() => committedHooks.push('outer'));
      db.transaction(() => {
        db.run("INSERT OR REPLACE INTO meta VALUES ('inner_ok', '1')");
      });
      assert.throws(() => {
        db.transaction(() => {
          db.run("INSERT OR REPLACE INTO meta VALUES ('inner_fail', '1')");
          throw new Error('inner-abort');
        });
      }, /inner-abort/);
    });
    assert.equal(db.get("SELECT value FROM meta WHERE key = 'outer_k'")?.value, '1');
    assert.equal(db.get("SELECT value FROM meta WHERE key = 'inner_ok'")?.value, '1');
    assert.equal(db.get("SELECT value FROM meta WHERE key = 'inner_fail'"), undefined);
    assert.deepEqual(committedHooks, ['outer']);

    // 外层回滚时 onAfterCommit 不触发
    const rolledBackHooks = [];
    assert.throws(() => {
      db.transaction(() => {
        db.run("INSERT OR REPLACE INTO meta VALUES ('outer_fail', '1')");
        db.onAfterCommit(() => rolledBackHooks.push('should-not-run'));
        throw new Error('outer-abort');
      });
    }, /outer-abort/);
    assert.equal(db.get("SELECT value FROM meta WHERE key = 'outer_fail'"), undefined);
    assert.deepEqual(rolledBackHooks, []);
  } finally { db.close(); }
});

test('v23 升级到 v24：无损补建 event_vouchers 表与索引', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v24-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v23 = openStore(dir);
  try {
    v23.run('DROP TABLE IF EXISTS event_vouchers');
    v23.run('PRAGMA user_version = 23');
  } finally { v23.close(); }

  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    const tbl = db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'event_vouchers'");
    assert.ok(tbl, '缺少 event_vouchers 表');
    const idx = db.get("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'event_vouchers_player_event'");
    assert.ok(idx, '缺少 event_vouchers_player_event 索引');
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
  } finally { db.close(); }
});

test('v24 升级到 v25：无损补建 security_events 安全审计表与索引', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v25-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v24 = openStore(dir);
  try {
    v24.run('DROP TABLE IF EXISTS security_events');
    v24.run('PRAGMA user_version = 24');
  } finally { v24.close(); }

  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    const tbl = db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'security_events'");
    assert.ok(tbl, '缺少 security_events 表');
    const idx1 = db.get("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'security_events_created'");
    const idx2 = db.get("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'security_events_player'");
    assert.ok(idx1 && idx2, '缺少 security_events 索引');
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
  } finally { db.close(); }
});

test('v25 升级到 v26：无损新增 players.reportLuckBps 字段并兼容升级检查', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v26-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v25 = openStore(dir);
  try {
    v25.run('ALTER TABLE players DROP COLUMN reportLuckBps');
    v25.run('PRAGMA user_version = 25');
  } finally { v25.close(); }

  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    const cols = db.all('PRAGMA table_info(players)').map(c => c.name);
    assert.ok(cols.includes('reportLuckBps'), '缺少 players.reportLuckBps 字段');
    const secTbl = db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'security_events'");
    assert.ok(secTbl, 'security_events 表应保留');
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
    db.run("INSERT INTO players (id, username, coins, status, createdAt, lastLoginAt) VALUES ('p_v26', 'v26user', 0, 'active', 1, 1)");
    assert.equal(db.get("SELECT reportLuckBps FROM players WHERE id = 'p_v26'").reportLuckBps, 0);
  } finally { db.close(); }
});

test('v26 升级到 v27：新建贴条对账表并按有效留存停车记录回填（跳过已删号残留），重启不重复累加', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v27-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const time = Date.now();
  const v26 = openStore(dir);
  try {
    // 开到最新版后降回 v26，并删掉新表模拟老库；贴条历史照旧写全（含应被排除的 0 元、被举报离场及已删号残留 ID）
    v26.run('DROP TABLE IF EXISTS ticket_pairs');
    for (const id of ['p_x', 'p_y']) {
      v26.run(`INSERT INTO players (id, username, coins, status, createdAt, lastLoginAt) VALUES (?, ?, 100, 'active', ?, ?)`, id, '友' + id, time, time);
    }
    const historyRow = (id, hostId, visitorId, fineAmount, exitReason, leftAt) => v26.run(
      `INSERT INTO parking_history (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
       VALUES (?, ?, 'slot-x', 1, ?, '访客', 'car-x', 'm01', ?, ?, 60, 500, ?, ?)`,
      id, hostId, visitorId, leftAt - 3600000, leftAt, fineAmount, exitReason
    );
    historyRow('h1', 'p_x', 'p_y', 4500, 'ticket', time - 7200000);
    historyRow('h2', 'p_x', 'p_y', 800, 'ticket', time - 3600000);
    historyRow('h3', 'p_x', 'p_y', 0, 'ticket', time - 1800000); // 0 元贴条不产生纠纷
    historyRow('h4', 'p_y', 'p_x', 9200, 'ticket', time - 900000);
    historyRow('h5', 'p_x', 'p_y', 6600, 'report', time - 600000); // 举报离场不属于贴条
    historyRow('h6', 'p_x', 'p_deleted', 5500, 'ticket', time - 300000); // 已删号残留访客应被跳过避免外键失败
    v26.run('PRAGMA user_version = 26');
  } finally { v26.close(); }

  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    const rows = db.all('SELECT hostId, visitorId, tickets, fineTotal, lastAt FROM ticket_pairs ORDER BY hostId, visitorId')
      .map(r => ({ ...r })); // node:sqlite 行对象非普通原型，摊开后再深比较
    assert.deepEqual(rows, [
      { hostId: 'p_x', visitorId: 'p_y', tickets: 2, fineTotal: 5300, lastAt: time - 3600000 },
      { hostId: 'p_y', visitorId: 'p_x', tickets: 1, fineTotal: 9200, lastAt: time - 900000 }
    ]);
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
  } finally { db.close(); }

  // 重启不再回填：累计值原样保留
  const reopened = openStore(dir);
  try {
    assert.equal(reopened.get("SELECT tickets FROM ticket_pairs WHERE hostId = 'p_x'").tickets, 2);
    assert.equal(reopened.get("SELECT fineTotal FROM ticket_pairs WHERE hostId = 'p_y'").fineTotal, 9200);
  } finally { reopened.close(); }
});

test('v27 升级到 v28：按当日停放历史与失败流水时间线回溯 reportLuckBps，跳过昨日、随手拍与白天大肥鱼且重启不重复执行', t => {
  const now = Date.parse('2026-12-31T14:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v28-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v27 = openStore(dir);
  try {
    v27.run("DELETE FROM meta WHERE key = 'reportPrdTodayBackfilledAt'");
    for (const id of ['p_lucky', 'p_unlucky', 'p_neutral', 'p_host', 'p_owner']) {
      v27.run('INSERT INTO players (id, username, coins, status, createdAt, lastLoginAt) VALUES (?, ?, 10000, \'active\', ?, ?)', id, '友' + id, now, now);
    }
    v27.run('INSERT INTO slots (id, playerId, "index", lastTicketAt) VALUES (\'slot_h0\', \'p_host\', 0, 0)');
    // p_unlucky 失败目标：停在 1 号旺位、仍在停的均衡车 m01（停满 4.5h = 270m）
    v27.run(`INSERT INTO cars (id, playerId, modelId, parkedSlotId, parkedAt, lastSettleAt, settledMinutes, accruedCoin, factor, createdAt)
      VALUES ('car_bal', 'p_owner', 'm01', 'slot_h0', ?, ?, 270, 5000, 10000, ?)`,
    now - 270 * 60000, now - 60000, now - 270 * 60000);

    // 1) p_lucky：今日 3 次 3h 激进车（m02 为 A 型）早报成功 -> 每次 -1700，封顶 -2000
    //    （先用 m02 确认车型 style === 'A'）
    const { MODELS } = require('../runtime/server/catalog');
    const aggModel = MODELS.find(m => m.style === 'A');
    const balModel = MODELS.find(m => m.id === 'm01');
    assert.ok(aggModel && balModel);
    for (let i = 0; i < 3; i++) {
      const leftAt = now - (3 - i) * 3600000;
      const parkedAt = leftAt - 180 * 60000;
      v27.run(`INSERT INTO parking_history (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
        VALUES (?, 'p_host', 'slot_h0', 0, 'p_owner', '车主', 'car_agg', ?, ?, ?, 180, 5000, 2000, 'report')`,
      'ph_l' + i, aggModel.id, parkedAt, leftAt);
      v27.run(`INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine)
        VALUES (?, 'p_lucky', 'p_owner', 'p_host', 'slot_h0', ?, 2000, 0, 2000)`,
      'r_l' + i, leftAt);
    }

    // 2) p_unlucky：今日 1 次 m01 4.5h 早报失败（记录在 ledger REPORT_FAILURE，ref = car_bal）
    v27.run(`INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname)
      VALUES ('lf_u1', 'p_unlucky', 'REPORT_FAILURE', -500, 'car_bal', ?, '友p_owner')`, now);

    // 3) p_neutral：昨日早报成功 + 今日白天大肥鱼成功 + 今日随手拍(rb_)成功 -> 应保持 0
    const yLeft = now - 24 * 3600000;
    v27.run(`INSERT INTO parking_history (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
      VALUES ('ph_y', 'p_host', 'slot_h0', 0, 'p_owner', '车主', 'car_y', 'm01', ?, ?, 180, 5000, 2000, 'report')`, yLeft - 180 * 60000, yLeft);
    v27.run(`INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine)
      VALUES ('r_y', 'p_neutral', 'p_owner', 'p_host', 'slot_h0', ?, 2000, 0, 2000)`, yLeft);

    const bigLeft = now - 2 * 3600000;
    v27.run(`INSERT INTO parking_history (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
      VALUES ('ph_big', 'p_host', 'slot_h0', 0, 'p_owner', '车主', 'car_big', 'm01', ?, ?, 360, 8000, 4000, 'report')`, bigLeft - 360 * 60000, bigLeft);
    v27.run(`INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine)
      VALUES ('r_big', 'p_neutral', 'p_owner', 'p_host', 'slot_h0', ?, 4000, 4800, 4000)`, bigLeft);

    const rbLeft = now - 3600000;
    v27.run(`INSERT INTO parking_history (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
      VALUES ('ph_rb', 'p_host', 'slot_h0', 0, 'p_owner', '车主', 'car_rb', 'm01', ?, ?, 180, 5000, 2000, 'report')`, rbLeft - 180 * 60000, rbLeft);
    v27.run(`INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine)
      VALUES ('rb_n', 'p_neutral', 'p_owner', 'p_host', 'slot_h0', ?, 2000, 0, 2000)`, rbLeft);

    v27.run('PRAGMA user_version = 27');
  } finally { v27.close(); }

  const db = openStore(dir);
  let unluckyLuck = 0;
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    assert.equal(db.get("SELECT reportLuckBps FROM players WHERE id = 'p_lucky'").reportLuckBps, -2000);
    unluckyLuck = db.get("SELECT reportLuckBps FROM players WHERE id = 'p_unlucky'").reportLuckBps;
    const { enforcementQuote, nextReportLuckBps, nightReportProfile } = require('../runtime/shared/economy');
    const { MODELS } = require('../runtime/server/catalog');
    const bal = MODELS.find(m => m.id === 'm01');
    const q = enforcementQuote({ ...bal, parkedMs: 270 * 60000, boostBps: 10000, isPrime: true, nightProfile: nightReportProfile(now) }).report;
    assert.equal(unluckyLuck, nextReportLuckBps(0, q.successRate, false));
    assert.ok(unluckyLuck > 0);
    assert.equal(db.get("SELECT reportLuckBps FROM players WHERE id = 'p_neutral'").reportLuckBps, 0);
    assert.ok(db.get("SELECT value FROM meta WHERE key = 'reportPrdTodayBackfilledAt'"));
  } finally { db.close(); }

  // 重启不重复回溯
  const reopened = openStore(dir);
  try {
    assert.equal(reopened.get("SELECT reportLuckBps FROM players WHERE id = 'p_lucky'").reportLuckBps, -2000);
    assert.equal(reopened.get("SELECT reportLuckBps FROM players WHERE id = 'p_unlucky'").reportLuckBps, unluckyLuck);
  } finally { reopened.close(); }
});

test('v28 升级到 v29：从留存流水补齐已滚出停车记录的早期贴条对账与 reports.actualFine，且不重复累加', t => {
  const now = Date.parse('2026-12-31T15:00:00+08:00');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v29-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v28 = openStore(dir);
  try {
    v28.run("INSERT INTO players (id, username, coins, status, createdAt, lastLoginAt) VALUES ('p_h', '宿敌主', 10000, 'active', ?, ?)", now, now);
    v28.run("INSERT INTO players (id, username, coins, status, createdAt, lastLoginAt) VALUES ('p_v', '受害者', 10000, 'active', ?, ?)", now, now);
    const tSurvive = now - 3600000;
    const tOld = now - 7 * 86400000;
    const tRep = now - 5 * 86400000;

    // 1) 一笔仍在 parking_history 与 ticket_pairs 中的贴条（4500）
    v28.run(`INSERT INTO parking_history (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
      VALUES ('ph_s', 'p_h', 'slot-h', 0, 'p_v', '受害者', 'car-v', 'm01', ?, ?, 60, 500, 4500, 'ticket')`, tSurvive - 3600000, tSurvive);
    v28.run("INSERT INTO ticket_pairs (hostId, visitorId, tickets, fineTotal, lastAt) VALUES ('p_h', 'p_v', 1, 4500, ?)", tSurvive);
    v28.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname) VALUES ('l_s', 'p_v', 'TICKET_FINE', -4500, 'car-v', ?, '宿敌主')", tSurvive);

    // 2) 一笔已滚出 parking_history 但仍在 ledger 中的早期贴条（3200）
    v28.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname) VALUES ('l_old', 'p_v', 'TICKET_FINE', -3200, 'car-v', ?, '宿敌主')", tOld);

    // 3) 一笔早期 reports.actualFine（1500，等于 fineAmount 基数）小于 ledger REPORT_FINE（2200）
    v28.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine) VALUES ('r_old', 'p_h', 'p_v', 'slot-h', 's0', ?, 1500, 0, 1500)", tRep);
    v28.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname) VALUES ('l_r', 'p_v', 'REPORT_FINE', -2200, 'car-v', ?, '宿敌主')", tRep);

    v28.run('PRAGMA user_version = 28');
  } finally { v28.close(); }

  const db = openStore(dir);
  try {
    assert.equal(db.get('PRAGMA user_version').user_version, 29);
    const pair = { ...db.get("SELECT tickets, fineTotal, lastAt FROM ticket_pairs WHERE hostId = 'p_h' AND visitorId = 'p_v'") };
    assert.deepEqual(pair, { tickets: 2, fineTotal: 7700, lastAt: now - 3600000 });
    assert.equal(db.get("SELECT actualFine FROM reports WHERE id = 'r_old'").actualFine, 2200);
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
  } finally { db.close(); }

  // 重启不重复补算
  const reopened = openStore(dir);
  try {
    assert.equal(reopened.get("SELECT tickets FROM ticket_pairs WHERE hostId = 'p_h' AND visitorId = 'p_v'").tickets, 2);
    assert.equal(reopened.get("SELECT fineTotal FROM ticket_pairs WHERE hostId = 'p_h' AND visitorId = 'p_v'").fineTotal, 7700);
  } finally { reopened.close(); }
});
