import { pokedexProgress } from '../shared/economy';
import { computeSpecialEffectivePrice, isSpecialModelId, SPECIAL_MODEL_DEFS, SPECIAL_MODEL_MAP } from '../shared/special-cars';
import { baseIncomeForPrice, buildSpecialModel } from './catalog';
import type { GameServices, Request, Response } from './service-types';

export function createFleet(services: Pick<GameServices,
  'BASE_RATE' | 'FLEET_EXPANSIONS' | 'LEDGER_MAX_ROWS' | 'MAX_ACTIVE_CARS_LIMIT' | 'MAX_PER_MODEL'
  | 'MODELS' | 'SELL_REFUND_RATE' | 'SLOT3_PRICE' | 'SLOT_PER_PLAYER' | 'carView' | 'carsWithContext' | 'db'
  | 'fail' | 'localDayKey' | 'modelOf' | 'nextFleetExpansion' | 'ok' | 'purgeExpiredCars' | 'pushFeed' | 'pushLedger'
  | 'readBody' | 'requireUser' | 'sendSse' | 'trimHistory' | 'uid'
> & {
  getDispatchState?: (playerId: string, time?: number) => unknown;
  syncPublicLots?: (now?: number, options?: { broadcast?: boolean }) => unknown;
  bumpEconomyIndexUp?: (playerId: string, maxActiveCars: number, time?: number) => number;
}) {
  const {
    BASE_RATE, FLEET_EXPANSIONS, LEDGER_MAX_ROWS, MAX_ACTIVE_CARS_LIMIT, MAX_PER_MODEL, MODELS,
    SELL_REFUND_RATE, SLOT3_PRICE, SLOT_PER_PLAYER, carView, carsWithContext, db, fail, localDayKey, modelOf,
    nextFleetExpansion, ok, purgeExpiredCars, pushFeed, pushLedger, readBody, requireUser, sendSse,
    trimHistory, uid
  } = services;

  function parseUnlocked(raw: unknown) {
    return [...new Set(String(raw || '').split(',').filter(Boolean))];
  }

  function unlockModel(playerId: string, modelId: string) {
    if (!modelId || isSpecialModelId(modelId)) return;
    const row = db.get('SELECT unlockedModels FROM players WHERE id = ?', playerId);
    if (!row) return;
    const list = parseUnlocked(row.unlockedModels);
    if (!list.includes(modelId)) {
      list.push(modelId);
      db.run('UPDATE players SET unlockedModels = ? WHERE id = ?', list.join(','), playerId);
    }
  }

  function unlockSpecialModel(playerId: string, modelId: string) {
    if (!isSpecialModelId(modelId)) return;
    const row = db.get<{ specialUnlocked?: string }>('SELECT specialUnlocked FROM players WHERE id = ?', playerId);
    if (!row) return;
    const list = parseUnlocked(row.specialUnlocked);
    if (!list.includes(modelId)) {
      list.push(modelId);
      db.run('UPDATE players SET specialUnlocked = ? WHERE id = ?', list.join(','), playerId);
    }
  }

  function bestPermanentPrice(playerId: string): number {
    const rows = db.all<{ modelId: string }>('SELECT modelId FROM cars WHERE playerId = ? AND expiresAt = 0', playerId);
    let best = 32_800;
    for (const r of rows) {
      const p = modelOf(r).price;
      if (p > best) best = p;
    }
    return best;
  }

  function createCar(playerId: string, modelId: string, time: number, expiresAt = 0, source = '') {
    const isSpecial = isSpecialModelId(modelId);
    const exp = expiresAt > 0 ? Math.trunc(expiresAt) : isSpecial ? Math.trunc(time + 12 * 3600_000) : 0;
    const effPrice = isSpecial ? computeSpecialEffectivePrice(bestPermanentPrice(playerId)) : 0;
    db.run('INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
      uid('car'), playerId, modelId, time, exp, effPrice, source);
    if (isSpecial) unlockSpecialModel(playerId, modelId);
    else if (!exp) unlockModel(playerId, modelId);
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
      services.bumpEconomyIndexUp?.(player.id, exp.next, time);
      pushLedger(player.id, 'EXPAND_FLEET', -exp.price, 'active-' + exp.next, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('EXPAND_FLEET', player.id, player.username, null, null,
        `${player.username} 花费 ${exp.price.toLocaleString('zh-CN')} 金币解锁了第 ${exp.next} 辆同时出车名额，正式 ${exp.next} 车齐发！`, time);
    });
    sendSse({ type: 'feed' });
    services.syncPublicLots?.(time);
    return ok(res, { coins, maxActiveCars: exp.next, nextExpansion: nextFleetExpansion(exp.next) });
  }

  function carsData(player: { id: string; maxActiveCars?: number }, now = Date.now()) {
    const today = localDayKey(now);
    const sp02FreeDaily = SPECIAL_MODEL_MAP.sp02.skill.params.freeValetDaily;
    const cars = db.all(carsWithContext + ' WHERE c.playerId = ? ORDER BY c.createdAt, c.id', player.id).map(row => {
      const view = carView(row);
      if (row.modelId === 'sp02') {
        const used = Number(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', `sp02Valet:${row.id}:${today}`)?.value || 0);
        return { ...view, freeValetRemaining: Math.max(0, sp02FreeDaily - used) };
      }
      return view;
    });
    const maxActiveCars = player.maxActiveCars || 2;
    const effPrice = computeSpecialEffectivePrice(bestPermanentPrice(player.id));
    const specialModels = SPECIAL_MODEL_DEFS.map(def => ({
      ...buildSpecialModel(def, effPrice),
      eventOnly: def.eventOnly || ''
    }));
    return {
      cars, models: MODELS, specialModels, baseRate: BASE_RATE,
      maxPerModel: MAX_PER_MODEL, sellRefundRate: SELL_REFUND_RATE,
      slot3Price: SLOT3_PRICE, fleetExpansions: FLEET_EXPANSIONS,
      maxActiveCars, maxActiveCarsLimit: MAX_ACTIVE_CARS_LIMIT,
      nextExpansion: nextFleetExpansion(maxActiveCars),
      dispatch: services.getDispatchState ? services.getDispatchState(player.id, now) : null
    };
  }

  function cars(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const now = Date.now();
    purgeExpiredCars(now);
    return ok(res, carsData(player, now));
  }

  async function carsBuy(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    if (isSpecialModelId(String(b.modelId || ''))) return fail(res, 400, '特殊限定车型不可直接购买');
    const model = MODELS.find(m => m.id === b.modelId);
    if (!model) return fail(res, 400, '车型不存在');
    if (countCars(player.id, model.id) >= MAX_PER_MODEL) return fail(res, 400, '同一种车最多拥有 ' + MAX_PER_MODEL + ' 辆');
    if (player.coins < model.price) return fail(res, 400, '金币不够');
    const time = Date.now();
    const coins = player.coins - model.price;
    db.transaction(() => {
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      createCar(player.id, model.id, time);
      services.bumpEconomyIndexUp?.(player.id, player.maxActiveCars || 2, time);
      pushLedger(player.id, 'BUY_CAR', -model.price, model.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('BUY_CAR', player.id, player.username, null, null,
        `${player.username} 花费 ${model.price.toLocaleString('zh-CN')} 金币喜提 ${model.name}`, time);
    });
    sendSse({ type: 'feed' });
    services.syncPublicLots?.(time);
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
      if (db.get("SELECT 1 FROM car_dispatches WHERE carId = ? AND status = 'ACTIVE'", car.id)) {
        throw Object.assign(new Error('车辆正在外出派遣中，请等待收工或召回后再卖出'), { status: 409 });
      }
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
    services.syncPublicLots?.(Date.now());
    return ok(res, result);
  }

  async function pokedexClaim(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const requestedCount = b.count !== undefined && b.count !== null ? Math.trunc(Number(b.count)) : 0;
    const time = Date.now();
    const result = db.transaction(() => {
      const fresh = db.get('SELECT coins, unlockedModels, pokedexClaimed, username FROM players WHERE id = ?', player.id);
      const unlocked = parseUnlocked(fresh.unlockedModels);
      const claimed = [...new Set(String(fresh.pokedexClaimed || '').split(',').map(Number).filter(n => Number.isFinite(n) && n > 0))];
      const progress = pokedexProgress(unlocked.length, MODELS.length, claimed);
      const toClaim = requestedCount > 0
        ? progress.tiers.filter(t => t.count === requestedCount && t.claimable)
        : progress.tiers.filter(t => t.claimable);
      if (!toClaim.length) {
        throw Object.assign(new Error(requestedCount > 0 ? '该图鉴里程碑暂不可领取或已领取' : '当前没有可领取的图鉴阶段奖励'), { status: 400 });
      }
      const reward = toClaim.reduce((sum, t) => sum + t.coinReward, 0);
      const nextClaimed = [...new Set([...claimed, ...toClaim.map(t => t.count)])].sort((a, b) => a - b);
      const coins = fresh.coins + reward;
      db.run('UPDATE players SET coins = ?, pokedexClaimed = ? WHERE id = ?', coins, nextClaimed.join(','), player.id);
      for (const tier of toClaim) {
        pushLedger(player.id, 'POKEDEX_REWARD', tier.coinReward, 'pokedex-' + tier.count, time);
      }
      const highest = toClaim[toClaim.length - 1];
      if (highest.count >= 6) {
        pushFeed('POKEDEX_MILESTONE', player.id, fresh.username, null, null,
          `🏅 ${fresh.username} 图鉴解锁满 ${highest.count} 款达成「${highest.title}」（永久停车收益 +${highest.bonusPct}%），领取奖励 +${reward.toLocaleString('zh-CN')} 金币！`, time);
      }
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return {
        coins,
        reward,
        claimedCounts: toClaim.map(t => t.count),
        pokedexClaimed: nextClaimed,
        highestTitle: highest.title,
        bonusPct: progress.bonusPct
      };
    });
    if (result.claimedCounts.some(c => c >= 6)) sendSse({ type: 'feed' });
    return ok(res, result);
  }

  async function carsAbandonTemp(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const carId = String(b.carId || '');
    const time = Date.now();
    const result = db.transaction(() => {
      const car = db.get<{ id: string; modelId: string; expiresAt: number; parkedSlotId: string | null; effectivePrice?: number; lastParkAt?: number; source?: string }>(
        'SELECT id, modelId, expiresAt, parkedSlotId, effectivePrice, lastParkAt, source FROM cars WHERE id = ? AND playerId = ?', carId, player.id
      );
      if (!car) throw Object.assign(new Error('没有这辆车'), { status: 400 });
      if (!car.expiresAt) throw Object.assign(new Error('仅限对限时体验车执行折现放弃'), { status: 400 });
      if (car.source === 'event_gift') throw Object.assign(new Error('节日赠送的限时体验车不可折现放弃'), { status: 400 });
      if (Number(car.lastParkAt || 0) > 0) throw Object.assign(new Error('已停放过的限时体验车不可再全额折现'), { status: 400 });
      if (car.parkedSlotId) throw Object.assign(new Error('车辆正在停放中，请先开回车库再放弃'), { status: 409 });
      const model = modelOf(car);
      const refund = Math.max(1000, Math.round((baseIncomeForPrice(model.price) * 0.20) / 100) * 100);
      const coins = db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)!.coins + refund;
      db.run('DELETE FROM cars WHERE id = ?', car.id);
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      pushLedger(player.id, 'TEMP_ABANDON', refund, model.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return { coins, refund, modelName: model.name };
    });
    services.syncPublicLots?.(time);
    return ok(res, result);
  }

  return { parseUnlocked, unlockModel, createCar, countCars, createStarter, meExpandFleet, carsData, cars, carsBuy, carsSell, carsAbandonTemp, pokedexClaim };
}
