'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');
const { RELEASES } = require('../releases');
const TEST_TIME_XMAS = Date.parse('2026-12-20T10:00:00+08:00');
const LATEST_VERSION = (RELEASES.find(r => !r.showFrom || Date.parse(r.showFrom) <= TEST_TIME_XMAS) || RELEASES[0]).version;

async function createEnv(t, startTime) {
  let now = startTime;
  t.mock.method(Date, 'now', () => now);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-ann-test-'));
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
    __dirname: path.dirname(entry), URL, Buffer, Date,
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
  const { codes } = await request('admin/invites', adminToken, { count: 2 });
  const p0 = await request('auth/register', null, { inviteCode: codes[0], nickname: '玩家A', pin: '1234' });
  const p1 = await request('auth/register', null, { inviteCode: codes[1], nickname: '玩家B', pin: '1234' });
  return {
    request, db, players: [p0, p1],
    setTime: ts => { now = ts; }
  };
}

test('置顶大活动在有效期内优先展示，且与最新版本独立记录已读', async t => {
  const { request, players: [p0, p1], db, setTime } = await createEnv(t, Date.parse('2026-12-20T10:00:00+08:00'));

  // 1. 新玩家同时未读：featured=4.7.0 优先于 latest
  const a1 = await request('announcement', p0.token);
  assert.equal(a1.latest.version, LATEST_VERSION);
  assert.equal(a1.featured.version, '4.7.0');
  assert.equal(a1.featuredShouldShow, true);
  assert.equal(a1.latestShouldShow, true);
  assert.equal(a1.shouldShow, true);
  assert.equal(a1.initialTab, 'featured');

  // 2. 只看过圣诞活动 Tab：只标记 featured，不影响 latest 未读
  await request('announcement/seen', p0.token, { versions: ['4.7.0'] });
  const a2 = await request('announcement', p0.token);
  assert.equal(a2.featuredShouldShow, false);
  assert.equal(a2.latestShouldShow, true);
  assert.equal(a2.shouldShow, true);
  assert.equal(a2.initialTab, 'latest');
  assert.equal(a2.featuredSeenVersion, '4.7.0');
  assert.equal(a2.seenVersion, '');

  // 3. 再看过最新版本：全部已读，但 featured 在活动期内仍保留（供常驻胶囊入口）
  await request('announcement/seen', p0.token, { version: LATEST_VERSION });
  const a3 = await request('announcement', p0.token);
  assert.equal(a3.featuredShouldShow, false);
  assert.equal(a3.latestShouldShow, false);
  assert.equal(a3.shouldShow, false);
  assert.equal(a3.featured.version, '4.7.0');

  // 4. 兼容旧版已读：已在 releaseSeen 读过 4.7.0#2 的玩家不会重复弹圣诞活动，只弹 4.8.0
  db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'releaseSeen:' + p1.player.id, '4.7.0#2');
  const b1 = await request('announcement', p1.token);
  assert.equal(b1.featuredShouldShow, false);
  assert.equal(b1.latestShouldShow, true);
  assert.equal(b1.initialTab, 'latest');

  // 5. 活动过期后自动撤下 featured
  setTime(Date.parse('2026-12-26T00:00:00+08:00'));
  const b2 = await request('announcement', p1.token);
  assert.equal(b2.featured, null);
  assert.equal(b2.featuredShouldShow, false);
  assert.equal(b2.latestShouldShow, true);
  assert.equal(b2.initialTab, 'latest');
});

test('支持一次性批量标记置顶活动与最新版本为已读', async t => {
  const { request, players: [p0] } = await createEnv(t, Date.parse('2026-12-20T10:00:00+08:00'));
  const res = await request('announcement/seen', p0.token, { versions: ['4.7.0', LATEST_VERSION] });
  assert.equal(res.featuredSeenVersion, '4.7.0');
  assert.equal(res.seenVersion, LATEST_VERSION);
  const after = await request('announcement', p0.token);
  assert.equal(after.shouldShow, false);
  assert.equal(after.featuredShouldShow, false);
  assert.equal(after.latestShouldShow, false);
});

test('支持 showFrom 定时公告：未到时间自动隐藏，到点后自动弹出给玩家', async t => {
  const { request, players: [p0], setTime } = await createEnv(t, Date.parse('2026-12-27T12:00:00+08:00'));

  // 1. 2026-12-27：v4.13.0 尚未到 2027-01-01 00:00，不应出现在 latest 或 history
  const before = await request('announcement', p0.token);
  assert.notEqual(before.latest.version, '4.13.0');
  assert.equal(before.history.some(r => r.version === '4.13.0'), false);
  // 玩家已读当前版本
  await request('announcement/seen', p0.token, { version: before.latest.version });
  assert.equal((await request('announcement', p0.token)).shouldShow, false);

  // 2. 到达 2027-01-01 00:00:00：v4.13.0 自动生效——进入历史并作为置顶活动公告弹出；
  //    latest 仍由更新时间更晚的常规公告占据（4.13.0 只带 showFrom，不抢 latest 位）
  setTime(Date.parse('2027-01-01T00:00:00+08:00'));
  const atStart = await request('announcement', p0.token);
  assert.equal(atStart.history.some(r => r.version === '4.13.0'), true);
  assert.equal(atStart.featured.version, '4.13.0');
  assert.equal(atStart.featuredShouldShow, true);
  assert.equal(atStart.shouldShow, true);
  assert.equal(atStart.initialTab, 'featured');
});
