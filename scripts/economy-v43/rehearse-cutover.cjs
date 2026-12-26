#!/usr/bin/env node
'use strict';

// v4.3 经济切换演练（#23）：基线 v10 库 → 热备份 → 固定时刻升级 → 逐项对账 → 失败回滚 → 旧版本恢复。
// 只使用临时目录，不接触 data/、backup/ 或生产服务。
// 运行：node scripts/economy-v43/rehearse-cutover.cjs [--report <path>]
// 依赖：npm run build 生成的 runtime/；基线 v10 的 storage.js 从 origin/main 读取。

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

const REPO = path.resolve(__dirname, '../..');
const DAY = 86400000;
const HOUR = 3600000;
const CUT = Date.parse('2026-11-02T12:00:00+08:00');
const V10_BASELINE = process.env.V10_BASELINE || 'bcabd7b';
const BEIJING = '+08:00';
const reportArg = process.argv.indexOf('--report');
const REPORT = reportArg > -1 ? path.resolve(process.argv[reportArg + 1])
  : path.join(REPO, 'docs/economy-v43/cutover-rehearsal.md');

const { openStore } = require('../../storage');
const { legacyParkingIncomeAt, modelOf } = require('../../runtime/server/catalog');
const { createCommunity } = require('../../runtime/server/community');
const { beijingDayStartMs, beijingWeekStartMs, localDayKey, localWeekKey } = require('../../runtime/server/vehicle-views');
const { REPORT_POOL_FLOOR } = require('../../runtime/server/rules');

// 当前程序会把库升到的最新版本：以 storage.js 新建库的结果为准，避免每次加迁移都要改本脚本。
const CURRENT_SCHEMA = (() => {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-schema-probe-'));
  const probe = openStore(probeDir);
  try {
    return probe.get('PRAGMA user_version').user_version;
  } finally {
    probe.close();
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
})();

const checks = [];
function check(label, actual, expected) {
  try {
    assert.deepEqual(actual, expected);
    checks.push({ label, expected, actual, pass: true });
  } catch (error) {
    checks.push({ label, expected, actual, pass: false });
    throw error;
  }
}
function summary() {
  const rows = checks.map(c =>
    `| ${c.label} | ${JSON.stringify(c.expected)} | ${JSON.stringify(c.actual)} | ${c.pass ? '✅' : '❌'} |`);
  return ['| 核对项 | 预期 | 实际 | 结果 |', '| --- | --- | --- | --- |', ...rows].join('\n');
}

function dayStart(offsetDays) {
  return Date.parse('2026-11-02T00:00:00' + BEIJING) + offsetDays * DAY;
}

function fixturePath(...parts) {
  return path.join(workDir, ...parts);
}

let workDir;

async function main() {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-cutover-rehearsal-'));
  const liveDir = fixturePath('live');
  const backupDir = fixturePath('backup');
  const failDir = fixturePath('fail');
  const restoreDir = fixturePath('restore');
  const v11CopyDir = fixturePath('v11-copy');
  const freshDir = fixturePath('fresh');
  const inflightDir = fixturePath('inflight');
  for (const dir of [backupDir, failDir, restoreDir, v11CopyDir, freshDir, inflightDir]) fs.mkdirSync(dir, { recursive: true });

  // 1. 基线 v10 程序与库
  const v10StoragePath = fixturePath('storage-v10.js');
  let v10Source;
  for (const ref of [V10_BASELINE, 'origin/main', 'main']) {
    try {
      v10Source = execFileSync('git', ['show', `${ref}:storage.js`], { cwd: REPO });
      break;
    } catch {}
  }
  if (!v10Source) throw new Error('找不到 v10 基线 storage.js；请设置 V10_BASELINE=<commit>');
  fs.writeFileSync(v10StoragePath, v10Source);
  const v10 = require(v10StoragePath);
  const v10db = v10.openStore(liveDir);
  seedV10(v10db, liveDir);
  v10db.close();

  // 2. 发布脚本同样使用的在线热备份
  const backupPath = path.join(backupDir, 'pre-deploy.sqlite');
  fs.closeSync(fs.openSync(backupPath, 'wx', 0o600));
  const source = new DatabaseSync(path.join(liveDir, 'park.sqlite'), { readOnly: true });
  try { await backup(source, backupPath); } finally { source.close(); }
  const backupCheck = new DatabaseSync(backupPath, { readOnly: true });
  try {
    check('备份完整性', backupCheck.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    check('备份版本', backupCheck.prepare('PRAGMA user_version').get().user_version, 10);
  } finally { backupCheck.close(); }

  const realNow = Date.now;
  Date.now = () => CUT;

  // 2b. 在途写事务：升级等待锁超时后整体失败；事务回滚后重试成功
  fs.copyFileSync(backupPath, path.join(inflightDir, 'park.sqlite'));
  const lockConn = new DatabaseSync(path.join(inflightDir, 'park.sqlite'));
  lockConn.exec('BEGIN IMMEDIATE');
  lockConn.prepare("UPDATE players SET coins = coins + 1 WHERE id='p_a'").run();
  const childCode = `require(${JSON.stringify(path.join(REPO, 'storage.js'))}).openStore(${JSON.stringify(inflightDir)})`;
  let blocked = false;
  try {
    execFileSync(process.execPath, ['-e', childCode], { cwd: REPO, stdio: 'pipe', timeout: 10000 });
  } catch {
    blocked = true;
  }
  check('在途写事务时升级被锁阻止', blocked, true);
  lockConn.exec('ROLLBACK');
  lockConn.close();
  const afterLock = openStore(inflightDir);
  try {
    check('在途事务回滚后升级成功', afterLock.get('PRAGMA user_version').user_version, CURRENT_SCHEMA);
    check('未提交写入不生效', afterLock.get("SELECT coins FROM players WHERE id='p_a'").coins, 16797);
  } finally { afterLock.close(); }

  // 3. 固定时刻执行真实升级事务
  let db;
  try {
    db = openStore(liveDir);
    verifyUpgrade(db, liveDir);
    verifyPool(db);
    db = verifyRestart(db, liveDir);
    db = verifyNewParking(db, liveDir);
  } finally {
    db?.close();
  }

  // 4. 失败回滚：升级事务整体回退，库仍是 v10
  fs.copyFileSync(backupPath, path.join(failDir, 'park.sqlite'));
  const failRaw = new DatabaseSync(path.join(failDir, 'park.sqlite'));
  const beforeCoins = failRaw.prepare("SELECT coins FROM players WHERE id='p_a'").get().coins;
  const beforeParked = failRaw.prepare("SELECT count(*) AS n FROM cars WHERE parkedSlotId IS NOT NULL").get().n;
  failRaw.exec("CREATE TRIGGER cutover_failure BEFORE INSERT ON meta WHEN NEW.key='economy43CutoverAt' BEGIN SELECT RAISE(ABORT, 'cutover failure'); END");
  failRaw.close();
  assert.throws(() => openStore(failDir), /cutover failure/);
  const failed = new DatabaseSync(path.join(failDir, 'park.sqlite'), { readOnly: true });
  try {
    check('回滚后版本', failed.prepare('PRAGMA user_version').get().user_version, 10);
    check('回滚后余额', failed.prepare("SELECT coins FROM players WHERE id='p_a'").get().coins, beforeCoins);
    check('回滚后在停车辆', failed.prepare('SELECT count(*) AS n FROM cars WHERE parkedSlotId IS NOT NULL').get().n, beforeParked);
    check('回滚后切换标记', failed.prepare("SELECT count(*) AS n FROM meta WHERE key='economy43CutoverAt'").get().n, 0);
  } finally { failed.close(); }
  const retryRaw = new DatabaseSync(path.join(failDir, 'park.sqlite'));
  retryRaw.exec('DROP TRIGGER cutover_failure');
  retryRaw.close();
  const retried = openStore(failDir);
  try { check('重试升级后版本', retried.get('PRAGMA user_version').user_version, CURRENT_SCHEMA); }
  finally { retried.close(); }

  // 5. 旧版本恢复：旧程序拒开 v11，恢复热备份后可正常打开
  fs.copyFileSync(path.join(liveDir, 'park.sqlite'), path.join(v11CopyDir, 'park.sqlite'));
  assert.throws(() => v10.openStore(v11CopyDir), /数据库版本比当前程序更新/);
  fs.copyFileSync(backupPath, path.join(restoreDir, 'park.sqlite'));
  const restored = v10.openStore(restoreDir);
  try {
    check('恢复库版本', restored.get('PRAGMA user_version').user_version, 10);
    check('恢复库余额', restored.get("SELECT coins FROM players WHERE id='p_a'").coins, beforeCoins);
    check('恢复库账号', { ...restored.get("SELECT username,pinHash,pinSalt FROM players WHERE id='p_a'") },
      { username: '甲', pinHash: 'hash-a', pinSalt: 'salt-a' });
    check('恢复库凭据', restored.get("SELECT token FROM sessions").token, 'legacy-session');
    check('恢复库管理口令', restored.get("SELECT value FROM meta WHERE key='adminPin'").value, '777777');
    check('恢复库在停车辆', restored.get("SELECT parkedSlotId FROM cars WHERE id='car_a'").parkedSlotId, 'slot_b0');
  } finally { restored.close(); }

  // 6. 新建库：不触发统一回库
  const fresh = openStore(freshDir);
  try {
    check('新建库版本', fresh.get('PRAGMA user_version').user_version, CURRENT_SCHEMA);
    check('新建库无切换标记', fresh.get("SELECT count(*) AS n FROM meta WHERE key='economy43CutoverAt'").n, 0);
    check('新建库无回库流水', fresh.get("SELECT count(*) AS n FROM ledger WHERE type='PARK_INCOME'").n, 0);
    check('新建库无待领补偿', fresh.get('SELECT count(*) AS n FROM item_returns').n, 0);
  } finally { fresh.close(); }

  Date.now = realNow;

  const passed = checks.every(c => c.pass);
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, renderReport(passed));
  console.log(`演练${passed ? '通过' : '失败'}：${checks.length} 项核对，${REPORT}`);
  if (!passed) process.exitCode = 1;
}

function seedV10(db, dir) {
  const t = CUT;
  const players = [
    ['p_a', '甲', 101, 'active', 'hash-a', 'salt-a'],
    ['p_b', '乙', 29, 'active', 'hash-b', 'salt-b'],
    ['p_c', '丙', 5000, 'active', 'hash-c', 'salt-c'],
    ['p_x', '停用', 0, 'banned', 'hash-x', 'salt-x']
  ];
  for (const [id, username, coins, status, pinHash, pinSalt] of players) {
    db.run(`INSERT INTO players(id,username,coins,status,createdAt,lastLoginAt,pinHash,pinSalt)
      VALUES(?,?,?,?,?,?,?,?)`, id, username, coins, status, t - DAY, t - HOUR, pinHash, pinSalt);
  }
  const slots = [
    ['slot_a0', 'p_a', 0], ['slot_a1', 'p_a', 1],
    ['slot_b0', 'p_b', 0], ['slot_b1', 'p_b', 1], ['slot_b2', 'p_b', 2],
    ['slot_c0', 'p_c', 0]
  ];
  for (const [id, playerId, index] of slots) db.run('INSERT INTO slots VALUES(?,?,?,0)', id, playerId, index);

  const cars = [
    { id: 'car_a', playerId: 'p_a', modelId: 'm04', slot: 'slot_b0', parkedAt: t - 240 * 60000,
      lastSettleAt: t - 90 * 60000, settled: 150, accrued: 10000, factor: 10000, expires: 0 },
    { id: 'car_b', playerId: 'p_b', modelId: 'm03', slot: 'slot_a0', parkedAt: t - 60 * 60000,
      lastSettleAt: t - 60 * 60000, settled: 60, accrued: 500, factor: 10000, expires: 0 },
    { id: 'car_self', playerId: 'p_a', modelId: 'm01', slot: 'slot_a1', parkedAt: t - 30 * 60000,
      lastSettleAt: t - 30 * 60000, settled: 30, accrued: 100, factor: 10000, expires: 0 },
    { id: 'car_exp', playerId: 'p_c', modelId: 'm01', slot: 'slot_b1', parkedAt: t - 5 * HOUR,
      lastSettleAt: t - 5 * HOUR, settled: 0, accrued: 200, factor: 10000, expires: t - HOUR },
    { id: 'car_future', playerId: 'p_c', modelId: 'm03', slot: 'slot_b2', parkedAt: t - 10 * HOUR,
      lastSettleAt: t - 10 * HOUR, settled: 0, accrued: 300, factor: 12000, expires: t + HOUR }
  ];
  for (const c of cars) {
    db.run(`INSERT INTO cars(id,playerId,modelId,parkedSlotId,parkedAt,lastSettleAt,settledMinutes,
      accruedCoin,factor,lastSlotId,lastParkAt,createdAt,expiresAt)
      VALUES(?,?,?,?,?,?,?,?,?,NULL,?,?,?)`,
    c.id, c.playerId, c.modelId, c.slot, c.parkedAt, c.lastSettleAt, c.settled, c.accrued, c.factor,
    c.parkedAt, c.parkedAt, c.expires);
  }

  const effects = [
    ['eff-insure-a', 'car', 'car_a', 'p_a', 'INSURE', '{"lastPaidPrice":3600}', t + HOUR],
    ['eff-shield-a', 'car', 'car_a', 'p_a', 'SHIELD', '{"lastPaidPrice":9000}', t + HOUR],
    ['eff-insure-b', 'car', 'car_b', 'p_b', 'INSURE', '{"lastPaidPrice":2400}', t + HOUR],
    ['eff-shield-future', 'car', 'car_future', 'p_c', 'SHIELD', '{"lastPaidPrice":9000}', t + HOUR],
    ['eff-shield-active', 'car', 'car_a', 'p_a', 'SHIELD_ACTIVE', '{"lastPaidPrice":9000}', t + HOUR],
    ['eff-shield-used', 'car', 'car_b', 'p_b', 'SHIELD', '{"lastPaidPrice":9000}', 0],
    ['eff-cone', 'slot', 'slot_b0', 'p_a', 'CONE', '{}', t + HOUR],
    ['eff-cd', 'pair', 'p_a:p_b', 'p_a', 'SHIELD_CD', '{}', t + 48 * HOUR]
  ];
  for (const [id, scope, target, owner, type, payload, expires] of effects) {
    db.run('INSERT INTO active_effects VALUES(?,?,?,?,?,?,?,?)', id, scope, target, owner, type, payload, expires, t - 1000);
  }

  db.run("INSERT INTO player_items VALUES('p_a','bounty',3,2200)");
  db.run("INSERT INTO player_items VALUES('p_b','bounty',1,2400)");
  db.run("INSERT INTO player_items VALUES('p_c','insure',2,1800)");
  db.run("INSERT INTO player_items VALUES('p_c','shield',1,9000)");

  const report = (id, reporter, at, fine, credit) => db.run(
    "INSERT INTO reports VALUES(?,?,'o','h',NULL,?,?,?)", id, reporter, at, fine, credit);
  report('old-carry', 'p_x', dayStart(-4) + 10 * HOUR, 1000, 0);
  report('count-a1', 'p_a', dayStart(-3) + 10 * HOUR, 0, 0);
  report('count-a2', 'p_a', dayStart(-3) + 11 * HOUR, 0, 0);
  report('count-b', 'p_b', dayStart(-3) + 12 * HOUR, 0, 0);
  report('basis', 'p_a', dayStart(-2) + 10 * HOUR, 5130, 0);
  report('pre-cutover', 'p_a', dayStart(-1) + 10 * HOUR, 1000, 0);
  report('cutover-old', 'p_a', dayStart(0) + 10 * HOUR, 1000, 0);

  db.run('INSERT INTO sessions VALUES(?,?,?,?,?)', 'legacy-session', 'user', 'p_a', t - HOUR, t + DAY);
  db.run("INSERT INTO ledger(id,playerId,type,amount,ref,createdAt) VALUES('l_old','p_a','PARK_INCOME',58,'car_a',?)", t - 2 * HOUR);
  db.run(`INSERT INTO parking_history(id,hostId,slotId,slotIndex,visitorId,visitorUsername,carId,modelId,
    parkedAt,leftAt,durationMin,earnedCoin,fineAmount,exitReason)
    VALUES('h_old','p_b','slot_b0',0,'p_a','甲','car_old','m04',?,?,60,500,0,'unpark')`, t - 3 * HOUR, t - 2 * HOUR);
  db.run("INSERT INTO meta VALUES('adminPin','777777')");
  db.run("INSERT INTO meta VALUES('reportRewardDay','2026-10-28')");
  db.run("INSERT INTO meta VALUES('weeklyReportKey','2026-W44')");
  db.run("INSERT INTO invites VALUES('invite-1',NULL,?,?)", t - HOUR, t + DAY);
}

function legacyIncome(car, time) {
  const end = Math.min(time, car.expiresAt || Infinity);
  const minutes = Math.floor((end - car.parkedAt) / 60000);
  return { end, minutes, income: Math.max(car.accruedCoin, legacyParkingIncomeAt(modelOf(car), car.factor, minutes)) };
}

function verifyUpgrade(db, liveDir) {
  check('升级后版本', db.get('PRAGMA user_version').user_version, CURRENT_SCHEMA);
  check('切换时刻', db.get("SELECT value FROM meta WHERE key='economy43CutoverAt'").value, String(CUT));
  check('外键完整', db.all('PRAGMA foreign_key_check'), []);

  const cars = db.all('SELECT * FROM cars');
  const byId = Object.fromEntries(cars.map(c => [c.id, c]));
  check('在停车辆已统一回库', cars.filter(c => c.parkedSlotId !== null).map(c => c.id), []);
  check('过期体验车已回收', Boolean(byId.car_exp), false);
  check('有效体验车保留在库', Boolean(byId.car_future), true);
  check('自停车不计收入且已回库', byId.car_self.accruedCoin, 0);
  check('旧停车身份已清空', [byId.car_a.parkingId, byId.car_b.parkingId, byId.car_future.parkingId], [null, null, null]);

  const incA = legacyIncome({ modelId: 'm04', factor: 10000, parkedAt: CUT - 240 * 60000, accruedCoin: 10000, expiresAt: 0 }, CUT);
  const incB = legacyIncome({ modelId: 'm03', factor: 10000, parkedAt: CUT - 60 * 60000, accruedCoin: 500, expiresAt: 0 }, CUT);
  const incExp = legacyIncome({ modelId: 'm01', factor: 10000, parkedAt: CUT - 5 * HOUR, accruedCoin: 200, expiresAt: CUT - HOUR }, CUT);
  const incFuture = legacyIncome({ modelId: 'm03', factor: 12000, parkedAt: CUT - 10 * HOUR, accruedCoin: 300, expiresAt: CUT + HOUR }, CUT);

  check('甲余额', db.get("SELECT coins FROM players WHERE id='p_a'").coins, 101 + incA.income);
  check('乙余额', db.get("SELECT coins FROM players WHERE id='p_b'").coins, 29 + incB.income);
  check('丙余额', db.get("SELECT coins FROM players WHERE id='p_c'").coins, 5000 + incExp.income + incFuture.income);
  check('停用玩家余额不变', db.get("SELECT coins FROM players WHERE id='p_x'").coins, 0);
  check('旧公式基准-甲', incA.income, 16696);
  check('旧公式基准-乙', incB.income, 2046);
  check('旧公式基准-丙', incExp.income + incFuture.income, 34039);

  const ledger = db.all("SELECT playerId,amount,ref FROM ledger WHERE type='PARK_INCOME' AND id <> 'l_old' ORDER BY playerId,ref");
  check('回库流水条数', ledger.length, 4);
  check('回库流水金额', ledger.reduce((s, r) => s + r.amount, 0), incA.income + incB.income + incExp.income + incFuture.income);
  check('旧流水保留', db.get("SELECT amount FROM ledger WHERE id='l_old'").amount, 58);

  const history = db.all('SELECT * FROM parking_history WHERE id <> ?', 'h_old');
  check('回库历史条数', history.length, 4);
  check('回库历史无罚金', history.every(h => h.fineAmount === 0), true);
  check('回库历史无代驾费', history.every(h => h.valetFee === 0), true);
  const histA = history.find(h => h.carId === 'car_a');
  check('甲回库历史', { durationMin: histA.durationMin, earnedCoin: histA.earnedCoin, leftAt: histA.leftAt },
    { durationMin: 240, earnedCoin: incA.income, leftAt: CUT });
  const histExp = history.find(h => h.carId === 'car_exp');
  check('过期车按到期时刻回库', histExp.leftAt, CUT - HOUR);
  const selfHistory = db.get("SELECT id FROM parking_history WHERE carId='car_self'");
  check('自停不写回库历史', selfHistory, undefined);

  const returns = db.all('SELECT id,itemId,claimedAt FROM item_returns ORDER BY id');
  check('待领补偿条数', returns.length, 4);
  check('待领补偿明细', returns.map(r => [r.id, r.claimedAt === null]), [
    ['eff-insure-a', false], ['eff-insure-b', false], ['eff-shield-a', false], ['eff-shield-future', true]
  ]);
  check('已触发护盾不补', db.get("SELECT id FROM item_returns WHERE id='eff-shield-used'"), undefined);
  check('未触发暗盾不补', db.get("SELECT id FROM item_returns WHERE id='eff-shield-active'"), undefined);
  check('加急单逐张锁价', db.all("SELECT playerId,bountyPrices FROM player_items WHERE itemId='bounty' ORDER BY playerId")
    .map(r => [r.playerId, JSON.parse(r.bountyPrices)]), [['p_a', [2200, 2200, 2200]], ['p_b', [2400]]]);
  check('甲补偿入包', db.all("SELECT itemId,qty FROM player_items WHERE playerId='p_a' ORDER BY itemId").map(r => [r.itemId, r.qty]),
    [['bounty', 3], ['insure', 1], ['shield', 1]]);
  check('乙补偿入包', db.all("SELECT itemId,qty FROM player_items WHERE playerId='p_b' ORDER BY itemId").map(r => [r.itemId, r.qty]),
    [['bounty', 1], ['insure', 1]]);
  check('丙背包满保持待领', db.all("SELECT itemId,qty FROM player_items WHERE playerId='p_c' ORDER BY itemId").map(r => [r.itemId, r.qty]),
    [['insure', 2], ['shield', 1]]);

  const effects = db.all('SELECT id FROM active_effects ORDER BY id').map(r => r.id);
  check('保留位范围效果', effects, ['eff-cd', 'eff-cone']);
  check('保留旧停车历史', db.get("SELECT earnedCoin FROM parking_history WHERE id='h_old'").earnedCoin, 500);
  check('保留账号凭据', { ...db.get("SELECT username,pinHash,pinSalt FROM players WHERE id='p_a'") },
    { username: '甲', pinHash: 'hash-a', pinSalt: 'salt-a' });
  check('保留登录会话', db.get("SELECT token FROM sessions").token, 'legacy-session');
  check('保留管理口令', db.get("SELECT value FROM meta WHERE key='adminPin'").value, '777777');
  check('保留旧积分日', db.get("SELECT value FROM meta WHERE key='reportRewardDay'").value, '2026-10-28');

  // 切换日的新举报在升级后写入，供跨日分红核对
  db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES('cutover-new','p_b','o','h',NULL,?,1000,300)", CUT + HOUR);
}

function makeCommunity(db) {
  let seq = 0;
  return createCommunity({
    db,
    LEDGER_MAX_ROWS: 10000,
    MODELS: [],
    REPORT_POOL_FLOOR,
    WEEKLY_REPORT_PIN_MS: 7 * DAY,
    beijingDayStartMs,
    beijingWeekStartMs,
    localDayKey,
    localWeekKey,
    modelOf: () => ({}),
    fleetLicenseAssetValue: () => 0,
    ok: () => ({}),
    fail: () => ({}),
    purgeExpiredCars: () => {},
    pushFeed: () => {},
    sendSse: () => {},
    trimHistory: () => {},
    requireUser: () => null,
    pushLedger: (playerId, type, amount, ref, createdAt) => {
      db.run('INSERT INTO ledger(id,playerId,type,amount,ref,createdAt) VALUES(?,?,?,?,?,?)',
        'rehearsal-' + (++seq), playerId, type, amount, ref, createdAt);
    }
  });
}

function verifyPool(db) {
  const community = makeCommunity(db);
  community.settleReportRewards(CUT);
  const days = db.all('SELECT * FROM report_pool_days ORDER BY day');
  check('旧日分红结算天数', days.length, 4);
  check('旧日分红日期', days.map(d => d.day), ['2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']);
  check('奖池逐日结转', days.map(d => d.opening), [0, 700, 700, 700]);
  check('奖池结余', days.map(d => d.closing), [700, 700, 700, 700]);
  check('奖池恒等式', days.every(d => d.opening + d.added + d.subsidy === d.paid + d.closing), true);
  check('旧日分红金额', days.map(d => d.paid), [0, 3000, 3590, 3000]);
  check('旧日分红流水', db.get("SELECT coalesce(sum(amount),0) AS n FROM ledger WHERE type='REPORT_REWARD'").n, 9590);
  check('分红流水与奖池一致', db.all("SELECT sum(amount) AS n FROM ledger WHERE type='REPORT_REWARD'").at(0).n,
    days.reduce((s, d) => s + d.paid, 0));
  const awards = days.flatMap(d => JSON.parse(d.awards));
  check('分红明细与实发一致', days.reduce((s, d) => s + d.paid, 0), awards.reduce((s, a) => s + a.reward, 0));

  community.settleReportRewards(CUT);
  check('重复结算不重入账', db.get('SELECT count(*) AS n FROM report_pool_days').n, 4);

  // 切到次日，结算切换日（旧份额 + 新份额共用一次保底）
  Date.now = () => Date.parse('2026-11-03T00:30:00+08:00');
  community.settleReportRewards(Date.parse('2026-11-03T00:30:00+08:00'));
  const cutoverDay = db.get("SELECT * FROM report_pool_days WHERE day='2026-11-02'");
  check('切换日已结算', Boolean(cutoverDay), true);
  check('切换日奖池恒等式', cutoverDay.opening + cutoverDay.added + cutoverDay.subsidy,
    cutoverDay.paid + cutoverDay.closing);
  check('切换日开账结转', cutoverDay.opening, 700);
  check('切换日保底只补一次（按实发补足）', cutoverDay.subsidy, 142);
  check('切换日分红流水', db.get("SELECT count(*) AS n FROM ledger WHERE type='REPORT_REWARD'").n, 6);
}

function verifyRestart(db, liveDir) {
  const snapshot = db.get('SELECT coins FROM players WHERE id=?', 'p_a').coins;
  const ledgerCount = db.get('SELECT count(*) AS n FROM ledger').n;
  const historyCount = db.get('SELECT count(*) AS n FROM parking_history').n;
  db.close();
  for (let i = 0; i < 3; i++) {
    const reopened = openStore(liveDir);
    try {
      check(`重启 ${i + 1} 次余额不变`, reopened.get('SELECT coins FROM players WHERE id=?', 'p_a').coins, snapshot);
      check(`重启 ${i + 1} 次不重入账`, reopened.get('SELECT count(*) AS n FROM ledger').n, ledgerCount);
      check(`重启 ${i + 1} 次不重写历史`, reopened.get('SELECT count(*) AS n FROM parking_history').n, historyCount);
      check(`重启 ${i + 1} 次切换标记唯一`, reopened.get("SELECT count(*) AS n FROM meta WHERE key='economy43CutoverAt'").n, 1);
    } finally { reopened.close(); }
  }
  db = openStore(liveDir);
  return db;
}

function verifyNewParking(db, liveDir) {
  db.run(`INSERT INTO cars(id,playerId,modelId,parkingId,parkedSlotId,parkedAt,lastSettleAt,settledMinutes,
    accruedCoin,factor,lastSlotId,lastParkAt,createdAt,expiresAt,driftUntil,valetAt)
    VALUES('car_new','p_a','m04','park_new','slot_b0',?,?,0,0,12000,'slot_b0',?,?,0,0,0)`,
  CUT + 30 * 60000, CUT + 30 * 60000, CUT + 30 * 60000, CUT + 30 * 60000);
  const before = db.get("SELECT coins FROM players WHERE id='p_a'").coins;
  db.close();
  const reopened = openStore(liveDir);
  try {
    check('新停车保留', { ...reopened.get("SELECT parkedSlotId,parkingId FROM cars WHERE id='car_new'") },
      { parkedSlotId: 'slot_b0', parkingId: 'park_new' });
    check('新停车不触发回库', reopened.get("SELECT coins FROM players WHERE id='p_a'").coins, before);
    check('新停车不重写补偿', reopened.get('SELECT count(*) AS n FROM item_returns').n, 4);
  } finally { reopened.close(); }
  return openStore(liveDir);
}

function renderReport(passed) {
  return [
    '# 经济重构 v4.3 切换演练报告',
    '',
    `- 执行时间：${new Date().toISOString()}（UTC）`,
    `- 固定切换时刻：${new Date(CUT).toISOString()}（北京时间 2026-11-02 12:00）`,
    '- 基线：`origin/main` 的 v10 `storage.js`（`PRAGMA user_version = 10`）',
    '- 方法：v10 库播种 → 与部署脚本相同的 SQLite 热备份 → 当前分支真实升级事务 → 逐项对账 → 强制失败回滚 → 旧程序恢复验证',
    '- 部署脚本失败回滚另见 `scripts/economy-v43/deploy-rollback-drill.sh`（代码 + 数据库一起恢复）',
    '',
    `## 结论：${passed ? '通过' : '未通过'}`,
    '',
    '## 逐项核对',
    '',
    summary(),
    '',
    '## 覆盖范围',
    '',
    '- 账号、PIN 凭据、会话、管理口令、旧流水与旧停车历史保留。',
    '- 朋友位在停车辆按旧规则结清并回库；自停不计收入；过期体验车截断回收；有效体验车保留。',
    '- 有效违停险/暗盾按件补偿，已触发护盾与过期效果不补；背包满时保持待领。',
    '- 旧随手拍库存逐张锁定最近购价，重启不重复补单。',
    '- 旧日奖池按原口径补发，无人领取时结转；切换日新旧贡献共用一次保底，逐日恒等式成立。',
    '- 重复启动不重入账；升级后的新停车不被回库、不被再次结算。',
    '- 在途写事务未提交时升级等待锁超时后整体失败，事务回滚后可重试成功；部署脚本使用 SQLite 热备后 `systemctl restart` 切换，失败时回滚代码和 v10 数据库，部署账号只需 restart 权限。',
    '- 强制中断时整笔升级事务回退到 v10；旧程序拒开 v11 库，恢复热备份后正常打开。',
    '- 新建库直接为 v11，不产生回库流水或待领补偿。',
    ''
  ].join('\n');
}

main().catch(error => {
  console.error(error);
  try {
    if (!fs.existsSync(path.dirname(REPORT))) fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, renderReport(false) + '\n```\n' + (error.stack || error.message) + '\n```\n');
  } catch {}
  process.exitCode = 1;
});
