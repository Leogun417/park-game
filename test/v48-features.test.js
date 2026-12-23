'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

async function createEnv(t, startTime = Date.parse('2026-12-20T10:00:00+08:00')) {
  let now = startTime;
  t.mock.method(Date, 'now', () => now);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v48-test-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler;
  t.after(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  vm.runInNewContext(fs.readFileSync(entry, 'utf8'), {
    require(name) {
      if (name === 'http') {
        return { createServer(callback) { handler = callback; return { listen() {} }; } };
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
  }, { filename: entry });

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
  const { codes } = await request('admin/invites', adminToken, { count: 5 });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, nickname: '玩' + i, pin: '1234' }));
  }
  return {
    request: require('./parking-request')(request),
    players, db, adminToken,
    advance: ms => { now += ms; }
  };
}

const HOUR = 3600000;

test('模块一：24h 内被不同举报人举报满 3 次触发轻量护航（减半且不叠乘 + 免费代驾券 + 48h 冷却）', async t => {
  const { request, players: [victim, host, rep1, rep2], db, adminToken, advance } = await createEnv(t);
  for (const p of [victim, rep1, rep2]) {
    await request('admin/players/' + p.player.id + '/adjust', adminToken, { amount: 200000 });
  }
  const { cars: [car] } = await request('cars', victim.token);
  const { slots } = await request('slots', victim.token);
  const hostPrime = slots.find(s => s.ownerId === host.player.id && s.isPrime);

  // 连续 3 次白天 6h 大肥鱼举报（来自 2 个不同举报人 rep1, rep2，白天 100% 必成）
  for (const reporter of [rep1, rep2, rep1]) {
    db.run('DELETE FROM lot_cooldowns');
    db.run("DELETE FROM active_effects WHERE effectType = 'REPORT_FAIL_CD'");
    await request('park', victim.token, { carId: car.id, slotId: hostPrime.id });
    const t6h = Date.now() - 6 * HOUR - 60000;
    db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h, t6h, car.id);
    const r = await request('report', reporter.token, { slotId: hostPrime.id, carId: car.id });
    assert.equal(r.shielded, false);
    assert.ok(r.fine > 0);
    advance(35 * 60000);
  }

  // 受害者已触发护航 + 免费代驾券
  const meAfter = (await request('me', victim.token)).player;
  assert.equal(meAfter.escortActive, true);
  assert.equal(meAfter.hasValetVoucher, true);

  // 下一次被举报享受正常罚金减半并消耗护航
  db.run('DELETE FROM lot_cooldowns');
  await request('park', victim.token, { carId: car.id, slotId: hostPrime.id });
  const t6h2 = Date.now() - 6 * HOUR - 60000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h2, t6h2, car.id);
  const preview = (await request('slots', rep2.token)).slots.find(s => s.id === hostPrime.id).car.ticketPenalty.report;
  assert.equal(preview.escortApplied, true);
  const discountedRep = await request('report', rep2.token, { slotId: hostPrime.id, carId: car.id });
  assert.equal(discountedRep.fine, preview.fine);
  assert.equal((await request('me', victim.token)).player.escortActive, false);

  // 使用免费代驾券预约 2h 回库，扣正常代驾次数但不扣代驾费
  db.run('DELETE FROM lot_cooldowns');
  await request('park', victim.token, { carId: car.id, slotId: hostPrime.id, valetHours: 2, valetMode: 'return' });
  assert.equal((await request('me', victim.token)).player.hasValetVoucher, false);
  assert.equal((await request('me', victim.token)).player.valetRemaining, 1);
  advance(2 * HOUR + 1000);
  await request('me', victim.token);
  const valetFees = (await request('ledger', victim.token)).list.filter(l => l.type === 'VALET_FEE');
  assert.equal(valetFees.length, 0);
});

test('模块二：预约代驾支持 2~8h 灵活时长与自动找空位续停（12% 费率、不套娃、无空位退按 8% 回库）', async t => {
  const { request, players: [owner, host], db, advance } = await createEnv(t);
  const { cars: [car] } = await request('cars', owner.token);
  const { slots } = await request('slots', owner.token);
  const hostSlot = slots.find(s => s.ownerId === host.player.id && !s.isPrime);

  // 预约 3h 挪车续停
  const p1 = await request('park', owner.token, { carId: car.id, slotId: hostSlot.id, valetHours: 3, valetMode: 'relocate' });
  assert.equal(p1.valetAt, Date.now() + 3 * HOUR);
  advance(3 * HOUR + 2000);

  // 触发懒结算后：车辆应自动挪到另一好友空位，valetAt = 0（不套娃），收取 12% 挪车费
  const { cars: [afterCar] } = await request('cars', owner.token);
  assert.equal(afterCar.status, 'PARKED');
  assert.notEqual(afterCar.parkedSlotId, hostSlot.id);
  assert.notEqual(afterCar.parkedAtOwnerId, owner.player.id);
  assert.notEqual(afterCar.parkedAtOwnerId, host.player.id);
  assert.equal(afterCar.valetAt, 0);
  const ledger = (await request('ledger', owner.token)).list;
  const income = ledger.find(l => l.type === 'PARK_INCOME').amount;
  const fee = Math.abs(ledger.find(l => l.type === 'VALET_FEE').amount);
  assert.equal(fee, Math.floor(income * 12 / 100));

  // 测试无空位时自动降级回库并退按 8% 收费
  await request('unpark', owner.token, { carId: car.id });
  advance(10 * 60000);
  const hostSlot2 = slots.find(s => s.ownerId === host.player.id && s.index === 1);
  await request('park', owner.token, { carId: car.id, slotId: hostSlot2.id, valetHours: 5, valetMode: 'relocate' });
  // 把其他所有活跃玩家临时封存，使全服无可用好友空位
  db.run("UPDATE players SET status = 'archived' WHERE id NOT IN (?, ?)", owner.player.id, host.player.id);
  advance(5 * HOUR + 2000);
  const { cars: [fallbackCar] } = await request('cars', owner.token);
  assert.equal(fallbackCar.status, 'IDLE');
  const l2 = (await request('ledger', owner.token)).list;
  const inc2 = l2.find(l => l.type === 'PARK_INCOME').amount;
  const fee2 = Math.abs(l2.find(l => l.type === 'VALET_FEE').amount);
  assert.equal(fee2, Math.floor(inc2 * 8 / 100));
});

test('模块三：护盾 1h 激活窗与平安离场返还 25% 购价；迎宾牌未满 60m 不消耗且贴条作废', async t => {
  const { request, players: [a, b], adminToken, advance } = await createEnv(t);
  for (const p of [a, b]) {
    await request('admin/players/' + p.player.id + '/adjust', adminToken, { amount: 200000 });
  }
  const buyShield = await request('shop/buy', a.token, { itemId: 'shield' });
  assert.equal(buyShield.price, 3200);
  const { cars: [carA] } = await request('cars', a.token);
  const { slots } = await request('slots', a.token);
  const bSlot0 = slots.find(s => s.ownerId === b.player.id && s.index === 0);

  // 停入 50 分钟仍可激活护盾（新 1h 窗口），平安离开退 25%
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  advance(50 * 60000);
  await request('items/use', a.token, { itemId: 'shield', targetId: carA.id });
  const unp = await request('unpark', a.token, { carId: carA.id });
  assert.equal(unp.shieldRefund, Math.round(buyShield.price * 0.25));

  // 迎宾牌：停 30 分钟离开不给加成且不消耗；被贴条直接作废
  await request('shop/buy', b.token, { itemId: 'cone' });
  await request('items/use', b.token, { itemId: 'cone', targetId: bSlot0.id });
  advance(10 * 60000);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  advance(30 * 60000);
  const shortUnp = await request('unpark', a.token, { carId: carA.id });
  assert.equal(shortUnp.welcomeBonus, 0);
  // 牌仍在
  assert.equal((await request('slots', b.token)).slots.find(s => s.id === bSlot0.id).cone.mode, 'welcome');

  // 停入后被车位主贴条，牌立即作废
  advance(10 * 60000);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  advance(30 * 60000);
  await request('ticket', b.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal((await request('slots', b.token)).slots.find(s => s.id === bSlot0.id).cone, null);
});

test('模块四：友善车场每日口碑补贴（昨日 0 贴条 + >=3 活跃好友满 60m 正常离场 + 本人活跃，可手动领取一次）', async t => {
  const { request, players: [host, v1, v2, v3], advance } = await createEnv(t);
  const hostSlots = (await request('slots', host.token)).slots.filter(s => s.ownerId === host.player.id);
  for (const [idx, visitor] of [v1, v2, v3].entries()) {
    const { cars: [c] } = await request('cars', visitor.token);
    await request('park', visitor.token, { carId: c.id, slotId: hostSlots[idx].id });
  }
  advance(70 * 60000);
  for (const visitor of [v1, v2, v3]) {
    const { cars: [c] } = await request('cars', visitor.token);
    await request('unpark', visitor.token, { carId: c.id });
  }

  // 切到次日，检查可领口碑补贴
  advance(24 * HOUR);
  const me = await request('me', host.token);
  assert.equal(me.friendlyLot.claimable, true);
  assert.equal(me.friendlyLot.eligibleCount, 3);
  assert.ok(me.friendlyLot.rewardCoins > 0);

  const before = me.player.coins;
  const claimed = await request('friendly/claim', host.token, {});
  assert.equal(claimed.coins, before + me.friendlyLot.rewardCoins);
  // 不可重复领取
  await request('friendly/claim', host.token, {}, 409);
});

test('模块五：动态快捷互动（不能自点、每事件限 1 次、双方得彩蛋、日上限 5 次）', async t => {
  const { request, players: [a, b], adminToken } = await createEnv(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  // A 买车产生一条公开动态
  await request('cars/buy', a.token, { modelId: 'm02' });
  const { list } = await request('feed', b.token);
  const buyEvent = list.find(e => e.type === 'BUY_CAR');
  assert.ok(buyEvent);

  // A 不能给自己的动态互动
  await request('feed/react', a.token, { feedId: buyEvent.id, reaction: 'cheer' }, 400);

  // B 点击沾沾喜气，双方各拿 >=200 彩蛋
  const aBefore = (await request('me', a.token)).player.coins;
  const bBefore = (await request('me', b.token)).player.coins;
  const res = await request('feed/react', b.token, { feedId: buyEvent.id, reaction: 'cheer' });
  assert.ok(res.actorReward >= 200);
  assert.ok(res.targetReward >= 200);
  assert.equal((await request('me', a.token)).player.coins, aBefore + res.targetReward);
  assert.equal((await request('me', b.token)).player.coins, bBefore + res.actorReward);

  // 同一动态不可重复互动
  await request('feed/react', b.token, { feedId: buyEvent.id, reaction: 'respect' }, 409);
  const feedAfter = (await request('feed', b.token)).list.find(e => e.id === buyEvent.id);
  assert.equal(feedAfter.reactions.total, 1);
  assert.equal(feedAfter.reactions.myReaction, 'cheer');
});
