import { escapeMarkup as esc, showcaseVehicleImage as carImg } from './parking-scene.js';
import { styleChips, type CarModel, type OwnedCar } from './garage.js';
import { BOOST_BPS, incomeCurveRates } from './shared/economy.js';
import { isMobileUi } from './ui-dom.js';

export type MarketFilter = 'all' | 'available' | 'unavailable';

interface CarMarketData {
  models: readonly CarModel[];
  cars: readonly OwnedCar[];
  coins: number;
  filter: MarketFilter;
  maxPerModel: number;
  sellRefundRate: number;
  modelStyleBadge: (model: CarModel) => string;
}

export function renderMarketCars({
  models, cars, coins, filter, maxPerModel, sellRefundRate, modelStyleBadge
}: CarMarketData): { count: number; cards: string } {
  const cards: string[] = [];
  for (const m of models) {
    const owned = cars.filter(c => c.modelId === m.id).length;
    const limit = owned >= maxPerModel;
    const shortfall = Math.max(0, m.price - coins);
    const canBuy = !limit && shortfall === 0;
    if (filter === 'available' && !canBuy) continue;
    if (filter === 'unavailable' && canBuy) continue;

    const reasons = [];
    if (limit) reasons.push('已达同款上限');
    if (shortfall) reasons.push('还差 ' + shortfall.toLocaleString('zh-CN') + ' 金币');
    const inc8h = m.inc8h || m.maxIncome;
    const { start: rStart, end: rEnd } = incomeCurveRates(inc8h, BOOST_BPS, m.style);
    if (!isMobileUi()) {
      // PC：沿用 main 的三列竖排车型卡
      const action = canBuy
        ? '<button type="button" class="btn primary" data-buy="' + esc(m.id) + '">购买</button>'
        : '<span class="market-unavailable">' + reasons.join(' · ') + '</span>';
      cards.push('<div class="card car-market-card">' + carImg(m, 'car-thumb big') +
        '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' + modelStyleBadge(m) + '</div>' +
        '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
        '<div class="stat-line"><span>价格 <b>' + m.price.toLocaleString('zh-CN') + '</b></span>' +
        '<span>8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b></span></div>' +
        '<div class="sub">时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b>' +
        ' · 回收 ' + Math.floor(m.price * sellRefundRate).toLocaleString('zh-CN') + '</div>' +
        '<div class="sub">8h 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（占收入 ' +
        Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）</div>' +
        '<div class="actions"><span class="badge">已拥有 ' + owned + '/' + maxPerModel + '</span>' +
        action + '</div></div>');
      continue;
    }
    // 移动端横排车型卡：图左信息中、价格与购买在右，一屏能扫更多款
    cards.push('<div class="card car-market-row">' + carImg(m, 'car-thumb row-thumb') +
      '<div class="car-market-info">' +
        '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' + modelStyleBadge(m) + '</div>' +
        '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
        '<div class="sub">时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b>' +
        ' · 回收 ' + Math.floor(m.price * sellRefundRate).toLocaleString('zh-CN') + '</div>' +
        '<div class="sub">8h 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（占收入 ' +
        Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）</div>' +
      '</div>' +
      '<div class="car-market-side">' +
        '<span class="badge">已有 ' + owned + '/' + maxPerModel + '</span>' +
        '<b class="car-market-price">' + m.price.toLocaleString('zh-CN') + '</b>' +
        (canBuy
          ? '<button type="button" class="btn primary" data-buy="' + esc(m.id) + '">购买</button>'
          : '<span class="market-unavailable">' + reasons.join(' · ') + '</span>') +
      '</div></div>');
  }
  return { count: cards.length, cards: cards.join('') || '<p class="empty-state">暂无符合条件的车型</p>' };
}
