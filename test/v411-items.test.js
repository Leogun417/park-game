'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const vm = require('node:vm');

async function game(t, names = ['甲', '乙', '丙'], startTime = Date.parse('2026-12-23T12:00:00+08:00')) {
  let now = startTime;
  t.mock.method(Date, 'now', () => now);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v411-'));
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
    process: { env: { DATA_DIR: dir, ADMIN_PIN: '123456' } },
    console: { log() {}, error() {} },
    setInterval: () => ({ unref() {} })
  }, { filename: entry });

  async function rawRequest(endpoint, token, body, expected = 200) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = body === undefined ? 'GET' : 'POST';
    req.url = '/api/' + endpoint;
    req.headers = token ? { authorization: 'Bearer ' + token } : {};
    const res = {
      writeHead(status) { this.status = status; },
      end(raw) { this.body = JSON.parse(raw); }
    };
    await handler(req, res);
    assert.equal(res.status, expected, `${endpoint}: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  const request = require('./parking-request')(rawRequest);
  const { token: adminToken } = await request('admin/login', null, { pin: '123456' });
  const { codes } = await request('admin/invites', adminToken, { count: names.length });
  const players = [];
  for (let i = 0; i < names.length; i++) {
    players.push(await request('auth/register', null, { inviteCode: codes[i], nickname: names[i], pin: '1234' }));
  }
  return {
    request, adminToken, players, db,
    advance: ms => { now += ms; },
    now: () => now
  };
}

test('商店展柜：7 款常驻可购 + 3 款限定仅展示不可买，违停险/护盾按新价结算', async t => {
  const { request, players: [a], adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  const shop = await request('shop', a.token);
  assert.equal(shop.items.length, 10);
  const purchasable = shop.items.filter(i => i.purchasable);
  const limited = shop.items.filter(i => !i.purchasable);
  assert.equal(purchasable.length, 7);
  assert.equal(limited.length, 3);
  assert.deepEqual(limited.map(i => i.id).sort(), ['drift_charm', 'party_gift', 'report_waiver']);
  for (const l of limited) {
    assert.equal(l.price, 0);
    await request('shop/buy', a.token, { itemId: l.id }, 400);
  }
  assert.equal(shop.items.find(i => i.id === 'insure').price, 1800);
  assert.equal(shop.items.find(i => i.id === 'shield').price, 3200);
  assert.equal(shop.items.find(i => i.id === 'valet_vip').price, 800);
  assert.equal(shop.items.find(i => i.id === 'report_coffee').price, 500);
  assert.equal(shop.items.find(i => i.id === 'dispatch_luck').price, 1100);
});

test('修复免费掉落护盾印钞 Bug：lastPaidPrice = 0 触发贴条时慰问金为 0', async t => {
  const { request, players: [a, b], db, advance } = await game(t);
  db.run("INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, 'shield', 1, 0)", a.player.id);
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('items/use', a.token, { itemId: 'shield', targetId: carA.id });
  advance(30 * 60000);
  const tick = await request('ticket', b.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(tick.shielded, true);
  assert.equal(tick.consolation, 0);
});

test('🎩 金牌代驾券：不占每日 2 次额度、仅限回库且按 4% 半价计费', async t => {
  const { request, players: [a, b], db, adminToken, advance } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('shop/buy', a.token, { itemId: 'valet_vip' });
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);

  // 耗尽今日常规代驾额度
  db.run("UPDATE players SET valetDay = '2026-12-23', valetUsed = 2 WHERE id = ?", a.player.id);
  // 不支持 relocate 续停模式
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id, valetHours: 4, valetMode: 'relocate', useValetVip: true }, 400);
  // 支持 return 回库模式且不扣常规次数
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id, valetHours: 4, valetMode: 'return', useValetVip: true }, 200);
  assert.equal((await request('shop', a.token)).items.find(i => i.id === 'valet_vip').qty, 0);

  // 4 小时后代驾自动结算，按 4% 半价扣费
  advance(4 * 3600000 + 1000);
  const carsAfter = (await request('cars', a.token)).cars;
  assert.equal(carsAfter[0].status, 'IDLE');
  const ledger = (await request('ledger', a.token)).list;
  const incomeRow = ledger.find(r => r.type === 'PARK_INCOME');
  const feeRow = ledger.find(r => r.type === 'VALET_FEE');
  assert.ok(incomeRow && feeRow);
  assert.equal(-feeRow.amount, Math.floor(incomeRow.amount * 4 / 100));
});

test('☕ 提神冰美式 + 🛞 排水渠甩尾符 + 🪪 执法免责券闭环验证', async t => {
  const { request, players: [a, b, c], db, adminToken, advance } = await game(t);
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('shop/buy', c.token, { itemId: 'report_coffee' });
  await request('shop/buy', c.token, { itemId: 'report_coffee' });
  db.run("INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, 'drift_charm', 1, 0)", a.player.id);
  db.run("INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, 'report_waiver', 1, 0)", c.player.id);

  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const parked = await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('items/use', a.token, { itemId: 'drift_charm', targetId: carA.id, parkingId: parked.parkingId }, 200);

  // 停满 4 小时：C 免费举报 100% 触发排水渠甩尾符，免罚且 A 免疫 30m、C 进 15m 冷却
  advance(4 * 3600000);
  const rep1 = await request('report', c.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(rep1.drifted, true);
  assert.equal(rep1.driftCharmTriggered, true);
  assert.ok((await request('slots', c.token)).reportCooldownUntil > 0);

  // C 喝提神冰美式：冷却立即清零，且不能重复饮用
  const coffeeRes = await request('items/use', c.token, { itemId: 'report_coffee' }, 200);
  assert.equal(coffeeRes.coffeeActive, true);
  assert.equal((await request('slots', c.token)).reportCooldownUntil, 0);
  assert.equal((await request('slots', c.token)).reportCoffeeActive, true);
  await request('items/use', c.token, { itemId: 'report_coffee' }, 409);

  // 大肥鱼（7h）禁止使用执法免责券
  advance(3 * 3600000);
  await request('report', c.token, { slotId: bSlot0.id, carId: carA.id, useWaiver: true }, 400);
});

test('🍀 副业幸运符：仅限 T2+ 常规派遣消耗，取消不退还', async t => {
  const { request, players: [a], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('cars/buy', a.token, { modelId: 'm16' }); // T2
  await request('shop/buy', a.token, { itemId: 'dispatch_luck' });
  const t2Car = (await request('cars', a.token)).cars.find(c => c.modelId === 'm16');

  // T1 搬家拉货不可用幸运符
  await request('dispatch/start', a.token, { carId: t2Car.id, missionId: 'freight', useLuck: true }, 400);
  // T2 顺风接单可用幸运符
  const started = await request('dispatch/start', a.token, { carId: t2Car.id, missionId: 'night_ride', useLuck: true }, 200);
  assert.equal(started.dispatch.luckBoost, true);
  assert.equal((await request('shop', a.token)).items.find(i => i.id === 'dispatch_luck').qty, 0);
  const row = db.get('SELECT luckBoost FROM car_dispatches WHERE id = ?', started.dispatch.id);
  assert.equal(row.luckBoost, 1);

  // 取消派遣不退幸运符
  await request('dispatch/cancel', a.token, { dispatchId: started.dispatch.id }, 200);
  assert.equal((await request('shop', a.token)).items.find(i => i.id === 'dispatch_luck').qty, 0);
});

test('🧧 满院发糖烟花：双向最小 E 动态彩头、排除施放者本人、限领 2 次/日', async t => {
  const { request, players: [a, b, c], db, advance } = await game(t);
  db.run("INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, 'party_gift', 2, 0)", c.player.id);
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);

  // 无外来车满 15m 时不可放
  await request('items/use', c.token, { itemId: 'party_gift', targetId: b.player.id }, 400);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  advance(20 * 60000);

  const coinsA0 = (await request('me', a.token)).player.coins;
  const coinsB0 = (await request('me', b.token)).player.coins;
  const coinsC0 = (await request('me', c.token)).player.coins;
  const res = await request('items/use', c.token, { itemId: 'party_gift', targetId: b.player.id, extra: { message: '恭喜发财' } }, 200);
  assert.equal(res.rewardedCount, 2); // 仅 A 与 B，排除施放者 C
  assert.equal((await request('me', c.token)).player.coins, coinsC0);
  assert.equal((await request('me', a.token)).player.coins - coinsA0, 500); // min(16000,16000)*0.03 = 480 -> floor 500
  assert.equal((await request('me', b.token)).player.coins - coinsB0, 500);
});

test('特殊车动态上限：sp04 喜糖与 sp_xmas 圣诞袜按接收方 E 动态放大且防大养小', async t => {
  const { request, players: [a, b, c], db, adminToken, advance, now } = await game(t);
  // 给 A、B、C 各自买奔驰 S（E ≈ 71800），验证突破旧的 500 / 3000 写死上限
  for (const p of [a, b, c]) {
    await request('admin/players/' + p.player.id + '/adjust', adminToken, { amount: 20000000 });
    await request('cars/buy', p.token, { modelId: 'm23' });
    await request('cars/buy', p.token, { modelId: 'm23' });
    db.run("UPDATE players SET economyIndexDay = '2020-01-01' WHERE id = ?", p.player.id);
    await request('shop', p.token); // 刷新 E ≈ 71800
  }
  const expiresAt = now() + 24 * 3600000;
  db.run("INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice) VALUES ('sp04_a', ?, 'sp04', ?, ?, 10000000)", a.player.id, now(), expiresAt);
  db.run("INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice) VALUES ('spx_a', ?, 'sp_xmas', ?, ?, 20000000)", a.player.id, now(), expiresAt);

  const bSlots = (await request('slots', a.token)).slots.filter(s => s.ownerId === b.player.id);
  const cCar = (await request('cars', c.token)).cars.find(x => x.modelId === 'm23');
  await request('park', c.token, { carId: cCar.id, slotId: bSlots[1].id });
  await request('park', a.token, { carId: 'sp04_a', slotId: bSlots[0].id });
  advance(7 * 3600000);
  const cBefore = (await request('me', c.token)).player.coins;
  await request('ticket', b.token, { slotId: bSlots[0].id, carId: 'sp04_a' });
  const candy = (await request('me', c.token)).player.coins - cBefore;
  // 奔驰 S 邻居 5% 上限约 3600，远超旧版写死 500
  assert.ok(candy > 1500 && candy <= 3700, `sp04 动态喜糖应突破旧 500 上限并受邻居 5% E 约束，实得 ${candy}`);

  // sp_xmas 圣诞袜小礼：高价雪橇停在奔驰 S 车位主院内 6h，应突破旧版写死 3000 上限（上限 6% * 71800 ≈ 4300）
  advance(6 * 60000);
  await request('park', a.token, { carId: 'spx_a', slotId: bSlots[0].id });
  advance(6 * 3600000);
  const bBefore = (await request('me', b.token)).player.coins;
  await request('unpark', a.token, { carId: 'spx_a' });
  const socks = (await request('me', b.token)).player.coins - bBefore;
  assert.ok(socks > 3000 && socks <= 4400, `sp_xmas 动态圣诞袜应突破旧 3000 上限并受车位主 6% E 约束，实得 ${socks}`);
});
