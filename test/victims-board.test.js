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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-victim-test-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler;
  t.after(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const start = () => vm.runInNewContext(fs.readFileSync(entry, 'utf8'), {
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

  start();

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

const minute = 60000;

test('受罚榜：被贴的罚单聚合到车主名下，按罚金排序', async t => {
  let now = Date.parse('2026-11-01T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [victim, hostA] } = await game(t);
  const { slots } = await request('slots', victim.token);
  const { cars: [car] } = await request('cars', victim.token);
  const slotA = slots.find(s => s.ownerId === hostA.player.id).id;

  // 第一次：停车 4 小时后被贴条
  const stay1 = await request('park', victim.token, { carId: car.id, slotId: slotA });
  now += 4 * 60 * minute;
  await request('ticket', hostA.token, { parkingId: stay1.parkingId, slotId: slotA, carId: car.id });

  let board = await request('leaderboard', victim.token);
  const mine1 = board.victims.find(v => v.id === victim.player.id);
  assert.ok(mine1, '受害者应上榜');
  assert.equal(mine1.tickets, 1);
  assert.equal(mine1.reportCount, 0);
  assert.ok(mine1.totalFine > 0, '应聚合罚金总额');
  assert.equal(board.victims[0].totalFine, Math.max(...board.victims.map(v => v.totalFine)), '按罚金降序');

  // 第二次：驶离冷却后再次停车又被贴
  now += 6 * minute;
  const stay2 = await request('park', victim.token, { carId: car.id, slotId: slotA });
  now += 5 * 60 * minute;
  await request('ticket', hostA.token, { parkingId: stay2.parkingId, slotId: slotA, carId: car.id });

  board = await request('leaderboard', victim.token);
  const mine2 = board.victims.find(v => v.id === victim.player.id);
  assert.equal(mine2.tickets, 2);
  assert.ok(mine2.totalFine > mine1.totalFine, '两次受罚累计罚金更高');

  // 累计受罚榜与今日口径同步累加
  const mineAll = board.victimsAll.find(v => v.id === victim.player.id);
  assert.ok(mineAll, '累计受罚榜应包含受害者');
  assert.equal(mineAll.tickets, 2, '累计被贴次数与今日口径一致');
  assert.equal(mineAll.totalFine, mine2.totalFine, '累计罚金与流水一致');
  assert.equal(mineAll.rank, 1, '唯一受害者居累计榜首');

  // 贴条人自己的正数奖励不应混进受罚榜
  const hostRow = board.victims.find(v => v.id === hostA.player.id);
  assert.equal(hostRow, undefined, '贴条执行者不应因奖励上榜');
  assert.equal(board.victimsAll.find(v => v.id === hostA.player.id), undefined, '贴条执行者不应因奖励进累计受罚榜');

  // 跨过北京时间零点：今日口径清零，昨天的罚单不再上榜
  now += 12 * 60 * minute;
  board = await request('leaderboard', victim.token);
  assert.equal(board.victims.find(v => v.id === victim.player.id), undefined, '跨日后昨日罚单不再计入');

  // 累计口径永不清零：跨日后历史罚单仍在累计受罚榜
  const allAfterMidnight = board.victimsAll.find(v => v.id === victim.player.id);
  assert.ok(allAfterMidnight, '累计受罚榜跨日不清零');
  assert.equal(allAfterMidnight.tickets, 2, '累计被贴次数跨日保留');
  assert.equal(allAfterMidnight.totalFine, mine2.totalFine, '累计罚金跨日保留');
});

test('受罚榜：随手拍加急单的罚单同样计入受害者', async t => {
  let now = Date.parse('2026-11-01T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [victim, hostA, snapper], adminToken } = await game(t);
  const { slots } = await request('slots', victim.token);
  const { cars: [car] } = await request('cars', victim.token);
  const slotA = slots.find(s => s.ownerId === hostA.player.id).id;

  const stay = await request('park', victim.token, { carId: car.id, slotId: slotA });
  now += 4 * 60 * minute; // 加急单需停满 3 小时

  // 给拍客发金币买加急单
  await request('admin/players/batch', adminToken, { action: 'adjust', playerIds: [snapper.player.id], amount: 20000 });
  await request('shop/buy', snapper.token, { itemId: 'bounty' });

  // 像真实客户端一样：先取车位报价阶段与所持加急单购价，再使用
  const view = (await request('slots', snapper.token)).slots.find(s => s.id === slotA);
  const stage = view.car.ticketPenalty?.report?.stage;
  const bountyPrice = (await request('shop', snapper.token)).items.find(i => i.id === 'bounty').nextPaidPrice;
  await request('items/use', snapper.token, {
    itemId: 'bounty', parkingId: stay.parkingId, slotId: slotA, targetId: slotA, carId: car.id,
    reportStage: stage, bountyPrice
  });

  const board = await request('leaderboard', victim.token);
  const mine = board.victims.find(v => v.id === victim.player.id);
  assert.ok(mine, '加急拍受害者应上榜');
  assert.ok(mine.reportCount >= 1, '随手拍计入被举报次数');
  assert.ok(mine.totalFine > 0, '随手拍罚金计入总罚金');

  // 累计口径：被举报次数取 reports 全量，拍客进累计举报榜
  const mineAll = board.victimsAll.find(v => v.id === victim.player.id);
  assert.ok(mineAll, '累计受罚榜应包含随手拍受害者');
  assert.ok(mineAll.reportCount >= 1, '累计被举报次数计入随手拍');
  const snapperAll = board.reportsAll.find(r => r.id === snapper.player.id);
  assert.ok(snapperAll, '累计举报榜应包含拍客');
  assert.equal(snapperAll.reports, 1, '累计举报次数入榜');
  assert.ok(snapperAll.totalFine > 0, '随手拍入池金额计入累计');
  assert.equal(snapperAll.rank, 1, '唯一举报人居累计榜首');
});
