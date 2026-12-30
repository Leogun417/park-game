import {
  DISPATCH_MISSIONS, dispatchBaseIncome, dispatchMissionById, dispatchQuote,
  evaluateDispatchTier, type DispatchMission
} from '../shared/dispatch';
import { computeSpecialEffectivePrice, SPECIAL_MODEL_DEFS, specialDefById } from '../shared/special-cars';
import { SEASONAL_EVENTS, type SeasonalEvent } from '../shared/events';
import { modelOf as catalogModelOf } from './catalog';
import { DISPATCH_LUCK_BONUS_BPS } from './rules';
import type { CarModel, GameDatabase, GameServices, Request, Response, ShopItem } from './service-types';

interface DispatchRow {
  id: string;
  playerId: string;
  carId: string;
  missionId: string;
  dayKey: string;
  status: 'ACTIVE' | 'CLAIMED' | 'CANCELLED';
  startedAt: number;
  endsAt: number;
  claimedAt: number;
  rewardCoins: number;
  rewardSummary: string;
  luckBoost?: number;
}

export function createDispatch(services: Pick<GameServices,
  'ITEM_MAP' | 'LEDGER_MAX_ROWS' | 'MAX_PER_MODEL' | 'MODELS' | 'countCars' | 'createCar' | 'crypto'
  | 'db' | 'fail' | 'fleetEconomyIndex' | 'itemPriceForPlayer' | 'localDayKey' | 'modelOf' | 'ok'
  | 'purgeExpiredCars' | 'pushFeed' | 'pushLedger' | 'readBody' | 'requireUser' | 'sendSse'
  | 'trimHistory' | 'uid'
> & {
  activeEvent?: (time?: number) => SeasonalEvent | null;
  grantEventVoucher?: (
    playerId: string,
    eventId: string,
    opts: { boosted?: boolean; source: string },
    time?: number
  ) => { id: string; tier: string; tierName: string; icon: string; label: string } | null;
  onFastDispatchClaim?: (playerId: string, deltaMs: number, now: number) => void;
}) {
  const {
    ITEM_MAP, LEDGER_MAX_ROWS, MAX_PER_MODEL, MODELS, countCars, createCar, crypto, db, fail,
    fleetEconomyIndex, itemPriceForPlayer, localDayKey, modelOf, ok, purgeExpiredCars,
    pushFeed, pushLedger, readBody, requireUser, sendSse, trimHistory, uid
  } = services;

  const ALL_EVENT_MISSIONS: readonly DispatchMission[] = SEASONAL_EVENTS.flatMap(e => e.extraMissions);

  function eventIdForMission(missionId: string): string | null {
    for (const ev of SEASONAL_EVENTS) {
      if (ev.extraMissions.some(m => m.id === missionId)) return ev.id;
    }
    return null;
  }

  function currentExtraMissions(time: number): readonly DispatchMission[] {
    return services.activeEvent ? (services.activeEvent(time)?.extraMissions || []) : [];
  }

  function pickWeightedSpecialId(time: number, includeEventCars = false, forcedEventId: string | null = null): string {
    const evId = forcedEventId || (includeEventCars && services.activeEvent ? services.activeEvent(time)?.id || null : null);
    const candidates = SPECIAL_MODEL_DEFS.filter(d => !d.eventOnly || (includeEventCars && d.eventOnly === evId));
    const total = candidates.reduce((s, d) => s + d.weight, 0);
    let r = crypto.randomInt(0, total);
    for (const d of candidates) {
      if (r < d.weight) return d.id;
      r -= d.weight;
    }
    return candidates[0].id;
  }

  function grantSpecialCarOrCash(playerId: string, hours: number, baseInc: number, time: number, includeEventCars = false, forcedEventId: string | null = null): {
    tempModel?: CarModel;
    extraCoins: number;
    note: string;
  } {
    const hasTemp = Boolean(db.get(
      "SELECT 1 FROM cars WHERE playerId = ? AND expiresAt > ? AND source != 'event_gift' LIMIT 1",
      playerId, time
    ));
    if (hasTemp) {
      const cash = Math.max(1000, Math.round((baseInc * 0.50) / 100) * 100);
      return {
        extraCoins: cash,
        note: `限定体验券（当前已有体验车，自动折现 +${cash.toLocaleString('zh-CN')} 金币）`
      };
    }
    const specialId = pickWeightedSpecialId(time, includeEventCars, forcedEventId);
    createCar(playerId, specialId, time, time + hours * 3600_000, 'dispatch');
    const def = specialDefById(specialId)!;
    const model = modelOf({ modelId: specialId });
    return {
      tempModel: model,
      extraCoins: 0,
      note: `喜提 ${hours} 小时特殊限定车 ${def.skill.icon}「${def.name}」`
    };
  }

  function viewDispatchRow(row: DispatchRow, time: number, carRow?: { id: string; modelId: string; effectivePrice?: number } | null) {
    const mission = dispatchMissionById(row.missionId, ALL_EVENT_MISSIONS);
    const car = carRow !== undefined
      ? carRow
      : db.get<{ id: string; modelId: string; effectivePrice?: number }>('SELECT id, modelId, effectivePrice FROM cars WHERE id = ?', row.carId);
    const model = car ? modelOf(car) : null;
    const quote = model && mission ? dispatchQuote(mission.id, model.price, model.tier, ALL_EVENT_MISSIONS) : null;
    return {
      id: row.id,
      carId: row.carId,
      modelId: model?.id || '',
      modelName: model?.name || '已售车辆',
      missionId: row.missionId,
      missionName: mission?.name || row.missionId,
      missionIcon: mission?.icon || '💼',
      status: row.status,
      startedAt: row.startedAt,
      endsAt: row.endsAt,
      claimedAt: row.claimedAt,
      ready: row.status === 'ACTIVE' && time >= row.endsAt,
      remainingMs: row.status === 'ACTIVE' ? Math.max(0, row.endsAt - time) : 0,
      expectedCoins: quote ? quote.rewardCoins : row.rewardCoins,
      bonusChance: quote ? quote.bonusChance : 0,
      bonusLabel: mission?.bonusLabel || '',
      rewardCoins: row.rewardCoins,
      rewardSummary: row.rewardSummary,
      luckBoost: Boolean(row.luckBoost)
    };
  }

  function playerDispatchTier(playerId: string) {
    const rows = db.all<{ modelId: string }>('SELECT modelId FROM cars WHERE playerId = ? AND expiresAt = 0', playerId);
    const models = rows.map(r => {
      const m = modelOf(r);
      return { id: m.id, tier: m.tier };
    });
    return evaluateDispatchTier(models);
  }

  function getDispatchState(playerId: string, time = Date.now()) {
    const dayKey = localDayKey(time);
    const tier = playerDispatchTier(playerId);
    const todayRows = db.all<{ carId: string; missionId: string; status: string }>(
      'SELECT carId, missionId, status FROM car_dispatches WHERE playerId = ? AND dayKey = ?',
      playerId, dayKey
    );
    const usedToday = todayRows.length;
    const dispatchedCarIdsToday = [...new Set(todayRows.map(r => r.carId))];
    const usedTodayByMission: Record<string, number> = {};
    for (const r of todayRows) {
      usedTodayByMission[r.missionId] = (usedTodayByMission[r.missionId] || 0) + 1;
    }
    const activeRows = db.all<DispatchRow>(
      "SELECT * FROM car_dispatches WHERE playerId = ? AND status = 'ACTIVE' ORDER BY startedAt ASC",
      playerId
    );
    const activeByMission: Record<string, number> = {};
    for (const r of activeRows) {
      activeByMission[r.missionId] = (activeByMission[r.missionId] || 0) + 1;
    }
    const historyRows = db.all<DispatchRow>(
      "SELECT * FROM car_dispatches WHERE playerId = ? AND status = 'CLAIMED' ORDER BY claimedAt DESC LIMIT 5",
      playerId
    );
    const carMap = new Map(
      db.all<{ id: string; modelId: string; effectivePrice?: number }>(
        'SELECT id, modelId, effectivePrice FROM cars WHERE playerId = ?', playerId
      ).map(c => [c.id, c])
    );
    const active = activeRows.map(r => viewDispatchRow(r, time, carMap.get(r.carId) || null));
    return {
      dailyLimit: tier.dailyLimit,
      usedToday,
      remainingToday: Math.max(0, tier.dailyLimit - usedToday),
      maxConcurrent: tier.maxConcurrent,
      activeCount: active.length,
      claimableCount: active.filter(d => d.ready).length,
      tier,
      dispatchedCarIdsToday,
      usedTodayByMission,
      activeByMission,
      active,
      history: historyRows.map(r => viewDispatchRow(r, time, carMap.get(r.carId) || null)),
      missions: [...currentExtraMissions(time), ...DISPATCH_MISSIONS]
    };
  }

  function grantItemOrCash(playerId: string, itemId: string, priceBasis: number): {
    grantedItem?: ShopItem;
    extraCoins: number;
    note: string;
  } {
    const item = ITEM_MAP[itemId];
    if (!item) return { extraCoins: 0, note: '' };
    const price = itemPriceForPlayer(item, priceBasis);
    const inv = db.get<{ qty: number }>('SELECT qty FROM player_items WHERE playerId = ? AND itemId = ?', playerId, item.id);
    const curQty = inv?.qty || 0;
    if (curQty >= item.bagCap) {
      const cash = Math.max(500, Math.round((price * 0.5) / 100) * 100);
      return {
        extraCoins: cash,
        note: `获赠「${item.name}」（背包已满自动折现 +${cash.toLocaleString('zh-CN')} 金币）`
      };
    }
    // 免费掉落的护盾、随手拍及不可购买限定道具记 lastPaidPrice = 0，避免触发退款/安慰金印钞。
    // 随手拍在 bountyPrices 中以负整数 -price 标记为免费掉落：线人费封顶仍按 |price| 计，但撞暗盾慰问金实付保底为 0。
    const recordPrice = (item.id === 'shield' || item.id === 'bounty' || item.purchasable === false) ? 0 : price;
    db.run(`INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, ?, 1, ?)
      ON CONFLICT(playerId, itemId) DO UPDATE SET qty = qty + 1,
        lastPaidPrice = CASE WHEN qty = 0 THEN excluded.lastPaidPrice ELSE lastPaidPrice END`,
      playerId, item.id, recordPrice);
    if (item.id === 'bounty') {
      db.run(`UPDATE player_items SET bountyPrices = json_insert(bountyPrices, '$[#]', CAST(? AS INTEGER))
        WHERE playerId = ? AND itemId = 'bounty'`, -price, playerId);
    }
    return {
      grantedItem: item,
      extraCoins: 0,
      note: `额外掉落 ${item.icon}「${item.name}」×1`
    };
  }

  function grantTempCarOrCash(playerId: string, targetTier: number, hours: number, baseInc: number, time: number): {
    tempModel?: CarModel;
    extraCoins: number;
    note: string;
  } {
    const hasTemp = Boolean(db.get(
      "SELECT 1 FROM cars WHERE playerId = ? AND expiresAt > ? AND source != 'event_gift' LIMIT 1",
      playerId, time
    ));
    const pool = MODELS.filter(m => m.tier === targetTier && countCars(playerId, m.id) < MAX_PER_MODEL);
    if (hasTemp || !pool.length) {
      const cash = Math.max(1000, Math.round((baseInc * 0.50) / 100) * 100);
      return {
        extraCoins: cash,
        note: hasTemp
          ? `豪车体验券（当前已有体验车，自动折现 +${cash.toLocaleString('zh-CN')} 金币）`
          : `豪车体验券（折现 +${cash.toLocaleString('zh-CN')} 金币）`
      };
    }
    const picked = pool[crypto.randomInt(0, pool.length)];
    createCar(playerId, picked.id, time, time + hours * 3600_000, 'dispatch');
    return {
      tempModel: picked,
      extraCoins: 0,
      note: `喜提 ${hours} 小时限时体验车「${picked.name}」`
    };
  }

  function dispatchOverview(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    purgeExpiredCars(Date.now());
    return ok(res, getDispatchState(player.id, Date.now()));
  }

  async function dispatchStart(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const carId = String(b.carId || '');
    const missionId = String(b.missionId || '');
    const time = Date.now();
    const extra = currentExtraMissions(time);
    const mission = dispatchMissionById(missionId, extra);
    if (!mission) return fail(res, 400, '派遣项目不存在');
    purgeExpiredCars(time);
    const dayKey = localDayKey(time);

    const created = db.transaction(() => {
      const car = db.get<{ id: string; playerId: string; modelId: string; parkedSlotId: string | null; expiresAt: number }>(
        'SELECT id, playerId, modelId, parkedSlotId, expiresAt FROM cars WHERE id = ? AND playerId = ?',
        carId, player.id
      );
      if (!car) throw Object.assign(new Error('没有这辆车'), { status: 400 });
      if (car.expiresAt > 0) throw Object.assign(new Error('限时体验车不可外出派遣'), { status: 400 });
      if (car.parkedSlotId) throw Object.assign(new Error('车辆正在停放中，请先开回车库再派遣'), { status: 409 });

      const activeForCar = db.get("SELECT 1 FROM car_dispatches WHERE carId = ? AND status = 'ACTIVE'", car.id);
      if (activeForCar) throw Object.assign(new Error('这辆车已经在外出派遣中'), { status: 409 });

      const usedForCarToday = db.get(
        'SELECT 1 FROM car_dispatches WHERE playerId = ? AND carId = ? AND dayKey = ? LIMIT 1',
        player.id, car.id, dayKey
      );
      if (usedForCarToday) {
        throw Object.assign(new Error('这辆车今日已外出派遣过（每车每日限 1 次，请换其他闲置车）'), { status: 429 });
      }

      const tier = playerDispatchTier(player.id);
      const activeCount = db.get<{ c: number }>(
        "SELECT count(*) AS c FROM car_dispatches WHERE playerId = ? AND status = 'ACTIVE'",
        player.id
      )?.c ?? 0;
      if (activeCount >= tier.maxConcurrent) {
        throw Object.assign(new Error(`当前「Lv.${tier.level} ${tier.title}」同时最多派遣 ${tier.maxConcurrent} 辆车，充实更多不同档位永久车可解锁更多派遣位`), { status: 409 });
      }

      const usedToday = db.get<{ c: number }>(
        'SELECT count(*) AS c FROM car_dispatches WHERE playerId = ? AND dayKey = ?',
        player.id, dayKey
      )?.c ?? 0;
      if (usedToday >= tier.dailyLimit) {
        throw Object.assign(new Error(`今日副业派遣次数已用完（「Lv.${tier.level} ${tier.title}」每日限 ${tier.dailyLimit} 次）`), { status: 429 });
      }

      if (mission.dailyLimit > 0) {
        const usedMissionToday = db.get<{ c: number }>(
          'SELECT count(*) AS c FROM car_dispatches WHERE playerId = ? AND missionId = ? AND dayKey = ?',
          player.id, mission.id, dayKey
        )?.c ?? 0;
        if (usedMissionToday >= mission.dailyLimit) {
          throw Object.assign(new Error(`「${mission.name}」今日已达接单上限（每日限 ${mission.dailyLimit} 单）`), { status: 429 });
        }
      }

      if (mission.maxConcurrent > 0) {
        const activeMission = db.get<{ c: number }>(
          "SELECT count(*) AS c FROM car_dispatches WHERE playerId = ? AND missionId = ? AND status = 'ACTIVE'",
          player.id, mission.id
        )?.c ?? 0;
        if (activeMission >= mission.maxConcurrent) {
          throw Object.assign(new Error(`「${mission.name}」同时最多派出 ${mission.maxConcurrent} 辆车`), { status: 409 });
        }
      }

      const model = modelOf(car);
      const quote = dispatchQuote(mission.id, model.price, model.tier, extra)!;
      if (!quote.eligible) {
        throw Object.assign(new Error(`${mission.name} 需要 T${mission.minTier}+ 车型（当前 ${model.name} 为 T${model.tier}）`), { status: 400 });
      }
      const useLuck = Boolean(b.useLuck);
      if (useLuck) {
        if (mission.minTier < 2 && mission.id !== 'newyear_parade') {
          throw Object.assign(new Error('「副业幸运符」仅支持 T2+ 常规副业或元旦贺岁巡游使用'), { status: 400 });
        }
        const luckInv = db.get<{ qty: number }>("SELECT qty FROM player_items WHERE playerId = ? AND itemId = 'dispatch_luck'", player.id);
        if (!luckInv || luckInv.qty <= 0) {
          throw Object.assign(new Error('背包中没有「副业幸运符」'), { status: 400 });
        }
        db.run("UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = 'dispatch_luck' AND qty > 0", player.id);
      }

      const id = uid('dsp');
      const endsAt = time + quote.durationMs;
      db.run(`INSERT INTO car_dispatches (id, playerId, carId, missionId, dayKey, status, startedAt, endsAt, rewardCoins, luckBoost)
        VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)`,
        id, player.id, car.id, mission.id, dayKey, time, endsAt, quote.rewardCoins, useLuck ? 1 : 0);
      return { id, carId: car.id, modelName: model.name, missionId: mission.id, missionName: mission.name, startedAt: time, endsAt, expectedCoins: quote.rewardCoins, luckBoost: useLuck };
    });

    return ok(res, { dispatch: created, state: getDispatchState(player.id, time) });
  }

  async function dispatchClaim(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const dispatchId = String(b.dispatchId || '');
    const time = Date.now();
    purgeExpiredCars(time);

    let feedPushed = false;
    const result = db.transaction(() => {
      const eValue = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
      const row = db.get<DispatchRow>(
        'SELECT * FROM car_dispatches WHERE id = ? AND playerId = ?',
        dispatchId, player.id
      );
      if (!row || row.status !== 'ACTIVE') {
        throw Object.assign(new Error('该派遣任务不存在或已结算'), { status: 409 });
      }
      if (time < row.endsAt) {
        const leftMin = Math.ceil((row.endsAt - time) / 60_000);
        throw Object.assign(new Error(`还在干活中，还剩约 ${leftMin} 分钟收工`), { status: 409 });
      }
      if (time - row.endsAt <= 3000) {
        services.onFastDispatchClaim?.(player.id, time - row.endsAt, time);
      }

      const car = db.get<{ id: string; modelId: string; effectivePrice?: number }>('SELECT id, modelId, effectivePrice FROM cars WHERE id = ?', row.carId);
      const model = car ? modelOf(car) : MODELS[0];
      const mission = dispatchMissionById(row.missionId, ALL_EVENT_MISSIONS) || DISPATCH_MISSIONS[0];
      const missionEventId = eventIdForMission(mission.id);
      const quote = dispatchQuote(mission.id, model.price, model.tier, ALL_EVENT_MISSIONS)!;
      const baseInc = dispatchBaseIncome(model.price);
      // 定价基准取 min(车队 E, 派出车 baseInc)，避免低价门槛车塞满背包蹭顶配车队 E 折现。
      const itemPriceBasis = Math.min(eValue, baseInc);
      const baseCoins = row.rewardCoins > 0 ? row.rewardCoins : quote.rewardCoins;

      let totalCoins = baseCoins;
      const notes: string[] = [`保底酬劳 +${baseCoins.toLocaleString('zh-CN')} 金币`];
      let bonusType: 'none' | 'item' | 'temp_car' | 'cash_convert' | 'voucher' = 'none';
      let bonusName = '';

      const roll = crypto.randomInt(0, 10000);
      const luckBps = row.luckBoost ? DISPATCH_LUCK_BONUS_BPS : 0;

      if (mission.id === 'freight') {
        // 2% 常驻掉 8h 随机特殊限定车
        if (roll < 200) {
          const resCar = grantSpecialCarOrCash(player.id, 8, baseInc, time);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `📦 ${player.username} 派 ${model.name} 搬家拉货竟撞大运，业主顺手借出 8 小时特殊车「${resCar.tempModel.name}」！`
              : `📦 ${player.username} 派 ${model.name} 搬家拉货触发特殊车彩蛋，${resCar.note}！`, time);
          feedPushed = true;
        }
      } else if (mission.id === 'newyear_parade') {
        // 100% 必掉 1 张随机焕新券；T4+ 车型或勾选幸运符提升金/彩券权重
        const boosted = model.tier >= 4 || Boolean(row.luckBoost);
        const granted = services.grantEventVoucher?.(player.id, missionEventId || 'newyear_2027', { boosted, source: 'dispatch' }, time) || null;
        if (granted) {
          notes.push(`必掉 ${granted.icon}「${granted.tierName} · ${granted.label}」×1`);
          bonusType = 'voucher';
          bonusName = `${granted.tierName} · ${granted.label}`;
          if (granted.tier === 'prism') {
            pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
              `🎊 锦鲤降临！${player.username} 派 ${model.name} 跑贺岁车展巡游，喜提头彩 ${granted.icon}「${granted.tierName} · ${granted.label}」！`, time);
            feedPushed = true;
          }
        }
      } else if (mission.id === 'xmas_delivery') {
        // 18% 掉 8h 随机特殊限定车 + 16% 掉道具（含限定发糖烟花 / 执法免责券）
        if (roll < 1800) {
          const resCar = grantSpecialCarOrCash(player.id, 8, baseInc, time, true, missionEventId);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `🎅 ${player.username} 帮圣诞老人派礼立大功，喜提 8 小时限定「${resCar.tempModel.name}」！`
              : `🎅 ${player.username} 帮圣诞老人派礼触发限定车掉落，${resCar.note}！`, time);
          feedPushed = true;
        } else if (roll < 3400) {
          const itemRoll = crypto.randomInt(0, 100);
          const itemId = itemRoll < 30 ? 'insure' : itemRoll < 50 ? 'bounty' : itemRoll < 80 ? 'party_gift' : 'report_waiver';
          const resItem = grantItemOrCash(player.id, itemId, itemPriceBasis);
          totalCoins += resItem.extraCoins;
          notes.push(resItem.note);
          bonusType = resItem.grantedItem ? 'item' : 'cash_convert';
          bonusName = resItem.grantedItem?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resItem.grantedItem
              ? `🎅 ${player.username} 派 ${model.name} 帮圣诞老人派礼，顺手收获 ${resItem.grantedItem.icon}「${resItem.grantedItem.name}」×1！`
              : `🎅 ${player.username} 派 ${model.name} 帮圣诞老人派礼，${resItem.note}！`, time);
          feedPushed = true;
        }
      } else if (mission.id === 'night_ride') {
        // 5%(+5%幸运) 掉 8h 随机特殊限定车 + 15%～22% 掉随机道具（含限定执法免责券）
        const specialEnd = 500 + luckBps;
        const itemEnd = Math.round(quote.bonusChance * 10000) + luckBps;
        if (roll < specialEnd) {
          const resCar = grantSpecialCarOrCash(player.id, 8, baseInc, time);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `🚕 ${player.username} 派 ${model.name} 顺风接单遇上神秘乘客，喜提 8 小时特殊车「${resCar.tempModel.name}」！`
              : `🚕 ${player.username} 派 ${model.name} 顺风接单触发特殊车掉落，${resCar.note}！`, time);
          feedPushed = true;
        } else if (roll < itemEnd) {
          const itemRoll = crypto.randomInt(0, 100);
          const itemId = itemRoll < 35 ? 'insure' : itemRoll < 60 ? 'bounty' : itemRoll < 75 ? 'cone' : 'report_waiver';
          const resItem = grantItemOrCash(player.id, itemId, itemPriceBasis);
          totalCoins += resItem.extraCoins;
          notes.push(resItem.note);
          bonusType = resItem.grantedItem ? 'item' : 'cash_convert';
          bonusName = resItem.grantedItem?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resItem.grantedItem
              ? `🚕 ${player.username} 派 ${model.name} 跑顺风接单，乘客临下车塞了一张 ${resItem.grantedItem.icon}「${resItem.grantedItem.name}」！`
              : `🚕 ${player.username} 派 ${model.name} 跑顺风接单，${resItem.note}！`, time);
          feedPushed = true;
        }
      } else if (mission.id === 'tech_tour') {
        // T3 专属：6.5%(+5%幸运) 掉 8h 随机特殊限定车 + 18% 掉实用日常道具（冰美式 / 违停险 / 随手拍 / 金牌代驾券）
        const specialEnd = 650 + luckBps;
        const itemEnd = specialEnd + 1800;
        if (roll < specialEnd) {
          const resCar = grantSpecialCarOrCash(player.id, 8, baseInc, time);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `🔋 ${player.username} 派 T3 专属车 ${model.name} 跑智驾评测爆火，主办方顺手借出 8 小时特殊车「${resCar.tempModel.name}」！`
              : `🔋 ${player.username} 派 ${model.name} 跑智驾评测触发特殊车掉落，${resCar.note}！`, time);
          feedPushed = true;
        } else if (roll < itemEnd) {
          const itemRoll = crypto.randomInt(0, 100);
          const itemId = itemRoll < 35 ? 'report_coffee' : itemRoll < 65 ? 'insure' : itemRoll < 85 ? 'bounty' : 'valet_vip';
          const resItem = grantItemOrCash(player.id, itemId, itemPriceBasis);
          totalCoins += resItem.extraCoins;
          notes.push(resItem.note);
          bonusType = resItem.grantedItem ? 'item' : 'cash_convert';
          bonusName = resItem.grantedItem?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resItem.grantedItem
              ? `🔋 ${player.username} 派 ${model.name} 跑智驾评测专车，博主临别塞来 ${resItem.grantedItem.icon}「${resItem.grantedItem.name}」×1！`
              : `🔋 ${player.username} 派 ${model.name} 跑智驾评测专车，${resItem.note}！`, time);
          feedPushed = true;
        }
      } else if (mission.id === 'wedding') {
        // 8%(+5%幸运) 掉 8h 特殊限定车 + 2.5% 稀有护盾 + 20% 违停险（互斥）
        const specialEnd = 800 + luckBps;
        const shieldEnd = specialEnd + 250;
        const insureEnd = shieldEnd + 2000;
        if (roll < specialEnd) {
          const resCar = grantSpecialCarOrCash(player.id, 8, baseInc, time);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `💐 ${player.username} 派 ${model.name} 当婚庆头车惊艳全场，新郎顺手借出 8 小时特殊车「${resCar.tempModel.name}」！`
              : `💐 ${player.username} 派 ${model.name} 当婚庆头车触发特殊车掉落，${resCar.note}！`, time);
          feedPushed = true;
        } else {
          const itemId = roll < shieldEnd ? 'shield' : roll < insureEnd ? 'insure' : '';
          if (itemId) {
            const resItem = grantItemOrCash(player.id, itemId, itemPriceBasis);
            totalCoins += resItem.extraCoins;
            notes.push(resItem.note);
            bonusType = resItem.grantedItem ? 'item' : 'cash_convert';
            bonusName = resItem.grantedItem?.name || '';
            pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
              resItem.grantedItem
                ? `💐 ${player.username} 派 ${model.name} 去当婚庆头车大获好评，顺手抱回 ${resItem.grantedItem.icon}「${resItem.grantedItem.name}」×1！`
                : `💐 ${player.username} 派 ${model.name} 去当婚庆头车大获好评，${resItem.note}！`, time);
            feedPushed = true;
          }
        }
      } else if (mission.id === 'movie_stunt') {
        // 10%(+5%幸运) 掉 8h 特殊限定车 + 3% 限定甩尾符 + 剩余常规高一档体验车（幸运符绝不加成常规体验车）
        const specialEnd = 1000 + luckBps;
        const charmEnd = specialEnd + 300;
        const totalEnd = Math.round(quote.bonusChance * 10000) + luckBps;
        if (roll < specialEnd) {
          const resCar = grantSpecialCarOrCash(player.id, 8, baseInc, time);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `🎬 ${player.username} 的 ${model.name} 去剧组拍飙车大片，片场制片回赠 8 小时「${resCar.tempModel.name}」体验车！`
              : `🎬 ${player.username} 的 ${model.name} 去剧组拍飙车大片触发体验车掉落，${resCar.note}！`, time);
          feedPushed = true;
        } else if (roll < charmEnd) {
          const resItem = grantItemOrCash(player.id, 'drift_charm', itemPriceBasis);
          totalCoins += resItem.extraCoins;
          notes.push(resItem.note);
          bonusType = resItem.grantedItem ? 'item' : 'cash_convert';
          bonusName = resItem.grantedItem?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resItem.grantedItem
              ? `🎬 ${player.username} 的 ${model.name} 在片场漂移封神，武行赠送限定 ${resItem.grantedItem.icon}「${resItem.grantedItem.name}」×1！`
              : `🎬 ${player.username} 的 ${model.name} 去剧组拍飙车大片，${resItem.note}！`, time);
          feedPushed = true;
        } else if (roll < totalEnd) {
          const resCar = grantTempCarOrCash(player.id, Math.min(7, model.tier + 1), 8, baseInc, time);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `🎬 ${player.username} 的 ${model.name} 去剧组拍飙车大片，片场制片回赠 8 小时「${resCar.tempModel.name}」体验车！`
              : `🎬 ${player.username} 的 ${model.name} 去剧组拍飙车大片触发体验车掉落，${resCar.note}！`, time);
          feedPushed = true;
        }
      } else if (mission.id === 'vip_escort') {
        // 14%(+5%幸运) 特殊限定车 + 6% T7 常规殿堂（不吃幸运） + 4% 护盾 + 22% 违停险/限定道具（守恒切分）
        const specialEnd = 1400 + luckBps;
        const t7End = specialEnd + 600;
        const shieldEnd = t7End + 400;
        const insureEnd = shieldEnd + 1400;
        const charmEnd = insureEnd + 350;
        const waiverEnd = charmEnd + 350;
        const giftEnd = waiverEnd + 100;
        if (roll < t7End) {
          const useSpecial = roll < specialEnd;
          const resCar = useSpecial
            ? grantSpecialCarOrCash(player.id, 8, baseInc, time)
            : grantTempCarOrCash(player.id, 7, 8, baseInc, time);
          totalCoins += resCar.extraCoins;
          notes.push(resCar.note);
          bonusType = resCar.tempModel ? 'temp_car' : 'cash_convert';
          bonusName = resCar.tempModel?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resCar.tempModel
              ? `🕶️ ${player.username} 派 ${model.name} 接神秘大佬，获赠 8 小时殿堂级「${resCar.tempModel.name}」体验车！`
              : `🕶️ ${player.username} 派 ${model.name} 接神秘大佬触发神车掉落，${resCar.note}！`, time);
          feedPushed = true;
        } else if (roll < giftEnd) {
          const itemId = roll < shieldEnd ? 'shield'
            : roll < insureEnd ? 'insure'
              : roll < charmEnd ? 'drift_charm'
                : roll < waiverEnd ? 'report_waiver' : 'party_gift';
          const resItem = grantItemOrCash(player.id, itemId, itemPriceBasis);
          totalCoins += resItem.extraCoins;
          notes.push(resItem.note);
          bonusType = resItem.grantedItem ? 'item' : 'cash_convert';
          bonusName = resItem.grantedItem?.name || '';
          pushFeed('DISPATCH_BONUS', player.id, player.username, null, null,
            resItem.grantedItem
              ? `🕶️ ${player.username} 派 ${model.name} 接神秘大佬，大佬随手赏了一张 ${resItem.grantedItem.icon}「${resItem.grantedItem.name}」！`
              : `🕶️ ${player.username} 派 ${model.name} 接神秘大佬，${resItem.note}！`, time);
          feedPushed = true;
        }
      }

      const summary = notes.join(' · ');
      const updated = db.run(
        "UPDATE car_dispatches SET status = 'CLAIMED', claimedAt = ?, rewardCoins = ?, rewardSummary = ? WHERE id = ? AND status = 'ACTIVE'",
        time, totalCoins, summary, row.id
      );
      if (!updated.changes) throw Object.assign(new Error('该派遣任务已结算'), { status: 409 });

      const fresh = db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)!;
      const coins = fresh.coins + totalCoins;
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      pushLedger(player.id, 'DISPATCH_REWARD', totalCoins, mission.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);

      return {
        coins,
        rewardCoins: totalCoins,
        bonusType,
        bonusName,
        summary,
        missionName: mission.name,
        modelName: model.name
      };
    });

    if (feedPushed) sendSse({ type: 'feed' });
    return ok(res, { ...result, state: getDispatchState(player.id, time) });
  }

  async function dispatchCancel(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const dispatchId = String(b.dispatchId || '');
    const time = Date.now();
    db.transaction(() => {
      const updated = db.run(
        "UPDATE car_dispatches SET status = 'CANCELLED', claimedAt = ? WHERE id = ? AND playerId = ? AND status = 'ACTIVE'",
        time, dispatchId, player.id
      );
      if (!updated.changes) throw Object.assign(new Error('该派遣任务不存在或已结束'), { status: 409 });
    });
    return ok(res, { state: getDispatchState(player.id, time) });
  }

  return { getDispatchState, dispatchOverview, dispatchStart, dispatchClaim, dispatchCancel };
}

export interface XmasDispatchCompensationRecord {
  playerId: string;
  username: string;
  dispatchId: string;
  modelId: string;
  modelName: string;
}

/**
 * 一次性补发迁移：查找因领取 2026 圣诞大礼包（12h 雪橇车）而在礼包有效期内
 * 触发「当前已有体验车，自动折现」且当时并无其他派遣体验车的玩家，
 * 每位受影响玩家补发 1 辆 8 小时随机特殊限定车（sp01~sp06，避免与雪橇重复），原折现金币保留。
 */
export function compensateXmasGiftDispatchConversions(
  db: GameDatabase,
  time: number,
  uid: (prefix: string) => string,
  randomInt: (min: number, max: number) => number
): XmasDispatchCompensationRecord[] {
  const giftRows = db.all<{ key: string; value: string }>(
    "SELECT key, value FROM meta WHERE key LIKE 'eventGift:xmas_2026:%'"
  );
  if (!giftRows.length) return [];

  const candidates = SPECIAL_MODEL_DEFS.filter(d => !d.eventOnly);
  const totalWeight = candidates.reduce((s, d) => s + d.weight, 0);
  const pickSpecial = () => {
    let r = randomInt(0, totalWeight);
    for (const d of candidates) {
      if (r < d.weight) return d;
      r -= d.weight;
    }
    return candidates[0];
  };

  const compensated: XmasDispatchCompensationRecord[] = [];
  for (const row of giftRows) {
    const playerId = row.key.slice('eventGift:xmas_2026:'.length);
    const giftClaimedAt = Number(row.value);
    if (!playerId || !Number.isFinite(giftClaimedAt) || giftClaimedAt <= 0) continue;
    const giftExpiresAt = giftClaimedAt + 12 * 3600_000;

    const player = db.get<{ id: string; username: string; specialUnlocked?: string }>(
      'SELECT id, username, specialUnlocked FROM players WHERE id = ?',
      playerId
    );
    if (!player) continue;

    const convertedRows = db.all<{ id: string; claimedAt: number; rewardSummary: string }>(
      `SELECT id, claimedAt, rewardSummary FROM car_dispatches
       WHERE playerId = ? AND status = 'CLAIMED'
         AND claimedAt >= ? AND claimedAt < ?
         AND rewardSummary LIKE '%（当前已有体验车，自动折现%'
       ORDER BY claimedAt ASC`,
      playerId, giftClaimedAt, giftExpiresAt
    );
    if (!convertedRows.length) continue;

    // 排除当时原本就持有其他派遣/非礼包体验车的正常折现场景
    let affectedDispatch: { id: string; claimedAt: number } | null = null;
    for (const d of convertedRows) {
      const hadPriorDispatchTemp = Boolean(db.get(
        `SELECT 1 FROM car_dispatches
         WHERE playerId = ? AND status = 'CLAIMED'
           AND claimedAt < ? AND claimedAt + 28800000 > ?
           AND rewardSummary LIKE '%喜提 % 小时%'
         LIMIT 1`,
        playerId, d.claimedAt, d.claimedAt
      ));
      if (hadPriorDispatchTemp) continue;
      const hadOtherNonGiftTemp = Boolean(db.get(
        `SELECT 1 FROM cars
         WHERE playerId = ? AND source != 'event_gift'
           AND expiresAt > ? AND createdAt <= ?
         LIMIT 1`,
        playerId, d.claimedAt, d.claimedAt
      ));
      if (hadOtherNonGiftTemp) continue;
      affectedDispatch = d;
      break;
    }
    if (!affectedDispatch) continue;

    const permRows = db.all<{ modelId: string }>('SELECT modelId FROM cars WHERE playerId = ? AND expiresAt = 0', playerId);
    let bestPrice = 32_800;
    for (const pr of permRows) {
      const p = catalogModelOf(pr).price;
      if (p > bestPrice) bestPrice = p;
    }
    const effPrice = computeSpecialEffectivePrice(bestPrice);
    const def = pickSpecial();

    db.run(
      'INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt, effectivePrice, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
      uid('car'), playerId, def.id, time, time + 8 * 3600_000, effPrice, 'dispatch'
    );

    const unlocked = [...new Set(String(player.specialUnlocked || '').split(',').filter(Boolean))];
    if (!unlocked.includes(def.id)) {
      unlocked.push(def.id);
      db.run('UPDATE players SET specialUnlocked = ? WHERE id = ?', unlocked.join(','), playerId);
    }

    db.run(
      `INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt)
       VALUES (?, 'DISPATCH_BONUS', ?, ?, NULL, NULL, ?, ?)`,
      uid('fd'),
      playerId,
      player.username,
      `🎁 系统补发：${player.username} 今日因圣诞雪橇礼包触发派遣体验车误折现，已补发 8 小时特殊限定车 ${def.skill.icon}「${def.name}」（原折现金币保留）！`,
      time
    );

    compensated.push({
      playerId,
      username: player.username,
      dispatchId: affectedDispatch.id,
      modelId: def.id,
      modelName: def.name
    });
  }
  return compensated;
}
