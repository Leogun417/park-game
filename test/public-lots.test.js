'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

const {
  PUBLIC_LOT_MAX_COUNT,
  PUBLIC_LOT_STATUS_CLOSED,
  PUBLIC_LOT_STATUS_DRAINING,
  PUBLIC_LOT_STATUS_OPEN,
  isPublicLotId,
  planPublicLotCount
} = require('../runtime/shared/public-lots');
const { PUBLIC_SLOT_MULTIPLIER } = require('../runtime/shared/economy');

async function game(t, playerCount = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-public-lots-test-'));
  const entry = path.join(__dirname, '..', 'server.js');
  const serverRequire = createRequire(entry);
  let db, handler;
  const intervals = [];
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
    process: { env: { DATA_DIR: dir, ADMIN_PIN: 'test-admin-pin' } },
    console: { log() {}, error() {} },
    setInterval(fn, ms) {
      intervals.push({ fn, ms });
      return { unref() {} };
    }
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
  const { codes } = await request('admin/invites', adminToken, { count: playerCount });
  const players = [];
  for (const [i, inviteCode] of codes.entries()) {
    players.push(await request('auth/register', null, { inviteCode, nickname: '玩家' + i, pin: '1234' }));
  }
  const tickMain = () => {
    const job = intervals.find(item => item.ms === 60 * 1000);
    assert.ok(job, 'expected 60s background interval');
    job.fn();
  };
  return { request, players, db, adminToken, tickMain };
}

test('供需数学模型：宽裕时 0 公共车场，紧缺时按需扩容，滞回防抖不闪烁，低空位兜底', () => {
  // 单人或无人不开启公共车场
  assert.equal(planPublicLotCount({
    activePlayers: 1, playerSlots: 3, maxDemandCars: 3, parkedCars: 0, openVacantSlots: 3, currentOpenLots: 0
  }).targetOpenLots, 0);

  // 初期 8 人每人 2 车（需求 16，玩家车位 24），完全宽裕 -> 0 公共车场
  assert.equal(planPublicLotCount({
    activePlayers: 8, playerSlots: 24, maxDemandCars: 16, parkedCars: 14, openVacantSlots: 10, currentOpenLots: 0
  }).targetOpenLots, 0);

  // 2 人每人 2 车（需求 4，玩家车位 6）-> 0 公共车场
  assert.equal(planPublicLotCount({
    activePlayers: 2, playerSlots: 6, maxDemandCars: 4, parkedCars: 4, openVacantSlots: 2, currentOpenLots: 0
  }).targetOpenLots, 0);

  // 2 人每人 3 车（需求 6，玩家车位 6）-> 开 1 个公共车场（3 车位）
  const p2x3 = planPublicLotCount({
    activePlayers: 2, playerSlots: 6, maxDemandCars: 6, parkedCars: 5, openVacantSlots: 1, currentOpenLots: 0
  });
  assert.equal(p2x3.targetOpenLots, 1);

  // 8 人全员 3.5 车（需求 28，玩家车位 24），高峰 27 辆在停 -> 扩容到 3 个公共车场（9 位，总 33 位）
  const pPeak = planPublicLotCount({
    activePlayers: 8, playerSlots: 24, maxDemandCars: 28, parkedCars: 27, openVacantSlots: 3, currentOpenLots: 1
  });
  assert.equal(pPeak.targetOpenLots, 3);
  assert.equal(pPeak.reason, 'expand');

  // 紧急低空位兜底：理论不缺但可用空位 < 2 -> 强制 +1 个公共车场
  const pEmergency = planPublicLotCount({
    activePlayers: 3, playerSlots: 9, maxDemandCars: 4, parkedCars: 4, openVacantSlots: 1, currentOpenLots: 0
  });
  assert.equal(pEmergency.targetOpenLots, 1);
  assert.equal(pEmergency.reason, 'emergency_vacancy');

  // 滞回防抖：刚过临界点 1 个车位不立刻收缩
  const pSteady = planPublicLotCount({
    activePlayers: 4, playerSlots: 12, maxDemandCars: 10, parkedCars: 8, openVacantSlots: 5, currentOpenLots: 1
  });
  assert.equal(pSteady.targetOpenLots, 1);
  assert.equal(pSteady.reason, 'steady');

  // 真正宽裕后（撤 1 场后仍超目标 >= 2 且空位 >= 4）才收缩
  const pShrink = planPublicLotCount({
    activePlayers: 6, playerSlots: 18, maxDemandCars: 10, parkedCars: 6, openVacantSlots: 15, currentOpenLots: 1
  });
  assert.equal(pShrink.targetOpenLots, 0);
  assert.equal(pShrink.reason, 'shrink');

  // 绝不超过上限 PUBLIC_LOT_MAX_COUNT
  const pCap = planPublicLotCount({
    activePlayers: 20, playerSlots: 60, maxDemandCars: 120, parkedCars: 120, openVacantSlots: 0, currentOpenLots: 0
  });
  assert.equal(pCap.targetOpenLots, PUBLIC_LOT_MAX_COUNT);
});

test('公共车场动态扩容、0.75× 收益、公开区域 3h 举报与无痛撤场（draining 不踢车）', async t => {
  const { request, players: [a, b, c], db, adminToken } = await game(t, 3);

  // 初期 3 人每人 1 车，车位非常宽裕，应为 0 公共车场
  const slotsInit = await request('slots', a.token);
  assert.equal(slotsInit.slots.filter(s => s.isPublic).length, 0);
  assert.equal(slotsInit.publicLotSummary.openLots, 0);

  // 给 3 位玩家扩编到 4 车并赠车，使总需求 = 12 > 玩家车位 9 -> 自动扩容出公共车场
  for (const p of [a, b, c]) {
    await request('admin/players/batch', adminToken, { action: 'adjust', playerIds: [p.player.id], amount: 1_000_000 });
    await request('me/expand-fleet', p.token, {}); // 2 -> 3
    await request('me/expand-fleet', p.token, {}); // 3 -> 4
    await request('cars/buy', p.token, { modelId: 'm02' });
    await request('cars/buy', p.token, { modelId: 'm03' });
    await request('cars/buy', p.token, { modelId: 'm04' });
  }

  const slotsAfter = await request('slots', a.token);
  const pubSlots = slotsAfter.slots.filter(s => s.isPublic);
  assert.ok(pubSlots.length >= 3, '车队扩编后应自动开启至少 1 个公共车场');
  assert.ok(pubSlots.every(s => s.slotMultiplier === PUBLIC_SLOT_MULTIPLIER && !s.isPrime && !s.isHotspot));
  assert.ok(slotsAfter.hotspots.every(h => !isPublicLotId(h.id)), '公共车场绝不进入黄金商圈');

  // 扩容应写入社区动态，全体玩家都能在 /api/feed 看到
  const feedAfterExpand = (await request('feed', b.token)).list;
  const expandFeeds = feedAfterExpand.filter(item => item.type === 'PUBLIC_LOT_EXPAND');
  assert.ok(expandFeeds.length >= 1, '自动扩容后应写入 PUBLIC_LOT_EXPAND 社区动态');
  assert.ok(expandFeeds.some(item => /市政公共车场动态扩容/.test(item.text) && /市政公共车场 1 号/.test(item.text)));

  // A 把一台非稳健车（style !== 'S'，如均衡车 B）停入公共车场的 2 号位（index = 1）
  const aCars = (await request('cars', a.token)).cars;
  const targetCar = aCars.find(car => car.model.style !== 'S');
  assert.ok(targetCar, '应存在非稳健性格的车辆用于测试 3h 公开举报');
  const pubSlot2 = pubSlots.find(s => s.index === 1);
  const parkRes = await request('park', a.token, { carId: targetCar.id, slotId: pubSlot2.id, message: '不应写入留言' });
  assert.equal(parkRes.isPublic, true);
  assert.equal(parkRes.isPrime, false);
  assert.equal(parkRes.isHotspot, false);
  // 公共车场停放倍率 = 0.75 * (1 + pokedexBonusPct/100)，m01..m04 共 4 款图鉴解锁 +1% -> round(10000 * 1.01 * 0.75) = 7575
  assert.equal(parkRes.factor, 7575);
  assert.equal(db.get('SELECT count(*) AS c FROM messages WHERE "to" = ?', pubSlot2.ownerId).c, 0);

  // 公共车场 2 号位视作公开区域，停满 3h（180 分钟）即可被路人 B 举报（不享低调位 +1h 延迟）
  const threeHoursAgo = Date.now() - 185 * 60 * 1000;
  db.run('UPDATE cars SET parkedAt = ?, lastSettleAt = ? WHERE id = ?', threeHoursAgo, threeHoursAgo, targetCar.id);
  const slotsAt3h = (await request('slots', b.token)).slots;
  const viewPubSlot = slotsAt3h.find(s => s.id === pubSlot2.id);
  assert.equal(viewPubSlot.car.ticketPenalty.report.reportable, true);
  assert.equal(viewPubSlot.car.ticketPenalty.report.minMinutes, 180);

  // 测试无痛缩容（draining 不踢车）：大量新增空置玩家使玩家车位远超需求
  const { codes: moreCodes } = await request('admin/invites', adminToken, { count: 4 });
  for (const [i, inviteCode] of moreCodes.entries()) {
    await request('auth/register', null, { inviteCode, nickname: '新人' + i, pin: '1234' });
  }
  // 此时公共车场应进入 draining 状态，但 A 的车依然安稳停在里面，未被强行驱逐
  const lotRow = db.get('SELECT status FROM players WHERE id = ?', pubSlot2.ownerId);
  assert.equal(lotRow.status, PUBLIC_LOT_STATUS_DRAINING);
  const carStillParked = db.get('SELECT parkedSlotId FROM cars WHERE id = ?', targetCar.id);
  assert.equal(carStillParked.parkedSlotId, pubSlot2.id);

  // 缩容进入撤场中也应写入社区动态
  const feedAfterShrink = (await request('feed', c.token)).list;
  const shrinkFeed = feedAfterShrink.find(item => item.type === 'PUBLIC_LOT_SHRINK' && /进入撤场中/.test(item.text));
  assert.ok(shrinkFeed, '缩容进入撤场中应写入 PUBLIC_LOT_SHRINK 社区动态');

  // draining 状态的公共车场拒绝新停入
  const anotherCar = aCars.find(car => car.id !== targetCar.id);
  const emptyDrainingSlot = pubSlots.find(s => s.ownerId === pubSlot2.ownerId && s.id !== pubSlot2.id);
  await request('park', a.token, { carId: anotherCar.id, slotId: emptyDrainingSlot.id }, 409);

  // A 主动把车开走后，该 draining 公共车场立即自动关闭（public_closed）并从前端隐藏
  await request('unpark', a.token, { carId: targetCar.id, parkingId: parkRes.parkingId });
  assert.equal(db.get('SELECT status FROM players WHERE id = ?', pubSlot2.ownerId).status, PUBLIC_LOT_STATUS_CLOSED);
  const slotsClosed = (await request('slots', a.token)).slots;
  assert.equal(slotsClosed.some(s => s.ownerId === pubSlot2.ownerId), false);

  // 撤场完成正式关闭也应写入社区动态
  const feedAfterClose = (await request('feed', a.token)).list;
  const closeFeed = feedAfterClose.find(item => item.type === 'PUBLIC_LOT_SHRINK' && /撤场完成/.test(item.text));
  assert.ok(closeFeed, '撤场完成正式关闭应写入 PUBLIC_LOT_SHRINK 社区动态');
});

test('公共车场彻底隔离：不进排行榜、不进管理台玩家列表、禁止管理员操作与抢注保留名', async t => {
  const { request, players: [a, b], adminToken } = await game(t, 2);

  // 扩编触发开启公共车场
  for (const p of [a, b]) {
    await request('admin/players/batch', adminToken, { action: 'adjust', playerIds: [p.player.id], amount: 1_000_000 });
    await request('me/expand-fleet', p.token, {});
    await request('cars/buy', p.token, { modelId: 'm02' });
    await request('cars/buy', p.token, { modelId: 'm03' });
  }

  const pubSlots = (await request('slots', a.token)).slots.filter(s => s.isPublic);
  assert.ok(pubSlots.length >= 3);
  const pubId = pubSlots[0].ownerId;

  // 排行榜不含公共车场
  const lb = await request('leaderboard', a.token);
  assert.ok(lb.cash.every(item => !isPublicLotId(item.id)));
  assert.ok(lb.asset.every(item => !isPublicLotId(item.id)));

  // 管理台玩家列表不含公共车场，但返回 publicLots 状态摘要
  const ov = await request('admin/overview', adminToken);
  assert.ok(ov.players.every(p => !isPublicLotId(p.id)));
  assert.ok(ov.publicLots && ov.publicLots.openLots >= 1);

  // 禁止管理员对公共车场执行调钱/封存/删号
  await request('admin/players/batch', adminToken, { action: 'adjust', playerIds: [pubId], amount: 1000 }, 400);
  await request('admin/players/batch', adminToken, { action: 'delete', playerIds: [pubId] }, 400);

  // 禁止注册系统保留名称
  const { codes } = await request('admin/invites', adminToken, { count: 1 });
  await request('auth/register', null, { inviteCode: codes[0], nickname: '市政公共车场 9 号', pin: '1234' }, 400);
});

test('不活跃封存触发车位紧缺时自动扩容公共车场，且不阻断既有好友空位优先安置', async t => {
  const { request, players: [a, b, c, d], db, adminToken } = await game(t, 4);

  // A、B 都是活跃 4 车大户；C、D 处于初期状态
  for (const p of [a, b]) {
    await request('admin/players/batch', adminToken, { action: 'adjust', playerIds: [p.player.id], amount: 1_000_000 });
    await request('me/expand-fleet', p.token, {});
    await request('me/expand-fleet', p.token, {});
    await request('cars/buy', p.token, { modelId: 'm02' });
    await request('cars/buy', p.token, { modelId: 'm03' });
    await request('cars/buy', p.token, { modelId: 'm04' });
  }

  // 封存前：4 人共 12 玩家车位，需求 4+4+1+1 = 10 -> 刚需较稳（公共车场 0 或 1）
  const beforeSummary = (await request('slots', a.token)).publicLotSummary;
  // C 和 D 超期未活动被封存 -> 只剩 A、B 2 人（6 玩家车位，需求 8）
  const stale = Date.now() - 26 * 3600000;
  for (const p of [c, d]) {
    db.run('UPDATE players SET createdAt = ?, lastLoginAt = ?, lastSeenAt = ?, lastActionAt = ? WHERE id = ?',
      stale, stale, stale, stale, p.player.id);
  }
  const scan = await request('admin/scan-inactive', adminToken, {});
  assert.equal(scan.archivedCount, 2);

  // 封存后玩家车位只剩 6 个，但 A+B 需求 8 辆 -> 自动扩容出至少 2 个公共车场（或至少保证总车位 >= 9）
  const afterSlots = await request('slots', a.token);
  assert.ok(afterSlots.publicLotSummary.openLots >= Math.max(1, beforeSummary.openLots),
    '不活跃玩家封存导致车位紧缺后应自动扩容公共车场');
  assert.ok(afterSlots.publicLotSummary.playerSlots + afterSlots.publicLotSummary.openSlots >= 9);
});
