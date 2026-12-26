'use strict';

// 朋友圈动态分页与分类筛选测试：
// 验证游标分页（含同毫秒去重不漏）、分类筛选（全部/与我相关/执法战报/整活奇遇/车场动态）、
// 隐藏小额事件过滤及置顶周报仅在首屏出现。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

async function game(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-feed-paging-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler, ctx;
  t.after(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  ctx = vm.createContext({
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
  });
  vm.runInContext(fs.readFileSync(entry, 'utf8'), ctx, { filename: entry });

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
  const alice = await request('auth/register', null, { inviteCode: codes[0], username: '动态甲', pin: '1234' });
  const bob = await request('auth/register', null, { inviteCode: codes[1], username: '动态乙', pin: '1234' });
  return { request, alice, bob, db };
}

function insertFeed(db, id, type, actorId, actorName, targetId, targetName, text, createdAt) {
  db.run(
    'INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, type, actorId, actorName, targetId, targetName, text, createdAt
  );
}

test('动态游标分页与分类筛选：不重不漏、小额隐藏、周报仅首页置顶', async t => {
  const { request, alice, bob, db } = await game(t);
  const now = Date.now();

  // 插入置顶周报 + 多类型动态（含两条同毫秒时间戳 + 两条应被隐藏的小额事件）
  insertFeed(db, 'f_wk', 'WEEKLY_REPORT', null, '社区小报', null, null, '本周小报', now - 10000);
  insertFeed(db, 'f_1', 'BIG_TICKET', alice.player.id, '动态甲', bob.player.id, '动态乙', '贴大条1', now - 5000);
  insertFeed(db, 'f_2', 'CAR_TICKET', alice.player.id, '动态甲', bob.player.id, '动态乙', '小额隐藏', now - 4500);
  insertFeed(db, 'f_3', 'DISPATCH_BONUS', bob.player.id, '动态乙', null, null, '派遣奇遇', now - 4000);
  insertFeed(db, 'f_4', 'BUY_CAR', bob.player.id, '动态乙', null, null, '买车同毫秒A', now - 3000);
  insertFeed(db, 'f_5', 'BIG_REPORT', bob.player.id, '动态乙', alice.player.id, '动态甲', '举报同毫秒B', now - 3000);
  insertFeed(db, 'f_6', 'EVENT_GIFT', alice.player.id, '动态甲', null, null, '节日礼包', now - 2000);
  insertFeed(db, 'f_7', 'CAR_REPORT', bob.player.id, '动态乙', alice.player.id, '动态甲', '小额举报隐藏', now - 1000);

  // 第一页 limit=3：应含置顶周报 + 最新 3 条非隐藏事件（f_6, f_5, f_4）
  const p1 = await request('feed?limit=3&category=all', alice.token);
  assert.equal(p1.hasMore, true);
  assert.ok(p1.nextBefore > 0);
  assert.equal(p1.nextBeforeId, 'f_4');
  assert.equal(p1.list[0].id, 'f_wk');
  assert.equal(p1.list[0].pinned, true);
  assert.deepEqual(p1.list.slice(1).map(x => x.id), ['f_6', 'f_5', 'f_4']);

  // 第二页使用游标：不应重复 f_4，也不应出现置顶周报，且跳过隐藏的 f_2 / f_7
  const p2 = await request(`feed?limit=3&category=all&before=${p1.nextBefore}&beforeId=${p1.nextBeforeId}`, alice.token);
  assert.equal(p2.list.some(x => x.pinned), false);
  assert.deepEqual(p2.list.map(x => x.id), ['f_3', 'f_1', 'f_wk']);
  assert.equal(p2.hasMore, false);

  // 分类：与我相关（alice 作为 actor 或 target）
  const mine = await request('feed?limit=20&category=mine', alice.token);
  assert.deepEqual(mine.list.map(x => x.id), ['f_6', 'f_5', 'f_1']);

  // 分类：执法战报
  const enforce = await request('feed?limit=20&category=enforce', alice.token);
  assert.deepEqual(enforce.list.map(x => x.id), ['f_5', 'f_1']);

  // 分类：整活奇遇
  const fun = await request('feed?limit=20&category=fun', alice.token);
  assert.deepEqual(fun.list.map(x => x.id), ['f_6', 'f_3']);

  // 分类：车场动态（含置顶周报 + BUY_CAR）
  const fleet = await request('feed?limit=20&category=fleet', alice.token);
  assert.deepEqual(fleet.list.map(x => x.id), ['f_wk', 'f_4']);
});
