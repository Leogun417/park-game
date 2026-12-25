import { CAP_MINUTES, MINUTE_MS } from './economy.js';

export type SpecialSkillId =
  | 'double_drift'     // sp01: 秋名山五菱·漂移版
  | 'armored_valet'    // sp02: 装甲运钞车
  | 'noise_tax'        // sp03: 广场舞音响大巴
  | 'neighbor_feast'   // sp04: 加长林肯婚车
  | 'optical_stealth'  // sp05: 幽灵光学概念车
  | 'stink_aura'       // sp06: 环卫垃圾压缩车
  | 'xmas_airdrop';    // sp_xmas: 圣诞老人的涡轮雪橇

export interface SpecialSkillMeta {
  readonly id: SpecialSkillId;
  readonly icon: string;
  readonly name: string;
  readonly category: 'buff' | 'prank' | 'social';
  readonly summary: string;
  readonly params: Readonly<Record<string, number>>;
}

export interface SpecialModelDef {
  readonly id: string;
  readonly name: string;
  readonly style: 'S' | 'B' | 'A';
  readonly weight: number;
  readonly eventOnly?: string;
  readonly skill: SpecialSkillMeta;
}

export const SPECIAL_MIN_EFFECTIVE_PRICE = 69_800;
export const SPECIAL_MAX_EFFECTIVE_PRICE = 32_000_000;
export const SPECIAL_PRICE_MULTIPLIER = 1.15;

export const SPECIAL_MODEL_DEFS: readonly SpecialModelDef[] = [
  {
    id: 'sp01',
    name: '秋名山五菱·漂移版',
    style: 'A',
    weight: 2,
    skill: {
      id: 'double_drift',
      icon: '🌀',
      name: '排水渠过弯',
      category: 'buff',
      summary: '单次停放可甩尾 2 次（每次免疫 35 分钟）；全天候稳定触发：大肥鱼甩尾率 40%，早举报阶段（≥3h）也有 20% 概率甩尾，不受昼夜光照影响。',
      params: { maxDrifts: 2, driftImmuneMinutes: 35, bigDriftRate: 0.40, earlyDriftRate: 0.20 }
    }
  },
  {
    id: 'sp02',
    name: '装甲运钞车',
    style: 'S',
    weight: 2,
    skill: {
      id: 'armored_valet',
      icon: '🛡️',
      name: '武装押运',
      category: 'buff',
      summary: '落位免贴 30 分钟；免费预约代驾回库（每车每日限免 2 次，不占常规额度）；停满 ≥6h 安全回库获 +15% 押运奖；被抓常规罚金 -35%（与保险乘算，不保超时）。',
      params: { safeMinutes: 30, freeValetDaily: 2, escortMinMinutes: 360, escortBonusRate: 0.15, fineDiscountRate: 0.35 }
    }
  },
  {
    id: 'sp03',
    name: '广场舞音响大巴',
    style: 'B',
    weight: 2,
    skill: {
      id: 'noise_tax',
      icon: '🔊',
      name: '凤凰传奇外放',
      category: 'prank',
      summary: '停满 30 分钟后，车位主贴本车分成由 85%/15% 降至 65%/10%（多扣 20% 噪音税销毁），且本车位贴条冷却延至 5 分钟。',
      params: { activeAfterMinutes: 30, hostFullShare: 0.65, hostExtraShare: 0.10, slotCooldownMinutes: 5 }
    }
  },
  {
    id: 'sp04',
    name: '加长林肯婚车',
    style: 'B',
    weight: 2,
    skill: {
      id: 'neighbor_feast',
      icon: '🍬',
      name: '顺手蹭喜糖',
      category: 'social',
      summary: '停入时同院每有 1 辆停满 ≥15 分钟的好友外来车，收益 +8%（最高 +16%）；被贴条时从基础 15% 市政税池向同院邻居均分喜糖（单人按邻居车队基准 5% 动态封顶，保底 200，账目公开）。',
      params: { neighborMinMinutes: 15, bonusPerNeighborPct: 8, maxBonusPct: 16, candyCapRate: 0.05, candyCapMin: 200 }
    }
  },
  {
    id: 'sp05',
    name: '幽灵光学概念车',
    style: 'A',
    weight: 2,
    skill: {
      id: 'optical_stealth',
      icon: '🛸',
      name: '光学迷彩',
      category: 'prank',
      summary: '好友列表雷达曝光额外延迟 +2 小时（车位主照常可见、随手拍穿透）；路人盲点早报失败冷却延至 35 分钟（基础 30 分钟）。',
      params: { radarDelayMinutes: 120, failCooldownMinutes: 35 }
    }
  },
  {
    id: 'sp06',
    name: '环卫垃圾压缩车',
    style: 'S',
    weight: 1,
    skill: {
      id: 'stink_aura',
      icon: '🗑️',
      name: '臭气熏天',
      category: 'prank',
      summary: '停满 20 分钟开始散发臭气：让同院其他好友的车更早被路人发现和举报（提前 30 分钟），被抓时多交 15% 洗车费。不影响自己，也不会破掉对方的护盾和违停险。',
      params: { activeAfterMinutes: 20, advanceMinutes: 30, washFeeRate: 0.15 }
    }
  },
  {
    id: 'sp_xmas',
    name: '圣诞老人的涡轮雪橇',
    style: 'B',
    weight: 3,
    eventOnly: 'xmas_2026',
    skill: {
      id: 'xmas_airdrop',
      icon: '🛷',
      name: '烟囱空投',
      category: 'social',
      summary: '停满 ≥4h 安全回库时，自己额外获 +12% 圣诞红包，同时给车位主空投 5%（按车位主车队基准 6% 动态封顶）圣诞袜小礼（每日限 2 次）。',
      params: { minMinutes: 240, ownerBonusRate: 0.12, hostGiftRate: 0.05, hostGiftCapRate: 0.06, dailyLimit: 2 }
    }
  }
];

export const SPECIAL_MODEL_MAP: Readonly<Record<string, SpecialModelDef>> =
  Object.fromEntries(SPECIAL_MODEL_DEFS.map(d => [d.id, d]));

export function isSpecialModelId(modelId: string): boolean {
  return Boolean(SPECIAL_MODEL_MAP[modelId]);
}

export function specialDefById(modelId: string): SpecialModelDef | undefined {
  return SPECIAL_MODEL_MAP[modelId];
}

export function computeSpecialEffectivePrice(bestPermanentPrice: number): number {
  const raw = Math.round((Math.max(32_800, bestPermanentPrice) * SPECIAL_PRICE_MULTIPLIER) / 1000) * 1000;
  return Math.max(SPECIAL_MIN_EFFECTIVE_PRICE, Math.min(SPECIAL_MAX_EFFECTIVE_PRICE, raw));
}

export interface SpecialEnforcementMods {
  safeMinutesOverride?: number;
  radarDelayMinutes?: number;
  thresholdAdvanceMinutes?: number;
  fineDiscountRate?: number;
  washFeeRate?: number;
  maxDrifts?: number;
  bigDriftRate?: number;
  earlyDriftRate?: number;
  driftIgnoreLight?: boolean;
  driftImmuneMinutes?: number;
}

export function specialModsForCar(modelId: string, stinkActiveInLot = false): SpecialEnforcementMods {
  const def = specialDefById(modelId);
  const mods: SpecialEnforcementMods = {};
  if (def) {
    const s = def.skill;
    if (s.id === 'double_drift') {
      mods.maxDrifts = s.params.maxDrifts;
      mods.bigDriftRate = s.params.bigDriftRate;
      mods.earlyDriftRate = s.params.earlyDriftRate;
      mods.driftIgnoreLight = true;
      mods.driftImmuneMinutes = s.params.driftImmuneMinutes;
    } else if (s.id === 'armored_valet') {
      mods.safeMinutesOverride = s.params.safeMinutes;
      mods.fineDiscountRate = s.params.fineDiscountRate;
    } else if (s.id === 'optical_stealth') {
      mods.radarDelayMinutes = s.params.radarDelayMinutes;
    }
  }
  // 垃圾车光环只作用于同院其他外来车，不坑自己
  if (stinkActiveInLot && modelId !== 'sp06') {
    const sp06 = SPECIAL_MODEL_MAP.sp06.skill.params;
    mods.thresholdAdvanceMinutes = sp06.advanceMinutes;
    mods.washFeeRate = sp06.washFeeRate;
  }
  return mods;
}

export function isStinkActive(parkedAt: number, now: number): boolean {
  const reqMs = (SPECIAL_MODEL_MAP.sp06.skill.params.activeAfterMinutes || 20) * MINUTE_MS;
  return parkedAt > 0 && now - parkedAt >= reqMs;
}

export function isNoiseTaxActive(parkedAt: number, now: number): boolean {
  const reqMs = (SPECIAL_MODEL_MAP.sp03.skill.params.activeAfterMinutes || 30) * MINUTE_MS;
  return parkedAt > 0 && now - parkedAt >= reqMs;
}

export function clampRadarMinutes(radarMinutes: number): number {
  return Math.min(CAP_MINUTES, Math.max(0, radarMinutes));
}

export interface LotEffectTag {
  polarity: 'pos' | 'neg';
  shortTag: string;
  badgeText: string;
  active: boolean;
}

export function lotSpecialEffectTags(
  slots: readonly { ownerId: string; car: { playerId: string; model?: { id: string }; parkedAt?: number } | null }[],
  lotOwnerId: string,
  now = Date.now()
): LotEffectTag[] {
  const seen = new Set<string>();
  const tags: LotEffectTag[] = [];
  for (const s of slots) {
    if (s.ownerId !== lotOwnerId || !s.car || s.car.playerId === lotOwnerId) continue;
    const mid = s.car.model?.id;
    if (!mid || seen.has(mid)) continue;
    if (mid === 'sp06') {
      seen.add(mid);
      const active = isStinkActive(s.car.parkedAt || 0, now);
      tags.push({
        polarity: 'neg',
        shortTag: active ? '⚠️臭气(早报/加罚)' : '⚠️垃圾车预热',
        badgeText: active ? '⚠️ 臭气干扰' : '⚠️ 垃圾车预热',
        active
      });
    } else if (mid === 'sp03') {
      seen.add(mid);
      const active = isNoiseTaxActive(s.car.parkedAt || 0, now);
      tags.push({
        polarity: 'neg',
        shortTag: active ? '🔊噪音税' : '🔊音响预热',
        badgeText: active ? '🔊 噪音干扰' : '🔊 音响预热',
        active
      });
    } else if (mid === 'sp04') {
      seen.add(mid);
      tags.push({
        polarity: 'pos',
        shortTag: '🍬婚车分喜糖',
        badgeText: '🍬 婚车喜糖',
        active: true
      });
    } else if (mid === 'sp_xmas') {
      seen.add(mid);
      tags.push({
        polarity: 'pos',
        shortTag: '🛷雪橇空投礼',
        badgeText: '🛷 雪橇空投',
        active: true
      });
    }
  }
  return tags;
}
