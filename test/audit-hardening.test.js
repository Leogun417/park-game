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
  if (!Date.now.mock) {
    const origNow = Date.now;
    const bjMin = ((Math.floor(origNow() / 60000) + 480) % 1440 + 1440) % 1440;
    if (bjMin < 480) t.mock.method(Date, 'now', () => origNow() + 8 * 3600000);
  }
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

test('B1 商店限购计数：购买日/周限购道具后 GET /api/shop 正确回显已购与剩余限购', async t => {
  const { request, db } = await createApp(t);
  const { token: adminToken } = await request('admin/login', null, { pin: 'audit-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 1 });
  const a = await request('auth/register', null, { inviteCode: codes[0], nickname: '限购甲', pin: '1234' });
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 200000 });

  await request('shop/buy', a.token, { itemId: 'bounty' }); // 日限购 1
  await request('shop/buy', a.token, { itemId: 'shield' }); // 周限购 1
  const shop = await request('shop', a.token);
  const bounty = shop.items.find(i => i.id === 'bounty');
  const shield = shop.items.find(i => i.id === 'shield');
  assert.equal(bounty.boughtInPeriod, 1);
  assert.equal(bounty.remainingLimit, 0);
  assert.equal(shield.boughtInPeriod, 1);
  assert.equal(shield.remainingLimit, 0);
});

test('B2 友善车场昨日活跃校验：今日登录后不误伤昨日主动玩家，同时拒绝仅收被动流水的挂机号', async t => {
  const { request, db } = await createApp(t);
  const { token: adminToken } = await request('admin/login', null, { pin: 'audit-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 5 });
  const hostActive = await request('auth/register', null, { inviteCode: codes[0], nickname: '活跃房主', pin: '1234' });
  const hostZombie = await request('auth/register', null, { inviteCode: codes[1], nickname: '挂机房主', pin: '1234' });
  const v1 = await request('auth/register', null, { inviteCode: codes[2], nickname: '访客一', pin: '1234' });
  const v2 = await request('auth/register', null, { inviteCode: codes[3], nickname: '访客二', pin: '1234' });
  const v3 = await request('auth/register', null, { inviteCode: codes[4], nickname: '访客三', pin: '1234' });

  const now = Date.now();
  const todayStart = Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000;
  const yMid = todayStart - 12 * 3600000;
  const twoDaysAgo = todayStart - 36 * 3600000;

  // 两位房主昨日均有 3 位活跃好友停满 60m 安全离场
  for (const host of [hostActive, hostZombie]) {
    for (const [idx, v] of [v1, v2, v3].entries()) {
      db.run(
        `INSERT INTO parking_history (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'm01', ?, ?, 70, 500, 0, 'unpark')`,
        'ph_' + host.player.id + '_' + idx, host.player.id, 's_' + idx, idx, v.player.id, v.player.username, 'c_' + idx, yMid - 70 * 60000, yMid
      );
    }
  }

  // 活跃房主：昨日有停车记录，且今天刚重新登录（lastLoginAt / lastSeenAt / lastActionAt 均已变成今天）
  db.run('DELETE FROM meta WHERE key LIKE ?', 'activeDay:' + hostActive.player.id + ':%');
  db.run('UPDATE players SET lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ? WHERE id = ?', now, now, now, hostActive.player.id);
  db.run('UPDATE cars SET lastParkAt = ? WHERE playerId = ?', yMid, hostActive.player.id);
  const activeMe = await request('me', hostActive.token);
  assert.equal(activeMe.friendlyLot.claimable, true);

  // 挂机房主：两天前最后活跃，昨日仅被动收到一条 FEED_REACTION 流水
  db.run('DELETE FROM meta WHERE key LIKE ?', 'activeDay:' + hostZombie.player.id + ':%');
  db.run('UPDATE players SET lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ? WHERE id = ?', twoDaysAgo, twoDaysAgo, twoDaysAgo, hostZombie.player.id);
  db.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt) VALUES ('l_passive', ?, 'FEED_REACTION', 200, 'f1', ?)", hostZombie.player.id, yMid);
  const zombieMe = await request('me', hostZombie.token);
  assert.equal(zombieMe.friendlyLot.claimable, false);
});

test('E1/E2/E4 经济防套利：偏重头部 E、短停冷启动爬坡、低 E 随手拍不再反超分红贡献', async t => {
  const economy = require('../runtime/shared/economy');
  // E2: 20m/30m 乒乓收益大幅压缩，90m 及之后与原曲线完全一致
  const inc20 = economy.parkingIncomeAt(100000, 10000, 20, 'B');
  const inc30 = economy.parkingIncomeAt(100000, 10000, 30, 'B');
  const inc90 = economy.parkingIncomeAt(100000, 10000, 90, 'B');
  assert.ok(inc20 * 24 < 40000, `20m 乒乓 8h 累计应低于 40% 满产，实得 ${inc20 * 24}`);
  assert.ok(inc30 * 16 < 40000, `30m 乒乓 8h 累计应低于 40% 满产，实得 ${inc30 * 16}`);
  // 90m: (90 * (88*480 + 12*90)) / (100*480*480) = 0.16921875 -> 16921
  assert.equal(inc90, 16921);
  // 严格单调不减
  let prev = 0;
  for (let m = 0; m <= 480; m++) {
    const cur = economy.parkingIncomeAt(100000, 10000, m, 'B');
    assert.ok(cur >= prev, `m=${m} 收益回退`);
    prev = cur;
  }

  // E4: 低 E 随手拍（1300）狙击 T7 大肥鱼，分红贡献严格低于 T7 猎手（20100）
  const lowQ = economy.enforcementQuote({
    parkedMs: 480 * economy.MINUTE_MS, inc8h: 512150, fine8h: 320000, boostBps: 10000,
    style: 'A', isPrime: true, bountyPrice: 1300
  }).bounty;
  const highQ = economy.enforcementQuote({
    parkedMs: 480 * economy.MINUTE_MS, inc8h: 512150, fine8h: 320000, boostBps: 10000,
    style: 'A', isPrime: true, bountyPrice: 20100
  }).bounty;
  assert.equal(lowQ.poolBasis, highQ.poolBasis);
  assert.ok(lowQ.poolCredit <= 1300 * 12);
  assert.ok(lowQ.poolCredit < highQ.poolCredit, `低 E 贡献(${lowQ.poolCredit})应严格低于高 E 贡献(${highQ.poolCredit})`);

  // E1: 1 辆顶配 + 3 辆五菱（cap=4）不会把 E 稀释至 3 折
  const { request, db } = await createApp(t);
  const { token: adminToken } = await request('admin/login', null, { pin: 'audit-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 1 });
  const a = await request('auth/register', null, { inviteCode: codes[0], nickname: '压基准甲', pin: '1234' });
  await request('admin/players/' + a.player.id + '/adjust', adminToken, { amount: 50000000 });
  await request('me/expand-fleet', a.token, {});
  await request('me/expand-fleet', a.token, {});
  await request('cars/buy', a.token, { modelId: 'm01' });
  await request('cars/buy', a.token, { modelId: 'm02' });
  const { models } = await request('cars', a.token);
  const topModel = [...models].sort((x, y) => y.price - x.price)[0];
  await request('cars/buy', a.token, { modelId: topModel.id });
  const shop = await request('shop', a.token);
  // 顶配车 baseIncomeForPrice ≈ 251,091，1 顶配 + 3 低价车（cap=4）偏重头部后 E ≈ 181,100（仅比全顶配低 ~28%，而非旧版 -70%）
  assert.ok(shop.economyIndex >= 175000, `混合车队 E=${shop.economyIndex} 不应被五菱稀释至低价`);
});

test('E5/E6/E8 经济防合谋：免费随手拍撞暗盾不印慰问金、低额罚金不触发护航且免单券仅限回库、免责券不送隐匿', async t => {
  const { request, db } = await createApp(t);
  const { token: adminToken } = await request('admin/login', null, { pin: 'audit-admin-pin' });
  const { codes } = await request('admin/invites', adminToken, { count: 4 });
  const a = await request('auth/register', null, { inviteCode: codes[0], nickname: '合谋甲', pin: '1234' });
  const b = await request('auth/register', null, { inviteCode: codes[1], nickname: '合谋乙', pin: '1234' });
  const c = await request('auth/register', null, { inviteCode: codes[2], nickname: '合谋丙', pin: '1234' });
  const d = await request('auth/register', null, { inviteCode: codes[3], nickname: '合谋丁', pin: '1234' });
  for (const p of [a, b, c]) {
    await request('admin/players/' + p.player.id + '/adjust', adminToken, { amount: 50000000 });
  }

  // E5: 免费掉落的随手拍（bountyPrices 记负值 -20100）撞上免费暗盾（lastPaidPrice = 0），慰问金应为 0
  db.run("INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice, bountyPrices) VALUES (?, 'bounty', 1, 0, '[-20100]')", a.player.id);
  db.run("INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, 'shield', 1, 0)", b.player.id);
  const carB = (await request('cars', b.token)).cars[0];
  const cSlot = (await request('slots', b.token)).slots.find(s => s.ownerId === c.player.id && s.index === 0);
  const parkB = await request('park', b.token, { carId: carB.id, slotId: cSlot.id });
  await request('items/use', b.token, { itemId: 'shield', targetId: carB.id, parkingId: parkB.parkingId });
  const t4h = Date.now() - 4 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t4h, t4h, carB.id);
  const slotView = (await request('slots', a.token)).slots.find(s => s.id === cSlot.id);
  assert.equal(slotView.car.ticketPenalty.bounty.paidPrice, 20100);
  const hitShield = await request('items/use', a.token, {
    itemId: 'bounty', targetId: cSlot.id, parkingId: parkB.parkingId,
    reportStage: slotView.car.ticketPenalty.report.stage, bountyPrice: 20100
  });
  assert.equal(hitShield.shielded, true);
  assert.equal(hitShield.consolation, 0);

  // E6: T7 车主用五菱挨 3 次小额举报（总罚金 << 0.40 * E），不得触发轻量护航
  const { models } = await request('cars', a.token);
  const topModel = [...models].sort((x, y) => y.price - x.price)[0];
  await request('cars/buy', a.token, { modelId: topModel.id });
  const wulingA = (await request('cars', a.token)).cars.find(car => car.modelId === 'm01');
  const dSlot = (await request('slots', a.token)).slots.find(s => s.ownerId === d.player.id && s.index === 0);
  const now = Date.now();
  // 先写入 2 条小额举报记录，再真实触发第 3 次小额随手拍举报
  db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine) VALUES ('r_small1', ?, ?, ?, ?, ?, 100, 0, 300)",
    b.player.id, a.player.id, d.player.id, dSlot.id, now - 10000);
  db.run("INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine) VALUES ('r_small2', ?, ?, ?, ?, ?, 100, 0, 300)",
    c.player.id, a.player.id, d.player.id, dSlot.id, now - 5000);
  const parkA = await request('park', a.token, { carId: wulingA.id, slotId: dSlot.id });
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', now - 4 * 3600000, now - 4 * 3600000, wulingA.id);
  await request('shop/buy', c.token, { itemId: 'bounty' });
  const slotViewC = (await request('slots', c.token)).slots.find(s => s.id === dSlot.id);
  const repSmall = await request('items/use', c.token, {
    itemId: 'bounty', targetId: dSlot.id, parkingId: parkA.parkingId,
    reportStage: slotViewC.car.ticketPenalty.report.stage, bountyPrice: slotViewC.car.ticketPenalty.bounty.paidPrice
  });
  assert.equal(repSmall.escortTriggered, false);
  assert.equal((await request('me', a.token)).player.escortActive, false);

  // E6: 护航免单券在预约「找空位续停（relocate）」时不生效、不消耗
  db.run('UPDATE players SET valetVoucherExpiresAt = ? WHERE id = ?', now + 24 * 3600000, a.player.id);
  db.run('DELETE FROM lot_cooldowns');
  await request('park', a.token, { carId: wulingA.id, slotId: dSlot.id, valetHours: 2, valetMode: 'relocate' });
  const parkedCarA = db.get('SELECT valetFree FROM cars WHERE id = ?', wulingA.id);
  assert.equal(parkedCarA.valetFree, 0);
  assert.equal((await request('me', a.token)).player.hasValetVoucher, true);

  // E8: 执法免责券早报失败不送 60m 隐匿（先清掉上一步测试留下的 reports 冷却）
  db.run('DELETE FROM reports WHERE reporterId = ?', c.player.id);
  await request('unpark', a.token, { carId: wulingA.id, parkingId: db.get('SELECT parkingId FROM cars WHERE id = ?', wulingA.id).parkingId });
  db.run('DELETE FROM lot_cooldowns');
  const parkA2 = await request('park', a.token, { carId: wulingA.id, slotId: dSlot.id });
  // 停满 4.1h（稳健车旺位刚进入早报，成功率仅 40%）
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', now - 246 * 60000, now - 246 * 60000, wulingA.id);
  db.run("INSERT OR REPLACE INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, 'report_waiver', 1, 0)", c.player.id);
  const origRandomInt = crypto.randomInt;
  crypto.randomInt = () => 9999; // 强制抽中失败区间
  try {
    const viewBefore = (await request('slots', c.token)).slots.find(s => s.id === dSlot.id);
    const failedWaiver = await request('report', c.token, {
      slotId: dSlot.id, carId: wulingA.id, parkingId: parkA2.parkingId,
      reportStage: viewBefore.car.ticketPenalty.report.stage, useWaiver: true
    });
    assert.equal(failedWaiver.failed, true);
    assert.equal(failedWaiver.waiverApplied, true);
    assert.equal(failedWaiver.hiddenUntil, 0);
    assert.equal(db.get('SELECT count(*) AS c FROM report_hides WHERE parkingId = ?', parkA2.parkingId).c, 0);
  } finally {
    crypto.randomInt = origRandomInt;
  }

  // E8: 夜间大肥鱼举报失败留 20% 市政销毁（40% 赔车主 + 40% 入池 + 20% 市政）
  const nightMs = Date.parse('2026-12-26T04:00:00+08:00');
  const origDateNow = Date.now;
  Date.now = () => nightMs;
  crypto.randomInt = () => 7000; // 夜间大肥鱼 B 车：34% 成功 / 51% 失败 / 15% 雾夜隐匿，0.70 落在失败区间
  try {
    db.run("DELETE FROM active_effects WHERE effectType = 'REPORT_FAIL_CD'");
    db.run('DELETE FROM report_hides');
    const t8h = nightMs - 8 * 3600000;
    db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t8h, t8h, wulingA.id);
    const viewNight = (await request('slots', c.token)).slots.find(s => s.id === dSlot.id);
    assert.equal(viewNight.car.ticketPenalty.report.isBigFish, true);
    const failNight = await request('report', c.token, {
      slotId: dSlot.id, carId: wulingA.id, parkingId: parkA2.parkingId,
      reportStage: viewNight.car.ticketPenalty.report.stage
    });
    assert.equal(failNight.failed, true);
    assert.equal(failNight.compensation, Math.floor(failNight.baseFailureFine * 0.40));
    assert.equal(failNight.poolDeposit, Math.floor(failNight.baseFailureFine * 0.40));
    const muni = db.get("SELECT amount FROM municipal_treasury WHERE sourceType = 'REPORT_FAIL_PENALTY' ORDER BY rowid DESC LIMIT 1");
    assert.ok(muni && muni.amount > 0);
    assert.equal(failNight.compensation + failNight.poolDeposit + muni.amount, failNight.failureFine);
  } finally {
    Date.now = origDateNow;
    crypto.randomInt = origRandomInt;
  }
});
