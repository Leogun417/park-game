export const MINUTE_MS = 60_000;
export const BOOST_BPS = 10_000;
export const CAP_MINUTES = 480;
export const OVERTIME_CAP_MINUTES = 720;
export const SAFE_PARK_MINUTES = 10;
export const SAFE_PARK_BALANCED_MINUTES = 20;
export const PRIME_SLOT_INDEX = 0;
export const PRIME_SLOT_MULTIPLIER = 1.15;
export const HOTSPOT_MULTIPLIER = 1.25;
export const TICKET_DAILY_FULL_LIMIT = 6;
export const TICKET_HOST_SHARE = 0.85;
export const TICKET_EXTRA_SHARE = 0.15;
export const INCOME_CURVE = { linear: 0.70, quadratic: 0.30 } as const;
export const STYLE_INCOME_CURVES = {
  S: { linear: 0.70, quadratic: 0.30 },
  B: { linear: 0.85, quadratic: 0.15 },
  A: { linear: 0.55, quadratic: 0.45 }
} as const;
export const FINE_CURVE = { linear: 0.18, accelerated: 0.82, exponent: 2.4, overtime: 0.35 } as const;
export const REPORT_MIN_MINUTES = 180;
export const REPORT_STEADY_BONUS_MINUTES = 60;
export const REPORT_QUIET_SLOT_BONUS_MINUTES = 60;
export const REPORT_QUIET_SLOT_RADAR_MINUTES = 300;
export const REPORT_FULL_FINE_MINUTES = 360;
export const REPORT_BIG_FISH_CAP_MINUTES = 450;
export const INSURE_REPORT_IMMUNE_MINUTES = 360;
export const REPORT_EARLY_MIN_RATE = 0.50;
export const REPORT_SUCCESS_RATE_3H = 0.55;
export const REPORT_REWARD_RATE_3H = 0.15;
export const REPORT_REWARD_RATE_6H = 0.35;
export const REPORT_REWARD_RATE_8H = 0.45;
export const REPORT_BIG_FISH_BONUS_START = 1.15;
export const REPORT_BIG_FISH_BONUS_MAX = 1.50;
export const REPORT_COOLDOWN_MINUTES = 30;
export const REPORT_FAIL_COOLDOWN_MINUTES = 5;
export const BOUNTY_MIN_MINUTES = 180;
export const BOUNTY_INFORMANT_RATE = 0.50;

export function slotMultiplier(isHotspot: boolean, isPrime: boolean): number {
  return (isHotspot ? HOTSPOT_MULTIPLIER : 1) * (isPrime ? PRIME_SLOT_MULTIPLIER : 1);
}

export function parkingBoostBps(multiplier: number, bonusPct: number): number {
  return Math.round(BOOST_BPS * (1 + bonusPct / 100) * multiplier);
}

export function incomeCurveForStyle(style?: string): { readonly linear: number; readonly quadratic: number } {
  if (style === 'B') return STYLE_INCOME_CURVES.B;
  if (style === 'A') return STYLE_INCOME_CURVES.A;
  return STYLE_INCOME_CURVES.S;
}

export function safeParkMinutes(style?: string): number {
  return style === 'B' ? SAFE_PARK_BALANCED_MINUTES : SAFE_PARK_MINUTES;
}

export function parkingIncomeAt(inc8h: number, boostBps: number, minutes: number, style?: string): number {
  const elapsed = Math.max(0, Math.min(CAP_MINUTES, Math.floor(minutes)));
  const progress = elapsed / CAP_MINUTES;
  const curve = incomeCurveForStyle(style);
  const share = curve.linear * progress + curve.quadratic * progress * progress;
  const earned = Math.floor(inc8h * share);
  return Math.floor(earned * (boostBps / BOOST_BPS));
}

export function parkingHourlyRateAt(inc8h: number, boostBps = BOOST_BPS, minutes = 0, style?: string): number {
  if (boostBps <= 0 || minutes >= CAP_MINUTES) return 0;
  const clamped = Math.max(0, Math.min(CAP_MINUTES, minutes));
  const progress = clamped / CAP_MINUTES;
  const curve = incomeCurveForStyle(style);
  const slope = curve.linear + 2 * curve.quadratic * progress;
  const avgHourly = inc8h / (CAP_MINUTES / 60);
  return Math.round(avgHourly * slope * (boostBps / BOOST_BPS));
}

export function incomeCurveRates(inc8h: number, boostBps = BOOST_BPS, style?: string) {
  const total = parkingIncomeAt(inc8h, boostBps, CAP_MINUTES, style);
  const curve = incomeCurveForStyle(style);
  const avgHourly = (inc8h / (CAP_MINUTES / 60)) * (boostBps / BOOST_BPS);
  const start = Math.round(avgHourly * curve.linear);
  const mid = Math.round(avgHourly * (curve.linear + curve.quadratic));
  const end = Math.round(avgHourly * (curve.linear + 2 * curve.quadratic));
  return { total, start, mid, end };
}

export function reportThresholds(style?: string, isPrime = true) {
  const steadyBonus = style === 'S' ? REPORT_STEADY_BONUS_MINUTES : 0;
  const quietBonus = isPrime ? 0 : REPORT_QUIET_SLOT_BONUS_MINUTES;
  const minMinutes = REPORT_MIN_MINUTES + steadyBonus + quietBonus;
  const fullMinutes = Math.min(REPORT_BIG_FISH_CAP_MINUTES, REPORT_FULL_FINE_MINUTES + steadyBonus + quietBonus);
  const radarMinutes = isPrime ? minMinutes : Math.max(minMinutes, REPORT_QUIET_SLOT_RADAR_MINUTES);
  return { minMinutes, fullMinutes, radarMinutes, steadyBonus, quietBonus };
}

export function reportQuote(rawFine: number, parkedMs: number, options?: { style?: string; isPrime?: boolean }) {
  const minutes = Math.floor(Math.max(0, parkedMs) / MINUTE_MS);
  const { minMinutes, fullMinutes, radarMinutes } = reportThresholds(options?.style, options?.isPrime ?? true);
  if (minutes < minMinutes) {
    return {
      reportable: false, fineRate: 0, fine: 0, isBigFish: false,
      successRate: 0, instantRewardRate: 0, instantReward: 0, creditMultiplier: 1, poolCredit: 0,
      minMinutes, fullMinutes, radarMinutes
    };
  }
  const isBigFish = minutes >= fullMinutes;
  const earlyProgress = Math.min(1, (minutes - minMinutes) / Math.max(1, fullMinutes - minMinutes));
  const lateProgress = isBigFish
    ? Math.min(1, (minutes - fullMinutes) / Math.max(1, CAP_MINUTES - fullMinutes))
    : 0;
  const fineRate = isBigFish
    ? 1
    : REPORT_EARLY_MIN_RATE + (1 - REPORT_EARLY_MIN_RATE) * earlyProgress;
  const successRate = isBigFish
    ? 1
    : REPORT_SUCCESS_RATE_3H + (1 - REPORT_SUCCESS_RATE_3H) * earlyProgress;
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
    successRate, instantRewardRate, instantReward, creditMultiplier, poolCredit,
    minMinutes, fullMinutes, radarMinutes
  };
}

export function parkingFine(fine8h: number, elapsedMs: number, style?: string) {
  const parkedMs = Math.max(0, elapsedMs);
  const minutes = Math.floor(parkedMs / MINUTE_MS);
  const safeMin = safeParkMinutes(style);
  if (minutes < safeMin) {
    const safeLeftMs = safeMin * MINUTE_MS - parkedMs;
    return { amount: 0, refreshInMs: safeLeftMs, inSafeWindow: true, safeLeftMs, safeMinutes: safeMin, isOvertime: false };
  }
  const isOvertime = minutes > CAP_MINUTES;
  const normalProgress = (minutes - safeMin) / (CAP_MINUTES - safeMin);
  const overtimeRange = OVERTIME_CAP_MINUTES - CAP_MINUTES;
  const overtimeProgress = Math.min(overtimeRange, minutes - CAP_MINUTES) / overtimeRange;
  const amount = isOvertime
    ? Math.round(fine8h * (1 + FINE_CURVE.overtime * overtimeProgress))
    : Math.round(fine8h * (FINE_CURVE.linear * normalProgress +
      FINE_CURVE.accelerated * Math.pow(normalProgress, FINE_CURVE.exponent)));
  return {
    amount, inSafeWindow: false, safeLeftMs: 0, safeMinutes: safeMin, isOvertime,
    refreshInMs: minutes < OVERTIME_CAP_MINUTES ? MINUTE_MS - parkedMs % MINUTE_MS : null
  };
}

export function ticketHostReward(
  fine: number, ticketCount: number, fullLimit = TICKET_DAILY_FULL_LIMIT,
  fullShare = TICKET_HOST_SHARE, extraShare = TICKET_EXTRA_SHARE
): number {
  return Math.floor(fine * (ticketCount < fullLimit ? fullShare : extraShare));
}

export interface PokedexMilestone {
  count: number;
  title: string;
  bonusPct: number;
  coinReward: number;
}

export const POKEDEX_BASE_MILESTONES: readonly PokedexMilestone[] = [
  { count: 3, title: '新手车迷', bonusPct: 1, coinReward: 5000 },
  { count: 6, title: '街头老炮', bonusPct: 2, coinReward: 15000 },
  { count: 10, title: '车库达人', bonusPct: 3, coinReward: 35000 },
  { count: 15, title: '豪车鉴赏家', bonusPct: 5, coinReward: 80000 },
  { count: 20, title: '车界大亨', bonusPct: 7, coinReward: 180000 },
  { count: 25, title: '传奇收藏家', bonusPct: 9, coinReward: 380000 }
];
export const POKEDEX_EXT_STEP = 6;
export const POKEDEX_MAX_BONUS_PCT = 12;
export const POKEDEX_EXT_COIN_REWARD = 500000;

export function pokedexMilestones(totalModels: number): PokedexMilestone[] {
  const cap = Math.max(totalModels, 25);
  const list: PokedexMilestone[] = POKEDEX_BASE_MILESTONES.filter(m => m.count <= cap);
  // 未来扩充新车时，从 31 款起每多 +6 款自动延展新档位（收益加成安全封顶 +12%，老玩家已达档位永不倒退）
  let step = 1;
  for (let count = 25 + POKEDEX_EXT_STEP; count <= totalModels; count += POKEDEX_EXT_STEP) {
    list.push({
      count,
      title: '殿堂收藏家 ' + step,
      bonusPct: Math.min(POKEDEX_MAX_BONUS_PCT, 9 + step),
      coinReward: POKEDEX_EXT_COIN_REWARD
    });
    step++;
  }
  return list;
}

export function pokedexBonusForCount(unlockedCount: number, totalModels = 26): number {
  let bonus = 0;
  for (const m of pokedexMilestones(Math.max(totalModels, unlockedCount))) {
    if (unlockedCount >= m.count) bonus = m.bonusPct;
  }
  return bonus;
}

export function pokedexProgress(unlockedCount: number, totalModels: number, claimedCounts: readonly number[] = []) {
  const milestones = pokedexMilestones(Math.max(totalModels, unlockedCount));
  const claimed = new Set(claimedCounts);
  let current: PokedexMilestone | null = null;
  let next: PokedexMilestone | null = null;
  const tiers: (PokedexMilestone & { unlocked: boolean; claimed: boolean; claimable: boolean })[] = [];
  for (const m of milestones) {
    const unlocked = unlockedCount >= m.count;
    const isClaimed = claimed.has(m.count);
    if (unlocked) current = m;
    else if (!next) next = m;
    tiers.push({ ...m, unlocked, claimed: isClaimed, claimable: unlocked && !isClaimed });
  }
  return {
    unlockedCount,
    totalModels,
    bonusPct: current ? current.bonusPct : 0,
    current,
    next,
    tiers,
    claimableCount: tiers.filter(t => t.claimable).length,
    claimableCoins: tiers.filter(t => t.claimable).reduce((sum, t) => sum + t.coinReward, 0)
  };
}
