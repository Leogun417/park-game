import { EXIT_LOT_COOLDOWN_MS, FEED_MAX_ROWS, HISTORY_MAX_ROWS } from './rules';
import type { CarRow, GameServices, SlotRow } from './service-types';

export type MunicipalSourceType = 'TICKET_TAX' | 'REPORT_TAX' | 'BOUNTY_TAX' | 'REPORT_FAIL_PENALTY';

export function createParkingRecords({ db, uid }: Pick<GameServices, 'db' | 'uid'>) {
  function trimHistory(table: string, maxRows: number) {
    db.run(`DELETE FROM ${table} WHERE rowid <=
      (SELECT rowid FROM ${table} ORDER BY rowid DESC LIMIT 1 OFFSET ?)`, maxRows);
  }

  function pushLedger(playerId: string, type: string, amount: number, ref: string | null, time: number, counterpartyNickname: string | null = null) {
    db.run(`INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, uid('l'), playerId, type, amount, ref, time, counterpartyNickname);
  }

  function pushFeed(type: string, actorId: string | null, actorNickname: string, targetId: string | null, targetNickname: string | null, text: string, time: number) {
    db.run(`INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid('f'), type, actorId || null, actorNickname, targetId || null, targetNickname || null, text, time);
    trimHistory('feed', FEED_MAX_ROWS);
  }

  function recordExitCooldown(playerId: string, hostId: string, time: number) {
    if (!playerId || !hostId || playerId === hostId) return;
    db.run(`INSERT INTO lot_cooldowns (playerId, hostId, untilAt) VALUES (?, ?, ?)
      ON CONFLICT(playerId, hostId) DO UPDATE SET untilAt = MAX(lot_cooldowns.untilAt, excluded.untilAt)`,
    playerId, hostId, time + EXIT_LOT_COOLDOWN_MS);
  }

  // 经济纠纷页数据源：车位主→访客的 pairwise 贴条累计（开服累计口径，配合 v26 存量回填）。
  // 只记真实扣罚（fine > 0）；0 元贴条（护盾免疫/全额免单）不产生经济纠纷，不入账。
  function recordTicketFine(hostId: string, visitorId: string, fine: number, time: number) {
    if (!hostId || !visitorId || hostId === visitorId || !(fine > 0)) return;
    db.run(`INSERT INTO ticket_pairs (hostId, visitorId, tickets, fineTotal, lastAt) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(hostId, visitorId) DO UPDATE SET
        tickets = tickets + 1, fineTotal = fineTotal + excluded.fineTotal, lastAt = excluded.lastAt`,
    hostId, visitorId, fine, time);
  }

  function recordParkingHistory(slot: SlotRow, car: CarRow, visitorUsername: string, time: number, earnedCoin: number, fineAmount: number, exitReason: string, skipTrim = false, valetFee = 0) {
    if (!slot || !car || slot.playerId === car.playerId) return;
    const durationMin = Math.max(0, Math.floor((time - (car.parkedAt || time)) / 60000));
    db.run(`INSERT INTO parking_history
      (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason, valetFee)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid('h'), slot.playerId, slot.id, slot.index, car.playerId, visitorUsername,
    car.id, car.modelId, car.parkedAt || time, time, durationMin,
    Math.max(0, Math.floor(earnedCoin || 0)), Math.max(0, Math.floor(fineAmount || 0)), exitReason === 'valet' ? 'unpark' : exitReason, valetFee);
    if (!skipTrim) trimHistory('parking_history', HISTORY_MAX_ROWS);
  }

  function recordMunicipalIncome(
    sourceType: MunicipalSourceType,
    amount: number,
    actorId: string | null,
    refId: string | null,
    time: number,
    note = ''
  ) {
    const val = Math.floor(amount || 0);
    if (val <= 0) return;
    db.run(
      `INSERT INTO municipal_treasury (id, sourceType, amount, actorId, refId, note, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      uid('mt'), sourceType, val, actorId || null, refId || null, note, time
    );
  }

  return { trimHistory, pushLedger, pushFeed, recordExitCooldown, recordParkingHistory, recordTicketFine, recordMunicipalIncome };
}
