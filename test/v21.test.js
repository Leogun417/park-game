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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v21-test-'));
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
  const { codes } = await request('admin/invites', adminToken, { count: 4 });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, nickname: '友' + i, pin: '1234' }));
  }
  return { request: require('./parking-request')(request), players, db, adminToken };
}

test('自助修改 PIN 校验原口令与错误锁定，修改后新 PIN 可正常登录', async t => {
  const { request, players: [a] } = await game(t);
  await request('me/pin', a.token, { oldPin: '1234', newPin: '1234' }, 400);
  await request('me/pin', a.token, { oldPin: '1234', newPin: 'abcd' }, 400);
  await request('me/pin', a.token, { oldPin: '0000', newPin: '5678' }, 403);
  await request('me/pin', a.token, { oldPin: '1234', newPin: '5678' }, 200);
  await request('auth/login', null, { nickname: a.player.nickname, pin: '1234' }, 403);
  const relogin = await request('auth/login', null, { nickname: a.player.nickname, pin: '5678' }, 200);
  assert.ok(relogin.token);

  for (let i = 0; i < 4; i++) {
    await request('me/pin', relogin.token, { oldPin: '9999', newPin: '1111' }, 403);
  }
  await request('me/pin', relogin.token, { oldPin: '9999', newPin: '1111' }, 403);
  await request('me/pin', relogin.token, { oldPin: '5678', newPin: '1111' }, 429);
});

test('二手 60% 卖车守卫唯一车与停放状态，卖出后保留图鉴点亮', async t => {
  const { request, players: [a, b], adminToken } = await game(t);
  const firstCar = (await request('cars', a.token)).cars[0];
  await request('cars/sell', a.token, { carId: firstCar.id }, 400);

  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 100000 });
  await request('cars/buy', a.token, { modelId: 'm02' });
  const myCars = (await request('cars', a.token)).cars;
  const gull = myCars.find(c => c.modelId === 'm02');
  assert.ok(gull);

  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);
  await request('park', a.token, { carId: gull.id, slotId: bSlot.id });
  await request('cars/sell', a.token, { carId: gull.id }, 409);

  await request('unpark', a.token, { carId: gull.id, slotId: bSlot.id });
  const sold = await request('cars/sell', a.token, { carId: gull.id });
  assert.equal(sold.refund, 41880);
  const meAfter = (await request('me', a.token)).player;
  assert.ok(meAfter.unlockedModels.includes('m02'));
  const ledger = (await request('ledger', a.token)).list;
  assert.equal(ledger[0].type, 'SELL_CAR');
  assert.equal(ledger[0].amount, 41880);
});

test('借停留言、离线简报汇总及标记已读清空流程', async t => {
  const { request, players: [a, b], db } = await game(t);
  const aCar = (await request('cars', a.token)).cars[0];
  const slots = (await request('slots', a.token)).slots;
  const aOwnSlot = slots.find(s => s.ownerId === a.player.id);
  const bSlot = slots.find(s => s.ownerId === b.player.id);

  // 停自家车位不发借停留言
  await request('park', a.token, { carId: aCar.id, slotId: aOwnSlot.id, message: '自停不发' });
  assert.equal((await request('messages', a.token)).list.length, 0);
  await request('unpark', a.token, { carId: aCar.id, slotId: aOwnSlot.id });

  // 停好友车位附带借停留言，先让 b 的 lastSeenAt 退回到 10 秒前
  const past = Date.now() - 10_000;
  db.run('UPDATE players SET lastSeenAt = ? WHERE id = ?', past, b.player.id);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id, message: '借停一下' });

  const bMsgs = (await request('messages', b.token)).list;
  assert.equal(bMsgs.length, 1);
  assert.equal(bMsgs[0].fromId, a.player.id);
  assert.equal(bMsgs[0].text, '【借停】借停一下');

  const briefing = await request('briefing', b.token);
  assert.equal(briefing.hasUpdates, true);
  assert.equal(briefing.messages.length, 1);
  assert.equal(briefing.parkedOnMe.length, 1);

  await request('me/seen', b.token, {});
  const cleared = await request('briefing', b.token);
  assert.equal(cleared.hasUpdates, false);

  const aCars = (await request('cars', a.token)).cars;
  assert.equal(aCars[0].lastSlotId, bSlot.id);
  assert.ok(aCars[0].lastParkAt > 0);
});

test('广场动态播报、今日实时举报榜与五杀播报', async t => {
  const { request, players: [a, b, c, d], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 500000 });
  await request('cars/buy', a.token, { modelId: 'm05' });

  const slots = (await request('slots', a.token)).slots;
  const bSlot = slots.find(s => s.ownerId === b.player.id);
  const cSlot = slots.find(s => s.ownerId === c.player.id);
  const dSlots = slots.filter(s => s.ownerId === d.player.id);

  // 让 d 给 b、c 各停超时车辆；a 连续举报 5 次触发五杀，且高端车被贴大条
  const aSu7 = (await request('cars', a.token)).cars.find(car => car.modelId === 'm05');
  await request('park', a.token, { carId: aSu7.id, slotId: bSlot.id });
  const eightHoursAgo = Date.now() - 8 * 60 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', eightHoursAgo, eightHoursAgo, aSu7.id);
  await request('ticket', b.token, { slotId: bSlot.id, carId: aSu7.id, message: '收租了' });

  // 插入 4 条今日早期举报记录（超过 30 分钟冷却），由 a 发起第 5 次真实举报触发五杀动态
  const dCar = (await request('cars', d.token)).cars[0];
  await request('park', d.token, { carId: dCar.id, slotId: cSlot.id });
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', eightHoursAgo, eightHoursAgo, dCar.id);
  const realDateNow = Date.now;
  const BJT_OFFSET = 8 * 3600 * 1000;
  const bjt = new Date(realDateNow() + BJT_OFFSET);
  const bjtDayStart = Date.UTC(bjt.getUTCFullYear(), bjt.getUTCMonth(), bjt.getUTCDate()) - BJT_OFFSET;
  // 若恰逢北京时间午夜前 35 分钟运行，临时将时钟推至当日 12:00 以避免 30 分钟冷却跨天
  const fakeNow = realDateNow() - bjtDayStart < 35 * 60000 ? bjtDayStart + 12 * 3600000 : realDateNow();
  if (fakeNow !== realDateNow()) {
    Date.now = () => fakeNow;
    t.after(() => { Date.now = realDateNow; });
  }
  const preTime = fakeNow - 35 * 60000;
  for (let i = 0; i < 4; i++) {
    db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount) VALUES (?, ?, ?, ?, ?, ?, 0)',
      'r_pre_' + i, a.player.id, d.player.id, dSlots[0].ownerId, dSlots[0].id, preTime - i * 1000);
  }
  const rep = await request('report', a.token, { slotId: cSlot.id, carId: dCar.id });
  assert.equal(rep.todayCount, 5);
  assert.equal(rep.creditsLeft, null);
  // 刚举报完处于 30 分钟冷却内，立即第 6 次免费举报返回 429；冷却结束后不限次数可继续举报
  db.run('DELETE FROM lot_cooldowns');
  await request('park', d.token, { carId: dCar.id, slotId: cSlot.id });
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', fakeNow - 8 * 3600000, fakeNow - 8 * 3600000, dCar.id);
  await request('report', a.token, { slotId: cSlot.id, carId: dCar.id }, 429);
  db.run('UPDATE reports SET createdAt = ? WHERE reporterId = ?', preTime, a.player.id);
  const rep6 = await request('report', a.token, { slotId: cSlot.id, carId: dCar.id });
  assert.equal(rep6.todayCount, 6);
  // 房主不可举报自家车位
  const aCar0 = (await request('cars', a.token)).cars[0];
  await request('park', a.token, { carId: aCar0.id, slotId: dSlots[0].id });
  await request('report', d.token, { slotId: dSlots[0].id, carId: aCar0.id }, 400);

  const board = await request('leaderboard', a.token);
  assert.equal(board.myReportsToday, 6);
  assert.equal(board.reportDailyLimit, null);
  assert.equal(board.todayReports[0].id, a.player.id);
  assert.equal(board.todayReports[0].reports, 6);

  const feed = (await request('feed', a.token)).list;
  const types = feed.map(item => item.type);
  assert.ok(types.includes('BUY_CAR'));
  assert.ok(types.includes('BIG_TICKET'));
  assert.ok(types.includes('REPORT_STREAK'));
});

test('固化 username 不可修改，parkName 可自由修改并支持清空恢复默认', async t => {
  const { request, players: [a], db } = await game(t);
  await request('me/nickname', a.token, { nickname: '新名字一' }, 400);
  const setRes = await request('me/park-name', a.token, { parkName: '皇家一号院' }, 200);
  assert.equal(setRes.player.username, a.player.username);
  assert.equal(setRes.player.parkName, '皇家一号院');
  assert.equal(setRes.player.displayParkName, '皇家一号院');

  // 5 秒防抖生效
  await request('me/park-name', a.token, { parkName: '太快了' }, 429);

  db.run('UPDATE players SET nicknameChangedAt = ? WHERE id = ?', Date.now() - 10000, a.player.id);
  const resetRes = await request('me/park-name', a.token, { parkName: '' }, 200);
  assert.equal(resetRes.player.parkName, '');
  assert.equal(resetRes.player.displayParkName, a.player.username + '的停车场');
});

test('账号级 5 分钟驶离车场冷却与停我家车位历史记录', async t => {
  const { request, players: [a, b, c], db, adminToken } = await game(t);
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 100000 });
  await request('cars/buy', a.token, { modelId: 'm02' });
  const aCars = (await request('cars', a.token)).cars;
  const slots = (await request('slots', a.token)).slots;
  const bSlots = slots.filter(s => s.ownerId === b.player.id);
  const cSlot = slots.find(s => s.ownerId === c.player.id);

  // A 把第 1 辆车停进 B 的 1 号位并主动开走
  await request('park', a.token, { carId: aCars[0].id, slotId: bSlots[0].id });
  await request('unpark', a.token, { carId: aCars[0].id, slotId: bSlots[0].id });

  // 5 分钟冷却内，A 的第 2 辆车也不能停进 B 的 2 号位
  await request('park', a.token, { carId: aCars[1].id, slotId: bSlots[1].id }, 400);
  // 但可以立刻停进 C 的院子
  await request('park', a.token, { carId: aCars[1].id, slotId: cSlot.id }, 200);

  // /api/slots 返回冷却时间戳
  const slotsAfter = await request('slots', a.token);
  assert.ok(slotsAfter.lotCooldowns[b.player.id] > Date.now());

  // B 的停我家历史记录包含刚才这次离场
  const history = (await request('parking-history', b.token)).list;
  assert.equal(history.length, 1);
  assert.equal(history[0].visitorUsername, a.player.username);
  assert.equal(history[0].exitReason, 'unpark');

  // 冷却过期后 A 可重新停进 B
  db.run('UPDATE lot_cooldowns SET untilAt = ? WHERE playerId = ? AND hostId = ?', Date.now() - 1000, a.player.id, b.player.id);
  await request('park', a.token, { carId: aCars[0].id, slotId: bSlots[1].id }, 200);
});

test('玩家自助改名（限 1 次）与管理员无限制改名，且改名后原 4 位 PIN 登录依然有效', async t => {
  const { request, players: [a, b], adminToken } = await game(t);

  // 先产生一条来访记录，验证改名后历史同步更新
  const carA = (await request('cars', a.token)).cars[0];
  const bSlot0 = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id && s.index === 0);
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  await request('unpark', a.token, { carId: carA.id, slotId: bSlot0.id });

  // 重名拒绝
  await request('me/username', a.token, { username: b.player.username }, 409);

  // 玩家自助改名 1 次成功
  const selfRes = await request('me/username', a.token, { username: '大刘' }, 200);
  assert.equal(selfRes.player.username, '大刘');
  assert.equal(selfRes.player.canChangeUsername, false);
  assert.equal(selfRes.player.usernameChanged, 1);

  // 第 2 次自助改名被拦截
  await request('me/username', a.token, { username: '大刘二号' }, 400);

  // 改名后用「新用户名 + 原 4 位 PIN」登录依然成功（pinSalt 未失效！）
  const loginAfterSelf = await request('auth/login', null, { username: '大刘', pin: '1234' }, 200);
  assert.equal(loginAfterSelf.player.username, '大刘');

  // 来访历史同步为新用户名
  const histAfterSelf = (await request('parking-history', b.token)).list;
  assert.equal(histAfterSelf[0].visitorUsername, '大刘');

  // 管理员多选改名被拒绝
  await request('admin/players/batch', adminToken, {
    action: 'rename', playerIds: [a.player.id, b.player.id], username: '群改'
  }, 400);

  // 管理员可无限制连续帮玩家改名（且不消耗 B 自己的 1 次自助改名机会）
  const adm1 = await request('admin/players/batch', adminToken, {
    action: 'rename', playerIds: [a.player.id], username: '刘总'
  }, 200);
  assert.equal(adm1.oldUsername, '大刘');
  assert.equal(adm1.username, '刘总');

  const adm2 = await request('admin/players/' + a.player.id + '/rename', adminToken, { username: '刘老板' }, 200);
  assert.equal(adm2.username, '刘老板');

  // 管理员连改两次后，原 PIN 登录依然有效，且自助改 PIN 也依然有效
  const loginAfterAdm = await request('auth/login', null, { username: '刘老板', pin: '1234' }, 200);
  await request('me/pin', loginAfterAdm.token, { oldPin: '1234', newPin: '5678' }, 200);
  await request('auth/login', null, { username: '刘老板', pin: '5678' }, 200);

  // 管理员帮 B 改名不消耗 B 的自助改名机会
  await request('admin/players/' + b.player.id + '/rename', adminToken, { username: '小王' }, 200);
  const bMe = await request('me', b.token);
  assert.equal(bMe.player.username, '小王');
  assert.equal(bMe.player.canChangeUsername, true);
  const bSelf = await request('me/username', b.token, { username: '王哥' }, 200);
  assert.equal(bSelf.player.username, '王哥');
  assert.equal(bSelf.player.canChangeUsername, false);
});
