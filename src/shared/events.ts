import type { DispatchMission } from './dispatch.js';

export interface SeasonalEventLoginGift {
  readonly startAt: number;
  readonly endAt: number;
  readonly coinMultE: number;
  readonly tempCarModelId: string;
  readonly tempCarHours: number;
  readonly title: string;
  readonly desc: string;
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
  readonly startAt: number;
  readonly endAt: number;
  readonly extraMissions: readonly DispatchMission[];
  readonly specialPool: readonly string[];
  readonly loginGift?: SeasonalEventLoginGift;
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
      desc: '含 0.30×E 圣诞金币红包 + 12 小时限定「圣诞老人的涡轮雪橇」体验车（按你当前最强车定档）！'
    }
  }
];

export function getActiveEvent(now = Date.now(), disabledIds: readonly string[] = []): SeasonalEvent | null {
  const disabled = new Set(disabledIds);
  return SEASONAL_EVENTS.find(ev => !disabled.has(ev.id) && now >= ev.startAt && now <= ev.endAt) || null;
}
