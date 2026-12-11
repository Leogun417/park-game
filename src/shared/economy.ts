export const MINUTE_MS = 60_000;
export const BOOST_BPS = 10_000;
export const CAP_MINUTES = 480;
export const OVERTIME_CAP_MINUTES = 720;
export const SAFE_PARK_MINUTES = 10;
export const PRIME_SLOT_INDEX = 0;
export const PRIME_SLOT_MULTIPLIER = 1.15;
export const HOTSPOT_MULTIPLIER = 1.25;
export const TICKET_DAILY_FULL_LIMIT = 6;
export const TICKET_HOST_SHARE = 0.85;
export const TICKET_EXTRA_SHARE = 0.15;
export const INCOME_CURVE = { linear: 0.70, quadratic: 0.30 } as const;
export const FINE_CURVE = { linear: 0.18, accelerated: 0.82, exponent: 2.4, overtime: 0.35 } as const;
export const REPORT_MIN_MINUTES = 180;
export const REPORT_FULL_FINE_MINUTES = 360;
export const REPORT_EARLY_MIN_RATE = 0.50;
export const REPORT_REWARD_RATE_3H = 0.15;
export const REPORT_REWARD_RATE_6H = 0.35;
export const REPORT_REWARD_RATE_8H = 0.45;
export const REPORT_BIG_FISH_BONUS_START = 1.15;
export const REPORT_BIG_FISH_BONUS_MAX = 1.50;
export const REPORT_COOLDOWN_MINUTES = 30;
export const BOUNTY_MIN_MINUTES = 180;
export const BOUNTY_INFORMANT_RATE = 0.50;

export function slotMultiplier(isHotspot: boolean, isPrime: boolean): number {
  return (isHotspot ? HOTSPOT_MULTIPLIER : 1) * (isPrime ? PRIME_SLOT_MULTIPLIER : 1);
}

export function parkingBoostBps(multiplier: number, bonusPct: number): number {
  return Math.round(BOOST_BPS * (1 + bonusPct / 100) * multiplier);
}

export function parkingIncomeAt(inc8h: number, boostBps: number, minutes: number): number {
  const elapsed = Math.max(0, Math.min(CAP_MINUTES, Math.floor(minutes)));
  const progress = elapsed / CAP_MINUTES;
  const share = INCOME_CURVE.linear * progress + INCOME_CURVE.quadratic * progress * progress;
  const earned = Math.floor(inc8h * share);
  return Math.floor(earned * (boostBps / BOOST_BPS));
}

export function parkingHourlyRateAt(inc8h: number, boostBps = BOOST_BPS, minutes = 0): number {
  if (boostBps <= 0 || minutes >= CAP_MINUTES) return 0;
  const clamped = Math.max(0, Math.min(CAP_MINUTES, minutes));
  const progress = clamped / CAP_MINUTES;
  const slope = INCOME_CURVE.linear + 2 * INCOME_CURVE.quadratic * progress;
  const avgHourly = inc8h / (CAP_MINUTES / 60);
  return Math.round(avgHourly * slope * (boostBps / BOOST_BPS));
}

export function incomeCurveRates(inc8h: number, boostBps = BOOST_BPS) {
  const total = parkingIncomeAt(inc8h, boostBps, CAP_MINUTES);
  const avgHourly = (inc8h / (CAP_MINUTES / 60)) * (boostBps / BOOST_BPS);
  const start = Math.round(avgHourly * INCOME_CURVE.linear);
  const mid = Math.round(avgHourly * (INCOME_CURVE.linear + INCOME_CURVE.quadratic));
  const end = Math.round(avgHourly * (INCOME_CURVE.linear + 2 * INCOME_CURVE.quadratic));
  return { total, start, mid, end };
}

export function reportQuote(rawFine: number, parkedMs: number) {
  const minutes = Math.floor(Math.max(0, parkedMs) / MINUTE_MS);
  if (minutes < REPORT_MIN_MINUTES) {
    return {
      reportable: false, fineRate: 0, fine: 0, isBigFish: false,
      instantRewardRate: 0, instantReward: 0, creditMultiplier: 1, poolCredit: 0
    };
  }
  const isBigFish = minutes >= REPORT_FULL_FINE_MINUTES;
  const earlyProgress = Math.min(1, (minutes - REPORT_MIN_MINUTES) / (REPORT_FULL_FINE_MINUTES - REPORT_MIN_MINUTES));
  const lateProgress = isBigFish
    ? Math.min(1, (minutes - REPORT_FULL_FINE_MINUTES) / (CAP_MINUTES - REPORT_FULL_FINE_MINUTES))
    : 0;
  const fineRate = isBigFish
    ? 1
    : REPORT_EARLY_MIN_RATE + (1 - REPORT_EARLY_MIN_RATE) * earlyProgress;
  const fine = Math.round(rawFine * fineRate);
  const instantRewardRate = isBigFish
    ? REPORT_REWARD_RATE_6H + (REPORT_REWARD_RATE_8H - REPORT_REWARD_RATE_6H) * lateProgress
    : REPORT_REWARD_RATE_3H + (REPORT_REWARD_RATE_6H - REPORT_REWARD_RATE_3H) * earlyProgress;
  const instantReward = Math.floor(fine * instantRewardRate);
  const creditMultiplier = isBigFish
    ? REPORT_BIG_FISH_BONUS_START + (REPORT_BIG_FISH_BONUS_MAX - REPORT_BIG_FISH_BONUS_START) * lateProgress
    : 1;
  const poolCredit = Math.round(fine * creditMultiplier);
  return {
    reportable: true, fineRate, fine, isBigFish,
    instantRewardRate, instantReward, creditMultiplier, poolCredit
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
