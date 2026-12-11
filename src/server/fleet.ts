import type { GameServices, Request, Response } from './service-types';

export function createFleet(services: Pick<GameServices,
  'BASE_RATE' | 'FLEET_EXPANSIONS' | 'LEDGER_MAX_ROWS' | 'MAX_ACTIVE_CARS_LIMIT' | 'MAX_PER_MODEL'
  | 'MODELS' | 'SELL_REFUND_RATE' | 'SLOT3_PRICE' | 'SLOT_PER_PLAYER' | 'carView' | 'carsWithContext' | 'db'
  | 'fail' | 'modelOf' | 'nextFleetExpansion' | 'ok' | 'purgeExpiredCars' | 'pushFeed' | 'pushLedger'
  | 'readBody' | 'requireUser' | 'sendSse' | 'trimHistory' | 'uid'
>) {
  const {
    BASE_RATE, FLEET_EXPANSIONS, LEDGER_MAX_ROWS, MAX_ACTIVE_CARS_LIMIT, MAX_PER_MODEL, MODELS,
    SELL_REFUND_RATE, SLOT3_PRICE, SLOT_PER_PLAYER, carView, carsWithContext, db, fail, modelOf,
    nextFleetExpansion, ok, purgeExpiredCars, pushFeed, pushLedger, readBody, requireUser, sendSse,
    trimHistory, uid
  } = services;

  function parseUnlocked(raw: unknown) {
    return [...new Set(String(raw || '').split(',').filter(Boolean))];
  }

  function unlockModel(playerId: string, modelId: string) {
    if (!modelId) return;
    const row = db.get('SELECT unlockedModels FROM players WHERE id = ?', playerId);
    if (!row) return;
    const list = parseUnlocked(row.unlockedModels);
    if (!list.includes(modelId)) {
      list.push(modelId);
      db.run('UPDATE players SET unlockedModels = ? WHERE id = ?', list.join(','), playerId);
    }
  }

  function createCar(playerId: string, modelId: string, time: number, expiresAt = 0) {
    const exp = expiresAt > 0 ? Math.trunc(expiresAt) : 0;
    db.run('INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?)',
      uid('car'), playerId, modelId, time, exp);
    if (!exp) unlockModel(playerId, modelId);
  }

  function countCars(playerId: string, modelId: string) {
    return db.get('SELECT count(*) AS count FROM cars WHERE playerId = ? AND modelId = ?', playerId, modelId).count;
  }

  function createStarter(playerId: string, time: number) {
    createCar(playerId, MODELS[0].id, time);
    for (let index = 0; index < SLOT_PER_PLAYER; index++) {
      db.run('INSERT INTO slots (id, playerId, "index") VALUES (?, ?, ?)', uid('slot'), playerId, index);
    }
  }

  function meExpandFleet(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const curCap = player.maxActiveCars || 2;
    const exp = nextFleetExpansion(curCap);
    if (!exp) {
      return fail(res, 400, '已解锁最高同时出车上限（' + MAX_ACTIVE_CARS_LIMIT + ' 辆）');
    }
    if (player.coins < exp.price) {
      return fail(res, 400, '金币不足，解锁第 ' + exp.next + ' 辆同时出车名额需要 ' + exp.price.toLocaleString('zh-CN') + ' 金币');
    }
    const time = Date.now();
    const coins = player.coins - exp.price;
    db.transaction(() => {
      db.run('UPDATE players SET coins = ?, maxActiveCars = ? WHERE id = ?', coins, exp.next, player.id);
      pushLedger(player.id, 'EXPAND_FLEET', -exp.price, 'active-' + exp.next, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('EXPAND_FLEET', player.id, player.username, null, null,
        `${player.username} 花费 ${exp.price.toLocaleString('zh-CN')} 金币解锁了第 ${exp.next} 辆同时出车名额，正式 ${exp.next} 车齐发！`, time);
    });
    sendSse({ type: 'feed' });
    return ok(res, { coins, maxActiveCars: exp.next, nextExpansion: nextFleetExpansion(exp.next) });
  }

  function cars(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    purgeExpiredCars(Date.now());
    const cars = db.all(carsWithContext + ' WHERE c.playerId = ? ORDER BY c.createdAt, c.id', player.id).map(carView);
    const maxActiveCars = player.maxActiveCars || 2;
    return ok(res, {
      cars, models: MODELS, baseRate: BASE_RATE,
      maxPerModel: MAX_PER_MODEL, sellRefundRate: SELL_REFUND_RATE,
      slot3Price: SLOT3_PRICE, fleetExpansions: FLEET_EXPANSIONS,
      maxActiveCars, maxActiveCarsLimit: MAX_ACTIVE_CARS_LIMIT,
      nextExpansion: nextFleetExpansion(maxActiveCars)
    });
  }

  async function carsBuy(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const model = MODELS.find(m => m.id === b.modelId);
    if (!model) return fail(res, 400, '车型不存在');
    if (countCars(player.id, model.id) >= MAX_PER_MODEL) return fail(res, 400, '同一种车最多拥有 ' + MAX_PER_MODEL + ' 辆');
    if (player.coins < model.price) return fail(res, 400, '金币不够');
    const time = Date.now();
    const coins = player.coins - model.price;
    db.transaction(() => {
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      createCar(player.id, model.id, time);
      pushLedger(player.id, 'BUY_CAR', -model.price, model.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('BUY_CAR', player.id, player.username, null, null,
        `${player.username} 花费 ${model.price.toLocaleString('zh-CN')} 金币喜提 ${model.name}`, time);
    });
    sendSse({ type: 'feed' });
    return ok(res, { coins });
  }

  async function carsSell(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const carId = String(b.carId || '');
    const result = db.transaction(() => {
      const car = db.get('SELECT * FROM cars WHERE id = ? AND playerId = ?', carId, player.id);
      if (!car) throw Object.assign(new Error('没有这辆车'), { status: 400 });
      if (car.expiresAt > 0) throw Object.assign(new Error('活动体验车不可二手卖出'), { status: 400 });
      if (car.parkedSlotId) throw Object.assign(new Error('车辆正在停放中，请先开回车库再卖出'), { status: 409 });
      const totalPermanent = db.get('SELECT count(*) AS count FROM cars WHERE playerId = ? AND expiresAt = 0', player.id).count;
      if (totalPermanent <= 1) throw Object.assign(new Error('至少保留 1 辆永久车辆，无法卖出'), { status: 400 });
      const model = modelOf(car);
      const refund = Math.floor(model.price * SELL_REFUND_RATE);
      const time = Date.now();
      const coins = db.get('SELECT coins FROM players WHERE id = ?', player.id).coins + refund;
      db.run('DELETE FROM cars WHERE id = ?', car.id);
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      pushLedger(player.id, 'SELL_CAR', refund, model.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('SELL_CAR', player.id, player.username, null, null,
        `${player.username} 二手卖出一辆 ${model.name}，回收 ${refund.toLocaleString('zh-CN')} 金币`, time);
      return { coins, refund, modelName: model.name };
    });
    sendSse({ type: 'feed' });
    return ok(res, result);
  }

  return { parseUnlocked, unlockModel, createCar, countCars, createStarter, meExpandFleet, cars, carsBuy, carsSell };
}
