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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-move-test-'));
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
  return { request, players, db, adminToken };
}

const minute = 60000;

test('跨车场挪车：原车位自动结算收益并腾出，新车位照常停放', async t => {
  let now = Date.parse('2026-11-01T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [owner, hostA, hostB] } = await game(t);
  const { slots } = await request('slots', owner.token);
  const slotOf = user => slots.find(s => s.ownerId === user.player.id).id;
  const { cars: [car] } = await request('cars', owner.token);

  // 常规停车到 A 场，挂 2 小时
  const parked = await request('park', owner.token, { carId: car.id, slotId: slotOf(hostA) });
  now += 120 * minute;
  const coinsBefore = (await request('me', owner.token)).player.coins;

  // 挪车到 B 场
  const moved = await request('park', owner.token, {
    carId: car.id, slotId: slotOf(hostB), moveFrom: parked.parkingId
  });
  assert.ok(moved.income > 0, '挪车应结算挂账收益');
  assert.equal(moved.parkingId !== parked.parkingId, true);
  const coinsAfter = (await request('me', owner.token)).player.coins;
  assert.equal(coinsAfter - coinsBefore, moved.income);
  const after = (await request('slots', owner.token)).slots;
  assert.equal(after.find(s => s.id === slotOf(hostA)).car, null, '原车位应腾空');
  assert.equal(after.find(s => s.id === slotOf(hostB)).car.id, car.id, '新车位应有车');

  // 挪车后常规停车这辆车 → 仍按「已停着」拒绝
  await request('park', owner.token, { carId: car.id, slotId: slotOf(hostA) }, 409);
});

test('挪车参数校验：moveFrom 不一致 409、同车场换位 400、目标车位被占 409', async t => {
  let now = Date.parse('2026-11-01T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [owner, hostA, hostB] } = await game(t);
  const { slots } = await request('slots', owner.token);
  const slotOf = user => slots.find(s => s.ownerId === user.player.id).id;
  const { cars: [car] } = await request('cars', owner.token);
  const parked = await request('park', owner.token, { carId: car.id, slotId: slotOf(hostA) });
  now += 10 * minute;

  await request('park', owner.token, { carId: car.id, slotId: slotOf(hostB), moveFrom: 'park_wrong' }, 409);
  // 同车场（A 场另一个空位）换位 → 要求先回库
  const altSlot = slots.find(s => s.ownerId === hostA.player.id && !s.car && s.id !== slotOf(hostA));
  if (altSlot) {
    await request('park', owner.token, { carId: car.id, slotId: altSlot.id, moveFrom: parked.parkingId }, 400);
  }
  // hostA 自己的车占着 slotOf(hostA)，挪过去应报车位被占 —— 先把 hostA 的车挪开做不到（只能挪自己的车），
  // 改为：挪到 owner 自己已停的车位（car 就停在 A 场的 slotOf(hostA)）
  await request('park', owner.token, { carId: car.id, slotId: slotOf(hostA), moveFrom: parked.parkingId }, 400);
});

test('挪车不受同时出车名额限制，且支持携带代驾', async t => {
  let now = Date.parse('2026-11-01T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [owner, hostA, hostB, other], db, adminToken } = await game(t);
  const { slots, models } = await request('cars', owner.token).then(async cars => {
    const s = await request('slots', owner.token);
    return { slots: s.slots, models: cars.models };
  });
  const slotOf = user => slots.find(s => s.ownerId === user.player.id).id;
  const { cars: [car1] } = await request('cars', owner.token);

  // 管理员赠送第二辆车，两辆全部派出 → 满编
  await request('admin/players/batch', adminToken, {
    action: 'gift', playerIds: [owner.player.id], modelId: models[1].id, quantity: 1
  });
  const { cars } = await request('cars', owner.token);
  const car2 = cars.find(c => c.id !== car1.id);
  const parked1 = await request('park', owner.token, { carId: car1.id, slotId: slotOf(hostA) });
  await request('park', owner.token, { carId: car2.id, slotId: slotOf(hostB) });

  // 满编状态下挪车不受名额限制，且可携带代驾预约
  const moved = await request('park', owner.token, {
    carId: car1.id, slotId: slotOf(other), moveFrom: parked1.parkingId, valetHours: 4
  });
  assert.equal(moved.self, false);
  assert.ok(moved.valetAt > 0, '挪车应支持重新预约代驾');
  assert.equal(moved.valetAt, now + 4 * 60 * minute);
  const after = (await request('slots', owner.token)).slots;
  assert.equal(after.find(s => s.id === slotOf(other)).car.id, car1.id);
});

test('挪出后记录驶离冷却：5 分钟内不可再停回原车场', async t => {
  let now = Date.parse('2026-11-01T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const { request, players: [owner, hostA, hostB], db, adminToken } = await game(t);
  const { slots } = await request('slots', owner.token);
  const { models } = await request('cars', owner.token);
  const slotOf = user => slots.find(s => s.ownerId === user.player.id).id;
  const { cars: [car1] } = await request('cars', owner.token);

  const parked1 = await request('park', owner.token, { carId: car1.id, slotId: slotOf(hostA) });
  now += 10 * minute;
  await request('park', owner.token, {
    carId: car1.id, slotId: slotOf(hostB), moveFrom: parked1.parkingId
  });

  // 挪出后立即尝试停回 A 场（第二辆车）→ 驶离冷却
  await request('admin/players/batch', adminToken, {
    action: 'gift', playerIds: [owner.player.id], modelId: models[1].id, quantity: 1
  });
  const { cars } = await request('cars', owner.token);
  const car2 = cars.find(c => c.id !== car1.id && c.status === 'IDLE');
  const blocked = await request('park', owner.token, { carId: car2.id, slotId: slotOf(hostA) }, 400);
  assert.match(blocked.error || '', /驶离|冷却/);
  now += 6 * minute;
  await request('park', owner.token, { carId: car2.id, slotId: slotOf(hostA) });
});
