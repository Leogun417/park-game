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
  assert.equal(await modelCount(a), 2);
  assert.equal(await modelCount(b), 1);
  for (const player of [a, b]) assert.equal((await request('me', player.token)).player.coins, 0);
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
