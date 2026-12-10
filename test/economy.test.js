'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const economy = require('../runtime/shared/economy');

test('停车预览与结算共用分段收益、车位倍率和整数舍入', async () => {
  const browser = await import('../public/generated/shared/economy.js');
  const boost = economy.parkingBoostBps(economy.slotMultiplier(true, true), 2);
  assert.equal(boost, 14663);
  const minutes = [0, 239, 240, 241, 479, 480, 481];
  const expected = [0, 10513, 10557, 10610, 23406, 23460, 23460];
  for (const api of [economy, browser]) {
    assert.deepEqual(minutes.map(elapsed => api.parkingIncomeAt(16000, boost, elapsed)), expected);
    assert.equal(api.parkingIncomeAt(16000, 0, 480), 0);
    assert.equal(api.incomePhaseRates(16000, boost).total, expected.at(-1));
  }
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
  assert.deepEqual([5, 6].map(count => economy.ticketHostReward(8640, count)), [7344, 1296]);
});
