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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-special-test-'));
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

  const { token: adminToken } = await request('admin/login', null, { pin: 'test-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 3 });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, nickname: '特车' + i, pin: '1234' }));
  }
  return {
    request, players, db, adminToken,
    batch: (action, targets, extra = {}, expected) => request('admin/players/batch', adminToken, {
      action, playerIds: targets.map(target => target.player.id), ...extra
    }, expected)
  };
}

test('特殊限定车不可购买、动态按玩家最强车定档、不污染常规图鉴且支持折现放弃', async t => {
  let now = Date.parse('2026-12-19T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], batch } = await game(t);

  // 不可直接购买特殊车
  await request('cars/buy', a.token, { modelId: 'sp02' }, 400);

  // 先给玩家一辆 105 万路虎卫士（永久）
  await batch('gift', [a], { modelId: 'm24', quantity: 1 });
  const unlockedBefore = (await request('me', a.token)).player.unlockedModels.slice();

  // 管理员赠送 24h 装甲运钞车 sp02，应按 105万 × 1.15 = 1,208,000 动态定档
  await batch('gift', [a], { modelId: 'sp02', quantity: 1, expiresAt: now + 24 * 3600_000 });
  const cars = (await request('cars', a.token)).cars;
  const sp02 = cars.find(c => c.modelId === 'sp02');
  assert.ok(sp02);
  assert.equal(sp02.effectivePrice, 1208000);
  assert.equal(sp02.model.price, 1208000);
  assert.equal(sp02.model.special, true);

  // 不得写入常规图鉴
  const unlockedAfter = (await request('me', a.token)).player.unlockedModels;
  assert.deepEqual(unlockedAfter, unlockedBefore);

  // 支持折现放弃空闲体验车
  const abandon = await request('cars/abandon-temp', a.token, { carId: sp02.id });
  assert.ok(abandon.refund >= 1000);
  assert.equal((await request('cars', a.token)).cars.some(c => c.id === sp02.id), false);
});

test('sp02 装甲运钞车技能：30m 免贴、免费代驾不扣额度、停满 6h 安全回库触发 +15% 押运奖', async t => {
  let now = Date.parse('2026-12-19T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a, b], batch } = await game(t);

  await batch('gift', [a], { modelId: 'sp02', quantity: 1, expiresAt: now + 24 * 3600_000 });
  const sp02 = (await request('cars', a.token)).cars.find(c => c.modelId === 'sp02');
  assert.equal(sp02.freeValetRemaining, 2);
  const slotB = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);

  const valetBefore = (await request('me', a.token)).player.valetRemaining;
  const parked = await request('park', a.token, { carId: sp02.id, slotId: slotB.id, valetHours: 6, valetMode: 'return' });
  // 免费代驾不消耗玩家常规代驾次数，且返回 valetFree/valetMode 与扣减后的 freeValetRemaining
  assert.equal((await request('me', a.token)).player.valetRemaining, valetBefore);
  assert.equal(parked.event.valetFree, true);
  assert.equal(parked.event.valetMode, 'return');
  const sp02Parked = (await request('cars', a.token)).cars.find(c => c.id === sp02.id);
  assert.equal(sp02Parked.valetFree, true);
  assert.equal(sp02Parked.valetMode, 'return');
  assert.equal(sp02Parked.freeValetRemaining, 1);

  // 20 分钟时仍在 30m 免贴保护期内
  now += 20 * 60_000;
  await request('ticket', b.token, { slotId: slotB.id, carId: sp02.id, parkingId: parked.parkingId }, 400);

  // 停满 6 小时后免费代驾自动安全回库：免 12% 代驾费 + 触发 +15% 押运奖
  now += 340 * 60_000;
  const carsAfter = (await request('cars', a.token)).cars;
  assert.equal(carsAfter.find(c => c.id === sp02.id).status, 'IDLE');
  const ledger = (await request('ledger', a.token)).list;
  assert.equal(ledger.some(e => e.type === 'VALET_FEE'), false);
  assert.ok(ledger.some(e => e.type === 'SKILL_BONUS' && e.amount > 0));
});

test('sp03 广场舞大巴噪音税与 5m 单车位冷却 + sp04 林肯婚车透明撒喜糖', async t => {
  let now = Date.parse('2026-12-19T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a, b, c], batch } = await game(t);

  await batch('gift', [a], { modelId: 'sp03', quantity: 1, expiresAt: now + 24 * 3600_000 });
  await batch('gift', [c], { modelId: 'sp04', quantity: 1, expiresAt: now + 24 * 3600_000 });
  const sp03 = (await request('cars', a.token)).cars.find(x => x.modelId === 'sp03');
  const sp04 = (await request('cars', c.token)).cars.find(x => x.modelId === 'sp04');
  const slotsB = (await request('slots', a.token)).slots.filter(s => s.ownerId === b.player.id);

  const p3 = await request('park', a.token, { carId: sp03.id, slotId: slotsB[0].id });
  now += 20 * 60_000;
  // sp04 停入时同院已有停满 >=15m 的 sp03，应触发 +8% 邻车加成
  const p4 = await request('park', c.token, { carId: sp04.id, slotId: slotsB[1].id });
  assert.ok(p4.factor > 10000);

  // 再过 40 分钟（sp03 停满 60m > 30m 触发噪音税），b 贴 sp03
  now += 40 * 60_000;
  const t3 = await request('ticket', b.token, { slotId: slotsB[0].id, carId: sp03.id, parkingId: p3.parkingId });
  assert.equal(t3.hostReward, Math.floor(t3.fine * 0.65));

  // 再过 200 分钟，a 停普通车进 slotsB[0] 仍受 5m 冷却不影响其他车位，c 的 sp04 被贴时给邻车发喜糖
  const carA = (await request('cars', a.token)).cars.find(x => !x.expiresAt);
  now += 10 * 60_000;
  await request('park', a.token, { carId: carA.id, slotId: slotsB[0].id });
  now += 200 * 60_000;
  const aCoinsBefore = (await request('me', a.token)).player.coins;
  await request('ticket', b.token, { slotId: slotsB[1].id, carId: sp04.id, parkingId: p4.parkingId });
  const aCoinsAfter = (await request('me', a.token)).player.coins;
  assert.ok(aCoinsAfter > aCoinsBefore);
});

test('圣诞特别活动：雪景/派遣自动激活、平安夜领 12h 涡轮雪橇、26 日自动退场、管理台可热开关', async t => {
  let now = Date.parse('2026-12-19T14:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], adminToken } = await game(t);

  // 12/19 活动已激活，圣诞派礼任务出现在派遣列表中，但登录礼包未到 12/24
  const me19 = await request('me', a.token);
  assert.equal(me19.activeEvent.id, 'xmas_2026');
  assert.equal(me19.activeEvent.snow, true);
  assert.equal(me19.activeEvent.loginGiftClaimable, false);
  const dsp = await request('dispatch', a.token);
  assert.ok(dsp.missions.some(m => m.id === 'xmas_delivery'));
  await request('event/claim-gift', a.token, {}, 400);

  // 12/24 平安夜一键领取圣诞大礼包，获赠金币 + 12h 圣诞雪橇
  now = Date.parse('2026-12-24T10:00:00+08:00');
  const claimed = await request('event/claim-gift', a.token, {});
  assert.ok(claimed.giftCoins >= 2000);
  assert.equal(claimed.tempCarHours, 12);
  assert.ok((await request('cars', a.token)).cars.some(c => c.modelId === 'sp_xmas'));
  // 不可重复领取
  await request('event/claim-gift', a.token, {}, 409);

  // 管理台热关闭后活动立刻隐藏
  await request('admin/events/toggle', adminToken, { eventId: 'xmas_2026', enabled: false });
  assert.equal((await request('me', a.token)).activeEvent, null);
  await request('admin/events/toggle', adminToken, { eventId: 'xmas_2026', enabled: true });

  // 12/26 活动自动退场
  now = Date.parse('2026-12-26T00:01:00+08:00');
  assert.equal((await request('me', a.token)).activeEvent, null);
  assert.equal((await request('dispatch', a.token)).missions.some(m => m.id === 'xmas_delivery'), false);
});


test('sp01 秋名山五菱·漂移版：全天候稳定甩尾，不受昼夜光照缩减影响', () => {
  const { enforcementQuote, MINUTE_MS } = require('../runtime/shared/economy');
  const { specialModsForCar } = require('../runtime/shared/special-cars');
  const mods = specialModsForCar('sp01');

  for (const lightMinutes of [0, 30, 60]) {
    const big = enforcementQuote({
      parkedMs: 420 * MINUTE_MS, inc8h: 50000, fine8h: 35000, boostBps: 10000,
      style: 'A', isPrime: true, lightMinutes, mods
    }).report;
    assert.equal(big.isBigFish, true);
    assert.equal(big.driftRate, 0.40);
    assert.ok(Math.abs(big.successRate + big.failureRate + big.driftRate - 1) < 1e-9);

    const early = enforcementQuote({
      parkedMs: 240 * MINUTE_MS, inc8h: 50000, fine8h: 35000, boostBps: 10000,
      style: 'A', isPrime: true, lightMinutes, mods
    }).report;
    assert.equal(early.isBigFish, false);
    assert.equal(early.driftRate, 0.20);
    assert.ok(Math.abs(early.successRate + early.failureRate + early.driftRate - 1) < 1e-9);
  }

  // 对照：普通激进车 A 夜间仍保留独立 25% 成鱼甩尾乘区（与夜间成功率独立相乘）
  const normalNight = enforcementQuote({
    parkedMs: 420 * MINUTE_MS, inc8h: 50000, fine8h: 35000, boostBps: 10000,
    style: 'A', isPrime: true, lightMinutes: 0
  }).report;
  assert.equal(normalNight.driftRate, 0.25);
  assert.ok(Math.abs(normalNight.successRate - 0.75 * 0.40) < 1e-9);
  assert.ok(Math.abs(normalNight.successRate + normalNight.failureRate + normalNight.driftRate - 1) < 1e-9);
});

test('活动限定车辆仅在活动派遣掉落，不进入常驻派遣掉落池', async t => {
  const crypto = require('node:crypto');
  let now = Date.parse('2026-12-19T14:00:00+08:00');
  t.mock.method(Date, 'now', () => now);

  // 让所有随机都命中特殊车掉落，并在权重抽样时返回最大合法值（sp_xmas 位于列表末尾）
  const seenTotals = [];
  t.mock.method(crypto, 'randomInt', (min, max) => {
    if (max === 10000) return 0; // 100% 触发特殊车掉落
    seenTotals.push(max);
    return max - 1;
  });

  const { request, players: [a, b] } = await game(t);

  // 1) 常驻派遣（freight）即使在活动期间也绝不掉落 sp_xmas
  const carA = (await request('cars', a.token)).cars[0];
  const startRegular = await request('dispatch/start', a.token, { carId: carA.id, missionId: 'freight' });
  now = startRegular.dispatch.endsAt + 1000;
  const claimRegular = await request('dispatch/claim', a.token, { dispatchId: startRegular.dispatch.id });
  assert.equal(claimRegular.bonusType, 'temp_car');
  assert.notEqual(claimRegular.bonusName, '圣诞老人的涡轮雪橇');
  assert.equal((await request('cars', a.token)).cars.some(c => c.modelId === 'sp_xmas'), false);
  const regularPoolTotal = seenTotals.pop();

  // 2) 活动派遣（xmas_delivery）在活动期间可正常掉落 sp_xmas，且权重池大于常驻池
  const carB = (await request('cars', b.token)).cars[0];
  const startEvent = await request('dispatch/start', b.token, { carId: carB.id, missionId: 'xmas_delivery' });
  now = startEvent.dispatch.endsAt + 1000;
  const claimEvent = await request('dispatch/claim', b.token, { dispatchId: startEvent.dispatch.id });
  assert.equal(claimEvent.bonusType, 'temp_car');
  assert.equal(claimEvent.bonusName, '圣诞老人的涡轮雪橇');
  assert.equal((await request('cars', b.token)).cars.some(c => c.modelId === 'sp_xmas'), true);
  const eventPoolTotal = seenTotals.pop();

  assert.ok(eventPoolTotal > regularPoolTotal, `预期活动池权重 ${eventPoolTotal} > 常驻池权重 ${regularPoolTotal}`);
});

test('节日礼包体验车不参与派遣去重：先领圣诞雪橇后派遣仍可同时获得特殊车，二次派遣才折现', async t => {
  const crypto = require('node:crypto');
  let now = Date.parse('2026-12-24T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  t.mock.method(crypto, 'randomInt', (min, max) => (max === 10000 ? 0 : min));

  const { request, players: [a], batch, db } = await game(t);
  // 再给玩家 2 辆永久车，升至 Lv.2 方便当日多派
  await batch('gift', [a], { modelId: 'm16', quantity: 1 });
  await batch('gift', [a], { modelId: 'm12', quantity: 1 });

  // 1) 先领取圣诞大礼包，获得 12h 雪橇车（source = 'event_gift'）
  await request('event/claim-gift', a.token, {});
  const giftCar = db.get("SELECT id, modelId, source FROM cars WHERE playerId = ? AND modelId = 'sp_xmas'", a.player.id);
  assert.ok(giftCar);
  assert.equal(giftCar.source, 'event_gift');

  // 2) 在雪橇车有效期内完成第 1 次派遣并命中特殊车：不应折现，应与雪橇车同时存在
  const permCars = (await request('cars', a.token)).cars.filter(c => !c.expiresAt);
  const d1 = await request('dispatch/start', a.token, { carId: permCars[0].id, missionId: 'freight' });
  now = d1.dispatch.endsAt + 1000;
  const c1 = await request('dispatch/claim', a.token, { dispatchId: d1.dispatch.id });
  assert.equal(c1.bonusType, 'temp_car');
  const tempCarsAfter1 = (await request('cars', a.token)).cars.filter(c => c.expiresAt > 0);
  assert.equal(tempCarsAfter1.length, 2);

  // 3) 此时已持有派遣体验车（source = 'dispatch'），再完成第 2 次派遣命中特殊车：正常触发 50% 自动折现
  const d2 = await request('dispatch/start', a.token, { carId: permCars[1].id, missionId: 'freight' });
  now = d2.dispatch.endsAt + 1000;
  const c2 = await request('dispatch/claim', a.token, { dispatchId: d2.dispatch.id });
  assert.equal(c2.bonusType, 'cash_convert');
  assert.match(c2.summary, /自动折现/);
  const expectedConvert = Math.max(1000, Math.round((require('../runtime/shared/dispatch').dispatchBaseIncome(permCars[1].model.price) * 0.50) / 100) * 100);
  assert.equal(c2.rewardCoins, d2.dispatch.expectedCoins + expectedConvert);
});
