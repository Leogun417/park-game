'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

test('旧车位快照被丢弃，并补拉离场后的状态', async t => {
  const { createGameSync } = await import('../public/generated/game-sync.js');
  const stale = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const updated = [];
  let reads = 0;
  const sync = createGameSync({
    getToken: () => 'player-session',
    readAll: () => ++reads === 1 ? stale.promise : Promise.resolve({ ledger: {}, lots: { slots: [] } }),
    onFull(snapshot) {
      updated.push(snapshot.lots.slots);
      fresh.resolve();
    },
    onError: error => fresh.reject(error)
  });
  t.after(() => sync.stop());

  const pending = sync.loadAll();
  sync.invalidateLots();
  stale.resolve({ ledger: {}, lots: { slots: [{ car: { id: 'departed' } }] } });
  await pending;
  assert.deepEqual(updated, []);
  await fresh.promise;
  assert.deepEqual(updated, [[]]);
  assert.equal(reads, 2);
});

test('退出后返回的旧会话数据不会覆盖新会话', async t => {
  const { createGameSync } = await import('../public/generated/game-sync.js');
  const original = Promise.withResolvers();
  const updated = [];
  let token = 'old-session';
  const sync = createGameSync({
    getToken: () => token,
    readAll: () => token === 'old-session' ? original.promise : Promise.resolve({ ledger: {}, player: 'new' }),
    onFull: snapshot => updated.push(snapshot.player)
  });
  t.after(() => sync.stop());

  const pending = sync.loadAll();
  token = '';
  sync.stop();
  token = 'new-session';
  await sync.loadAll();
  original.resolve({ ledger: {}, player: 'old' });
  await pending;
  assert.deepEqual(updated, ['new']);
});
