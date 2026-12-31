'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

async function game(t, { fixedRoll = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v3-econ-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler, ctx;
  let rollOverride = fixedRoll;
  t.after(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const options = {
    require(name) {
      if (name === 'http') {
        return { createServer(callback) { handler = callback; return { listen() {} }; } };
      }
      if (name === 'crypto') {
        const realCrypto = serverRequire('crypto');
        return {
          ...realCrypto,
          randomInt(min, max) {
            if (rollOverride !== null && min === 0 && max === 10000) return Math.floor(rollOverride * 10000);
            return realCrypto.randomInt(min, max);
          }
        };
      }
      if (name === './storage') {
        return { openStore(dataDir) { db = serverRequire(name).openStore(dataDir); return db; } };
      }
      return serverRequire(name);
    },
    __dirname: path.dirname(entry), URL, Buffer, Date,
    process: { env: { DATA_DIR: dir, ADMIN_PIN: 'test-admin-pin' } },
    console: { log() {}, error() {} },
    setInterval: () => ({ unref() {} })
  };
  function restart() {
    db?.close();
    ctx = vm.createContext({ ...options });
    vm.runInContext(fs.readFileSync(entry, 'utf8'), ctx, { filename: entry });
    return db;
  }
  restart();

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
  return { request: require('./parking-request')(request), players, db, adminToken, ctx, restart, setRoll: v => { rollOverride = v; } };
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
      action: 'gift', playerIds: [owner.player.id], modelId: 'm26', expiresAt: Date.now() + 3600000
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

test('均衡车 20 分钟落位保护、贴条 15% 市政税与每日 6 次全额上限', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  const aCar = (await request('cars', a.token)).cars[0];
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);

  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  // 均衡车 m01 在 20 分钟保护期内不可贴条（15 分钟仍受保护）
  const fifteenMinAgo = Date.now() - 15 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', fifteenMinAgo, fifteenMinAgo, aCar.id);
  await request('ticket', b.token, { slotId: bSlot.id, carId: aCar.id }, 400);

  // 模拟停满 8 小时，第 1 次贴条车位主拿 85%，15% 市政税销毁（均衡车 risk=0.72，五菱满产罚金为 5370）
  const eightHoursAgo = Date.now() - 8 * 60 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', eightHoursAgo, eightHoursAgo, aCar.id);
  const t1 = await request('ticket', b.token, { slotId: bSlot.id, carId: aCar.id });
  assert.equal(t1.fine, 5370);
  assert.equal(t1.hostReward, Math.floor(5370 * 0.85));
  assert.equal(t1.taxBurned, 5370 - t1.hostReward);
  assert.equal(t1.dailyTicketCount, 1);

  // 模拟今日已贴满 6 次后，第 7 次仅得 15%
  db.run('DELETE FROM lot_cooldowns');
  db.run('UPDATE slots SET lastTicketAt = 0 WHERE id = ?', bSlot.id);
  db.run('UPDATE players SET dailyTicketCount = 6 WHERE id = ?', b.player.id);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', eightHoursAgo, eightHoursAgo, aCar.id);
  const t7 = await request('ticket', b.token, { slotId: bSlot.id, carId: aCar.id });
  assert.equal(t7.hostReward, Math.floor(5370 * 0.15));
  assert.equal(t7.dailyTicketCount, 7);
});

test('3 小时养鱼举报（现场赏金 12%→45%、30m冷却、严格总返还<=70%）与次日分红池', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c, d], db, adminToken, ctx, setRoll } = await game(t, { fixedRoll: 0.0 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 10000 });
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  const aCar = (await request('cars', a.token)).cars[0];
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);

  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  // 2.5 小时未满 3 小时不可举报
  const twoHalfH = Date.now() - 150 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ? WHERE id = ?', twoHalfH, aCar.id);
  await request('report', c.token, { slotId: bSlot.id, carId: aCar.id }, 400);

  // 恰好满 3 小时：按 45% 罚金扣罚（车主收益照常落袋），举报人立得 12% 现场赏金并触发 30 分钟个人冷却
  const threeH = Date.now() - 180 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', threeH, threeH, aCar.id);
  const raw3h = (await request('slots', c.token)).slots.find(s => s.id === bSlot.id).car.ticketPenalty.amount;
  const cWalletBefore3 = (await request('me', c.token)).player.coins;
  const r3 = await request('report', c.token, { slotId: bSlot.id, carId: aCar.id });
  assert.equal(r3.isBigFish, false);
  assert.equal(r3.poolCredit, 0);
  assert.equal(r3.fine, Math.round(raw3h * 0.45));
  assert.equal(r3.instantReward, Math.floor(r3.fine * 0.12));
  assert.equal((await request('me', c.token)).player.coins, cWalletBefore3 + r3.instantReward);
  assert.equal(r3.creditMultiplier, 0);
  assert.ok(r3.reportCooldownUntil > Date.now());
  // 校验单次举报 现场赏金 + 次日入池 <= 70%（严格 30% 永久销毁）
  const r3Row = db.get('SELECT fineAmount FROM reports WHERE reporterId = ?', c.player.id);
  assert.ok(r3.instantReward + Math.floor(r3Row.fineAmount * 0.70) <= Math.floor(r3.fine * 0.70));

  // 冷却内再次免费举报返回 429
  db.run('DELETE FROM lot_cooldowns');
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  const eightH = Date.now() - 480 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', eightH, eightH, aCar.id);
  await request('report', c.token, { slotId: bSlot.id, carId: aCar.id }, 429);

  // D（未在冷却中）举报 8h 大肥鱼：100% 全额罚金扣罚，当场立得 45% 赏金 + 1.65× 贡献权重
  const dWalletBefore8 = (await request('me', d.token)).player.coins;
  const r8 = await request('report', d.token, { slotId: bSlot.id, carId: aCar.id });
  assert.equal(r8.isBigFish, true);
  assert.equal(r8.fine, 5370);
  assert.equal(r8.instantReward, Math.floor(5370 * 0.45));
  assert.equal((await request('me', d.token)).player.coins, dWalletBefore8 + r8.instantReward);
  assert.equal(r8.creditMultiplier, 1.65);
  const r8Row = db.get('SELECT fineAmount, poolCredit FROM reports WHERE reporterId = ?', d.player.id);
  assert.ok(r8.instantReward + Math.floor(r8Row.fineAmount * 0.70) <= Math.floor(r8.fine * 0.70));
  assert.equal(r8Row.poolCredit, Math.round(r8Row.fineAmount * 1.65));

  // /api/slots 返回 ownerCars 与近 3 天 ticketedMeIds / reportedMeIds（A 能看到近 3 天举报过自己的 C 和 D）
  const slotsA = await request('slots', a.token);
  assert.ok(Array.isArray(slotsA.ownerCars[a.player.id]));
  assert.ok(slotsA.reportedMeIds.includes(c.player.id));
  assert.ok(slotsA.reportedMeIds.includes(d.player.id));

  // 超过 3 天的贴条与举报历史不再计入 ticketedMeIds / reportedMeIds
  const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const prevReport = db.get('SELECT createdAt FROM reports WHERE reporterId = ? AND carOwnerId = ?', c.player.id, a.player.id);
  db.run(`INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname)
    VALUES ('t_old_b', ?, 'TICKET_FINE', -100, 'c_old', ?, ?)`, a.player.id, fourDaysAgo, b.player.username);
  db.run(`INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname)
    VALUES ('t_new_c', ?, 'TICKET_FINE', -100, 'c_new', ?, ?)`, a.player.id, oneDayAgo, c.player.username);
  db.run('UPDATE reports SET createdAt = ? WHERE reporterId = ? AND carOwnerId = ?', fourDaysAgo, c.player.id, a.player.id);
  db.run("UPDATE ledger SET createdAt = ? WHERE playerId = ? AND type = 'REPORT_FINE' AND counterpartyNickname = ?", fourDaysAgo, a.player.id, c.player.username);
  const slotsAFiltered = await request('slots', a.token);
  assert.ok(!slotsAFiltered.ticketedMeIds.includes(b.player.id));
  assert.ok(slotsAFiltered.ticketedMeIds.includes(c.player.id));
  assert.ok(!slotsAFiltered.reportedMeIds.includes(c.player.id));
  assert.ok(slotsAFiltered.reportedMeIds.includes(d.player.id));
  // 还原 C 的举报时间戳，避免干扰后续次日分红池结算
  db.run('UPDATE reports SET createdAt = ? WHERE reporterId = ? AND carOwnerId = ?', prevReport.createdAt, c.player.id, a.player.id);

  // 验证次日分红池：超过 5 人参与时，第 6 名参与者同样能按权重分红（不再限制前 5）
  const { codes: extraCodes } = await request('admin/invites', adminToken, { count: 4 });
  const extraPlayers = [];
  for (const [i, inviteCode] of extraCodes.entries()) {
    extraPlayers.push(await request('auth/register', null, { inviteCode, username: '分' + i, pin: '1234' }));
  }
  const allReporters = [c, d, ...extraPlayers]; // 共 6 位参与者
  const yesterdayTs = Date.now() - 24 * 60 * 60 * 1000;
  db.run('DELETE FROM report_pool_days');
  db.run("DELETE FROM meta WHERE key = 'reportRewardDay'");
  // 第 1 人权重 30000，其余 5 人各 10000（实际 fineAmount 均为 10000，合计 60000 → 70% 奖池 = 42000）
  allReporters.forEach((p, idx) => {
    const credit = idx === 0 ? 30000 : 10000;
    db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      'ry_' + idx, p.player.id, a.player.id, b.player.id, bSlot.id, yesterdayTs, 10000, credit);
  });

  const beforeMap = new Map();
  for (const p of allReporters) {
    beforeMap.set(p.player.id, (await request('me', p.token)).player.coins);
  }
  vm.runInContext('settleReportRewards(Date.now())', ctx);
  // 按 credit^0.7 凹化权重分配（单人 50% 封顶），奖池 42000 → 第 1 名 12660，第 2–6 名（含第 6 名！）每人各得 5867
  assert.equal((await request('me', allReporters[0].token)).player.coins - beforeMap.get(allReporters[0].player.id), 12660);
  for (let i = 1; i < allReporters.length; i++) {
    const p = allReporters[i];
    assert.equal((await request('me', p.token)).player.coins - beforeMap.get(p.player.id), 5867);
  }
});

test('图鉴阶段奖励：3/6款阶梯加成实时生效、手动领取与防重复领取', async t => {
  const { request, players: [a], adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 2000000 });

  // 初始仅 1 款车：0% 加成，无法领取
  assert.equal((await request('me', a.token)).player.pokedexBonusPct, 0);
  await request('pokedex/claim', a.token, {}, 400);

  // 再买 2 款新车（累计 3 款）→ 自动达成 Lv.1（+1%），可领 5,000 金币
  await request('cars/buy', a.token, { modelId: 'm02' });
  await request('cars/buy', a.token, { modelId: 'm16' });
  const me3 = (await request('me', a.token)).player;
  assert.equal(me3.pokedexBonusPct, 1);
  const coinsBefore3 = me3.coins;
  const claim3 = await request('pokedex/claim', a.token, { count: 3 });
  assert.equal(claim3.reward, 5000);
  assert.deepEqual(claim3.pokedexClaimed, [3]);
  assert.equal((await request('me', a.token)).player.coins, coinsBefore3 + 5000);
  // 不可重复领取
  await request('pokedex/claim', a.token, { count: 3 }, 400);

  // 再买 3 款新车（累计 6 款）→ 达成 Lv.2（+2%），一键领取 15,000 金币并记入流水与动态
  await request('cars/buy', a.token, { modelId: 'm03' });
  await request('cars/buy', a.token, { modelId: 'm17' });
  await request('cars/buy', a.token, { modelId: 'm18' });
  const me6 = (await request('me', a.token)).player;
  assert.equal(me6.pokedexBonusPct, 2);
  const claim6 = await request('pokedex/claim', a.token, {});
  assert.equal(claim6.reward, 15000);
  assert.deepEqual(claim6.pokedexClaimed, [3, 6]);
  const ledger = (await request('ledger', a.token)).list;
  assert.equal(ledger[0].type, 'POKEDEX_REWARD');
  assert.equal(ledger[0].amount, 15000);
});

test('普通失败奇数罚款分账，流水和今日榜可核对，随手拍可绕过冷却与隐匿', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T14:00:00+08:00') });
  const { request, players: [a, b, c, d], db, adminToken, setRoll, ctx } = await game(t, { fixedRoll: 0.99 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('shop/buy', c.token, { itemId: 'bounty' });
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const target = { carId: carA.id, slotId: bSlot0.id };
  await request('park', a.token, target);
  t.mock.timers.tick(285 * 60000);
  const cBefore = (await request('me', c.token)).player.coins;
  const quote = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.report;
  assert.equal(quote.fine, 1333);
  assert.equal(quote.failureFine, 333);
  const failed = await request('report', c.token, target);
  assert.equal(failed.failed, true);
  assert.equal(failed.failureFine, 333);
  assert.equal(failed.compensation, 166);
  assert.equal(failed.poolDeposit, 167);
  assert.equal(failed.todayCount, 0);
  assert.equal(failed.reportCooldownUntil, Date.now() + 30 * 60000);
  assert.equal((await request('me', a.token)).player.coins, 166);
  assert.equal((await request('me', c.token)).player.coins, cBefore - 333);
  for (const [actor, type, amount] of [[a, 'REPORT_COMPENSATION', 166], [c, 'REPORT_FAILURE', -333]]) {
    const entries = (await request('ledger', actor.token)).list.filter(r => r.type === type);
    assert.deepEqual(entries.map(r => r.amount), [amount]);
  }
  const rank = await request('leaderboard', c.token);
  assert.equal(rank.todayPoolSummary.added, 167);
  assert.deepEqual(rank.todayReports, []);
  assert.equal((await request('feed', c.token)).list[0].type, 'REPORT_FAIL');
  await request('report', c.token, target, 429);
  const bountyRes = await request('items/use', c.token, { itemId: 'bounty', targetId: bSlot0.id });
  assert.equal(bountyRes.shielded, false);

  // 换一辆无盾车停满 6 小时：即使 roll = 0.99，6h+ 大肥鱼也 100% 必成！
  db.run('DELETE FROM lot_cooldowns');
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  const t6h = Date.now() - 6 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h, t6h, carA.id);
  setRoll(0.99);
  const ok6h = await request('report', d.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(ok6h.failed, undefined);
  assert.equal(ok6h.isBigFish, true);
  assert.ok(ok6h.fine > 0 && ok6h.instantReward > 0);
  const today = await request('leaderboard', d.token);
  assert.ok(today.todayReports.every(r => r.id !== c.player.id || r.totalCredit === 0));
  vm.runInContext('settleReportRewards(' + (Date.now() + 86400000) + ')', ctx);
  assert.equal((await request('me', d.token)).player.coins, ok6h.instantReward + Math.floor(today.todayPool / 2));
});

test('8h 生存制衡：稳健车 4.5h 门槛、2/3 号低调位 +1h 门槛与 /api/bootstrap 聚合接口', async t => {
  const { request, players: [a, b, c], db, adminToken } = await game(t, { fixedRoll: 0.0 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 10000 });
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('cars/buy', a.token, { modelId: 'm02' }); // 比亚迪海鸥：🛡️ 稳健车
  const aCars = (await request('cars', a.token)).cars;
  const balancedCar = aCars.find(car => car.modelId === 'm01');
  const steadyCar = aCars.find(car => car.modelId === 'm02');
  const bSlots = (await request('slots', a.token)).slots.filter(s => s.ownerId === b.player.id);
  const bPrime = bSlots.find(s => s.index === 0);
  const bQuiet = bSlots.find(s => s.index === 1);

  // 1) 均衡车停 2 号低调位：3.5h 不可举报（门槛 4h），满 4h 可举报
  await request('park', a.token, { carId: balancedCar.id, slotId: bQuiet.id });
  const t35h = Date.now() - 210 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t35h, t35h, balancedCar.id);
  await request('report', c.token, { slotId: bQuiet.id, carId: balancedCar.id }, 400);
  const t4h = Date.now() - 240 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t4h, t4h, balancedCar.id);
  const repQuiet = await request('report', c.token, { slotId: bQuiet.id, carId: balancedCar.id });
  assert.ok(repQuiet.fine > 0);
  assert.equal(repQuiet.isBigFish, false);

  // 2) 稳健车停 1 号旺位：3.5h 不可举报（门槛 4h），满 4h 可举报
  db.run('DELETE FROM lot_cooldowns');
  db.run('DELETE FROM reports');
  await request('park', a.token, { carId: steadyCar.id, slotId: bPrime.id });
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t35h, t35h, steadyCar.id);
  await request('report', c.token, { slotId: bPrime.id, carId: steadyCar.id }, 400);
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t4h, t4h, steadyCar.id);
  const repSteady = await request('report', c.token, { slotId: bPrime.id, carId: steadyCar.id });
  assert.ok(repSteady.fine > 0);

  // 3) 验证 /api/bootstrap 聚合接口（完整首页 & scope=core）与精简 ownerCars
  const boot = await request('bootstrap', a.token);
  assert.equal(boot.account.player.id, a.player.id);
  assert.ok(Array.isArray(boot.fleet.cars) && Array.isArray(boot.fleet.models));
  assert.ok(Array.isArray(boot.lots.slots));
  assert.ok(Array.isArray(boot.feed.list));
  assert.ok(Array.isArray(boot.messages.list));
  assert.ok(Array.isArray(boot.shop.items));
  // ownerCars 仅携带 modelId 瘦身字段，不重复携带完整 model 对象
  const sampleOwnerCar = boot.lots.ownerCars[a.player.id][0];
  assert.ok(sampleOwnerCar.modelId);
  assert.equal(sampleOwnerCar.model, undefined);

  const bootCore = await request('bootstrap?scope=core', a.token);
  assert.equal(bootCore.account.player.id, a.player.id);
  assert.ok(Array.isArray(bootCore.fleet.cars));
  assert.ok(Array.isArray(bootCore.lots.slots));
  assert.equal(bootCore.feed, undefined);
});

test('早报只增加奖池，大肥鱼按正贡献预分红和次日到账', async t => {
  const { request, players: [a, b], db, ctx } = await game(t);
  const report = (player, basis, credit) => db.run(
    'INSERT INTO reports(id, reporterId, carOwnerId, hostId, createdAt, fineAmount, poolCredit) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'r_' + player.id, player.id, 'owner', 'host', Date.now(), basis, credit);
  report(a.player, 5852, 0);
  const early = await request('leaderboard', a.token);
  assert.equal(early.todayReports[0].totalCredit, 0);
  assert.equal(early.todayPoolSummary.added, 4096);
  assert.equal(early.todayPoolSummary.closing, 4096);
  assert.equal(early.todayPool, 0);
  report(b.player, 11704, 14045);
  const rank = await request('leaderboard', b.token);
  assert.equal(rank.todayPool, 12289);
  assert.deepEqual(rank.todayReports.map(r => [r.totalCredit, r.reward]), [[14045, 6144], [0, 0]]);
  assert.equal(rank.todayPoolSummary.closing, 6145);
  const wallets = () => Promise.all([a, b].map(async p => (await request('me', p.token)).player.coins));
  const before = await wallets();
  vm.runInContext('settleReportRewards(Date.now() + 86400000)', ctx);
  assert.deepEqual(await wallets(), [before[0], before[1] + 6144]);
});

test('北京日界补结，失败款直接入池，无正贡献不补贴，次日仅释放新增等额结转', async t => {
  const { request, players: [a, b], db } = await game(t);
  const today = Math.floor((Date.now() + 28800000) / 86400000) * 86400000 - 28800000;
  const day = offset => new Date(today + offset * 86400000 + 28800000).toISOString().slice(0, 10);
  db.run('DELETE FROM report_pool_days');
  db.run("UPDATE meta SET value = ? WHERE key = 'reportRewardDay'", day(-4));
  for (const [offset, amount] of [[-3, 60000], [-2, 20000], [-1, 13000]]) {
    db.run('INSERT INTO report_pool_deposits VALUES (?, ?, ?)', day(offset), today + offset * 86400000, amount);
  }
  db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES ('ok', ?, 'owner','host',NULL,?,10000,1)", a.player.id, today - 1);
  const before = (await request('me', a.token)).player.coins;
  const rank = await request('leaderboard', a.token);
  assert.equal((await request('me', a.token)).player.coins - before, 20000);
  assert.deepEqual({ ...db.get('SELECT opening, added, released, subsidy, paid, closing FROM report_pool_days ORDER BY day DESC LIMIT 1') },
    { opening: 80000, added: 20000, released: 20000, subsidy: 0, paid: 20000, closing: 80000 });
  assert.equal((await request('leaderboard', b.token)).todayPoolSummary.opening, 80000);
  assert.deepEqual((await request('ledger', a.token)).list.filter(r => r.type === 'REPORT_REWARD').map(r => r.amount), [20000]);
});

test('分红完成标记写入失败，重启回滚重试，旧权益不重发，补贴和尾差逐日核算', async t => {
  const { request, players: [a, b], db, restart } = await game(t);
  const before = (await request('me', a.token)).player.coins;
  const today = Math.floor((Date.now() + 28800000) / 86400000) * 86400000 - 28800000;
  const day = offset => new Date(today + offset * 86400000 + 28800000).toISOString().slice(0, 10);
  db.run('DELETE FROM report_pool_days');
  db.run("UPDATE meta SET value = ? WHERE key = 'reportRewardDay'", day(-3));
  for (const [offset, amount] of [[-3, 20000], [-2, 986], [-1, 2987]]) {
    const time = today + offset * 86400000;
    db.run('INSERT INTO report_pool_deposits VALUES (?, ?, ?)', day(offset), time, amount);
    for (const {player} of [a, b]) {
      db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES (?, ?, 'owner','host',NULL,?,10,2)", day(offset) + player.id, player.id, time);
    }
  }
  db.run(`CREATE TRIGGER stop_payout BEFORE INSERT ON meta WHEN NEW.key = 'reportRewardDay'
    BEGIN SELECT RAISE(ABORT, 'power failure'); END`);
  const failed = restart();
  assert.equal((await request('me', a.token)).player.coins, before);
  assert.equal((await request('ledger', a.token)).list.filter(r => r.type === 'REPORT_REWARD').length, 0);
  failed.run('DROP TRIGGER stop_payout');
  const retried = restart();
  assert.deepEqual(retried.all('SELECT day,opening,added,subsidy,paid,closing FROM report_pool_days ORDER BY day')
    .map(r => Object.values(r)), [[day(-2), 0, 1000, 1000, 2000, 0], [day(-1), 0, 3001, 0, 3000, 1]]);
  restart();
  for (const p of [a, b]) {
    assert.equal((await request('me', p.token)).player.coins, before + 2500);
    const ledger = (await request('ledger', p.token)).list;
    assert.deepEqual(ledger.filter(r => r.type === 'REPORT_REWARD').map(r => r.amount), [1500, 1000]);
    const rank = await request('leaderboard', p.token);
    assert.equal(rank.todayPoolSummary.opening, 1);
    assert.equal(rank.todayPoolSummary.closing, 1);
  }
});

test('25 万均衡车普通位 4 小时分段计息和一次结清均为 14570', async t => {
  const { request, players: [a,b], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('cars/buy', a.token, { modelId: 'm04' });
  const car = (await request('cars', a.token)).cars.find(c => c.modelId === 'm04');
  const slot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 1);
  const target = { carId: car.id, slotId: slot.id };
  for (const split of [false, true]) {
    db.run('DELETE FROM lot_cooldowns');
    await request('park', a.token, target);
    const start = Date.now() - (split ? 90 : 240) * 60000;
    db.run('UPDATE cars SET parkedAt=?, lastSettleAt=?, factor=10000 WHERE id=?', start, start, car.id);
    if (split) {
      await request('admin/settle', adminToken, {});
      assert.equal((await request('cars', a.token)).cars.find(c => c.id === car.id).settledMinutes, 90);
      db.run('UPDATE cars SET parkedAt=parkedAt-9000000, lastSettleAt=lastSettleAt-9000000 WHERE id=?', car.id);
    }
    assert.equal((await request('unpark', a.token, target)).income, 14570);
  }
});

test('激进车贴条止损按本次收入封顶，报价、分成、钱包与流水一致', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a,b], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 3000000 });
  await request('cars/buy', a.token, { modelId: 'm26' });
  const car = (await request('cars', a.token)).cars.find(c => c.modelId === 'm26');
  const slot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 1);
  const target = { carId: car.id, slotId: slot.id };
  for (const [hours, expected] of [[8,85875], [10,100187], [12,114500], [15,114500]]) {
    db.run('DELETE FROM lot_cooldowns');
    db.run('UPDATE slots SET lastTicketAt=0 WHERE id=?', slot.id);
    await request('park', a.token, target);
    const start = Date.now() - hours * 3600000;
    db.run('UPDATE cars SET parkedAt=?, lastSettleAt=?, factor=10000 WHERE id=?', start, start, car.id);
    const preview = (await request('slots', b.token)).slots.find(s => s.id === slot.id).car.ticketPenalty;
    const before = (await request('me', a.token)).player.coins;
    const result = await request('ticket', b.token, target);
    assert.equal(result.fine, expected);
    assert.equal(preview.hostFine, expected);
    assert.equal(result.hostReward, Math.floor(expected * 0.85));
    assert.equal((await request('me', a.token)).player.coins, before + 114500 - expected);
    const ledger = (await request('ledger', a.token)).list;
    assert.equal(ledger.find(e => e.type === 'TICKET_FINE').amount, -expected);
    assert.equal(ledger.find(e => e.type === 'PARK_INCOME').amount, 114500);
  }
});

test('路人免费举报与随手拍按止损后金额扣款，现场奖励以实扣为准', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a,b,c,d], db, adminToken } = await game(t, { fixedRoll: 0.5 });
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 3000000 });
  await request('admin/players/' + d.player.id + '/adjust', adminToken, { amount: 100000 });
  await request('shop/buy', d.token, { itemId: 'bounty' });
  await request('cars/buy', a.token, { modelId: 'm26' });
  const car = (await request('cars', a.token)).cars.find(c => c.modelId === 'm26');
  const slot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 1);
  const target = { carId: car.id, slotId: slot.id };
  for (const [hours, expected] of [[8,68700], [10,91600]]) {
    db.run('DELETE FROM lot_cooldowns');
    await request('park', a.token, target);
    const start = Date.now() - hours * 3600000;
    db.run('UPDATE cars SET parkedAt=?, lastSettleAt=?, factor=10000 WHERE id=?', start, start, car.id);
    const preview = (await request('slots', c.token)).slots.find(s => s.id === slot.id).car.ticketPenalty;
    const before = (await request('me', a.token)).player.coins;
    const result = hours === 8 ? await request('report', c.token, target)
      : await request('items/use', d.token, { itemId: 'bounty', targetId: slot.id, carId: car.id });
    assert.equal(result.fine, expected);
    if (hours === 8) {
      assert.equal(preview.report.fine, expected);
      assert.equal(result.instantReward, preview.report.instantReward);
    } else assert.equal(preview.bountyFine, expected);
    assert.equal((await request('me', a.token)).player.coins, before + 114500 - expected);
    assert.ok((await request('ledger', a.token)).list.some(e => e.type === 'REPORT_FINE' && e.amount === -expected));
  }
});

test('同车重停后旧页面的取车、执法和加急单均不能操作新停放', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a,b,c], db, adminToken } = await game(t);
  const carId = (await request('cars', a.token)).cars[0].id;
  const slotId = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id).id;
  const target = { carId, slotId };
  const { parkingId, event } = await request('park', a.token, target);
  assert.equal(event.parkingId, parkingId);
  assert.ok(parkingId);
  const stale = { ...target, parkingId };
  await request('unpark', a.token, stale);
  await request('unpark', a.token, stale, 409);
  db.run('DELETE FROM lot_cooldowns');
  const next = await request('park', a.token, target);
  assert.notEqual(next.parkingId, parkingId);
  db.run('UPDATE cars SET parkedAt = ? WHERE id = ?', Date.now() - 9*3600000, carId);
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 100000 });
  await request('shop/buy', c.token, { itemId: 'bounty' });
  const balances = () => Promise.all([a,b,c].map(async p => (await request('me',p.token)).player.coins));
  const before = await balances();
  for (const id of [parkingId, undefined]) {
    const body = { ...target, parkingId: id };
    await request('unpark', a.token, body, 409);
    await request('unpark-all', a.token, { parkingIds: id && [id] }, 409);
    await request('ticket', b.token, body, 409);
    await request('report', c.token, body, 409);
    await request('items/use', c.token, { itemId: 'bounty', targetId: slotId, parkingId: id }, 409);
  }
  assert.deepEqual(await balances(), before);
  const lots = await request('slots', c.token);
  assert.equal(lots.reportCooldownUntil, 0);
  assert.equal(lots.slots.find(s => s.id === slotId).car.parkingId, next.parkingId);
  assert.equal((await request('cars', a.token)).cars[0].parkingId, next.parkingId);
  const penalty = lots.slots.find(s => s.id === slotId).car.ticketPenalty;
  await request('items/use', c.token, { itemId: 'bounty', targetId: slotId, parkingId: next.parkingId,
    reportStage: penalty.report.stage, bountyPrice: penalty.bounty.paidPrice });
  await request('park', c.token, { slotId, carId: (await request('cars', c.token)).cars[0].id });
  await request('ticket', b.token, { ...target, parkingId: next.parkingId }, 409);
});

test('迟到的取车请求先按体验车到期时刻结算，拒绝请求也不撤销回收', async t => {
  const { request, players: [owner, host], db, adminToken } = await game(t);
  await request('admin/players/batch', adminToken, {
    action: 'gift', playerIds: [owner.player.id], modelId: 'm26', expiresAt: Date.now() + 3600000
  });
  const carId = (await request('cars', owner.token)).cars.find(car => car.modelId === 'm26').id;
  const slotId = (await request('slots', owner.token)).slots.find(s => s.ownerId === host.player.id).id;
  const { parkingId } = await request('park', owner.token, { carId, slotId });
  const expiry = Date.now() - 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ?, accruedCoin = 125, expiresAt = ? WHERE id = ?',
    expiry - 59000, expiry - 59000, expiry, carId);
  const body = { carId, slotId, parkingId };
  await request('unpark', owner.token, body, 409);
  await request('unpark', owner.token, body, 409);
  const rows = (await request('ledger', owner.token)).list.filter(row => row.type === 'PARK_INCOME');
  assert.deepEqual(rows.map(row => [row.amount, row.createdAt]), [[125, expiry]]);
  assert.equal((await request('parking-history', host.token)).list[0].leftAt, expiry);
  assert.ok(!(await request('cars', owner.token)).cars.some(car => car.id === carId));
});

test('A 车主动拜访在雷达曝光前开放早报，旺位与低调位分别到 7 和 7.5 小时转大肥鱼', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c], db, adminToken } = await game(t, { fixedRoll: 0 });
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('cars/buy', a.token, { modelId: 'm05' });
  const carId = (await request('cars', a.token)).cars.find(car => car.modelId === 'm05').id;
  for (const [index, open, radar, full] of [[0, 180, 300, 420], [1, 240, 360, 450]]) {
    const slotId = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === index).id;
    await request('park', a.token, { carId, slotId });
    const quote = async minutes => {
      const at = Date.now() - minutes * 60000;
      db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', at, at, carId);
      return (await request('slots', c.token)).slots.find(s => s.id === slotId).car.ticketPenalty.report;
    };
    const q = await quote(open - 1);
    assert.deepEqual([q.minMinutes, q.radarMinutes, q.fullMinutes], [open, radar, full]);
    assert.equal(q.reportable, false);
    const start = await quote(open);
    assert.equal(start.reportable, true);
    assert.ok(Math.abs(start.successRate - 0.32) < 1e-9);
    assert.equal(start.poolCredit, 0);
    assert.equal((await quote(full - 1)).isBigFish, false);
    assert.equal((await quote(full)).isBigFish, true);
    await request('unpark', a.token, { carId, slotId });
    db.run('DELETE FROM lot_cooldowns');
  }
});

test('分红估计只计本次成功后自己的份额增量，实际举报与预览一致', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c, d], db } = await game(t, { fixedRoll: 0 });
  const carId = (await request('cars', a.token)).cars[0].id;
  const slotId = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0).id;
  await request('park', a.token, { carId, slotId });
  for (const p of [c, d]) {
    db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES (?, ?, 'owner','host',NULL,?,10000,10000)",
      'rb_' + p.player.id, p.player.id, Date.now());
  }
  const at = Date.now() - 480 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', at, at, carId);
  const q = (await request('slots', c.token)).slots.find(s => s.id === slotId).car.ticketPenalty.report;
  assert.ok(q.estimatedDividendDelta > 0);
  const result = await request('report', c.token, { slotId, carId });
  assert.equal(result.poolCredit, q.poolCredit);
  const after = (await request('leaderboard', c.token)).todayReports.find(r => r.id === c.player.id);
  assert.equal(after.reward, 7000 + q.estimatedDividendDelta);
});

test('同一次停放跨过大肥鱼门槛，旧早报确认失效，重新确认后才扣款', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c], db } = await game(t, { fixedRoll: 0 });
  const carId = (await request('cars', a.token)).cars[0].id;
  const slotId = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0).id;
  const { parkingId } = await request('park', a.token, { carId, slotId });
  const preview = async minutes => {
    const at = Date.now() - minutes * 60000;
    db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', at, at, carId);
    return (await request('slots', c.token)).slots.find(s => s.id === slotId).car.ticketPenalty.report;
  };
  const early = await preview(359);
  const full = await preview(360);
  await request('report', c.token, { carId, slotId, parkingId, reportStage: early.stage }, 409);
  const result = await request('report', c.token, { carId, slotId, parkingId, reportStage: full.stage });
  assert.equal(result.isBigFish, true);
  assert.equal(result.fine, full.fine);
});

test('幻影低调位 8 小时免费举报保留此前到手峰值，赏金和分红按实扣计算', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [owner, host, reporter], db, adminToken } = await game(t, { fixedRoll: 0 });
  await request('admin/players/batch', adminToken, {
    action: 'gift', playerIds: [owner.player.id], modelId: 'm15', expiresAt: Date.now() + 24 * 3600000
  });
  const carId = (await request('cars', owner.token)).cars.find(c => c.modelId === 'm15').id;
  const slotId = (await request('slots', owner.token)).slots.find(s => s.ownerId === host.player.id && s.index === 1).id;
  await request('park', owner.token, { carId, slotId });
  const start = Date.now() - 480 * 60000;
  db.run('UPDATE cars SET parkedAt=?, lastSettleAt=?, factor=10000 WHERE id=?', start, start, carId);
  const coins = async player => (await request('me', player.token)).player.coins;
  const before = await coins(owner);
  const balance = await coins(reporter);
  const { report, bountyFine } = (await request('slots', reporter.token)).slots.find(s => s.id === slotId).car.ticketPenalty;
  assert.equal(bountyFine, 70850);
  assert.equal(report.fine, 67618);
  assert.equal(report.instantReward, 30428);
  assert.equal(report.poolBasis, 24148);
  assert.equal(report.poolCredit, 39844);
  const result = await request('report', reporter.token, { carId, slotId });
  assert.equal(result.fine, report.fine);
  assert.equal(result.poolCredit, report.poolCredit);
  // 04:00–12:00 含 4h 夜间，限时体验均衡车按半档（13%）照常发放夜间巡航补贴 8,814
  assert.equal(await coins(owner), before + 67982 + 8814);
  assert.equal(await coins(reporter), balance + 30428);
});

test('普通失败风险在报价中列明，余额不足时即使抽中成功也拒绝且不新增冷却', async t => {
  const { request, players: [a, b, c], db } = await game(t, { fixedRoll: 0 });
  const carId = (await request('cars', a.token)).cars[0].id;
  const slotId = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0).id;
  await request('park', a.token, { carId, slotId });
  const start = Date.now() - 180 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', start, start, carId);
  const quote = (await request('slots', c.token)).slots.find(s => s.id === slotId).car.ticketPenalty.report;
  assert.ok(quote.failureFine >= 320);
  assert.match((await request('report', c.token, { carId, slotId }, 400)).error, /余额不足/);
  const lots = await request('slots', c.token);
  assert.equal(lots.reportCooldownUntil, 0);
  assert.equal(lots.slots.find(s => s.id === slotId).car.id, carId);
  assert.deepEqual((await request('ledger', c.token)).list, []);
  assert.equal((await request('leaderboard', a.token)).todayPoolSummary.added, 0);
});

test('普通失败回滚后可重试，隐匿跨重启、每次停放最多两次、换车仍受配对限制', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T10:00:00+08:00') });
  const { request, players: [a, b, c, d], db, adminToken, restart } = await game(t, { fixedRoll: 0.99 });
  const { codes } = await request('admin/invites', adminToken, { count: 1 });
  const e = await request('auth/register', null, { inviteCode: codes[0], username: '经五', pin: '1234' });
  for (const actor of [a, c, d, e]) {
    await request('admin/players/' + actor.player.id + '/adjust', adminToken, { amount: 100000 });
  }
  await request('cars/buy', a.token, { modelId: 'm02' });
  const cars = (await request('cars', a.token)).cars;
  const slotId = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0).id;
  const target = { carId: cars.find(car => car.modelId === 'm01').id, slotId };
  const slot = async actor => (await request('slots', actor.token)).slots.find(s => s.id === slotId).car;
  await request('park', a.token, target);
  t.mock.timers.tick(180 * 60000);
  const wallet = async actor => (await request('me', actor.token)).player.coins;
  const before = await wallet(a);
  db.run("CREATE TRIGGER stop_failure BEFORE INSERT ON feed WHEN NEW.type = 'REPORT_FAIL' BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await request('report', c.token, target, 500);
  assert.equal(await wallet(c), 100000);
  assert.equal(await wallet(a), before);
  assert.equal((await request('slots', c.token)).reportCooldownUntil, 0);
  assert.equal((await request('leaderboard', a.token)).todayPoolSummary.added, 0);
  db.run('DROP TRIGGER stop_failure');
  const first = await request('report', c.token, target);
  assert.equal(first.hiddenUntil, Date.now() + 3600000);
  restart();
  t.mock.timers.tick(30 * 60000);
  assert.equal((await request('slots', c.token)).reportCooldownUntil, 0);
  assert.equal((await slot(d)).hiddenUntil - Date.now(), 30 * 60000);
  assert.equal((await slot(d)).ticketPenalty.report.reportable, false);
  assert.equal((await request('cars', a.token)).cars.find(car => car.id === target.carId).hiddenUntil, first.hiddenUntil);
  await request('report', d.token, target, 409);
  t.mock.timers.tick(30 * 60000);
  assert.equal((await request('report', d.token, target)).hiddenUntil, Date.now() + 3600000);
  t.mock.timers.tick(60 * 60000);
  const third = await request('report', e.token, target);
  assert.equal(third.hiddenUntil, 0);
  assert.equal(await wallet(e), 100000 - third.failureFine);
  await request('unpark', a.token, target);
  t.mock.timers.tick(5 * 60000);
  target.carId = cars.find(car => car.modelId === 'm02').id;
  await request('park', a.token, target);
  t.mock.timers.tick(240 * 60000);
  const paired = await request('report', c.token, target);
  assert.equal(paired.hiddenUntil, 0);
  assert.equal(await wallet(c), 100000 - first.failureFine - paired.failureFine);
  assert.ok((await request('report', e.token, target)).hiddenUntil > Date.now());
  assert.ok((await request('ticket', b.token, target)).fine > 0);
});

async function parkedAggressiveCar(t, hour, roll, shield = false) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T' + hour + ':00+08:00') });
  const fixture = await game(t, { fixedRoll: roll });
  const { request, players: [owner, host, reporter], adminToken } = fixture;
  await request('admin/players/' + owner.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('cars/buy', owner.token, { modelId: 'm17' });
  const carId = (await request('cars', owner.token)).cars.find(c => c.modelId === 'm17').id;
  const slotId = (await request('slots', owner.token)).slots.find(s => s.ownerId === host.player.id && s.index === 0).id;
  const target = { carId, slotId };
  await request('park', owner.token, target);
  if (shield) {
    await request('shop/buy', owner.token, { itemId: 'shield' });
    await request('items/use', owner.token, { itemId: 'shield', targetId: carId });
  }
  const car = async () => (await request('slots', reporter.token)).slots.find(s => s.id === slotId).car;
  return { ...fixture, target, car };
}

test('午夜首个车场报价计入昨日结转，与同日报价和分红实发一致', async t => {
  const { request, car, target, players: [,, reporter], db, adminToken } = await parkedAggressiveCar(t, '15:30', 0);
  await request('admin/players/' + reporter.player.id + '/adjust', adminToken, { amount: 50000 });
  db.run("INSERT INTO report_pool_deposits VALUES ('prior', ?, 60000)", Date.now());
  t.mock.timers.tick(510 * 60000);
  const predicted = (await car()).ticketPenalty.report.estimatedDividendDelta;
  assert.ok((await request('report', reporter.token, target)).poolCredit > 0);
  const afterReport = (await request('me', reporter.token)).player.coins;
  const rank = await request('leaderboard', reporter.token);
  assert.equal(rank.todayPoolSummary.opening, 60000);
  assert.ok(rank.todayPoolSummary.released > 0);
  assert.equal(predicted, rank.todayReports.find(row => row.id === reporter.player.id).reward);
  t.mock.timers.tick(24 * 3600000);
  await request('leaderboard', reporter.token);
  assert.equal((await request('me', reporter.token)).player.coins - afterReport, predicted);
});

test('午夜首个首页请求结算分红后返回到账的钱包', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T23:59:00+08:00') });
  const { request, players: [reporter], db } = await game(t);
  db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES ('paid-at-midnight',?,'o','h',NULL,?,1000,1000)", reporter.player.id, Date.now());
  t.mock.timers.tick(60000);
  const boot = await request('bootstrap?scope=core', reporter.token);
  assert.equal(boot.account.player.coins, 700);
  assert.equal((await request('me', reporter.token)).player.coins, 700);
});

test('夜间（00:00–08:00）二次函数曲线仅影响路人，与激进车闪避独立相乘，04:00 最深且 08:00 恢复白天', async t => {
  // 20:00 停入，+4h 到次日 00:00（刚入夜，已停 4h），再推进到 08:00；使用大肥鱼（停满 7h）测试 00:00–08:00
  const { request, car, target, players: [, host] } = await parkedAggressiveCar(t, '17:00', 0);
  t.mock.timers.tick(420 * 60000); // 来到次日 00:00，已停 7h（旺位 A 车大肥鱼）
  const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-6, value + ' vs ' + expected);
  const snapshots = {};
  for (let h = 0; h <= 8; h++) {
    const { report: q, hostFine, bountyFine } = (await car()).ticketPenalty;
    snapshots[h] = { q, hostFine, bountyFine };
    near(q.successRate + q.failureRate + q.driftRate, 1);
    assert.equal(q.driftRate, 0.25);
    if (h < 8) {
      const u = (h - 4) / 4;
      const u2 = u * u;
      const d = 1 - u2;
      const expectedCap = 0.40 + 0.35 * u2;
      const expectedReward = 0.55 + 0.30 * u2;
      const expectedFailMult = 1.15 + 0.60 * d;
      near(q.nightSuccessCap, expectedCap);
      near(q.successRate, 0.75 * expectedCap);
      near(q.nightMultiplier, expectedReward);
      near(q.nightFailFineMultiplier, expectedFailMult);
      assert.ok(q.successRate <= 0.75);
      assert.equal(bountyFine, Math.round(hostFine * q.nightMultiplier));
    } else {
      assert.equal(q.isNight, false);
      near(q.successRate, 0.75);
      near(q.nightMultiplier, 1);
      near(q.nightFailFineMultiplier, 1);
    }
    if (h < 8) t.mock.timers.tick(60 * 60000);
  }
  // 验证对称性与单调性：04:00 谷底成功率/收益、峰值失败罚款
  assert.ok(snapshots[0].q.successRate > snapshots[2].q.successRate && snapshots[2].q.successRate > snapshots[4].q.successRate);
  near(snapshots[2].q.successRate, snapshots[6].q.successRate);
  assert.ok(snapshots[4].q.failureFine > snapshots[2].q.failureFine && snapshots[2].q.failureFine > snapshots[0].q.failureFine);
  // 车位主贴条不受夜间影响
  const latest = (await car()).ticketPenalty;
  assert.equal((await request('ticket', host.token, target)).fine, latest.hostFine);
});

test('甩尾只发生一次，重启保留 60 分钟免疫和 15 分钟冷却，零余额无扣款或安慰金', async t => {
  const { request, car, target, players: [a, , c, d], restart } = await parkedAggressiveCar(t, '01:30', 0.95);
  t.mock.timers.tick(420 * 60000);
  const current = await car();
  assert.equal(current.ticketPenalty.report.failureFine, 0);
  const result = await request('report', c.token, target);
  assert.equal(result.drifted, true);
  assert.equal(result.reportCooldownUntil, Date.now() + 900000);
  assert.equal(result.driftUntil, Date.now() + 3600000);
  restart();
  assert.equal((await request('slots', c.token)).reportCooldownUntil, result.reportCooldownUntil);
  assert.deepEqual((await request('ledger', c.token)).list, []);
  assert.equal((await request('me', c.token)).player.coins, 0);
  assert.equal((await request('cars', a.token)).cars.find(r => r.id === target.carId).driftUntil, result.driftUntil);
  assert.deepEqual((await request('leaderboard', c.token)).todayReports, []);
  assert.equal((await car()).hiddenUntil, 0);
  assert.equal((await car()).ticketPenalty.report.reportable, false);
  await request('report', c.token, target, 429);
  t.mock.timers.tick(3599999);
  await request('report', d.token, target, 409);
  t.mock.timers.tick(1);
  assert.equal((await car()).parkingId, current.parkingId);
  assert.equal((await car()).ticketPenalty.report.successRate, 1);
  const ok = await request('report', c.token, target);
  assert.ok(ok.instantReward > 0);
  assert.equal(await car(), null);
  t.mock.timers.tick(300000);
  await request('park', a.token, target);
  t.mock.timers.tick(420 * 60000);
  assert.equal((await car()).ticketPenalty.report.driftRate, 0.25);
});

test('夜班大肥鱼抽中普通失败仍保留甩尾，不影响车位主贴条', async t => {
  // 19:00 停入 + 8h = 次日 03:00（夜间深段，u = -0.25, u2 = 0.0625, successCap = 0.421875）
  const { request, car, target, players: [, b, c, d], adminToken, setRoll } = await parkedAggressiveCar(t, '19:00', 0.60);
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 100000 });
  t.mock.timers.tick(480 * 60000);
  const q = (await car()).ticketPenalty.report;
  assert.equal(q.driftRate, 0.25);
  assert.ok(Math.abs(q.successRate - 0.75 * 0.421875) < 1e-6);
  assert.ok(Math.abs(q.failureRate - 0.75 * (1 - 0.421875)) < 1e-6);
  const failed = await request('report', c.token, target);
  assert.equal(failed.failureFine, q.failureFine);
  assert.equal((await car()).driftUntil, 0);
  // 推进 1.5h 来到 04:30（仍在夜间，隐匿已解除，d 零余额不足以支付夜间失败罚款）
  t.mock.timers.tick(90 * 60000);
  await request('report', d.token, target, 400);
  await request('admin/players/' + d.player.id + '/adjust', adminToken, { amount: 100000 });
  setRoll(0.95);
  assert.equal((await request('report', d.token, target)).drifted, true);
  const fine = (await car()).ticketPenalty.hostFine;
  assert.equal((await request('ticket', b.token, target)).fine, fine);
});

test('夜班早报成功率受夜间二次曲线压低，暗盾不改变公开报价并优先于失败余额预检和甩尾', async t => {
  // 21:00 停入，+389m = 次日 03:29（夜间早报），+60m = 次日 04:29（夜间大肥鱼）
  const { request, car, target, players: [,, c] } = await parkedAggressiveCar(t, '21:00', 0.95, true);
  t.mock.timers.tick(389 * 60000);
  const earlyNight = (await car()).ticketPenalty.report;
  assert.equal(earlyNight.isNight, true);
  assert.ok(earlyNight.successRate < 0.40);
  t.mock.timers.tick(60 * 60000);
  const before = await car();
  assert.equal(before.activeShield, null);
  assert.equal(before.myEffect, undefined);
  assert.equal(before.ticketPenalty.report.driftRate, 0.25);
  assert.ok(before.ticketPenalty.report.failureRate > 0.40);
  assert.ok(before.ticketPenalty.report.failureFine > 0);
  assert.equal((await request('me', c.token)).player.coins, 0);
  const shield = await request('report', c.token, target);
  assert.equal(shield.shielded, true);
  assert.ok(shield.consolation > 0);
  assert.equal((await car()).driftUntil, 0);
  assert.equal((await request('slots', c.token)).reportCooldownUntil, 0);
});

test('夜间随手拍被拒不扣库存，08:00 进入白天后可绕过甩尾免疫和举报冷却实扣', async t => {
  // 23:30 停入 + 8h = 次日 07:30（夜间 u = 0.875, u2 = 0.765625, rewardMultiplier = 0.779688）
  const { request, car, target, players: [,, c], adminToken } = await parkedAggressiveCar(t, '23:30', 0.95);
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 100000 });
  await request('shop/buy', c.token, { itemId: 'bounty' });
  t.mock.timers.tick(480 * 60000);
  assert.ok((await request('report', c.token, target)).drifted);
  const nightPenalty = (await car()).ticketPenalty;
  assert.equal(nightPenalty.report.isNight, true);
  assert.equal(nightPenalty.report.reportable, false);
  assert.equal(nightPenalty.bounty.nightBlocked, true);
  await request('items/use', c.token, { itemId: 'bounty', targetId: target.slotId }, 400);
  assert.ok(await car());

  // 推进 30 分钟到 08:00（白天），此时仍处于 60 分钟甩尾免疫期，随手拍可绕过甩尾免疫直接实扣
  t.mock.timers.tick(30 * 60000);
  const dayPenalty = (await car()).ticketPenalty;
  assert.equal(dayPenalty.report.isNight, false);
  assert.equal(dayPenalty.report.reportable, false);
  assert.equal(dayPenalty.bounty.nightBlocked, false);
  const result = await request('items/use', c.token, { itemId: 'bounty', targetId: target.slotId });
  assert.equal(result.fine, dayPenalty.bountyFine);
  assert.equal(await car(), null);
});

test('早举报 4 档梯度惩罚：罚款与冷却递增、溢价入市政金库、连带扣减当日分红贡献，且大肥鱼夜间失败不叠层', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T08:00:00+08:00') });
  const { request, players: [a, b, c], db, adminToken, setRoll } = await game(t, { fixedRoll: 0.0 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 200000 });
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const target = { carId: carA.id, slotId: bSlot0.id };

  // 先让 c 成功举报一条 6h 大肥鱼，获得当日初始分红贡献
  await request('park', a.token, target);
  t.mock.timers.tick(360 * 60000);
  const bigRes = await request('report', c.token, target);
  assert.equal(bigRes.isBigFish, true);
  const initialCredit = bigRes.poolCredit;
  assert.ok(initialCredit > 0);
  const bigTaxRow = db.get("SELECT sum(amount) AS total FROM municipal_treasury WHERE sourceType = 'REPORT_TAX'");
  assert.ok(bigTaxRow.total > 0);

  // 清冷却并切换为必失败，测试连续 4 次早举报失败梯度
  setRoll(0.99);
  const expectedTiers = [
    { tier: 1, mult: 1.0, cd: 30, creditRate: 0 },
    { tier: 2, mult: 1.8, cd: 50, creditRate: 0.15 },
    { tier: 3, mult: 2.8, cd: 80, creditRate: 0.30 },
    { tier: 4, mult: 4.0, cd: 120, creditRate: 0.50 }
  ];
  let remainCredit = initialCredit;
  let totalMunicipalPenalty = 0;

  for (const exp of expectedTiers) {
    db.run('DELETE FROM lot_cooldowns');
    db.run('DELETE FROM report_hides');
    db.run("DELETE FROM active_effects WHERE effectType = 'REPORT_FAIL_CD'");
    db.run('UPDATE reports SET createdAt = createdAt - 3600000 WHERE reporterId = ?', c.player.id);
    await request('park', a.token, target);
    const tEarly = Date.now() - 285 * 60000;
    db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', tEarly, tEarly, carA.id);

    const quote = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.report;
    assert.equal(quote.failTier, exp.tier);
    assert.equal(quote.failMultiplier, exp.mult);
    assert.equal(quote.failCooldownMinutes, exp.cd);
    assert.equal(quote.failCreditPenaltyRate, exp.creditRate);
    assert.equal(quote.failureFine, Math.round(quote.baseFailureFine * exp.mult));

    const failed = await request('report', c.token, target);
    assert.equal(failed.failed, true);
    assert.equal(failed.failTier, exp.tier);
    assert.equal(failed.failCooldownMinutes, exp.cd);
    assert.equal(failed.reportCooldownUntil, Date.now() + exp.cd * 60000);
    // 车主补偿只按基础 1× 的一半封顶，不因梯度溢价放大
    assert.equal(failed.compensation, Math.floor(quote.baseFailureFine / 2));
    assert.equal(failed.poolDeposit, quote.baseFailureFine - failed.compensation);

    const expectedCreditLoss = Math.floor(remainCredit * exp.creditRate);
    assert.equal(failed.creditPenalty, expectedCreditLoss);
    remainCredit -= expectedCreditLoss;
    totalMunicipalPenalty += Math.max(0, quote.failureFine - quote.baseFailureFine);

    // 核对今日分红榜中的有效贡献已实时扣减
    const lb = await request('leaderboard', c.token);
    const myBoard = lb.todayReports.find(r => r.id === c.player.id);
    assert.equal(myBoard.totalCredit, remainCredit);
    await request('unpark', a.token, target);
  }

  // 处罚封顶第 4 档：第 5 次失败罚款/冷却/扣贡献不再递增，但失败次数继续累计并在文案中体现
  db.run('DELETE FROM lot_cooldowns');
  db.run('DELETE FROM report_hides');
  db.run("DELETE FROM active_effects WHERE effectType = 'REPORT_FAIL_CD'");
  db.run('UPDATE reports SET createdAt = createdAt - 3600000 WHERE reporterId = ?', c.player.id);
  await request('park', a.token, target);
  const tEarly5 = Date.now() - 285 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', tEarly5, tEarly5, carA.id);
  const quote5 = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.report;
  assert.equal(quote5.failTier, 4);
  assert.equal(quote5.failCountToday, 4);
  assert.equal(quote5.failMultiplier, 4.0);
  assert.equal(quote5.failCooldownMinutes, 120);
  const fail5 = await request('report', c.token, target);
  assert.equal(fail5.failed, true);
  assert.equal(fail5.failTier, 4);
  assert.equal(fail5.failMultiplier, 4.0);
  assert.equal(fail5.failCooldownMinutes, 120);
  assert.equal(fail5.dailyEarlyFailCount, 5, '失败次数应继续累计到 5');
  assert.ok(fail5.message.includes('今日第 5 次'), '失败提示应显示真实累计次数: ' + fail5.message);
  const fail5Feed = db.get("SELECT text FROM feed WHERE type = 'REPORT_FAIL' ORDER BY rowid DESC LIMIT 1");
  assert.ok(fail5Feed && fail5Feed.text.includes('今日第 5 次早报翻车'), '播报应显示真实累计次数: ' + (fail5Feed || {}).text);
  assert.ok(fail5Feed.text.includes('已封顶第 4 档'), '播报应注明档位封顶: ' + (fail5Feed || {}).text);
  totalMunicipalPenalty += Math.max(0, quote5.failureFine - quote5.baseFailureFine);
  await request('unpark', a.token, target);

  // 验证梯度溢价全部进入市政金库
  const penaltyRow = db.get("SELECT sum(amount) AS total FROM municipal_treasury WHERE sourceType = 'REPORT_FAIL_PENALTY'");
  assert.equal(penaltyRow.total, totalMunicipalPenalty);
  assert.ok(totalMunicipalPenalty > 0);

  // 夜间大肥鱼失败（isBigFish = true）：固定按 1 档处理、不叠层、不扣分红贡献
  // 推进到次日 02:00（夜间）后重置早报计数为 4 以验证同日大肥鱼夜间失败不叠层
  t.mock.timers.tick(720 * 60000); // 来到次日北京时间 02:00（夜间）
  const nightDayKey = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  db.run('UPDATE players SET reportFailDay = ?, reportFailCount = 4 WHERE id = ?', nightDayKey, c.player.id);
  db.run('DELETE FROM lot_cooldowns');
  db.run('DELETE FROM report_hides');
  db.run("DELETE FROM active_effects WHERE effectType = 'REPORT_FAIL_CD'");
  await request('park', a.token, target);
  const tBigNight = Date.now() - 360 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', tBigNight, tBigNight, carA.id);
  const nightQuote = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.report;
  assert.equal(nightQuote.isBigFish, true);
  assert.equal(nightQuote.failTier, 1);
  assert.equal(nightQuote.failMultiplier, 1.0);
  assert.equal(nightQuote.failCooldownMinutes, 30);
  assert.equal(nightQuote.failCreditPenaltyRate, 0);
  // 夜间大肥鱼 B 车有 15% 雾夜隐匿（roll >= 0.85），roll = 0.70 落在普通失败区间
  setRoll(0.70);
  const nightFail = await request('report', c.token, target);
  assert.equal(nightFail.failed, true);
  assert.equal(nightFail.failTier, 1);
  assert.equal(nightFail.creditPenalty, 0);
  assert.equal(nightFail.dailyEarlyFailCount, 4);
});

test('市政金库数据层记录贴条市政税、举报留存与随手拍留存', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T10:00:00+08:00') });
  const { request, players: [a, b, c], db, adminToken } = await game(t, { fixedRoll: 0.0 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('shop/buy', c.token, { itemId: 'bounty' });
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const target = { carId: carA.id, slotId: bSlot0.id };

  // 1. 贴条产生 TICKET_TAX
  await request('park', a.token, target);
  t.mock.timers.tick(180 * 60000);
  const tk = await request('ticket', b.token, target);
  assert.ok(tk.taxBurned > 0);
  const ticketTax = db.get("SELECT sum(amount) AS total FROM municipal_treasury WHERE sourceType = 'TICKET_TAX'");
  assert.equal(ticketTax.total, tk.taxBurned);

  // 2. 随手拍产生 BOUNTY_TAX
  db.run('DELETE FROM lot_cooldowns');
  await request('park', a.token, target);
  t.mock.timers.tick(360 * 60000);
  const bt = await request('items/use', c.token, { itemId: 'bounty', targetId: bSlot0.id });
  assert.ok(bt.fine > 0);
  const bountyTax = db.get("SELECT sum(amount) AS total FROM municipal_treasury WHERE sourceType = 'BOUNTY_TAX'");
  assert.ok(bountyTax.total > 0);
});

test('头号宿敌合并统计贴条与举报罚金，选出造成总损失最高的玩家', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T10:00:00+08:00') });
  const { request, players: [a, b, c], db } = await game(t, { fixedRoll: 0.0 });
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const target = { carId: carA.id, slotId: bSlot0.id };

  // b 贴了 a 一次小条（停 30 分钟）
  await request('park', a.token, target);
  t.mock.timers.tick(30 * 60000);
  const tk = await request('ticket', b.token, target);
  assert.ok(tk.fine > 0);
  let meA = await request('me', a.token);
  assert.equal(meA.topRival.id, b.player.id);
  assert.equal(meA.topRival.ticketCount, 1);
  assert.equal(meA.topRival.reportCount, 0);

  // c 举报了 a 一条 6h 大肥鱼（罚金远大于 b 的小贴条），c 应成为 a 的新头号宿敌
  db.run('DELETE FROM lot_cooldowns');
  await request('park', a.token, target);
  t.mock.timers.tick(360 * 60000);
  const rp = await request('report', c.token, target);
  assert.ok(rp.fine > tk.fine);
  meA = await request('me', a.token);
  assert.equal(meA.topRival.id, c.player.id);
  assert.equal(meA.topRival.count, 1);
  assert.equal(meA.topRival.ticketCount, 0);
  assert.equal(meA.topRival.reportCount, 1);
  assert.equal(meA.topRival.totalFine, rp.fine);
  assert.equal(meA.topRival.receivedFine, rp.fine);
  assert.equal(meA.topRival.dealtFine, 0);
});

test('头号宿敌按双方损益差计算：复仇可扣减净仇恨直至销账并反超易位', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T10:00:00+08:00') });
  const { request, players: [a, b, c], db } = await game(t, { fixedRoll: 0.0 });
  const carA = (await request('cars', a.token)).cars[0];
  const carB = (await request('cars', b.token)).cars[0];
  const slots = (await request('slots', a.token)).slots;
  const aSlot0 = slots.find(s => s.ownerId === a.player.id && s.index === 0);
  const bSlot0 = slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const cSlot0 = slots.find(s => s.ownerId === c.player.id && s.index === 0);

  // 1) B 贴了 A 一张 6h 大条，A 对 B 产生初始净仇恨
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  t.mock.timers.tick(360 * 60000);
  const tkBA = await request('ticket', b.token, { carId: carA.id, slotId: bSlot0.id });
  assert.ok(tkBA.fine > 0);
  let meA = await request('me', a.token);
  assert.equal(meA.topRival.id, b.player.id);
  assert.equal(meA.topRival.totalFine, tkBA.fine);
  assert.equal(meA.topRival.receivedFine, tkBA.fine);
  assert.equal(meA.topRival.dealtFine, 0);
  assert.equal((await request('me', b.token)).topRival, null);

  // 2) A 反手贴了 B 一张 1h 小条（罚金小于 tkBA.fine），A 对 B 的净仇恨应扣减
  await request('park', b.token, { carId: carB.id, slotId: aSlot0.id });
  t.mock.timers.tick(60 * 60000);
  const tkAB1 = await request('ticket', a.token, { carId: carB.id, slotId: aSlot0.id });
  assert.ok(tkAB1.fine > 0 && tkAB1.fine < tkBA.fine);
  meA = await request('me', a.token);
  assert.equal(meA.topRival.id, b.player.id);
  assert.equal(meA.topRival.receivedFine, tkBA.fine);
  assert.equal(meA.topRival.dealtFine, tkAB1.fine);
  assert.equal(meA.topRival.revengeCount, 1);
  assert.equal(meA.topRival.totalFine, tkBA.fine - tkAB1.fine);
  // B 视角：B 净赚，不应把 A 算作宿敌
  assert.equal((await request('me', b.token)).topRival, null);

  // 3) A 再去 C 车场举报 B 的 6h 大肥鱼，使 A 给 B 造成的累计损失反超 tkBA.fine -> B 销账退出 A 的宿敌，A 成为 B 的头号宿敌
  db.run('DELETE FROM lot_cooldowns');
  await request('park', b.token, { carId: carB.id, slotId: cSlot0.id });
  t.mock.timers.tick(360 * 60000);
  const rpAB = await request('report', a.token, { carId: carB.id, slotId: cSlot0.id });
  assert.ok(tkAB1.fine + rpAB.fine > tkBA.fine);

  meA = await request('me', a.token);
  assert.equal(meA.topRival, null, '复仇金额超过原损失后，仇恨完全销账');

  const meB = await request('me', b.token);
  assert.ok(meB.topRival, '反超后，对方视角中自己应成为对方头号宿敌');
  assert.equal(meB.topRival.id, a.player.id);
  assert.equal(meB.topRival.receivedFine, tkAB1.fine + rpAB.fine);
  assert.equal(meB.topRival.dealtFine, tkBA.fine);
  assert.equal(meB.topRival.totalFine, tkAB1.fine + rpAB.fine - tkBA.fine);
});

test('举报期望差 PRD 端到端持久化、免责券/甩尾/大肥鱼隔离、重置清零及甩尾符过期展示对齐', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T10:00:00+08:00') });
  const { request, players: [a, b, c], db, adminToken, setRoll } = await game(t, { fixedRoll: 0.99 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 200000 });
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const target = { carId: carA.id, slotId: bSlot0.id };

  const resetReportEnv = async (minutesAgo) => {
    const parked = (await request('cars', a.token)).cars.find(x => x.id === carA.id);
    if (parked.status === 'PARKED') await request('unpark', a.token, target);
    db.run('DELETE FROM lot_cooldowns');
    db.run('DELETE FROM report_hides');
    db.run("DELETE FROM active_effects WHERE effectType = 'REPORT_FAIL_CD'");
    db.run('UPDATE reports SET createdAt = createdAt - 7200000 WHERE reporterId = ?', c.player.id);
    await request('park', a.token, target);
    const ts = Date.now() - minutesAgo * 60000;
    db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ?, driftUntil = 0, driftCount = 0 WHERE id = ?', ts, ts, carA.id);
  };

  // 1) 早举报失败提升 reportLuckBps，随后落在 [baseRate, boostedRate) 区间内成功并回调运气值
  await resetReportEnv(285);
  const quote1 = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.report;
  assert.equal(quote1.driftRate, 0);
  const expectedLuckAfterFail = Math.round(10000 * 0.25 * quote1.successRate);
  setRoll(0.99);
  const fail1 = await request('report', c.token, target);
  assert.equal(fail1.failed, true);
  assert.ok(Math.abs(fail1.successRate - quote1.successRate) < 1e-9, '返回给前端的成功率不应泄露隐藏 PRD 偏移');
  assert.equal(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, expectedLuckAfterFail);

  await resetReportEnv(285);
  const boostedRate = quote1.successRate + expectedLuckAfterFail / 10000;
  setRoll(quote1.successRate + 0.02);
  assert.ok(quote1.successRate + 0.02 < boostedRate);
  const winBoosted = await request('report', c.token, target);
  assert.ok(winBoosted.instantReward > 0);
  const luckAfterBoostedWin = expectedLuckAfterFail - Math.round(10000 * 0.25 * (1 - quote1.successRate));
  assert.equal(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, luckAfterBoostedWin);

  // 2) 低胜率成功压低 reportLuckBps，随后落在 [dampedRate, baseRate) 区间内失败
  db.run('UPDATE players SET reportLuckBps = 0 WHERE id = ?', c.player.id);
  await resetReportEnv(180);
  const qLow = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.report;
  setRoll(0.01);
  const winLow = await request('report', c.token, target);
  assert.ok(winLow.instantReward > 0);
  const negativeLuck = -Math.round(10000 * 0.25 * (1 - qLow.successRate));
  assert.equal(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, negativeLuck);

  await resetReportEnv(180);
  const dampedRate = Math.max(0.08, qLow.successRate + negativeLuck / 10000);
  assert.ok(dampedRate < qLow.successRate - 0.02);
  setRoll(qLow.successRate - 0.02);
  const failDamped = await request('report', c.token, target);
  assert.equal(failDamped.failed, true);

  // 3) 执法免责券失败不涨运气值
  const luckBeforeWaiver = db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps;
  db.run("INSERT OR REPLACE INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, 'report_waiver', 1, 0)", c.player.id);
  await resetReportEnv(285);
  setRoll(0.99);
  const failWaiver = await request('report', c.token, { ...target, useWaiver: true });
  assert.equal(failWaiver.failed, true);
  assert.equal(failWaiver.waiverApplied, true);
  assert.equal(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, luckBeforeWaiver);

  // 4) 白天大肥鱼必成不改运气值
  const luckBeforeBig = db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps;
  await resetReportEnv(360);
  setRoll(0.0);
  const bigOk = await request('report', c.token, target);
  assert.equal(bigOk.isBigFish, true);
  assert.equal(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, luckBeforeBig);

  // 5) 甩尾不改运气值，且 DRIFT_CHARM 过期后 /api/slots 预览与服务端 driftCount 判定一致
  db.run('UPDATE players SET reportLuckBps = 500 WHERE id = ?', c.player.id);
  db.run('DELETE FROM lot_cooldowns');
  db.run('DELETE FROM report_hides');
  db.run("DELETE FROM active_effects WHERE effectType = 'REPORT_FAIL_CD'");
  db.run('UPDATE reports SET createdAt = createdAt - 7200000 WHERE reporterId = ?', c.player.id);
  await request('cars/buy', a.token, { modelId: 'm01' });
  await request('park', a.token, target);
  db.run("INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt) VALUES ('dc_test', 'car', ?, ?, 'DRIFT_CHARM', '{}', ?, ?)",
    carA.id, a.player.id, Date.now() + 3600000, Date.now());
  const tCharm = Date.now() - 240 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ?, driftUntil = 0, driftCount = 0 WHERE id = ?', tCharm, tCharm, carA.id);
  const charmRes = await request('report', c.token, target);
  assert.equal(charmRes.driftCharmTriggered, true);
  assert.equal(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, 500);
  // 模拟 30m 免疫过期后（driftUntil > 0 且 <= now，driftCount 仍为 0）切换到夜间，确认预览接口也视为已用过甩尾
  db.run('UPDATE cars SET driftUntil = ?, driftCount = 0 WHERE id = ?', Date.now() - 1000, carA.id);
  t.mock.timers.setTime(Date.parse('2026-01-05T02:00:00+08:00'));
  const tNight = Date.now() - 420 * 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', tNight, tNight, carA.id);
  const nightSlotAfterCharm = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id);
  assert.equal(nightSlotAfterCharm.car.ticketPenalty.report.driftRate, 0, '甩尾符过期后展示接口应与实际判定一致，不再显示雾夜隐匿/甩尾');

  // 6) 管理台重置玩家清零 reportLuckBps
  assert.notEqual(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, 0);
  await request('admin/players/' + c.player.id + '/reset', adminToken, {});
  assert.equal(db.get('SELECT reportLuckBps FROM players WHERE id = ?', c.player.id).reportLuckBps, 0);
});
