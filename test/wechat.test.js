'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openStore } = require('../storage');
const { createWechatChannel, NOTIFY_TYPES } = require('../runtime/server/wechat.js');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-wechat-test-'));
  const db = openStore(dir);
  // 先关库再删目录：Windows 下 SQLite 文件未释放时 rmSync 会 EPERM
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const clock = { now: 1_700_000_000_000 };
  for (const [id, username, openid] of [
    ['p1', '甲', 'openid_a'],
    ['p2', '乙', ''],
    ['p3', '丙', 'openid_c']
  ]) {
    db.run("INSERT INTO players (id, username, coins, status, createdAt, lastLoginAt) VALUES (?, ?, 100, 'active', 0, 0)", id, username);
    if (openid) db.run('UPDATE players SET wxOpenid = ? WHERE id = ?', openid, id);
  }
  return { dir, db, clock };
}

function makeChannel(db, clock, options = {}) {
  const calls = [];
  const logs = [];
  const state = Object.assign({ sendErrcode: 0, tokenFail: false }, options.state);
  const channel = createWechatChannel({
    callbackToken: 'test-token', appid: 'wxappid', secret: 'wxsecret-value', templateId: 'tpl1',
    db,
    requireUser: () => ({ id: 'p1' }),
    ok: (res, data) => res.end(JSON.stringify(Object.assign({ ok: true }, data))),
    fail: (res, status, message) => res.end(JSON.stringify({ ok: false, status, error: message })),
    readBody: options.readBody || (async () => ({})),
    requireAdmin: options.requireAdmin || (() => undefined),
    makeCode: (() => { let n = 0; return () => (n++).toString(16).padStart(8, '0').toUpperCase(); })(),
    sha1: value => crypto.createHash('sha1').update(value).digest('hex'),
    fetchImpl: async (url, init) => {
      calls.push({
        url: url.replace(/access_token=[^&]+/, 'access_token=***'),
        body: init && init.body ? JSON.parse(init.body) : null
      });
      if (url.includes('/cgi-bin/token')) {
        return { ok: true, status: 200, json: async () => state.tokenFail ? ({ errcode: 40013 }) : ({ access_token: 'TOKEN', expires_in: 7200 }) };
      }
      if (url.includes('get_all_private_template')) {
        return { ok: true, status: 200, json: async () => ({ template_list: (state.validTemplates || []).map(id => ({ template_id: id })) }) };
      }
      if (url.includes('qrcode/create')) {
        return { ok: true, status: 200, json: async () => state.qrFail ? ({ errcode: 40007 }) : ({ ticket: 'TICKET', url: 'http://weixin/qr' }) };
      }
      if (url.includes('showqrcode')) {
        const bytes = new Uint8Array(600).fill(7);
        return { ok: true, status: 200, json: async () => ({ errcode: 0 }), arrayBuffer: async () => bytes.buffer };
      }
      return { ok: true, status: 200, json: async () => ({ errcode: state.sendErrcode, errmsg: state.sendErrcode === 0 ? 'ok' : 'mock error' }) };
    },
    log: (...args) => logs.push(args.join(' ')),
    now: () => clock.now,
    flushDelayMs: 5
  });
  return { channel, calls, logs, state };
}

function subscribeXml(openid) {
  return '<xml><ToUserName><![CDATA[gh_test]]></ToUserName><FromUserName><![CDATA[' + openid +
    ']]></FromUserName><CreateTime>1</CreateTime><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[subscribe]]></Event></xml>';
}

function textXml(openid, content) {
  return '<xml><ToUserName><![CDATA[gh_test]]></ToUserName><FromUserName><![CDATA[' + openid +
    ']]></FromUserName><CreateTime>1</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[' + content + ']]></Content></xml>';
}

function callHandler(handler) {
  let payload = null;
  const res = { writeHead() {}, end(raw) { payload = JSON.parse(String(raw)); } };
  handler({ method: 'POST' }, res, new URL('http://localhost/api/me/wechat-bind-code'));
  return payload;
}

async function callHandlerAsync(handler, body) {
  let payload = null;
  const res = { writeHead() {}, end(raw) { payload = JSON.parse(String(raw)); } };
  await handler({ method: 'POST' }, res, new URL('http://localhost/api/me/wechat-prefs'));
  return payload;
}

function addBindCode(db, code, playerId, expiresAt) {
  db.run('INSERT INTO wx_bind_codes (code, playerId, createdAt, expiresAt) VALUES (?, ?, 0, ?)', code, playerId, expiresAt);
}

test('回调验签：签名正确返回 echostr，篡改返回 null', t => {
  const { db, clock } = fixture(t);
  const { channel } = makeChannel(db, clock);
  const signature = crypto.createHash('sha1').update(['test-token', '123', 'nonce1'].sort().join('')).digest('hex');
  const query = new URLSearchParams({ signature, timestamp: '123', nonce: 'nonce1', echostr: 'ECHO-123' });
  assert.equal(channel.verifyCallback(query), 'ECHO-123');
  query.set('signature', 'bad-signature');
  assert.equal(channel.verifyCallback(query), null);
});

test('关注事件回复欢迎语，非文本消息不回复', t => {
  const { db, clock } = fixture(t);
  const { channel } = makeChannel(db, clock);
  const reply = channel.handleMessage(subscribeXml('openid_new'));
  assert.ok(reply.startsWith('<xml>'));
  assert.ok(reply.includes('<![CDATA[text]]>'));
  assert.ok(reply.includes('欢迎'));
  assert.ok(reply.includes('绑定'));
  assert.equal(channel.handleMessage('<xml><MsgType><![CDATA[image]]></MsgType></xml>'), null);
});

test('绑定流程：回复码即绑定成功，码一次性消费', t => {
  const { db, clock } = fixture(t);
  const { channel } = makeChannel(db, clock);
  addBindCode(db, 'ABCD1234', 'p1', clock.now + 600_000);
  const reply = channel.handleMessage(textXml('openid_new', 'ABCD1234'));
  assert.ok(reply.includes('绑定成功'));
  assert.ok(reply.includes('甲'));
  assert.equal(db.get("SELECT wxOpenid FROM players WHERE id = 'p1'").wxOpenid, 'openid_new');
  assert.equal(db.all('SELECT 1 FROM wx_bind_codes').length, 0, '绑定码应被消费');
  // 「绑定 + 码」形式同样有效
  addBindCode(db, 'DEADBEEF', 'p2', clock.now + 600_000);
  const reply2 = channel.handleMessage(textXml('openid_b', '绑定 deadbeef'));
  assert.ok(reply2.includes('绑定成功'));
  assert.equal(db.get("SELECT wxOpenid FROM players WHERE id = 'p2'").wxOpenid, 'openid_b');
});

test('换号重绑自动转移，解绑与帮助文案可用', t => {
  const { db, clock } = fixture(t);
  const { channel } = makeChannel(db, clock);
  addBindCode(db, 'ABCD1234', 'p1', clock.now + 600_000);
  // openid_c 原本绑在丙（p3），用甲的绑定码后应自动转移到甲
  const reply = channel.handleMessage(textXml('openid_c', 'ABCD1234'));
  assert.ok(reply.includes('绑定成功'));
  assert.ok(reply.includes('改绑'));
  assert.equal(db.get("SELECT wxOpenid FROM players WHERE id = 'p1'").wxOpenid, 'openid_c');
  assert.equal(db.get("SELECT wxOpenid FROM players WHERE id = 'p3'").wxOpenid, '', '旧绑定应被清除');
  const unbind = channel.handleMessage(textXml('openid_c', '解绑'));
  assert.ok(unbind.includes('已解绑'));
  assert.equal(db.get("SELECT wxOpenid FROM players WHERE id = 'p1'").wxOpenid, '');
  const again = channel.handleMessage(textXml('openid_c', '解绑'));
  assert.ok(again.includes('尚未绑定'));
  assert.ok(channel.handleMessage(textXml('openid_c', '在吗？')).includes('绑定'));
});

test('绑定码防爆破：连续失败触发限流，窗口内正确码也被拒', t => {
  const { db, clock } = fixture(t);
  const { channel } = makeChannel(db, clock);
  for (let i = 0; i < 5; i++) {
    assert.ok(channel.handleMessage(textXml('openid_x', '00000000')).includes('无效或已过期'));
  }
  assert.ok(channel.handleMessage(textXml('openid_x', '00000000')).includes('尝试次数过多'));
  assert.ok(channel.handleMessage(textXml('openid_x', 'ABCD1234')).includes('尝试次数过多'));
  // 10 分钟限流窗口过后恢复（重新插码，窗口比码的有效期长）
  clock.now += 11 * 60 * 1000;
  addBindCode(db, 'ABCD1234', 'p1', clock.now + 600_000);
  assert.ok(channel.handleMessage(textXml('openid_x', 'ABCD1234')).includes('绑定成功'));
});

test('绑定码 API：生成、复用未过期同码、解绑', t => {
  const { db, clock } = fixture(t);
  const { channel } = makeChannel(db, clock);
  const first = callHandler(channel.meBindCode);
  assert.match(first.code, /^[0-9A-F]{8}$/);
  assert.equal(callHandler(channel.meBindCode).code, first.code, '未过期应复用同一个码');
  assert.ok(db.get("SELECT 1 FROM wx_bind_codes WHERE playerId = 'p1'"));
  assert.deepEqual(callHandler(channel.meUnbind), { ok: true });
  clock.now += 20 * 60 * 1000;
  assert.notEqual(callHandler(channel.meBindCode).code, first.code, '过期后生成新码');
});

test('定向推送：贴条事件只发给已绑定的当事玩家', async t => {
  const { db, clock } = fixture(t);
  const { channel, calls, logs } = makeChannel(db, clock);
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p2', targetId: 'p1', text: '「乙」贴条了「甲」，罚金 500', time: clock.now });
  await sleep(40);
  const sends = calls.filter(c => c.url.includes('template/send'));
  assert.equal(sends.length, 1);
  assert.equal(sends[0].body.touser, 'openid_a');
  assert.ok(sends[0].body.data.first.value.includes('贴条'));
  assert.ok(sends[0].body.data.keyword1.value.includes('乙'));
  assert.ok(sends[0].body.template_id === 'tpl1');
  assert.ok(logs.some(l => l.includes('已受理') && l.includes('msgid')), '成功发送应记录受理日志（含 msgid）');
  // 未绑定的玩家不发送
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p1', targetId: 'p2', text: 'x', time: clock.now });
  await sleep(40);
  assert.equal(calls.filter(c => c.url.includes('template/send')).length, 1, '未绑定目标不产生新发送');
});

test('新增事件各有正确收件人：甩尾/代驾推车主，护盾推车主而非来犯者，小额复用大额模板', async t => {
  const { db, clock } = fixture(t);
  const { channel, calls } = makeChannel(db, clock);
  const sends = () => calls.filter(c => c.url.includes('template/send'));
  // 甩尾：targetId 是车主
  channel.onFeedEvent({ type: 'REPORT_DRIFT', actorId: 'p2', targetId: 'p1', text: '「乙」举报「甲」的车，车甩尾跑了', time: clock.now });
  await sleep(40);
  assert.equal(sends().length, 1);
  assert.equal(sends()[0].body.touser, 'openid_a');
  // 护盾：actorId 才是车主，不能推给来犯者（p3 已绑定 openid_c）
  channel.onFeedEvent({ type: 'SHIELD_BLOCK', actorId: 'p1', targetId: 'p3', text: '「丙」试图举报「甲」的车，被护盾挡下', time: clock.now });
  await sleep(40);
  assert.equal(sends().length, 2);
  assert.equal(sends()[1].body.touser, 'openid_a', '护盾提醒必须发给车主');
  // 代驾回库
  channel.onFeedEvent({ type: 'VALET_RETURN', actorId: null, targetId: 'p1', text: '「甲」的车已由代驾送回库', time: clock.now });
  await sleep(40);
  assert.equal(sends().length, 3);
  assert.equal(sends()[2].body.touser, 'openid_a');
  // 小额贴条复用「车被贴条」的开关与模板
  db.run("UPDATE players SET wxNotifyOff = 'BIG_TICKET' WHERE id = 'p1'");
  channel.onFeedEvent({ type: 'CAR_TICKET', actorId: 'p2', targetId: 'p1', text: '小额贴条', time: clock.now });
  await sleep(40);
  assert.equal(sends().length, 3, '关掉「车被贴条」后小额贴条也不再推');
  assert.ok(!NOTIFY_TYPES.includes('CAR_TICKET'), '小额类型不出现在玩家开关列表里');
  assert.ok(NOTIFY_TYPES.includes('REPORT_DRIFT') && NOTIFY_TYPES.includes('SHIELD_BLOCK') && NOTIFY_TYPES.includes('VALET_RETURN'));
});

test('分红广播发给所有已绑定玩家，周报事件不再推送', async t => {
  const { db, clock } = fixture(t);
  const { channel, calls } = makeChannel(db, clock);
  channel.onFeedEvent({ type: 'REPORT_REWARD', actorId: null, targetId: null, text: '昨日分红揭晓', time: clock.now });
  // 公众号每周小报模板已下线：周报事件不再触发推送
  channel.onFeedEvent({ type: 'WEEKLY_REPORT', actorId: null, targetId: null, text: '本周小报内容', time: clock.now });
  await sleep(60);
  const sends = calls.filter(c => c.url.includes('template/send'));
  assert.deepEqual(sends.map(s => s.body.touser).sort(), ['openid_a', 'openid_c']);
  assert.ok(!sends.some(s => s.body.data.keyword1.value === '本周小报内容'), '周报事件不推送');
  assert.ok(!NOTIFY_TYPES.includes('WEEKLY_REPORT'), '周报不在玩家开关列表里');
});

test('用户取关（errcode 43004）自动解除绑定', async t => {
  const { db, clock } = fixture(t);
  const { channel, state } = makeChannel(db, clock);
  state.sendErrcode = 43004;
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p2', targetId: 'p1', text: 'x', time: clock.now });
  await sleep(40);
  assert.equal(db.get("SELECT wxOpenid FROM players WHERE id = 'p1'").wxOpenid, '');
});

test('access_token 获取失败时丢弃队列且不泄露密钥', async t => {
  const { db, clock } = fixture(t);
  const { channel, calls, logs } = makeChannel(db, clock, { state: { tokenFail: true } });
  channel.onFeedEvent({ type: 'REPORT_REWARD', actorId: null, targetId: null, text: 'x', time: clock.now });
  await sleep(40);
  assert.equal(calls.filter(c => c.url.includes('template/send')).length, 0);
  assert.ok(logs.some(l => l.includes('access_token')));
  assert.ok(!logs.join(' ').includes('wxsecret-value'), '日志不得泄露 secret');
  assert.ok(!logs.join(' ').includes('access_token=TOKEN'), '日志不得泄露 access_token');
});

test('未配置推送参数时整通道静默', async t => {
  const { db, clock } = fixture(t);
  const calls = [];
  const channel = createWechatChannel({
    db,
    requireUser: () => undefined, ok: () => {}, fail: () => {},
    makeCode: (() => { let n = 0; return () => (n++).toString(16).padStart(8, '0').toUpperCase(); })(),
    sha1: value => crypto.createHash('sha1').update(value).digest('hex'),
    fetchImpl: async url => { calls.push(url); return { ok: true, status: 200, json: async () => ({}) }; },
    now: () => clock.now
  });
  assert.equal(channel.verifyCallback(new URLSearchParams({ signature: 'x', timestamp: '1', nonce: 'n', echostr: 'e' })), null);
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p2', targetId: 'p1', text: 'x', time: clock.now });
  await sleep(30);
  assert.equal(calls.length, 0);
});

test('按事件类型选择模板，缺省回退全局模板', async t => {
  const { db, clock } = fixture(t);
  const calls = [];
  const channel = createWechatChannel({
    callbackToken: 'test-token', appid: 'wxappid', secret: 'wxsecret-value',
    templateId: 'tpl_default',
    templateMap: { BIG_TICKET: 'tpl_big', REPORT_REWARD: 'tpl_reward' },
    db,
    requireUser: () => undefined, ok: () => {}, fail: () => {},
    makeCode: (() => { let n = 0; return () => (n++).toString(16).padStart(8, '0').toUpperCase(); })(),
    sha1: value => crypto.createHash('sha1').update(value).digest('hex'),
    fetchImpl: async (url, init) => {
      calls.push({ url: url.replace(/access_token=[^&]+/, 'access_token=***'), body: init && init.body ? JSON.parse(init.body) : null });
      if (url.includes('/cgi-bin/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'TOKEN', expires_in: 7200 }) };
      return { ok: true, status: 200, json: async () => ({ errcode: 0 }) };
    },
    log: () => {},
    now: () => clock.now,
    flushDelayMs: 5
  });
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p2', targetId: 'p1', text: '贴条详情', time: clock.now });
  channel.onFeedEvent({ type: 'REPORT_REWARD', actorId: null, targetId: null, text: '分红详情', time: clock.now });
  channel.onFeedEvent({ type: 'CONE_LOCK', actorId: 'p1', targetId: 'p1', text: '锁位详情', time: clock.now });
  await sleep(80);
  const sends = calls.filter(c => c.url.includes('template/send'));
  assert.equal(sends.length, 4); // 贴条1 + 分红广播2（p1、p3）+ 锁位1
  const tplByText = {};
  for (const s of sends) tplByText[s.body.data.keyword1.value] = s.body.template_id;
  assert.equal(tplByText['贴条详情'], 'tpl_big');
  assert.equal(tplByText['分红详情'], 'tpl_reward');
  assert.equal(tplByText['锁位详情'], 'tpl_default');
});

test('游戏更新提醒：每个版本只推送一次，推给全部绑定玩家', async t => {
  const { db, clock } = fixture(t);
  const calls = [];
  const channel = createWechatChannel({
    callbackToken: 'test-token', appid: 'wxappid', secret: 'wxsecret-value',
    templateId: 'tpl_default',
    db,
    requireUser: () => undefined, ok: () => {}, fail: () => {},
    makeCode: (() => { let n = 0; return () => (n++).toString(16).padStart(8, '0').toUpperCase(); })(),
    sha1: value => crypto.createHash('sha1').update(value).digest('hex'),
    fetchImpl: async (url, init) => {
      calls.push({ url: url.replace(/access_token=[^&]+/, 'access_token=***'), body: init && init.body ? JSON.parse(init.body) : null });
      if (url.includes('/cgi-bin/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'TOKEN', expires_in: 7200 }) };
      return { ok: true, status: 200, json: async () => ({ errcode: 0 }) };
    },
    log: () => {},
    now: () => clock.now,
    flushDelayMs: 5
  });
  channel.notifyGameUpdate({ version: '3.5.0', title: '微信提醒上线' });
  await sleep(80);
  let sends = calls.filter(c => c.url.includes('template/send'));
  assert.equal(sends.length, 2); // p1 + p3
  assert.ok(sends[0].body.data.first.value.includes('3.5.0'));
  assert.ok(sends[0].body.data.keyword1.value.includes('3.5.0'), '版本号应在会渲染的字段中');
  assert.ok(sends[0].body.data.keyword1.value.includes('微信提醒上线'));
  channel.notifyGameUpdate({ version: '3.5.0', title: '微信提醒上线' });
  await sleep(80);
  assert.equal(calls.filter(c => c.url.includes('template/send')).length, 2, '同版本不重复推送');
  channel.notifyGameUpdate({ version: '3.6.0', title: '' });
  await sleep(80);
  sends = calls.filter(c => c.url.includes('template/send'));
  assert.equal(sends.length, 4);
  assert.ok(sends[2].body.data.keyword1.value.includes('体验优化'), '空标题用兜底文案');
  assert.equal(db.get("SELECT value FROM meta WHERE key = 'wxUpdateNotifiedVersion'").value, '3.6.0');
});

test('提醒偏好 API：保存合法列表、过滤非法值', async t => {
  const { db, clock } = fixture(t);
  const { channel } = makeChannel(db, clock, { readBody: async () => ({ off: ['big_ticket', 'WEEKLY_REPORT', 'HACK'] }) });
  const res = await callHandlerAsync(channel.mePrefs);
  assert.deepEqual(res.off, ['BIG_TICKET'], '周报类型已下线，与其他非法值一并过滤');
  assert.equal(db.get("SELECT wxNotifyOff FROM players WHERE id = 'p1'").wxNotifyOff, 'BIG_TICKET');
});

test('玩家级提醒开关：定向与广播均按偏好过滤', async t => {
  const { db, clock } = fixture(t);
  const { channel, calls } = makeChannel(db, clock, { readBody: async () => ({}) });
  db.run("UPDATE players SET wxNotifyOff = 'BIG_TICKET,GAME_UPDATE' WHERE id = 'p1'");
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p2', targetId: 'p1', text: '贴条详情', time: clock.now });
  await sleep(40);
  assert.equal(calls.filter(c => c.url.includes('template/send')).length, 0, '被关闭的定向类型不推送');
  channel.onFeedEvent({ type: 'CONE_LOCK', actorId: 'p2', targetId: 'p1', text: '锁位详情', time: clock.now });
  channel.onFeedEvent({ type: 'REPORT_REWARD', actorId: null, targetId: null, text: '分红详情', time: clock.now });
  await sleep(60);
  const sends = calls.filter(c => c.url.includes('template/send'));
  assert.equal(sends.length, 3, '锁位推 p1（1条）+ 分红广播推 p1、p3（2条）');
  channel.notifyGameUpdate({ version: '3.6.0', title: '' });
  await sleep(80);
  const updateSends = calls.filter(c => c.body && c.body.data && String(c.body.data.keyword1.value).includes('3.6.0'));
  assert.deepEqual(updateSends.map(s => s.body.touser).sort(), ['openid_c'], '关闭更新提醒的 p1 不收更新推送');
});

test('管理台模板配置：保存入库、读取回显、拒绝未授权', async t => {
  const { db, clock } = fixture(t);
  const admin = { role: 'admin' };
  const { channel } = makeChannel(db, clock, {
    requireAdmin: () => admin,
    state: { validTemplates: ['tpl_admin_ticket'] },
    readBody: async () => ({ templates: { BIG_TICKET: 'tpl_admin_ticket', WEEKLY_REPORT: '', HACK: 'x' } })
  });
  const saved = await callHandlerAsync(channel.adminWxTemplatesSave);
  assert.equal(saved.templates.BIG_TICKET, 'tpl_admin_ticket');
  assert.equal(saved.templates.WEEKLY_REPORT, undefined, '已下线的周报类型应被过滤');
  assert.equal(saved.templates.HACK, undefined, '非法类型应被过滤');
  assert.equal(db.get("SELECT value FROM meta WHERE key = 'wxTpl:BIG_TICKET'").value, 'tpl_admin_ticket');
  const readBack = callHandler(channel.adminWxTemplates);
  assert.equal(readBack.templates.BIG_TICKET, 'tpl_admin_ticket');

  const deniedLogs = [];
  // 真实 requireAdmin 会自行向 res 写 403，这里模拟同样行为
  const denied = makeChannel(db, clock, {
    requireAdmin: (req, url, res) => { res.writeHead(403); res.end('{"ok":false}'); return undefined; },
    log: (...a) => deniedLogs.push(a.join(' '))
  });
  let deniedPayload = null;
  const denyRes = { writeHead(s) { deniedPayload = s; }, end() {} };
  await denied.channel.adminWxTemplatesSave({ method: 'POST' }, denyRes, new URL('http://localhost/x'));
  assert.equal(deniedPayload, 403, '未授权应返回 403');
});

test('模板优先级：管理台配置覆盖环境变量', async t => {
  const { db, clock } = fixture(t);
  const { channel, calls } = makeChannel(db, clock, {});
  db.run("INSERT OR REPLACE INTO meta VALUES ('wxTpl:BIG_TICKET', 'tpl_admin')");
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p2', targetId: 'p1', text: 'x', time: clock.now });
  await sleep(40);
  const sends = calls.filter(c => c.url.includes('template/send'));
  assert.equal(sends.length, 1);
  assert.equal(sends[0].body.template_id, 'tpl_admin', 'meta 配置应优先于环境变量模板');
  db.run("DELETE FROM meta WHERE key = 'wxTpl:BIG_TICKET'");
  channel.onFeedEvent({ type: 'BIG_TICKET', actorId: 'p2', targetId: 'p1', text: 'y', time: clock.now });
  await sleep(40);
  const sends2 = calls.filter(c => c.url.includes('template/send'));
  assert.equal(sends2.length, 2);
  assert.equal(sends2[1].body.template_id, 'tpl1', '清空后回退环境变量');
});

test('凭据也可在管理台配置：入库、验签用管理台值', async t => {
  const { db, clock } = fixture(t);
  const admin = { role: 'admin' };
  const { channel } = makeChannel(db, clock, {
    requireAdmin: () => admin,
    state: { validTemplates: [] },
    readBody: async () => ({ credentials: { callbackToken: 'stored-token', appId: 'stored-appid', appSecret: 'stored-secret', gameUrl: 'http://stored/' } })
  });
  const saved = await callHandlerAsync(channel.adminWxTemplatesSave);
  assert.equal(saved.credentials.callbackToken, 'stored-token');
  assert.equal(saved.credentials.appId, 'stored-appid');
  assert.equal(saved.credentials.gameUrl, 'http://stored/');
  assert.equal(db.get("SELECT value FROM meta WHERE key = 'wxAppSecret'").value, 'stored-secret');
  // 验签优先级：管理台存的 token 生效，环境变量 token 失效
  const sigStored = crypto.createHash('sha1').update(['stored-token', '1', 'n'].sort().join('')).digest('hex');
  assert.equal(channel.verifyCallback(new URLSearchParams({ signature: sigStored, timestamp: '1', nonce: 'n', echostr: 'E' })), 'E');
  const sigEnv = crypto.createHash('sha1').update(['test-token', '1', 'n'].sort().join('')).digest('hex');
  assert.equal(channel.verifyCallback(new URLSearchParams({ signature: sigEnv, timestamp: '1', nonce: 'n', echostr: 'E' })), null, '环境变量兜底应被管理台覆盖');
});

test('关注二维码：管理台生成存 meta，公开路由可取图', async t => {
  const { db, clock } = fixture(t);
  const admin = { role: 'admin' };
  const { channel } = makeChannel(db, clock, { requireAdmin: () => admin });
  const res = await callHandlerAsync(channel.adminGenerateQr);
  assert.equal(res.url, 'http://weixin/qr');
  const stored = db.get("SELECT value FROM meta WHERE key = 'wxQrImage'").value;
  assert.ok(stored.length > 100, '二维码图片应存 meta');
  assert.ok(db.get("SELECT value FROM meta WHERE key = 'wxQrUrl'").value.includes('weixin'));
  let body = null;
  let headers = null;
  channel.qrImage({ method: 'GET' }, {
    writeHead(status, h) { headers = Object.assign({ status }, h); },
    end(b) { body = b; }
  }, new URL('http://localhost/api/wx-qr'));
  assert.equal(headers && headers.status, 200);
  assert.equal(headers && headers['Content-Type'], 'image/jpeg');
  assert.ok(body instanceof Uint8Array && body.length === 600);
});
