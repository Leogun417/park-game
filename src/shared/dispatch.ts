export const DISPATCH_DAILY_LIMIT = 2;
export const DISPATCH_MAX_CONCURRENT = 1;

export interface DispatchTierRule {
  readonly level: number;
  readonly title: string;
  readonly minModels: number;
  readonly minTiers: number;
  readonly minHighestTier: number;
  readonly maxConcurrent: number;
  readonly dailyLimit: number;
}

export const DISPATCH_TIERS: readonly DispatchTierRule[] = [
  { level: 1, title: '个人接单', minModels: 0, minTiers: 0, minHighestTier: 0, maxConcurrent: 1, dailyLimit: 2 },
  { level: 2, title: '小型车行', minModels: 3, minTiers: 2, minHighestTier: 2, maxConcurrent: 2, dailyLimit: 3 },
  { level: 3, title: '副业车队', minModels: 5, minTiers: 3, minHighestTier: 3, maxConcurrent: 3, dailyLimit: 4 },
  { level: 4, title: '进阶车行', minModels: 8, minTiers: 4, minHighestTier: 4, maxConcurrent: 4, dailyLimit: 5 },
  { level: 5, title: '豪华车行', minModels: 11, minTiers: 5, minHighestTier: 5, maxConcurrent: 5, dailyLimit: 6 }
];

export interface DispatchTierProgress {
  level: number;
  title: string;
  maxConcurrent: number;
  dailyLimit: number;
  distinctModels: number;
  distinctTiers: number;
  highestTier: number;
  next: DispatchTierRule | null;
}

export function evaluateDispatchTier(permanentModels: readonly { id: string; tier: number }[]): DispatchTierProgress {
  const modelIds = new Set<string>();
  const tiers = new Set<number>();
  let highestTier = 0;
  for (const m of permanentModels) {
    modelIds.add(m.id);
    if (m.tier > 0) {
      tiers.add(m.tier);
      if (m.tier > highestTier) highestTier = m.tier;
    }
  }
  const distinctModels = modelIds.size;
  const distinctTiers = tiers.size;
  let current = DISPATCH_TIERS[0];
  for (const rule of DISPATCH_TIERS) {
    if (distinctModels >= rule.minModels && distinctTiers >= rule.minTiers && highestTier >= rule.minHighestTier) {
      current = rule;
    }
  }
  const next = DISPATCH_TIERS.find(r => r.level === current.level + 1) || null;
  return {
    level: current.level,
    title: current.title,
    maxConcurrent: current.maxConcurrent,
    dailyLimit: current.dailyLimit,
    distinctModels,
    distinctTiers,
    highestTier,
    next
  };
}

// 与 rules.ts 锚点保持一致，避免前端 shared 模块反向依赖 server/rules.ts。
const BASE_PRICE_ANCHOR = 32800;
const BASE_INC8H_ANCHOR = 16000;
const INCOME_ALPHA = 0.40;

export type DispatchMissionId = 'freight' | 'night_ride' | 'wedding' | 'movie_stunt' | 'vip_escort' | 'xmas_delivery';

export interface DispatchMission {
  readonly id: DispatchMissionId;
  readonly icon: string;
  readonly name: string;
  readonly tagline: string;
  readonly flavor: string;
  readonly minTier: number;
  readonly durationMinutes: number;
  readonly goldRatio: number;
  readonly bonusBaseChance: number;
  readonly bonusPerExtraTier: number;
  readonly bonusMaxChance: number;
  readonly bonusLabel: string;
  /** 每日全账号可接该项目的次数上限，0 表示不限。 */
  readonly dailyLimit: number;
  /** 同时间可执行该项目的车辆上限，0 表示不限。 */
  readonly maxConcurrent: number;
}

export const DISPATCH_MISSIONS: readonly DispatchMission[] = [
  {
    id: 'freight',
    icon: '📦',
    name: '搬家拉货 · 货拉拉急单',
    tagline: '全车型可接 · 2 小时快结纯金币 · 0.5% 特殊车彩蛋',
    flavor: '业主火急火燎搬家，后备箱塞满纸箱，五菱宏光直呼专业对口！',
    minTier: 1,
    durationMinutes: 120,
    goldRatio: 0.10,
    bonusBaseChance: 0.005,
    bonusPerExtraTier: 0,
    bonusMaxChance: 0.005,
    bonusLabel: '0.5% 极低彩蛋掉 8h 特殊限定车（其余纯保底金币）',
    dailyLimit: 0,
    maxConcurrent: 0
  },
  {
    id: 'night_ride',
    icon: '🚕',
    name: '顺风接单 · 顺路带醉友',
    tagline: 'T2+ 车型 · 4 小时 · 概率掉道具 / 1% 特殊车 · 每日限 2 单',
    flavor: '刚接上单，副驾大哥一路激情背诵《出师表》，临下车硬塞了一张道具券！',
    minTier: 2,
    durationMinutes: 240,
    goldRatio: 0.18,
    bonusBaseChance: 0.16,
    bonusPerExtraTier: 0.02,
    bonusMaxChance: 0.23,
    bonusLabel: '1% 掉 8h 特殊限定车 · 15%～22% 掉随机道具（违停险 / 随手拍 / 反光锥）',
    dailyLimit: 2,
    maxConcurrent: 2
  },
  {
    id: 'wedding',
    icon: '💐',
    name: '豪车婚庆头车 · 接亲撑场面',
    tagline: 'T4+ 车型 · 6 小时 · 丰厚红包 + 违停险 / 护盾 / 2% 特殊车 · 每日限 1 单',
    flavor: '新郎点名要豪车压阵，一路鞭炮齐鸣，喜糖红包塞满副驾！',
    minTier: 4,
    durationMinutes: 360,
    goldRatio: 0.27,
    bonusBaseChance: 0.245,
    bonusPerExtraTier: 0,
    bonusMaxChance: 0.245,
    bonusLabel: '2% 掉 8h 特殊限定车 · 2.5% 稀有护盾 · 20% 违停险',
    dailyLimit: 1,
    maxConcurrent: 1
  },
  {
    id: 'movie_stunt',
    icon: '🎬',
    name: '剧组飙车替身 · 借车拍大片',
    tagline: 'T5+ 车型 · 8 小时 · 3.5% 特殊车 + 高阶豪车体验 · 每日限 1 单',
    flavor: '导演嫌道具车太假，借你的车拍了段漂移特写，制片顺手借你一台高阶豪车爽一轮！',
    minTier: 5,
    durationMinutes: 480,
    goldRatio: 0.32,
    bonusBaseChance: 0.09,
    bonusPerExtraTier: 0.02,
    bonusMaxChance: 0.13,
    bonusLabel: '3.5% 掉 8h 特殊限定车 · 5.5%～9.5% 掉 8h 高一档豪车体验',
    dailyLimit: 1,
    maxConcurrent: 1
  },
  {
    id: 'vip_escort',
    icon: '🕶️',
    name: '神秘大佬接机 · 顶级商务局',
    tagline: 'T6+ 车型 · 10 小时 · 5% 特殊车 + 5% T7 体验 + 道具 · 每日限 1 单',
    flavor: '黑衣保镖拉开车门，大佬全程只说了三个字：“格局大了”，下车留下厚厚一叠酬劳！',
    minTier: 6,
    durationMinutes: 600,
    goldRatio: 0.36,
    bonusBaseChance: 0.36,
    bonusPerExtraTier: 0,
    bonusMaxChance: 0.36,
    bonusLabel: '5% 掉 8h 特殊限定车 · 5% 掉 8h T7 殿堂体验 · 4% 稀有护盾 · 22% 违停险',
    dailyLimit: 1,
    maxConcurrent: 1
  }
];

export function dispatchMissionById(id: string, extraMissions: readonly DispatchMission[] = []): DispatchMission | undefined {
  return extraMissions.find(m => m.id === id) || DISPATCH_MISSIONS.find(m => m.id === id);
}

export function dispatchBaseIncome(price: number): number {
  return BASE_INC8H_ANCHOR * Math.pow(Math.max(BASE_PRICE_ANCHOR, price) / BASE_PRICE_ANCHOR, INCOME_ALPHA);
}

export interface DispatchQuote {
  mission: DispatchMission;
  eligible: boolean;
  reason: string;
  rewardCoins: number;
  bonusChance: number;
  durationMs: number;
}

export function dispatchQuote(
  missionId: string, modelPrice: number, modelTier: number, extraMissions: readonly DispatchMission[] = []
): DispatchQuote | null {
  const mission = dispatchMissionById(missionId, extraMissions);
  if (!mission) return null;
  const eligible = modelTier >= mission.minTier;
  const baseInc = dispatchBaseIncome(modelPrice);
  const rewardCoins = Math.max(500, Math.round((baseInc * mission.goldRatio) / 100) * 100);
  const extraTiers = Math.max(0, modelTier - mission.minTier);
  const bonusChance = mission.bonusBaseChance <= 0
    ? 0
    : Math.min(mission.bonusMaxChance, Number((mission.bonusBaseChance + extraTiers * mission.bonusPerExtraTier).toFixed(3)));
  return {
    mission,
    eligible,
    reason: eligible ? '' : '需要 T' + mission.minTier + '+ 车型',
    rewardCoins,
    bonusChance,
    durationMs: mission.durationMinutes * 60_000
  };
}
