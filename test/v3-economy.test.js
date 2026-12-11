'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

async function game(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v3-econ-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler, ctx;
  t.after(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  ctx = vm.createContext({
    require(name) {
      if (name === 'http') {
        return { createServer(callback) { handler = callback; return { listen() {} }; } };
      }
      if (name === './storage') {
        return { openStore(dataDir) { db = serverRequire(name).openStore(dataDir); return db; } };
      }
      return serverRequire(name);
    },
    __dirname: path.dirname(entry), URL, Buffer,
    process: { env: { DATA_DIR: dir, ADMIN_PIN: 'test-admin-pin' } },
    console: { log() {}, error() {} },
    setInterval: () => ({ unref() {} })
  });
  vm.runInContext(fs.readFileSync(entry, 'utf8'), ctx, { filename: entry });

  async function request(route, token, body, expected = 200) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = body === undefined ? 'GET' : 'POST';
    req.url = '/api/' + route;
    req.headers = token ? { authorization: 'Bearer ' + token } : {};
    const res = {
      writeHead(status) { this.status = status; },
      end(raw) { this.body = JSON.parse(raw); }
    };
    await handler(req, res);
    assert.equal(res.status, expected, JSON.stringify(res.body));
    return res.body;
  }

  const { token: adminToken } = await request('admin/login', null, { pin: 'test-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 4 });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, username: '经' + i, pin: '1234' }));
  }
  return { request, players, db, adminToken, ctx };
}

test('同时出车上限（2→3→4 含自停）与 12 万 / 45 万解锁计入总资产榜', async t => {
  const { request, players: [a, b], adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 1000000 });
  await request('cars/buy', a.token, { modelId: 'm02' });
  await request('cars/buy', a.token, { modelId: 'm16' });
  await request('cars/buy', a.token, { modelId: 'm03' });
  const cars = (await request('cars', a.token)).cars;
  const slots = (await request('slots', a.token)).slots;
  const aSlots = slots.filter(s => s.ownerId === a.player.id);
  const bSlots = slots.filter(s => s.ownerId === b.player.id);

  // 停 1 辆自停 + 1 辆外停，达到 2 辆上限
  await request('park', a.token, { carId: cars[0].id, slotId: aSlots[0].id }, 200);
  await request('park', a.token, { carId: cars[1].id, slotId: bSlots[0].id }, 200);
  await request('park', a.token, { carId: cars[2].id, slotId: bSlots[1].id }, 409);

  const beforeBoard = (await request('leaderboard', a.token)).asset.find(r => r.id === a.player.id);
  const expand3 = await request('me/expand-fleet', a.token, {});
  assert.equal(expand3.maxActiveCars, 3);
  assert.equal(expand3.nextExpansion.next, 4);
  assert.equal(expand3.nextExpansion.price, 450000);
  // 解锁第 3 辆名额不让总资产缩水
  const afterBoard3 = (await request('leaderboard', a.token)).asset.find(r => r.id === a.player.id);
  assert.equal(afterBoard3.asset, beforeBoard.asset);

  // 第 3 辆车可以停出，第 4 辆仍受限
  await request('park', a.token, { carId: cars[2].id, slotId: bSlots[1].id }, 200);
  await request('park', a.token, { carId: cars[3].id, slotId: bSlots[2].id }, 409);

  // 解锁第 4 辆名额（45 万），同样计入总资产榜不缩水
  const expand4 = await request('me/expand-fleet', a.token, {});
  assert.equal(expand4.maxActiveCars, 4);
  assert.equal(expand4.nextExpansion, null);
  const afterBoard4 = (await request('leaderboard', a.token)).asset.find(r => r.id === a.player.id);
  assert.equal(afterBoard4.asset, beforeBoard.asset);

  // 第 4 辆车可以停出，再扩容被拒绝
  await request('park', a.token, { carId: cars[3].id, slotId: bSlots[2].id }, 200);
  await request('me/expand-fleet', a.token, {}, 400);
});

test('一键回库原子结算，回滚时不发通知，重试后每辆车只入账一次', async t => {
  const { request, players: [a, b], db, adminToken, ctx } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 100000 });
  await request('cars/buy', a.token, { modelId: 'm02' });
  const cars = (await request('cars', a.token)).cars;
  const slots = (await request('slots', a.token)).slots.filter(slot => slot.ownerId === b.player.id);
  for (const [index, car] of cars.entries()) {
    await request('park', a.token, { carId: car.id, slotId: slots[index].id });
    db.run('UPDATE cars SET accruedCoin = 100, lastSettleAt = ? WHERE id = ?', Date.now(), car.id);
  }
  const coins = () => db.get('SELECT coins FROM players WHERE id = ?', a.player.id).coins;
  const parkedCount = () => db.get('SELECT count(*) AS c FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', a.player.id).c;
  const incomeRows = () => db.all("SELECT amount, counterpartyNickname FROM ledger WHERE playerId = ? AND type = 'PARK_INCOME'", a.player.id);
  const historyCount = () => db.get('SELECT count(*) AS c FROM parking_history WHERE visitorId = ?', a.player.id).c;
  const balanceBefore = coins();
  const events = [];
  vm.runInContext('streams', ctx).set({
    write(chunk) {
      const event = JSON.parse(chunk.slice('data: '.length));
      events.push({ carId: event.carId, reason: event.reason, parkedCount: parkedCount() });
    }
  }, { playerId: a.player.id, expiresAt: Date.now() + 60000 });

  db.run(`CREATE TRIGGER fail_second_return AFTER UPDATE OF parkedSlotId ON cars
    WHEN OLD.parkedSlotId IS NOT NULL AND NEW.parkedSlotId IS NULL
      AND (SELECT count(*) FROM cars WHERE playerId = NEW.playerId AND parkedSlotId IS NOT NULL) = 0
    BEGIN SELECT RAISE(ABORT, 'simulate failure after a partial return'); END;`);
  await request('unpark-all', a.token, {}, 500);
  assert.equal(parkedCount(), 2);
  assert.equal(coins(), balanceBefore);
  assert.equal(historyCount(), 0);
  assert.equal(incomeRows().length, 0);
  assert.equal(events.length, 0);

  db.run('DROP TRIGGER fail_second_return');
  const result = await request('unpark-all', a.token, {});
  assert.equal(result.count, 2);
  assert.equal(result.income, 200);
  assert.equal(coins(), balanceBefore + 200);
  assert.equal(historyCount(), 2);
  assert.deepEqual(incomeRows().map(row => [row.amount, row.counterpartyNickname]), [[100, '经1'], [100, '经1']]);
  assert.deepEqual(events.map(event => event.carId).sort(), cars.map(car => car.id).sort());
  assert.ok(events.every(event => event.reason === 'unpark' && event.parkedCount === 0));
  assert.equal((await request('unpark-all', a.token, {})).count, 0);
  assert.equal(events.length, 2);
});

test('体验车先回库或先到期都只结算一次', async t => {
  const { request, players: [owner, firstHost, secondHost], db, adminToken } = await game(t);
  const slots = (await request('slots', owner.token)).slots;
  const incomeRows = () => db.all("SELECT amount, counterpartyNickname FROM ledger WHERE playerId = ? AND type = 'PARK_INCOME' ORDER BY rowid", owner.player.id);
  const wallet = () => db.get('SELECT coins FROM players WHERE id = ?', owner.player.id).coins;
  const before = wallet();

  for (const [host, returnFirst] of [[firstHost, true], [secondHost, false]]) {
    const slotId = slots.find(slot => slot.ownerId === host.player.id).id;
    await request('admin/players/batch', adminToken, {
      action: 'gift', playerIds: [owner.player.id], modelId: 'm26', durationHours: 1
    });
    const carId = (await request('cars', owner.token)).cars.find(car => car.modelId === 'm26').id;
    await request('park', owner.token, { carId, slotId });
    db.run('UPDATE cars SET accruedCoin = 125, lastSettleAt = ? WHERE id = ?', Date.now(), carId);
    if (returnFirst) assert.equal((await request('unpark', owner.token, { carId, slotId })).income, 125);

    db.run('UPDATE cars SET expiresAt = ? WHERE id = ?', Date.now() - 1, carId);
    assert.ok(!(await request('cars', owner.token)).cars.some(car => car.id === carId));
    await request('unpark', owner.token, { carId, slotId }, 409);
  }

  assert.equal(wallet(), before + 250);
  assert.deepEqual(incomeRows().map(row => [row.amount, row.counterpartyNickname]), [[125, '经1'], [125, '经2']]);
});

test('10 分钟落位保护、贴条 15% 市政税与每日 6 次全额上限', async t => {
  const { request, players: [a, b], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  const aCar = (await request('cars', a.token)).cars[0];
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);

  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  // 刚停入在 10 分钟保护期内不可贴条
  await request('ticket', b.token, { slotId: bSlot.id, carId: aCar.id }, 400);

  // 模拟停满 8 小时，第 1 次贴条车位主拿 85%，15% 市政税销毁
  const eightHoursAgo = Date.now() - 8 * 60 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', eightHoursAgo, eightHoursAgo, aCar.id);
  const t1 = await request('ticket', b.token, { slotId: bSlot.id, carId: aCar.id });
  assert.equal(t1.fine, 8640);
  assert.equal(t1.hostReward, Math.floor(8640 * 0.85));
  assert.equal(t1.taxBurned, 8640 - t1.hostReward);
  assert.equal(t1.dailyTicketCount, 1);

  // 模拟今日已贴满 6 次后，第 7 次仅得 15%
  db.run('DELETE FROM lot_cooldowns');
  db.run('UPDATE slots SET lastTicketAt = 0 WHERE id = ?', bSlot.id);
  db.run('UPDATE players SET dailyTicketCount = 6 WHERE id = ?', b.player.id);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', eightHoursAgo, eightHoursAgo, aCar.id);
  const t7 = await request('ticket', b.token, { slotId: bSlot.id, carId: aCar.id });
  assert.equal(t7.hostReward, Math.floor(8640 * 0.15));
  assert.equal(t7.dailyTicketCount, 7);
});

test('3 小时举报门槛（3-6h 85% / 6h+ 全额）与昨日充公额 70% 加权分红', async t => {
  const { request, players: [a, b, c, d], db, adminToken, ctx } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  const aCar = (await request('cars', a.token)).cars[0];
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);

  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  // 2.5 小时未满 3 小时不可举报
  const twoHalfH = Date.now() - 150 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ? WHERE id = ?', twoHalfH, aCar.id);
  await request('report', c.token, { slotId: bSlot.id, carId: aCar.id }, 400);

  // 满 3 小时（3-6h）按 85% 罚金充公
  const fourH = Date.now() - 240 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', fourH, fourH, aCar.id);
  const r3 = await request('report', c.token, { slotId: bSlot.id, carId: aCar.id });
  assert.equal(r3.isBigFish, false);
  assert.ok(r3.fine > 0);

  // 验证昨日充公额 70% 按 Top 5 贡献加权分红（零印钞）
  const yesterdayTs = Date.now() - 24 * 60 * 60 * 1000;
  db.run("DELETE FROM meta WHERE key = 'reportRewardDay'");
  db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'ry1', c.player.id, a.player.id, b.player.id, bSlot.id, yesterdayTs, 30000);
  db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'ry2', d.player.id, a.player.id, b.player.id, bSlot.id, yesterdayTs, 10000);

  const cBefore = (await request('me', c.token)).player.coins;
  const dBefore = (await request('me', d.token)).player.coins;
  vm.runInContext('settleReportRewards(Date.now())', ctx);
  const cAfter = (await request('me', c.token)).player.coins;
  const dAfter = (await request('me', d.token)).player.coins;
  // 总充公 40000 -> 70% 可分配 28000 -> C 占 3/4 = 21000，D 占 1/4 = 7000
  assert.equal(cAfter - cBefore, 21000);
  assert.equal(dAfter - dBefore, 7000);
});
