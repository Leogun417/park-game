import { reportPoolBasis } from './report-pool.js';
import type { SpecialEnforcementMods } from './special-cars.js';

export const MINUTE_MS = 60_000;
export const BOOST_BPS = 10_000;
export const CAP_MINUTES = 480;
export const OVERTIME_CAP_MINUTES = 720;
export const SAFE_PARK_MINUTES = 10;
export const SAFE_PARK_BALANCED_MINUTES = 20;
// 短停冷启动爬坡：前 30 分钟（覆盖各车型落位保护期）按 40% 速率计息，30–90 分钟线性回正至 100%，满 90 分钟后与原曲线完全一致。
export const WARMUP_FLAT_MINUTES = 30;
export const WARMUP_END_MINUTES = 90;
export const WARMUP_MIN_PCT = 40;
export const PRIME_SLOT_INDEX = 0;
export const PRIME_SLOT_MULTIPLIER = 1.15;
export const HOTSPOT_MULTIPLIER = 1.25;
export const PUBLIC_SLOT_MULTIPLIER = 0.75;
export const TICKET_DAILY_FULL_LIMIT = 6;
export const TICKET_HOST_SHARE = 0.85;
export const TICKET_EXTRA_SHARE = 0.15;
// 三性格收益曲线（累计 = 满产 × (a·t + b·t²)，t = 分钟/480，a+b=1）。
// 稳健与均衡共用同一条温和曲线，激进把收益压到后段。
export const STYLE_INCOME_CURVES = {
  S: { linear: 0.88, quadratic: 0.12 },
  B: { linear: 0.88, quadratic: 0.12 },
  A: { linear: 0.25, quadratic: 0.75 }
} as const;
export const FINE_CURVE = { linear: 0.18, accelerated: 0.82, exponent: 2.4, overtime: 0.35 } as const;
export const REPORT_MIN_MINUTES = 180;
export const REPORT_STEADY_BONUS_MINUTES = 60;
export const REPORT_QUIET_SLOT_BONUS_MINUTES = 60;
export const REPORT_QUIET_SLOT_RADAR_MINUTES = 300;
export const REPORT_FULL_FINE_MINUTES = 360;
export const REPORT_BIG_FISH_CAP_MINUTES = 450;
export const INSURE_REPORT_IMMUNE_MINUTES = 360;
export const REPORT_EARLY_MIN_RATE = 0.45;
export const REPORT_SUCCESS_RATE_3H = 0.40;
export const REPORT_REWARD_RATE_3H = 0.12;
export const REPORT_REWARD_RATE_6H = 0.35;
export const REPORT_REWARD_RATE_8H = 0.45;
export const REPORT_BIG_FISH_BONUS_START = 1.20;
export const REPORT_BIG_FISH_BONUS_MAX = 1.65;
export const REPORT_COOLDOWN_MINUTES = 30;
export const REPORT_FAIL_COOLDOWN_MINUTES = 30;
export const REPORT_COFFEE_BONUS_RATE = 0.10;
export const REPORT_COFFEE_MAX_SUCCESS_RATE = 0.85;
export const REPORT_PRD_ALPHA = 0.25;
export const REPORT_PRD_MAX_BPS = 2000;
export const REPORT_PRD_MIN_COND_RATE = 0.08;
export const REPORT_PRD_MAX_COND_RATE = 0.92;

export function coffeeReportSuccessRate(successRate: number, driftRate: number, nightSuccessCap = 1): number {
  const cap = Math.min(REPORT_COFFEE_MAX_SUCCESS_RATE, Math.max(0, 1 - driftRate) * nightSuccessCap);
  return Math.max(0, Math.min(cap, successRate + REPORT_COFFEE_BONUS_RATE));
}

export function applyReportPrd(nominalSuccessRate: number, driftRate: number, luckBps = 0) {
  const nonDriftRoom = Math.max(0, 1 - driftRate);
  const nominalFailureRate = Math.max(0, nonDriftRoom - nominalSuccessRate);
  if (nonDriftRoom <= 1e-9 || nominalSuccessRate <= 1e-9 || nominalFailureRate <= 1e-9) {
    const cond = nonDriftRoom > 1e-9 ? Math.min(1, Math.max(0, nominalSuccessRate / nonDriftRoom)) : 0;
    return {
      active: false,
      baseCond: cond,
      adjustedCond: cond,
      successRate: nominalSuccessRate,
      failureRate: nominalFailureRate
    };
  }
  const baseCond = nominalSuccessRate / nonDriftRoom;
  const clampedBps = Math.max(-REPORT_PRD_MAX_BPS, Math.min(REPORT_PRD_MAX_BPS, Math.round(luckBps || 0)));
  const floor = Math.min(REPORT_PRD_MIN_COND_RATE, baseCond);
  const ceil = Math.max(REPORT_PRD_MAX_COND_RATE, baseCond);
  const adjustedCond = Math.max(floor, Math.min(ceil, baseCond + clampedBps / BOOST_BPS));
  const successRate = adjustedCond * nonDriftRoom;
  const failureRate = Math.max(0, nonDriftRoom - successRate);
  return { active: true, baseCond, adjustedCond, successRate, failureRate };
}

export function nextReportLuckBps(
  currentLuckBps: number,
  baseCondRate: number,
  succeeded: boolean,
  options?: { waived?: boolean }
): number {
  const cur = Math.max(-REPORT_PRD_MAX_BPS, Math.min(REPORT_PRD_MAX_BPS, Math.round(currentLuckBps || 0)));
  const p = Math.max(0, Math.min(1, baseCondRate));
  if (!succeeded && options?.waived) return cur;
  const delta = succeeded
    ? -Math.round(BOOST_BPS * REPORT_PRD_ALPHA * (1 - p))
    : Math.round(BOOST_BPS * REPORT_PRD_ALPHA * p);
  return Math.max(-REPORT_PRD_MAX_BPS, Math.min(REPORT_PRD_MAX_BPS, cur + delta));
}

// 稳健(S)/均衡(B) 夜间（00:00–08:00）雾夜隐匿概率（0 罚金、15m 冷却，不推高普通失败罚款率）
export const NIGHT_STEALTH_RATES = {
  S: 0.25,
  B: 0.15,
  A: 0
} as const;

// 稳健(S)/均衡(B) 夜间巡航补贴（不可剥夺，离场必发、不计入罚金基数；公共车场不发放，体验/限定车折半）
export const NIGHT_CRUISE_MIN_MINUTES = 60;
export const NIGHT_CRUISE_BONUS_RATES = {
  S: 0.24,
  B: 0.26,
  A: 0
} as const;

export function nightOverlapMinutes(parkedAt: number, exitTime: number, capMinutes = CAP_MINUTES) {
  const effectiveMinutes = Math.max(0, Math.min(capMinutes, Math.floor(Math.max(0, exitTime - parkedAt) / MINUTE_MS)));
  if (effectiveMinutes <= 0 || !parkedAt) return { effectiveMinutes: 0, nightMinutes: 0 };
  const start = ((Math.floor(parkedAt / MINUTE_MS) + 480) % 1440 + 1440) % 1440;
  const end = start + effectiveMinutes;
  const overlap1 = Math.max(0, Math.min(end, 480) - Math.max(start, 0));
  const overlap2 = Math.max(0, Math.min(end, 1920) - Math.max(start, 1440));
  return { effectiveMinutes, nightMinutes: overlap1 + overlap2 };
}

export function nightCruiseBonusAmount(params: {
  style?: string;
  income: number;
  parkedAt: number;
  exitTime: number;
  isPublic?: boolean;
  isTempOrSpecial?: boolean;
  capMinutes?: number;
}) {
  const { style, income, parkedAt, exitTime, isPublic = false, isTempOrSpecial = false, capMinutes = CAP_MINUTES } = params;
  const baseRate = style === 'S' ? NIGHT_CRUISE_BONUS_RATES.S : style === 'B' ? NIGHT_CRUISE_BONUS_RATES.B : 0;
  const { effectiveMinutes, nightMinutes } = nightOverlapMinutes(parkedAt, exitTime, capMinutes);
  if (income <= 0 || isPublic || baseRate <= 0 || effectiveMinutes <= 0 || nightMinutes < NIGHT_CRUISE_MIN_MINUTES) {
    return { amount: 0, rate: 0, effectiveMinutes, nightMinutes };
  }
  const rate = isTempOrSpecial ? baseRate / 2 : baseRate;
  const amount = Math.floor(income * (nightMinutes / effectiveMinutes) * rate);
  return { amount, rate, effectiveMinutes, nightMinutes };
}

export interface ReportFailTier {
  readonly tier: number;
  readonly fineMultiplier: number;
  readonly cooldownMinutes: number;
  readonly creditPenaltyRate: number;
}

/** 早举报普通失败当日梯度惩罚（每日 00:00 重置；大肥鱼夜间失败固定按第 1 档处理） */
export const REPORT_FAIL_TIERS: readonly ReportFailTier[] = [
  { tier: 1, fineMultiplier: 1.0, cooldownMinutes: 30, creditPenaltyRate: 0 },
  { tier: 2, fineMultiplier: 1.8, cooldownMinutes: 50, creditPenaltyRate: 0.15 },
  { tier: 3, fineMultiplier: 2.8, cooldownMinutes: 80, creditPenaltyRate: 0.30 },
  { tier: 4, fineMultiplier: 4.0, cooldownMinutes: 120, creditPenaltyRate: 0.50 }
] as const;

export function reportFailTierFor(dailyEarlyFailCount = 0, isBigFish = false): ReportFailTier {
  if (isBigFish) return REPORT_FAIL_TIERS[0];
  const idx = Math.min(REPORT_FAIL_TIERS.length - 1, Math.max(0, Math.floor(dailyEarlyFailCount)));
  return REPORT_FAIL_TIERS[idx];
}
export const BOUNTY_MIN_MINUTES = 180;
export const BOUNTY_INFORMANT_RATE = 0.50; // 大肥鱼
export const BOUNTY_EARLY_RATE = 0.35;
export const RECENT_ENFORCEMENT_DAYS = 3;
export const RECENT_ENFORCEMENT_WINDOW_MS = RECENT_ENFORCEMENT_DAYS * 24 * 60 * MINUTE_MS;

export function slotMultiplier(isHotspot: boolean, isPrime: boolean, isPublic = false): number {
  if (isPublic) return PUBLIC_SLOT_MULTIPLIER;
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
  // 用整数百分数计算，防止临界整数下浮一枚金币。
  const linear = Math.round(incomeCurveForStyle(style).linear * 100);
  const numerator = elapsed * (linear * CAP_MINUTES + (100 - linear) * elapsed);
  const warmupPct = elapsed >= WARMUP_END_MINUTES
    ? 100
    : elapsed <= WARMUP_FLAT_MINUTES
      ? WARMUP_MIN_PCT
      : WARMUP_MIN_PCT + Math.round((100 - WARMUP_MIN_PCT) * (elapsed - WARMUP_FLAT_MINUTES) / (WARMUP_END_MINUTES - WARMUP_FLAT_MINUTES));
  const earned = warmupPct === 100
    ? Math.floor(inc8h * numerator / (100 * CAP_MINUTES * CAP_MINUTES))
    : Math.floor(inc8h * numerator * warmupPct / (10000 * CAP_MINUTES * CAP_MINUTES));
  return Math.floor(earned * boostBps / BOOST_BPS);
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

export function reportThresholds(style?: string, isPrime = true, mods?: SpecialEnforcementMods) {
  const steadyBonus = style === 'S' ? REPORT_STEADY_BONUS_MINUTES : 0;
  const quietBonus = isPrime ? 0 : REPORT_QUIET_SLOT_BONUS_MINUTES;
  const adv = mods?.thresholdAdvanceMinutes ?? 0;
  const delay = mods?.radarDelayMinutes ?? 0;
  let minMinutes = REPORT_MIN_MINUTES + steadyBonus + quietBonus;
  let fullMinutes = Math.min(REPORT_BIG_FISH_CAP_MINUTES, REPORT_FULL_FINE_MINUTES + (style === 'A' ? 60 : steadyBonus) + quietBonus);
  let radarMinutes = style === 'A' ? minMinutes + 120 : isPrime ? minMinutes : Math.max(minMinutes, REPORT_QUIET_SLOT_RADAR_MINUTES);
  if (adv > 0) {
    minMinutes = Math.max(BOUNTY_MIN_MINUTES, minMinutes - adv);
    fullMinutes = Math.max(minMinutes + 60, fullMinutes - adv);
    radarMinutes = Math.max(minMinutes, radarMinutes - adv);
  }
  if (delay > 0) {
    radarMinutes = Math.min(CAP_MINUTES, radarMinutes + delay);
  }
  return { minMinutes, fullMinutes, radarMinutes, steadyBonus, quietBonus };
}

export function reportQuote(rawFine: number, parkedMs: number, options?: { style?: string; isPrime?: boolean; mods?: SpecialEnforcementMods }) {
  const minutes = Math.floor(Math.max(0, parkedMs) / MINUTE_MS);
  const { minMinutes, fullMinutes, radarMinutes } = reportThresholds(options?.style, options?.isPrime ?? true, options?.mods);
  const reportable = minutes >= minMinutes;
  const isBigFish = minutes >= fullMinutes;
  const span = isBigFish ? CAP_MINUTES - fullMinutes : fullMinutes - minMinutes;
  const step = Math.min(span, Math.max(0, minutes - (isBigFish ? fullMinutes : minMinutes)));
  const successRate = !reportable ? 0 : isBigFish ? 1 :
    (REPORT_SUCCESS_RATE_3H + 0.40 * Math.pow(step / span, 1.4)) * (options?.style === 'A' ? 0.80 : 1);
  // 保留整数分子，避免 35% 赏金等恰好为整数时浮点下溢。
  const denominator = 100 * span;
  const interpolate = (start: number, end: number) =>
    Math.round(start * 100) * (span - step) + Math.round(end * 100) * step;
  const fineUnits = !reportable ? 0 : isBigFish ? denominator : interpolate(REPORT_EARLY_MIN_RATE, 1);
  const rewardUnits = !reportable ? 0 : isBigFish
    ? interpolate(REPORT_REWARD_RATE_6H, REPORT_REWARD_RATE_8H)
    : interpolate(REPORT_REWARD_RATE_3H, 0.30);
  const creditUnits = isBigFish ? interpolate(REPORT_BIG_FISH_BONUS_START, REPORT_BIG_FISH_BONUS_MAX) : 0;
  const fine = Math.round(rawFine * fineUnits / denominator);
  return {
    stage: !reportable ? 'locked' : minutes >= CAP_MINUTES ? 'capped' : isBigFish ? 'big'
      : minutes >= radarMinutes ? 'visible' : 'early',
    reportable, fineRate: fineUnits / denominator, fine, isBigFish, successRate,
    instantRewardRate: rewardUnits / denominator, creditMultiplier: creditUnits / denominator,
    minMinutes, fullMinutes, radarMinutes,
    ...reportRewards(fine, rewardUnits, creditUnits, denominator)
  };
}

function reportRewards(fine: number, rewardUnits: number, creditUnits: number, denominator: number) {
  const instantReward = Math.floor(fine * rewardUnits / denominator);
  const poolBasis = reportPoolBasis(fine, instantReward);
  return { instantReward, poolBasis, poolCredit: Math.round(poolBasis * creditUnits / denominator) };
}

export function parkingFine(fine8h: number, elapsedMs: number, style?: string, safeMinutesOverride?: number) {
  const parkedMs = Math.max(0, elapsedMs);
  const minutes = Math.floor(parkedMs / MINUTE_MS);
  const safeMin = safeMinutesOverride ?? safeParkMinutes(style);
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

export interface NightReportProfile {
  /** 是否处于夜间（北京时间 00:00–08:00） */
  isNight: boolean;
  /** 夜间深度 d = 1 - u² ∈ [0, 1]（开口向下抛物线：00:00/08:00 为 0，凌晨 04:00 最深为 1） */
  depth: number;
  /** 夜间成功率乘区（白天 1；夜间 0.40 + 0.35·u² ∈ [0.40, 0.75]，开口向上，最高不超过 75%） */
  successCap: number;
  /** 夜间路人举报收益倍率（白天 1；夜间 0.55 + 0.30·u² ∈ [0.55, 0.85]，开口向上） */
  rewardMultiplier: number;
  /** 夜间举报失败罚款倍率（白天 1；夜间 1.15 + 0.60·d ∈ [1.15, 1.75]，开口向下，越夜深越高） */
  failFineMultiplier: number;
  /** 夜间被贴条/举报触发免费代驾挪车概率（白天 0；夜间 0.30 + 0.60·d ∈ [0.30, 0.90]，开口向下，越夜深越高） */
  relocateRate: number;
}

const DAYTIME_NIGHT_PROFILE: NightReportProfile = {
  isNight: false,
  depth: 0,
  successCap: 1,
  rewardMultiplier: 1,
  failFineMultiplier: 1,
  relocateRate: 0
};

export function nightProfileFromDepth(depth: number, isNight = true): NightReportProfile {
  if (!isNight) return DAYTIME_NIGHT_PROFILE;
  const d = Math.max(0, Math.min(1, depth));
  const u2 = 1 - d; // 开口向上二次项 u² = ((h - 4) / 4)²
  return {
    isNight: true,
    depth: d,
    successCap: Number((0.40 + 0.35 * u2).toFixed(6)),
    rewardMultiplier: Number((0.55 + 0.30 * u2).toFixed(6)),
    failFineMultiplier: Number((1.15 + 0.60 * d).toFixed(6)),
    relocateRate: Number((0.30 + 0.60 * d).toFixed(6))
  };
}

/**
 * 北京时间 00:00–08:00 夜间保护二次曲线参数：
 * - 令 u = (minute - 240) / 240 ∈ [-1, 1]（对称轴凌晨 04:00），d = 1 - u² ∈ [0, 1]
 * - 成功率（开口向上）：00:00/08:00 为 75%，04:00 谷底为 40%（与激进车闪避独立乘区）
 * - 路人收益（开口向上）：00:00/08:00 为 85%，04:00 谷底为 55%
 * - 失败罚款（开口向下）：00:00/08:00 为 115%，04:00 峰值 175%（全夜高于白天）
 * - 免费代驾挪车概率（开口向下）：00:00/08:00 为 30%，04:00 峰值 90%（被贴条或举报后触发）
 */
export function nightReportProfile(time: number): NightReportProfile {
  const minute = ((Math.floor(time / MINUTE_MS) + 480) % 1440 + 1440) % 1440;
  if (minute >= 480) return DAYTIME_NIGHT_PROFILE;
  const u = (minute - 240) / 240;
  const depth = Math.max(0, Math.min(1, 1 - u * u));
  return nightProfileFromDepth(depth, true);
}

/** 兼容接口：返回 [0, 60] 的光照度（白天 60；夜间 00:00–08:00 按 60·u² 变化，04:00 为 0） */
export function daylightMinutes(time: number) {
  const profile = nightReportProfile(time);
  return profile.isNight ? Math.round(60 * (1 - profile.depth)) : 60;
}

function resolveNightProfile(params: Pick<EnforcementParams, 'nightProfile' | 'lightMinutes'>): NightReportProfile {
  if (params.nightProfile) return params.nightProfile;
  if (params.lightMinutes === undefined || params.lightMinutes >= 60) return DAYTIME_NIGHT_PROFILE;
  const depth = Math.max(0, Math.min(1, (60 - params.lightMinutes) / 60));
  return nightProfileFromDepth(depth, true);
}

interface EnforcementParams {
  parkedMs: number; inc8h: number; fine8h: number; boostBps: number; style?: string;
  driftUsed?: boolean;
  driftCount?: number;
  mods?: SpecialEnforcementMods;
  reporterIndex?: number;
  /** 举报人当日已发生的早举报普通失败次数（默认 0，对应第 1 档） */
  dailyEarlyFailCount?: number;
  bountyPrice?: number;
  insured?: boolean; income?: number; isPrime?: boolean;
  /** 轻量护航减伤（仅对路人举报正常罚金生效，取优不与保险/技能叠乘） */
  escortDiscount?: boolean;
  /** 白天权重的整数分子（兼容旧调用），0 为最深凌晨，60 为白天。 */
  lightMinutes?: number;
  /** 夜间（00:00–08:00）二次曲线参数，优先于 lightMinutes。 */
  nightProfile?: NightReportProfile;
}

function escortTakesEffect(params: Pick<EnforcementParams, 'escortDiscount' | 'insured' | 'mods'>): boolean {
  return Boolean(params.escortDiscount && !params.insured && (params.mods?.fineDiscountRate ?? 0) < 0.5);
}

function charge(raw: number, income: number, role: 'host' | 'bystander', overtime: number, params: EnforcementParams, ignoreNight = false) {
  const { insured, fine8h, mods } = params;
  const percent = role === 'host' ? 75 : 60;
  const span = OVERTIME_CAP_MINUTES - CAP_MINUTES;
  const washMult = mods?.washFeeRate ? (1 + mods.washFeeRate) : 1;
  const normalPart = Math.round(Math.min(raw, fine8h) * washMult);
  const overtimePart = Math.round(Math.max(0, raw - fine8h) * washMult);
  const insureMult = insured ? 0.40 : 1;
  const skillMult = mods?.fineDiscountRate ? (1 - mods.fineDiscountRate) : 1;
  const baseMult = insureMult * skillMult;
  const finalMult = role === 'bystander' && escortTakesEffect(params) ? Math.min(baseMult, 0.50) : baseMult;
  const discounted = Math.round(normalPart * finalMult) + overtimePart;
  const limit = Math.floor(income * (percent * span + (100 - percent) * overtime) / (100 * span));
  const capped = Math.min(discounted, limit);
  if (role === 'host' || ignoreNight) return capped;
  const night = resolveNightProfile(params);
  return Math.round(capped * night.rewardMultiplier);
}

// 同一组条件共享各分钟减免，按需计算，避免每次车场刷新都回算数百分钟。
const reliefCurves = new Map<string, { peak: number; relief: number[] }>();

function reportRelief(params: EnforcementParams, first: number, minutes: number) {
  const { inc8h, fine8h, boostBps, style, insured = false, isPrime = true, mods } = params;
  const night = resolveNightProfile(params);
  const modKey = mods
    ? [mods.safeMinutesOverride ?? 0, mods.fineDiscountRate ?? 0, mods.washFeeRate ?? 0, mods.thresholdAdvanceMinutes ?? 0].join(',')
    : '0';
  const escortFlag = escortTakesEffect(params) ? 1 : 0;
  const key = [inc8h, fine8h, boostBps, style, insured, isPrime, night.rewardMultiplier.toFixed(4), modKey, escortFlag].join('/');
  let curve = reliefCurves.get(key);
  if (!curve) {
    if (reliefCurves.size >= 512) reliefCurves.delete(reliefCurves.keys().next().value!);
    curve = { peak: 0, relief: [] };
    reliefCurves.set(key, curve);
  }
  for (let m = first + curve.relief.length; m <= Math.min(minutes, CAP_MINUTES); m++) {
    const income = parkingIncomeAt(inc8h, boostBps, m, style);
    const raw = parkingFine(fine8h, m * MINUTE_MS, style, mods?.safeMinutesOverride).amount;
    const fine = reportQuote(raw, m * MINUTE_MS, params).fine;
    const net = income - charge(fine, income, 'bystander', 0, params);
    curve.peak = Math.max(curve.peak, net);
    curve.relief.push(curve.peak - net);
  }
  if (minutes <= CAP_MINUTES) return curve.relief[minutes - first];
  return Math.round(curve.relief[CAP_MINUTES - first] * (OVERTIME_CAP_MINUTES - minutes)
    / (OVERTIME_CAP_MINUTES - CAP_MINUTES));
}

export function enforcementQuote(params: EnforcementParams) {
  const { parkedMs, inc8h, fine8h, boostBps, style, insured = false, mods } = params;
  const minutes = Math.floor(parkedMs / MINUTE_MS);
  const income = params.income ?? parkingIncomeAt(inc8h, boostBps, minutes, style);
  const penalty = parkingFine(fine8h, parkedMs, style, mods?.safeMinutesOverride);
  const span = OVERTIME_CAP_MINUTES - CAP_MINUTES;
  const overtime = Math.min(span, Math.max(0, minutes - CAP_MINUTES));
  const quote = reportQuote(penalty.amount, parkedMs, params);
  const immune = insured && minutes < INSURE_REPORT_IMMUNE_MINUTES;
  const first = Math.max(quote.minMinutes, insured ? INSURE_REPORT_IMMUNE_MINUTES : 0);
  const relief = minutes >= first && minutes < OVERTIME_CAP_MINUTES ? reportRelief(params, first, minutes) : 0;
  const fine = immune ? 0 : Math.max(0, charge(quote.fine, income, 'bystander', overtime, params) - relief);
  const denominator = 100 * (quote.isBigFish ? CAP_MINUTES - quote.fullMinutes : quote.fullMinutes - quote.minMinutes);
  const night = resolveNightProfile(params);
  const nightMultiplier = night.rewardMultiplier;
  const reportable = quote.reportable && !immune;
  const maxDrifts = mods?.maxDrifts ?? 1;
  const usedDrifts = params.driftCount ?? (params.driftUsed ? 1 : 0);
  const canDrift = usedDrifts < maxDrifts;
  const bigDriftRate = mods?.bigDriftRate ?? 0.25;
  const earlyDriftRate = mods?.earlyDriftRate ?? 0;
  const nightStealthRate = night.isNight
    ? (style === 'S' ? NIGHT_STEALTH_RATES.S : style === 'B' ? NIGHT_STEALTH_RATES.B : 0)
    : 0;
  // 激进车闪避（甩尾）与夜间成功率互为独立乘区；稳健/均衡车在夜间（00:00–08:00）享有雾夜隐匿（0 罚金、15m 冷却），
  // 复用非惩罚闪避槽位，既拉平夜间防抓能力，又不推高普通失败罚款率。
  const rawDriftRate = !reportable || !canDrift ? 0
    : quote.isBigFish && style === 'A' ? bigDriftRate
    : !quote.isBigFish && earlyDriftRate > 0 ? earlyDriftRate : 0;
  const isNightStealth = reportable && canDrift && rawDriftRate === 0 && nightStealthRate > 0;
  const driftRate = isNightStealth ? nightStealthRate : rawDriftRate;
  const baseSuccess = quote.isBigFish ? 1 : quote.successRate;
  const successRate = !reportable ? 0 : Math.max(0, (1 - driftRate) * baseSuccess * night.successCap);
  const failureRate = !reportable ? 0 : Math.max(0, 1 - driftRate - successRate);
  const escortApplied = escortTakesEffect(params);
  // 夜间失败罚款基于白天等额参考罚金再乘开口向下的夜间惩罚倍率，保证夜间失败罚款严格高于白天
  const daytimeFineRef = immune ? 0 : Math.max(0, charge(quote.fine, income, 'bystander', overtime, params, true) - relief);
  const dayBaseFailureFine = failureRate > 0 && params.reporterIndex
    ? Math.max(Math.round(params.reporterIndex / 500) * 10, Math.round(daytimeFineRef / 4)) : 0;
  const baseFailureFine = dayBaseFailureFine > 0 ? Math.round(dayBaseFailureFine * night.failFineMultiplier) : 0;
  const failTier = reportFailTierFor(params.dailyEarlyFailCount ?? 0, quote.isBigFish);
  const failureFine = baseFailureFine > 0 ? Math.round(baseFailureFine * failTier.fineMultiplier) : 0;
  const report = {
    ...quote, fine, immune, escortApplied, successRate, failureRate, driftRate, isNightStealth,
    isNight: night.isNight,
    nightMultiplier,
    nightSuccessCap: night.successCap,
    nightFailFineMultiplier: night.failFineMultiplier,
    nightRelocateRate: night.relocateRate,
    baseFailureFine, failureFine,
    failTier: failTier.tier,
    failMultiplier: failTier.fineMultiplier,
    failCooldownMinutes: failTier.cooldownMinutes,
    failCreditPenaltyRate: failTier.creditPenaltyRate,
    // 今日已累计失败次数（真实累计、不随封顶停走；预览弹窗展示用）
    failCountToday: Math.max(0, Math.round(params.dailyEarlyFailCount ?? 0)),
    estimatedDividendDelta: 0, reportable,
    ...reportRewards(fine, Math.round(quote.instantRewardRate * denominator),
      Math.round(quote.creditMultiplier * denominator), denominator)
  };
  const bountyFine = charge(penalty.amount, income, 'bystander', overtime, params);
  const paidPrice = params.bountyPrice;
  function bountyQuote(price: number) {
    const feeCap = quote.isBigFish ? price * 3 : Math.floor(price * 12 / 10);
    const feePercent = Math.round((quote.isBigFish ? BOUNTY_INFORMANT_RATE : BOUNTY_EARLY_RATE) * 100);
    const uncappedFee = Math.floor(bountyFine * feePercent / 100);
    const informantFee = Math.min(feeCap, uncappedFee);
    // 按未受 feeCap 压低的理论线人费计算入池基数，避免低 E 随手拍把被截留的线人费反向算作自己的分红贡献；
    // 被 feeCap 截留的差额归入市政金库（BOUNTY_TAX），同时单次随手拍分红贡献以 12× 购价封顶。
    const poolBasis = reportPoolBasis(bountyFine, uncappedFee);
    const rawPoolCredit = Math.round(poolBasis * Math.round(quote.creditMultiplier * denominator) / denominator);
    const poolCredit = price > 0 ? Math.min(rawPoolCredit, price * 12) : rawPoolCredit;
    return { paidPrice: price, feePercent, feeCap, informantFee, poolBasis, poolCredit, escortApplied, nightBlocked: night.isNight, estimatedDividendDelta: 0 };
  }
  return {
    ...penalty, insured, report,
    isNight: night.isNight,
    nightRelocateRate: night.relocateRate,
    bounty: minutes >= BOUNTY_MIN_MINUTES && paidPrice !== undefined ? bountyQuote(paidPrice) : null,
    hostFine: charge(penalty.amount, income, 'host', overtime, params),
    bountyFine
  };
}

export function ticketHostReward(
  fine: number, ticketCount: number, fullLimit = TICKET_DAILY_FULL_LIMIT,
  fullShare = TICKET_HOST_SHARE, extraShare = TICKET_EXTRA_SHARE
): number {
  return Math.floor(fine * (ticketCount < fullLimit ? fullShare : extraShare));
}

export interface HoldIncentive {
  role: 'owner' | 'host' | 'reporter';
  urgent: boolean;
  waitMinutes: number;
  deltaCoins: number;
  targetCoins: number;
  growthPct: number;
  progressPct: number;
  badge: string;
  headline: string;
  extraTag: string;
  subline: string;
}

export function holdIncentiveQuote(params: {
  role: 'owner' | 'host' | 'reporter';
  parkedMs: number;
  inc8h: number;
  fine8h: number;
  boostBps: number;
  style?: string;
  isPrime?: boolean;
  insured?: boolean;
  time?: number;
  driftUsed?: boolean;
  dailyTicketCount?: number;
  dailyFullLimit?: number;
  hostShare?: number;
  extraShare?: number;
}): HoldIncentive | null {
  const {
    role, parkedMs, inc8h, fine8h, boostBps, style, isPrime = true,
    dailyTicketCount = 0, dailyFullLimit = TICKET_DAILY_FULL_LIMIT,
    hostShare = TICKET_HOST_SHARE, extraShare = TICKET_EXTRA_SHARE
  } = params;
  const curMin = Math.floor(Math.max(0, parkedMs) / MINUTE_MS);
  const th = reportThresholds(style, isPrime);
  const minH = Number((th.minMinutes / 60).toFixed(1));
  const fullH = Number((th.fullMinutes / 60).toFixed(1));
  const safeMin = safeParkMinutes(style);

  if (role === 'owner') {
    if (boostBps <= 0) return null;
    if (curMin >= CAP_MINUTES) {
      const fullInc = parkingIncomeAt(inc8h, boostBps, CAP_MINUTES, style);
      return {
        role, urgent: true, waitMinutes: 0, deltaCoins: 0, targetCoins: fullInc, growthPct: 0, progressPct: 100,
        badge: '🚨 已满 8h 封顶',
        headline: '收益已封顶，超时罚金加速中！',
        extraTag: '建议立刻开回车库落袋',
        subline: '再停不会多赚一分钱，反而会挨更重的超时罚单。'
      };
    }
    const rem = CAP_MINUTES - curMin;
    // 建议步长按档位给出，但在档内用 curMin 取模换算成「距下一次提醒」的真实剩余分钟，
    // 使预告随停放时长逐分钟递减，而不是长时间卡在同一个整数上。
    const step = curMin < 60 ? 15 : curMin < 240 ? 20 : 30;
    const waitMinutes = rem <= 30 ? rem : (step - (curMin % step));
    const targetMin = Math.min(CAP_MINUTES, curMin + waitMinutes);
    const curInc = parkingIncomeAt(inc8h, boostBps, curMin, style);
    const targetInc = parkingIncomeAt(inc8h, boostBps, targetMin, style);
    const deltaCoins = Math.max(1, targetInc - curInc);
    const growthPct = curInc > 0 ? Math.round((deltaCoins / curInc) * 100) : 0;
    const nextRate = parkingHourlyRateAt(inc8h, boostBps, Math.min(CAP_MINUTES - 1, targetMin), style);
    const hitsCap = targetMin >= CAP_MINUTES;
    return {
      role, urgent: false, waitMinutes, deltaCoins, targetCoins: targetInc, growthPct,
      progressPct: Math.min(99, Math.max(4, Math.round((curMin / CAP_MINUTES) * 100))),
      badge: hitsCap ? '🏁 冲刺 8h 满产' : '🔥 搏一把更赚',
      headline: hitsCap ? '再坚持 ' + waitMinutes + ' 分钟即满 8h' : '再坚持 ' + waitMinutes + ' 分钟',
      extraTag: hitsCap ? '直达 8h 满产 · 共 ' + targetInc.toLocaleString('zh-CN') : '时薪涨至 ' + nextRate.toLocaleString('zh-CN') + '/时',
      subline: curMin < th.minMinutes
        ? '距路人可举报（' + minH + 'h）还剩 ' + (th.minMinutes - curMin) + ' 分钟，越往后每分钟赚越快！'
        : '已进入高薪加速段，多撑一会多赚一大波（留意别被好友盯上）！'
    };
  }

  const quoteAt = (ms: number) => enforcementQuote({
    ...params, parkedMs: ms,
    nightProfile: params.time === undefined ? undefined : nightReportProfile(params.time + Math.max(0, ms - parkedMs))
  });
  if (role === 'host') {
    if (curMin >= OVERTIME_CAP_MINUTES) {
      const maxFine = quoteAt(OVERTIME_CAP_MINUTES * MINUTE_MS).hostFine;
      const maxReward = ticketHostReward(maxFine, dailyTicketCount, dailyFullLimit, hostShare, extraShare);
      return {
        role, urgent: true, waitMinutes: 0, deltaCoins: 0, targetCoins: maxReward, growthPct: 0, progressPct: 100,
        badge: '💥 罚金已达巅峰',
        headline: '已达 12h 最高罚金，别再等了！',
        extraTag: '到手 ' + maxReward.toLocaleString('zh-CN') + ' 金币',
        subline: '罚金已封顶，立刻贴条把最高收益收入囊中！'
      };
    }
    if (curMin < safeMin) {
      const leftSafe = Math.max(1, safeMin - curMin);
      const waitMinutes = leftSafe + 20;
      const targetFine = quoteAt((curMin + waitMinutes) * MINUTE_MS).hostFine;
      const targetReward = ticketHostReward(targetFine, dailyTicketCount, dailyFullLimit, hostShare, extraShare);
      return {
        role, urgent: false, waitMinutes, deltaCoins: targetReward, targetCoins: targetReward, growthPct: 0,
        progressPct: Math.min(95, Math.max(5, Math.round((curMin / safeMin) * 100))),
        badge: '⏳ 落位保护中',
        headline: '再等 ' + waitMinutes + ' 分钟（过保护养 20m）',
        extraTag: leftSafe + ' 分钟后解锁贴条',
        subline: '刚停入 0 罚金，过保护后再多养一会贴条到手更香！'
      };
    }
    const curFine = quoteAt(parkedMs).hostFine;
    const curReward = ticketHostReward(curFine, dailyTicketCount, dailyFullLimit, hostShare, extraShare);
    const capTarget = curMin < CAP_MINUTES ? CAP_MINUTES : OVERTIME_CAP_MINUTES;
    const rem = capTarget - curMin;
    const step = curMin < 120 ? 20 : 30;
    const waitMinutes = rem <= 45 ? rem : (step - (curMin % step));
    const targetMin = Math.min(capTarget, curMin + waitMinutes);
    const targetFine = quoteAt(targetMin * MINUTE_MS).hostFine;
    const targetReward = ticketHostReward(targetFine, dailyTicketCount, dailyFullLimit, hostShare, extraShare);
    const deltaCoins = Math.max(0, targetReward - curReward);
    const growthPct = curReward > 0 ? Math.round((deltaCoins / curReward) * 100) : 0;
    return {
      role, urgent: false, waitMinutes, deltaCoins, targetCoins: targetReward, growthPct,
      progressPct: Math.min(99, Math.max(6, Math.round((curMin / capTarget) * 100))),
      badge: curMin >= CAP_MINUTES ? '🔥 超时加罚狂飙' : '🎣 养肥再贴',
      headline: '再养 ' + waitMinutes + ' 分钟',
      extraTag: (growthPct > 0 ? '到手涨 +' + growthPct + '% · ' : '') + '共 ' + targetReward.toLocaleString('zh-CN'),
      subline: curMin < th.minMinutes
        ? '还在你的专属收租期（' + (th.minMinutes - curMin) + ' 分钟后才开放路人举报），放心养肥再下手！'
        : '⚠️ 已进入路人举报窗口——再养赚得更狠，但小心被路人抢先截胡！'
    };
  }

  // role === 'reporter'
  if (curMin >= OVERTIME_CAP_MINUTES) {
    const maxQ = quoteAt(OVERTIME_CAP_MINUTES * MINUTE_MS).report;
    return {
      role, urgent: true, waitMinutes: 0, deltaCoins: 0, targetCoins: maxQ.instantReward, growthPct: 0, progressPct: 100,
      badge: '💥 巨肥鱼巅峰',
      headline: '已达 12h 赏金上限',
      extraTag: '立拿 +' + maxQ.instantReward.toLocaleString('zh-CN') + ' 赏金',
      subline: '赏金已封顶，成功后可获分红贡献，小心被车主开走或被别人截胡！'
    };
  }
  if (curMin < th.minMinutes) {
    const waitMinutes = Math.max(1, th.minMinutes - curMin);
    const unlockQ = quoteAt(th.minMinutes * MINUTE_MS).report;
    return {
      role, urgent: false, waitMinutes, deltaCoins: unlockQ.instantReward, targetCoins: unlockQ.instantReward, growthPct: 0,
      progressPct: Math.min(95, Math.max(5, Math.round((curMin / th.minMinutes) * 100))),
      badge: '👀 盯紧猎物',
      headline: '再等 ' + waitMinutes + ' 分钟即可开报',
      extraTag: '起步现场赏金 +' + unlockQ.instantReward.toLocaleString('zh-CN'),
      subline: '满 ' + minH + 'h 开放举报；若忍到 ' + fullH + 'h 成大肥鱼，成功后还有分红贡献。'
    };
  }
  const curQ = quoteAt(parkedMs).report;
  if (curMin < th.fullMinutes) {
    const remBig = th.fullMinutes - curMin;
    const waitMinutes = remBig <= 45 ? remBig : (30 - (curMin % 30));
    const targetMin = Math.min(th.fullMinutes, curMin + waitMinutes);
    const targetQ = quoteAt(targetMin * MINUTE_MS).report;
    const deltaCoins = Math.max(0, targetQ.instantReward - curQ.instantReward);
    const growthPct = curQ.instantReward > 0 ? Math.round((deltaCoins / curQ.instantReward) * 100) : 0;
    const hitsBig = targetMin >= th.fullMinutes;
    return {
      role, urgent: false, waitMinutes, deltaCoins, targetCoins: targetQ.instantReward, growthPct,
      progressPct: Math.min(99, Math.max(10, Math.round(((curMin - th.minMinutes) / Math.max(1, th.fullMinutes - th.minMinutes)) * 100))),
      badge: hitsBig ? '🐟 冲刺大肥鱼' : '🎣 忍一手更肥',
      headline: hitsBig ? '再养 ' + waitMinutes + ' 分钟成大肥鱼' : '再养 ' + waitMinutes + ' 分钟',
      extraTag: '成功率 ' + Math.round(curQ.successRate * 100) + '% → ' + Math.round(targetQ.successRate * 100) + '% · 共 +' + targetQ.instantReward.toLocaleString('zh-CN'),
      subline: '以上为成功时的现场赏金，等待期间成功率会随时段变化。'
    };
  }
  const capTarget = curMin < CAP_MINUTES ? CAP_MINUTES : OVERTIME_CAP_MINUTES;
  const rem = capTarget - curMin;
  const waitMinutes = rem <= 45 ? rem : (30 - (curMin % 30));
  const targetMin = Math.min(capTarget, curMin + waitMinutes);
  const targetQ = quoteAt(targetMin * MINUTE_MS).report;
  const deltaCoins = Math.max(0, targetQ.instantReward - curQ.instantReward);
  const growthPct = curQ.instantReward > 0 ? Math.round((deltaCoins / curQ.instantReward) * 100) : 0;
  return {
    role, urgent: false, waitMinutes, deltaCoins, targetCoins: targetQ.instantReward, growthPct,
    progressPct: Math.min(99, Math.max(15, Math.round((curMin / capTarget) * 100))),
    badge: '🐟 大肥鱼长肉中',
    headline: '再养 ' + waitMinutes + ' 分钟',
    extraTag: '成功可得 +' + targetQ.instantReward.toLocaleString('zh-CN') + (growthPct > 0 ? ' (+' + growthPct + '%)' : ''),
    subline: '⚠️ 越肥越香，但小心车主随时开溜或被其他好友抢先截胡！'
  };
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

export function pokedexBonusForCount(unlockedCount: number, totalModels = 36): number {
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
