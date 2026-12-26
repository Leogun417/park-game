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
  if (!Date.now.mock) {
    const origNow = Date.now;
    const bjMin = ((Math.floor(origNow() / 60000) + 480) % 1440 + 1440) % 1440;
    if (bjMin < 480) t.mock.method(Date, 'now', () => origNow() + 8 * 3600000);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v3-shop-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler, ctx;
  t.after(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const globals = {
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
  };
  function restart() {
    db?.close();
    ctx = vm.createContext({ ...globals });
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
    players.push(await request('auth/register', null, { inviteCode, username: '店' + i, pin: '1234' }));
  }
  return { request: require('./parking-request')(request), players, db, adminToken, ctx, restart };
}

test('商店动态定价 E_fleet、日/周限购与背包上限', async t => {
  const { request, players: [a], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 5000000 });

  // 初始只有 1 辆 m01（inc8h=16000），分母取 min(cars.length, maxActiveCars) = 1
  const s1 = await request('shop', a.token);
  assert.equal(s1.economyIndex, 16000);
  const insure1 = s1.items.find(i => i.id === 'insure');
  assert.equal(insure1.price, 1800); // 16000 * 0.11
  const shield1 = s1.items.find(i => i.id === 'shield');
  assert.equal(shield1.price, 3200); // 16000 * 0.20

  // 买 1 辆 m20：当日基准只升不降，立即向上抬高 E_fleet
  await request('cars/buy', a.token, { modelId: 'm20' });
  const sSameDay = await request('shop', a.token);
  assert.ok(sSameDay.economyIndex > s1.economyIndex);
  db.run("UPDATE players SET economyIndexDay = '2020-01-01' WHERE id = ?", a.player.id);
  const s2 = await request('shop', a.token);
  assert.equal(s2.economyIndex, sSameDay.economyIndex);

  // shield：周限购 1，背包上限 1
  await request('shop/buy', a.token, { itemId: 'shield' }, 200);
  await request('shop/buy', a.token, { itemId: 'shield' }, 400); // 背包满

  // insure：日限购 2，背包上限 2
  await request('shop/buy', a.token, { itemId: 'insure' }, 200);
  await request('shop/buy', a.token, { itemId: 'insure' }, 200);
  await request('shop/buy', a.token, { itemId: 'insure' }, 400); // 背包满
});

test('防破防违停险：1h内投保、对他人隐身、普通罚单减免60%且超时附加不减免', async t => {
  const { request, players: [a, b], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('shop/buy', a.token, { itemId: 'insure' });
  await request('shop/buy', a.token, { itemId: 'insure' });
  await request('shop/buy', a.token, { itemId: 'shield' });

  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });

  // 超过 1 小时禁止投保
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', Date.now() - 61 * 60000, Date.now() - 61 * 60000, carA.id);
  await request('items/use', a.token, { itemId: 'insure', targetId: carA.id }, 400);

  // 回到 20 分钟内正常投保
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', Date.now() - 20 * 60000, Date.now() - 20 * 60000, carA.id);
  await request('items/use', a.token, { itemId: 'insure', targetId: carA.id }, 200);
  // 同车不可叠加 shield
  await request('items/use', a.token, { itemId: 'shield', targetId: carA.id }, 409);

  // 隐身校验：车主可见 myEffect，车位主不可见
  const slotViewA = (await request('slots', a.token)).slots.find(s => s.id === bSlot0.id);
  const slotViewB = (await request('slots', b.token)).slots.find(s => s.id === bSlot0.id);
  assert.equal(slotViewA.car.myEffect.type, 'INSURE');
  assert.equal(slotViewB.car.myEffect, undefined);

  // 停满 6 小时被贴条：原始罚金按 40% 收取，且车位主按减免后罚金分 85%（零通胀）
  const t6h = Date.now() - 6 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h, t6h, carA.id);
  const rawQuote = (await request('slots', b.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.amount;
  const tick1 = await request('ticket', b.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(tick1.insured, true);
  assert.equal(tick1.fine, Math.round(rawQuote * 0.40));
  assert.equal(tick1.hostReward, Math.floor(tick1.fine * 0.85));

  // 回库后 car 级 active_effects 已清除
  assert.equal(db.get("SELECT count(*) AS c FROM active_effects WHERE scopeType = 'car' AND targetId = ?", carA.id).c, 0);

  // 再次停入并测试 >8h 超时附加部分不减免
  db.run('DELETE FROM lot_cooldowns');
  db.run('UPDATE slots SET lastTicketAt = 0 WHERE id = ?', bSlot0.id);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('items/use', a.token, { itemId: 'insure', targetId: carA.id }, 200);
  const t12h = Date.now() - 12 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t12h, t12h, carA.id);
  const model = (await request('cars', a.token)).models.find(m => m.id === carA.modelId);
  const raw12h = (await request('slots', b.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.amount;
  const expected12h = Math.round(model.fine8h * 0.40) + (raw12h - model.fine8h);
  const tick2 = await request('ticket', b.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(tick2.fine, expected12h);
});

test('防破防违停险升级：6h 前免疫路人免费举报（不防贴条与随手拍），满 6h 后正常可举报并享 60% 减免', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('shop/buy', a.token, { itemId: 'insure' });
  await request('shop/buy', a.token, { itemId: 'insure' });
  await request('shop/buy', c.token, { itemId: 'bounty' });

  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('items/use', a.token, { itemId: 'insure', targetId: carA.id }, 200);

  // 停满 4 小时：路人 C 免费举报被违停险 6h 免举报拦截（409），车仍在位、保单未消、C 无冷却
  const t4h = Date.now() - 4 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t4h, t4h, carA.id);
  await request('report', c.token, { slotId: bSlot0.id, carId: carA.id }, 409);
  assert.equal((await request('slots', c.token)).reportCooldownUntil, 0);
  assert.equal((await request('slots', a.token)).slots.find(s => s.id === bSlot0.id).car.myEffect.type, 'INSURE');

  // 随手拍加急单不受违停险 6h 免免费举报拦截，仍可直接执法并按 60% 减免结算
  const raw4h = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.amount;
  const bountyRes = await request('items/use', c.token, { itemId: 'bounty', targetId: bSlot0.id });
  assert.equal(bountyRes.insured, true);
  assert.equal(bountyRes.fine, Math.round(raw4h * 0.40));

  // 再停一次并投保，停满 6 小时后路人免费举报放行（100% 必成）并按 60% 减免结算
  db.run('DELETE FROM lot_cooldowns');
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('items/use', a.token, { itemId: 'insure', targetId: carA.id }, 200);
  const t6h = Date.now() - 6 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h, t6h, carA.id);
  const raw6h = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.amount;
  const rep6h = await request('report', c.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(rep6h.insured, true);
  assert.equal(rep6h.fine, Math.round(raw6h * 0.40));
});

test('你知道我爸是谁吗：首次免疫贴条/举报并原地开启公开金牌护盾至 8h、48h冷却与8h后自动失效', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('shop/buy', a.token, { itemId: 'shield' });
  await request('shop/buy', c.token, { itemId: 'bounty' });

  const carA = (await request('cars', a.token)).cars[0];
  const slots = (await request('slots', a.token)).slots;
  const bSlot0 = slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const cSlot0 = slots.find(s => s.ownerId === c.player.id && s.index === 0);

  // 场景1：停在 B 家，30 分钟内潜伏激活金牌（他人不可见），被 B 贴条后免疫并开启公开护盾，车不回库！
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('items/use', a.token, { itemId: 'shield', targetId: carA.id }, 200);
  const beforeTriggerB = (await request('slots', b.token)).slots.find(s => s.id === bSlot0.id);
  assert.equal(beforeTriggerB.car.activeShield, null);
  assert.equal(beforeTriggerB.car.myEffect, undefined);

  const t2h = Date.now() - 2 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t2h, t2h, carA.id);
  db.run("UPDATE active_effects SET expiresAt = ? WHERE scopeType = 'car' AND targetId = ?", t2h + 8 * 3600000, carA.id);

  const bBefore = (await request('me', b.token)).player.coins;
  const res1 = await request('ticket', b.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(res1.shielded, true);
  assert.equal(res1.shieldActive, true);
  assert.equal(res1.fine, 0);
  assert.equal(res1.income, 0); // 车辆继续停放，未回库结算
  assert.ok(res1.consolation > 0);
  assert.equal(res1.dailyTicketCount, 0); // 不消耗 B 的每日全额贴条次数
  assert.equal((await request('me', b.token)).player.coins, bBefore + res1.consolation);

  // 车辆依然安全停在 B 的车位上，且金牌护盾对所有人公开可见
  const afterTriggerB = (await request('slots', b.token)).slots.find(s => s.id === bSlot0.id);
  assert.equal(afterTriggerB.car.id, carA.id);
  assert.ok(afterTriggerB.car.activeShield && afterTriggerB.car.activeShield.expiresAt > Date.now());

  // 护盾生效期间（<8h），再次贴条、举报、随手拍全部被 409 拦截，且不消耗随手拍、不重复发安抚费
  await request('ticket', b.token, { slotId: bSlot0.id, carId: carA.id }, 409);
  const t4hB = Date.now() - 4 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t4hB, t4hB, carA.id);
  db.run("UPDATE active_effects SET expiresAt = ? WHERE scopeType = 'car' AND targetId = ?", t4hB + 8 * 3600000, carA.id);
  await request('report', c.token, { slotId: bSlot0.id, carId: carA.id }, 409);
  await request('items/use', c.token, { itemId: 'bounty', targetId: bSlot0.id }, 409);
  const cBountyQty = (await request('shop', c.token)).items.find(i => i.id === 'bounty').qty;
  assert.equal(cBountyQty, 1); // 拦截后未扣道具
  assert.equal((await request('me', b.token)).player.coins, bBefore + res1.consolation); // 未重复发安抚费

  // 车主自己开回库，48h 内对同一好友 B 再次激活应被拦截
  await request('unpark', a.token, { carId: carA.id, slotId: bSlot0.id });
  db.run('DELETE FROM lot_cooldowns');
  db.run("UPDATE player_items SET qty = 2 WHERE playerId = ? AND itemId = 'shield'", a.player.id);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('items/use', a.token, { itemId: 'shield', targetId: carA.id }, 400);
  await request('unpark', a.token, { carId: carA.id });

  // 场景2：停在 C 家，被 B（第三人）满 6 小时举报（100% 必成）触发金牌免疫并开盾（不回库、不扣次数、不触发举报冷却）
  await request('park', a.token, { carId: carA.id, slotId: cSlot0.id });
  await request('items/use', a.token, { itemId: 'shield', targetId: carA.id }, 200);
  const t6h = Date.now() - 6 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h, t6h, carA.id);
  db.run("UPDATE active_effects SET expiresAt = ? WHERE scopeType = 'car' AND targetId = ?", t6h + 8 * 3600000, carA.id);
  const repShield = await request('report', b.token, { slotId: cSlot0.id, carId: carA.id });
  assert.equal(repShield.shielded, true);
  assert.equal(repShield.shieldActive, true);
  assert.equal(repShield.todayCount, 0); // 触发金牌不计入举报次数也不触发冷却
  assert.ok(repShield.consolation > 0);
  assert.equal((await request('slots', b.token)).reportCooldownUntil, 0);

  // 场景3：停超 8 小时后护盾自动失效（expiresAt = parkedAt + 8h），可正常超时举报
  const t9h = Date.now() - 9 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t9h, t9h, carA.id);
  db.run("UPDATE active_effects SET expiresAt = ? WHERE scopeType = 'car' AND targetId = ?", t9h + 8 * 3600000, carA.id);
  const repOver = await request('report', b.token, { slotId: cSlot0.id, carId: carA.id });
  assert.equal(repOver.shielded, false);
  assert.ok(repOver.fine > 0);
  assert.equal(repOver.todayCount, 1);
});

test('随手拍加急单：满3h可用、无视30m举报冷却、全额执法早报现拿35%线人费且总返还<=70%', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c], db, adminToken } = await game(t);
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 200000 });
  const buy = await request('shop/buy', c.token, { itemId: 'bounty' });

  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });

  // 先用一次 6h 免费举报（100% 必成）让 C 进入 30 分钟免费举报冷却
  const t6h = Date.now() - 6 * 3600000;
  const t35 = Date.now() - 3.5 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h, t6h, carA.id);
  const freeRep = await request('report', c.token, { slotId: bSlot0.id, carId: carA.id });
  assert.equal(freeRep.todayCount, 1);

  // 再次停入：2.5h 不满 3h 随手拍不可用
  db.run('DELETE FROM lot_cooldowns');
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  const t25 = Date.now() - 2.5 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t25, t25, carA.id);
  await request('items/use', c.token, { itemId: 'bounty', targetId: bSlot0.id }, 400);

  // 满 3.5h 时：C 仍在免费举报冷却（429），但随手拍无视冷却且跳过早报折算按 100% 全额执法，现拿 35% 线人费！
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t35, t35, carA.id);
  await request('report', c.token, { slotId: bSlot0.id, carId: carA.id }, 429);
  const rawFine35 = (await request('slots', c.token)).slots.find(s => s.id === bSlot0.id).car.ticketPenalty.amount;
  const cBefore = (await request('me', c.token)).player.coins;
  const res = await request('items/use', c.token, { itemId: 'bounty', targetId: bSlot0.id });
  assert.equal(res.shielded, false);
  assert.equal(res.poolCredit, 0);
  assert.equal(res.fine, rawFine35); // 100% 全额罚金，跳过早报折算
  assert.equal(res.informantFee, Math.min(Math.floor(res.fine * 35 / 100), Math.floor(buy.price * 1.2)));
  assert.equal((await request('me', c.token)).player.coins, cBefore + res.informantFee);

  // 校验 rb_ 记录保证总返还 <= 70%（净销毁 >= 30%）
  const repRow = db.get("SELECT * FROM reports WHERE reporterId = ? AND id LIKE 'rb_%'", c.player.id);
  assert.ok(repRow);
  assert.ok(res.informantFee + Math.floor(repRow.fineAmount * 0.70) <= Math.floor(res.fine * 0.70));
});

test('迎宾招财牌：挂自家空位、不占出车名额、满 1h 安全离场双方得奖与免费撤下', async t => {
  const { request, players: [a, b, c], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('admin/players/' + b.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 200000 });
  await request('shop/buy', a.token, { itemId: 'cone' });
  await request('shop/buy', a.token, { itemId: 'cone' });
  await request('shop/buy', c.token, { itemId: 'cone' });

  const slots = (await request('slots', a.token)).slots;
  const bSlot0 = slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const carC = (await request('cars', c.token)).cars[0];

  // A 已派出全部 2 辆车（达到同时出车上限 2/2），依然可以正常挂迎宾招财牌（不占用出车名额）
  await request('cars/buy', a.token, { modelId: 'm02' });
  const aCars = (await request('cars', a.token)).cars;
  const cSlots = slots.filter(s => s.ownerId === c.player.id);
  await request('park', a.token, { carId: aCars[0].id, slotId: cSlots[0].id });
  await request('park', a.token, { carId: aCars[1].id, slotId: cSlots[1].id });

  // 挂在 A 自家 0 号空位
  const ownSlot0 = slots.find(s => s.ownerId === a.player.id && s.index === 0);
  const ownSlot1 = slots.find(s => s.ownerId === a.player.id && s.index === 1);
  // 不能挂在好友车位
  await request('items/use', a.token, { itemId: 'cone', targetId: bSlot0.id }, 400);
  const placed = await request('items/use', a.token, {
    itemId: 'cone', targetId: ownSlot0.id, extra: { message: '欢迎来停！' }
  });
  assert.equal(placed.message, '欢迎来停！');
  assert.equal(placed.mode, 'welcome');

  // 自家同一时间不能挂第 2 个迎宾牌
  await request('items/use', a.token, { itemId: 'cone', targetId: ownSlot1.id }, 409);

  // 好友 C 可以正常停入迎宾位
  await request('park', c.token, { carId: carC.id, slotId: ownSlot0.id }, 200);
  // 停满 1 小时安全离开后，双方各拿迎宾奖励与场地费，迎宾牌自动消耗
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', Date.now() - 65 * 60000, Date.now() - 65 * 60000, carC.id);
  const aBefore = (await request('me', a.token)).player.coins;
  const unp = await request('unpark', c.token, { carId: carC.id });
  assert.ok(unp.welcomeBonus > 0);
  assert.equal((await request('me', a.token)).player.coins, aBefore + placed.rewardCoins);

  // 再次挂牌并测试车位主免费撤下
  await request('items/use', a.token, { itemId: 'cone', targetId: ownSlot0.id });
  const free = await request('slots/unlock', a.token, { slotId: ownSlot0.id, mode: 'free' });
  assert.equal(free.fee, 0);
});

test('相同价格的稳健、均衡和激进车共享商店报价、实付价和拆锥费', async t => {
  const { request, players: [a], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  // 正式目录没有同价车型，临时将三款不同产值的车定为 25 万。
  const { MODELS } = require('../runtime/server/catalog');
  for (const id of ['m08', 'm04', 'm05']) {
    const model = MODELS.find(m => m.id === id);
    const originalPrice = model.price;
    t.after(() => { model.price = originalPrice; });
    model.price = 250000;
    db.run('UPDATE cars SET modelId = ? WHERE playerId = ?', id, a.player.id);
    const shop = await request('shop', a.token);
    assert.equal(shop.economyIndex, 36100);
    assert.equal(shop.coneUnlockFee, 1800);
    assert.deepEqual(Object.fromEntries(shop.items.filter(i => i.purchasable !== false).map(i => [i.id, i.price])),
      { insure: 4000, shield: 7200, valet_vip: 1800, cone: 1400, dispatch_luck: 2500, bounty: 2900, report_coffee: 1100 });
  }
  const balance = (await request('me', a.token)).player.coins;
  const purchase = await request('shop/buy', a.token, { itemId: 'bounty' });
  assert.equal(purchase.price, 2900);
  assert.equal((await request('me', a.token)).player.coins, balance - 2900);
  assert.equal((await request('shop', a.token)).items.find(i => i.id === 'bounty').qty, 1);
  const ledger = (await request('ledger', a.token)).list;
  assert.equal(ledger.find(row => row.type === 'BUY_ITEM').amount, -2900);
});

test('购买道具在扣款时按已扩容的名额选取最高基础满产，卖车后按实际辆数报价', async t => {
  const { request, players: [a], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 1000000 });
  await request('cars/buy', a.token, { modelId: 'm04' });
  await request('cars/buy', a.token, { modelId: 'm08' });
  assert.equal((await request('shop', a.token)).economyIndex, 37000);
  // 同日扩容时基准只升不降（不因稀释而下降）；并保留另一终端已支付的扩容费。
  const [purchase, expanded] = await Promise.all([
    request('shop/buy', a.token, { itemId: 'insure' }),
    request('me/expand-fleet', a.token, {})
  ]);
  assert.equal((await request('shop', a.token)).economyIndex, 37000);
  assert.equal(purchase.price, 4100);
  assert.equal(purchase.coins, expanded.coins - 4100);
  // 跨日后按扩容后的 3 车名额重算基准（0.6*max + 0.4*avg）
  db.run("UPDATE players SET economyIndexDay = '2020-01-01' WHERE id = ?", a.player.id);
  assert.equal((await request('shop', a.token)).economyIndex, 34300);
  const suv = (await request('cars', a.token)).cars.find(c => c.modelId === 'm08');
  await request('cars/sell', a.token, { carId: suv.id });
  assert.equal((await request('shop', a.token)).economyIndex, 34300);
  // 再次跨日后按实际剩余辆数重算基准
  db.run("UPDATE players SET economyIndexDay = '2020-01-01' WHERE id = ?", a.player.id);
  assert.equal((await request('shop', a.token)).economyIndex, 32000);
  assert.equal((await request('shop/buy', a.token, { itemId: 'insure' })).price, 3500);
});

test('拆旧版反光锥按最新名额核价，并保留另一终端已经支付的扩容费', async t => {
  const { request, players: [a, b], db, adminToken } = await game(t);
  for (const p of [a, b]) {
    await request('admin/players/' + p.player.id + '/adjust', adminToken, { amount: 1000000 });
  }
  await request('cars/buy', a.token, { modelId: 'm04' });
  await request('cars/buy', a.token, { modelId: 'm08' });
  const slotId = (await request('slots', b.token)).slots.find(s => s.ownerId === a.player.id).id;
  // 模拟升级前遗留的旧版锁位反光锥，验证兼容拆锥扣费路径仍正常
  const now = Date.now();
  db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
    VALUES ('ef_legacy_cone', 'slot', ?, ?, 'CONE', '{"byUsername":"友"}', ?, ?)`,
    slotId, b.player.id, now + 2 * 3600000, now);
  const [paid, expanded] = await Promise.all([
    request('slots/unlock', a.token, { slotId, mode: 'paid' }),
    request('me/expand-fleet', a.token, {})
  ]);
  assert.equal(paid.fee, 1900);
  assert.equal((await request('shop', a.token)).coneUnlockFee, paid.fee);
  assert.equal((await request('me', a.token)).player.coins, expanded.coins - 1900);
  const ledger = (await request('ledger', a.token)).list;
  assert.equal(ledger.find(row => row.type === 'CONE_UNLOCK').amount, -1900);
});

test('仅有体验车时按下限报价，余额不足、限购和满包都不改变钱包、库存或流水', async t => {
  const { request, players: [a], adminToken, db } = await game(t);
  db.run("UPDATE cars SET modelId = 'm15', expiresAt = ? WHERE playerId = ?", Date.now() + 3600000, a.player.id);
  assert.equal((await request('shop', a.token)).economyIndex, 16000);
  async function snapshot() {
    return [
      (await request('me', a.token)).player.coins,
      (await request('shop', a.token)).items,
      (await request('ledger', a.token)).list
    ];
  }
  async function rejectsPurchase(itemId, status) {
    const before = await snapshot();
    await request('shop/buy', a.token, { itemId }, status);
    assert.deepEqual(await snapshot(), before);
  }
  await rejectsPurchase('shield', 400);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 50000 });
  await request('shop/buy', a.token, { itemId: 'bounty' });
  await rejectsPurchase('bounty', 429);
  await request('shop/buy', a.token, { itemId: 'shield' });
  await rejectsPurchase('shield', 400);
});

test('随手拍先买先用，补购不改旧单购价', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c], db, adminToken, ctx } = await game(t);
  const bag = async () => (await request('shop', c.token)).items.find(i => i.id === 'bounty');
  for (const p of [a, c]) await request('admin/players/' + p.player.id + '/adjust', adminToken, { amount: 3000000 });
  await request('cars/buy', c.token, { modelId: 'm16' });
  assert.equal((await request('shop/buy', c.token, { itemId: 'bounty' })).price, 1800);
  db.run("UPDATE shop_purchases SET periodKey = 'D:2020-01-01'");
  for (const modelId of ['m03', 'm22']) await request('cars/buy', c.token, { modelId });
  db.run("UPDATE players SET economyIndexDay = '2020-01-01' WHERE id = ?", c.player.id);
  assert.equal((await request('shop/buy', c.token, { itemId: 'bounty' })).price, 3900);
  assert.equal((await bag()).qty, 2);
  assert.equal((await bag()).nextPaidPrice, 1800);

  await request('cars/buy', a.token, { modelId: 'm26' });
  const car = (await request('cars', a.token)).cars.find(c => c.modelId === 'm26');
  const slot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  const use = { itemId: 'bounty', targetId: slot.id };
  const wallet = async () => (await request('me', c.token)).player.coins;
  const before = await wallet();
  for (const fee of [5400, 11700]) {
    db.run('DELETE FROM lot_cooldowns');
    await request('park', a.token, { carId: car.id, slotId: slot.id });
    const quote = async () => (await request('slots', c.token)).slots.find(s => s.id === slot.id).car.ticketPenalty;
    const early = Date.now() - 419 * 60000;
    db.run('UPDATE cars SET parkedAt=?, lastSettleAt=? WHERE id=?', early, early, car.id);
    const preview = await quote();
    assert.equal(preview.bounty.feeCap, fee === 5400 ? 2160 : 4680);
    assert.equal(preview.bounty.informantFee, preview.bounty.feeCap);
    assert.equal(preview.bounty.poolCredit, 0);
    const start = Date.now() - 420 * 60000;
    db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', start, start, car.id);
    await request('items/use', c.token, { ...use, reportStage: preview.report.stage }, 409);
    await request('items/use', c.token, { ...use, bountyPrice: 1 }, 409);
    const big = await quote();
    assert.equal(big.bounty.feeCap, fee);
    assert.ok(big.bounty.poolCredit > 0);
    if (fee === 5400) {
      await request('items/use', c.token, { ...use, parkingId: 'stale' }, 409);
      db.run("CREATE TRIGGER abort_report BEFORE INSERT ON reports BEGIN SELECT RAISE(ABORT, 'test'); END");
      await request('items/use', c.token, use, 500);
      db.run('DROP TRIGGER abort_report');
      assert.equal(await wallet(), before);
      assert.equal((await bag()).qty, 2);
      assert.equal((await bag()).nextPaidPrice, 1800);
    }
    const res = await request('items/use', c.token, use);
    assert.equal(res.informantFee, fee);
    assert.equal(res.poolCredit, big.bounty.poolCredit);
    assert.equal(res.poolBasis, big.bounty.poolBasis);
    assert.equal((await bag()).nextPaidPrice, fee === 5400 ? 3900 : 0);
  }
  assert.equal((await bag()).qty, 0);
  assert.equal(await wallet(), before + 17100);
  const rank = await request('leaderboard', c.token);
  assert.ok(rank.todayPool > 0);
  vm.runInContext('settleReportRewards(Date.now() + 86400000)', ctx);
  assert.equal(await wallet(), before + 17100 + Math.floor(rank.todayPool / 2));
});

test('旧随手拍升级，重启补购后先消耗旧单，暗盾仍扣单', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T12:00:00+08:00'));
  const { request, players: [a, b, c], db, adminToken, restart } = await game(t);
  const bag = async () => (await request('shop', c.token)).items.find(i => i.id === 'bounty');
  db.run('ALTER TABLE player_items DROP COLUMN bountyPrices');
  db.run("INSERT INTO player_items VALUES (?, 'bounty', 1, 1300)", c.player.id);
  db.run('PRAGMA user_version = 10');
  restart();
  for (const p of [a, c]) await request('admin/players/' + p.player.id + '/adjust', adminToken, { amount: 50000 });
  await request('shop/buy', c.token, { itemId: 'bounty' });
  const reopened = restart();
  assert.equal((await bag()).nextPaidPrice, 1300);
  assert.equal((await bag()).qty, 2);
  const car = (await request('cars', a.token)).cars[0];
  const slot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);
  await request('park', a.token, { carId: car.id, slotId: slot.id });
  await request('shop/buy', a.token, { itemId: 'shield' });
  await request('items/use', a.token, { itemId: 'shield', targetId: car.id });
  const start = Date.now() - 4 * 3600000;
  reopened.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', start, start, car.id);
  const use = { itemId: 'bounty', targetId: slot.id };
  const result = await request('items/use', c.token, use);
  assert.equal(result.shielded, true);
  assert.ok(result.consolation > 0);
  await request('items/use', c.token, use, 409);
  assert.equal((await bag()).qty, 1);
  assert.equal((await bag()).nextPaidPrice, 1300);
});

test('低调位稳健车停 373 分钟仍为早报，08:25 白天实扣 11777，线人费按 1.2× 购价封顶，无分红', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-11T08:25:00+08:00'));
  const { request, players: [a, b, c], db, adminToken } = await game(t);
  db.run("UPDATE cars SET modelId='m04' WHERE playerId=?", c.player.id);
  db.run("UPDATE cars SET modelId='m23' WHERE playerId=?", a.player.id);
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 50000 });
  const buy = await request('shop/buy', c.token, { itemId: 'bounty' });
  assert.equal(buy.price, 2900);
  const car = (await request('cars', a.token)).cars[0];
  const slot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 1);
  await request('park', a.token, { carId: car.id, slotId: slot.id });
  const start = Date.now() - 373 * 60000;
  db.run('UPDATE cars SET parkedAt=?, lastSettleAt=?, factor=10000 WHERE id=?', start, start, car.id);
  const result = await request('items/use', c.token, { itemId: 'bounty', targetId: slot.id });
  assert.equal(result.fine, 11777);
  assert.equal(result.informantFee, 3480);
  assert.equal(result.isBigFish, false);
  assert.equal(result.poolCredit, 0);
  assert.equal((await request('me', c.token)).player.coins, buy.coins + 3480);
  const rank = await request('leaderboard', c.token);
  assert.equal(rank.todayPoolSummary.added, 4121);
  assert.equal(rank.todayReports[0].reward, 0);
});

test('商店基准每日零点锁定重算，发版首次启动强制重算一次', async t => {
  let now = Date.parse('2026-12-15T23:50:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a], db, adminToken, restart } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 5000000 });
  const day1Before = (await request('shop', a.token)).economyIndex;
  assert.equal(day1Before, 16000);

  // 同日买豪车：当日基准只升不降，立即向上抬高
  await request('cars/buy', a.token, { modelId: 'm20' });
  const afterBuyM20 = (await request('shop', a.token)).economyIndex;
  assert.ok(afterBuyM20 > day1Before);

  // 同日卖掉 m20：当日基准锁定不下降
  const m20Car = (await request('cars', a.token)).cars.find(c => c.modelId === 'm20');
  await request('cars/sell', a.token, { carId: m20Car.id });
  assert.equal((await request('shop', a.token)).economyIndex, afterBuyM20);

  // 模拟新版本上线首次启动（无初始化标记）：强制重算当日基准回落至当前车队水平
  db.run("DELETE FROM meta WHERE key = 'dailyEconomyIndexInitV1'");
  restart();
  const afterForceInit = (await request('shop', a.token)).economyIndex;
  assert.equal(afterForceInit, day1Before);

  // 再买更高价车并随后卖出：跨北京时间 00:00 后自动重算回落
  await request('cars/buy', a.token, { modelId: 'm26' });
  const afterBuyM26 = (await request('shop', a.token)).economyIndex;
  assert.ok(afterBuyM26 > afterForceInit);
  const m26Car = (await request('cars', a.token)).cars.find(c => c.modelId === 'm26');
  await request('cars/sell', a.token, { carId: m26Car.id });
  assert.equal((await request('shop', a.token)).economyIndex, afterBuyM26);
  now = Date.parse('2026-12-16T00:01:00+08:00');
  const day2 = (await request('shop', a.token)).economyIndex;
  assert.equal(day2, day1Before);
});

test('夜间（00:00–08:00）暂停使用随手拍加急单且不消耗库存，08:00 后恢复正常使用', async t => {
  let now = Date.parse('2026-12-26T04:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [a, b, c], db, adminToken } = await game(t);
  await request('admin/players/' + c.player.id + '/adjust', adminToken, { amount: 50000 });
  // 夜间仍可正常购买随手拍囤货
  const buy = await request('shop/buy', c.token, { itemId: 'bounty' });
  assert.ok(buy.price > 0);
  const car = (await request('cars', a.token)).cars[0];
  const slot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  await request('park', a.token, { carId: car.id, slotId: slot.id });
  const start = now - 6 * 3600000;
  db.run('UPDATE cars SET parkedAt=?, lastSettleAt=? WHERE id=?', start, start, car.id);

  // 夜间视图标记 nightBlocked = true，且接口返回 400 拒绝使用、不扣库存
  const nightSlot = (await request('slots', c.token)).slots.find(s => s.id === slot.id);
  assert.equal(nightSlot.car.ticketPenalty.bounty.nightBlocked, true);
  const blocked = await request('items/use', c.token, {
    itemId: 'bounty', targetId: slot.id, parkingId: nightSlot.car.parkingId,
    reportStage: nightSlot.car.ticketPenalty.report.stage,
    bountyPrice: nightSlot.car.ticketPenalty.bounty.paidPrice
  }, 400);
  assert.match(blocked.error, /夜间保护时段/);
  assert.equal((await request('shop', c.token)).items.find(i => i.id === 'bounty').qty, 1);

  // 跨过 08:00 进入白天：nightBlocked = false，随手拍正常生效
  now = Date.parse('2026-12-26T08:00:00+08:00');
  const daySlot = (await request('slots', c.token)).slots.find(s => s.id === slot.id);
  assert.equal(daySlot.car.ticketPenalty.bounty.nightBlocked, false);
  const used = await request('items/use', c.token, {
    itemId: 'bounty', targetId: slot.id, parkingId: daySlot.car.parkingId,
    reportStage: daySlot.car.ticketPenalty.report.stage,
    bountyPrice: daySlot.car.ticketPenalty.bounty.paidPrice
  });
  assert.equal(used.shielded, false);
  assert.ok(used.informantFee > 0);
  assert.equal((await request('shop', c.token)).items.find(i => i.id === 'bounty').qty, 0);
});
