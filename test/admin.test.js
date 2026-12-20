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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-admin-test-'));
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
  const { codes } = await request('admin/invites', token, { count: 3 });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, nickname: '测试' + i, pin: '1234' }));
  }
  return {
    request, players, db,
    batch: (action, targets, extra = {}, expected) => request('admin/players/batch', token, {
      action, playerIds: targets.map(target => target.player.id), ...extra
    }, expected)
  };
}

test('批量送车统一检查同款上限，成功时直接入库且不扣金币', async t => {
  const { request, players: [a, b], batch } = await game(t);
  await request('admin/players/batch', a.token, { action: 'gift', playerIds: [a.player.id], modelId: 'm02' }, 403);
  await batch('gift', [a], { modelId: 'm02', quantity: 1 });
  await batch('gift', [a, b], { modelId: 'm02', quantity: 2 }, 409);
  const modelCount = async player => (await request('cars', player.token)).cars.filter(car => car.modelId === 'm02').length;
  assert.equal(await modelCount(a), 1);
  assert.equal(await modelCount(b), 0);
  const sent = await batch('gift', [a, b, b], { modelId: 'm02', quantity: 1 });
  assert.equal(sent.count, 2);
  assert.equal(sent.giftedCount, 2);
  assert.equal(sent.expiresAt, 0);
  assert.equal(await modelCount(a), 2);
  assert.equal(await modelCount(b), 1);
  for (const player of [a, b]) assert.equal((await request('me', player.token)).player.coins, 0);
});

test('管理员按截止时间赠送与重设限时体验车，支持提前或延后、车型筛选且不影响停车状态', async t => {
  const { request, players: [a, b], batch, db } = await game(t);
  const now = Date.now();
  await batch('renew', [b], { expiresAt: now + 6 * 3600000 }, 409);

  const firstDeadline = now + 24 * 3600000;
  const secondDeadline = now + 12 * 3600000;
  const first = await batch('gift', [a], { modelId: 'm02', expiresAt: firstDeadline });
  assert.equal(first.expiresAt, firstDeadline);
  await batch('gift', [a], { modelId: 'm03', expiresAt: secondDeadline });
  const tempCars = () => db.all('SELECT id, modelId, expiresAt FROM cars WHERE playerId = ? AND expiresAt > 0 ORDER BY modelId', a.player.id);
  const before = tempCars();
  assert.equal(before.length, 2);
  assert.equal(before.find(car => car.modelId === 'm02').expiresAt, firstDeadline);
  assert.equal(before.find(car => car.modelId === 'm03').expiresAt, secondDeadline);
  const parked = before.find(car => car.modelId === 'm02');
  const bSlot = (await request('slots', a.token)).slots.find(slot => slot.ownerId === b.player.id);
  await request('park', a.token, { carId: parked.id, slotId: bSlot.id });

  const renewDeadline = firstDeadline + 5 * 3600000;
  const renewed = await batch('renew', [a], { expiresAt: renewDeadline });
  assert.equal(renewed.count, 1);
  assert.equal(renewed.renewedCount, 2);
  assert.equal(renewed.expiresAt, renewDeadline);
  const afterAll = tempCars();
  for (const car of before) {
    assert.equal(afterAll.find(item => item.id === car.id).expiresAt, renewDeadline);
  }
  assert.equal(db.get('SELECT expiresAt FROM cars WHERE playerId = ? AND modelId = ?', a.player.id, 'm01').expiresAt, 0);
  const parkedAfter = (await request('cars', a.token)).cars.find(car => car.id === parked.id);
  assert.equal(parkedAfter.status, 'PARKED');

  const filteredDeadline = renewDeadline + 2 * 3600000;
  const filtered = await batch('renew', [a], { modelId: 'm03', expiresAt: filteredDeadline });
  assert.equal(filtered.renewedCount, 1);
  const afterFilter = tempCars();
  const byModel = (rows, modelId) => rows.find(item => item.modelId === modelId);
  assert.equal(byModel(afterFilter, 'm02').expiresAt, renewDeadline);
  assert.equal(byModel(afterFilter, 'm03').expiresAt, filteredDeadline);

  // 支持将截止时间提前（缩短）或设为相同时间，但仍须晚于当前时间
  const shortenedDeadline = now + 2 * 3600000;
  const shortened = await batch('renew', [a], { expiresAt: shortenedDeadline });
  assert.equal(shortened.renewedCount, 2);
  assert.equal(shortened.expiresAt, shortenedDeadline);
  for (const car of tempCars()) {
    assert.equal(car.expiresAt, shortenedDeadline);
  }
  const sameDeadline = await batch('renew', [a], { expiresAt: shortenedDeadline });
  assert.equal(sameDeadline.renewedCount, 2);
  assert.equal(sameDeadline.expiresAt, shortenedDeadline);
  await batch('renew', [a], { expiresAt: Date.now() - 1000 }, 400);
  await batch('renew', [a], { expiresAt: 'not-a-time' }, 400);
  await batch('renew', [a], { expiresAt: Date.now() + 367 * 24 * 3600000 }, 400);
  await batch('renew', [a], { modelId: 'm26', expiresAt: filteredDeadline + 3600000 }, 409);
  await batch('renew', [a, b], { expiresAt: filteredDeadline + 3600000 }, 409);

  await batch('gift', [a], { modelId: 'm04', expiresAt: Date.now() - 1000 }, 400);
  await batch('gift', [a], { modelId: 'm04', expiresAt: 'not-a-time' }, 400);
  await batch('gift', [a], { modelId: 'm04', expiresAt: Date.now() + 367 * 24 * 3600000 }, 400);
  await batch('gift', [a], { modelId: 'm04', durationHours: 1 }, 400);
  await batch('renew', [a], { durationHours: 1 }, 400);
  assert.equal(db.get('SELECT count(*) AS count FROM cars WHERE playerId = ? AND modelId = ?', a.player.id, 'm04').count, 0);
});

test('批量删号可清理举报记录，并结算未被删除玩家的停车收益', async t => {
  const { request, players: [a, b, visitor], batch, db } = await game(t);
  const visitorCar = (await request('cars', visitor.token)).cars[0];
  const slots = (await request('slots', visitor.token)).slots;
  const targetSlot = slots.find(slot => slot.ownerId === b.player.id);
  await request('park', visitor.token, { carId: visitorCar.id, slotId: targetSlot.id });
  db.run('UPDATE cars SET accruedCoin = 100 WHERE id = ?', visitorCar.id);
  db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount) VALUES (?, ?, ?, ?, ?, ?, 0)',
    'report-fixture', a.player.id, visitor.player.id, b.player.id, targetSlot.id, Date.now());
  const deleted = await batch('delete', [a, b]);
  assert.equal(deleted.count, 2);
  await request('me', a.token, undefined, 401);
  await request('me', b.token, undefined, 401);
  assert.equal((await request('me', visitor.token)).player.coins, 100);
  assert.equal((await request('cars', visitor.token)).cars[0].status, 'IDLE');
  const [income] = (await request('ledger', visitor.token)).list;
  assert.equal(income.type, 'PARK_INCOME');
  assert.equal(income.counterpartyNickname, b.player.nickname);
  assert.equal(db.get('SELECT count(*) AS count FROM reports WHERE reporterId = ?', a.player.id).count, 0);
  assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
});

test('新增车型奔驰大G与管理员限时赠送体验车：不可卖出、不虚增资产与商店物价、到期自动结算回收', async t => {
  const { request, players: [a, b], batch, db } = await game(t);

  // 1. 验证奔驰大G（m26）及扩充后的 36 款目录存在且参数正确
  const carsRes = await request('cars', a.token);
  assert.equal(carsRes.models.length, 36);
  const gClass = carsRes.models.find(m => m.id === 'm26');
  assert.ok(gClass);
  assert.equal(gClass.name, '奔驰大G');
  assert.equal(gClass.price, 2380000);
  assert.equal(gClass.tier, 6);
  assert.equal(gClass.style, 'A');
  assert.ok(gClass.image.startsWith('/art/cars/m26.webp'));
  const l5 = carsRes.models.find(m => m.id === 'm32');
  assert.ok(l5);
  assert.equal(l5.name, '红旗国礼 L5');
  assert.equal(l5.price, 13000000);
  assert.equal(l5.tier, 7);
  assert.equal(l5.style, 'S');
  assert.ok(l5.image.startsWith('/art/cars/m32.webp'));

  const assetBefore = (await request('leaderboard', a.token)).asset.find(r => r.id === a.player.id).asset;
  const shopBefore = await request('shop', a.token);

  // 2. 管理员按截止时间赠送 24 小时奔驰大G
  const deadline = Date.now() + 24 * 3600000;
  const sent = await batch('gift', [a], { modelId: 'm26', quantity: 1, expiresAt: deadline });
  assert.equal(sent.giftedCount, 1);
  assert.equal(sent.expiresAt, deadline);
  assert.ok(sent.expiresAt > Date.now());

  const aCars = (await request('cars', a.token)).cars;
  const tempCar = aCars.find(c => c.modelId === 'm26');
  const permCar = aCars.find(c => c.modelId === 'm01');
  assert.ok(tempCar && tempCar.isTemporary);
  assert.ok(tempCar.expiresAt > Date.now());

  // 3. 限时体验车不点亮永久图鉴、不虚增总资产榜、不拉高商店物价
  const meA = (await request('me', a.token)).player;
  assert.equal(meA.unlockedModels.includes('m26'), false);
  const assetAfter = (await request('leaderboard', a.token)).asset.find(r => r.id === a.player.id).asset;
  assert.equal(assetAfter, assetBefore);
  const shopAfter = await request('shop', a.token);
  assert.equal(shopAfter.economyIndex, shopBefore.economyIndex);

  // 4. 体验车不可卖出，且不能趁机卖掉唯一永久车
  await request('cars/sell', a.token, { carId: tempCar.id }, 400);
  await request('cars/sell', a.token, { carId: permCar.id }, 400);

  // 5. 体验车可以正常停进好友车位赚金币；到期后自动结算收益进钱包并回收车辆、释放车位
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 1);
  await request('park', a.token, { carId: tempCar.id, slotId: bSlot.id });
  const twoHoursAgo = Date.now() - 2 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ?, expiresAt = ? WHERE id = ?',
    twoHoursAgo, twoHoursAgo, Date.now() - 1000, tempCar.id);

  // 拉取 /api/cars 触发惰性回收（也可由 60s 定时器触发）
  const afterExpireCars = (await request('cars', a.token)).cars;
  assert.equal(afterExpireCars.some(c => c.id === tempCar.id), false);
  assert.equal(afterExpireCars.length, 1);

  // 已赚收益完整打入钱包，好友车位已释放
  const finalMe = (await request('me', a.token)).player;
  assert.ok(finalMe.coins > 10000);
  const bSlotAfter = (await request('slots', a.token)).slots.find(s => s.id === bSlot.id);
  assert.equal(bSlotAfter.car, null);
});

test('管理员可封存玩家（保留数据但对其他玩家不可见），玩家上线后自动解封恢复', async t => {
  const { request, players: [a, b], batch, db } = await game(t);
  // 给 B 发金币和车，并互停车制造在场停放状态
  await batch('adjust', [b], { amount: 8800 });
  await batch('gift', [b], { modelId: 'm02', quantity: 1 });
  const aCar = (await request('cars', a.token)).cars[0];
  const bCar = (await request('cars', b.token)).cars[0];
  const aSlotsBefore = (await request('slots', a.token)).slots;
  const bSlot = aSlotsBefore.find(s => s.ownerId === b.player.id);
  const aSlot = aSlotsBefore.find(s => s.ownerId === a.player.id);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  await request('park', b.token, { carId: bCar.id, slotId: aSlot.id });

  // 管理员封存 B
  const archived = await batch('archive', [b]);
  assert.equal(archived.count, 1);
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'archived');

  // B 的数据完整保留，但旧会话已失效，且双方在场停放车辆已安全释放回库
  assert.equal(db.get('SELECT coins FROM players WHERE id = ?', b.player.id).coins, 8800);
  assert.equal(db.get('SELECT count(*) AS c FROM cars WHERE playerId = ?', b.player.id).c, 2);
  await request('me', b.token, undefined, 401);
  const aCarsAfter = (await request('cars', a.token)).cars;
  assert.equal(aCarsAfter.find(c => c.id === aCar.id).status, 'IDLE');

  // 其他玩家 A 无法在车场列表、榜单、热区访问到 B，直接带 slotId 停车也被拒
  const lotsView = await request('slots', a.token);
  assert.equal(lotsView.slots.some(s => s.ownerId === b.player.id), false);
  assert.equal(Boolean(lotsView.ownerCars[b.player.id]), false);
  assert.equal(lotsView.hotspots.some(h => h.id === b.player.id), false);
  const board = await request('leaderboard', a.token);
  assert.equal(board.cash.some(r => r.id === b.player.id), false);
  assert.equal(board.asset.some(r => r.id === b.player.id), false);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id }, 400);

  // 管理台总览仍能看到 B 且标记为 archived
  const adminToken = (await request('admin/login', null, { pin: 'test-admin-pin' })).token;
  const overview = await request('admin/overview', adminToken);
  assert.equal(overview.players.find(p => p.id === b.player.id)?.status, 'archived');

  // B 重新登录上线后自动解封，数据完好，其他玩家立刻恢复访问
  const relogin = await request('auth/login', null, { username: b.player.username, pin: '1234' });
  assert.equal(relogin.player.coins, 8800);
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'active');
  assert.equal((await request('cars', relogin.token)).cars.length, 2);
  const lotsRestored = await request('slots', a.token);
  assert.equal(lotsRestored.slots.some(s => s.ownerId === b.player.id), true);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });

  // 再次封存并重置 PIN，补设 PIN 登录同样自动解封；管理员也可手动解封
  await batch('archive', [b]);
  await batch('reset-pin', [b]);
  const setupRes = await request('auth/setup-pin', null, { username: b.player.username, pin: '5678' });
  assert.equal(setupRes.player.id, b.player.id);
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'active');

  await batch('archive', [b]);
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'archived');
  await batch('unarchive', [b]);
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'active');
});
