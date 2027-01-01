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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-v3-social-'));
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
  const { codes } = await request('admin/invites', adminToken, { count: 4 });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, username: '社' + i, pin: '1234' }));
  }
  return { request: require('./parking-request')(request), players, db, adminToken, ctx };
}

test('每日热门商圈与 1 号黄金旺位倍率叠加（1.00× / 1.15× / 1.25× / 1.44×）', async t => {
  // 固定到日间 18:00（前推 8h 为 10:00），避免 00:00-08:00 夜间巡航加成干扰纯商圈/旺位倍率断言
  const fixedNow = Date.parse('2026-12-15T18:00:00+08:00');
  const origDateNow = Date.now;
  Date.now = () => fixedNow;
  t.after(() => { Date.now = origDateNow; });

  const { request, players, db } = await game(t);
  const viewer = players[0];
  const slotsRes = await request('slots', viewer.token);
  assert.equal(slotsRes.hotspots.length, 2);
  assert.equal(slotsRes.hotspotMultiplier, 1.25);
  assert.equal(slotsRes.primeSlotMultiplier, 1.15);

  const hotspotIds = new Set(slotsRes.hotspots.map(h => h.id));
  const hotOwnerId = [...hotspotIds][0];
  const coldOwnerId = players.find(p => !hotspotIds.has(p.player.id)).player.id;
  const driver = players.find(p => p.player.id !== hotOwnerId && p.player.id !== coldOwnerId);

  const dCar = (await request('cars', driver.token)).cars[0];
  const dSlots = (await request('slots', driver.token)).slots;
  const hotPrime = dSlots.find(s => s.ownerId === hotOwnerId && s.index === 0);
  const hotNormal = dSlots.find(s => s.ownerId === hotOwnerId && s.index === 1);
  const coldPrime = dSlots.find(s => s.ownerId === coldOwnerId && s.index === 0);
  const coldNormal = dSlots.find(s => s.ownerId === coldOwnerId && s.index === 1);
  assert.equal(hotPrime.isHotspot, true);
  assert.equal(hotPrime.isPrime, true);
  assert.equal(coldNormal.isHotspot, false);
  assert.equal(coldNormal.isPrime, false);

  const t8h = Date.now() - 8 * 3600000;

  // 1) 热门商圈 + 1 号旺位：13800 × 1.25 × 1.15 = 19837
  const p1 = await request('park', driver.token, { carId: dCar.id, slotId: hotPrime.id });
  assert.equal(p1.isHotspot, true);
  assert.equal(p1.isPrime, true);
  assert.equal(p1.factor, 14375);
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t8h, t8h, dCar.id);
  assert.equal((await request('unpark', driver.token, { carId: dCar.id })).income, 19837);

  // 2) 热门商圈 + 2 号普通位：13800 × 1.25 = 17250
  db.run('DELETE FROM lot_cooldowns');
  const p2 = await request('park', driver.token, { carId: dCar.id, slotId: hotNormal.id });
  assert.equal(p2.isHotspot, true);
  assert.equal(p2.isPrime, false);
  assert.equal(p2.factor, 12500);
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t8h, t8h, dCar.id);
  assert.equal((await request('unpark', driver.token, { carId: dCar.id })).income, 17250);

  // 3) 非热门 + 1 号旺位：13800 × 1.15 = 15870
  const p3 = await request('park', driver.token, { carId: dCar.id, slotId: coldPrime.id });
  assert.equal(p3.isHotspot, false);
  assert.equal(p3.isPrime, true);
  assert.equal(p3.factor, 11500);
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t8h, t8h, dCar.id);
  assert.equal((await request('unpark', driver.token, { carId: dCar.id })).income, 15870);

  // 4) 非热门 + 2 号普通位：13800 × 1.00 = 13800
  db.run('DELETE FROM lot_cooldowns');
  const p4 = await request('park', driver.token, { carId: dCar.id, slotId: coldNormal.id });
  assert.equal(p4.isHotspot, false);
  assert.equal(p4.isPrime, false);
  assert.equal(p4.factor, 10000);
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t8h, t8h, dCar.id);
  assert.equal((await request('unpark', driver.token, { carId: dCar.id })).income, 13800);
});

test('宿敌统计与复仇专属全服播报', async t => {
  const { request, players: [a, b], db } = await game(t);
  const carA = (await request('cars', a.token)).cars[0];
  const carB = (await request('cars', b.token)).cars[0];
  const slots = (await request('slots', a.token)).slots;
  const aSlot0 = slots.find(s => s.ownerId === a.player.id && s.index === 0);
  const bSlot0 = slots.find(s => s.ownerId === b.player.id && s.index === 0);

  // 先让 B 贴 A 一张条，建立 A 的头号宿敌 = B
  await request('park', a.token, { carId: carA.id, slotId: bSlot0.id });
  const t6h = Date.now() - 6 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t6h, t6h, carA.id);
  const firstTick = await request('ticket', b.token, { slotId: bSlot0.id, carId: carA.id });
  assert.ok(firstTick.fine > 0);

  const meA = await request('me', a.token);
  assert.equal(meA.topRival.id, b.player.id);
  assert.equal(meA.topRival.count, 1);
  assert.equal(meA.topRival.totalFine, firstTick.fine);

  // 再让 B 停在 A 家 8 小时，A 反手给头号宿敌贴大条（>= 5000）触发 REVENGE_TICKET
  await request('park', b.token, { carId: carB.id, slotId: aSlot0.id });
  const t8h = Date.now() - 8 * 3600000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', t8h, t8h, carB.id);
  const revengeTick = await request('ticket', a.token, { slotId: aSlot0.id, carId: carB.id });
  assert.equal(revengeTick.isRevenge, true);

  const feedRes = await request('feed', a.token);
  const revFeed = feedRes.list.find(f => f.type === 'REVENGE_TICKET');
  assert.ok(revFeed);
  assert.ok(revFeed.text.includes('君子报仇'));
  assert.ok(revFeed.text.includes(b.player.username));
  assert.ok(revFeed.text.includes('仇恨已销账'));

  // 8h 复仇罚金大于先前 6h 损失，A 对 B 仇恨已销账，且 B 的头号宿敌反转为 A
  const meAAfter = await request('me', a.token);
  assert.equal(meAAfter.topRival, null);
  const meBAfter = await request('me', b.token);
  assert.equal(meBAfter.topRival.id, a.player.id);
  assert.equal(meBAfter.topRival.totalFine, revengeTick.fine - firstTick.fine);
});

test('小额贴条/举报只进微信提醒，不进公开动态', async t => {
  const { request, players: [a, b], db } = await game(t);
  const now = Date.now();
  for (const [id, type, text] of [
    ['f_small_ticket', 'CAR_TICKET', '小额贴条'],
    ['f_small_report', 'CAR_REPORT', '小额举报'],
    ['f_big_ticket', 'BIG_TICKET', '大额贴条']
  ]) {
    db.run("INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt) VALUES (?, ?, ?, '社0', ?, '社1', ?, ?)",
      id, type, a.player.id, b.player.id, text, now);
  }
  const feedRes = await request('feed', a.token);
  const types = feedRes.list.map(f => f.type);
  assert.ok(types.includes('BIG_TICKET'), '大额事件照常上榜');
  assert.ok(!types.includes('CAR_TICKET'), '小额贴条不上公开动态');
  assert.ok(!types.includes('CAR_REPORT'), '小额举报不上公开动态');
});

test('每周一朋友局小报自动生成并在 48 小时内置顶展示', async t => {
  const { request, players: [a, b, c], db, ctx } = await game(t);
  const now = Date.now();
  const d = new Date(now);
  const dayOffset = (d.getDay() + 6) % 7;
  const thisMon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayOffset).getTime();
  const lastWeekTs = thisMon - 2 * 24 * 3600 * 1000; // 上周六

  // 清除启动时已写的周报 key，模拟周一跨周结算
  db.run("DELETE FROM meta WHERE key = 'weeklyReportKey'");
  db.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname) VALUES ('lw1', ?, 'PARK_INCOME', 88000, 'c1', ?, '社1')", a.player.id, lastWeekTs);
  db.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname) VALUES ('lw2', ?, 'TICKET_FINE', 12000, 'c2', ?, '社2')", b.player.id, lastWeekTs);
  db.run("INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname) VALUES ('lw3', ?, 'TICKET_FINE', -15000, 'c2', ?, '社1')", c.player.id, lastWeekTs);

  const reportText = vm.runInContext('settleWeeklyReport', ctx)(now);
  assert.ok(reportText && reportText.includes('本周朋友局小报'));
  assert.ok(reportText.includes('社0(+88,000)'));
  assert.ok(reportText.includes('社1(1单/+12,000)'));
  assert.ok(reportText.includes('社2(-15,000)'));

  // 同一周重复触发应幂等返回 null
  assert.equal(vm.runInContext('settleWeeklyReport', ctx)(now + 60000), null);

  // 后续再插入一条普通动态，GET /api/feed 依然将 48h 内的周报置顶到第 0 条
  db.run("INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt) VALUES ('f_later', 'BIG_TICKET', ?, '社0', NULL, NULL, '后来的一条动态', ?)",
    a.player.id, now + 5000);
  const feedRes = await request('feed', a.token);
  assert.equal(feedRes.list[0].type, 'WEEKLY_REPORT');
  assert.equal(feedRes.list[0].pinned, true);
  assert.equal(feedRes.list[1].id, 'f_later');
  assert.equal(feedRes.list[1].pinned, false);
});

test('版本更新公告：首次上线提示、已读后不再弹出、发新版自动复用再弹出', async t => {
  const { request, players: [a, b], db } = await game(t);

  // 首次查询：应返回最新公告且 shouldShow = true
  const first = await request('announcement', a.token);
  assert.equal(first.shouldShow, true);
  assert.equal(first.seenVersion, '');
  assert.ok(first.latest && first.latest.version);
  assert.ok(first.latest.sections.length >= 1);
  assert.ok(Array.isArray(first.history) && first.history.length >= 1);

  // 非法版本号被拒绝
  await request('announcement/seen', a.token, { version: '99.99.99' }, 400);

  // 标记已读后，再次查询 shouldShow = false（且不影响其他玩家 B）
  const toAck = [first.latest.version, ...(first.featured ? [first.featured.version] : [])];
  const ack = await request('announcement/seen', a.token, { versions: toAck });
  assert.equal(ack.seenVersion, first.latest.version);
  const secondA = await request('announcement', a.token);
  assert.equal(secondA.latestShouldShow, false);
  assert.equal(secondA.shouldShow, false);
  assert.equal(secondA.seenVersion, first.latest.version);

  const firstB = await request('announcement', b.token);
  assert.equal(firstB.shouldShow, true);

  // 模拟玩家历史上只读过旧版 2.9.0 -> 当前最新版应重新弹出
  db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'releaseSeen:' + a.player.id, '2.9.0');
  const upgradedA = await request('announcement', a.token);
  assert.equal(upgradedA.shouldShow, true);
  assert.equal(upgradedA.seenVersion, '2.9.0');

  // 同一版本号只改了文案再发一次（revision > 1）：读过旧文案的人要重新看到一次
  const latest = first.latest;
  if ((latest.revision ?? 1) > 1) {
    db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'releaseSeen:' + a.player.id, latest.version);
    const revisedA = await request('announcement', a.token);
    assert.equal(revisedA.shouldShow, true);
    assert.equal(revisedA.seenVersion, latest.version);

    // 读过最新修订版后不再弹
    await request('announcement/seen', a.token, { version: latest.version });
    const afterRevised = await request('announcement', a.token);
    assert.equal(afterRevised.shouldShow, false);
  }
});

test('北京时间（UTC+8）切日/切周与黄金商圈 08:00 刷新及全员轮庄防连任', async t => {
  const viewsHelper = require('../runtime/server/vehicle-views');
  // 2026-12-10 15:59:59 UTC = 北京时间 2026-12-10 23:59:59
  assert.equal(viewsHelper.localDayKey(Date.UTC(2026, 11, 10, 15, 59, 59)), '2026-12-10');
  // 2026-12-10 16:00:00 UTC = 北京时间 2026-12-11 00:00:00（跨日！）
  assert.equal(viewsHelper.localDayKey(Date.UTC(2026, 11, 10, 16, 0, 0)), '2026-12-11');
  assert.equal(viewsHelper.beijingDayStartMs(Date.UTC(2026, 11, 10, 16, 30, 0)), Date.UTC(2026, 11, 10, 16, 0, 0));
  // 2026-12-13 16:00:00 UTC = 北京时间 2026-12-14（周一）00:00:00（跨周！）
  assert.equal(viewsHelper.localWeekKey(Date.UTC(2026, 11, 13, 15, 59, 59)), '2026-12-07');
  assert.equal(viewsHelper.localWeekKey(Date.UTC(2026, 11, 13, 16, 0, 0)), '2026-12-14');

  const { request, players, adminToken, ctx } = await game(t);
  // 再补 2 位活跃玩家，总共 6 位玩家（每轮 3 天刚好全员轮完一次）
  const { codes } = await request('admin/invites', adminToken, { count: 2 });
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, username: '轮' + i, pin: '1234' }));
  }
  const views = vm.runInContext('views', ctx);

  // 北京时间 07:59:59 仍属前一天商圈，08:00:00（即 UTC 00:00:00）切到当天商圈
  assert.equal(views.hotspotDayKey(Date.UTC(2026, 11, 10, 23, 59, 59)), '2026-12-10');
  assert.equal(views.hotspotDayKey(Date.UTC(2026, 11, 11, 0, 0, 0)), '2026-12-11');

  // 连续模拟 12 天（每天北京时间 08:05 刷新）：任意相邻两天零连任，且每 3 天完整轮完 6 位活跃玩家！
  let prevIds = new Set();
  for (let cycle = 0; cycle < 4; cycle++) {
    const cycleSeen = new Set();
    for (let dayOffset = 0; dayOffset < 3; dayOffset++) {
      const dayNum = cycle * 3 + dayOffset;
      // 2026-12-12 00:05 UTC = 北京时间 08:05
      const ts = Date.UTC(2026, 11, 12 + dayNum, 0, 5, 0);
      const picked = views.getDailyHotspots(ts);
      assert.equal(picked.length, 2);
      const todayIds = picked.map(h => h.id);
      assert.notEqual(todayIds[0], todayIds[1]);
      for (const id of todayIds) {
        assert.equal(prevIds.has(id), false, `第 ${dayNum + 1} 天出现连任: ${id}`);
        cycleSeen.add(id);
      }
      prevIds = new Set(todayIds);
    }
    assert.equal(cycleSeen.size, 6, `第 ${cycle + 1} 轮未完整轮完全部 6 位玩家`);
  }
});
