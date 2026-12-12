import { escapeMarkup as esc } from './parking-scene.js';

export interface ShopItem {
  id: string;
  icon: string;
  name: string;
  summary: string;
  period: 'day' | 'week';
  qty: number;
  bagCap: number;
  remainingLimit: number;
  limit: number;
  price: number;
  lastPaidPrice: number;
  pendingReturns?: string[];
  nextPaidPrice: number;
}

export interface ShopState {
  economyIndex: number;
  coneUnlockFee: number;
  items: readonly ShopItem[];
}

export function renderItemShop(shop: ShopState, coins: number): { summary: string; cards: string } {
  const items = shop.items || [];
  const summary = '主力车队基准产值 E = ' + (shop.economyIndex || 16000).toLocaleString('zh-CN') + ' · 道具价格动态锚定 · 日限购 00:00 / 周限购周一 00:00 刷新（北京时间）';
  const cards = items.map(it => {
    const periodText = it.period === 'week' ? '本周剩余 ' : '今日剩余 ';
    const fullBag = it.qty >= it.bagCap;
    const limitOut = it.remainingLimit <= 0;
    const lackCoins = coins < it.price;
    const disabled = fullBag || limitOut || lackCoins;
    const reason = fullBag ? '背包已满' : limitOut ? '限购已满' : lackCoins ? '金币不足' : '购买';
    return '<div class="card shop-item-card"><div class="title"><span>' + esc(it.icon) + ' ' + esc(it.name) + '</span>' +
      '<span class="badge ' + (it.qty ? 'idle' : '') + '">背包 ' + it.qty + '/' + it.bagCap + '</span></div>' +
      '<p class="shop-item-desc">' + esc(it.summary) + '</p>' +
      (it.id === 'bounty' && it.qty ? '<p>先买先用 · 下一张购价 ' + it.nextPaidPrice.toLocaleString('zh-CN') + ' 金币</p>' : '') +
      '<div class="stat-line"><span>售价 <b>' + it.price.toLocaleString('zh-CN') + '</b></span>' +
      '<span>' + periodText + '<b>' + it.remainingLimit + '/' + it.limit + '</b></span></div>' +
      (it.pendingReturns?.length ? '<div class="actions"><button type="button" class="btn" data-claim-return="' +
        esc(it.pendingReturns[0]) + '"' + (fullBag ? ' disabled' : '') + '>领取回库补偿（剩 ' + it.pendingReturns.length +
        ' 件）</button>' + (fullBag ? '请先腾出背包空间' : '') + '</div>' : '') +
      '<div class="actions"><button type="button" class="btn primary" data-buy-item="' + esc(it.id) + '"' +
      (disabled ? ' disabled' : '') + '>' + reason + '</button></div></div>';
  }).join('') || '<p class="empty-state">暂无道具</p>';
  return { summary, cards };
}
