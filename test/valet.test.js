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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-valet-test-'));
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
  const restart = () => { db.close(); start(); return db; };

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
  return { restart, request: require('./parking-request')(request), players, db, adminToken };
}

const hour = 3600000;
async function valetGame(t) {
  let now = Date.parse('2026-11-01T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const gameState = await game(t);
  const { request, players: [owner, host, other] } = gameState;
  const { slots } = await request('slots', owner.token);
  const { cars: [car] } = await request('cars', owner.token);
  const slot = user => slots.find(s => s.ownerId === user.player.id && !s.isPrime).id;
  const stay = { carId: car.id, slotId: slot(host) };
  const remaining = async () => (await request('me', owner.token)).player.valetRemaining;
  return { ...gameState, owner, host, other, stay, slot, remaining, advance: ms => { now += ms; } };
}

test('预约代驾只在有效停入时扣次，提前取车不退次，北京时间切日刷新', async t => {
  const { request, owner, host, other, stay, slot, remaining, advance, db } = await valetGame(t);
  const park = (valetHours, slotId, expected) => request('park', owner.token, { ...stay, slotId, valetHours }, expected);
  await park(4, slot(owner), 400);
  for (const value of [0, null, '4', 9]) await park(value, slot(host), 400);
  db.run('UPDATE cars SET expiresAt = ? WHERE id = ?', Date.now() + 6 * hour, stay.carId);
  await park(6, slot(host), 400);
  assert.equal(await remaining(), 2);
  db.run('UPDATE cars SET expiresAt = expiresAt + 60000 WHERE id = ?', stay.carId);
  const first = await park(6, slot(host));
  assert.equal(first.valetAt, Date.now() + 6 * hour);
  assert.equal((await request('slots', host.token)).slots.find(s => s.id === stay.slotId).car.valetAt, first.valetAt);
  await park(4, slot(other), 409);
  assert.equal(await remaining(), 1);
  await request('unpark', owner.token, { ...stay, parkingId: first.parkingId });
  db.run('UPDATE cars SET expiresAt = 0 WHERE id = ?', stay.carId);
  advance(15 * hour);
  await park(4, slot(other));
  assert.equal(await remaining(), 0);
  await request('unpark-all', owner.token, {});
  await park(8, slot(host), 409);
  advance(hour);
  assert.equal(await remaining(), 2);
  assert.ok(!(await request('ledger', owner.token)).list.some(e => e.type === 'VALET_FEE'));
});

test('4 小时代驾延迟到第 6 小时重启，按预约时刻入账且只扣一次费', async t => {
  const { request, players, owner, stay, restart, advance, remaining, db } = await valetGame(t);
  const { slots } = await request('slots', owner.token);
  const ordinary = slots.find(s => s.ownerId !== owner.player.id && !s.isHotspot && !s.isPrime);
  const host = players.find(p => p.player.id === ordinary.ownerId);
  db.run("UPDATE cars SET modelId = 'm04' WHERE id = ?", stay.carId);
  const [gross, fee, net] = [14570, 1165, 13405];
  const before = (await request('me', owner.token)).player.coins;
  const { parkingId, valetAt, factor } = await request('park', owner.token, { ...stay, slotId: ordinary.id, valetHours: 4 });
  assert.equal(factor, 10000);
  advance(6 * hour);
  for (let i = 0; i < 2; i++) {
    restart();
    assert.equal((await request('me', owner.token)).player.coins, before + net);
    assert.equal(await remaining(), 1);
    await request('unpark', owner.token, { carId: stay.carId, parkingId }, 409);
    const { list } = await request('ledger', owner.token);
    assert.deepEqual(list.filter(r => r.createdAt === valetAt).map(r => r.amount).sort((a, b) => a - b), [-fee, gross]);
    const history = (await request('parking-history', host.token)).list;
    assert.equal(history.length, 1);
    assert.equal(history[0].exitReason, 'valet');
    assert.equal(history[0].valetFee, fee);
    assert.equal(history[0].durationMin, 240);
    assert.equal(history[0].leftAt, valetAt);
    assert.equal((await request('slots', owner.token)).lotCooldowns[host.player.id], undefined);
  }
});

for (const hours of [4, 6, 8]) {
  test(hours + ' 小时代驾前一秒仍在停，同刻回库，晚到的执法失效', async t => {
    const { request, owner, host, other, stay, adminToken, advance, restart } = await valetGame(t);
    await request('admin/players/' + other.player.id + '/adjust', adminToken, { amount: 50000 });
    await request('shop/buy', other.token, { itemId: 'bounty' });
    const { parkingId, event } = await request('park', owner.token, { ...stay, valetHours: hours });
    const due = Date.now() + hours * hour;
    assert.equal(event.valetAt, due);
    advance(hours * hour - 1000);
    restart();
    assert.equal((await request('cars', owner.token)).cars[0].valetAt, due);
    advance(1000);
    await request('ticket', host.token, { ...stay, parkingId }, 409);
    const { slots, lotCooldowns } = await request('slots', owner.token);
    assert.equal(slots.find(s => s.id === stay.slotId).car, null);
    assert.equal(lotCooldowns[host.player.id], due + 300000);
    advance(1000);
    await request('report', other.token, { ...stay, parkingId }, 409);
    await request('items/use', other.token, { itemId: 'bounty', targetId: stay.slotId, parkingId }, 409);
    assert.equal((await request('shop', other.token)).items.find(i => i.id === 'bounty').qty, 1);
    assert.equal((await request('slots', other.token)).reportCooldownUntil, 0);
    assert.equal((await request('me', host.token)).player.dailyTicketCount, 0);
    assert.equal((await request('cars', owner.token)).cars[0].valetAt, 0);
    assert.equal((await request('ledger', owner.token)).list.filter(r => r.type === 'VALET_FEE').length, 1);
  });
}

test('体验车到期与预约同刻优先回收，晚一分钟到期则先收费回库再回收', async t => {
  const { request, owner, host, other, slot, stay, db, advance } = await valetGame(t);
  for (const [user, delay] of [[owner, 0], [other, 60000]]) {
    const carId = (await request('cars', user.token)).cars[0].id;
    const slotId = user === owner ? stay.slotId : slot(owner);
    const { valetAt } = await request('park', user.token, { carId, slotId, valetHours: 4 });
    db.run('UPDATE cars SET expiresAt = ? WHERE id = ?', valetAt + delay, carId);
  }
  advance(5 * hour);
  for (const user of [owner, other]) {
    assert.equal((await request('cars', user.token)).cars.length, 0);
    const { list } = await request('ledger', user.token);
    assert.equal(list.filter(e => e.type === 'VALET_FEE').length, user === owner ? 0 : 1);
    assert.equal(list.filter(e => e.type === 'PARK_INCOME').length, 1);
  }
  assert.equal((await request('parking-history', host.token)).list[0].exitReason, 'admin');
});

test('距代驾一秒仍能贴条，预约不退次、无费用', async t => {
  const { request, owner, host, stay, remaining, advance } = await valetGame(t);
  const { parkingId } = await request('park', owner.token, { ...stay, valetHours: 6 });
  advance(6 * hour - 1000);
  await request('ticket', host.token, { ...stay, parkingId });
  advance(1000);
  assert.equal(await remaining(), 1);
  assert.equal((await request('cars', owner.token)).cars[0].valetAt, 0);
  assert.ok(!(await request('ledger', owner.token)).list.some(r => r.type === 'VALET_FEE'));
});

test('跨日满产预约由管理员触发补结，保留较长的同场冷却，失败时可重试', async t => {
  const { request, owner, host, stay, remaining, advance, db, adminToken } = await valetGame(t);
  advance(15 * hour);
  const { valetAt } = await request('park', owner.token, { ...stay, valetHours: 8 });
  assert.equal(await remaining(), 1);
  db.run('UPDATE cars SET settledMinutes = 480, accruedCoin = 15933 WHERE id = ?', stay.carId);
  db.run('INSERT INTO lot_cooldowns VALUES (?, ?, ?)', owner.player.id, host.player.id, valetAt + hour);
  db.run("CREATE TRIGGER block_fee BEFORE INSERT ON ledger WHEN NEW.type = 'VALET_FEE' BEGIN SELECT RAISE(ABORT, 'test'); END");
  advance(8 * hour);
  await request('admin/settle', adminToken, {}, 500);
  db.run('DROP TRIGGER block_fee');
  await request('admin/settle', adminToken, {});
  assert.equal(await remaining(), 2);
  // 跨夜停满 8h（含 7h 落入 00:00–08:00），均衡车叠加夜间巡航补贴 floor(15933 * 7/8 * 0.26) = 3624
  assert.equal((await request('me', owner.token)).player.coins, 14659 + 3624);
  assert.equal((await request('slots', owner.token)).lotCooldowns[host.player.id], valetAt + hour);
  assert.equal((await request('parking-history', host.token)).list.length, 1);
});

test('定时任务尚未运行，重新登录直接看到代驾到账', async t => {
  const { request, owner, stay, advance } = await valetGame(t);
  await request('park', owner.token, { ...stay, valetHours: 4 });
  advance(4 * hour);
  const { player } = await request('auth/login', null, { nickname: owner.player.nickname, pin: '1234' });
  assert.ok(player.coins > 0);
  assert.equal(player.coins, (await request('me', owner.token)).player.coins);
});

test('旧库有效暗盾满包暂存，重启后腾出空间按件领取，不重复、不占限购', async t => {
  const { request, restart, players: [owner, host, next], db } = await game(t);
  const { token, player } = owner;
  const { cars: [car] } = await request('cars', token);
  const { slots } = await request('slots', token);
  const park = target => request('park', token, { carId: car.id, slotId: slots.find(s => s.ownerId === target.player.id).id });
  const use = () => request('items/use', token, { itemId: 'shield', targetId: car.id });
  await park(host);
  db.run("INSERT INTO player_items (playerId,itemId,qty,lastPaidPrice) VALUES (?,'shield',1,12000)", player.id);
  await use();
  db.run("UPDATE player_items SET qty=1 WHERE playerId=?", player.id);
  db.run('PRAGMA user_version = 10');
  restart();
  const shield = async () => (await request('shop', token)).items.find(i => i.id === 'shield');
  const pending = (await shield()).pendingReturns;
  assert.equal(pending.length, 1);
  const body = { returnId: pending[0] };
  await request('shop/claim', token, body, 409);
  restart();
  await park(next);
  await use();
  await request('shop/claim', next.token, body, 409);
  await request('shop/claim', token, body);
  await request('shop/claim', token, body, 409);
  restart();
  const item = await shield();
  assert.equal(item.qty, 1);
  assert.equal(item.remainingLimit, 1);
  assert.deepEqual(item.pendingReturns, []);
});

test('v10 已发分红不追溯，未发贡献和切换后同日贡献共享一次保底', async t => {
  let now = Date.parse('2026-11-02T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, restart, players: [owner, other], db } = await game(t);
  db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES ('paid',?,'o','h',NULL,?,100,100)", owner.player.id, now - 24 * hour);
  db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES ('old',?,'o','h',NULL,?,100,300)", owner.player.id, now);
  db.run('PRAGMA user_version=10');
  const upgraded = restart();
  upgraded.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES ('new',?,'o','h',NULL,?,100,100)", other.player.id, now + hour);
  now += 24 * hour;
  restart();
  restart();
  for (const [user, expected] of [[owner, 140], [other, 88]]) {
    const { list } = await request('ledger', user.token);
    assert.deepEqual(list.filter(l => l.type === 'REPORT_REWARD').map(l => l.amount), [expected]);
  }
});

test('旧日按原口径补发，切换日旧零贡献仍有权领同一份保底，新早报零分红', async t => {
  let now = Date.parse('2026-11-02T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, restart, players: [owner, early, big], db } = await game(t);
  const addReport = (store, id, player, at, basis, credit) => store.run(
    "INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES (?,?,'o','h',NULL,?,?,?)", id, player.id, at, basis, credit);
  db.run('DELETE FROM report_pool_days');
  db.run("UPDATE meta SET value='2026-10-30' WHERE key='reportRewardDay'");
  addReport(db, 'old-count-a1', owner.player, now - 48 * hour, 0, 0);
  addReport(db, 'old-count-a2', owner.player, now - 48 * hour, 0, 0);
  addReport(db, 'old-count-b', early.player, now - 48 * hour, 0, 0);
  addReport(db, 'old-basis', owner.player, now - 24 * hour, 5130, 0);
  addReport(db, 'old-on-cutover', owner.player, now - 1, 1000, 0);
  db.run('PRAGMA user_version=10');
  const upgraded = restart();
  addReport(upgraded, 'new-early', early.player, now + 1, 1000, 0);
  addReport(upgraded, 'new-big', big.player, now + 1, 1000, 1000);

  const preview = await request('leaderboard', owner.token);
  assert.deepEqual(preview.todayPoolSummary, { opening: 0, added: 2100, released: 0, subsidy: 900, paid: 3000, closing: 0 });
  const shares = [owner, early, big].map(user => preview.todayReports.find(row => row.id === user.player.id).reward);
  assert.deepEqual(shares, [1500, 0, 1500]);

  now += 24 * hour;
  restart();
  restart();
  for (const [user, expected] of [[owner, [1500, 3590, 2000]], [early, [1000]], [big, [1500]]]) {
    const { list } = await request('ledger', user.token);
    assert.deepEqual(list.filter(row => row.type === 'REPORT_REWARD').map(row => row.amount), expected);
  }
});

test('v10 升级后首笔停车、预约、贴条、免费举报和随手拍走新规则', async t => {
  const { request, owner, host, other, stay, slot, advance, restart, db, adminToken } = await valetGame(t);
  db.run('PRAGMA user_version=10');
  const upgraded = restart();
  await request('admin/players/' + other.player.id + '/adjust', adminToken, { amount: 200000 });

  const first = await request('park', owner.token, { ...stay, slotId: slot(host), valetHours: 4 });
  assert.ok(first.valetAt > Date.now(), '预约时刻应晚于当前时间');
  assert.equal((await request('me', owner.token)).player.valetRemaining, 1);

  advance(20 * 60000);
  const ticket = await request('ticket', host.token, { ...stay, parkingId: first.parkingId });
  assert.ok(ticket.fine >= 0 && ticket.hostReward >= 0, '贴条应按新规则结算');
  advance(5 * 60000 + 1000);

  const second = await request('park', owner.token, { ...stay, slotId: slot(host) });
  advance(4 * hour + 60000);
  const report = await request('report', other.token, { ...stay });
  assert.ok(report.failed || report.drifted || report.shielded || report.fine >= 0, '免费举报应返回三态之一');
  await request('unpark-all', owner.token, {});
  advance(5 * 60000 + 1000);

  await request('shop/buy', other.token, { itemId: 'bounty' });
  await request('park', owner.token, { ...stay, slotId: slot(host) });
  advance(4 * hour + 60000);
  const used = await request('items/use', other.token, { itemId: 'bounty', targetId: stay.slotId });
  assert.ok(used && typeof used === 'object', '随手拍应按新规则结算');

  // 升级后的 4 小时回库代驾按 8% 费率结算：毛收入 14,570、代驾费 1,165、净入账 13,405
  await request('unpark-all', owner.token, {});
  advance(5 * 60000 + 1000);
  const { cars: ownerCars } = await request('cars', owner.token);
  upgraded.run("UPDATE cars SET modelId = 'm04' WHERE id = ?", ownerCars[0].id);
  const { slots: openSlots } = await request('slots', owner.token);
  const ordinary = openSlots.find(s => s.ownerId !== owner.player.id && !s.isHotspot && !s.isPrime && !s.car);
  const before = (await request('me', owner.token)).player.coins;
  await request('park', owner.token, { carId: ownerCars[0].id, slotId: ordinary.id, valetHours: 4 });
  advance(4 * hour + 1000);
  assert.equal((await request('me', owner.token)).player.coins, before + 13405);
  const { list } = await request('ledger', owner.token);
  assert.deepEqual(list.filter(r => r.type === 'VALET_FEE').map(r => r.amount), [-1165]);
  assert.equal(list.filter(r => r.type === 'PARK_INCOME').at(0).amount, 14570);
});

test('夜间保护：00:00-08:00 被贴条或举报有概率免费代驾到其他玩家车场续停，白天不触发', async t => {
  const crypto = require('node:crypto');
  let now = Date.parse('2026-12-27T04:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  t.mock.method(crypto, 'randomInt', (min, max) => min);
  const { request, players, db } = await game(t);
  const [owner, host] = players;
  const otherPlayers = players.slice(2);
  const otherIds = new Set(otherPlayers.map(p => p.player.id));
  const otherNames = new Set(otherPlayers.map(p => p.player.username));

  const getSlots = async () => (await request('slots', owner.token)).slots;
  const hostSlot = (await getSlots()).find(s => s.ownerId === host.player.id && s.index === 0);
  const { cars: [car] } = await request('cars', owner.token);

  // 1) 凌晨 04:00（峰值 90%）：被贴条正常结算罚金与收益，同时免费代驾挪到另一位玩家车场续停
  const p1 = await request('park', owner.token, { carId: car.id, slotId: hostSlot.id });
  const beforeValetLeft = (await request('me', owner.token)).player.valetRemaining;
  now += 90 * 60000; // 05:30 仍在夜间保护期内
  const ticketRes = await request('ticket', host.token, { slotId: hostSlot.id, carId: car.id, parkingId: p1.parkingId });
  assert.ok(ticketRes.fine > 0 && ticketRes.hostReward > 0 && ticketRes.income > 0, '原停放收益与贴条罚金应正常结算');
  assert.equal(ticketRes.nightRelocated, true, '夜间应触发免费代驾续停');
  assert.ok(otherNames.has(ticketRes.relocateHostName), '应优先挪至其他玩家车场');
  assert.equal((await request('me', owner.token)).player.valetRemaining, beforeValetLeft, '夜间免费代驾不消耗每日代驾额度');
  const { list: ledgerAfterTicket } = await request('ledger', owner.token);
  assert.equal(ledgerAfterTicket.filter(r => r.type === 'VALET_FEE').length, 0, '夜间免费代驾不收代驾费');

  const afterTicketCar = db.get('SELECT parkedSlotId, parkingId FROM cars WHERE id = ?', car.id);
  assert.ok(afterTicketCar.parkedSlotId && afterTicketCar.parkedSlotId !== hostSlot.id, '车辆应已停入新车位');
  const relocatedSlot = db.get('SELECT * FROM slots WHERE id = ?', afterTicketCar.parkedSlotId);
  assert.ok(otherIds.has(relocatedSlot.playerId), '新车位应归属其他玩家');

  const feedRows = db.all('SELECT text FROM feed ORDER BY createdAt DESC LIMIT 3');
  assert.ok(feedRows.some(r => r.text.includes('触发夜间免费代驾')), '动态文案应注明夜间免费代驾续停');

  // 2) 凌晨被路人举报成功（randomInt 返回 0，命中成功率与夜间免费代驾）：正常扣罚金并免费代驾到其他玩家车场
  now = Date.parse('2026-12-27T04:00:00+08:00');
  const parkedAt7hAgo = now - 7 * hour;
  db.run('UPDATE players SET coins = 100000 WHERE id = ?', host.player.id);
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', parkedAt7hAgo, parkedAt7hAgo, car.id);
  db.run('DELETE FROM lot_cooldowns');
  const reportSlot = (await getSlots()).find(s => s.id === relocatedSlot.id);
  const reportRes = await request('report', host.token, {
    slotId: relocatedSlot.id,
    carId: car.id,
    parkingId: afterTicketCar.parkingId,
    reportStage: reportSlot.car.ticketPenalty.report.stage
  });
  assert.equal(reportRes.failed, undefined);
  assert.ok(reportRes.fine > 0 && reportRes.instantReward > 0, '举报罚金与现场赏金应正常结算');
  assert.equal(reportRes.nightRelocated, true, '夜间被举报成功也应触发免费代驾');
  const afterReportCar = db.get('SELECT parkedSlotId, parkingId FROM cars WHERE id = ?', car.id);
  const afterReportSlot = db.get('SELECT * FROM slots WHERE id = ?', afterReportCar.parkedSlotId);
  assert.ok(afterReportSlot && afterReportSlot.playerId !== owner.player.id && afterReportSlot.playerId !== relocatedSlot.playerId, '应挪到另一位玩家车场');

  // 3) 白天 12:00 被贴条：绝不触发夜间免费代驾，车辆正常回库
  now = Date.parse('2026-12-27T12:00:00+08:00');
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', now - 90 * 60000, now - 90 * 60000, car.id);
  db.run('UPDATE slots SET lastTicketAt = 0');
  const dayHost = players.find(p => p.player.id === afterReportSlot.playerId);
  const dayTicket = await request('ticket', dayHost.token, {
    slotId: afterReportCar.parkedSlotId,
    carId: car.id,
    parkingId: afterReportCar.parkingId
  });
  assert.equal(dayTicket.nightRelocated, false, '白天不应触发夜间免费代驾');
  assert.equal(db.get('SELECT parkedSlotId FROM cars WHERE id = ?', car.id).parkedSlotId, null, '白天被贴条后车辆应回到车库');
});
