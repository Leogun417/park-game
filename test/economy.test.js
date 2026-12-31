'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const economy = require('../runtime/shared/economy');
const reportPool = require('../runtime/shared/report-pool');

test('激进车后置曲线：4h 零风险短循环不再反超稳健/均衡 8h 满产', () => {
  // 25 万同价对照车：S=29600, B=31000, A=46500
  const s8 = 29600, b8 = 31000, a8 = 46500;
  assert.ok(economy.parkingIncomeAt(a8, 10000, 180, 'A') < economy.parkingIncomeAt(s8, 10000, 180, 'S'));
  assert.ok(economy.parkingIncomeAt(a8, 10000, 240, 'A') < economy.parkingIncomeAt(b8, 10000, 240, 'B'));
  assert.ok(economy.parkingIncomeAt(a8, 10000, 240, 'A') * 2 < s8);
  assert.ok(economy.parkingIncomeAt(a8, 10000, 245, 'A') > economy.parkingIncomeAt(b8, 10000, 245, 'B'));
  assert.equal(economy.parkingIncomeAt(a8, 10000, 480, 'A'), a8);
});

test('举报分红凹化权重与单人 50% 封顶', () => {
  const pool = 20000;
  // 单人独中封顶 50%
  assert.equal(reportPool.poolConcaveShare(pool, reportPool.poolWeight(30000), reportPool.poolWeight(30000)), 10000);
  // 3 人阶梯：首位封顶 50%，严格单调递增
  const ws = [30000, 10000, 5000].map(reportPool.poolWeight);
  const total = ws.reduce((s, w) => s + w, 0);
  const shares = ws.map(w => reportPool.poolConcaveShare(pool, w, total));
  assert.equal(shares[0], 10000);
  assert.ok(shares[0] > shares[1] && shares[1] > shares[2] && shares[2] > 0);
});

test('停车预览与结算共用连续递增收益曲线、车位倍率和整数舍入', async () => {
  const browser = await import('../public/generated/shared/economy.js');
  const boost = economy.parkingBoostBps(economy.slotMultiplier(true, true), 2);
  assert.equal(boost, 14663);
  const minutes = [0, 60, 180, 240, 360, 480, 481];
  for (const api of [economy, browser]) {
    const vals = minutes.map(elapsed => api.parkingIncomeAt(16000, boost, elapsed));
    assert.equal(vals[0], 0);
    assert.equal(vals[5], 23460);
    assert.equal(vals[6], 23460);
    // 严格单调递增，且每小时增量严格凸递增（后小时赚得比前小时多）
    const h0 = api.parkingIncomeAt(16000, boost, 0);
    const h1 = api.parkingIncomeAt(16000, boost, 60);
    const h4 = api.parkingIncomeAt(16000, boost, 240);
    const h5 = api.parkingIncomeAt(16000, boost, 300);
    const h7 = api.parkingIncomeAt(16000, boost, 420);
    const h8 = api.parkingIncomeAt(16000, boost, 480);
    assert.ok(h1 - h0 < h5 - h4 && h5 - h4 < h8 - h7);
    assert.equal(api.parkingIncomeAt(16000, 0, 480), 0);
    const rates = api.incomeCurveRates(16000, boost);
    assert.equal(rates.total, 23460);
    assert.ok(rates.start < rates.mid && rates.mid < rates.end);
    assert.equal(api.parkingHourlyRateAt(16000, boost, 0), rates.start);
    assert.equal(api.parkingHourlyRateAt(16000, boost, 480), 0);
  }
});

test('举报养鱼折算曲线、现场赏金阶梯与大肥鱼贡献权重', () => {
  const q2h = economy.reportQuote(10000, 120 * economy.MINUTE_MS);
  assert.equal(q2h.reportable, false);

  const q3h = economy.reportQuote(10000, 180 * economy.MINUTE_MS);
  assert.equal(q3h.reportable, true);
  assert.equal(q3h.fineRate, 0.45);
  assert.equal(q3h.successRate, 0.40);
  assert.equal(q3h.fine, 4500);
  assert.equal(q3h.instantRewardRate, 0.12);
  assert.equal(q3h.instantReward, 540);
  assert.equal(q3h.creditMultiplier, 0);

  const q4h = economy.reportQuote(10000, 240 * economy.MINUTE_MS);
  assert.ok(Math.abs(q4h.successRate - 0.485919202) < 1e-9);

  const q45h = economy.reportQuote(10000, 270 * economy.MINUTE_MS);
  assert.equal(q45h.fineRate, 0.725);
  assert.ok(Math.abs(q45h.successRate - 0.551571657) < 1e-9);
  assert.equal(q45h.fine, 7250);
  assert.equal(q45h.instantRewardRate, 0.21);
  assert.equal(q45h.instantReward, 1522);

  const q5h = economy.reportQuote(10000, 300 * economy.MINUTE_MS);
  assert.ok(Math.abs(q5h.successRate - 0.626742133) < 1e-9);

  const q6h = economy.reportQuote(10000, 360 * economy.MINUTE_MS);
  assert.equal(q6h.isBigFish, true);
  assert.equal(q6h.fineRate, 1);
  assert.equal(q6h.successRate, 1);
  assert.equal(q6h.fine, 10000);
  assert.equal(q6h.instantRewardRate, 0.35);
  assert.equal(q6h.instantReward, 3500);
  assert.equal(q6h.creditMultiplier, 1.2);
  assert.equal(q6h.poolCredit, 6000);

  const q8h = economy.reportQuote(10000, 480 * economy.MINUTE_MS);
  assert.equal(q8h.successRate, 1);
  assert.equal(q8h.instantRewardRate, 0.45);
  assert.equal(q8h.instantReward, 4500);
  assert.equal(q8h.creditMultiplier, 1.65);
  assert.equal(q8h.poolCredit, 5892);
});

test('罚金跨越保护期、收益封顶时间和超时上限', () => {
  const fineAt = minutes => economy.parkingFine(8640, minutes * economy.MINUTE_MS);
  assert.equal(fineAt(9.5).safeLeftMs, 30000);
  assert.equal(fineAt(10).inSafeWindow, false);
  assert.equal(fineAt(10).amount, 0);
  assert.equal(fineAt(480).amount, 8640);
  assert.equal(fineAt(480).isOvertime, false);
  assert.equal(fineAt(481).isOvertime, true);
  assert.equal(fineAt(720).amount, 11664);
  assert.equal(fineAt(720).refreshInMs, null);
  assert.equal(economy.ticketHostReward(8640, 5), 7344);
  assert.equal(economy.ticketHostReward(8640, 6), 1296);
});

test('图鉴绝对数量阶梯奖励：新增新车永不倒退且自动延展更高档位（封顶 +12%）', () => {
  assert.equal(economy.pokedexBonusForCount(2, 26), 0);
  assert.equal(economy.pokedexBonusForCount(3, 26), 1);
  assert.equal(economy.pokedexBonusForCount(6, 26), 2);
  assert.equal(economy.pokedexBonusForCount(10, 26), 3);
  assert.equal(economy.pokedexBonusForCount(15, 26), 5);
  assert.equal(economy.pokedexBonusForCount(20, 26), 7);
  assert.equal(economy.pokedexBonusForCount(25, 26), 9);

  // 未来车型扩充到 50 款时，已解锁 6 款的玩家加成绝不倒退，且自动延展 31/37/43/49 档位并安全封顶 +12%
  assert.equal(economy.pokedexBonusForCount(6, 50), 2);
  const ext = economy.pokedexMilestones(50);
  assert.deepEqual(ext.map(m => [m.count, m.bonusPct]), [
    [3, 1], [6, 2], [10, 3], [15, 5], [20, 7], [25, 9],
    [31, 10], [37, 11], [43, 12], [49, 12]
  ]);

  const prog = economy.pokedexProgress(7, 26, [3]);
  assert.equal(prog.bonusPct, 2);
  assert.equal(prog.current.title, '街头老炮');
  assert.equal(prog.next.count, 10);
  assert.equal(prog.claimableCount, 1);
  assert.equal(prog.claimableCoins, 15000);
});

test('8h 生存制衡：稳健车 +60m / 低调位 +60m / 5h 雷达门槛与大肥鱼线封顶 7.5h', () => {
  // 1 号旺位 + 均衡/激进车：3h 起、6h 大肥鱼、3h 上雷达
  assert.deepEqual(economy.reportThresholds('B', true), { minMinutes: 180, fullMinutes: 360, radarMinutes: 180, steadyBonus: 0, quietBonus: 0 });
  assert.deepEqual(economy.reportThresholds('A', true), { minMinutes: 180, fullMinutes: 420, radarMinutes: 300, steadyBonus: 0, quietBonus: 0 });
  // 2/3 号低调位 + 均衡/激进车：4h 起、7h 大肥鱼、5h 才上雷达
  assert.deepEqual(economy.reportThresholds('B', false), { minMinutes: 240, fullMinutes: 420, radarMinutes: 300, steadyBonus: 0, quietBonus: 60 });
  // 1 号旺位 + 稳健车：4h 起、7h 大肥鱼
  assert.deepEqual(economy.reportThresholds('S', true), { minMinutes: 240, fullMinutes: 420, radarMinutes: 240, steadyBonus: 60, quietBonus: 0 });
  // 2/3 号低调位 + 稳健车：5h 起、7.5h 大肥鱼封顶（早报窗口 2.5h，仍从 40% 连续涨至接近 80%）
  assert.deepEqual(economy.reportThresholds('S', false), { minMinutes: 300, fullMinutes: 450, radarMinutes: 300, steadyBonus: 60, quietBonus: 60 });

  // 稳健车在低调位：4.5h 不可举报，5h 起步 40%，6.25h 中点约 55.16%，7.5h 大肥鱼 100%
  const q45h = economy.reportQuote(10000, 270 * economy.MINUTE_MS, { style: 'S', isPrime: false });
  assert.equal(q45h.reportable, false);
  const q5h = economy.reportQuote(10000, 300 * economy.MINUTE_MS, { style: 'S', isPrime: false });
  assert.equal(q5h.reportable, true);
  assert.equal(q5h.fineRate, 0.45);
  assert.ok(Math.abs(q5h.successRate - 0.40) < 1e-9);
  const q625h = economy.reportQuote(10000, 375 * economy.MINUTE_MS, { style: 'S', isPrime: false });
  assert.ok(Math.abs(q625h.fineRate - 0.725) < 1e-9);
  assert.ok(Math.abs(q625h.successRate - 0.551571657) < 1e-9);
  const q75h = economy.reportQuote(10000, 450 * economy.MINUTE_MS, { style: 'S', isPrime: false });
  assert.equal(q75h.isBigFish, true);
  assert.equal(q75h.fineRate, 1);
  assert.equal(q75h.successRate, 1);
});

test('三性格专属收益曲线与均衡车 20 分钟落位保护', () => {
  // 同 8h 满产下：前 3h 均衡 = 稳健 > 激进后爆；满 8h 均严格收敛到 100%
  const incB3 = economy.parkingIncomeAt(10000, 10000, 180, 'B');
  const incS3 = economy.parkingIncomeAt(10000, 10000, 180, 'S');
  const incA3 = economy.parkingIncomeAt(10000, 10000, 180, 'A');
  assert.ok(incB3 === incS3 && incS3 > incA3);
  assert.equal(economy.parkingIncomeAt(10000, 10000, 480, 'B'), 10000);
  assert.equal(economy.parkingIncomeAt(10000, 10000, 480, 'S'), 10000);
  assert.equal(economy.parkingIncomeAt(10000, 10000, 480, 'A'), 10000);

  // 末段实时时薪：激进 (1.55x) > 稳健 = 均衡 (1.12x)
  const rA = economy.incomeCurveRates(16000, 10000, 'A');
  const rS = economy.incomeCurveRates(16000, 10000, 'S');
  const rB = economy.incomeCurveRates(16000, 10000, 'B');
  assert.ok(rB.start === rS.start && rS.start > rA.start);
  assert.ok(rA.end > rS.end && rS.end === rB.end);

  // 落位保护期：均衡 20 分钟，稳健/激进 10 分钟
  assert.equal(economy.safeParkMinutes('B'), 20);
  assert.equal(economy.safeParkMinutes('S'), 10);
  assert.equal(economy.safeParkMinutes('A'), 10);
  assert.equal(economy.parkingFine(10000, 15 * economy.MINUTE_MS, 'B').inSafeWindow, true);
  assert.equal(economy.parkingFine(10000, 15 * economy.MINUTE_MS, 'S').inSafeWindow, false);
  assert.equal(economy.parkingFine(10000, 20 * economy.MINUTE_MS, 'B').inSafeWindow, false);
});

test('车辆详情搏一搏收益增长提示：覆盖车主/车位主/举报人三视角与封顶急收态', () => {
  // 1) 车主停 2h，再坚持 20 分钟有正收益增长；满 8h 后转为 urgent 催收菜
  const own2h = economy.holdIncentiveQuote({
    role: 'owner', parkedMs: 120 * economy.MINUTE_MS, inc8h: 38800, fine8h: 23590, boostBps: 11500, style: 'B', isPrime: true
  });
  assert.equal(own2h.urgent, false);
  assert.equal(own2h.waitMinutes, 20);
  assert.ok(own2h.deltaCoins > 0);
  const own8h = economy.holdIncentiveQuote({
    role: 'owner', parkedMs: 480 * economy.MINUTE_MS, inc8h: 38800, fine8h: 23590, boostBps: 11500, style: 'B', isPrime: true
  });
  assert.equal(own8h.urgent, true);

  // 2) 车位主在保护期内提示过保护再养 20m；在 3h 时提示再养 30m 到手显著增长
  const hostSafe = economy.holdIncentiveQuote({
    role: 'host', parkedMs: 5 * economy.MINUTE_MS, inc8h: 38800, fine8h: 23590, boostBps: 10000, style: 'B', isPrime: true
  });
  assert.equal(hostSafe.waitMinutes, 35); // 还差 15m 过 20m 保护 + 再养 20m
  assert.ok(hostSafe.deltaCoins > 0);
  const host3h = economy.holdIncentiveQuote({
    role: 'host', parkedMs: 180 * economy.MINUTE_MS, inc8h: 38800, fine8h: 23590, boostBps: 10000, style: 'B', isPrime: true
  });
  assert.equal(host3h.waitMinutes, 30);
  assert.ok(host3h.deltaCoins > 0 && host3h.growthPct > 0);

  // 3) 举报人在距大肥鱼线 <= 45m 时精准对齐到大肥鱼线（5.5h -> 6h 仅需再养 30m）
  const rep55h = economy.holdIncentiveQuote({
    role: 'reporter', parkedMs: 330 * economy.MINUTE_MS, inc8h: 38800, fine8h: 23590, boostBps: 10000, style: 'B', isPrime: true
  });
  assert.equal(rep55h.waitMinutes, 30);
  assert.ok(rep55h.deltaCoins > 0);
  assert.ok(rep55h.extraTag.includes('100%'));
  // 满 12h 转为 urgent 巅峰催收割
  const rep12h = economy.holdIncentiveQuote({
    role: 'reporter', parkedMs: 720 * economy.MINUTE_MS, inc8h: 38800, fine8h: 23590, boostBps: 10000, style: 'B', isPrime: true
  });
  assert.equal(rep12h.urgent, true);
});

test('收益预告：阶段内逐分钟递减、跨阶段重新计数', async () => {
  const browser = await import('../public/generated/shared/economy.js');
  const ownerBase = { role: 'owner', inc8h: 38800, fine8h: 23590, boostBps: 11500, style: 'B', isPrime: true };
  const hostBase = { role: 'host', inc8h: 38800, fine8h: 23590, boostBps: 10000, style: 'B', isPrime: true };
  const repBase = { role: 'reporter', inc8h: 38800, fine8h: 23590, boostBps: 10000, style: 'B', isPrime: true };
  const w = (api, base, min) => api.holdIncentiveQuote({ ...base, parkedMs: min * economy.MINUTE_MS }).waitMinutes;

  for (const api of [economy, browser]) {
    // 车主 [60,240) 档：120 起步 20，逐分钟 -1，139 到 1，140 进入下一轮重新计数
    assert.equal(w(api, ownerBase, 120), 20);
    assert.equal(w(api, ownerBase, 135), 5);
    assert.equal(w(api, ownerBase, 139), 1);
    assert.equal(w(api, ownerBase, 140), 20);
    for (let m = 121; m <= 139; m++) assert.equal(w(api, ownerBase, m), w(api, ownerBase, m - 1) - 1);
    // 车主 [240,480) 档：240 起步 30，逐分钟递减
    assert.equal(w(api, ownerBase, 240), 30);
    assert.equal(w(api, ownerBase, 241), 29);
    // 满仓前最后一次对齐封顶重置：449→1、450→30（按产品要求保留）
    assert.equal(w(api, ownerBase, 449), 1);
    assert.equal(w(api, ownerBase, 450), 30);
    // 车位主：180 档内递减；435 处对齐封顶重置 16→45（保留）
    assert.equal(w(api, hostBase, 180), 30);
    assert.equal(w(api, hostBase, 185), 25);
    assert.equal(w(api, hostBase, 434), 16);
    assert.equal(w(api, hostBase, 435), 45);
    // 举报人：大肥鱼养成段（180~360）逐分钟递减
    assert.equal(w(api, repBase, 200), 10);
    assert.equal(w(api, repBase, 201), 9);
    // 全域不变量：车主非 urgent 时等待分钟恒在 1..30，绝不出现 0 或负值
    for (let m = 1; m < 480; m++) {
      const q = api.holdIncentiveQuote({ ...ownerBase, parkedMs: m * economy.MINUTE_MS });
      assert.ok(q.waitMinutes >= 1 && q.waitMinutes <= 30, 'owner wait 越界 @' + m + 'min = ' + q.waitMinutes);
    }
  }
});

test('低调位幻影 8 小时的减免在随后 240 分钟线性消退，前后端一致', async () => {
  const browser = await import('../public/generated/shared/economy.js');
  const model = { inc8h: 148200, fine8h: 96790, style: 'B', isPrime: false, boostBps: 10000 };
  for (const api of [economy, browser]) {
    for (const [minutes, expected] of [[479,80605], [480,80951], [481,81231], [600,109743],
      [719,130492], [720,130667], [721,130667]]) {
      const quote = api.enforcementQuote({ ...model, parkedMs: minutes * 60000 });
      assert.equal(quote.report.fine, expected, minutes + ' 分钟');
    }
  }
});

test('全目录逐分钟对照未保护结果，固定车位、光照和保险时免费举报到手保持峰值', () => {
  const { MODELS } = require('../runtime/server/catalog');
  assert.equal(MODELS.length, 36);
  for (let i = 1; i < MODELS.length; i++) {
    assert.ok(MODELS[i].price > MODELS[i - 1].price, '目录按价格严格递增: ' + MODELS[i].id);
  }
  for (const model of MODELS) for (const isPrime of [true, false]) {
    const boostBps = isPrime ? 11500 : 10000;
    const { minMinutes } = economy.reportThresholds(model.style, isPrime);
    for (const [lightMinutes, insured] of [[60,false], [0,false], [60,true], [0,true]]) {
      const first = Math.max(minMinutes, insured ? 360 : 0);
      let peak = 0;
      for (let m = first - 1; m <= 480; m++) {
        const parkedMs = m * 60000;
        const { report } = economy.enforcementQuote({ ...model, isPrime, boostBps, parkedMs, lightMinutes, insured });
        if (m < first) {
          assert.equal(report.reportable, false);
          assert.equal(report.fine, 0);
          continue;
        }
        const income = economy.parkingIncomeAt(model.inc8h, boostBps, m, model.style);
        const raw = economy.parkingFine(model.fine8h, parkedMs, model.style).amount;
        const base = economy.reportQuote(raw, parkedMs, { style: model.style, isPrime }).fine;
        const capped = Math.min(insured ? Math.round(base * 0.4) : base, Math.floor(income * 3 / 5));
        const beforeProtection = lightMinutes ? capped : Math.round(capped * 0.55);
        peak = Math.max(peak, income - beforeProtection);
        assert.equal(report.reportable, true);
        assert.equal(income - report.fine, peak, [model.id, isPrime, lightMinutes, insured, m].join('/'));
      }
    }
  }
});

test('夜间（00:00–08:00）二次函数曲线：成功率开口向上 ≤75%（与激进车闪避独立乘区）、收益开口向上、失败罚款开口向下且高于白天', () => {
  const { MODELS } = require('../runtime/server/catalog');
  const balanced = MODELS.find(m => m.style === 'B');
  const aggressive = MODELS.find(m => m.style === 'A');
  const atHour = h => Date.parse(`2026-01-05T${String(h).padStart(2, '0')}:00:00+08:00`);

  // 白天（08:00 及 23:30）均不受夜间曲线影响
  for (const h of [8, 12, 23]) {
    const p = economy.nightReportProfile(atHour(h));
    assert.equal(p.isNight, false);
    assert.equal(p.successCap, 1);
    assert.equal(p.rewardMultiplier, 1);
    assert.equal(p.failFineMultiplier, 1);
    assert.equal(p.relocateRate, 0);
  }

  // 夜间 00:00–07:00：对称于 04:00，成功率与收益开口向上、失败罚款与免费代驾概率开口向下
  const p0 = economy.nightReportProfile(atHour(0));
  const p2 = economy.nightReportProfile(atHour(2));
  const p4 = economy.nightReportProfile(atHour(4));
  const p6 = economy.nightReportProfile(atHour(6));
  assert.equal(p0.isNight, true);
  assert.equal(p0.successCap, 0.75);
  assert.equal(p4.successCap, 0.40);
  assert.ok(p0.successCap > p2.successCap && p2.successCap > p4.successCap);
  assert.equal(p2.successCap, p6.successCap);
  assert.equal(p0.rewardMultiplier, 0.85);
  assert.equal(p4.rewardMultiplier, 0.55);
  assert.ok(p0.rewardMultiplier > p2.rewardMultiplier && p2.rewardMultiplier > p4.rewardMultiplier);
  assert.equal(p2.rewardMultiplier, p6.rewardMultiplier);
  assert.equal(p0.failFineMultiplier, 1.15);
  assert.equal(p4.failFineMultiplier, 1.75);
  assert.ok(p0.failFineMultiplier < p2.failFineMultiplier && p2.failFineMultiplier < p4.failFineMultiplier);
  assert.equal(p2.failFineMultiplier, p6.failFineMultiplier);
  assert.equal(p0.relocateRate, 0.30);
  assert.equal(p2.relocateRate, 0.75);
  assert.equal(p4.relocateRate, 0.90);
  assert.equal(p2.relocateRate, p6.relocateRate);

  // 激进车闪避与夜间成功率互为独立乘区，且夜间失败罚款严格高于白天
  const dayEarly = economy.enforcementQuote({
    ...balanced, parkedMs: 240 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: economy.nightReportProfile(atHour(12))
  }).report;
  const night0Early = economy.enforcementQuote({
    ...balanced, parkedMs: 240 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: p0
  }).report;
  const night4Early = economy.enforcementQuote({
    ...balanced, parkedMs: 240 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: p4
  }).report;
  assert.ok(night4Early.failureFine > night0Early.failureFine);
  assert.ok(night0Early.failureFine > dayEarly.failureFine);
  assert.ok(night4Early.fine < night0Early.fine && night0Early.fine < dayEarly.fine);

  const aggNight4 = economy.enforcementQuote({
    ...aggressive, parkedMs: 420 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: p4, bountyPrice: 2000
  });
  assert.equal(aggNight4.report.driftRate, 0.25);
  assert.ok(Math.abs(aggNight4.report.successRate - 0.75 * 0.40) < 1e-9);
  assert.ok(Math.abs(aggNight4.report.successRate + aggNight4.report.failureRate + aggNight4.report.driftRate - 1) < 1e-9);
  assert.equal(aggNight4.bounty.nightBlocked, true);
  assert.equal(aggNight4.isNight, true);
  assert.equal(aggNight4.nightRelocateRate, 0.90);
  assert.equal(aggNight4.report.nightRelocateRate, 0.90);

  const aggDay = economy.enforcementQuote({
    ...aggressive, parkedMs: 420 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: economy.nightReportProfile(atHour(12)), bountyPrice: 2000
  });
  assert.equal(aggDay.bounty.nightBlocked, false);
  assert.equal(aggDay.isNight, false);
  assert.equal(aggDay.nightRelocateRate, 0);
  assert.equal(aggDay.report.nightRelocateRate, 0);

  // 稳健/均衡夜间雾夜隐匿：拉平夜间防抓率，且不把缩减的成功率塞进失败罚款
  const steady = { style: 'S', inc8h: 17700, fine8h: 5160 };
  const steadyNight4 = economy.enforcementQuote({
    ...steady, parkedMs: 420 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: p4
  }).report;
  assert.equal(steadyNight4.isNightStealth, true);
  assert.equal(steadyNight4.driftRate, 0.25);
  assert.ok(Math.abs(steadyNight4.successRate - 0.30) < 1e-9);
  assert.ok(Math.abs(steadyNight4.failureRate - 0.45) < 1e-9);

  const balancedNight4 = economy.enforcementQuote({
    ...balanced, parkedMs: 360 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: p4
  }).report;
  assert.equal(balancedNight4.isNightStealth, true);
  assert.equal(balancedNight4.driftRate, 0.15);
  assert.ok(Math.abs(balancedNight4.successRate - 0.34) < 1e-9);
  assert.ok(Math.abs(balancedNight4.failureRate - 0.51) < 1e-9);

  // 白天不触发雾夜隐匿，且单次停放触发过一次后不再触发
  const steadyDay = economy.enforcementQuote({
    ...steady, parkedMs: 420 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: economy.nightReportProfile(atHour(12))
  }).report;
  assert.equal(steadyDay.isNightStealth, false);
  assert.equal(steadyDay.driftRate, 0);

  const steadyNight4Used = economy.enforcementQuote({
    ...steady, parkedMs: 420 * economy.MINUTE_MS, boostBps: 10000, isPrime: true,
    reporterIndex: 100000, nightProfile: p4, driftUsed: true
  }).report;
  assert.equal(steadyNight4Used.isNightStealth, false);
  assert.equal(steadyNight4Used.driftRate, 0);
});

test('稳健/均衡夜间巡航补贴按夜间有效分钟占比计算，20:00 与 04:00 对称，公共车场不发且体验车折半', () => {
  const atHour = (h, m = 0) => Date.parse(`2026-12-28T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+08:00`);
  const H = 60 * economy.MINUTE_MS;

  // 纯夜 00:00–08:00：S +24%、B +26%、A 0%
  const sFull = economy.nightCruiseBonusAmount({ style: 'S', income: 50000, parkedAt: atHour(0), exitTime: atHour(0) + 8 * H });
  const bFull = economy.nightCruiseBonusAmount({ style: 'B', income: 50000, parkedAt: atHour(0), exitTime: atHour(0) + 8 * H });
  const aFull = economy.nightCruiseBonusAmount({ style: 'A', income: 50000, parkedAt: atHour(0), exitTime: atHour(0) + 8 * H });
  assert.equal(sFull.nightMinutes, 480);
  assert.equal(sFull.amount, 12000);
  assert.equal(bFull.amount, 13000);
  assert.equal(aFull.amount, 0);

  // 20:00–04:00 与 04:00–12:00 同样 4h 落入夜间，补贴精确对称
  const evening = economy.nightCruiseBonusAmount({ style: 'S', income: 50000, parkedAt: atHour(20), exitTime: atHour(20) + 8 * H });
  const dawn = economy.nightCruiseBonusAmount({ style: 'S', income: 50000, parkedAt: atHour(4), exitTime: atHour(4) + 8 * H });
  assert.equal(evening.nightMinutes, 240);
  assert.equal(dawn.nightMinutes, 240);
  assert.equal(evening.amount, 6000);
  assert.equal(dawn.amount, 6000);

  // 超时停满 10h（00:00–10:00）：有效分钟封顶 480m，不按 10h 稀释夜间占比
  const overtime = economy.nightCruiseBonusAmount({ style: 'S', income: 50000, parkedAt: atHour(0), exitTime: atHour(0) + 10 * H });
  assert.equal(overtime.effectiveMinutes, 480);
  assert.equal(overtime.nightMinutes, 480);
  assert.equal(overtime.amount, 12000);

  // 公共车场不发放、限定/体验车折半、夜间不足 60m 不发放
  const pub = economy.nightCruiseBonusAmount({ style: 'S', income: 50000, parkedAt: atHour(0), exitTime: atHour(0) + 8 * H, isPublic: true });
  const temp = economy.nightCruiseBonusAmount({ style: 'S', income: 50000, parkedAt: atHour(0), exitTime: atHour(0) + 8 * H, isTempOrSpecial: true });
  const short = economy.nightCruiseBonusAmount({ style: 'S', income: 5000, parkedAt: atHour(0), exitTime: atHour(0) + 59 * economy.MINUTE_MS });
  assert.equal(pub.amount, 0);
  assert.equal(temp.amount, 6000);
  assert.equal(short.amount, 0);
});

test('举报期望差 PRD 平滑与提神冰美式上限计算', () => {
  // 零偏移保持标称成功率不变
  const neutral = economy.applyReportPrd(0.60, 0, 0);
  assert.equal(neutral.active, true);
  assert.ok(Math.abs(neutral.successRate - 0.60) < 1e-9);
  assert.ok(Math.abs(neutral.failureRate - 0.40) < 1e-9);

  // 白天大肥鱼（failureRate = 0）不启用 PRD，也不改写甩尾率
  const bigDay = economy.applyReportPrd(0.75, 0.25, 2000);
  assert.equal(bigDay.active, false);
  assert.equal(bigDay.successRate, 0.75);
  assert.equal(bigDay.failureRate, 0);
  const bigNoDrift = economy.applyReportPrd(1, 0, -2000);
  assert.equal(bigNoDrift.active, false);
  assert.equal(bigNoDrift.successRate, 1);
  assert.equal(bigNoDrift.failureRate, 0);

  // 60% 连败：0 -> +1500 -> +2000(封顶)，三次连续失败概率 0.40 * 0.25 * 0.20 = 2.0%
  const luck1 = economy.nextReportLuckBps(0, 0.60, false);
  assert.equal(luck1, 1500);
  const prdAfter1 = economy.applyReportPrd(0.60, 0, luck1);
  assert.ok(Math.abs(prdAfter1.successRate - 0.75) < 1e-9);
  const luck2 = economy.nextReportLuckBps(luck1, 0.60, false);
  assert.equal(luck2, 2000);
  const prdAfter2 = economy.applyReportPrd(0.60, 0, luck2);
  assert.ok(Math.abs(prdAfter2.successRate - 0.80) < 1e-9);
  assert.ok(Math.abs((1 - 0.60) * prdAfter1.failureRate * prdAfter2.failureRate - 0.02) < 1e-9);

  // 30% 成功：0 -> -1750，下次 30% 压至 12.5%
  const winLuck1 = economy.nextReportLuckBps(0, 0.30, true);
  assert.equal(winLuck1, -1750);
  const damped = economy.applyReportPrd(0.30, 0, winLuck1);
  assert.ok(Math.abs(damped.successRate - 0.125) < 1e-9);

  // 免责券失败不涨运气值，防零成本垫刀
  assert.equal(economy.nextReportLuckBps(500, 0.60, false, { waived: true }), 500);

  // 上下限封顶：[-2000, +2000] bps 与条件概率 [0.08, 0.92]
  assert.equal(economy.nextReportLuckBps(1900, 0.80, false), 2000);
  assert.equal(economy.nextReportLuckBps(-1900, 0.20, true), -2000);
  const lowClamped = economy.applyReportPrd(0.15, 0, -2000);
  assert.ok(Math.abs(lowClamped.adjustedCond - 0.08) < 1e-9);
  const highClamped = economy.applyReportPrd(0.85, 0, 2000);
  assert.ok(Math.abs(highClamped.adjustedCond - 0.92) < 1e-9);

  // 提神冰美式：+10% 且受 min(85%, (1 - driftRate) * nightSuccessCap) 封顶
  assert.ok(Math.abs(economy.coffeeReportSuccessRate(0.50, 0, 1) - 0.60) < 1e-9);
  assert.ok(Math.abs(economy.coffeeReportSuccessRate(0.80, 0, 1) - 0.85) < 1e-9);
  assert.ok(Math.abs(economy.coffeeReportSuccessRate(0.45, 0.25, 0.60) - 0.45) < 1e-9);
});
