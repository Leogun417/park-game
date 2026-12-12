import { VALET_HOURS, VALET_LIMIT, valetRemaining } from '../shared/valet';
import { reportPoolBasis } from '../shared/report-pool';
import {
  INSURE_REPORT_IMMUNE_MINUTES, MINUTE_MS, PRIME_SLOT_INDEX, TICKET_DAILY_FULL_LIMIT,
  enforcementQuote, parkingBoostBps, reportThresholds, safeParkMinutes, slotMultiplier, ticketHostReward
} from '../shared/economy';

import type { CarRow, SlotRow } from './service-types';

interface PlayerRow {
  id: string;
  username: string;
  maxActiveCars: number;
  unlockedModels: string;
  valetDay: string;
  valetUsed: number;
  dailyTicketDay: string;
  dailyTicketCount: number;
}

interface ParkingInput {
  valetHours?: unknown;
  parkingId?: unknown;
  parkingIds?: unknown;
  carId?: unknown;
  slotId?: unknown;
  message?: unknown;
}

type SqlValue = string | number | null;
type CarModel = { inc8h: number; name: string; fine8h: number; style?: string };
type ExitReason = 'unpark' | 'ticket' | 'report' | 'shield';
type CarEffect = { effectType: string; expiresAt: number } | null;

interface Movement {
  type: 'movement';
  id: string;
  direction: 'in' | 'out';
  reason: 'park' | ExitReason;
  slotId: string;
  slotIndex: number;
  lotOwnerId: string;
  parkingId: string | null;
  carId: string;
  carOwnerId: string;
  model: CarModel;
  by?: string;
  message?: string;
}

type ParkingEvent = Movement | { type: 'feed' } | { type: 'refresh' } | {
  type: 'ticketed';
  reason?: 'ticket' | 'shield';
  by: string;
  modelName?: string;
  fine: number;
  income: number;
  message: string;
};

interface ParkingDependencies {
  db: {
    get<T>(sql: string, ...params: SqlValue[]): T | undefined;
    all<T>(sql: string, ...params: SqlValue[]): T[];
    run(sql: string, ...params: SqlValue[]): unknown;
    transaction<T>(work: () => T): T;
  };
  limits: {
    parkCooldownMs: number;
    ticketCooldownMs: number;
    ledgerMaxRows: number;
    messagesMaxRows: number;
    historyMaxRows: number;
    reportMinParkedMs: number;
    reportBigFishMs: number;
    reportCooldownMs: number;
    reportFailCooldownMs: number;
    reportEarlyFineRate: number;
    reportStreakMilestone: number;
    bigFineFeedThreshold: number;
  };
  uid(prefix: string): string;
  randomInt(min: number, max: number): number;
  purgeExpiredCars(time: number): number;
  getActiveSlotCone(slotId: string, time: number): { message: string } | null;
  nextFleetExpansion(maxActive: number): { next: number } | null;
  playerPokedexBonus(unlocked: string): number;
  isHotspotHost(playerId: string, time: number): boolean;
  settleToWallet(car: CarRow, time: number): number;
  trimHistory(table: 'messages' | 'ledger' | 'parking_history', maxRows: number): void;
  recordExitCooldown(playerId: string, hostId: string, time: number): void;
  recordParkingHistory(slot: SlotRow, car: CarRow, username: string, time: number, income: number, fine: number, reason: ExitReason, skipTrim?: boolean): void;
  releaseCar(carId: string): void;
  movement(slot: SlotRow, car: CarRow, direction: Movement['direction'], reason: Movement['reason']): Movement;
  sendSse(event: ParkingEvent, playerId?: string): void;
  localDayKey(time: number): string;
  beijingDayStartMs(time: number): number;
  triggerShieldEscape(slot: SlotRow, car: CarRow, actor: PlayerRow, time: number, action: 'ticket' | 'report'):
    { income: number; consolation: number; shieldActive: boolean; shieldExpiresAt: number } | null;
  getActiveCarEffect(carId: string, time: number): CarEffect;
  modelOf(car: CarRow): CarModel;
  getTopRival(playerId: string): { id: string } | null;
  pushLedger(playerId: string, type: 'TICKET_FINE' | 'REPORT_FINE' | 'REPORT_REWARD', amount: number, carId: string, time: number, counterparty: string | null): void;
  pushFeed(type: string, actorId: string, actorName: string, targetId: string | null, targetName: string | null, text: string, time: number): void;
}

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export function createParkingActions({
  db, limits, uid, randomInt, purgeExpiredCars, getActiveSlotCone, nextFleetExpansion, playerPokedexBonus, isHotspotHost,
  settleToWallet, trimHistory, recordExitCooldown, recordParkingHistory, releaseCar, movement, sendSse,
  localDayKey, beijingDayStartMs, triggerShieldEscape, getActiveCarEffect, modelOf,
  getTopRival, pushLedger, pushFeed
}: ParkingDependencies) {
  function unparkCar(car: CarRow, time: number, username: string, skipHistoryTrim = false) {
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
    if (!slot) throw new Error('车辆引用的车位不存在');
    const income = settleToWallet(car, time);
    if (slot.playerId !== car.playerId) {
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, username, time, income, 0, 'unpark', skipHistoryTrim);
    }
    releaseCar(car.id);
    const event = { ...movement(slot, car, 'out', 'unpark'), by: username };
    return { income, event };
  }

  function park(player: PlayerRow, input: ParkingInput) {
    const time = Date.now();
    purgeExpiredCars(time);
    const car = db.get<CarRow>('SELECT * FROM cars WHERE id = ? AND playerId = ?', String(input.carId || ''), player.id);
    if (!car) reject(400, '没有这辆车（或活动体验车已到期回收）');
    if (car.parkedSlotId) reject(409, '这辆车已经停着了');
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', String(input.slotId || ''));
    if (!slot) reject(400, '车位不存在');
    if (db.get('SELECT 1 FROM cars WHERE parkedSlotId = ?', slot.id)) reject(409, '车位已被占用');
    const cone = getActiveSlotCone(slot.id, time);
    if (cone) reject(409, '该车位已被路霸反光锥锁定：「' + cone.message + '」');
    const activeCount = db.get<{ c: number }>('SELECT count(*) AS c FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id)?.c ?? 0;
    const maxActive = player.maxActiveCars || 2;
    if (activeCount >= maxActive) {
      const nextExp = nextFleetExpansion(maxActive);
      reject(409, '同时最多派出 ' + maxActive + ' 辆车' + (nextExp ? '（可在车库解锁第 ' + nextExp.next + ' 辆出车名额）' : ''));
    }
    const self = slot.playerId === player.id;
    const today = localDayKey(time);
    const left = valetRemaining(player, today);
    let valetAt = 0;
    if (input.valetHours !== undefined) {
      if (self) reject(400, '只能在朋友车位预约代驾');
      if (typeof input.valetHours !== 'number' || !VALET_HOURS.includes(input.valetHours)) {
        reject(400, '代驾仅支持 4、6 或 8 小时');
      }
      if (!left) reject(409, '今日代驾次数已用完');
      valetAt = time + input.valetHours * 60 * MINUTE_MS;
      if (car.expiresAt && car.expiresAt <= valetAt) reject(400, '体验车剩余有效期必须长于预约时长');
    }
    if (!self) {
      const cd = db.get<{ untilAt: number }>('SELECT untilAt FROM lot_cooldowns WHERE playerId = ? AND hostId = ?', player.id, slot.playerId);
      if (cd && cd.untilAt > time) {
        const leftSec = Math.ceil((cd.untilAt - time) / 1000);
        const min = Math.floor(leftSec / 60);
        const sec = leftSec % 60;
        const leftText = min > 0 ? (min + ' 分 ' + (sec ? sec + ' 秒' : '')) : (sec + ' 秒');
        reject(400, '刚从该停车场驶离，需冷却 ' + leftText + ' 后才能再次停入');
      }
    } else if (car.lastSlotId === slot.id && time - car.lastParkAt < limits.parkCooldownMs) {
      reject(400, '同一车位 60 秒冷却中');
    }
    const bonusPct = playerPokedexBonus(player.unlockedModels);
    const isHotspot = !self && isHotspotHost(slot.playerId, time);
    const isPrime = !self && slot.index === PRIME_SLOT_INDEX;
    const factor = self ? 0 : parkingBoostBps(slotMultiplier(isHotspot, isPrime), bonusPct);
    const parkingId = uid('park');
    const msg = String(input.message || '').trim().slice(0, 40);
    db.transaction(() => {
      if (valetAt) {
        db.run('UPDATE players SET valetDay = ?, valetUsed = ? WHERE id = ?', today, VALET_LIMIT - left + 1, player.id);
      }
      db.run(`UPDATE cars SET valetAt = ?, parkingId = ?, parkedSlotId = ?, parkedAt = ?, lastSettleAt = ?, settledMinutes = 0,
        accruedCoin = 0, factor = ?, lastSlotId = ?, lastParkAt = ? WHERE id = ?`,
      valetAt, parkingId, slot.id, time, time, factor, slot.id, time, car.id);
      if (!self && msg) {
        db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)',
          uid('m'), player.id, slot.playerId, '【借停】' + msg, time);
        trimHistory('messages', limits.messagesMaxRows);
      }
    });
    const event = { ...movement(slot, { ...car, parkingId, valetAt }, 'in', 'park'), by: player.username, message: !self ? msg : '' };
    sendSse(event);
    return { parkingId, valetAt, self, isHotspot, isPrime, factor, event };
  }

  function unpark(player: PlayerRow, input: ParkingInput) {
    const time = Date.now();
    purgeExpiredCars(time);
    const result = db.transaction(() => {
      const car = db.get<CarRow>('SELECT * FROM cars WHERE id = ? AND playerId = ?', String(input.carId || ''), player.id);
      if (!car?.parkedSlotId || !car.parkingId || input.parkingId !== car.parkingId) reject(409, '停放状态已变化，请刷新');
      if (input.slotId && input.slotId !== car.parkedSlotId) reject(409, '车辆位置已变化，请刷新');
      const returned = unparkCar(car, time, player.username);
      if (returned.income) trimHistory('ledger', limits.ledgerMaxRows);
      return returned;
    });
    sendSse(result.event);
    return result;
  }

  function unparkAll(player: PlayerRow, input: ParkingInput) {
    const time = Date.now();
    purgeExpiredCars(time);
    const result = db.transaction(() => {
      const cars = db.all<CarRow>('SELECT * FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id);
      const ids = input.parkingIds;
      if (!Array.isArray(ids) || ids.length !== cars.length || cars.some(car => !car.parkingId || !ids.includes(car.parkingId))) {
        reject(409, '停放状态已变化，请刷新');
      }
      const events: ReturnType<typeof unparkCar>['event'][] = [];
      let income = 0;
      for (const car of cars) {
        const returned = unparkCar(car, time, player.username, true);
        income += returned.income;
        events.push(returned.event);
      }
      if (income) trimHistory('ledger', limits.ledgerMaxRows);
      if (events.length) trimHistory('parking_history', limits.historyMaxRows);
      return { count: events.length, income, events };
    });
    for (const event of result.events) sendSse(event);
    return result;
  }

  function ticket(player: PlayerRow, input: ParkingInput) {
    const time = Date.now();
    purgeExpiredCars(time);
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', String(input.slotId || ''));
    if (!slot) reject(400, '车位不存在');
    if (slot.playerId !== player.id) reject(403, '只能贴自己车位的条');
    const car = db.get<CarRow>('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
    if (!car?.parkingId || input.parkingId !== car.parkingId || input.carId !== car.id) reject(409, '停放状态已变化，请刷新');
    if (car.playerId === player.id) reject(400, '自己的车可以直接取回');
    const activeEffect = getActiveCarEffect(car.id, time);
    if (activeEffect?.effectType === 'SHIELD_ACTIVE') {
      const leftMin = Math.max(1, Math.ceil((activeEffect.expiresAt - time) / MINUTE_MS));
      reject(409, '该车【你知道我爸是谁吗】金牌护盾生效中，免疫贴条与举报（还剩约 ' + leftMin + ' 分钟满 8h）');
    }
    const safeMin = safeParkMinutes(modelOf(car).style);
    if (time - car.parkedAt < safeMin * MINUTE_MS) {
      const left = Math.ceil((safeMin * MINUTE_MS - (time - car.parkedAt)) / MINUTE_MS);
      reject(400, '落位保护期内（' + safeMin + ' 分钟）不可贴条，还差 ' + left + ' 分钟');
    }
    if (slot.lastTicketAt && time - slot.lastTicketAt < limits.ticketCooldownMs) {
      const leftSec = Math.ceil((limits.ticketCooldownMs - (time - slot.lastTicketAt)) / 1000);
      reject(400, '贴条冷却中（还剩 ' + leftSec + ' 秒）');
    }
    const msg = String(input.message || '').trim().slice(0, 80);
    const todayKey = localDayKey(time);
    const prevTicketCount = player.dailyTicketDay === todayKey ? (player.dailyTicketCount || 0) : 0;
    const txRes = db.transaction(() => {
      const shieldRes = triggerShieldEscape(slot, car, player, time, 'ticket');
      if (shieldRes) {
        return { shielded: true as const, ...shieldRes };
      }
      const income = settleToWallet(car, time);
      const { hostFine: amount, insured } = enforcementQuote({
        ...modelOf(car), parkedMs: time - car.parkedAt, boostBps: car.factor, income,
        insured: activeEffect?.effectType === 'INSURE'
      });
      const hostReward = ticketHostReward(amount, prevTicketCount);
      const taxBurned = Math.max(0, amount - hostReward);
      const carOwner = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId);
      if (amount > 0) {
        db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
        pushLedger(car.playerId, 'TICKET_FINE', -amount, car.id, time, player.username);
      }
      if (hostReward > 0) {
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', hostReward, player.id);
        pushLedger(player.id, 'TICKET_FINE', hostReward, car.id, time, carOwner?.username ?? null);
      }
      db.run('UPDATE players SET dailyTicketCount = ?, dailyTicketDay = ? WHERE id = ?',
        prevTicketCount + 1, todayKey, player.id);
      if (msg) {
        db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)', uid('m'), player.id, car.playerId, msg, time);
        trimHistory('messages', limits.messagesMaxRows);
      }
      const topRival = getTopRival(player.id);
      const isRevenge = Boolean(topRival && topRival.id === car.playerId && amount >= limits.bigFineFeedThreshold);
      if (isRevenge) {
        pushFeed('REVENGE_TICKET', player.id, player.username, car.playerId, carOwner?.username || null,
          `⚔️ 君子报仇！${player.username} 反手给头号宿敌 ${carOwner?.username || '好友'} 的 ${modelOf(car).name} 贴了大条（罚金 ${amount.toLocaleString('zh-CN')}，到手 ${hostReward.toLocaleString('zh-CN')}）！`, time);
      } else if (amount >= limits.bigFineFeedThreshold) {
        pushFeed('BIG_TICKET', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 给 ${carOwner?.username || '好友'} 的 ${modelOf(car).name} 贴了大条（罚金 ${amount.toLocaleString('zh-CN')}，到手 ${hostReward.toLocaleString('zh-CN')}）`, time);
      }
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'ticket');
      releaseCar(car.id);
      db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
      trimHistory('ledger', limits.ledgerMaxRows);
      return { shielded: false as const, amount, hostReward, taxBurned, insured, isRevenge, income };
    });
    if (txRes.shielded) {
      sendSse({ type: 'refresh' });
      sendSse({ type: 'ticketed', reason: 'shield', by: player.username, modelName: modelOf(car).name,
        fine: 0, income: 0, message: '【你知道我爸是谁吗】免疫本次贴条并开启金牌护盾，安全停满 8 小时！' }, car.playerId);
      sendSse({ type: 'feed' });
      return {
        shielded: true, shieldActive: true, shieldExpiresAt: txRes.shieldExpiresAt,
        fine: 0, hostReward: txRes.consolation, consolation: txRes.consolation,
        income: 0, dailyTicketCount: prevTicketCount, dailyTicketLimit: TICKET_DAILY_FULL_LIMIT
      };
    }
    const { amount: fine, hostReward, taxBurned, insured, isRevenge, income } = txRes;
    const event = { ...movement(slot, car, 'out', 'ticket'), by: player.username };
    sendSse(event);
    sendSse({ type: 'ticketed', reason: 'ticket', by: player.username, modelName: event.model.name,
      fine, income, message: (insured ? '【违停险减免60%】' : '') + msg }, car.playerId);
    if (fine >= limits.bigFineFeedThreshold) sendSse({ type: 'feed' });
    return {
      shielded: false, insured, isRevenge, fine, hostReward, taxBurned, income, event,
      dailyTicketCount: prevTicketCount + 1, dailyTicketLimit: TICKET_DAILY_FULL_LIMIT
    };
  }

  // 满 3 小时可举报：3–6h 充公折算 50%→100%，6h+ 全额且享 1.15×→1.50× 养鱼贡献权重；免费举报冷却 30 分钟
  function report(player: PlayerRow, input: ParkingInput) {
    const time = Date.now();
    purgeExpiredCars(time);
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', String(input.slotId || ''));
    if (!slot) reject(400, '车位不存在');
    if (slot.playerId === player.id) reject(400, '自家车位请直接贴条');
    const car = db.get<CarRow>('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
    if (!car?.parkingId || input.parkingId !== car.parkingId || input.carId !== car.id) reject(409, '停放状态已变化，请刷新');
    if (car.playerId === player.id) reject(400, '不能举报自己的车');
    const parkedMs = time - car.parkedAt;
    const isPrime = slot.index === PRIME_SLOT_INDEX;
    const carModel = modelOf(car);
    const thresholds = reportThresholds(carModel.style, isPrime);
    const minParkedMs = thresholds.minMinutes * MINUTE_MS;
    if (parkedMs < minParkedMs) {
      const left = Math.ceil((minParkedMs - parkedMs) / MINUTE_MS);
      const minH = Number((thresholds.minMinutes / 60).toFixed(1));
      const tags = [carModel.style === 'S' ? '🛡️稳健车' : '', !isPrime ? '🌿低调位' : ''].filter(Boolean).join('+');
      reject(400, (tags ? tags + '保护中，' : '') + '该车需停满 ' + minH + ' 小时才可举报（还差 ' + left + ' 分钟）');
    }
    const activeEffect = getActiveCarEffect(car.id, time);
    if (activeEffect?.effectType === 'SHIELD_ACTIVE') {
      const leftMin = Math.max(1, Math.ceil((activeEffect.expiresAt - time) / MINUTE_MS));
      reject(409, '该车【你知道我爸是谁吗】金牌护盾生效中，免疫贴条与举报（还剩约 ' + leftMin + ' 分钟满 8h）');
    }
    const insureImmuneMs = INSURE_REPORT_IMMUNE_MINUTES * MINUTE_MS;
    if (activeEffect?.effectType === 'INSURE' && parkedMs < insureImmuneMs) {
      const leftMin = Math.max(1, Math.ceil((insureImmuneMs - parkedMs) / MINUTE_MS));
      reject(409, '🧾 该车已投保「防破防违停险」，停满 6 小时前免疫路人免费举报（还差约 ' + leftMin + ' 分钟；可用「随手拍加急单」破除）');
    }
    const lastReportAt = db.get<{ lastAt: number | null }>(
      "SELECT max(createdAt) AS lastAt FROM reports WHERE reporterId = ? AND id NOT LIKE 'rb_%'",
      player.id
    )?.lastAt ?? 0;
    const successCdUntil = lastReportAt ? lastReportAt + limits.reportCooldownMs : 0;
    const failCdKey = 'report_fail:' + player.id;
    const failCdUntil = db.get<{ expiresAt: number }>(
      "SELECT expiresAt FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_FAIL_CD' AND expiresAt > ?",
      failCdKey, time
    )?.expiresAt ?? 0;
    if (successCdUntil > time) {
      const leftMin = Math.max(1, Math.ceil((successCdUntil - time) / MINUTE_MS));
      reject(429, '免费举报冷却中（还剩 ' + leftMin + ' 分钟），可用「随手拍加急单」无视冷却出击');
    }
    if (failCdUntil > time) {
      const leftMin = Math.max(1, Math.ceil((failCdUntil - time) / MINUTE_MS));
      reject(429, '刚早报翻车冷静中（还剩 ' + leftMin + ' 分钟），可用「随手拍加急单」100% 必成出击');
    }
    const dayStartMs = beijingDayStartMs(time);
    const usedToday = db.get<{ c: number }>("SELECT count(*) AS c FROM reports WHERE reporterId = ? AND createdAt >= ? AND id NOT LIKE 'rb_%'",
      player.id, dayStartMs)?.c ?? 0;
    const quoteOpts = { ...carModel, parkedMs, isPrime, boostBps: car.factor, insured: activeEffect?.effectType === 'INSURE' };
    const previewQuote = enforcementQuote(quoteOpts).report;
    const isBigFish = previewQuote.isBigFish;

    // 仅在早报阶段（minMinutes → fullMinutes）存在「证据不足」翻车概率（55%→100%）；满大肥鱼线永远 100% 必成！
    // 失败时不扣钱、不给车主发钱、不触动暗盾，仅触发 5 分钟短冷却并发一条朋友圈搞笑播报
    if (previewQuote.successRate < 1 && randomInt(0, 10000) / 10000 >= previewQuote.successRate) {
      const carOwner = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId);
      const ownerName = carOwner?.username || '好友';
      const modelName = carModel.name;
      const funnyLines = [
        `📸 拍糊了！${player.username} 试图早报 ${ownerName} 的 ${modelName}，交警回复「像素太低看不清车牌，再盯会儿吧」`,
        `🕵️ 证据不足！${player.username} 急着举报 ${ownerName} 的 ${modelName} 被交警退回：「不够肥，养大点再来拍！」`,
        `😅 打草惊蛇！${player.username} 举报 ${ownerName} 的 ${modelName} 翻车了，交警表示「才停一会不算违停，先冷静 5 分钟」`,
        `🪫 翻车现场！${player.username} 冲去举报 ${ownerName} 的 ${modelName}，结果手机没电证据丢了，白跑一趟`
      ];
      const feedText = funnyLines[randomInt(0, funnyLines.length)];
      const failUntil = time + limits.reportFailCooldownMs;
      db.transaction(() => {
        db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_FAIL_CD'", failCdKey);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'pair', ?, ?, 'REPORT_FAIL_CD', '{}', ?, ?)`,
        uid('ef'), failCdKey, player.id, failUntil, time);
        pushFeed('REPORT_FAIL', player.id, player.username, car.playerId, ownerName, feedText, time);
      });
      sendSse({ type: 'feed' });
      const bigFishH = Number((thresholds.fullMinutes / 60).toFixed(1));
      return {
        failed: true, shielded: false, fine: 0, instantReward: 0, income: 0,
        isBigFish: false, successRate: previewQuote.successRate,
        todayCount: usedToday, creditsLeft: null,
        reportCooldownUntil: failUntil,
        message: '证据模糊举报失败（当前成功率 ' + Math.round(previewQuote.successRate * 100) + '%），冷静 5 分钟后再盯，或养到 ' + bigFishH + 'h+ 100% 必成！'
      };
    }

    const txRes = db.transaction(() => {
      const shieldRes = triggerShieldEscape(slot, car, player, time, 'report');
      if (shieldRes) {
        return { shielded: true as const, ...shieldRes };
      }
      const income = settleToWallet(car, time);
      const { report: quote, insured } = enforcementQuote({ ...quoteOpts, income });
      const amount = quote.fine;
      const instantReward = quote.instantReward;
      const poolBasis = reportPoolBasis(amount, instantReward);
      const carOwner = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId);
      const poolCredit = isBigFish ? Math.round(poolBasis * quote.creditMultiplier) : 0;
      if (amount > 0) {
        db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
        pushLedger(car.playerId, 'REPORT_FINE', -amount, car.id, time, player.username);
      }
      if (instantReward > 0) {
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', instantReward, player.id);
        pushLedger(player.id, 'REPORT_REWARD', instantReward, car.id, time, carOwner?.username || null);
      }
      if (usedToday + 1 === limits.reportStreakMilestone) {
        pushFeed('REPORT_STREAK', player.id, player.username, null, null,
          `${player.username} 今日已完成 ${limits.reportStreakMilestone} 次举报，达成社区秩序五杀！`, time);
      } else if (amount >= limits.bigFineFeedThreshold) {
        pushFeed('BIG_REPORT', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 举报了 ${carOwner?.username || '好友'} 的${isBigFish ? '大肥鱼 ' : '超时 '}${modelOf(car).name}（扣罚 ${amount.toLocaleString('zh-CN')}，现场赏金 +${instantReward.toLocaleString('zh-CN')}）`, time);
      }
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'report');
      releaseCar(car.id);
      db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
      db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        uid('r'), player.id, car.playerId, slot.playerId, slot.id, time, poolBasis, poolCredit);
      trimHistory('ledger', limits.ledgerMaxRows);
      return {
        shielded: false as const, amount, insured, income, instantReward,
        instantRewardRate: quote.instantRewardRate, fineRate: quote.fineRate,
        creditMultiplier: quote.creditMultiplier, poolCredit
      };
    });
    if (txRes.shielded) {
      sendSse({ type: 'refresh' });
      sendSse({ type: 'ticketed', reason: 'shield', by: player.username + '（举报）', modelName: modelOf(car).name,
        fine: 0, income: 0, message: '【你知道我爸是谁吗】免疫本次举报并开启金牌护盾，安全停满 8 小时！' }, car.playerId);
      sendSse({ type: 'feed' });
      return {
        shielded: true, shieldActive: true, shieldExpiresAt: txRes.shieldExpiresAt,
        fine: 0, instantReward: 0, consolation: txRes.consolation, income: 0,
        isBigFish, todayCount: usedToday, creditsLeft: null
      };
    }
    const { amount: fine, insured, income, instantReward, instantRewardRate, fineRate, creditMultiplier, poolCredit } = txRes;
    const event = { ...movement(slot, car, 'out', 'report'), by: player.username };
    sendSse(event);
    sendSse({ type: 'ticketed', by: player.username + '（举报）', fine, income,
      message: insured ? '违停保单生效帮你砍掉了 60% 罚单！（停车收益已照常入账）' : '你的车被其他玩家举报赶走（停车收益已照常入账，罚单已扣除）' }, car.playerId);
    if (usedToday + 1 === limits.reportStreakMilestone || fine >= limits.bigFineFeedThreshold) sendSse({ type: 'feed' });
    return {
      shielded: false, insured, fine, instantReward, instantRewardRate, fineRate, creditMultiplier, poolCredit,
      income, isBigFish, event, todayCount: usedToday + 1, creditsLeft: null,
      reportCooldownUntil: time + limits.reportCooldownMs
    };
  }

  return { park, unpark, unparkAll, ticket, report };
}
