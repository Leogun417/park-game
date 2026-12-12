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
  const restart = () => { db.close(); start(); };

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
  for (const value of [0, null, '4', 5]) await park(value, slot(host), 400);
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
  const { cars: [car] } = await request('cars', owner.token);
  const [gross, fee, net] = car.model.styleInfo.inc === 0.94 ? [15933, 1911, 14022] : [14570, 1748, 12822];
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
  assert.equal((await request('me', owner.token)).player.coins, 14022);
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
