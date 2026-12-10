import {
  MINUTE_MS, SAFE_PARK_MINUTES, PRIME_SLOT_INDEX, TICKET_DAILY_FULL_LIMIT,
  parkingBoostBps, slotMultiplier, ticketHostReward
} from '../shared/economy';

interface PlayerRow {
  id: string;
  username: string;
  maxActiveCars: number;
  unlockedModels: string;
  dailyTicketDay: string;
  dailyTicketCount: number;
}

interface CarRow {
  id: string;
  playerId: string;
  modelId: string;
  parkedSlotId: string | null;
  parkedAt: number;
  lastSlotId: string | null;
  lastParkAt: number;
  lastSettleAt: number;
  settledMinutes: number;
  accruedCoin: number;
  factor: number;
}

interface SlotRow {
  id: string;
  playerId: string;
  index: number;
  lastTicketAt: number;
}

interface ParkingInput {
  carId?: unknown;
  slotId?: unknown;
  message?: unknown;
}

type SqlValue = string | number | null;
type CarModel = { name: string; fine8h: number };
type ExitReason = 'unpark' | 'ticket' | 'report' | 'shield';
type CarEffect = { effectType: string } | null;

interface Movement {
  type: 'movement';
  id: string;
  direction: 'in' | 'out';
  reason: 'park' | ExitReason;
  slotId: string;
  slotIndex: number;
  lotOwnerId: string;
  carId: string;
  carOwnerId: string;
  model: CarModel;
  by?: string;
  message?: string;
}

type ParkingEvent = Movement | { type: 'feed' } | {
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
    reportMinParkedMs: number;
    reportBigFishMs: number;
    reportEarlyFineRate: number;
    reportStreakMilestone: number;
    bigFineFeedThreshold: number;
  };
  uid(prefix: string): string;
  purgeExpiredCars(time: number): number;
  getActiveSlotCone(slotId: string, time: number): { message: string } | null;
  nextFleetExpansion(maxActive: number): { next: number } | null;
  playerPokedexBonus(unlocked: string): number;
  isHotspotHost(playerId: string, time: number): boolean;
  settleToWallet(car: CarRow, time: number): number;
  trimHistory(table: 'messages' | 'ledger', maxRows: number): void;
  recordExitCooldown(playerId: string, hostId: string, time: number): void;
  recordParkingHistory(slot: SlotRow, car: CarRow, username: string, time: number, income: number, fine: number, reason: ExitReason): void;
  releaseCar(carId: string): void;
  movement(slot: SlotRow, car: CarRow, direction: Movement['direction'], reason: Movement['reason']): Movement;
  sendSse(event: ParkingEvent, playerId?: string): void;
  localDayKey(time: number): string;
  triggerShieldEscape(slot: SlotRow, car: CarRow, actor: PlayerRow, time: number, action: 'ticket' | 'report'):
    { income: number; consolation: number } | null;
  getActiveCarEffect(carId: string, time: number): CarEffect;
  ticketPenalty(car: CarRow, time: number): { amount: number };
  applyInsuranceDiscount(rawFine: number, model: CarModel, effect: CarEffect): { fine: number; insured: boolean };
  modelOf(car: CarRow): CarModel;
  getTopRival(playerId: string): { id: string } | null;
  pushLedger(playerId: string, type: 'TICKET_FINE' | 'REPORT_FINE', amount: number, carId: string, time: number, counterparty: string | null): void;
  pushFeed(type: string, actorId: string, actorName: string, targetId: string | null, targetName: string | null, text: string, time: number): void;
}

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export function createParkingActions({
  db, limits, uid, purgeExpiredCars, getActiveSlotCone, nextFleetExpansion, playerPokedexBonus, isHotspotHost,
  settleToWallet, trimHistory, recordExitCooldown, recordParkingHistory, releaseCar, movement, sendSse,
  localDayKey, triggerShieldEscape, getActiveCarEffect, ticketPenalty, applyInsuranceDiscount, modelOf,
  getTopRival, pushLedger, pushFeed
}: ParkingDependencies) {
  function unparkCar(car: CarRow, time: number, username: string) {
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
    if (!slot) throw new Error('车辆引用的车位不存在');
    const income = settleToWallet(car, time);
    if (slot.playerId !== car.playerId) {
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, username, time, income, 0, 'unpark');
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
    const msg = String(input.message || '').trim().slice(0, 40);
    db.transaction(() => {
      db.run(`UPDATE cars SET parkedSlotId = ?, parkedAt = ?, lastSettleAt = ?, settledMinutes = 0,
        accruedCoin = 0, factor = ?, lastSlotId = ?, lastParkAt = ? WHERE id = ?`,
      slot.id, time, time, factor, slot.id, time, car.id);
      if (!self && msg) {
        db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)',
          uid('m'), player.id, slot.playerId, '【借停】' + msg, time);
        trimHistory('messages', limits.messagesMaxRows);
      }
    });
    const event = { ...movement(slot, car, 'in', 'park'), by: player.username, message: !self ? msg : '' };
    sendSse(event);
    return { self, isHotspot, isPrime, factor, event };
  }

  function unpark(player: PlayerRow, input: ParkingInput) {
    const result = db.transaction(() => {
      const car = db.get<CarRow>('SELECT * FROM cars WHERE id = ? AND playerId = ?', String(input.carId || ''), player.id);
      if (!car?.parkedSlotId) reject(409, '找不到这辆正在停放的车');
      if (input.slotId && input.slotId !== car.parkedSlotId) reject(409, '车辆位置已变化，请刷新');
      const returned = unparkCar(car, Date.now(), player.username);
      if (returned.income) trimHistory('ledger', limits.ledgerMaxRows);
      return returned;
    });
    sendSse(result.event);
    return result;
  }

  function unparkAll(player: PlayerRow) {
    const result = db.transaction(() => {
      const time = Date.now();
      const cars = db.all<CarRow>('SELECT * FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id);
      const events: ReturnType<typeof unparkCar>['event'][] = [];
      let income = 0;
      for (const car of cars) {
        const returned = unparkCar(car, time, player.username);
        income += returned.income;
        events.push(returned.event);
      }
      if (income) trimHistory('ledger', limits.ledgerMaxRows);
      return { count: events.length, income, events };
    });
    for (const event of result.events) sendSse(event);
    return result;
  }

  function ticket(player: PlayerRow, input: ParkingInput) {
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', String(input.slotId || ''));
    if (!slot) reject(400, '车位不存在');
    if (slot.playerId !== player.id) reject(403, '只能贴自己车位的条');
    const car = db.get<CarRow>('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
    if (!car || (input.carId && input.carId !== car.id)) reject(409, '车位上的车辆已变化');
    if (car.playerId === player.id) reject(400, '自己的车可以直接取回');
    const time = Date.now();
    if (time - car.parkedAt < SAFE_PARK_MINUTES * MINUTE_MS) {
      const left = Math.ceil((SAFE_PARK_MINUTES * MINUTE_MS - (time - car.parkedAt)) / MINUTE_MS);
      reject(400, '落位保护期内（10 分钟）不可贴条，还差 ' + left + ' 分钟');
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
        db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
        return { shielded: true as const, ...shieldRes };
      }
      const income = settleToWallet(car, time);
      const carEffect = getActiveCarEffect(car.id, time);
      const rawAmount = ticketPenalty(car, time).amount;
      const { fine: amount, insured } = applyInsuranceDiscount(rawAmount, modelOf(car), carEffect);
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
      const event = { ...movement(slot, car, 'out', 'shield'), by: player.username };
      sendSse(event);
      sendSse({ type: 'ticketed', reason: 'shield', by: player.username, modelName: event.model.name,
        fine: 0, income: txRes.income, message: '【你知道我爸是谁吗】生效，车辆已免罚平安回库！' }, car.playerId);
      sendSse({ type: 'feed' });
      return {
        shielded: true, fine: 0, hostReward: txRes.consolation, consolation: txRes.consolation,
        income: txRes.income, event, dailyTicketCount: prevTicketCount, dailyTicketLimit: TICKET_DAILY_FULL_LIMIT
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

  // 满 3 小时可举报，满 6 小时按全额罚金。罚金计入次日分红池。
  function report(player: PlayerRow, input: ParkingInput) {
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', String(input.slotId || ''));
    if (!slot) reject(400, '车位不存在');
    if (slot.playerId === player.id) reject(400, '自家车位请直接贴条');
    const car = db.get<CarRow>('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
    if (!car || (input.carId && input.carId !== car.id)) reject(409, '车位上的车辆已变化');
    if (car.playerId === player.id) reject(400, '不能举报自己的车');
    const time = Date.now();
    const parkedMs = time - car.parkedAt;
    if (parkedMs < limits.reportMinParkedMs) {
      const left = Math.ceil((limits.reportMinParkedMs - parkedMs) / MINUTE_MS);
      reject(400, '该车停放未满 3 小时（还差 ' + left + ' 分钟）');
    }
    const dayStart = new Date(time);
    dayStart.setHours(0, 0, 0, 0);
    const usedToday = db.get<{ c: number }>("SELECT count(*) AS c FROM reports WHERE reporterId = ? AND createdAt >= ? AND id NOT LIKE 'rb_%'",
      player.id, dayStart.getTime())?.c ?? 0;
    const isBigFish = parkedMs >= limits.reportBigFishMs;
    const txRes = db.transaction(() => {
      const shieldRes = triggerShieldEscape(slot, car, player, time, 'report');
      if (shieldRes) {
        db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
        return { shielded: true as const, ...shieldRes };
      }
      const income = settleToWallet(car, time);
      const carEffect = getActiveCarEffect(car.id, time);
      const base = ticketPenalty(car, time).amount;
      const scaled = isBigFish ? base : Math.round(base * limits.reportEarlyFineRate);
      const { fine: amount, insured } = applyInsuranceDiscount(scaled, modelOf(car), carEffect);
      const carOwner = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId);
      if (amount > 0) {
        db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
        pushLedger(car.playerId, 'REPORT_FINE', -amount, car.id, time, player.username);
      }
      if (usedToday + 1 === limits.reportStreakMilestone) {
        pushFeed('REPORT_STREAK', player.id, player.username, null, null,
          `${player.username} 今日已完成 ${limits.reportStreakMilestone} 次举报，达成社区秩序五杀！`, time);
      } else if (amount >= limits.bigFineFeedThreshold) {
        pushFeed('BIG_REPORT', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 举报了 ${carOwner?.username || '好友'} 的${isBigFish ? '大肥鱼 ' : '超时 '}${modelOf(car).name}，${amount.toLocaleString('zh-CN')} 金币充公入池`, time);
      }
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'report');
      releaseCar(car.id);
      db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
      db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount) VALUES (?, ?, ?, ?, ?, ?, ?)',
        uid('r'), player.id, car.playerId, slot.playerId, slot.id, time, amount);
      trimHistory('ledger', limits.ledgerMaxRows);
      return { shielded: false as const, amount, insured, income };
    });
    if (txRes.shielded) {
      const event = { ...movement(slot, car, 'out', 'shield'), by: player.username };
      sendSse(event);
      sendSse({ type: 'ticketed', reason: 'shield', by: player.username, modelName: event.model.name,
        fine: 0, income: txRes.income, message: '【你知道我爸是谁吗】生效，车辆已免罚平安回库！' }, car.playerId);
      sendSse({ type: 'feed' });
      return {
        shielded: true, fine: 0, consolation: txRes.consolation, income: txRes.income,
        isBigFish, event, todayCount: usedToday, creditsLeft: null
      };
    }
    const { amount: fine, insured, income } = txRes;
    const event = { ...movement(slot, car, 'out', 'report'), by: player.username };
    sendSse(event);
    sendSse({ type: 'ticketed', by: player.username + '（举报）', fine, income,
      message: insured ? '违停保单生效帮你砍掉了 60% 罚单！' : '你的车被其他玩家举报赶走，罚款已充公进入次日奖池' }, car.playerId);
    if (usedToday + 1 === limits.reportStreakMilestone || fine >= limits.bigFineFeedThreshold) sendSse({ type: 'feed' });
    return { shielded: false, insured, fine, income, isBigFish, event, todayCount: usedToday + 1, creditsLeft: null };
  }

  return { park, unpark, unparkAll, ticket, report };
}
