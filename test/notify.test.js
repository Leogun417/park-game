'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createNotifier } = require('../runtime/server/notify.js');

const SECRET_WEBHOOK = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=SECRET-KEY';

function makeFetch(calls) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ errcode: 0, errmsg: 'ok' }) };
  };
}

test('未配置 Webhook 时为 no-op，不影响玩法', async () => {
  const notifier = createNotifier({});
  notifier.onFeedEvent('BIG_TICKET', '大罚单事件');
  notifier.onFeedEvent('WEEKLY_REPORT', '小报');
  assert.equal(notifier.pendingCount(), 0);
  await assert.doesNotReject(() => notifier.flushNow());
  notifier.dispose();
});

test('默认白名单只转发高信号事件，琐碎动态不上群', async () => {
  const calls = [];
  const notifier = createNotifier({ webhookUrl: SECRET_WEBHOOK, fetchImpl: makeFetch(calls) });
  notifier.onFeedEvent('BIG_TICKET', '大额罚单');
  notifier.onFeedEvent('BUY_CAR', '买了一辆车');
  notifier.onFeedEvent('RENAME', '更名播报');
  notifier.onFeedEvent('WEEKLY_REPORT', '本周小报');
  assert.equal(notifier.pendingCount(), 2);
  await notifier.flushNow();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.msgtype, 'text');
  const content = calls[0].body.text.content;
  assert.ok(content.includes('大额罚单'), '应包含大额罚单');
  assert.ok(content.includes('本周小报'), '应包含周报');
  assert.ok(!content.includes('买了一辆车'), '买车不应转发');
  assert.ok(!content.includes('更名播报'), '改名不应转发');
  notifier.dispose();
});

test("WECOM_NOTIFY_TYPES='all' 转发全部事件；自定义白名单生效", async () => {
  const calls = [];
  const allNotifier = createNotifier({ webhookUrl: SECRET_WEBHOOK, types: 'all', fetchImpl: makeFetch(calls) });
  allNotifier.onFeedEvent('BUY_CAR', '买了一辆车');
  allNotifier.onFeedEvent('BIG_TICKET', '大额罚单');
  await allNotifier.flushNow();
  assert.ok(calls[0].body.text.content.includes('买了一辆车'));
  allNotifier.dispose();

  const calls2 = [];
  const custom = createNotifier({ webhookUrl: SECRET_WEBHOOK, types: 'BUY_CAR, SELL_CAR', fetchImpl: makeFetch(calls2) });
  custom.onFeedEvent('BIG_TICKET', '不该出现的事件');
  custom.onFeedEvent('SELL_CAR', '卖出了一辆车');
  await custom.flushNow();
  assert.ok(calls2[0].body.text.content.includes('卖出了一辆车'));
  assert.ok(!calls2[0].body.text.content.includes('不该出现的事件'));
  custom.dispose();
});

test('积压超过单条上限自动分多条发送', async () => {
  const calls = [];
  const notifier = createNotifier({ webhookUrl: SECRET_WEBHOOK, flushIntervalMs: 10, fetchImpl: makeFetch(calls) });
  for (let i = 0; i < 40; i++) notifier.onFeedEvent('BIG_TICKET', '事件 ' + i);
  assert.equal(notifier.pendingCount(), 40);
  await notifier.flushNow();
  assert.equal(calls.length, 3); // 15 + 15 + 10
  for (const call of calls) assert.ok(Buffer.byteLength(call.body.text.content, 'utf8') <= 2048);
  assert.equal(notifier.pendingCount(), 0);
  notifier.dispose();
});

test('超长内容自动截断到安全字节数', async () => {
  const calls = [];
  const notifier = createNotifier({ webhookUrl: SECRET_WEBHOOK, fetchImpl: makeFetch(calls) });
  for (let i = 0; i < 6; i++) notifier.onFeedEvent('BIG_REPORT', '大肥鱼'.repeat(60));
  await notifier.flushNow();
  assert.equal(calls.length, 1);
  const content = calls[0].body.text.content;
  assert.ok(Buffer.byteLength(content, 'utf8') <= 2048);
  assert.ok(content.endsWith('…'), '截断应带省略号');
  notifier.dispose();
});

test('推送失败只记日志、不抛错，且不泄露 Webhook 地址', async () => {
  const logs = [];
  const failingFetch = async () => { throw new Error('network down'); };
  const notifier = createNotifier({ webhookUrl: SECRET_WEBHOOK, fetchImpl: failingFetch, log: (...a) => logs.push(a.join(' ')) });
  notifier.onFeedEvent('BIG_TICKET', '事件一');
  await assert.doesNotReject(() => notifier.flushNow());
  assert.ok(logs.some(line => line.includes('network down')), '应记录失败原因');
  assert.ok(!logs.join(' ').includes('SECRET-KEY'), '日志不得泄露 key');
  notifier.dispose();

  const logs2 = [];
  const rejectedFetch = async () => ({ ok: true, status: 200, json: async () => ({ errcode: 45009, errmsg: 'api freq limit' }) });
  const rejected = createNotifier({ webhookUrl: SECRET_WEBHOOK, fetchImpl: rejectedFetch, log: (...a) => logs2.push(a.join(' ')) });
  rejected.onFeedEvent('BIG_TICKET', '事件二');
  await rejected.flushNow();
  assert.ok(logs2.join(' ').includes('45009'), '应记录 errcode');
  rejected.dispose();

  // 失败之后通知器继续可用
  const calls = [];
  const recovered = createNotifier({ webhookUrl: SECRET_WEBHOOK, fetchImpl: makeFetch(calls) });
  recovered.onFeedEvent('BIG_TICKET', '恢复后仍可发送');
  await recovered.flushNow();
  assert.equal(calls.length, 1);
  recovered.dispose();
});

test('超量积压丢弃最旧事件，保持队列有界', async () => {
  const calls = [];
  const notifier = createNotifier({ webhookUrl: SECRET_WEBHOOK, fetchImpl: makeFetch(calls) });
  for (let i = 0; i < 80; i++) notifier.onFeedEvent('BIG_TICKET', '事件 ' + i);
  assert.equal(notifier.pendingCount(), 60);
  await notifier.flushNow();
  const content = calls.map(call => call.body.text.content).join('\n');
  assert.ok(!content.includes('事件 0'), '最旧事件应被丢弃');
  assert.ok(content.includes('事件 79'), '最新事件应保留');
  notifier.dispose();
});
