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
    assert.equal(a.factor, 290);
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

test('旧 SQLite 流水保留原金额，来源从升级后开始记录，并自动升级至 v5', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    previous.run('ALTER TABLE ledger DROP COLUMN counterpartyNickname');
    previous.run('ALTER TABLE players DROP COLUMN lastSeenAt');
    previous.run('ALTER TABLE players DROP COLUMN unlockedModels');
    previous.run('DROP TABLE feed');
    previous.run('PRAGMA user_version = 3');
  } finally {
    previous.close();
  }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 5);
    const entry = upgraded.get("SELECT amount, ref, counterpartyNickname FROM ledger WHERE id = 'l_a'");
    assert.equal(entry.amount, 58);
    assert.equal(entry.ref, 'car_a');
    assert.equal(entry.counterpartyNickname, null);
    const playerA = upgraded.get("SELECT lastSeenAt, lastLoginAt, unlockedModels FROM players WHERE id = 'p_a'");
    assert.equal(playerA.lastSeenAt, playerA.lastLoginAt);
    assert.equal(playerA.unlockedModels, 'm01');
    assert.equal(upgraded.all('SELECT id FROM feed').length, 0);
  } finally {
    upgraded.close();
  }
});

test('v4 升级到 v5 时保留历史购车与现存车型的图鉴记录并回填 lastSeenAt', t => {
  const { dir, time, save } = fixture(t);
  save(legacyData(time));
  const previous = openStore(dir);
  try {
    previous.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt) VALUES ('l_buy', 'p_a', 'BUY_CAR', -69800, 'm02', ?)", time);
    previous.run('ALTER TABLE players DROP COLUMN lastSeenAt');
    previous.run('ALTER TABLE players DROP COLUMN unlockedModels');
    previous.run('DROP TABLE feed');
    previous.run('PRAGMA user_version = 4');
  } finally {
    previous.close();
  }

  const upgraded = openStore(dir);
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 5);
    const playerA = upgraded.get("SELECT lastSeenAt, lastLoginAt, unlockedModels FROM players WHERE id = 'p_a'");
    assert.equal(playerA.lastSeenAt, playerA.lastLoginAt);
    assert.deepEqual(playerA.unlockedModels.split(',').sort(), ['m01', 'm02']);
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
