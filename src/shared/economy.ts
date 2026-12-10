export const MINUTE_MS = 60_000;
export const BOOST_BPS = 10_000;
export const INCOME_PHASE_MINUTES = 240;
export const CAP_MINUTES = 480;
export const OVERTIME_CAP_MINUTES = 720;
export const SAFE_PARK_MINUTES = 10;
export const PRIME_SLOT_INDEX = 0;
export const PRIME_SLOT_MULTIPLIER = 1.15;
export const HOTSPOT_MULTIPLIER = 1.25;
export const TICKET_DAILY_FULL_LIMIT = 6;
export const TICKET_HOST_SHARE = 0.85;
export const TICKET_EXTRA_SHARE = 0.15;
export const EARLY_INCOME_SHARE = 0.45;
export const LATE_INCOME_SHARE = 0.55;
export const FINE_CURVE = { linear: 0.18, accelerated: 0.82, exponent: 2.4, overtime: 0.35 } as const;

export function slotMultiplier(isHotspot: boolean, isPrime: boolean): number {
  return (isHotspot ? HOTSPOT_MULTIPLIER : 1) * (isPrime ? PRIME_SLOT_MULTIPLIER : 1);
}

export function parkingBoostBps(multiplier: number, bonusPct: number): number {
  return Math.round(BOOST_BPS * (1 + bonusPct / 100) * multiplier);
}

export function parkingIncomeAt(inc8h: number, boostBps: number, minutes: number): number {
  const elapsed = Math.max(0, Math.min(CAP_MINUTES, Math.floor(minutes)));
  const earned = elapsed <= INCOME_PHASE_MINUTES
    ? Math.floor(inc8h * EARLY_INCOME_SHARE * (elapsed / INCOME_PHASE_MINUTES))
    : Math.floor(inc8h * (EARLY_INCOME_SHARE +
      LATE_INCOME_SHARE * ((elapsed - INCOME_PHASE_MINUTES) / (CAP_MINUTES - INCOME_PHASE_MINUTES))));
  return Math.floor(earned * (boostBps / BOOST_BPS));
}

export function incomePhaseRates(inc8h: number, boostBps = BOOST_BPS) {
  const midpoint = parkingIncomeAt(inc8h, boostBps, INCOME_PHASE_MINUTES);
  const total = parkingIncomeAt(inc8h, boostBps, CAP_MINUTES);
  return {
    total,
    early: Math.round(midpoint / (INCOME_PHASE_MINUTES / 60)),
    late: Math.round((total - midpoint) / ((CAP_MINUTES - INCOME_PHASE_MINUTES) / 60))
  };
}

export function parkingFine(fine8h: number, elapsedMs: number) {
  const parkedMs = Math.max(0, elapsedMs);
  const minutes = Math.floor(parkedMs / MINUTE_MS);
  if (minutes < SAFE_PARK_MINUTES) {
    const safeLeftMs = SAFE_PARK_MINUTES * MINUTE_MS - parkedMs;
    return { amount: 0, refreshInMs: safeLeftMs, inSafeWindow: true, safeLeftMs, isOvertime: false };
  }
  const isOvertime = minutes > CAP_MINUTES;
  const normalProgress = (minutes - SAFE_PARK_MINUTES) / (CAP_MINUTES - SAFE_PARK_MINUTES);
  const overtimeRange = OVERTIME_CAP_MINUTES - CAP_MINUTES;
  const overtimeProgress = Math.min(overtimeRange, minutes - CAP_MINUTES) / overtimeRange;
  const amount = isOvertime
    ? Math.round(fine8h * (1 + FINE_CURVE.overtime * overtimeProgress))
    : Math.round(fine8h * (FINE_CURVE.linear * normalProgress +
      FINE_CURVE.accelerated * Math.pow(normalProgress, FINE_CURVE.exponent)));
  return {
    amount, inSafeWindow: false, safeLeftMs: 0, isOvertime,
    refreshInMs: minutes < OVERTIME_CAP_MINUTES ? MINUTE_MS - parkedMs % MINUTE_MS : null
  };
}

export function ticketHostReward(
  fine: number, ticketCount: number, fullLimit = TICKET_DAILY_FULL_LIMIT,
  fullShare = TICKET_HOST_SHARE, extraShare = TICKET_EXTRA_SHARE
): number {
  return Math.floor(fine * (ticketCount < fullLimit ? fullShare : extraShare));
}
