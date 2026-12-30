'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

function createServerEnv(t, startTime = Date.parse('2026-12-30T10:00:00+08:00')) {
  let now = startTime;
  t.mock.method(Date, 'now', () => now);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-antibot-test-'));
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
    process: { env: { DATA_DIR: dir, ADMIN_PIN: 'admin-pin-99', ANTI_BOT_ENFORCE: '1' } },
    console: { log() {}, error() {} },
    setInterval: () => ({ unref() {} })
  }, { filename: entry });

  const nonces = new Map();

  async function reqApi(route, { token = null, body = undefined, headers = {}, ip = '10.0.0.1', ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1', useNonce = true } = {}) {
    const method = body === undefined ? 'GET' : 'POST';
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = '/api/' + route;
    req.socket = { remoteAddress: ip };
    req.headers = {
      'user-agent': ua,
      host: 'localhost:8080',
      ...headers
    };
    if (token) req.headers.authorization = 'Bearer ' + token;
    if (useNonce && token && method === 'POST' && nonces.has(token) && !req.headers['x-action-nonce']) {
      req.headers['x-action-nonce'] = nonces.get(token);
    }

    let status = 200;
    let resHeaders = {};
    let raw = '';
    const res = {
      writeHead(s, h = {}) { status = s; resHeaders = h; },
      end(chunk) { raw = chunk ? chunk.toString('utf8') : ''; }
    };
    await handler(req, res);
    const data = raw ? JSON.parse(raw) : {};
    const issuedToken = typeof data.token === 'string' && data.token.startsWith('t_') ? data.token : token;
    if (resHeaders['X-Action-Nonce'] && issuedToken) {
      nonces.set(issuedToken, resHeaders['X-Action-Nonce']);
    }
    return { status, headers: resHeaders, data };
  }

  return {
    get db() { return db; },
    now: () => now,
    advance(ms) { now += ms; },
    reqApi,
    getNonce: (token) => nonces.get(token)
  };
}

test('协议加固：动态 X-Action-Nonce 强制校验、同源拦截与单人会话上限(<=3)', async t => {
  const env = createServerEnv(t);
  const adm = await env.reqApi('admin/login', { body: { pin: 'admin-pin-99' } });
  assert.equal(adm.status, 200);
  const inv = await env.reqApi('admin/invites', { token: adm.data.token, body: { count: 2 } });
  const code = inv.data.codes[0];

  const reg = await env.reqApi('auth/register', { body: { inviteCode: code, username: 'alice', pin: '1234' } });
  assert.equal(reg.status, 200);
  const token1 = reg.data.token;
  assert.ok(reg.headers['X-Action-Nonce'], '注册响应应下发 X-Action-Nonce');

  // 1) 裸调写接口不带 X-Action-Nonce 应被 403 NONCE_EXPIRED 拦截
  const noNonce = await env.reqApi('me/park-name', { token: token1, body: { parkName: '测试场' }, useNonce: false });
  assert.equal(noNonce.status, 403);
  assert.equal(noNonce.data.code, 'NONCE_EXPIRED');

  // 2) 携带正确 X-Action-Nonce 可正常通过
  const withNonce = await env.reqApi('me/park-name', { token: token1, body: { parkName: '测试场' } });
  assert.equal(withNonce.status, 200);

  // 3) 跨站 Origin 写请求被 403 拒绝
  const badOrigin = await env.reqApi('me/park-name', {
    token: token1,
    body: { parkName: '跨站场' },
    headers: { origin: 'https://evil.example.com' }
  });
  assert.equal(badOrigin.status, 403);

  // 4) 单用户并发会话上限 <= 3，第 4 次登录自动淘汰最早的 token1
  env.advance(5000);
  const l2 = await env.reqApi('auth/login', { body: { username: 'alice', pin: '1234' } });
  env.advance(5000);
  const l3 = await env.reqApi('auth/login', { body: { username: 'alice', pin: '1234' } });
  env.advance(5000);
  const l4 = await env.reqApi('auth/login', { body: { username: 'alice', pin: '1234' } });
  assert.equal(l2.status, 200);
  assert.equal(l3.status, 200);
  assert.equal(l4.status, 200);

  const oldCheck = await env.reqApi('me', { token: token1 });
  assert.equal(oldCheck.status, 401, '最早的第 1 个会话应已被自动淘汰');
  const newCheck = await env.reqApi('me', { token: l4.data.token });
  assert.equal(newCheck.status, 200);
});

test('行为风控与分级反制：脚本 UA + 低方差连击触发 428 人机校验，答对后解除并降分', async t => {
  const env = createServerEnv(t);
  const adm = await env.reqApi('admin/login', { body: { pin: 'admin-pin-99' } });
  const inv = await env.reqApi('admin/invites', { token: adm.data.token, body: { count: 2 } });

  const reg = await env.reqApi('auth/register', {
    body: { inviteCode: inv.data.codes[0], username: 'botuser', pin: '1234' },
    ua: 'python-requests/2.31.0'
  });
  const token = reg.data.token;
  const pid = reg.data.player.id;

  // 插入 10 条动态供测试表态连击
  for (let i = 0; i < 10; i++) {
    env.db.run(
      'INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      'f_test_' + i, 'BUY_CAR', 'other_p', '别人', null, null, '测试动态 ' + i, env.now()
    );
  }

  // 1) python-requests UA + 连续 6 次固定 580ms 间隔表态 -> 触发 SCRIPT_UA(+25) + LOW_VARIANCE_BURST(+40) = 65 (THROTTLE)
  for (let i = 0; i < 6; i++) {
    env.advance(580);
    await env.reqApi('feed/react', {
      token,
      body: { feedId: 'f_test_' + i, reaction: 'cheer' },
      ua: 'python-requests/2.31.0'
    });
  }

  // 触发 THROTTLE 档（>=60）：紧接着 1s 内再发写请求会被 429 限速
  env.advance(1000);
  const throttled = await env.reqApi('feed/react', {
    token,
    body: { feedId: 'f_test_6', reaction: 'cheer' },
    ua: 'python-requests/2.31.0'
  });
  assert.equal(throttled.status, 429);

  // 2) 再触发 2 次无 nonce 违规 (+15 * 2 = +30 -> score >= 90 -> CHALLENGE 档)
  env.advance(65000);
  await env.reqApi('me/park-name', { token, body: { parkName: 'x' }, useNonce: false, ua: 'python-requests/2.31.0' });
  env.advance(65000);
  await env.reqApi('me/park-name', { token, body: { parkName: 'x' }, useNonce: false, ua: 'python-requests/2.31.0' });

  // 此时正常写请求应返回 428 CHALLENGE_REQUIRED
  env.advance(5000);
  const challenged = await env.reqApi('me/park-name', {
    token,
    body: { parkName: 'x' },
    ua: 'python-requests/2.31.0'
  });
  assert.equal(challenged.status, 428);
  assert.equal(challenged.data.code, 'CHALLENGE_REQUIRED');
  assert.ok(challenged.data.challenge?.id);
  assert.ok(challenged.data.challenge?.question);

  // 计算正确算术答案并通过 /api/security/verify 验证
  const q = challenged.data.challenge.question;
  const m = /^(\d+)\s*([+-])\s*(\d+)\s*=\s*\?$/.exec(q);
  assert.ok(m, 'challenge question format: ' + q);
  const expectedAnswer = m[2] === '+' ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3]);

  const badAns = await env.reqApi('security/verify', {
    token,
    body: { challengeId: challenged.data.challenge.id, answer: expectedAnswer + 1 },
    ua: 'python-requests/2.31.0'
  });
  assert.equal(badAns.status, 400);

  const okAns = await env.reqApi('security/verify', {
    token,
    body: { challengeId: challenged.data.challenge.id, answer: expectedAnswer },
    ua: 'python-requests/2.31.0'
  });
  assert.equal(okAns.status, 200);
  assert.equal(okAns.data.verified, true);
  assert.ok(okAns.data.score <= 45);

  // 验证通过后可正常操作
  env.advance(5000);
  const afterPass = await env.reqApi('me/park-name', {
    token,
    body: { parkName: '已验证' },
    ua: 'Mozilla/5.0'
  });
  assert.equal(afterPass.status, 200);

  // 3) 管理台安全监控接口与清零、封禁/解封闭环
  const sec = await env.reqApi('admin/security', { token: adm.data.token });
  assert.equal(sec.status, 200);
  assert.ok(sec.data.suspects.some(s => s.playerId === pid));
  assert.ok(sec.data.events.length >= 3);

  const clr = await env.reqApi('admin/security/clear', { token: adm.data.token, body: { playerId: pid } });
  assert.equal(clr.status, 200);

  // 封禁后不可重新登录（区别于 archive）
  const ban = await env.reqApi('admin/players/batch', { token: adm.data.token, body: { action: 'ban', playerIds: [pid] } });
  assert.equal(ban.status, 200);
  const loginBanned = await env.reqApi('auth/login', { body: { username: 'botuser', pin: '1234' } });
  assert.equal(loginBanned.status, 403);

  // 解封后可正常登录
  const unban = await env.reqApi('admin/players/batch', { token: adm.data.token, body: { action: 'unban', playerIds: [pid] } });
  assert.equal(unban.status, 200);
  const loginUnbanned = await env.reqApi('auth/login', { body: { username: 'botuser', pin: '1234' } });
  assert.equal(loginUnbanned.status, 200);
});

test('登录 IP 滑窗限流：单 IP 短时间超过 15 次登录触发 429', async t => {
  const env = createServerEnv(t);
  for (let i = 0; i < 15; i++) {
    const r = await env.reqApi('auth/login', { body: { username: 'nobody', pin: '0000' }, ip: '203.0.113.5' });
    assert.equal(r.status, 401);
  }
  const blocked = await env.reqApi('auth/login', { body: { username: 'nobody', pin: '0000' }, ip: '203.0.113.5' });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['Retry-After']) >= 1);
});
