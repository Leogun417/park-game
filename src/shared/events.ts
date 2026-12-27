import type { DispatchMission } from './dispatch.js';

export type VoucherKind = 'buy' | 'sell';
export type VoucherTier = 'silver' | 'gold' | 'prism';

export interface EventVoucherTierDef {
  readonly tier: VoucherTier;
  readonly name: string;
  readonly icon: string;
  readonly buyRate: number;
  readonly sellRate: number;
  readonly weight: number;
  readonly boostedWeight: number;
  readonly cashoutMultE: number;
  readonly cashoutMin: number;
}

export interface EventMarketPromo {
  readonly buyRate: number;
  readonly buyLimit: number;
  readonly sellRate: number;
  readonly sellLimit: number;
  /** 高价卖车（普惠与卖车券）仅限活动开启前购入的老车，防止活动期现买现卖套利 */
  readonly sellOldCarsOnly: boolean;
  readonly mergeCount: number;
  readonly dailyTaskTitle: string;
  readonly dailyTaskDesc: string;
  readonly tiers: readonly EventVoucherTierDef[];
}

export interface SeasonalEventLoginGift {
  readonly startAt: number;
  readonly endAt: number;
  readonly coinMultE: number;
  readonly tempCarModelId?: string;
  readonly tempCarHours?: number;
  readonly voucherTier?: VoucherTier;
  readonly title: string;
  readonly desc: string;
  readonly openLabel?: string;
}

export interface SeasonalEvent {
  readonly id: string;
  readonly name: string;
  readonly shortBadge: string;
  readonly banner: string;
  readonly themeClass: string;
  readonly landscapeBg: string;
  readonly portraitBg: string;
  readonly snow: boolean;
  readonly fireworks?: boolean;
  readonly startAt: number;
  readonly endAt: number;
  readonly extraMissions: readonly DispatchMission[];
  readonly specialPool: readonly string[];
  readonly loginGift?: SeasonalEventLoginGift;
  readonly marketPromo?: EventMarketPromo;
}

export const NEWYEAR_VOUCHER_TIERS: readonly EventVoucherTierDef[] = [
  {
    tier: 'silver',
    name: '银券 · 顺心焕新',
    icon: '🟦',
    buyRate: 0.85,
    sellRate: 0.78,
    weight: 58,
    boostedWeight: 44,
    cashoutMultE: 0.04,
    cashoutMin: 500
  },
  {
    tier: 'gold',
    name: '金券 · 鸿运焕新',
    icon: '🟪',
    buyRate: 0.78,
    sellRate: 0.85,
    weight: 34,
    boostedWeight: 42,
    cashoutMultE: 0.08,
    cashoutMin: 1000
  },
  {
    tier: 'prism',
    name: '彩券 · 锦鲤头彩',
    icon: '🟨',
    buyRate: 0.68,
    sellRate: 0.92,
    weight: 8,
    boostedWeight: 14,
    cashoutMultE: 0.15,
    cashoutMin: 2000
  }
];

export function voucherTierDef(promo: EventMarketPromo | undefined, tier: VoucherTier): EventVoucherTierDef | undefined {
  return promo?.tiers.find(t => t.tier === tier);
}

export function formatDiscountLabel(kind: VoucherKind, rate: number): string {
  if (kind === 'buy') {
    const fold = Number((rate * 10).toFixed(1));
    return `${fold} 折买车`;
  }
  return `${Math.round(rate * 100)}% 高价卖车`;
}

export const XMAS_DISPATCH_MISSION: DispatchMission = {
  id: 'xmas_delivery' as DispatchMission['id'],
  icon: '🎅',
  name: '圣诞派礼 · 帮圣诞老人送礼物',
  tagline: '圣诞限定 · 全车型可接 · 4 小时 · 概率掉道具 / 8h 特殊限定车 · 每日限 1 单',
  flavor: '麋鹿集体请病假，圣诞老人紧急征用你的爱车钻烟囱派礼，全车型都能接！',
  minTier: 1,
  durationMinutes: 240,
  goldRatio: 0.20,
  bonusBaseChance: 0.34,
  bonusPerExtraTier: 0,
  bonusMaxChance: 0.34,
  bonusLabel: '18% 掉 8h 随机特殊限定车（含圣诞雪橇） · 16% 道具（含限定「满院发糖烟花」/「执法免责券」）',
  dailyLimit: 1,
  maxConcurrent: 1
};

export const NEWYEAR_DISPATCH_MISSION: DispatchMission = {
  id: 'newyear_parade' as DispatchMission['id'],
  icon: '🎊',
  name: '贺岁车展巡游 · 新年焕新专车',
  tagline: '元旦限定 · 全车型可接 · 4 小时 · 100% 必掉随机焕新券 · 每日限 1 单',
  flavor: '新年车展全城巡游，派出一台爱车撑场子，主办方当场塞给你一张买车/卖车焕新券！',
  minTier: 1,
  durationMinutes: 240,
  goldRatio: 0.20,
  bonusBaseChance: 1.0,
  bonusPerExtraTier: 0,
  bonusMaxChance: 1.0,
  bonusLabel: '100% 必掉 1 张随机焕新券（买车 8.5~6.8 折 / 卖车 78%~92%；T4+ 车或幸运符提升金/彩券概率）',
  dailyLimit: 1,
  maxConcurrent: 1
};

export const SEASONAL_EVENTS: readonly SeasonalEvent[] = [
  {
    id: 'xmas_2026',
    name: '🎅 圣诞狂欢局',
    shortBadge: '🎄 圣诞活动',
    banner: '圣诞限定雪景车场 + 圣诞派礼副业 + 平安夜/圣诞节免费领 12h 涡轮雪橇！',
    themeClass: 'event-xmas',
    landscapeBg: '/art/courtyard-xmas.jpg?v=2',
    portraitBg: '/art/bg1-courtyard-xmas.jpg?v=3',
    snow: true,
    startAt: Date.parse('2026-12-19T00:00:00+08:00'),
    endAt: Date.parse('2026-12-25T23:59:59+08:00'),
    extraMissions: [XMAS_DISPATCH_MISSION],
    specialPool: ['sp_xmas', 'sp01', 'sp02', 'sp03', 'sp04', 'sp05', 'sp06'],
    loginGift: {
      startAt: Date.parse('2026-12-24T00:00:00+08:00'),
      endAt: Date.parse('2026-12-25T23:59:59+08:00'),
      coinMultE: 0.30,
      tempCarModelId: 'sp_xmas',
      tempCarHours: 12,
      title: '🎁 圣诞老人大礼包',
      desc: '含 0.30×E 圣诞金币红包 + 12 小时限定「圣诞老人的涡轮雪橇」体验车（按你当前最强车定档）！',
      openLabel: '12 月 24 日 00:00 开放领取'
    }
  },
  {
    id: 'newyear_2027',
    name: '🧧 元旦·新年焕新局',
    shortBadge: '🎊 新年焕新',
    banner: '全民享 9 折买车（×1）与 72% 高价卖旧车（×2），跑贺岁巡游 & 每日活跃领焕新券，最高 6.8 折买车 / 92% 卖车！',
    themeClass: 'event-newyear',
    landscapeBg: '/art/courtyard-newyear.jpg?v=1',
    portraitBg: '/art/bg1-courtyard-newyear.jpg?v=1',
    snow: false,
    fireworks: true,
    startAt: Date.parse('2027-01-01T00:00:00+08:00'),
    endAt: Date.parse('2027-01-03T23:59:59+08:00'),
    extraMissions: [NEWYEAR_DISPATCH_MISSION],
    specialPool: ['sp01', 'sp02', 'sp03', 'sp04', 'sp05', 'sp06'],
    loginGift: {
      startAt: Date.parse('2027-01-01T00:00:00+08:00'),
      endAt: Date.parse('2027-01-03T23:59:59+08:00'),
      coinMultE: 0.20,
      voucherTier: 'gold',
      title: '🧧 跨年好运礼',
      desc: '含 0.20×E 元旦金币红包 + 保底 1 张「🟪 金券 · 鸿运焕新」（7.8 折买车或 85% 卖旧车）！',
      openLabel: '1 月 1 日 00:00 开放领取'
    },
    marketPromo: {
      buyRate: 0.90,
      buyLimit: 1,
      sellRate: 0.72,
      sellLimit: 2,
      sellOldCarsOnly: true,
      mergeCount: 3,
      dailyTaskTitle: '每日焕新活跃签',
      dailyTaskDesc: '今日完成任意 1 次停车、贴条、举报、互动或派遣即可领 1 张随机焕新券',
      tiers: NEWYEAR_VOUCHER_TIERS
    }
  }
];

export function getActiveEvent(now = Date.now(), disabledIds: readonly string[] = []): SeasonalEvent | null {
  const disabled = new Set(disabledIds);
  return SEASONAL_EVENTS.find(ev => !disabled.has(ev.id) && now >= ev.startAt && now <= ev.endAt) || null;
}
