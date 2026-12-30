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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-pdx-test-'));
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

test('车位 payload 携带车位主图鉴进度：初始新玩家，解锁 3 款升「新手车迷」', async t => {
  const { request, players: [owner, friend], db } = await game(t);

  const slots = (await request('slots', owner.token)).slots;
  const friendSlots = slots.filter(s => s.ownerId === friend.player.id);
  assert.ok(friendSlots.length > 0, '应能看到好友车位');
  // 新注册玩家已有初始车 m01 → 图鉴 1/36，未达首个里程碑 → 新玩家
  for (const s of friendSlots) {
    assert.equal(s.ownerPokedexCount, 1);
    assert.equal(s.ownerPokedexTitle, '新玩家');
  }
  // 自己的车位同样携带（拜访自家时无需展示，但字段口径一致）
  const mine = slots.find(s => s.ownerId === owner.player.id);
  assert.equal(mine.ownerPokedexCount, 1);
  assert.equal(mine.ownerPokedexTitle, '新玩家');

  // 好友图鉴进度推进到 3 款 → 称号升「新手车迷」
  db.run('UPDATE players SET unlockedModels = ? WHERE id = ?', 'm01,m02,m16', friend.player.id);
  const after = (await request('slots', owner.token)).slots.filter(s => s.ownerId === friend.player.id);
  for (const s of after) {
    assert.equal(s.ownerPokedexCount, 3);
    assert.equal(s.ownerPokedexTitle, '新手车迷');
  }
});
