import { escapeMarkup as esc, showcaseVehicleImage as carImg } from './parking-scene.js';
import { styleChips, type CarModel, type OwnedCar } from './garage.js';
import type { ActiveEventPayload } from './game-api.js';
import { BOOST_BPS, incomeCurveRates } from './shared/economy.js';
import { isMobileUi } from './ui-dom.js';

export type MarketFilter = 'all' | 'available' | 'unavailable';

export interface ResolvedBuyDiscount {
  key: string;
  type: 'none' | 'promo' | 'voucher';
  voucherId?: string;
  rate: number;
  label: string;
}

export function resolveBuyDiscountOptions(activeEvent?: ActiveEventPayload | null): ResolvedBuyDiscount[] {
  const promo = activeEvent?.marketPromo;
  if (!promo) return [];
  const list: ResolvedBuyDiscount[] = [];
  for (const v of promo.vouchers.filter(x => x.kind === 'buy')) {
    list.push({
      key: 'voucher:' + v.id,
      type: 'voucher',
      voucherId: v.id,
      rate: v.rate,
      label: v.icon + ' ' + v.label + '（' + v.tierName + '）'
    });
  }
  if (promo.buyRemaining > 0) {
    const fold = Number((promo.buyRate * 10).toFixed(1));
    list.push({
      key: 'promo',
      type: 'promo',
      rate: promo.buyRate,
      label: '🧧 普惠 ' + fold + ' 折买车（剩 ' + promo.buyRemaining + '/' + promo.buyLimit + '）'
    });
  }
  list.sort((a, b) => a.rate - b.rate);
  return list;
}

export function pickActiveBuyDiscount(
  activeEvent: ActiveEventPayload | null | undefined,
  selectedKey: string
): ResolvedBuyDiscount | null {
  const opts = resolveBuyDiscountOptions(activeEvent);
  if (!opts.length || selectedKey === 'none') return null;
  if (selectedKey === 'auto') return opts[0];
  return opts.find(o => o.key === selectedKey) || opts[0];
}

interface CarMarketData {
  models: readonly CarModel[];
  specialModels?: readonly CarModel[];
  cars: readonly OwnedCar[];
  /** 玩家点亮过的车型（历史购买记录 + 当前持有永久车），用于「购买过」角标 */
  unlockedModelIds?: readonly string[];
  coins: number;
  filter: MarketFilter;
  maxPerModel: number;
  sellRefundRate: number;
  activeEvent?: ActiveEventPayload | null;
  selectedBuyDiscountKey?: string;
  modelStyleBadge: (model: CarModel) => string;
}

/** 「购买过」小徽标：跟在车名后，不遮挡车辆图；特殊限定车靠掉落/赠送获取，不标购买 */
const boughtBadge = '<span class="car-bought-badge">✓ 购买过</span>';

export function renderMarketCars({
  models, specialModels = [], cars, unlockedModelIds = [], coins, filter, maxPerModel, sellRefundRate,
  activeEvent, selectedBuyDiscountKey = 'auto', modelStyleBadge
}: CarMarketData): { count: number; cards: string } {
  const cards: string[] = [];
  const unlockedSet = new Set(unlockedModelIds);
  const discountOptions = resolveBuyDiscountOptions(activeEvent);
  const activeDiscount = pickActiveBuyDiscount(activeEvent, selectedBuyDiscountKey);
  if (discountOptions.length) {
    const curKey = activeDiscount ? activeDiscount.key : 'none';
    const pills = discountOptions.map(o =>
      '<button type="button" class="btn ny-disc-pill' + (curKey === o.key ? ' primary' : '') +
      '" data-market-discount="' + esc(o.key) + '">' + esc(o.label) + '</button>'
    ).join('') +
      '<button type="button" class="btn ny-disc-pill' + (curKey === 'none' ? ' primary' : '') +
      '" data-market-discount="none">原价购买</button>';
    cards.push('<div class="card ny-market-banner"><div class="dispatch-head"><strong>🧧 新年焕新购车优惠</strong>' +
      '<span class="badge hot">' + (activeDiscount ? esc(activeDiscount.label) : '原价模式') + '</span></div>' +
      '<div class="ny-disc-pills">' + pills + '</div></div>');
  }
  for (const m of models) {
    const owned = cars.filter(c => c.modelId === m.id).length;
    const purchased = unlockedSet.has(m.id);
    const limit = owned >= maxPerModel;
    const effPrice = activeDiscount ? Math.floor(m.price * activeDiscount.rate) : m.price;
    const saved = Math.max(0, m.price - effPrice);
    const shortfall = Math.max(0, effPrice - coins);
    const canBuy = !limit && shortfall === 0;
    if (filter === 'available' && !canBuy) continue;
    if (filter === 'unavailable' && canBuy) continue;

    const reasons = [];
    if (limit) reasons.push('已达同款上限');
    if (shortfall) reasons.push('还差 ' + shortfall.toLocaleString('zh-CN') + ' 金币');
    const inc8h = m.inc8h || m.maxIncome;
    const { start: rStart, end: rEnd } = incomeCurveRates(inc8h, BOOST_BPS, m.style);
    const priceHtml = saved > 0
      ? '<span class="price-orig">' + m.price.toLocaleString('zh-CN') + '</span> <b class="price-disc">' + effPrice.toLocaleString('zh-CN') + '</b>'
      : '<b>' + m.price.toLocaleString('zh-CN') + '</b>';
    if (!isMobileUi()) {
      // PC：沿用 main 的三列竖排车型卡
      const action = canBuy
        ? '<button type="button" class="btn primary" data-buy="' + esc(m.id) + '">' + (saved > 0 ? '折后购买' : '购买') + '</button>'
        : '<span class="market-unavailable">' + reasons.join(' · ') + '</span>';
      cards.push('<div class="card car-market-card">' + carImg(m, 'car-thumb big') +
        '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' + modelStyleBadge(m) + '</div>' +
        '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
        '<div class="stat-line"><span>价格 ' + priceHtml + '</span>' +
        '<span>8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b></span></div>' +
        (saved > 0 ? '<div class="sub ny-save-line">🧧 立省 <b>' + saved.toLocaleString('zh-CN') + '</b> 金币</div>' : '') +
        '<div class="sub">时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b>' +
        ' · 回收 ' + Math.floor(m.price * sellRefundRate).toLocaleString('zh-CN') + '</div>' +
        '<div class="sub">8h 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（占收入 ' +
        Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）</div>' +
        '<div class="actions">' + (purchased ? boughtBadge : '') +
        '<span class="badge">已拥有 ' + owned + '/' + maxPerModel + '</span>' +
        action + '</div></div>');
      continue;
    }
    // 移动端双层展台车卡：上层图+名称+价格对齐，下层通栏性格标签与数据，杜绝三列挤压断行
    cards.push('<div class="card car-market-row">' +
      '<div class="car-market-top">' +
        carImg(m, 'car-thumb row-thumb') +
        '<div class="car-market-head">' +
          '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' +
          (purchased ? boughtBadge : '') + modelStyleBadge(m) + '</div>' +
          '<div class="car-market-price-row">' +
            (saved > 0
              ? '<span class="price-orig">' + m.price.toLocaleString('zh-CN') + '</span><b class="car-market-price price-disc">' + effPrice.toLocaleString('zh-CN') + '</b>'
              : '<b class="car-market-price">' + m.price.toLocaleString('zh-CN') + '</b>') +
            '<span class="badge">已有 ' + owned + '/' + maxPerModel + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
      '<div class="car-market-foot">' +
        '<div class="car-market-metrics">' +
          (saved > 0 ? '<div class="sub ny-save-line">🧧 立省 <b>' + saved.toLocaleString('zh-CN') + '</b> 金币</div>' : '') +
          '<div class="sub">时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b> · 回收 ' + Math.floor(m.price * sellRefundRate).toLocaleString('zh-CN') + '</div>' +
          '<div class="sub">8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b> · 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（' + Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）</div>' +
        '</div>' +
        '<div class="car-market-act">' +
          (canBuy
            ? '<button type="button" class="btn primary" data-buy="' + esc(m.id) + '">' + (saved > 0 ? '折后买' : '购买') + '</button>'
            : '<span class="market-unavailable">' + reasons.join(' · ') + '</span>') +
        '</div>' +
      '</div></div>');
  }

  // 特殊限定车辆展柜：不可购买，供玩家预先查阅技能特效与按当前车库定档后的参考收益
  if (filter !== 'available' && specialModels.length) {
    for (const m of specialModels) {
      const inc8h = m.inc8h || m.maxIncome;
      const { start: rStart, end: rEnd } = incomeCurveRates(inc8h, BOOST_BPS, m.style);
      const sourceNote = m.eventOnly ? '节日限定赠送 / 活动派遣掉落' : '副业高阶派遣 / 活动掉落';
      const skillBox = m.skill
        ? '<div class="special-skill-box"><b>' + esc(m.skill.icon) + ' 特殊技能 · ' + esc(m.skill.name) + '</b><div class="sub">' + esc(m.skill.summary) + '</div></div>'
        : '';
      if (!isMobileUi()) {
        cards.push('<div class="card car-market-card is-special-car">' + carImg(m, 'car-thumb big') +
          '<div class="title special-card-title"><span class="car-name">' + esc(m.name) + '</span>' +
          '<span class="special-title-badges">' + modelStyleBadge(m) + '<span class="badge hot">✨特殊车辆</span></span></div>' +
          skillBox +
          '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
          '<div class="stat-line"><span>定档参考 <b>' + m.price.toLocaleString('zh-CN') + '</b></span>' +
          '<span>8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b></span></div>' +
          '<div class="sub">时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b> · 按最强永久车 1.15× 定档</div>' +
          '<div class="sub">8h 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（占收入 ' +
          Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）</div>' +
          '<div class="actions"><span class="badge hot">不可购买</span>' +
          '<span class="market-unavailable">' + esc(sourceNote) + '</span></div></div>');
        continue;
      }
      cards.push('<div class="card car-market-row is-special-car">' +
        '<div class="car-market-top">' +
          carImg(m, 'car-thumb row-thumb') +
          '<div class="car-market-head">' +
            '<div class="title special-card-title"><span class="car-name">' + esc(m.name) + '</span></div>' +
            '<div class="car-market-price-row">' +
              modelStyleBadge(m) +
              '<span class="badge hot">✨特殊 · 不可购买</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        skillBox +
        '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
        '<div class="car-market-foot">' +
          '<div class="car-market-metrics">' +
            '<div class="sub">参考 8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b> · 时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b></div>' +
            '<div class="sub">8h 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（' + Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）· ' + esc(sourceNote) + '</div>' +
          '</div>' +
        '</div></div>');
    }
  }
  const modelCardCount = cards.length - (discountOptions.length ? 1 : 0);
  return { count: Math.max(0, modelCardCount), cards: cards.join('') || '<p class="empty-state">暂无符合条件的车型</p>' };
}
