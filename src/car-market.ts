import { escapeMarkup as esc, showcaseVehicleImage as carImg } from './parking-scene.js';
import { styleChips, type CarModel, type OwnedCar } from './garage.js';
import { BOOST_BPS, incomeCurveRates } from './shared/economy.js';
import { isMobileUi } from './ui-dom.js';

export type MarketFilter = 'all' | 'available' | 'unavailable';

interface CarMarketData {
  models: readonly CarModel[];
  specialModels?: readonly CarModel[];
  cars: readonly OwnedCar[];
  coins: number;
  filter: MarketFilter;
  maxPerModel: number;
  sellRefundRate: number;
  modelStyleBadge: (model: CarModel) => string;
}

export function renderMarketCars({
  models, specialModels = [], cars, coins, filter, maxPerModel, sellRefundRate, modelStyleBadge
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
    // 移动端双层展台车卡：上层图+名称+价格对齐，下层通栏性格标签与数据，杜绝三列挤压断行
    cards.push('<div class="card car-market-row">' +
      '<div class="car-market-top">' +
        carImg(m, 'car-thumb row-thumb') +
        '<div class="car-market-head">' +
          '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' + modelStyleBadge(m) + '</div>' +
          '<div class="car-market-price-row">' +
            '<b class="car-market-price">' + m.price.toLocaleString('zh-CN') + '</b>' +
            '<span class="badge">已有 ' + owned + '/' + maxPerModel + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
      '<div class="car-market-foot">' +
        '<div class="car-market-metrics">' +
          '<div class="sub">时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b> · 回收 ' + Math.floor(m.price * sellRefundRate).toLocaleString('zh-CN') + '</div>' +
          '<div class="sub">8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b> · 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（' + Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）</div>' +
        '</div>' +
        '<div class="car-market-act">' +
          (canBuy
            ? '<button type="button" class="btn primary" data-buy="' + esc(m.id) + '">购买</button>'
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
          '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' + modelStyleBadge(m) +
          '<span class="badge hot">✨特殊车辆</span></div>' +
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
            '<div class="title"><span class="car-name">' + esc(m.name) + '</span>' + modelStyleBadge(m) +
            '<span class="badge hot">✨特殊车辆</span></div>' +
            '<div class="car-market-price-row">' +
              '<span class="badge hot">不可购买</span>' +
              '<span class="badge">' + esc(sourceNote) + '</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        skillBox +
        '<div class="style-chips-row style-' + esc(m.style || 'B') + '">' + styleChips(m.style) + '</div>' +
        '<div class="car-market-foot">' +
          '<div class="car-market-metrics">' +
            '<div class="sub">当前定档参考：8h 满产 <b>' + inc8h.toLocaleString('zh-CN') + '</b> · 时薪 <b>' + rStart.toLocaleString('zh-CN') + ' → ' + rEnd.toLocaleString('zh-CN') + '</b></div>' +
            '<div class="sub">8h 罚金 <b>' + (m.fine8h || 0).toLocaleString('zh-CN') + '</b>（' + Math.round(((m.fine8h || 0) / (inc8h || 1)) * 100) + '%）· 按最强永久车 1.15× 浮动</div>' +
          '</div>' +
        '</div></div>');
    }
  }
  return { count: cards.length, cards: cards.join('') || '<p class="empty-state">暂无符合条件的车型</p>' };
}
