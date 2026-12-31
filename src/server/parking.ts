import { VALET_HOURS, VALET_LIMIT, VALET_MODES, valetRemaining, type ValetMode } from '../shared/valet';
import {
  INSURE_REPORT_IMMUNE_MINUTES, MINUTE_MS, PRIME_SLOT_INDEX, TICKET_DAILY_FULL_LIMIT,
  applyReportPrd, coffeeReportSuccessRate, enforcementQuote, nextReportLuckBps,
  nightReportProfile, parkingBoostBps, reportThresholds, safeParkMinutes, slotMultiplier, ticketHostReward
} from '../shared/economy';
import { poolCoins } from '../shared/report-pool';
import { PUBLIC_LOT_STATUS_DRAINING, PUBLIC_LOT_STATUS_OPEN, isPublicLotId } from '../shared/public-lots';
import {
  SPECIAL_MODEL_MAP, isNoiseTaxActive, isStinkActive, specialModsForCar
} from '../shared/special-cars';
import { DRIFT_CHARM_IMMUNE_MINUTES } from './rules';

import type { CarRow, SlotRow } from './service-types';

interface PlayerRow {
  id: string;
  username: string;
  maxActiveCars: number;
  unlockedModels: string;
  valetDay: string;
  valetUsed: number;
  escortDiscountLeft?: number;
  escortExpiresAt?: number;
  escortCooldownUntil?: number;
  valetVoucherExpiresAt?: number;
  dailyTicketDay: string;
  dailyTicketCount: number;
  reportFailDay?: string;
  reportFailCount?: number;
  reportLuckBps?: number;
  reportCdClearedAt?: number;
}

interface ParkingInput {
  reportStage?: unknown;
  valetHours?: unknown;
  valetMode?: unknown;
  useValetVip?: unknown;
  useWaiver?: unknown;
  parkingId?: unknown;
  parkingIds?: unknown;
  carId?: unknown;
  slotId?: unknown;
  message?: unknown;
  moveFrom?: unknown;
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
  nightRelocated?: boolean;
  relocateHostName?: string;
  relocateSlotIndex?: number;
  message: string;
};

interface ParkingDependencies {
  db: {
    get<T>(sql: string, ...params: SqlValue[]): T | undefined;
    all<T>(sql: string, ...params: SqlValue[]): T[];
    run(sql: string, ...params: SqlValue[]): { changes: number | bigint };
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
  fleetEconomyIndex(id: string, cap: number): number;
  uid(prefix: string): string;
  randomInt(min: number, max: number): number;
  purgeExpiredCars(time: number): number;
  getActiveSlotCone(slotId: string, time: number): { id: string; ownerId: string; mode?: string; message: string } | null;
  hasActiveEscort(playerId: string, time: number): boolean;
  maybeTriggerEscort(carOwnerId: string, time: number): boolean;
  settleSafeExitPerks(car: CarRow, slot: SlotRow, gross: number, exitTime: number, ownerUsername: string): { visitorBonus: number; shieldRefund: number };
  nextFleetExpansion(maxActive: number): { next: number } | null;
  playerPokedexBonus(unlocked: string): number;
  isHotspotHost(playerId: string, time: number): boolean;
  getHotspotIds?: (time: number) => Set<string>;
  findValetRelocateSlot?: (playerId: string, oldHostId: string, time: number, hotspotIds?: ReadonlySet<string>) => SlotRow | null;
  settleToWallet(car: CarRow, time: number): number;
  settleNightCruiseBonus?: (car: CarRow, slot: SlotRow | null | undefined, baseIncome: number, exitTime: number) => number;
  trimHistory(table: 'messages' | 'ledger' | 'parking_history', maxRows: number): void;
  recordExitCooldown(playerId: string, hostId: string, time: number): void;
  recordParkingHistory(slot: SlotRow, car: CarRow, username: string, time: number, income: number, fine: number, reason: ExitReason, skipTrim?: boolean): void;
  recordTicketFine(hostId: string, visitorId: string, fine: number, time: number): void;
  releaseCar(carId: string): void;
  movement(slot: SlotRow, car: CarRow, direction: Movement['direction'], reason: Movement['reason']): Movement;
  sendSse(event: ParkingEvent, playerId?: string): void;
  localDayKey(time: number): string;
  beijingDayStartMs(time: number): number;
  triggerShieldEscape(slot: SlotRow, car: CarRow, actor: PlayerRow, time: number, action: 'ticket' | 'report'):
    { income: number; consolation: number; shieldActive: boolean; shieldExpiresAt: number } | null;
  getActiveCarEffect(carId: string, time: number): CarEffect;
  modelOf(car: CarRow): CarModel;
  getTopRival(playerId: string): { id: string; totalFine: number } | null;
  pushLedger(playerId: string, type: 'TICKET_FINE' | 'REPORT_FINE' | 'REPORT_REWARD' | 'REPORT_FAILURE' | 'REPORT_COMPENSATION' | 'SKILL_BONUS', amount: number, carId: string, time: number, counterparty?: string | null): void;
  recordMunicipalIncome(sourceType: 'TICKET_TAX' | 'REPORT_TAX' | 'BOUNTY_TAX' | 'REPORT_FAIL_PENALTY', amount: number, actorId: string | null, refId: string | null, time: number, note?: string): void;
  pushFeed(type: string, actorId: string, actorName: string, targetId: string | null, targetName: string | null, text: string, time: number): void;
  syncPublicLots?: (now?: number, options?: { broadcast?: boolean }) => unknown;
  onFastEvictRepark?: (playerId: string, deltaMs: number, now: number) => void;
}

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export function createParkingActions({
  db, limits, fleetEconomyIndex, uid, randomInt, purgeExpiredCars, getActiveSlotCone, hasActiveEscort, maybeTriggerEscort, settleSafeExitPerks, nextFleetExpansion, playerPokedexBonus, isHotspotHost, getHotspotIds, findValetRelocateSlot,
  settleToWallet, settleNightCruiseBonus, trimHistory, recordExitCooldown, recordParkingHistory, recordTicketFine, releaseCar, movement, sendSse,
  localDayKey, beijingDayStartMs, triggerShieldEscape, getActiveCarEffect, modelOf,
  getTopRival, pushLedger, recordMunicipalIncome, pushFeed, syncPublicLots, onFastEvictRepark
}: ParkingDependencies) {
  function maybeNightRelocate(car: CarRow, oldSlot: SlotRow, time: number, hotspotIds?: ReadonlySet<string>) {
    const night = nightReportProfile(time);
    if (!night.isNight || night.relocateRate <= 0) return null;
    if (car.expiresAt && car.expiresAt <= time) return null;
    if (randomInt(0, 10000) / 10000 >= night.relocateRate) return null;
    const nextSlot = findValetRelocateSlot?.(car.playerId, oldSlot.playerId, time, hotspotIds) ?? null;
    if (!nextSlot) return null;
    const ownerRow = db.get<{ unlockedModels: string }>('SELECT unlockedModels FROM players WHERE id = ?', car.playerId);
    const bonusPct = playerPokedexBonus(ownerRow?.unlockedModels || '');
    const isPublic = isPublicLotId(nextSlot.playerId);
    const isHot = !isPublic && (hotspotIds ? hotspotIds.has(nextSlot.playerId) : isHotspotHost(nextSlot.playerId, time));
    const isPrime = !isPublic && nextSlot.index === PRIME_SLOT_INDEX;
    const factor = parkingBoostBps(slotMultiplier(isHot, isPrime, isPublic), bonusPct);
    const newParkingId = uid('park');
    db.run(`UPDATE cars SET valetAt = 0, valetMode = 'return', valetFree = 0, valetDiscount = 0,
      parkingId = ?, parkedSlotId = ?, parkedAt = ?, lastSettleAt = ?, settledMinutes = 0,
      accruedCoin = 0, factor = ?, lastSlotId = ?, lastParkAt = ? WHERE id = ?`,
    newParkingId, nextSlot.id, time, time, factor, nextSlot.id, time, car.id);
    const hostName = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', nextSlot.playerId)?.username || '好友';
    const event = {
      ...movement(nextSlot, { ...car, parkingId: newParkingId, valetAt: 0, valetMode: 'return', valetFree: 0 }, 'in', 'park'),
      by: '夜间代驾'
    };
    return { slot: nextSlot, hostName, parkingId: newParkingId, event };
  }
  function lotHasActiveStink(hostId: string, time: number): boolean {
    const row = db.get<{ parkedAt: number }>(
      `SELECT c.parkedAt FROM cars c JOIN slots s ON s.id = c.parkedSlotId
       WHERE s.playerId = ? AND c.modelId = 'sp06' AND c.playerId != s.playerId LIMIT 1`,
      hostId
    );
    return Boolean(row && isStinkActive(row.parkedAt, time));
  }

  function applyReturnSkillBonus(car: CarRow, slot: SlotRow, income: number, time: number, username: string): number {
    if (income <= 0 || slot.playerId === car.playerId) return 0;
    const parkedMin = Math.floor((time - car.parkedAt) / MINUTE_MS);
    if (car.modelId === 'sp02') {
      const p = SPECIAL_MODEL_MAP.sp02.skill.params;
      if (parkedMin >= p.escortMinMinutes) {
        const bonus = Math.floor(income * p.escortBonusRate);
        if (bonus > 0) {
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', bonus, car.playerId);
          pushLedger(car.playerId, 'SKILL_BONUS', bonus, 'sp02-escort', time);
          return bonus;
        }
      }
    } else if (car.modelId === 'sp_xmas') {
      const p = SPECIAL_MODEL_MAP.sp_xmas.skill.params;
      if (parkedMin >= p.minMinutes) {
        const dayKey = localDayKey(time);
        const usedKey = `xmasAirdrop:${car.playerId}:${dayKey}`;
        const used = Number(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', usedKey)?.value || 0);
        if (used < p.dailyLimit) {
          db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', usedKey, String(used + 1));
          const bonus = Math.floor(income * p.ownerBonusRate);
          const hostRow = !isPublicLotId(slot.playerId)
            ? db.get<{ username: string; maxActiveCars: number }>('SELECT username, maxActiveCars FROM players WHERE id = ?', slot.playerId)
            : null;
          const hostCap = hostRow ? Math.round(fleetEconomyIndex(slot.playerId, hostRow.maxActiveCars || 2) * p.hostGiftCapRate) : 0;
          const hostGift = hostRow ? Math.min(hostCap, Math.floor(income * p.hostGiftRate)) : 0;
          if (bonus > 0) {
            db.run('UPDATE players SET coins = coins + ? WHERE id = ?', bonus, car.playerId);
            pushLedger(car.playerId, 'SKILL_BONUS', bonus, 'sp_xmas-bonus', time);
          }
          if (hostGift > 0 && hostRow) {
            const hostName = hostRow.username || '好友';
            db.run('UPDATE players SET coins = coins + ? WHERE id = ?', hostGift, slot.playerId);
            pushLedger(slot.playerId, 'SKILL_BONUS', hostGift, 'sp_xmas-socks', time, username);
            pushFeed('SPECIAL_SKILL', car.playerId, username, slot.playerId, hostName,
              `🎅 ${username} 开着涡轮雪橇从 ${hostName} 家烟囱塞进一笔 +${hostGift.toLocaleString('zh-CN')} 金币的圣诞袜小礼！`, time);
          }
          return bonus;
        }
      }
    }
    return 0;
  }

  function unparkCar(car: CarRow, time: number, username: string, skipHistoryTrim = false) {
    const slot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
    if (!slot) throw new Error('车辆引用的车位不存在');
    const baseIncome = settleToWallet(car, time);
    const skillBonus = applyReturnSkillBonus(car, slot, baseIncome, time, username);
    const perks = settleSafeExitPerks(car, slot, baseIncome, time, username);
    const nightBonus = settleNightCruiseBonus?.(car, slot, baseIncome, time) ?? 0;
    const income = baseIncome + skillBonus + perks.visitorBonus + nightBonus;
    if (slot.playerId !== car.playerId) {
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, username, time, income, 0, 'unpark', skipHistoryTrim);
    }
    releaseCar(car.id);
    const event = { ...movement(slot, car, 'out', 'unpark'), by: username };
    return { income, nightBonus, shieldRefund: perks.shieldRefund, welcomeBonus: perks.visitorBonus, event };
  }

  function park(player: PlayerRow, input: ParkingInput) {
    const time = Date.now();
    purgeExpiredCars(time);
    // 挪车模式（带 moveFrom）：原车位自动结算收益并腾出，同事务内停入新车位。
    // 车辆总数不变，不受同时出车名额限制；同车场内换位仍要求先回库（保持驶离冷却语义）。
    const isMove = input.moveFrom !== undefined && input.moveFrom !== null && input.moveFrom !== '';
    const car = db.get<CarRow>('SELECT * FROM cars WHERE id = ? AND playerId = ?', String(input.carId || ''), player.id);
    if (!car) reject(400, '没有这辆车（或活动体验车已到期回收）');
    const slot = db.get<SlotRow & { hostStatus?: string }>(
      `SELECT s.*, p.status AS hostStatus FROM slots s JOIN players p ON p.id = s.playerId
       WHERE s.id = ? AND p.status IN ('active', ?, ?)`,
      String(input.slotId || ''), PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING
    );
    if (!slot) reject(400, '车位不存在');
    if (slot.hostStatus === PUBLIC_LOT_STATUS_DRAINING) reject(409, '该公共车场正在缩容撤场，暂不接受新停入，请选择其他车位');
    let fromSlot: SlotRow | null = null;
    if (isMove) {
      if (!car.parkedSlotId || !car.parkingId || input.moveFrom !== car.parkingId) reject(409, '停放状态已变化，请刷新');
      if (car.parkedSlotId === slot.id) reject(400, '车已停在这个车位上');
      fromSlot = db.get<SlotRow>('SELECT * FROM slots WHERE id = ?', car.parkedSlotId) ?? null;
      if (!fromSlot) reject(409, '停放状态已变化，请刷新');
      if (fromSlot.playerId === slot.playerId) reject(400, '已在同一车场，请先开回车库再重新停车');
    } else if (car.parkedSlotId) reject(409, '这辆车已经停着了');
    if (db.get("SELECT 1 FROM car_dispatches WHERE carId = ? AND status = 'ACTIVE'", car.id)) {
      reject(409, '这辆车正在外出派遣中，请等待收工或先提前召回');
    }
    if (db.get('SELECT 1 FROM cars WHERE parkedSlotId = ?', slot.id)) reject(409, '车位已被占用');
    const cone = getActiveSlotCone(slot.id, time);
    if (cone && cone.mode !== 'welcome') reject(409, '该车位已被路霸反光锥锁定：「' + cone.message + '」');
    const maxActive = player.maxActiveCars || 2;
    if (!isMove) {
      const activeCount = db.get<{ c: number }>('SELECT count(*) AS c FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id)?.c ?? 0;
      if (activeCount >= maxActive) {
        const nextExp = nextFleetExpansion(maxActive);
        reject(409, '同时最多派出 ' + maxActive + ' 辆车' + (nextExp ? '（可在车库解锁第 ' + nextExp.next + ' 辆出车名额）' : ''));
      }
    }
    const self = slot.playerId === player.id;
    const today = localDayKey(time);
    const left = valetRemaining(player, today);
    let valetAt = 0;
    let valetMode: ValetMode = 'return';
    let valetFree = 0;
    let valetDiscount = 0;
    let useFreeSp02Valet = false;
    let useVoucher = false;
    let useValetVip = Boolean(input.useValetVip);
    const sp02ValetKey = `sp02Valet:${car.id}:${today}`;
    if (input.valetHours !== undefined) {
      if (self) reject(400, '只能在朋友车位预约代驾');
      if (typeof input.valetHours !== 'number' || !VALET_HOURS.includes(input.valetHours)) {
        reject(400, '代驾仅支持 2、3、4、5、6、7 或 8 小时');
      }
      if (input.valetMode !== undefined && input.valetMode !== null && input.valetMode !== '') {
        if (typeof input.valetMode !== 'string' || !(VALET_MODES as readonly string[]).includes(input.valetMode)) {
          reject(400, '代驾模式无效');
        }
        valetMode = input.valetMode as ValetMode;
      }
      const sp02Used = car.modelId === 'sp02'
        ? Number(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', sp02ValetKey)?.value || 0)
        : 999;
      const hasSp02Free = car.modelId === 'sp02' && valetMode === 'return' && sp02Used < SPECIAL_MODEL_MAP.sp02.skill.params.freeValetDaily;
      const hasEscortVoucher = valetMode === 'return' && (player.valetVoucherExpiresAt || 0) > time;
      if (useValetVip) {
        if (valetMode !== 'return') reject(400, '金牌代驾券仅限「直接回库」模式使用');
        if (hasSp02Free || (left > 0 && hasEscortVoucher)) {
          reject(400, '当前已有免费代驾额度，无需消耗金牌代驾券');
        }
        const vipInv = db.get<{ qty: number }>("SELECT qty FROM player_items WHERE playerId = ? AND itemId = 'valet_vip'", player.id);
        if (!vipInv || vipInv.qty <= 0) reject(400, '背包中没有「金牌代驾券」');
        valetDiscount = 50;
      } else if (hasSp02Free) {
        useFreeSp02Valet = true;
        valetFree = 1;
      } else {
        if (!left) reject(409, '今日代驾次数已用完（可使用「金牌代驾券」预约回库）');
        if (hasEscortVoucher) {
          useVoucher = true;
          valetFree = 1;
        }
      }
      valetAt = time + input.valetHours * 60 * MINUTE_MS;
      if (car.expiresAt && car.expiresAt <= valetAt) reject(400, '体验车剩余有效期必须长于预约时长');
    } else {
      useValetVip = false;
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
    let bonusPct = playerPokedexBonus(player.unlockedModels);
    if (!self && car.modelId === 'sp04') {
      const p = SPECIAL_MODEL_MAP.sp04.skill.params;
      const neighbors = db.get<{ c: number }>(
        `SELECT count(*) AS c FROM cars c JOIN slots s ON s.id = c.parkedSlotId
         WHERE s.playerId = ? AND c.playerId != ? AND c.playerId != ? AND c.parkedAt <= ?`,
        slot.playerId, player.id, slot.playerId, time - p.neighborMinMinutes * MINUTE_MS
      )?.c ?? 0;
      bonusPct += Math.min(p.maxBonusPct, neighbors * p.bonusPerNeighborPct);
    }
    const isPublic = isPublicLotId(slot.playerId);
    const isHotspot = !self && !isPublic && isHotspotHost(slot.playerId, time);
    const isPrime = !self && !isPublic && slot.index === PRIME_SLOT_INDEX;
    const factor = self ? 0 : parkingBoostBps(slotMultiplier(isHotspot, isPrime, isPublic), bonusPct);
    const parkingId = uid('park');
    const msg = String(input.message || '').trim().slice(0, 40);
    const settled = db.transaction(() => {
      let income = 0;
      let outEvent: ReturnType<typeof unparkCar>['event'] | null = null;
      if (isMove && fromSlot) {
        const returned = unparkCar(car, time, player.username);
        income = returned.income;
        outEvent = returned.event;
      }
      if (valetAt) {
        if (useValetVip) {
          const consumed = db.run("UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = 'valet_vip' AND qty > 0", player.id);
          if (Number(consumed.changes) !== 1) reject(409, '金牌代驾券库存已变化，请刷新');
        } else if (useFreeSp02Valet) {
          const cur = Number(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', sp02ValetKey)?.value || 0);
          db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', sp02ValetKey, String(cur + 1));
        } else {
          db.run('UPDATE players SET valetDay = ?, valetUsed = ? WHERE id = ?', today, VALET_LIMIT - left + 1, player.id);
          if (useVoucher) {
            db.run('UPDATE players SET valetVoucherExpiresAt = 0 WHERE id = ?', player.id);
          }
        }
      }
      db.run(`UPDATE cars SET valetAt = ?, valetMode = ?, valetFree = ?, valetDiscount = ?, parkingId = ?, parkedSlotId = ?, parkedAt = ?, lastSettleAt = ?, settledMinutes = 0,
        accruedCoin = 0, factor = ?, lastSlotId = ?, lastParkAt = ? WHERE id = ?`,
      valetAt, valetMode, valetFree, valetDiscount, parkingId, slot.id, time, time, factor, slot.id, time, car.id);
      if (!self && !isPublic && msg) {
        db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)',
          uid('m'), player.id, slot.playerId, '【借停】' + msg, time);
        trimHistory('messages', limits.messagesMaxRows);
      }
      if (income) trimHistory('ledger', limits.ledgerMaxRows);
      return { income, outEvent };
    });
    const event = { ...movement(slot, { ...car, parkingId, valetAt, valetMode, valetFree }, 'in', 'park'), by: player.username, message: !self ? msg : '' };
    if (!isMove && onFastEvictRepark) {
      const prevEvict = db.get<{ leftAt: number }>(
        "SELECT leftAt FROM parking_history WHERE carId = ? AND visitorId = ? AND exitReason IN ('ticket', 'report') ORDER BY leftAt DESC LIMIT 1",
        car.id, player.id
      );
      if (prevEvict && time >= prevEvict.leftAt && time - prevEvict.leftAt <= 5000) {
        onFastEvictRepark(player.id, time - prevEvict.leftAt, time);
      }
    }
    sendSse(event);
    if (settled.outEvent) sendSse(settled.outEvent);
    syncPublicLots?.(time);
    return { parkingId, valetAt, self, isPublic, isHotspot, isPrime, factor, income: settled.income, outEvent: settled.outEvent, event };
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
    syncPublicLots?.(time);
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
    syncPublicLots?.(time);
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
    const parkedMs = Math.max(0, time - car.parkedAt);
    const hasInsureImmune = activeEffect?.effectType === 'INSURE' && parkedMs < INSURE_REPORT_IMMUNE_MINUTES * MINUTE_MS;
    const carMods = specialModsForCar(car.modelId, !hasInsureImmune && lotHasActiveStink(slot.playerId, time));
    const safeMin = carMods.safeMinutesOverride ?? safeParkMinutes(modelOf(car).style);
    if (parkedMs < safeMin * MINUTE_MS) {
      const left = Math.ceil((safeMin * MINUTE_MS - parkedMs) / MINUTE_MS);
      reject(400, '落位保护期内（' + safeMin + ' 分钟）不可贴条，还差 ' + left + ' 分钟');
    }
    const noiseCd = db.get<{ expiresAt: number }>(
      "SELECT expiresAt FROM active_effects WHERE scopeType = 'slot' AND targetId = ? AND effectType = 'NOISE_TICKET_CD' AND expiresAt > ?",
      slot.id, time
    )?.expiresAt ?? 0;
    const baseCdUntil = slot.lastTicketAt ? slot.lastTicketAt + limits.ticketCooldownMs : 0;
    const cdUntil = Math.max(baseCdUntil, noiseCd);
    if (cdUntil > time) {
      const leftSec = Math.ceil((cdUntil - time) / 1000);
      reject(400, '贴条冷却中（还剩 ' + leftSec + ' 秒）');
    }
    const msg = String(input.message || '').trim().slice(0, 80);
    const todayKey = localDayKey(time);
    const prevTicketCount = player.dailyTicketDay === todayKey ? (player.dailyTicketCount || 0) : 0;
    const hotspotIds = nightReportProfile(time).isNight ? getHotspotIds?.(time) : undefined;
    const txRes = db.transaction(() => {
      const shieldRes = triggerShieldEscape(slot, car, player, time, 'ticket');
      if (shieldRes) {
        return { shielded: true as const, ...shieldRes };
      }
      const income = settleToWallet(car, time);
      const { hostFine: amount, insured } = enforcementQuote({
        ...modelOf(car), parkedMs: time - car.parkedAt, boostBps: car.factor, income,
        insured: activeEffect?.effectType === 'INSURE', mods: carMods
      });
      const noiseActive = car.modelId === 'sp03' && isNoiseTaxActive(car.parkedAt, time);
      const sp03p = SPECIAL_MODEL_MAP.sp03.skill.params;
      const hostReward = noiseActive
        ? ticketHostReward(amount, prevTicketCount, TICKET_DAILY_FULL_LIMIT, sp03p.hostFullShare, sp03p.hostExtraShare)
        : ticketHostReward(amount, prevTicketCount);
      const taxBurned = Math.max(0, amount - hostReward);
      const carOwner = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId);
      if (noiseActive) {
        db.run("DELETE FROM active_effects WHERE scopeType = 'slot' AND targetId = ? AND effectType = 'NOISE_TICKET_CD'", slot.id);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'slot', ?, ?, 'NOISE_TICKET_CD', '{}', ?, ?)`,
          uid('ef'), slot.id, car.playerId, time + sp03p.slotCooldownMinutes * MINUTE_MS, time);
        pushFeed('SPECIAL_SKILL', car.playerId, carOwner?.username || '好友', player.id, player.username,
          `🔊 广场舞大巴在 ${player.username} 院子里外放神曲，${player.username} 顶着噪音贴条多交了噪音税且本车位冷却延至 5 分钟！`, time);
      }
      let candyDistributed = 0;
      if (car.modelId === 'sp04' && amount > 0) {
        const sp04p = SPECIAL_MODEL_MAP.sp04.skill.params;
        const tax15 = Math.floor(amount * 0.15);
        const neighbors = db.all<{ playerId: string; maxActiveCars: number }>(
          `SELECT DISTINCT c.playerId, p.maxActiveCars FROM cars c
           JOIN slots s ON s.id = c.parkedSlotId
           JOIN players p ON p.id = c.playerId
           WHERE s.playerId = ? AND c.playerId != ? AND c.playerId != ?`,
          slot.playerId, car.playerId, slot.playerId
        );
        if (neighbors.length && tax15 > 0) {
          const shareBase = Math.floor(tax15 / neighbors.length);
          let rewardedNeighbors = 0;
          for (const n of neighbors) {
            const nE = fleetEconomyIndex(n.playerId, n.maxActiveCars || 2);
            const cap = Math.max(sp04p.candyCapMin, Math.round(nE * sp04p.candyCapRate));
            const per = Math.min(shareBase, cap);
            if (per > 0) {
              db.run('UPDATE players SET coins = coins + ? WHERE id = ?', per, n.playerId);
              pushLedger(n.playerId, 'SKILL_BONUS', per, 'sp04-candy', time, carOwner?.username ?? null);
              candyDistributed += per;
              rewardedNeighbors++;
            }
          }
          if (rewardedNeighbors > 0) {
            pushFeed('SPECIAL_SKILL', car.playerId, carOwner?.username || '好友', player.id, player.username,
              `🍬 ${carOwner?.username || '好友'} 的加长林肯婚车被贴条，从基础市政税池（${tax15.toLocaleString('zh-CN')}）向同院 ${rewardedNeighbors} 位邻居共派发 +${candyDistributed.toLocaleString('zh-CN')} 喜糖！`, time);
          }
        }
      }
      const netMunicipalTax = Math.max(0, taxBurned - candyDistributed);
      if (netMunicipalTax > 0) {
        recordMunicipalIncome('TICKET_TAX', netMunicipalTax, player.id, car.id, time, noiseActive ? '贴条市政税（含噪音税）' : '贴条市政税');
      }
      // 须在写入本次贴条流水前判定头号宿敌：否则反手一贴直接销账后 getTopRival 将不再返回对方
      const topRivalBefore = getTopRival(player.id);
      const isRevenge = Boolean(topRivalBefore && topRivalBefore.id === car.playerId && amount >= limits.bigFineFeedThreshold);
      const revengeSettled = Boolean(isRevenge && topRivalBefore && amount >= topRivalBefore.totalFine);
      if (amount > 0) {
        db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
        pushLedger(car.playerId, 'TICKET_FINE', -amount, car.id, time, player.username);
      }
      if (hostReward > 0) {
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', hostReward, player.id);
        pushLedger(player.id, 'TICKET_FINE', hostReward, car.id, time, carOwner?.username ?? null);
      }
      if (amount > 0) {
        db.run('UPDATE players SET dailyTicketCount = ?, dailyTicketDay = ? WHERE id = ?',
          prevTicketCount + 1, todayKey, player.id);
        recordTicketFine(player.id, car.playerId, amount, time);
      }
      if (msg) {
        db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)', uid('m'), player.id, car.playerId, msg, time);
        trimHistory('messages', limits.messagesMaxRows);
      }
      const nightBonus = settleNightCruiseBonus?.(car, slot, income, time) ?? 0;
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, carOwner?.username || '好友', time, income + nightBonus, amount, 'ticket');
      // 若车位主贴了自己挂「迎宾招财牌」的访客，视为毁约，立即作废该迎宾牌
      const welcomeCone = getActiveSlotCone(slot.id, time);
      if (welcomeCone && welcomeCone.mode === 'welcome' && welcomeCone.ownerId === slot.playerId) {
        db.run('DELETE FROM active_effects WHERE id = ?', welcomeCone.id);
      }
      releaseCar(car.id);
      db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
      const nightRelocate = maybeNightRelocate(car, slot, time, hotspotIds);
      const relocateSuffix = nightRelocate
        ? `；🌙 触发夜间免费代驾，已自动挪至 ${nightRelocate.hostName} 的 ${nightRelocate.slot.index + 1} 号位续停！`
        : '';
      if (isRevenge) {
        pushFeed('REVENGE_TICKET', player.id, player.username, car.playerId, carOwner?.username || null,
          `⚔️ 君子报仇！${player.username} 反手给头号宿敌 ${carOwner?.username || '好友'} 的 ${modelOf(car).name} 贴了大条（罚金 ${amount.toLocaleString('zh-CN')}，到手 ${hostReward.toLocaleString('zh-CN')}）${revengeSettled ? '，仇恨已销账！' : '！'}${relocateSuffix}`, time);
      } else if (amount >= limits.bigFineFeedThreshold) {
        pushFeed('BIG_TICKET', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 给 ${carOwner?.username || '好友'} 的 ${modelOf(car).name} 贴了大条（罚金 ${amount.toLocaleString('zh-CN')}，到手 ${hostReward.toLocaleString('zh-CN')}）${relocateSuffix}`, time);
      } else {
        // 小额罚单不上公开动态（榜单按 type 过滤），但要给车主推送提醒
        pushFeed('CAR_TICKET', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 给 ${carOwner?.username || '好友'} 的 ${modelOf(car).name} 贴了条（罚金 ${amount.toLocaleString('zh-CN')}，到手 ${hostReward.toLocaleString('zh-CN')}）${relocateSuffix}`, time);
      }
      trimHistory('ledger', limits.ledgerMaxRows);
      return { shielded: false as const, amount, hostReward, taxBurned, insured, isRevenge, income, nightBonus, nightRelocate };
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
    const { amount: fine, hostReward, taxBurned, insured, isRevenge, income, nightBonus, nightRelocate } = txRes;
    const event = { ...movement(slot, car, 'out', 'ticket'), by: player.username };
    sendSse(event);
    if (nightRelocate) sendSse(nightRelocate.event);
    const relocateNotice = nightRelocate
      ? '🌙 触发夜间免费代驾，已自动挪至 ' + nightRelocate.hostName + ' 的 ' + (nightRelocate.slot.index + 1) + ' 号位续停！'
      : '';
    const nightBonusNotice = nightBonus > 0 ? '🌙 夜间巡航补贴 +' + nightBonus.toLocaleString('zh-CN') + ' 已照常入账' : '';
    const baseMsg = (insured ? '【违停险减免60%】' : '') + msg;
    const msgParts = [baseMsg, nightBonusNotice, relocateNotice].filter(Boolean);
    sendSse({
      type: 'ticketed', reason: 'ticket', by: player.username, modelName: event.model.name,
      fine, income: income + nightBonus,
      nightRelocated: Boolean(nightRelocate),
      relocateHostName: nightRelocate?.hostName,
      relocateSlotIndex: nightRelocate?.slot.index,
      message: msgParts.join(' · ')
    }, car.playerId);
    if (fine >= limits.bigFineFeedThreshold) sendSse({ type: 'feed' });
    syncPublicLots?.(time);
    return {
      shielded: false, insured, isRevenge, fine, hostReward, taxBurned, income, event,
      nightRelocated: Boolean(nightRelocate),
      relocateHostName: nightRelocate?.hostName,
      relocateSlotIndex: nightRelocate?.slot.index,
      relocateEvent: nightRelocate?.event,
      dailyTicketCount: prevTicketCount + 1, dailyTicketLimit: TICKET_DAILY_FULL_LIMIT
    };
  }

  function report(player: PlayerRow, input: ParkingInput) {
    const time = Date.now();
    purgeExpiredCars(time);
    const slot = db.get<SlotRow>(
      `SELECT s.* FROM slots s JOIN players p ON p.id = s.playerId
       WHERE s.id = ? AND p.status IN ('active', ?, ?)`,
      String(input.slotId || ''), PUBLIC_LOT_STATUS_OPEN, PUBLIC_LOT_STATUS_DRAINING
    );
    if (!slot) reject(400, '车位不存在');
    if (slot.playerId === player.id) reject(400, '自家车位请直接贴条');
    const car = db.get<CarRow>('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
    if (!car?.parkingId || input.parkingId !== car.parkingId || input.carId !== car.id) reject(409, '停放状态已变化，请刷新');
    if (car.playerId === player.id) reject(400, '不能举报自己的车');
    if (car.playerId === slot.playerId) reject(400, '自家车位不接受举报');
    const parkedMs = time - car.parkedAt;
    // 公共车场全位视作公开露天区域，不享受私家普通位的“低调位 +1h”举报延迟，防止沦为无风险避风港
    const isPublic = isPublicLotId(slot.playerId);
    const isPrime = isPublic || slot.index === PRIME_SLOT_INDEX;
    const carModel = modelOf(car);
    const activeEffect = getActiveCarEffect(car.id, time);
    const hasPublicShield = activeEffect?.effectType === 'SHIELD_ACTIVE';
    const hasInsureImmune = activeEffect?.effectType === 'INSURE' && parkedMs < INSURE_REPORT_IMMUNE_MINUTES * MINUTE_MS;
    const carMods = specialModsForCar(car.modelId, !hasPublicShield && !hasInsureImmune && lotHasActiveStink(slot.playerId, time));
    const thresholds = reportThresholds(carModel.style, isPrime, carMods);
    const minParkedMs = thresholds.minMinutes * MINUTE_MS;
    if (parkedMs < minParkedMs) {
      const left = Math.ceil((minParkedMs - parkedMs) / MINUTE_MS);
      const minH = Number((thresholds.minMinutes / 60).toFixed(1));
      const tags = [carModel.style === 'S' ? '🛡️稳健车' : '', !isPrime ? '🌿低调位' : ''].filter(Boolean).join('+');
      reject(400, (tags ? tags + '保护中，' : '') + '该车需停满 ' + minH + ' 小时才可举报（还差 ' + left + ' 分钟）');
    }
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
    const clearedAt = player.reportCdClearedAt || 0;
    const successCdUntil = lastReportAt && lastReportAt > clearedAt ? lastReportAt + limits.reportCooldownMs : 0;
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
      reject(429, '免费举报冷却中（还剩 ' + leftMin + ' 分钟），可用「随手拍加急单」绕过冷却');
    }
    if (car.driftUntil > time) {
      reject(409, '甩尾免疫中，' + Math.ceil((car.driftUntil - time) / MINUTE_MS) + ' 分钟后可免费举报');
    }
    const hiding = db.get<{ hiddenUntil: number }>('SELECT MAX(hiddenUntil) AS hiddenUntil FROM report_hides WHERE parkingId = ?', car.parkingId);
    if (hiding && hiding.hiddenUntil > time) {
      reject(409, '车辆隐匿中，' + Math.ceil((hiding.hiddenUntil - time) / MINUTE_MS) + ' 分钟后可免费举报');
    }
    const dayStartMs = beijingDayStartMs(time);
    const todayKey = localDayKey(time);
    const prevEarlyFailCount = player.reportFailDay === todayKey ? (player.reportFailCount || 0) : 0;
    const usedToday = db.get<{ c: number }>("SELECT count(*) AS c FROM reports WHERE reporterId = ? AND createdAt >= ? AND id NOT LIKE 'rb_%'",
      player.id, dayStartMs)?.c ?? 0;
    const quoteOpts = {
      ...carModel, nightProfile: nightReportProfile(time), driftUsed: car.driftUntil > 0,
      driftCount: car.driftCount || (car.driftUntil > 0 ? 1 : 0), mods: carMods,
      reporterIndex: fleetEconomyIndex(player.id, player.maxActiveCars),
      dailyEarlyFailCount: prevEarlyFailCount, parkedMs, isPrime,
      boostBps: car.factor, insured: activeEffect?.effectType === 'INSURE',
      escortDiscount: hasActiveEscort(car.playerId, time)
    };
    const previewQuote = enforcementQuote(quoteOpts).report;
    if (input.reportStage !== previewQuote.stage) reject(409, '举报阶段已变化，请重新确认报价');
    const isBigFish = previewQuote.isBigFish;
    const useWaiver = Boolean(input.useWaiver);
    if (useWaiver) {
      if (isBigFish) reject(400, '大肥鱼无需使用执法免责券');
      const waiverInv = db.get<{ qty: number }>("SELECT qty FROM player_items WHERE playerId = ? AND itemId = 'report_waiver'", player.id);
      if (!waiverInv || waiverInv.qty <= 0) reject(400, '背包中没有「执法免责券」');
    }
    const coffeeKey = 'report_coffee:' + player.id;
    const hasCoffee = !isBigFish && Boolean(db.get(
      "SELECT 1 FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_COFFEE' AND expiresAt > ?",
      coffeeKey, time
    ));
    const nominalSuccessRate = hasCoffee
      ? coffeeReportSuccessRate(previewQuote.successRate, previewQuote.driftRate, previewQuote.nightSuccessCap)
      : previewQuote.successRate;
    const prd = applyReportPrd(nominalSuccessRate, previewQuote.driftRate, player.reportLuckBps ?? 0);
    const effectiveSuccessRate = prd.successRate;
    const effectiveFailureRate = prd.failureRate;
    const { failureFine } = previewQuote;
    const pendingShield = activeEffect?.effectType === 'SHIELD';
    const hasDriftCharm = !pendingShield && activeEffect?.effectType === 'DRIFT_CHARM';
    if (!pendingShield && !hasDriftCharm && !useWaiver && failureFine > 0 &&
        (db.get<{ coins: number }>('SELECT coins FROM players WHERE id = ?', player.id)?.coins ?? 0) < failureFine) {
      reject(400, '余额不足，普通失败需支付 ' + failureFine + ' 金币');
    }

    function setAttemptCooldown(until: number) {
      db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_FAIL_CD'", failCdKey);
      db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
        VALUES (?, 'pair', ?, ?, 'REPORT_FAIL_CD', '{}', ?, ?)`,
      uid('ef'), failCdKey, player.id, until, time);
    }
    if (hasDriftCharm) {
      const ownerName = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId)?.username || '好友';
      const immuneMin = DRIFT_CHARM_IMMUNE_MINUTES;
      const driftUntil = time + immuneMin * MINUTE_MS;
      const reportCooldownUntil = time + 15 * MINUTE_MS;
      db.transaction(() => {
        db.run("DELETE FROM active_effects WHERE scopeType = 'car' AND targetId = ? AND effectType = 'DRIFT_CHARM'", car.id);
        db.run('UPDATE cars SET driftUntil = ? WHERE id = ?', driftUntil, car.id);
        setAttemptCooldown(reportCooldownUntil);
        pushFeed('REPORT_DRIFT', player.id, player.username, car.playerId, ownerName,
          `🛞 ${ownerName} 的 ${carModel.name} 触发「排水渠甩尾符」，一把神龙摆尾甩掉了 ${player.username} 的举报，免疫免费举报 ${immuneMin} 分钟！`, time);
      });
      sendSse({ type: 'refresh' });
      sendSse({ type: 'feed' });
      return {
        drifted: true, driftCharmTriggered: true, driftUntil, reportCooldownUntil, isBigFish, todayCount: usedToday,
        shielded: false, fine: 0, instantReward: 0, income: 0, consolation: 0, poolCredit: 0
      };
    }
    // 同一次抽取按成功、普通失败、甩尾划分区间，暗盾直接进入护盾结算。
    const roll = pendingShield ? -1 : randomInt(0, 10000) / 10000;
    if (roll >= 1 - previewQuote.driftRate) {
      const ownerName = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId)?.username || '好友';
      const immuneMin = carMods.driftImmuneMinutes ?? 60;
      const driftUntil = time + immuneMin * MINUTE_MS;
      const reportCooldownUntil = time + 15 * MINUTE_MS;
      const nightStealth = Boolean(previewQuote.isNightStealth);
      db.transaction(() => {
        db.run('UPDATE cars SET driftUntil = ?, driftCount = driftCount + 1 WHERE id = ?', driftUntil, car.id);
        setAttemptCooldown(reportCooldownUntil);
        const driftText = nightStealth
          ? `🌙 雾夜隐匿生效，${ownerName} 的 ${carModel.name} 避开了 ${player.username} 的夜间举报，免疫免费举报 ${immuneMin} 分钟！`
          : car.modelId === 'sp01'
            ? `🌀 ${ownerName} 的秋名山五菱一把排水渠过弯甩掉了 ${player.username} 的举报，免疫免费举报 ${immuneMin} 分钟！`
            : `${player.username} 举报时，${ownerName} 的${carModel.name} 甩尾成功，免疫免费举报 ${immuneMin} 分钟。`;
        pushFeed('REPORT_DRIFT', player.id, player.username, car.playerId, ownerName, driftText, time);
      });
      sendSse({ type: 'refresh' });
      sendSse({ type: 'feed' });
      return {
        drifted: true, nightStealth, driftUntil, reportCooldownUntil, isBigFish, todayCount: usedToday,
        shielded: false, fine: 0, instantReward: 0, income: 0, consolation: 0, poolCredit: 0
      };
    }
    if (effectiveFailureRate > 0 && roll >= effectiveSuccessRate) {
      const ownerName = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId)?.username || '好友';
      const baseFailureFine = useWaiver ? 0 : previewQuote.baseFailureFine;
      const actualFailureFine = useWaiver ? 0 : failureFine;
      // 夜间大肥鱼失败按 40% 赔车主 + 40% 入池 + 20% 市政留存，阻断零税互转与 1:1 撬动历史结转池；
      // 普通早举报维持 50% 赔车主 + 50% 入池 + 梯度溢价入市政。
      const compensation = useWaiver ? 0 : isBigFish ? Math.floor(baseFailureFine * 0.40) : Math.floor(baseFailureFine / 2);
      const poolDeposit = useWaiver ? 0 : isBigFish ? Math.floor(baseFailureFine * 0.40) : (baseFailureFine - compensation);
      const municipalFine = useWaiver ? 0 : Math.max(0, actualFailureFine - compensation - poolDeposit);
      const sp05CdMin = SPECIAL_MODEL_MAP.sp05.skill.params.failCooldownMinutes;
      const rawFailCdMin = car.modelId === 'sp05'
        ? Math.max(previewQuote.failCooldownMinutes, sp05CdMin)
        : previewQuote.failCooldownMinutes;
      const effectiveFailCdMin = useWaiver ? Math.max(15, Math.ceil(rawFailCdMin / 2)) : rawFailCdMin;
      const failCdMs = effectiveFailCdMin * MINUTE_MS;
      const failUntil = time + failCdMs;
      const parkingId = car.parkingId;
      const failTx = db.transaction(() => {
        if (hasCoffee) {
          db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_COFFEE'", coffeeKey);
        }
        if (useWaiver) {
          const consumed = db.run("UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = 'report_waiver' AND qty > 0", player.id);
          if (Number(consumed.changes) !== 1) reject(409, '执法免责券库存已变化，请刷新');
        }
        // 执法免责券失败不送目标车 60 分钟隐匿护盾，防止好友零成本护送激进车吃满尾段
        let until = 0;
        if (!useWaiver) {
          const used = db.get<{ count: number }>('SELECT COUNT(*) AS count FROM report_hides WHERE parkingId = ?', parkingId);
          const paired = db.get('SELECT 1 FROM report_hides WHERE reporterId = ? AND ownerId = ? AND createdAt > ? LIMIT 1',
            player.id, car.playerId, time - 24 * 3600000);
          until = (used?.count ?? 0) < 2 && !paired ? time + 60 * MINUTE_MS : 0;
          if (until) {
            db.run('INSERT INTO report_hides (parkingId, reporterId, ownerId, createdAt, hiddenUntil) VALUES (?, ?, ?, ?, ?)',
              parkingId, player.id, car.playerId, time, until);
          }
        }
        if (actualFailureFine > 0) {
          db.run('UPDATE players SET coins = coins - ? WHERE id = ?', actualFailureFine, player.id);
          pushLedger(player.id, 'REPORT_FAILURE', -actualFailureFine, car.id, time, ownerName);
        }
        if (compensation > 0) {
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', compensation, car.playerId);
          pushLedger(car.playerId, 'REPORT_COMPENSATION', compensation, car.id, time, player.username);
        }
        if (poolDeposit > 0) {
          db.run('INSERT INTO report_pool_deposits (id, createdAt, amount) VALUES (?, ?, ?)', uid('rf'), time, poolDeposit);
        }
        if (municipalFine > 0) {
          recordMunicipalIncome('REPORT_FAIL_PENALTY', municipalFine, player.id, car.id, time,
            isBigFish ? '夜间大肥鱼失败市政留存（20%）' : `早举报第 ${previewQuote.failTier} 档溢价罚没（${previewQuote.failMultiplier}×）`);
        }
        let creditPenalty = 0;
        let nextFailCount = prevEarlyFailCount;
        if (!isBigFish && !useWaiver) {
          const latestFail = db.get<{ reportFailDay: string; reportFailCount: number }>(
            'SELECT reportFailDay, reportFailCount FROM players WHERE id = ?', player.id
          );
          const baseFailCount = latestFail && latestFail.reportFailDay === todayKey ? (latestFail.reportFailCount || 0) : 0;
          nextFailCount = baseFailCount + 1;
          db.run('UPDATE players SET reportFailDay = ?, reportFailCount = ? WHERE id = ?',
            todayKey, nextFailCount, player.id);
          if (previewQuote.failCreditPenaltyRate > 0) {
            const rawCredit = db.get<{ n: number }>(
              'SELECT coalesce(sum(poolCredit), 0) AS n FROM reports WHERE reporterId = ? AND createdAt >= ? AND createdAt < ?',
              player.id, dayStartMs, dayStartMs + 86400000
            )?.n ?? 0;
            const prevPenalty = db.get<{ n: number }>(
              'SELECT coalesce(sum(amount), 0) AS n FROM report_credit_penalties WHERE playerId = ? AND createdAt >= ? AND createdAt < ?',
              player.id, dayStartMs, dayStartMs + 86400000
            )?.n ?? 0;
            const currentCredit = Math.max(0, rawCredit - prevPenalty);
            creditPenalty = Math.floor(currentCredit * previewQuote.failCreditPenaltyRate);
            if (creditPenalty > 0) {
              db.run(
                'INSERT INTO report_credit_penalties (id, playerId, amount, failTier, createdAt) VALUES (?, ?, ?, ?, ?)',
                uid('rcp'), player.id, creditPenalty, previewQuote.failTier, time
              );
            }
          }
        }
        if (prd.active && !useWaiver) {
          const latestLuck = db.get<{ reportLuckBps: number }>(
            'SELECT reportLuckBps FROM players WHERE id = ?', player.id
          )?.reportLuckBps ?? 0;
          const nextLuck = nextReportLuckBps(latestLuck, prd.baseCond, false, { waived: useWaiver });
          db.run('UPDATE players SET reportLuckBps = ? WHERE id = ?', nextLuck, player.id);
        }
        // 处罚封顶第 4 档后罚款/冷却不再递增，但「今日第 N 次」播报继续用真实累计次数往上加
        const tierTag = !isBigFish && !useWaiver && previewQuote.failTier > 1
          ? `（今日第 ${nextFailCount} 次早报翻车 · ${previewQuote.failMultiplier}× 罚金${nextFailCount > previewQuote.failTier ? `，已封顶第 ${previewQuote.failTier} 档` : ''}）`
          : '';
        const creditTag = creditPenalty > 0 ? `，并扣减当日分红贡献 ${creditPenalty.toLocaleString('zh-CN')}` : '';
        const feedText = useWaiver
          ? `🪪 ${player.username} 亮出「执法免责券」早举报 ${ownerName} 的${carModel.name}失手，免除罚款与梯度惩罚（冷却减半至 ${effectiveFailCdMin} 分钟）。`
          : car.modelId === 'sp05'
            ? `🛸 ${player.username} 对着空气盲点举报，原来是 ${ownerName} 的幽灵概念车开了光学迷彩（冷却 ${effectiveFailCdMin} 分钟，罚款 ${actualFailureFine}${tierTag}${creditTag}）！`
            : `${player.username} 举报 ${ownerName} 的${carModel.name}失败${tierTag}，罚款 ${actualFailureFine}，车主获补偿 ${compensation}，奖池增加 ${poolDeposit}${creditTag}。`;
        trimHistory('ledger', limits.ledgerMaxRows);
        setAttemptCooldown(failUntil);
        const hideSuffix = useWaiver ? '' : (until ? '车辆隐匿 60 分钟。' : '未触发隐匿。');
        pushFeed('REPORT_FAIL', player.id, player.username, car.playerId, ownerName, feedText + hideSuffix, time);
        return { until, creditPenalty, nextFailCount };
      });
      const { until: hiddenUntil, creditPenalty, nextFailCount } = failTx;
      sendSse({ type: 'feed' });
      sendSse({ type: 'refresh' });
      return {
        failed: true, waiverApplied: useWaiver, hiddenUntil, shielded: false, fine: 0, instantReward: 0, income: 0,
        isBigFish, successRate: nominalSuccessRate, baseFailureFine, failureFine: actualFailureFine, compensation, poolDeposit,
        failTier: previewQuote.failTier, failMultiplier: previewQuote.failMultiplier,
        failCooldownMinutes: effectiveFailCdMin, creditPenalty,
        dailyEarlyFailCount: (isBigFish || useWaiver) ? prevEarlyFailCount : nextFailCount,
        todayCount: usedToday, creditsLeft: null, poolCredit: 0,
        reportCooldownUntil: failUntil,
        message: useWaiver
          ? `🪪 执法免责券生效！本次早举报未中，免除罚款且不计翻车档位，冷却减半至 ${effectiveFailCdMin} 分钟。` + (hiddenUntil ? '车辆隐匿 60 分钟。' : '')
          : `举报失败${!isBigFish && previewQuote.failTier > 1 ? `（今日第 ${nextFailCount} 次 · 第 ${previewQuote.failTier} 档 ${previewQuote.failMultiplier}×）` : ''}，扣除 ${actualFailureFine}，补偿车主 ${compensation}，入池 ${poolDeposit}` +
            (creditPenalty > 0 ? `，扣减当日分红贡献 ${creditPenalty.toLocaleString('zh-CN')}` : '') +
            `，冷却 ${effectiveFailCdMin} 分钟。` + (hiddenUntil ? '车辆隐匿 60 分钟。' : '未触发隐匿。')
      };
    }

    const hotspotIds = quoteOpts.nightProfile.isNight ? getHotspotIds?.(time) : undefined;
    const txRes = db.transaction(() => {
      if (hasCoffee) {
        db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_COFFEE'", coffeeKey);
      }
      if (useWaiver) {
        const consumed = db.run("UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = 'report_waiver' AND qty > 0", player.id);
        if (Number(consumed.changes) !== 1) reject(409, '执法免责券库存已变化，请刷新');
      }
      const shieldRes = triggerShieldEscape(slot, car, player, time, 'report');
      if (shieldRes) {
        return { shielded: true as const, ...shieldRes };
      }
      if (prd.active) {
        const latestLuck = db.get<{ reportLuckBps: number }>(
          'SELECT reportLuckBps FROM players WHERE id = ?', player.id
        )?.reportLuckBps ?? 0;
        const nextLuck = nextReportLuckBps(latestLuck, prd.baseCond, true);
        db.run('UPDATE players SET reportLuckBps = ? WHERE id = ?', nextLuck, player.id);
      }
      const income = settleToWallet(car, time);
      const { report: quote, insured } = enforcementQuote({ ...quoteOpts, income });
      const amount = quote.fine;
      const instantReward = quote.instantReward;
      const { poolBasis, poolCredit, escortApplied } = quote;
      const carOwner = db.get<{ username: string }>('SELECT username FROM players WHERE id = ?', car.playerId);
      if (escortApplied && amount > 0) {
        db.run('UPDATE players SET escortDiscountLeft = MAX(0, escortDiscountLeft - 1) WHERE id = ?', car.playerId);
      }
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
      }
      const nightBonus = settleNightCruiseBonus?.(car, slot, income, time) ?? 0;
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, carOwner?.username || '好友', time, income + nightBonus, amount, 'report');
      releaseCar(car.id);
      db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
      db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount, poolCredit, actualFine) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        uid('r'), player.id, car.playerId, slot.playerId, slot.id, time, poolBasis, poolCredit, amount);
      const municipalTax = Math.max(0, amount - instantReward - poolCoins(poolBasis));
      if (municipalTax > 0) {
        recordMunicipalIncome('REPORT_TAX', municipalTax, player.id, car.id, time, isBigFish ? '大肥鱼举报市政留存' : '早举报市政留存');
      }
      const escortTriggered = maybeTriggerEscort(car.playerId, time);
      const nightRelocate = maybeNightRelocate(car, slot, time, hotspotIds);
      const relocateSuffix = nightRelocate
        ? `；🌙 触发夜间免费代驾，已自动挪至 ${nightRelocate.hostName} 的 ${nightRelocate.slot.index + 1} 号位续停！`
        : '';
      // 罚金大小只决定公开动态的措辞与是否上榜；车主提醒不设门槛，小额举报也要推
      pushFeed(amount >= limits.bigFineFeedThreshold ? 'BIG_REPORT' : 'CAR_REPORT', player.id, player.username, car.playerId, carOwner?.username || null,
        `${player.username} 举报了 ${carOwner?.username || '好友'} 的${isBigFish ? '大肥鱼 ' : '早举报 '}${modelOf(car).name}（扣罚 ${amount.toLocaleString('zh-CN')}，现场赏金 +${instantReward.toLocaleString('zh-CN')}${escortApplied ? ' · 护航减半' : ''}）${relocateSuffix}`, time);
      trimHistory('ledger', limits.ledgerMaxRows);
      return {
        shielded: false as const, amount, insured, escortApplied, escortTriggered, income, nightBonus, instantReward,
        instantRewardRate: quote.instantRewardRate, fineRate: quote.fineRate,
        creditMultiplier: quote.creditMultiplier, poolCredit, nightRelocate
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
    const { amount: fine, insured, escortApplied, escortTriggered, income, nightBonus, instantReward, instantRewardRate, fineRate, creditMultiplier, poolCredit, nightRelocate } = txRes;
    const event = { ...movement(slot, car, 'out', 'report'), by: player.username };
    sendSse(event);
    if (nightRelocate) sendSse(nightRelocate.event);
    sendSse({
      type: 'ticketed', by: player.username + '（举报）', fine, income: income + nightBonus,
      nightRelocated: Boolean(nightRelocate),
      relocateHostName: nightRelocate?.hostName,
      relocateSlotIndex: nightRelocate?.slot.index,
      message: (insured ? '违停保单生效帮你砍掉了 60% 罚单！' : escortApplied ? '🛡️ 轻量护航生效，本次正常罚金减半！' : '你的车被其他玩家举报赶走（停车收益已照常入账，罚单已扣除）') +
        (nightBonus > 0 ? ' 🌙 夜间巡航补贴 +' + nightBonus.toLocaleString('zh-CN') + ' 已照常入账！' : '') +
        (escortTriggered ? ' 触发【轻量护航】：下次被举报减半 + 获赠免费代驾券 ×1！' : '') +
        (nightRelocate ? ' 🌙 触发夜间免费代驾，已自动挪至 ' + nightRelocate.hostName + ' 的 ' + (nightRelocate.slot.index + 1) + ' 号位续停！' : '')
    }, car.playerId);
    if (usedToday + 1 === limits.reportStreakMilestone || fine >= limits.bigFineFeedThreshold) sendSse({ type: 'feed' });
    syncPublicLots?.(time);
    return {
      shielded: false, insured, fine, instantReward, instantRewardRate, fineRate, creditMultiplier, poolCredit,
      income, isBigFish, event, todayCount: usedToday + 1, creditsLeft: null,
      nightRelocated: Boolean(nightRelocate),
      relocateHostName: nightRelocate?.hostName,
      relocateSlotIndex: nightRelocate?.slot.index,
      relocateEvent: nightRelocate?.event,
      reportCooldownUntil: time + limits.reportCooldownMs
    };
  }

  return { park, unpark, unparkAll, ticket, report };
}
