'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

async function createApp(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-audit-test-'));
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
    process: { env: { DATA_DIR: dir, ADMIN_PIN: 'audit-admin-pin', ...extraEnv } },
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

  async function rawRequest(method, urlPath, rawBody = '') {
    const req = Readable.from(rawBody ? [Buffer.from(rawBody)] : []);
    req.method = method;
    req.url = urlPath;
    req.headers = {};
    const res = {
      writeHead(status) { this.status = status; },
      end(raw) { this.raw = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || ''); }
    };
    await handler(req, res);
    return res;
  }

  return { request, rawRequest, db };
}

test('P0-2 管理台删除活跃玩家：清理 player_stats / feed_reactions / friendly_lot_days / report_credit_penalties 等全部外键表不报 500', async t => {
  const { request, db } = await createApp(t);
  const { token: adminToken } = await request('admin/login', null, { pin: 'audit-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 2 });
  const a = await request('auth/register', null, { inviteCode: codes[0], nickname: '活人甲', pin: '1234' });
  const b = await request('auth/register', null, { inviteCode: codes[1], nickname: '活人乙', pin: '1234' });
  const now = Date.now();

  // 写入全部后期新增外键表数据
  db.run('INSERT OR REPLACE INTO player_stats (playerId, ticketsReceived, fineTotal, reportRewards) VALUES (?, 2, 1000, 500)', a.player.id);
  db.run("INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt) VALUES ('f1', 'TICKET', ?, '活人乙', ?, '活人甲', 'test', ?)", b.player.id, a.player.id, now);
  db.run("INSERT INTO feed_reactions (id, feedId, playerId, targetPlayerId, reaction, dayKey, rewardedActor, rewardedTarget, createdAt) VALUES ('fr1', 'f1', ?, ?, 'clap', '2026-12-25', 100, 100, ?)", a.player.id, b.player.id, now);
  db.run("INSERT INTO friendly_lot_days (playerId, dayKey, eligibleCount, rewardCoins, claimedAt) VALUES (?, '2026-12-24', 3, 500, ?)", a.player.id, now);
  db.run("INSERT INTO report_credit_penalties (id, playerId, amount, failTier, createdAt) VALUES ('rcp1', ?, 300, 2, ?)", a.player.id, now);
  db.run("INSERT INTO wx_bind_codes (code, playerId, createdAt, expiresAt) VALUES ('AABBCCDD', ?, ?, ?)", a.player.id, now, now + 600000);
  db.run("INSERT INTO report_hides (parkingId, reporterId, ownerId, createdAt, hiddenUntil) VALUES ('pk1', ?, ?, ?, ?)", a.player.id, b.player.id, now, now + 3600000);
  db.run("INSERT OR REPLACE INTO meta VALUES (?, '1')", 'eventGift:xmas2026:' + a.player.id);

  // 删号应返回 200 且彻底清理所有外键记录与玩家维度 meta
  await request('admin/players/batch', adminToken, { action: 'delete', playerIds: [a.player.id] }, 200);
  assert.equal(db.get('SELECT 1 FROM players WHERE id = ?', a.player.id), undefined);
  assert.equal(db.get('SELECT 1 FROM player_stats WHERE playerId = ?', a.player.id), undefined);
  assert.equal(db.get('SELECT 1 FROM feed_reactions WHERE playerId = ?', a.player.id), undefined);
  assert.equal(db.get('SELECT 1 FROM friendly_lot_days WHERE playerId = ?', a.player.id), undefined);
  assert.equal(db.get('SELECT 1 FROM report_credit_penalties WHERE playerId = ?', a.player.id), undefined);
  assert.equal(db.get('SELECT 1 FROM wx_bind_codes WHERE playerId = ?', a.player.id), undefined);
  assert.equal(db.get('SELECT 1 FROM meta WHERE key = ?', 'eventGift:xmas2026:' + a.player.id), undefined);
});

test('P1-1 微信 POST 回调强制验签：未签名或篡改签名返回 403，合法签名放行', async t => {
  const { rawRequest } = await createApp(t, { WXP_TOKEN: 'wx-secret-token' });
  const xml = '<xml><ToUserName><![CDATA[gh]]></ToUserName><FromUserName><![CDATA[u1]]></FromUserName><CreateTime>1</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[帮助]]></Content></xml>';
  const noSig = await rawRequest('POST', '/api/wechat/callback', xml);
  assert.equal(noSig.status, 403);
  const badSig = await rawRequest('POST', '/api/wechat/callback?signature=deadbeef&timestamp=1&nonce=2', xml);
  assert.equal(badSig.status, 403);
  const sig = crypto.createHash('sha1').update(['wx-secret-token', '1', '2'].sort().join('')).digest('hex');
  const okRes = await rawRequest('POST', `/api/wechat/callback?signature=${sig}&timestamp=1&nonce=2`, xml);
  assert.equal(okRes.status, 200);
});

test('P1-2 管理台登录防爆破：连续 5 次错误口令触发 429 锁定', async t => {
  const { request } = await createApp(t);
  for (let i = 0; i < 5; i++) {
    await request('admin/login', null, { pin: 'wrong-pin' }, 403);
  }
  await request('admin/login', null, { pin: 'audit-admin-pin' }, 429);
});

test('P1-10 体验车折现防双吃：节日礼包体验车与已停放过的体验车禁止全额折现', async t => {
  const { request, db } = await createApp(t);
  const { token: adminToken } = await request('admin/login', null, { pin: 'audit-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 2 });
  const a = await request('auth/register', null, { inviteCode: codes[0], nickname: '折现甲', pin: '1234' });
  const b = await request('auth/register', null, { inviteCode: codes[1], nickname: '折现乙', pin: '1234' });
  const now = Date.now();

  // 1) 节日礼包体验车不可折现
  db.run(
    `INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice, source)
     VALUES ('c_gift', ?, 'sp_xmas', ?, ?, 69800, 'event_gift')`,
    a.player.id, now, now + 8 * 3600000
  );
  await request('cars/abandon-temp', a.token, { carId: 'c_gift' }, 400);

  // 2) 派遣体验车停放后再取回，不可再全额折现
  db.run(
    `INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice, source)
     VALUES ('c_disp', ?, 'sp02', ?, ?, 69800, 'dispatch')`,
    a.player.id, now, now + 8 * 3600000
  );
  const bSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === b.player.id);
  const parked = await request('park', a.token, { carId: 'c_disp', slotId: bSlot.id });
  await request('unpark', a.token, { carId: 'c_disp', parkingId: parked.parkingId });
  await request('cars/abandon-temp', a.token, { carId: 'c_disp' }, 400);
});
