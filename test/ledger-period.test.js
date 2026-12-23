'use strict';

// 流水页按时间窗查询（今日/昨日/本周/本月/本年/累计/自定义）：
// 列表限量、summary 对全窗 SQL 聚合、旧无参调用保持轻量（summary: null）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

const BEIJING_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 86400000;

// 与 src/server/vehicle-views.ts 同一套北京时间日界算术（测试本地副本）
function beijingDayStartMs(time) {
  const d = new Date(time + BEIJING_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - BEIJING_OFFSET_MS;
}
function beijingMonthStartMs(time) {
  const d = new Date(time + BEIJING_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - BEIJING_OFFSET_MS;
}

async function game(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-ledger-period-'));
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
  const { codes } = await request('admin/invites', adminToken, { count: 1 });
  const player = (await request('auth/register', null, { inviteCode: codes[0], username: '流水侠', pin: '1234' }));
  return { request, player, db };
}

function insertLedger(db, playerId, id, type, amount, createdAt) {
  db.run('INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, playerId, type, amount, '', createdAt, null);
}

test('流水时段查询：今日/昨日精确命中、summary 全窗聚合、旧无参调用轻量', async t => {
  const { request, player, db } = await game(t);
  const now = Date.now();
  const todayStart = beijingDayStartMs(now);
  const yStart = todayStart - DAY_MS;
  const monthStart = beijingMonthStartMs(now);

  insertLedger(db, player.player.id, 'lp_a', 'PARK_INCOME', 1000, now);            // 今日
  insertLedger(db, player.player.id, 'lp_b', 'DISPATCH_REWARD', 500, yStart + 3600e3); // 昨日
  insertLedger(db, player.player.id, 'lp_c', 'BUY_CAR', -4000, monthStart + 3600e3);   // 本月

  // 旧无参调用：只要最新列表，不给聚合
  const legacy = await request('ledger', player.token);
  assert.equal(legacy.summary, null);
  assert.equal(legacy.truncated, false);
  assert.ok(legacy.list.length >= 3);

  // 今日：精确命中 + summary
  const today = await request('ledger?period=today', player.token);
  assert.deepEqual(today.list.map(r => r.id), ['lp_a']);
  assert.equal(today.total, 1);
  assert.equal(today.truncated, false);
  assert.equal(today.summary.incomeTotal, 1000);
  assert.equal(today.summary.incomeCount, 1);
  assert.equal(today.summary.expenseTotal, 0);
  assert.equal(today.summary.net, 1000);
  assert.deepEqual(today.summary.incomeTop, [{ type: 'PARK_INCOME', total: 1000, count: 1 }]);
  assert.deepEqual(today.summary.expenseTop, []);

  // 昨日：精确命中
  const yesterday = await request('ledger?period=yesterday', player.token);
  assert.deepEqual(yesterday.list.map(r => r.id), ['lp_b']);
  assert.equal(yesterday.summary.incomeTotal, 500);

  // 自定义窗口 [前天 00:00, 今日 00:00)：只含昨日行；起止非法与超一年被拒
  const win = await request('ledger?period=custom&start=' + (todayStart - 2 * DAY_MS) + '&end=' + todayStart, player.token);
  assert.deepEqual(win.list.map(r => r.id), ['lp_b']);
  await request('ledger?period=custom&start=' + todayStart + '&end=' + (todayStart - DAY_MS), player.token, undefined, 400);
  await request('ledger?period=custom&start=1&end=' + (1 + 367 * DAY_MS), player.token, undefined, 400);

  // 本月/本年/累计：至少包含本月行与今日行
  const month = await request('ledger?period=month', player.token);
  const monthIds = month.list.map(r => r.id);
  assert.ok(monthIds.includes('lp_c') && monthIds.includes('lp_a'));
  assert.ok(month.total >= 2);
  const year = await request('ledger?period=year', player.token);
  const yearIds = year.list.map(r => r.id);
  assert.ok(yearIds.includes('lp_c') && yearIds.includes('lp_a'));
  const all = await request('ledger?period=all', player.token);
  const allIds = all.list.map(r => r.id);
  assert.ok(allIds.includes('lp_a') && allIds.includes('lp_b') && allIds.includes('lp_c'));
  assert.equal(all.total, 3);
  assert.equal(all.summary.incomeCount, 2);
  assert.equal(all.summary.expenseCount, 1);
  assert.equal(all.summary.expenseTotal, -4000);
  assert.ok(all.summary.net === -2500);
});

test('流水时段查询：列表限量 200 条并标记 truncated，summary 不受限量影响', async t => {
  const { request, player, db } = await game(t);
  const now = Date.now();
  for (let i = 0; i < 205; i++) {
    insertLedger(db, player.player.id, 'lp_x' + i, 'PARK_INCOME', 1, now - i * 1000);
  }
  const res = await request('ledger?period=today', player.token);
  assert.equal(res.total, 205);
  assert.equal(res.list.length, 200);
  assert.equal(res.truncated, true);
  // summary 对全 205 条聚合（不在 SQL 层限量）
  assert.equal(res.summary.incomeCount, 205);
  assert.equal(res.summary.incomeTotal, 205);
});
