import { VALET_RELOCATE_FEE_RATE, VALET_RETURN_FEE_RATE, valetTime, type ValetMode } from './shared/valet.js';
import { SPECIAL_MODEL_MAP } from './shared/special-cars.js';
import { escapeMarkup as esc, showcaseVehicleImage as carImg, type VehicleModel } from './parking-scene.js';
import { formatTempRemaining, isMobileUi } from './ui-dom.js';
import { pokedexProgress } from './shared/economy.js';
import { DISPATCH_DAILY_LIMIT, DISPATCH_MAX_CONCURRENT, DISPATCH_MISSIONS, DISPATCH_TIERS, dispatchMissionById, dispatchQuote } from './shared/dispatch.js';
import type { ActiveEventPayload, DispatchState } from './game-api.js';

export interface CarModel extends VehicleModel {
  id: string;
  price: number;
  maxIncome: number;
  multiplier: number;
  inc8h?: number;
  fine8h?: number;
  style?: string;
  tier?: number;
  styleInfo?: { badge?: string };
  special?: boolean;
  purchasable?: boolean;
  eventOnly?: string;
  skill?: {
    id: string;
    icon: string;
    name: string;
    category: 'buff' | 'prank' | 'social';
    summary: string;
  };
}

export interface OwnedCar {
  id: string;
  modelId: string;
  model: CarModel;
  status: 'IDLE' | 'PARKED' | 'DISPATCHED';
  dispatch?: { id: string; missionId: string; endsAt: number; rewardCoins?: number } | null;
  factor: number;
  settledMinutes: number;
  driftUntil?: number;
  hiddenUntil?: number;
  valetAt: number;
  valetMode?: ValetMode;
  valetFree?: boolean;
  valetDiscount?: number;
  freeValetRemaining?: number;
  parkedAt: number;
  expiresAt: number;
}

export interface FleetExpansion {
  next: number;
  price: number;
}

export interface FleetPlayer {
  valetRemaining: number;
  coins: number;
  unlockedModels?: readonly string[];
  pokedexBonusPct?: number;
  pokedexClaimed?: readonly number[];
  maxActiveCars?: number;
  maxActiveCarsLimit?: number;
  nextExpansion?: FleetExpansion | null;
}

interface GarageViewData {
  me: FleetPlayer;
  cars: readonly OwnedCar[];
  dispatch?: DispatchState | null;
  activeEvent?: ActiveEventPayload | null;
  modelCount: number;
  sellRefundRate: number;
  slot3Price: number;
  garageSubTab: string;
  isCarFull: (car: OwnedCar) => boolean;
  modelStyleBadge: (model: CarModel) => string;
}

/** 车库三分区（移动端子页签切换）：车辆 / 副业 / 图鉴 */
export type GarageSubTab = 'cars' | 'dispatch' | 'pokedex';

/**
 * 三性格的玩家文案。这里是唯一出处：购车卡片、车库卡片共用。
 * 卡片只放关键词标签，点开标签看三类对比表；不出现 S / B / A 代号。
 */
export interface StyleCopy {
  name: string;
  badge: string;
  chips: string[];
}

const STYLE_COPY: Record<string, StyleCopy> = {
  S: {
    name: '稳健型',
    badge: '🛡️ 稳健型',
    chips: ['收益 0.82×', '罚金 3 成', '免贴 10 分钟', '旺位 4h 可报']
  },
  B: {
    name: '均衡型',
    badge: '⚖️ 均衡型',
    chips: ['收益 0.86×', '罚金 5 成', '免贴 20 分钟', '旺位 3h 可报']
  },
  A: {
    name: '激进型',
    badge: '⚡ 激进型',
    chips: ['8h 收益 1.5 倍', '罚金 7 成', '4h 后反超', '曝光晚 2h']
  }
};

export function styleCopy(style?: string): StyleCopy {
  return STYLE_COPY[style || ''] || STYLE_COPY.B;
}

/** 卡片上的关键词标签，点标签可看对比表。 */
export function styleChips(style?: string): string {
  const copy = styleCopy(style);
  return '<div class="style-chips">' + copy.chips.map(chip =>
    '<span class="style-chip">' + esc(chip) + '</span>').join('') + '</div>';
}

/**
 * 三类车型对照表的行定义：[项目, 稳健, 均衡, 激进]。
 * 单元格里 **x** 会被加粗，用来突出关键数字。
 */
const STYLE_TABLE: Array<[string, [string, string, string]]> = [
  ['收益倍率', ['**0.82×**', '**0.86×**', '**1.29×**（8h 约 1.5 倍）']],
  ['时薪节奏', ['全程平稳', '起步即近满速', '前慢后快，**4h 后**反超']],
  ['8h 罚金', ['**30%**（最轻）', '**50%**', '**70%**（最贵）']],
  ['免贴保护', ['**10 分钟**', '**20 分钟**（最长）', '**10 分钟**']],
  ['旺位可报', ['**4h**（最晚）', '**3h**', '**3h**']],
  ['旺位成鱼', ['**7h**', '**6h**（最早）', '**7h**']],
  ['低调位 可报 / 成鱼', ['**5 / 7.5h**', '**4 / 7h**', '**4 / 7.5h**']],
  ['可举报列表', ['到点出现', '到点出现', '**晚 2 小时**']],
  ['闪避 / 甩尾', ['🌙 夜间隐匿 **25%**', '🌙 夜间隐匿 **15%**', '**25%**（成鱼甩尾）']],
  ['夜间巡航补贴', ['**+24%**（离场必发）', '**+26%**（离场必发）', '—']],
  ['适合', ['稳健过夜、没空盯手机', '白天短线、夜间兼顾', '白天搏爆发、配道具']]
];

const STYLE_ORDER = ['S', 'B', 'A'] as const;

/** 点开车型标签时弹窗里的三类对照表，当前车型所在列高亮。 */
export function styleDetailHtml(style?: string): string {
  const current = style === 'S' || style === 'A' ? style : 'B';
  const bold = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  const head = STYLE_ORDER.map(code =>
    '<th class="' + (code === current ? 'is-current' : '') + '">' + esc(styleCopy(code).badge) + '</th>').join('');
  const body = STYLE_TABLE.map(([label, cells]) =>
    '<tr><th scope="row">' + esc(label) + '</th>' +
    cells.map((cell, i) => '<td class="' + (STYLE_ORDER[i] === current ? 'is-current' : '') + '">' + bold(cell) + '</td>').join('') +
    '</tr>').join('');
  return '<div class="style-table-wrap"><table class="style-table">' +
    '<thead><tr><th scope="col">项目</th>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>' +
    '<p class="style-table-note">高亮列为你正在看的车型；同价车对比，数值随车位加成等比放大。</p>';
}

export function carStyleDesc(style?: string): string {
  return styleChips(style);
}

export function tempCarBadge(car: { expiresAt?: number } | null | undefined, now = Date.now()): string {
  if (!car?.expiresAt || car.expiresAt <= 0) return '';
  return ' <span class="badge hot">⏳体验剩 ' + formatTempRemaining(car.expiresAt, now) + '</span>';
}

function formatDispatchLeft(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? h + ' 小时' + (m ? ' ' + m + ' 分' : '') : min + ' 分钟';
}

const CAR_STATUS_ORDER: Record<OwnedCar['status'], number> = {
  PARKED: 0,
  DISPATCHED: 1,
  IDLE: 2
};

export function sortOwnedCars<T extends Pick<OwnedCar, 'id' | 'status' | 'model'>>(cars: readonly T[]): T[] {
  return [...cars].sort((a, b) =>
    (CAR_STATUS_ORDER[a.status] ?? 9) - (CAR_STATUS_ORDER[b.status] ?? 9) ||
    (b.model.price || 0) - (a.model.price || 0) ||
    a.id.localeCompare(b.id)
  );
}

export function renderGarageView({
  me, cars, dispatch, activeEvent, modelCount, sellRefundRate, slot3Price, garageSubTab, isCarFull, modelStyleBadge
}: GarageViewData): string {
  const unlocked = new Set(me.unlockedModels || []);
  for (const c of cars) if (!c.expiresAt) unlocked.add(c.modelId);
  const totalModels = modelCount || 36;
  const pokedex = pokedexProgress(unlocked.size, totalModels, me.pokedexClaimed || []);
  const bonusPct = me.pokedexBonusPct ?? pokedex.bonusPct;
  const barTarget = pokedex.next ? pokedex.next.count : Math.max(1, totalModels);
  const pct = Math.min(100, Math.round((unlocked.size / barTarget) * 100));
  const activeCount = cars.filter(c => c.status === 'PARKED').length;
  const maxActive = me.maxActiveCars || 2;
  const maxLimit = me.maxActiveCarsLimit || 4;
  const nextExp = me.nextExpansion || (maxActive === 2 ? { next: 3, price: slot3Price } : maxActive === 3 ? { next: 4, price: 450000 } : null);
  const canExpand = nextExp && maxActive < maxLimit;
  const canAffordExpand = Boolean(nextExp && me.coins >= nextExp.price);
  const canSell = cars.filter(car => !car.expiresAt).length > 1;
  const nextHint = pokedex.next
    ? '再点亮 <b>' + (pokedex.next.count - unlocked.size) + '</b> 款达成「' + esc(pokedex.next.title) + '」（永久 +' + pokedex.next.bonusPct + '% · 领 ' + pokedex.next.coinReward.toLocaleString('zh-CN') + ' 金币）'
    : '已达成当前最高档「' + esc(pokedex.current?.title || '传奇收藏家') + '」，后续出新车将自动开放更高档位！';
  const claimAllBtn = pokedex.claimableCount > 0
    ? '<button type="button" class="btn primary" data-claim-pokedex="all">🎁 领取阶段奖励 (+' + pokedex.claimableCoins.toLocaleString('zh-CN') + ')</button>'
    : '';
  const tiersHtml = pokedex.tiers.map(t => {
    const cls = 'pokedex-tier' + (t.claimable ? ' is-claimable' : t.claimed ? ' is-claimed' : t.unlocked ? ' is-unlocked' : '');
    const rewardPart = t.claimable
      ? '<button type="button" class="pokedex-claim-chip" data-claim-pokedex="' + t.count + '">领 +' + t.coinReward.toLocaleString('zh-CN') + '</button>'
      : t.claimed
        ? '<small class="pokedex-tier-status">✓ 已领</small>'
        : '<small class="pokedex-tier-status">奖 ' + t.coinReward.toLocaleString('zh-CN') + '</small>';
    return '<div class="' + cls + '"><b>' + t.count + ' 款 · +' + t.bonusPct + '%</b><span>' + esc(t.title) + '</span>' + rewardPart + '</div>';
  }).join('');
  const dispatchUsed = dispatch?.usedToday ?? 0;
  const dispatchLimit = dispatch?.dailyLimit ?? DISPATCH_DAILY_LIMIT;
  const dispatchRem = dispatch?.remainingToday ?? Math.max(0, dispatchLimit - dispatchUsed);
  const dispatchMaxConc = dispatch?.maxConcurrent ?? DISPATCH_MAX_CONCURRENT;
  const dispatchActive = dispatch?.active ?? [];
  const dispatchCanStart = dispatchRem > 0 && dispatchActive.length < dispatchMaxConc;
  const dispatchedTodaySet = new Set(dispatch?.dispatchedCarIdsToday || []);
  const tierInfo = dispatch?.tier;
  const tierNextHint = tierInfo?.next
    ? '<div class="sub dispatch-tier-hint">当前 <b>Lv.' + tierInfo.level + ' ' + esc(tierInfo.title) +
      '</b>（实持 ' + tierInfo.distinctModels + ' 款 · 覆盖 ' + tierInfo.distinctTiers + ' 档' +
      (tierInfo.highestTier ? ' · 最高 T' + tierInfo.highestTier : '') +
      '）→ 实持 <b>' + tierInfo.next.minModels + ' 款</b>不同永久车且覆盖 <b>' + tierInfo.next.minTiers +
      ' 档（含 T' + tierInfo.next.minHighestTier + '+）</b>解锁「<b>Lv.' + tierInfo.next.level + ' ' +
      esc(tierInfo.next.title) + '</b>」（同时 <b>' + tierInfo.next.maxConcurrent + '</b> 辆 / 每日 <b>' +
      tierInfo.next.dailyLimit + '</b> 次）</div>'
    : tierInfo
      ? '<div class="sub dispatch-tier-hint">🏆 已达最高档「<b>Lv.' + tierInfo.level + ' ' + esc(tierInfo.title) +
        '</b>」（实持 ' + tierInfo.distinctModels + ' 款 · 覆盖 ' + tierInfo.distinctTiers + ' 档）— 同时最多 <b>' +
        dispatchMaxConc + '</b> 辆齐发，每日 <b>' + dispatchLimit + '</b> 次！</div>'
      : '';
  const dispatchActiveHtml = dispatchActive.length
    ? dispatchActive.map(d => {
      const ready = d.ready || d.endsAt <= Date.now();
      const leftMs = Math.max(0, d.endsAt - Date.now());
      return '<div class="dispatch-active-row"><div><b>' + esc(d.missionIcon) + ' ' + esc(d.missionName) + '</b>' +
        '<div class="sub">派出车辆：<b>' + esc(d.modelName) + '</b> · 预计酬劳 <b>+' + d.expectedCoins.toLocaleString('zh-CN') + '</b> 金币' +
        (d.bonusChance > 0 ? ' · 额外奖励 ' + Number((d.bonusChance * 100).toFixed(1)) + '%' : '') + '</div>' +
        '<div class="sub">' + (ready ? '✅ 已收工，快领酬劳！' : '⏳ 预计 ' + formatDispatchLeft(leftMs) + ' 后收工') + '</div></div>' +
        '<div class="dispatch-active-acts">' +
        (ready
          ? '<button type="button" class="btn primary" data-dispatch-claim="' + esc(d.id) + '">🎁 领取酬劳</button>'
          : '<button type="button" class="btn danger" data-dispatch-cancel="' + esc(d.id) + '">提前召回</button>') +
        '</div></div>';
    }).join('')
    : '<div class="sub">把车库里闲置的永久车派去拉货、接亲、拍大片或接大佬——不占出车名额，赚点副业外快与道具/豪车体验！点击下方空闲车辆的「💼 派去干活」即可接单。</div>';
  const dispatchHistHtml = dispatch?.history?.length
    ? '<div class="dispatch-hist">最近收工：' + dispatch.history.slice(0, 2).map(h =>
      '<span>' + esc(h.missionIcon) + ' ' + esc(h.modelName) + '（' + esc(h.rewardSummary) + '）</span>'
    ).join(' · ') + '</div>'
    : '';
  const promo = activeEvent?.marketPromo || null;
  const promoHtml = promo
    ? (() => {
        const buyFold = Number((promo.buyRate * 10).toFixed(1));
        const sellPct = Math.round(promo.sellRate * 100);
        const dailyAction = promo.dailyClaimable
          ? '<button type="button" class="btn primary" data-claim-daily-voucher>🎟️ 领取今日焕新券</button>'
          : promo.dailyClaimed
            ? '<span class="badge idle">✓ 今日已领</span>'
            : '<span class="badge">去停车/贴条/点赞/派遣即解锁</span>';
        const mergeBtns: string[] = [];
        if (promo.tierCounts.silver >= promo.mergeCount) {
          mergeBtns.push('<button type="button" class="btn" data-merge-vouchers="silver">✨ 3 银合 1 金</button>');
        }
        if (promo.tierCounts.gold >= promo.mergeCount) {
          mergeBtns.push('<button type="button" class="btn primary" data-merge-vouchers="gold">🔥 3 金合 1 彩</button>');
        }
        const voucherListHtml = promo.vouchers.length
          ? '<div class="ny-voucher-list">' + promo.vouchers.map(v =>
              '<div class="ny-voucher-chip tier-' + esc(v.tier) + '">' +
                '<div class="ny-voucher-meta"><strong>' + esc(v.icon) + ' ' + esc(v.label) + '</strong>' +
                '<span class="sub">' + esc(v.tierName) + '</span></div>' +
                '<button type="button" class="btn ny-cashout-btn" data-cashout-voucher="' + esc(v.id) + '" title="用不到可折现成新年红包">折现 +' + v.cashoutCoins.toLocaleString('zh-CN') + '</button>' +
              '</div>'
            ).join('') + '</div>'
          : '<div class="sub">暂无焕新券——跑「🎊 贺岁车展巡游」100% 必掉 1 张，每日活跃还能再领 1 张！</div>';
        return '<div class="ny-promo-grid">' +
          '<div class="ny-promo-pill"><span>🚗 普惠 ' + buyFold + ' 折买车</span><b>剩 ' + promo.buyRemaining + '/' + promo.buyLimit + '</b></div>' +
          '<div class="ny-promo-pill"><span>🏷️ 普惠 ' + sellPct + '% 卖旧车</span><b>剩 ' + promo.sellRemaining + '/' + promo.sellLimit + '</b></div>' +
        '</div>' +
        '<div class="xmas-gift-row"><span class="sub">📅 ' + esc(promo.dailyTaskTitle) + '：' + esc(promo.dailyTaskDesc) + '</span>' + dailyAction + '</div>' +
        '<div class="ny-voucher-box"><div class="dispatch-head"><strong>🎟️ 我的焕新券包（' + promo.vouchers.length + ' 张）</strong>' +
          (mergeBtns.length ? '<div class="ny-merge-acts">' + mergeBtns.join('') + '</div>' : '<span class="sub">满 3 张同档可 3 合 1 升级</span>') +
        '</div>' + voucherListHtml + '</div>';
      })()
    : '';
  const eventCardCls = activeEvent?.themeClass === 'event-newyear' ? 'card xmas-event-card is-newyear' : 'card xmas-event-card';
  const eventCardHtml = activeEvent
    ? '<div class="' + eventCardCls + '"><div class="dispatch-head"><strong>' + esc(activeEvent.name) + '</strong>' +
      '<span class="badge hot">' + esc(activeEvent.shortBadge) + '</span></div>' +
      '<div class="sub">' + esc(activeEvent.banner) + '</div>' +
      (activeEvent.loginGift
        ? '<div class="xmas-gift-row"><span class="sub">' + esc(activeEvent.loginGift.title) + '：' + esc(activeEvent.loginGift.desc) + '</span>' +
          (activeEvent.loginGiftClaimable
            ? '<button type="button" class="btn primary" data-claim-event-gift>🎁 领取' + esc(activeEvent.loginGift.title.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '')) + '</button>'
            : activeEvent.loginGiftClaimed
              ? '<span class="badge idle">✓ 已领取</span>'
              : '<span class="badge">' + esc(activeEvent.loginGift.openLabel || '暂未开放') + '</span>') + '</div>'
        : '') +
      promoHtml + '</div>'
    : '';
  // —— 三分区结构：移动端子页签切换（车辆/副业/图鉴），PC 由样式隐藏页签整页铺开 ——
  // 页签条吸顶（弹层内），事件卡始终可见（在页签条下方、各分区之上）
  const subTab: GarageSubTab = garageSubTab === 'dispatch' || garageSubTab === 'pokedex' ? garageSubTab : 'cars';
  const paneCls = (key: GarageSubTab) => subTab === key ? ' is-active' : '';
  const garageTabs: Array<{ key: GarageSubTab; label: string; badge: number }> = [
    { key: 'cars', label: '🚗 车辆', badge: 0 },
    { key: 'dispatch', label: '💼 副业', badge: dispatch?.claimableCount || 0 },
    { key: 'pokedex', label: '📖 图鉴', badge: pokedex.claimableCount }
  ];
  const subTabBarHtml =
    '<div class="garage-sub-bar"><div class="sub-tabs garage-sub-tabs" role="tablist" aria-label="车库分区">' +
    garageTabs.map(t =>
      '<button type="button" class="sub-tab' + (subTab === t.key ? ' active' : '') + '" data-garage-sub="' + t.key +
      '" role="tab" aria-selected="' + (subTab === t.key) + '">' + t.label +
      (t.badge > 0 ? '<span class="tab-badge">' + t.badge + '</span>' : '') + '</button>'
    ).join('') + '</div></div>';
  const quotaCardHtml =
    '<div class="card fleet-quota-card"><div><strong>同时出车上限：' + activeCount + ' / ' + maxActive + ' 辆 · 今日代驾剩余 ' + me.valetRemaining + ' 次</strong>' +
    '<div class="sub">' + (canExpand
      ? '决定你最多同时派出几辆车停放（含自停，与自家院子 3 个车位无关）。可解锁第 ' + nextExp.next + ' 辆出车名额（封顶 ' + maxLimit + ' 辆，执照费全额计入总资产）'
      : '已解锁最高 ' + maxLimit + ' 辆同时出车上限，四车齐发！') + '</div></div>' +
    (canExpand
      ? '<button type="button" class="btn primary" id="btn-expand-fleet"' + (canAffordExpand ? '' : ' disabled') + '>' +
        (canAffordExpand ? '解锁第 ' + nextExp.next + ' 辆出车名额 (' + nextExp.price.toLocaleString('zh-CN') + ')' : '需 ' + nextExp.price.toLocaleString('zh-CN') + ' 金币') + '</button>'
      : '<span class="badge idle">已满额</span>') + '</div>';
  const dispatchCardHtml =
    '<div class="card dispatch-card"><div class="dispatch-head"><strong>💼 闲车副业派遣' +
    (tierInfo ? ' <span class="badge parked">Lv.' + tierInfo.level + ' ' + esc(tierInfo.title) + '</span>' : '') + '</strong>' +
    '<div class="dispatch-head-right"><span class="badge ' + (dispatchRem > 0 ? 'parked' : 'idle') + '">今日剩余 ' + dispatchRem + ' / ' + dispatchLimit +
    ' 次 · 进行中 ' + dispatchActive.length + ' / ' + dispatchMaxConc + ' 辆</span>' +
    '<button type="button" class="pokedex-view-btn" data-dispatch-guide>📋 派遣说明</button></div></div>' +
    tierNextHint + dispatchActiveHtml + dispatchHistHtml + '</div>';
  // 图鉴口径说明：移动端放进标题行——折叠后「?」内联跟在「车型图鉴」旁（与出车上限卡同模式），
  // 不再沉到卡片底部（tiers 网格之后）；PC 不折叠提示，保留卡片底部的完整小字说明
  const pokedexNoteText = '按累计解锁车型数永久生效，未来出新车不会让已得加成倒退，并自动开放更高阶奖励（加成最高 +12%）';
  const onMobile = isMobileUi();
  const pokedexCardHtml =
    '<div class="card pokedex-card"><div class="pokedex-head"><div><strong>车型图鉴</strong>' +
    (pokedex.current ? ' <span class="badge parked">🏅 ' + esc(pokedex.current.title) + '</span>' : '') +
    (onMobile ? '<div class="sub">' + pokedexNoteText + '</div>' : '') + '</div>' +
    '<span>已点亮 <b>' + unlocked.size + '</b> / ' + totalModels + ' 款 · 停车收益加成 <b>+' + bonusPct + '%</b></span></div>' +
    '<div class="pokedex-bar" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' +
    '<div class="pokedex-sub"><span>' + nextHint + '</span>' + claimAllBtn +
    '<button type="button" class="pokedex-view-btn" data-pokedex-view>📖 查看图鉴</button></div>' +
    '<div class="pokedex-tiers">' + tiersHtml + '</div>' +
    (onMobile ? '' : '<div class="sub" style="margin-top:8px">' + pokedexNoteText + '。</div>') + '</div>';
  let html = '<h2><span class="garage-h2-title">我的车库 </span><span class="hint">空闲车辆支持按 ' + Math.round(sellRefundRate * 100) + '% 二手回收</span></h2>' +
    subTabBarHtml +
    eventCardHtml +
    '<div class="garage-pane' + paneCls('cars') + '" data-garage-pane="cars">' + quotaCardHtml + '</div>' +
    '<div class="garage-pane' + paneCls('dispatch') + '" data-garage-pane="dispatch">' + dispatchCardHtml + '</div>' +
    '<div class="garage-pane' + paneCls('pokedex') + '" data-garage-pane="pokedex">' + pokedexCardHtml + '</div>' +
    '<div class="grid cols-2' + paneCls('cars') + '" data-garage-pane="cars">';
  sortOwnedCars(cars).forEach(c => {
    const full = c.status === 'PARKED' && isCarFull(c);
    const isDispatched = c.status === 'DISPATCHED';
    const dspReady = Boolean(isDispatched && c.dispatch && c.dispatch.endsAt <= Date.now());
    const refund = Math.floor(c.model.price * sellRefundRate);
    const sellBtn = c.expiresAt
      ? (c.status === 'IDLE'
        ? '<button type="button" class="btn" data-abandon-temp="' + esc(c.id) + '">💱 折现放弃</button>'
        : '<span class="badge">活动体验车 · 不可卖出</span>')
      : c.status === 'IDLE'
        ? '<button type="button" class="btn danger" data-sell-car="' + esc(c.id) + '"' +
          (canSell ? '' : ' disabled title="至少保留 1 辆永久车辆"') + '>' +
          (canSell ? '二手卖出 (+' + refund.toLocaleString('zh-CN') + ')' : '至少保留 1 辆') + '</button>'
        : '';
    const carDispatchedToday = dispatchedTodaySet.has(c.id);
    const dispatchBtn = !c.expiresAt && c.status === 'IDLE'
      ? '<button type="button" class="btn" data-dispatch-car="' + esc(c.id) + '"' +
        (dispatchCanStart && !carDispatchedToday ? '' : ' disabled title="' +
          (carDispatchedToday ? '这辆车今日已派遣过（每车每日限 1 次）' : '今日次数已用完或同时派遣已满') + '"') + '>' +
        (carDispatchedToday ? '💼 今日已派' : '💼 派去干活') + '</button>'
      : '';
    const primaryAct = isDispatched && c.dispatch
      ? '<button type="button" class="btn" data-dispatch-details="' + esc(c.id) + '">查看详情</button>' +
        (dspReady
          ? '<button type="button" class="btn primary" data-dispatch-claim="' + esc(c.dispatch.id) + '">🎁 领取酬劳</button>'
          : '<button type="button" class="btn danger" data-dispatch-cancel="' + esc(c.dispatch.id) + '">提前召回</button>')
      : '<button class="btn" ' +
        (c.status === 'IDLE' ? 'data-park-car' : 'data-car-details') + '="' + esc(c.id) + '">' +
        (c.status === 'IDLE' ? '去停车' : '查看详情') + '</button>';
    const statusBadge = isDispatched
      ? '<span class="badge dispatched">' + (dspReady ? '待领酬劳' : '派遣中') + '</span>'
      : '<span class="badge ' + (c.status === 'IDLE' ? 'idle' : 'parked') + '">' +
        (c.status === 'IDLE' ? '空闲' : '停放中') + '</span>';
    const skillBox = c.model.skill
      ? '<div class="special-skill-box"><b>' + esc(c.model.skill.icon) + ' 特殊技能 · ' + esc(c.model.skill.name) + '</b><div class="sub">' + esc(c.model.skill.summary) + '</div></div>'
      : '';
    const titleBadges = modelStyleBadge(c.model) + (c.model.special ? '<span class="badge hot">✨限定</span>' : '') + tempCarBadge(c) +
      (full ? '<span class="badge warn">已满载·快回库</span>' : '') + statusBadge;
    html += '<div class="card' + (c.model.special ? ' is-special-car' : '') + '"><div class="title' + (c.model.special ? ' special-card-title' : '') + '">' +
      carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' +
      (c.model.special ? '<span class="special-title-badges">' + titleBadges + '</span>' : titleBadges) + '</div>' +
      skillBox +
      (isDispatched && c.dispatch ? '<div class="sub">💼 ' + (dspReady ? '副业已收工，请领取酬劳' : '外出副业中，约 ' + formatDispatchLeft(c.dispatch.endsAt - Date.now()) + ' 后收工') + '</div>' : '') +
      (c.driftUntil && c.driftUntil > Date.now() ? '<div class="sub">甩尾免疫剩余 ' + Math.ceil((c.driftUntil - Date.now()) / 60000) + ' 分钟</div>' : '') +
      (c.hiddenUntil && c.hiddenUntil > Date.now() ? '<div class="sub">隐匿剩余 ' + Math.ceil((c.hiddenUntil - Date.now()) / 60000) + ' 分钟</div>' : '') +
      (c.modelId === 'sp02' && c.freeValetRemaining !== undefined
        ? '<div class="sub">🛡️ 今日免费代驾回库剩余 ' + c.freeValetRemaining + ' / ' + SPECIAL_MODEL_MAP.sp02.skill.params.freeValetDaily + ' 次（不占常规额度）</div>' : '') +
      (c.valetAt ? '<div class="sub">代驾' + (c.valetMode === 'relocate' ? '挪车续停' : '回库') + ' ' + valetTime(c.valetAt) + ' · ' +
        (c.valetFree ? '免代驾费'
          : c.valetDiscount ? '金牌券半价 ' + Math.round((c.valetMode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE) * (100 - c.valetDiscount) / 100) + '%'
            : '收取本次停车收入的 ' + (c.valetMode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE) + '%') + '</div>' : '') +
      '<div class="style-chips-row style-' + esc(c.model.style || 'B') + '">' + styleChips(c.model.style) + '</div>' +
      '<div class="stat-line"><span>8 小时满产 <b>' + (c.model.inc8h || c.model.maxIncome).toLocaleString('zh-CN') + '</b></span>' +
      '<span>最多被扣 <b>' + (c.model.fine8h || 0).toLocaleString('zh-CN') + '</b></span></div>' +
      '<div class="actions">' + primaryAct + dispatchBtn + sellBtn + '</div></div>';
  });
  html += '</div>';
  return html;
}

export function renderSellConfirmation(
  car: OwnedCar,
  sellRefundRate: number,
  activeEvent?: ActiveEventPayload | null
): string {
  const baseRefund = Math.floor(car.model.price * sellRefundRate);
  const promo = activeEvent?.marketPromo || null;
  const createdAt = Number((car as { createdAt?: number }).createdAt || 0);
  const isOldCar = !promo || !promo.sellOldCarsOnly || (createdAt > 0 && createdAt < promo.eventStartAt);
  const options: Array<{ key: string; label: string; rate: number }> = [];
  if (promo && isOldCar) {
    for (const v of promo.vouchers.filter(x => x.kind === 'sell')) {
      options.push({ key: 'voucher:' + v.id, label: v.icon + ' ' + v.label + '（' + v.tierName + '）', rate: v.rate });
    }
    if (promo.sellRemaining > 0) {
      options.push({
        key: 'promo',
        label: '🧧 普惠 ' + Math.round(promo.sellRate * 100) + '% 高价卖车（剩 ' + promo.sellRemaining + '/' + promo.sellLimit + '）',
        rate: promo.sellRate
      });
    }
  }
  options.sort((a, b) => b.rate - a.rate);
  const best = options[0] || null;
  const bestRefund = best ? Math.floor(car.model.price * best.rate) : baseRefund;
  const bestBonus = Math.max(0, bestRefund - baseRefund);
  const selectorHtml = promo
    ? isOldCar && options.length
      ? '<label class="dialog-field ny-sell-select-row"><span>🧧 选择新年焕新卖车优惠（默认已选最划算）</span>' +
        '<select id="sell-discount-select">' +
        options.map((o, idx) =>
          '<option value="' + esc(o.key) + '"' + (idx === 0 ? ' selected' : '') + '>' + esc(o.label) + ' · 到手 +' + Math.floor(car.model.price * o.rate).toLocaleString('zh-CN') + '</option>'
        ).join('') +
        '<option value="none">不使用优惠 · 原价 ' + Math.round(sellRefundRate * 100) + '%（+' + baseRefund.toLocaleString('zh-CN') + '）</option>' +
        '</select></label>'
      : !isOldCar
        ? '<p class="vehicle-status-note">💡 该车为活动开启后新购车辆，仅活动前老车可享高价置换加成，本次按常规 ' + Math.round(sellRefundRate * 100) + '% 回收。</p>'
        : ''
    : '';
  return '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + '</h3>' +
    '<p>新车价格：' + car.model.price.toLocaleString('zh-CN') + ' 金币</p>' +
    '<p id="sell-refund-preview">' + Math.round((best ? best.rate : sellRefundRate) * 100) + '% 回收可得：<b>+' + bestRefund.toLocaleString('zh-CN') + ' 金币</b>' +
    (bestBonus > 0 ? ' <span class="badge hot">多赚 +' + bestBonus.toLocaleString('zh-CN') + '</span>' : '') + '</p></div></section>' +
    selectorHtml +
    '<p class="vehicle-status-note">卖出后该车型图鉴仍保持点亮状态，操作不可撤销。</p>' +
    '<footer class="parking-dialog-footer"><p>出售前请确认车内无挂账收益</p>' +
    '<button type="button" class="dialog-action danger" id="sell-confirm">确认卖出</button></footer>';
}

/**
 * 车型图鉴弹窗：全部车型按档位/价格排列，已点亮（拥有过/拥有中）的亮彩显示数值，
 * 未点亮的置灰加锁，只露名字不露数值。
 */
export function renderDispatchModal(car: OwnedCar, dispatch?: DispatchState | null, luckQty = 0): string {
  const tier = car.model.tier || 1;
  const rem = dispatch?.remainingToday ?? DISPATCH_DAILY_LIMIT;
  const limit = dispatch?.dailyLimit ?? DISPATCH_DAILY_LIMIT;
  const maxConc = dispatch?.maxConcurrent ?? DISPATCH_MAX_CONCURRENT;
  const activeCount = dispatch?.activeCount ?? 0;
  const busy = activeCount >= maxConc;
  const carUsedToday = Boolean(dispatch?.dispatchedCarIdsToday?.includes(car.id));
  const usedByMission = dispatch?.usedTodayByMission || {};
  const activeByMission = dispatch?.activeByMission || {};
  const list = (dispatch?.missions?.length ? dispatch.missions : DISPATCH_MISSIONS) as typeof DISPATCH_MISSIONS;
  const hasNewYearParade = list.some(m => m.id === 'newyear_parade');
  const luckHtml = luckQty > 0 && (tier >= 2 || hasNewYearParade)
    ? '<label class="item-check-row"><input type="checkbox" id="dispatch-use-luck"><span><b>🍀 使用「副业幸运符」</b>（背包余 ' + luckQty +
      '）· 派出 T2+ 常规项目时特殊车/限定道具掉率 <b>+5%</b>；派出元旦贺岁巡游时提升<b>金/彩券</b>掉率（主动取消不退券）</span></label>'
    : '';
  const items = list.map(m => {
    const q = dispatchQuote(m.id, car.model.price, tier, list)!;
    const mUsed = usedByMission[m.id] || 0;
    const mActive = activeByMission[m.id] || 0;
    const mDailyFull = m.dailyLimit > 0 && mUsed >= m.dailyLimit;
    const mConcFull = m.maxConcurrent > 0 && mActive >= m.maxConcurrent;
    const canGo = q.eligible && !carUsedToday && rem > 0 && !busy && !mDailyFull && !mConcFull;
    const bonusText = q.bonusChance > 0
      ? '综合 ' + Number((q.bonusChance * 100).toFixed(1)) + '% · ' + m.bonusLabel
      : m.bonusLabel;
    const quotaTag = m.dailyLimit > 0
      ? ' · 今日 ' + mUsed + '/' + m.dailyLimit
      : ' · 不限次';
    const lockReason = !q.eligible
      ? q.reason
      : carUsedToday
        ? '本车今日已派遣过'
        : mDailyFull
          ? '本项目今日已满额'
          : mConcFull
            ? '本项目同时派遣已满'
            : busy
              ? '当前派遣位已满（' + activeCount + '/' + maxConc + '）'
              : rem <= 0
                ? '今日总次数已用完'
                : '';
    const tierBadge = m.maxTier === m.minTier
      ? '仅限 T' + m.minTier
      : m.maxTier != null ? 'T' + m.minTier + '–T' + m.maxTier : 'T' + m.minTier + '+';
    return '<div class="dispatch-mission' + (canGo ? '' : ' is-locked') + '">' +
      '<div class="dispatch-mission-head"><strong>' + esc(m.icon) + ' ' + esc(m.name) + '</strong>' +
      '<span class="badge">' + (m.durationMinutes / 60) + ' 小时 · ' + tierBadge + quotaTag + '</span></div>' +
      '<p class="dispatch-flavor">' + esc(m.flavor) + '</p>' +
      '<div class="dispatch-reward-line"><span>保底酬劳 <b>+' + q.rewardCoins.toLocaleString('zh-CN') + '</b> 金币</span>' +
      '<span>' + esc(bonusText) + '</span></div>' +
      '<div class="dispatch-mission-foot">' +
      (canGo
        ? '<button type="button" class="btn primary" data-dispatch-start="' + esc(m.id) + '" data-dispatch-car-id="' + esc(car.id) + '" data-dispatch-min-tier="' + m.minTier + '">立刻派车</button>'
        : '<span class="market-unavailable">' + esc(lockReason) + '</span>') +
      '</div></div>';
  }).join('');
  return '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + ' <span class="badge">T' + tier + '</span></h3>' +
    '<p>今日剩余派遣次数：<b>' + rem + ' / ' + limit + '</b>（进行中 ' + activeCount + '/' + maxConc + ' 辆 · 每车每日限 1 次）</p>' +
    '<p class="sub">派遣期间车辆不可停车或卖出；副业收益低于停车主业，多留不同档位闲车可解锁最高 5 车齐发。</p></div></section>' +
    luckHtml +
    '<div class="dispatch-mission-list">' + items + '</div>';
}

function formatClock(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function renderDispatchDetailModal(
  car: OwnedCar,
  dispatch: DispatchState | null | undefined,
  modelStyleBadge: (model: CarModel) => string
): string {
  const now = Date.now();
  const entry = dispatch?.active?.find(d => d.carId === car.id);
  const missionId = entry?.missionId || car.dispatch?.missionId || '';
  const missionList = (dispatch?.missions?.length ? dispatch.missions : DISPATCH_MISSIONS) as typeof DISPATCH_MISSIONS;
  const mission = dispatchMissionById(missionId, missionList);
  const missionIcon = entry?.missionIcon || mission?.icon || '💼';
  const missionName = entry?.missionName || mission?.name || '副业派遣';
  const startedAt = entry?.startedAt || 0;
  const endsAt = entry?.endsAt || car.dispatch?.endsAt || 0;
  const ready = Boolean(entry?.ready || (endsAt > 0 && endsAt <= now));
  const leftMs = Math.max(0, endsAt - now);
  const expectedCoins = entry?.expectedCoins || car.dispatch?.rewardCoins || 0;
  const bonusPct = entry?.bonusChance ? Number((entry.bonusChance * 100).toFixed(1)) : 0;
  const bonusLabel = entry?.bonusLabel || mission?.bonusLabel || '稳定现金流（无额外掉落）';
  const dispatchId = entry?.id || car.dispatch?.id || '';
  const tier = car.model.tier || 1;
  const skillBox = car.model.skill
    ? '<div class="special-skill-box detail-skill-box"><b>' + esc(car.model.skill.icon) + ' 特殊技能 · ' + esc(car.model.skill.name) + '</b><div class="sub">' + esc(car.model.skill.summary) + '</div></div>'
    : '';
  const footer = ready && dispatchId
    ? '<footer class="parking-dialog-footer"><p>任务已完工，立即领取保底酬劳与随机额外奖励！</p>' +
      '<button type="button" class="dialog-action" data-dispatch-claim="' + esc(dispatchId) + '">🎁 领取酬劳</button></footer>'
    : dispatchId
      ? '<footer class="parking-dialog-footer"><p>提前召回 0 奖励且不退当日次数</p>' +
        '<button type="button" class="dialog-action danger" data-dispatch-cancel="' + esc(dispatchId) + '">提前召回</button></footer>'
      : '';
  return '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + ' ' + modelStyleBadge(car.model) +
    ' <span class="badge">T' + tier + '</span> <span class="badge dispatched">' + (ready ? '待领酬劳' : '派遣中') + '</span></h3>' +
    '<p>' + esc(missionIcon) + ' 正在执行：<b>' + esc(missionName) + '</b></p>' +
    '<p>' + (startedAt ? '出发 ' + formatClock(startedAt) + ' · ' : '') + '预计收工 ' + formatClock(endsAt) + '</p></div></section>' +
    skillBox +
    '<dl class="vehicle-metrics">' +
    '<div class="metric-earned"><dt>预计保底酬劳</dt><dd>+' + expectedCoins.toLocaleString('zh-CN') + ' <small>金币</small></dd></div>' +
    '<div class="' + (ready ? 'metric-warn' : '') + '"><dt>任务进度</dt><dd>' + (ready ? '已收工' : formatDispatchLeft(leftMs)) + ' <small>' + (ready ? '可领奖' : '后收工') + '</small></dd></div>' +
    '<div><dt>额外掉落概率</dt><dd>' + (bonusPct > 0 ? bonusPct + '%' : '无') + ' <small>' + (bonusPct > 0 ? '惊喜奖励' : '纯金币') + '</small></dd></div></dl>' +
    '<div class="dispatch-mission">' +
    (mission?.flavor ? '<p class="dispatch-flavor">' + esc(mission.flavor) + '</p>' : '') +
    '<div class="dispatch-reward-line"><span>🎁 <b>额外奖励说明</b>：' + esc(bonusLabel) + '</span>' +
    '<span>📌 派遣期间不占出车名额，但不可停放或二手卖出。</span></div></div>' +
    footer;
}

export function renderDispatchGuideModal(dispatch?: DispatchState | null, cars: readonly OwnedCar[] = []): string {
  const curLevel = dispatch?.tier?.level ?? 1;
  const list = (dispatch?.missions?.length ? dispatch.missions : DISPATCH_MISSIONS) as typeof DISPATCH_MISSIONS;
  const permCars = cars.filter(c => !c.expiresAt);
  const usedByMission = dispatch?.usedTodayByMission || {};

  const tierRows = DISPATCH_TIERS.map(t => {
    const cond = t.minModels === 0
      ? '默认开放'
      : '实持 ≥' + t.minModels + ' 款不同永久车 · ≥' + t.minTiers + ' 档' + (t.minHighestTier > 0 ? '（含 T' + t.minHighestTier + '+）' : '');
    const isCur = t.level === curLevel;
    return '<tr class="' + (isCur ? 'is-current-row' : '') + '">' +
      '<td><b>Lv.' + t.level + ' ' + esc(t.title) + '</b>' + (isCur ? ' <span class="badge parked">当前</span>' : '') + '</td>' +
      '<td>' + esc(cond) + '</td>' +
      '<td><b>' + t.maxConcurrent + ' 辆</b> / <b>' + t.dailyLimit + ' 次</b></td></tr>';
  }).join('');

  const missionCards = list.map(m => {
    const eligibleCars = permCars.filter(c => {
      const t = c.model.tier || 1;
      return t >= m.minTier && (m.maxTier == null || t <= m.maxTier);
    });
    const tierBadge = m.maxTier === m.minTier
      ? '仅限 T' + m.minTier
      : m.maxTier != null ? 'T' + m.minTier + '–T' + m.maxTier : 'T' + m.minTier + '+';
    let coinRangeText = '基准 8h 收益 × ' + Math.round(m.goldRatio * 100) + '%';
    if (eligibleCars.length) {
      const quotes = eligibleCars.map(c => dispatchQuote(m.id, c.model.price, c.model.tier || 1, list)!.rewardCoins);
      const minC = Math.min(...quotes);
      const maxC = Math.max(...quotes);
      coinRangeText += '（当前车库约 +' + (minC === maxC ? minC.toLocaleString('zh-CN') : minC.toLocaleString('zh-CN') + '～' + maxC.toLocaleString('zh-CN')) + ' 金币）';
    }
    const quotaText = m.dailyLimit > 0
      ? '每日限 ' + m.dailyLimit + ' 单' + (m.maxConcurrent > 1 ? '（可并发 ' + m.maxConcurrent + ' 辆）' : '') +
        ' · 今日已用 ' + (usedByMission[m.id] || 0) + '/' + m.dailyLimit
      : '不限次 / 可多车并发';
    const chanceText = m.bonusPerExtraTier > 0
      ? m.bonusLabel + '（每超 1 档额外 +' + Number((m.bonusPerExtraTier * 100).toFixed(1)) + '%）'
      : m.bonusLabel;
    return '<div class="dispatch-mission">' +
      '<div class="dispatch-mission-head"><strong>' + esc(m.icon) + ' ' + esc(m.name) + '</strong>' +
      '<span class="badge">' + (m.durationMinutes / 60) + ' 小时 · ' + tierBadge + '</span></div>' +
      '<p class="dispatch-flavor">' + esc(m.flavor) + '</p>' +
      '<div class="dispatch-reward-line">' +
      '<span>💰 <b>保底酬劳</b>：' + esc(coinRangeText) + '</span>' +
      '<span>🎁 <b>额外掉落</b>：' + esc(chanceText) + '</span>' +
      '<span>📌 <b>接单配额</b>：' + esc(quotaText) + '</span></div></div>';
  }).join('');

  return '<div class="dispatch-guide-wrap">' +
    '<div class="sub dispatch-guide-rules">不占用同时出车名额；仅限车库空闲永久车参与（体验车禁派）；<b>每车每日限派 1 次</b>，提前召回 0 奖励且不退次数。道具背包满时按 50% 折现，已有派遣体验车时重复掉落折现 20%（节日礼包赠送的体验车不占名额，可同时拥有）。</div>' +
    '<h4 class="dispatch-guide-h4">🏢 车行等级与多车齐发（按实时库存动态生效）</h4>' +
    '<div class="style-table-wrap"><table class="style-table dispatch-tier-table"><thead><tr><th>等级</th><th>实持车库条件（不含体验车）</th><th>并发 / 日限</th></tr></thead><tbody>' +
    tierRows + '</tbody></table></div>' +
    '<h4 class="dispatch-guide-h4">📋 全部派遣项目与奖励明细</h4>' +
    '<div class="dispatch-mission-list">' + missionCards + '</div></div>';
}

export function renderPokedexModal(models: readonly CarModel[], unlocked: ReadonlySet<string>, bonusPct: number): string {
  const sorted = models.slice().sort((a, b) => (a.tier ?? 0) - (b.tier ?? 0) || a.price - b.price);
  const items = sorted.map(m => {
    const got = unlocked.has(m.id);
    const stat = got
      ? '8h 满产 ' + (m.inc8h || m.maxIncome).toLocaleString('zh-CN') + ' · ' + m.price.toLocaleString('zh-CN') + ' 金币'
      : '尚未拥有 · 拥有后点亮';
    return '<div class="pokedex-item' + (got ? ' is-got' : ' is-locked') + '">' +
      '<div class="pokedex-thumb">' + carImg(m, 'pokedex-car-art', true) +
      (got ? '' : '<span class="pokedex-lock" aria-hidden="true">🔒</span>') + '</div>' +
      '<strong>' + esc(m.name) + '</strong>' +
      '<small>' + esc(styleCopy(m.style).badge) + '<br>' + stat + '</small></div>';
  }).join('');
  return '<p class="pokedex-summary">已点亮 <b>' + unlocked.size + '</b> / ' + models.length +
    ' 款 · 停车收益加成 <b>+' + bonusPct + '%</b></p><div class="pokedex-grid">' + items + '</div>';
}
