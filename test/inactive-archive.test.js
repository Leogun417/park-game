'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

async function game(t, playerCount = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-inactive-test-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler;
  const intervals = [];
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
    setInterval(fn, ms) {
      intervals.push({ fn, ms });
      return { unref() {} };
    }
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
  const { codes } = await request('admin/invites', adminToken, { count: playerCount });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, nickname: '玩家' + i, pin: '1234' }));
  }
  const tickMain = () => {
    const job = intervals.find(item => item.ms === 60 * 1000);
    assert.ok(job, 'expected 60s background interval');
    job.fn();
  };
  return { request, players, db, adminToken, tickMain };
}

test('超过一天无动作的玩家被封存，停在其车场的外来车自动结算并安置到其他活跃空位', async t => {
  const { request, players: [a, b, c], db, adminToken } = await game(t, 3);
  const now = Date.now();
  const stale = now - 25 * 3600000;

  // A 把车停在 B 家，B 也把车停在 C 家
  const aCar = (await request('cars', a.token)).cars[0];
  const bCar = (await request('cars', b.token)).cars[0];
  const slotsBefore = (await request('slots', a.token)).slots;
  const bSlot = slotsBefore.find(s => s.ownerId === b.player.id && s.index === 1);
  const cSlot = slotsBefore.find(s => s.ownerId === c.player.id && s.index === 1);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  await request('park', b.token, { carId: bCar.id, slotId: cSlot.id });
  db.run('UPDATE cars SET accruedCoin = 650 WHERE id = ?', aCar.id);
  db.run('UPDATE cars SET accruedCoin = 420 WHERE id = ?', bCar.id);

  // 仅 B 超过 1 天无动作（A、C 仍活跃）
  db.run('UPDATE players SET createdAt = ?, lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ? WHERE id = ?',
    stale, stale, stale, stale, b.player.id);

  // 普通玩家无权触发管理员扫描接口
  await request('admin/scan-inactive', a.token, {}, 403);

  const scan = await request('admin/scan-inactive', adminToken, {});
  assert.equal(scan.archivedCount, 1);
  assert.deepEqual(scan.archivedIds, [b.player.id]);
  assert.equal(scan.relocatedCount, 1);
  assert.equal(scan.returnedCount, 0);

  // B 被封存且会话失效；B 自己的车已结算收益并回库
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'archived');
  assert.equal(db.get('SELECT coins FROM players WHERE id = ?', b.player.id).coins, 420);
  assert.equal(db.get('SELECT parkedSlotId FROM cars WHERE id = ?', bCar.id).parkedSlotId, null);
  await request('me', b.token, undefined, 401);

  // A 的车结算了 650 金币并自动安置到 C 的某个空位（不是 B，也不是 A 自己家）
  const meA = (await request('me', a.token)).player;
  assert.equal(meA.coins, 650);
  const aCarAfter = (await request('cars', a.token)).cars.find(car => car.id === aCar.id);
  assert.equal(aCarAfter.status, 'PARKED');
  assert.equal(aCarAfter.parkedAtOwnerId, c.player.id);
  assert.ok(aCarAfter.factor > 0);

  // 社区动态应记录自动封存安置播报
  const feed = (await request('feed', a.token)).list;
  assert.ok(feed.some(item => item.type === 'AUTO_ARCHIVE' && item.text.includes('自动安置到')));

  // B 重新登录后自动解封并刷新 lastActionAt，再次扫描不会被立刻重封
  const relogin = await request('auth/login', null, { username: b.player.username, pin: '1234' });
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'active');
  assert.ok(db.get('SELECT lastActionAt FROM players WHERE id = ?', b.player.id).lastActionAt >= now);
  const scan2 = await request('admin/scan-inactive', adminToken, {});
  assert.equal(scan2.archivedCount, 0);
  assert.ok(relogin.token);
});

test('无其他活跃空位时，被封存车场上的外来车结算后安全回库', async t => {
  const { request, players: [a, b], db, adminToken } = await game(t, 2);
  const stale = Date.now() - 26 * 3600000;

  // 只有 A 和 B 两名玩家，A 停在 B 家
  const aCar = (await request('cars', a.token)).cars[0];
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });
  db.run('UPDATE cars SET accruedCoin = 320 WHERE id = ?', aCar.id);

  // B 超过 1 天无动作，封存后只剩 A 自己（不能安置到自己家）
  db.run('UPDATE players SET createdAt = ?, lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ? WHERE id = ?',
    stale, stale, stale, stale, b.player.id);

  const scan = await request('admin/scan-inactive', adminToken, {});
  assert.equal(scan.archivedCount, 1);
  assert.equal(scan.relocatedCount, 0);
  assert.equal(scan.returnedCount, 1);

  assert.equal((await request('me', a.token)).player.coins, 320);
  const aCarAfter = (await request('cars', a.token)).cars.find(car => car.id === aCar.id);
  assert.equal(aCarAfter.status, 'IDLE');
  const feed = (await request('feed', a.token)).list;
  assert.ok(feed.some(item => item.type === 'AUTO_ARCHIVE' && item.text.includes('安全回库')));
});

test('同一批次多人超期封存时，不会把外来车误安置到同批待封存车场', async t => {
  const { request, players: [a, b, c], db, adminToken } = await game(t, 3);
  const stale = Date.now() - 30 * 3600000;

  // A 停在 B 家，B 和 C 都超过 1 天无动作
  const aCar = (await request('cars', a.token)).cars[0];
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);
  await request('park', a.token, { carId: aCar.id, slotId: bSlot.id });

  for (const p of [b, c]) {
    db.run('UPDATE players SET createdAt = ?, lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ? WHERE id = ?',
      stale, stale, stale, stale, p.player.id);
  }

  const scan = await request('admin/scan-inactive', adminToken, {});
  assert.equal(scan.archivedCount, 2);
  assert.equal(scan.relocatedCount, 0);
  assert.equal(scan.returnedCount, 1);

  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'archived');
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', c.player.id).status, 'archived');
  const aCarAfter = (await request('cars', a.token)).cars.find(car => car.id === aCar.id);
  assert.equal(aCarAfter.status, 'IDLE');
});

test('每天仅定时扫描一次：当日已扫过不再重复执行，跨天后定时任务自动触发', async t => {
  const { request, players: [a, b], db, tickMain } = await game(t, 2);
  const stale = Date.now() - 25 * 3600000;

  // 服务启动时已经执行过当日扫描，meta 中记录了今天日期
  const todayKey = db.get("SELECT value FROM meta WHERE key = 'inactiveArchiveScanDay'")?.value;
  assert.ok(todayKey);

  // 即使此时 B 变为超期，同一天内 tickMain 也不会重复扫描
  db.run('UPDATE players SET createdAt = ?, lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ? WHERE id = ?',
    stale, stale, stale, stale, b.player.id);
  tickMain();
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'active');

  // 模拟跨天（上次扫描日期为昨天），定时任务触发后立即封存 B；A 因发起过 POST 动作保持活跃
  await request('me/park-name', a.token, { parkName: '活跃车场' });
  db.run("UPDATE meta SET value = '2020-01-01' WHERE key = 'inactiveArchiveScanDay'");
  tickMain();
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', b.player.id).status, 'archived');
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', a.player.id).status, 'active');
  assert.equal(db.get("SELECT value FROM meta WHERE key = 'inactiveArchiveScanDay'").value, todayKey);
});
