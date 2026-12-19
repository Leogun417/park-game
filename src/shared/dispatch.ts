export const DISPATCH_DAILY_LIMIT = 2;
export const DISPATCH_MAX_CONCURRENT = 1;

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
}

export const DISPATCH_MISSIONS: readonly DispatchMission[] = [
  {
    id: 'freight',
    icon: '📦',
    name: '搬家拉货 · 货拉拉急单',
    tagline: '全车型可接 · 2 小时快结纯金币',
    flavor: '业主火急火燎搬家，后备箱塞满纸箱，五菱宏光直呼专业对口！',
    minTier: 1,
    durationMinutes: 120,
    goldRatio: 0.14,
    bonusBaseChance: 0,
    bonusPerExtraTier: 0,
    bonusMaxChance: 0,
    bonusLabel: '稳定现金流（无额外掉落）'
  },
  {
    id: 'night_ride',
    icon: '🚕',
    name: '顺风接单 · 顺路带醉友',
    tagline: 'T2+ 车型 · 4 小时 · 概率掉道具',
    flavor: '刚接上单，副驾大哥一路激情背诵《出师表》，临下车硬塞了一张道具券！',
    minTier: 2,
    durationMinutes: 240,
    goldRatio: 0.24,
    bonusBaseChance: 0.20,
    bonusPerExtraTier: 0.03,
    bonusMaxChance: 0.30,
    bonusLabel: '概率获赠随机道具（违停险 / 随手拍 / 反光锥）'
  },
  {
    id: 'wedding',
    icon: '💐',
    name: '豪车婚庆头车 · 接亲撑场面',
    tagline: 'T4+ 车型 · 6 小时 · 丰厚红包 + 违停险 / 稀有护盾',
    flavor: '新郎点名要豪车压阵，一路鞭炮齐鸣，喜糖红包塞满副驾！',
    minTier: 4,
    durationMinutes: 360,
    goldRatio: 0.36,
    bonusBaseChance: 0.28,
    bonusPerExtraTier: 0,
    bonusMaxChance: 0.28,
    bonusLabel: '25% 掉违停险 · 3% 稀有掉「你知道我爸是谁吗」护盾'
  },
  {
    id: 'movie_stunt',
    icon: '🎬',
    name: '剧组飙车替身 · 借车拍大片',
    tagline: 'T5+ 车型 · 8 小时 · 概率获 8h 高阶豪车体验',
    flavor: '导演嫌道具车太假，借你的车拍了段漂移特写，制片顺手借你一台高阶豪车爽一轮！',
    minTier: 5,
    durationMinutes: 480,
    goldRatio: 0.42,
    bonusBaseChance: 0.10,
    bonusPerExtraTier: 0.02,
    bonusMaxChance: 0.15,
    bonusLabel: '概率获赠 8 小时高一档豪车限时体验车'
  },
  {
    id: 'vip_escort',
    icon: '🕶️',
    name: '神秘大佬接机 · 顶级商务局',
    tagline: 'T6+ 车型 · 10 小时 · 高额酬劳 + 道具 / 8h 殿堂神车体验',
    flavor: '黑衣保镖拉开车门，大佬全程只说了三个字：“格局大了”，下车留下厚厚一叠酬劳！',
    minTier: 6,
    durationMinutes: 600,
    goldRatio: 0.48,
    bonusBaseChance: 0.47,
    bonusPerExtraTier: 0,
    bonusMaxChance: 0.47,
    bonusLabel: '30% 违停险 · 5% 稀有护盾 · 12% 掉 8h T7 殿堂神车体验'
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
    : Math.min(mission.bonusMaxChance, Number((mission.bonusBaseChance + extraTiers * mission.bonusPerExtraTier).toFixed(2)));
  return {
    mission,
    eligible,
    reason: eligible ? '' : '需要 T' + mission.minTier + '+ 车型',
    rewardCoins,
    bonusChance,
    durationMs: mission.durationMinutes * 60_000
  };
}
