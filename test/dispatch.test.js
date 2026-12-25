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

  // 派遣中车辆不可停车、不可卖出、不可重复派遣；且好友看到的 ownerCars 携带派遣任务信息
  const carsMid = await request('cars', a.token);
  assert.equal(carsMid.cars[0].status, 'DISPATCHED');
  const slotsFromB = await request('slots', b.token);
  const aCarSeenByB = slotsFromB.ownerCars[a.player.id].find(c => c.id === carA.id);
  assert.equal(aCarSeenByB.status, 'DISPATCHED');
  assert.equal(aCarSeenByB.dispatch.missionId, 'freight');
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

test('车辆派遣防刷机制：单车每日限 1 次、提前召回不退次数、体验车不可派遣', async t => {
  let now = Date.parse('2026-12-19T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], batch } = await game(t);

  // 赠送一辆限时体验车与第二辆 T1 永久车（海鸥），保持在 Lv.1（<3 款，1 并发 / 2 次）
  await batch('gift', [a], { modelId: 'm26', quantity: 1, expiresAt: now + 24 * 3600_000 });
  await batch('gift', [a], { modelId: 'm02', quantity: 1 });
  const cars = (await request('cars', a.token)).cars;
  const permCars = cars.filter(c => !c.expiresAt);
  const tempCar = cars.find(c => c.expiresAt > 0);
  assert.equal(permCars.length, 2);
  await request('dispatch/start', a.token, { carId: tempCar.id, missionId: 'freight' }, 400);

  // 第 1 次派遣后提前召回：不退当日总次数，也不退该车当日名额
  const d1 = await request('dispatch/start', a.token, { carId: permCars[0].id, missionId: 'freight' });
  const cancelled = await request('dispatch/cancel', a.token, { dispatchId: d1.dispatch.id });
  assert.equal(cancelled.state.usedToday, 1);
  assert.equal(cancelled.state.remainingToday, 1);
  assert.equal(cancelled.state.activeCount, 0);

  // 同一辆车当日不可再次派遣
  await request('dispatch/start', a.token, { carId: permCars[0].id, missionId: 'freight' }, 429);

  // 换第 2 辆永久车跑当日第 2 次并收工
  const d2 = await request('dispatch/start', a.token, { carId: permCars[1].id, missionId: 'freight' });
  const midCars = await request('cars', a.token);
  assert.equal(midCars.cars.find(c => c.id === permCars[1].id).dispatch.rewardCoins, d2.dispatch.expectedCoins);
  assert.ok(Array.isArray(midCars.specialModels) && midCars.specialModels.length >= 6);
  now += 2 * 3600_000;
  await request('dispatch/claim', a.token, { dispatchId: d2.dispatch.id });

  // 跨北京时间午夜后重置额度与单车限次
  now = Date.parse('2026-12-20T00:05:00+08:00');
  const d3 = await request('dispatch/start', a.token, { carId: permCars[0].id, missionId: 'freight' });
  assert.equal(d3.state.usedToday, 1);
  assert.equal(d3.state.remainingToday, 1);
});

test('车行动态阶梯解锁、多车并发齐发、项目每日限次与卖车自动降级', async t => {
  let now = Date.parse('2026-12-19T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], batch } = await game(t);

  // 初始仅 1 款 T1：Lv.1（同时 1 辆 / 每日 2 次）
  let st = await request('dispatch', a.token);
  assert.equal(st.tier.level, 1);
  assert.equal(st.maxConcurrent, 1);
  assert.equal(st.dailyLimit, 2);

  // 赠 2 款不同档位永久车（T2 哈弗 + T4 奔驰 C + T4 宝马 3）：凑满 4 款覆盖 3 档，应达 Lv.2（3 款 2 档 → 同时 2 辆 / 每日 3 次）
  await batch('gift', [a], { modelId: 'm16', quantity: 1 });
  await batch('gift', [a], { modelId: 'm12', quantity: 1 });
  st = await request('dispatch', a.token);
  assert.equal(st.tier.level, 2);
  assert.equal(st.maxConcurrent, 2);
  assert.equal(st.dailyLimit, 3);

  // 再赠 T3 汉 EV + T4 宝马 3：凑满 5 款覆盖 4 档（含 T3+），升至 Lv.3（同时 3 辆 / 每日 4 次）
  await batch('gift', [a], { modelId: 'm06', quantity: 1 });
  await batch('gift', [a], { modelId: 'm11', quantity: 1 });
  st = await request('dispatch', a.token);
  assert.equal(st.tier.level, 3);
  assert.equal(st.maxConcurrent, 3);
  assert.equal(st.dailyLimit, 4);

  const cars = (await request('cars', a.token)).cars;
  const cT4a = cars.find(c => c.modelId === 'm12');
  const cT4b = cars.find(c => c.modelId === 'm11');
  const cT3 = cars.find(c => c.modelId === 'm06');
  const cT2 = cars.find(c => c.modelId === 'm16');

  // 婚庆头车（wedding）每日限 1 单：第一辆成功，第二辆 T4 被 429 拦截
  await request('dispatch/start', a.token, { carId: cT4a.id, missionId: 'wedding' });
  await request('dispatch/start', a.token, { carId: cT4b.id, missionId: 'wedding' }, 429);

  // 顺风接单（night_ride）允许同时 2 辆并发：可齐发至 3 辆同时派遣！
  await request('dispatch/start', a.token, { carId: cT4b.id, missionId: 'night_ride' });
  await request('dispatch/start', a.token, { carId: cT3.id, missionId: 'night_ride' });
  st = await request('dispatch', a.token);
  assert.equal(st.activeCount, 3);
  assert.equal(st.remainingToday, 1);

  // 已满 3 并发，第 4 辆同时派被 409 拦截
  await request('dispatch/start', a.token, { carId: cT2.id, missionId: 'freight' }, 409);

  // 卖掉空闲的 T2 哈弗：当前不同款降至 4 款，动态回落至 Lv.2（同时 2 辆 / 每日 3 次）
  await request('cars/sell', a.token, { carId: cT2.id });
  st = await request('dispatch', a.token);
  assert.equal(st.tier.level, 2);
  assert.equal(st.maxConcurrent, 2);
  assert.equal(st.dailyLimit, 3);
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

test('专属 T3 车派遣（智驾评测）：仅限 T3 车型承接，T2/T4 均被拦截，每日限 1 单且正常结算', async t => {
  let now = Date.parse('2026-12-19T09:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], batch } = await game(t);

  // 分别赠送 T2(哈弗 H6)、T3(小米 SU7、比亚迪汉 EV)、T4(奔驰 C 级)
  await batch('gift', [a], { modelId: 'm16', quantity: 1 });
  await batch('gift', [a], { modelId: 'm05', quantity: 1 });
  await batch('gift', [a], { modelId: 'm06', quantity: 1 });
  await batch('gift', [a], { modelId: 'm12', quantity: 1 });
  const cars = (await request('cars', a.token)).cars;
  const cT2 = cars.find(c => c.modelId === 'm16');
  const cT3a = cars.find(c => c.modelId === 'm05');
  const cT3b = cars.find(c => c.modelId === 'm06');
  const cT4 = cars.find(c => c.modelId === 'm12');

  // T2 档位不足、T4 超过 T3 专属上限，均被 400 拒绝
  await request('dispatch/start', a.token, { carId: cT2.id, missionId: 'tech_tour' }, 400);
  await request('dispatch/start', a.token, { carId: cT4.id, missionId: 'tech_tour' }, 400);

  // T3 正常接单（5 小时），且同日第二辆 T3 受每日限 1 单拦截
  const started = await request('dispatch/start', a.token, { carId: cT3a.id, missionId: 'tech_tour' });
  assert.equal(started.dispatch.missionId, 'tech_tour');
  await request('dispatch/start', a.token, { carId: cT3b.id, missionId: 'tech_tour' }, 429);

  now += 5 * 3600_000;
  const claimed = await request('dispatch/claim', a.token, { dispatchId: started.dispatch.id });
  assert.ok(claimed.rewardCoins >= started.dispatch.expectedCoins);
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
