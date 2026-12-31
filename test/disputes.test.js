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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-dispute-test-'));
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
const hour = 60 * minute;

// 时间线刻意保持在白天窗口（次日 08:30 完成第二次举报）：
// 夜间 00:00–08:00 大肥鱼举报不保成、稳健车还有雾夜隐匿，会破坏确定性断言。
// 路人举报要求举报人 ≠ 车位主，两次举报都发生在第三方（pal / quiet）车位上。
test('经济纠纷页：贴条与举报按好友四向累计，重置后归零', async t => {
  let now = Date.parse('2026-11-01T06:30:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [me, pal, far, quiet], adminToken, db } = await game(t);

  // 1) pal 停进我家，4 小时后我贴条：myTickets[pal] = 1
  const palCar = (await request('cars', pal.token)).cars[0];
  const slotOnMe = (await request('slots', me.token)).slots.find(s => s.ownerId === me.player.id).id;
  const stay1 = await request('park', pal.token, { carId: palCar.id, slotId: slotOnMe });
  now += 4 * hour; // 10:30
  const ticket1 = await request('ticket', me.token, { parkingId: stay1.parkingId, slotId: slotOnMe, carId: palCar.id });
  assert.ok(ticket1.fine > 0, '贴条罚金大于 0');

  // 2) 我停进 pal 家，4 小时后被车位主 pal 贴条：theirTickets[pal] = 1
  now += 10 * minute; // 驶离冷却 + 停车冷却
  const myCar = (await request('cars', me.token)).cars[0];
  const slotOnPal = (await request('slots', me.token)).slots.find(s => s.ownerId === pal.player.id).id;
  const stay2 = await request('park', me.token, { carId: myCar.id, slotId: slotOnPal });
  now += 4 * hour; // 14:40
  const ticket2 = await request('ticket', pal.token, { parkingId: stay2.parkingId, slotId: slotOnPal, carId: myCar.id });
  assert.ok(ticket2.fine > 0, '被贴罚金大于 0');

  let list = (await request('disputes', me.token)).list;
  const palRow = list.find(r => r.id === pal.player.id);
  assert.ok(palRow, '好友应出现在纠纷列表');
  assert.equal(palRow.myTickets.count, 1, '我贴 pal 1 次');
  assert.equal(palRow.myTickets.fine, ticket1.fine, '我贴 pal 罚金与账面一致');
  assert.equal(palRow.theirTickets.count, 1, 'pal 贴我 1 次');
  assert.equal(palRow.theirTickets.fine, ticket2.fine, 'pal 贴我罚金与账面一致');
  assert.equal(palRow.myReports.count, 0);
  assert.equal(palRow.theirReports.count, 0);
  assert.ok(palRow.lastAt > 0, '最近冲突时间已记录');

  // 3) far 停进 pal 家，8 小时后我以路人身份举报 far 的大肥鱼（22:50 仍属白天，必成）：myReports[far] = 1
  now += 10 * minute;
  const farCar = (await request('cars', far.token)).cars[0];
  const freeSlotOnPal = (await request('slots', me.token)).slots
    .filter(s => s.ownerId === pal.player.id && !s.car).map(s => s.id)[0];
  const stay3 = await request('park', far.token, { carId: farCar.id, slotId: freeSlotOnPal });
  now += 8 * hour; // 22:50
  // 不传 parkingId：parking-request 助手会自动补 parkingId 与当前报价阶段 reportStage
  const report1 = await request('report', me.token, { slotId: freeSlotOnPal, carId: farCar.id });
  assert.ok(!report1.failed && report1.fine > 0, '大肥鱼举报成功');

  // 4) 次日我停进 quiet 家 9 小时，far 以路人身份举报我（08:30 已出夜间窗口）：theirReports[far] = 1
  now += 40 * minute; // 23:30，举报冷却已过
  const myCar2 = (await request('cars', me.token)).cars[0];
  const slotOnQuiet = (await request('slots', me.token)).slots.find(s => s.ownerId === quiet.player.id).id;
  const stay4 = await request('park', me.token, { carId: myCar2.id, slotId: slotOnQuiet });
  now += 9 * hour; // 次日 08:30
  const report2 = await request('report', far.token, { slotId: slotOnQuiet, carId: myCar2.id });
  assert.ok(!report2.failed && report2.fine > 0, '对方举报我成功');

  list = (await request('disputes', me.token)).list;
  const farRow = list.find(r => r.id === far.player.id);
  assert.ok(farRow, 'far 应出现在纠纷列表');
  assert.equal(farRow.myReports.count, 1, '我举报 far 1 次');
  assert.equal(farRow.myReports.fine, report1.fine, '举报金额与实扣罚金一致');
  assert.equal(farRow.theirReports.count, 1, 'far 举报我 1 次');
  assert.equal(farRow.theirReports.fine, report2.fine, '被举报金额与实扣罚金一致');
  assert.equal(farRow.myTickets.count + farRow.theirTickets.count, 0, '与 far 无贴条往来');

  // 排序：有纠纷的排前面，无纠纷的垫底且四项全零（quiet 只当过车位主，不构成与我/far 的对账）
  const quietRow = list.find(r => r.id === quiet.player.id);
  assert.ok(quietRow, '无纠纷好友也在列表中');
  assert.equal(quietRow.myTickets.count + quietRow.theirTickets.count + quietRow.myReports.count + quietRow.theirReports.count, 0);
  const first = list[0];
  assert.ok(first.myTickets.count + first.theirTickets.count + first.myReports.count + first.theirReports.count > 0, '有纠纷的排前面');

  // 头号宿敌与 /api/disputes 同源核对：清空 ledger（模拟超过 5000 条滚动裁剪）后双方口径依然完全一致
  db.run('DELETE FROM ledger');
  const disputesBeforeReset = (await request('disputes', me.token)).list;
  const expectedRival = disputesBeforeReset
    .map(r => ({
      id: r.id,
      net: r.theirTickets.fine + r.theirReports.fine - r.myTickets.fine - r.myReports.fine,
      received: r.theirTickets.fine + r.theirReports.fine,
      dealt: r.myTickets.fine + r.myReports.fine,
      theirTickets: r.theirTickets.count,
      theirReports: r.theirReports.count
    }))
    .filter(x => x.net > 0)
    .sort((a, b) => b.net - a.net || b.received - a.received)[0];
  const meAfterLedgerWipe = await request('me', me.token);
  if (expectedRival) {
    assert.ok(meAfterLedgerWipe.topRival);
    assert.equal(meAfterLedgerWipe.topRival.id, expectedRival.id);
    assert.equal(meAfterLedgerWipe.topRival.totalFine, expectedRival.net);
    assert.equal(meAfterLedgerWipe.topRival.receivedFine, expectedRival.received);
    assert.equal(meAfterLedgerWipe.topRival.dealtFine, expectedRival.dealt);
    assert.equal(meAfterLedgerWipe.topRival.ticketCount, expectedRival.theirTickets);
    assert.equal(meAfterLedgerWipe.topRival.reportCount, expectedRival.theirReports);
  } else {
    assert.equal(meAfterLedgerWipe.topRival, null);
  }

  // 管理台重置 pal：与 pal 的贴条对账清零（reports 方向 pal 未涉及）
  await request('admin/players/batch', adminToken, { action: 'reset', playerIds: [pal.player.id] });
  list = (await request('disputes', me.token)).list;
  const palAfter = list.find(r => r.id === pal.player.id);
  assert.equal(palAfter.myTickets.count + palAfter.theirTickets.count, 0, '重置后贴条对账清零');
});
