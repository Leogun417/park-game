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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-dispatch-test-'));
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
    __dirname: path.dirname(entry), URL, Buffer,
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

  const { token } = await request('admin/login', null, { pin: 'test-admin-pin' });
  const { codes } = await request('admin/invites', token, { count: 2 });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, nickname: '派遣测试' + i, pin: '1234' }));
  }
  return {
    request, players, db,
    batch: (action, targets, extra = {}, expected) => request('admin/players/batch', token, {
      action, playerIds: targets.map(target => target.player.id), ...extra
    }, expected)
  };
}

test('车辆派遣完整闭环：派车锁定、不可停车/卖出/早领、到期领奖入账与防重复领取', async t => {
  let now = Date.parse('2026-12-19T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a, b] } = await game(t);

  const carA = (await request('cars', a.token)).cars[0];
  const slotsB = (await request('slots', a.token)).slots.filter(s => s.ownerId === b.player.id);

  // T1 五菱不能接 T4 婚庆头车
  await request('dispatch/start', a.token, { carId: carA.id, missionId: 'wedding' }, 400);

  // T1 五菱可以接 T1 搬家拉货（2h）
  const started = await request('dispatch/start', a.token, { carId: carA.id, missionId: 'freight' });
  assert.equal(started.dispatch.missionId, 'freight');
  assert.equal(started.state.remainingToday, 1);
  assert.equal(started.state.activeCount, 1);

  // 派遣中车辆不可停车、不可卖出、不可重复派遣
  const carsMid = await request('cars', a.token);
  assert.equal(carsMid.cars[0].status, 'DISPATCHED');
  await request('park', a.token, { carId: carA.id, slotId: slotsB[0].id }, 409);
  await request('cars/sell', a.token, { carId: carA.id }, 409);
  await request('dispatch/start', a.token, { carId: carA.id, missionId: 'freight' }, 409);

  // 未到收工时间不可领取
  now += 60 * 60_000;
  await request('dispatch/claim', a.token, { dispatchId: started.dispatch.id }, 409);

  // 满 2 小时收工领取
  now += 60 * 60_000;
  const coinsBefore = (await request('me', a.token)).player.coins;
  const claimed = await request('dispatch/claim', a.token, { dispatchId: started.dispatch.id });
  assert.equal(claimed.rewardCoins, started.dispatch.expectedCoins);
  assert.equal(claimed.coins, coinsBefore + claimed.rewardCoins);
  assert.equal(claimed.state.activeCount, 0);

  // 防重复领取
  await request('dispatch/claim', a.token, { dispatchId: started.dispatch.id }, 409);

  // 流水记录正确
  const ledger = (await request('ledger', a.token)).list;
  assert.ok(ledger.some(e => e.type === 'DISPATCH_REWARD' && e.amount === claimed.rewardCoins));
});

test('车辆派遣防刷机制：每日限 2 次、提前召回不退次数、体验车不可派遣', async t => {
  let now = Date.parse('2026-12-19T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], batch } = await game(t);

  // 赠送一辆限时体验车，验证不可派遣
  await batch('gift', [a], { modelId: 'm26', quantity: 1, expiresAt: now + 24 * 3600_000 });
  const cars = (await request('cars', a.token)).cars;
  const permCar = cars.find(c => !c.expiresAt);
  const tempCar = cars.find(c => c.expiresAt > 0);
  await request('dispatch/start', a.token, { carId: tempCar.id, missionId: 'freight' }, 400);

  // 第 1 次派遣后提前召回：不退当日次数
  const d1 = await request('dispatch/start', a.token, { carId: permCar.id, missionId: 'freight' });
  const cancelled = await request('dispatch/cancel', a.token, { dispatchId: d1.dispatch.id });
  assert.equal(cancelled.state.usedToday, 1);
  assert.equal(cancelled.state.remainingToday, 1);
  assert.equal(cancelled.state.activeCount, 0);

  // 第 2 次派遣并收工
  const d2 = await request('dispatch/start', a.token, { carId: permCar.id, missionId: 'freight' });
  now += 2 * 3600_000;
  await request('dispatch/claim', a.token, { dispatchId: d2.dispatch.id });

  // 当日第 3 次被限流拦截
  await request('dispatch/start', a.token, { carId: permCar.id, missionId: 'freight' }, 429);

  // 跨北京时间午夜后重置额度
  now = Date.parse('2026-12-20T00:05:00+08:00');
  const d3 = await request('dispatch/start', a.token, { carId: permCar.id, missionId: 'freight' });
  assert.equal(d3.state.usedToday, 1);
  assert.equal(d3.state.remainingToday, 1);
});

test('高阶车辆派遣（T6 大佬接机）：按快照保底发薪，且掉落体验车不点亮图鉴', async t => {
  let now = Date.parse('2026-12-19T09:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], batch, db } = await game(t);

  // 给玩家一辆 T6 永久宾利飞驰
  await batch('gift', [a], { modelId: 'm25', quantity: 1 });
  const bentley = (await request('cars', a.token)).cars.find(c => c.modelId === 'm25');
  const unlockedBefore = (await request('me', a.token)).player.unlockedModels.slice();

  const started = await request('dispatch/start', a.token, { carId: bentley.id, missionId: 'vip_escort' });
  assert.equal(started.dispatch.missionId, 'vip_escort');
  // 验证发单时已快照保底酬劳
  const snap = db.get('SELECT rewardCoins FROM car_dispatches WHERE id = ?', started.dispatch.id);
  assert.equal(snap.rewardCoins, started.dispatch.expectedCoins);

  now += 10 * 3600_000;
  const claimed = await request('dispatch/claim', a.token, { dispatchId: started.dispatch.id });
  assert.ok(claimed.rewardCoins >= started.dispatch.expectedCoins);

  // 若掉出限时体验车，不得点亮图鉴
  const unlockedAfter = (await request('me', a.token)).player.unlockedModels;
  assert.deepEqual(unlockedAfter, unlockedBefore);
});

test('经济平衡不变量：全目录 36 款车所有派遣项目时薪均严格低于停车基准时薪的 60%', () => {
  const { MODELS, baseIncomeForPrice } = require('../runtime/server/catalog');
  const { DISPATCH_MISSIONS, dispatchQuote } = require('../runtime/shared/dispatch');
  for (const m of MODELS) {
    const parkingHourly = baseIncomeForPrice(m.price) / 8;
    for (const mission of DISPATCH_MISSIONS) {
      const q = dispatchQuote(mission.id, m.price, m.tier);
      const dispatchHourly = q.rewardCoins / (mission.durationMinutes / 60);
      assert.ok(
        dispatchHourly < parkingHourly * 0.60,
        `${m.id} ${mission.id}: dispatchHourly=${dispatchHourly} >= 60% of parkingHourly=${parkingHourly}`
      );
    }
  }
});
