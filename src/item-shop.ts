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

const rich = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

export function renderItemShop(shop: ShopState, coins: number): { summary: string; cards: string } {
  const items = shop.items || [];
  const summary = '每日 00:00 按主力车队收益重算，今日基准 ' + (shop.economyIndex || 16000).toLocaleString('zh-CN') + ' 金币/8 小时 · 限购每日 00:00、每周一 00:00 重置';
  const cards = items.map(it => {
    const periodText = it.period === 'week' ? '本周剩余 ' : '今日剩余 ';
    const fullBag = it.qty >= it.bagCap;
    const limitOut = it.remainingLimit <= 0;
    const lackCoins = coins < it.price;
    const disabled = fullBag || limitOut || lackCoins;
    const reason = fullBag ? '背包已满' : limitOut ? '限购已满' : lackCoins ? '金币不足' : '购买';
    return '<div class="card shop-item-card"><div class="title"><span>' + esc(it.icon) + ' ' + esc(it.name) + '</span>' +
      '<span class="badge ' + (it.qty ? 'idle' : '') + '">背包 ' + it.qty + '/' + it.bagCap + '</span></div>' +
      '<p class="shop-item-desc">' + rich(it.summary) + '</p>' +
      (it.id === 'bounty' && it.qty ? '<p>先买先用 · 下一张购价 ' + it.nextPaidPrice.toLocaleString('zh-CN') + ' 金币</p>' : '') +
      '<div class="shop-item-footer"><div class="stat-line"><span>售价 <b>' + it.price.toLocaleString('zh-CN') + '</b></span>' +
      '<span>' + periodText + '<b>' + it.remainingLimit + '/' + it.limit + '</b></span></div>' +
      '<button type="button" class="btn primary" data-buy-item="' + esc(it.id) + '"' +
      (disabled ? ' disabled' : '') + '>' + reason + '</button></div>' +
      (it.pendingReturns?.length ? '<div class="actions"><button type="button" class="btn" data-claim-return="' +
        esc(it.pendingReturns[0]) + '"' + (fullBag ? ' disabled' : '') + '>领取回库补偿（剩 ' + it.pendingReturns.length +
        ' 件）</button>' + (fullBag ? '请先腾出背包空间' : '') + '</div>' : '') + '</div>';
  }).join('') || '<p class="empty-state">暂无道具</p>';
  return { summary, cards };
}

const BAG_HINT: Record<string, string> = {
  insure: '停车后 1 小时内在车辆详情里投保，被贴/举报罚单减免 60%',
  shield: '停入 1 小时内激活，首次被贴/举报免罚并开盾护 8 小时；平安未触发返还 25% 购价',
  bounty: '对停满 3 小时的车必中加急举报；先买先用，使用时按该张购价实扣',
  cone: '挂在自家空位上持续 6 小时：好友停满 1 小时安全离开 +10%，你稳拿 6% 车队基准迎宾费'
};

/** 「我的道具」弹窗：全道具背包视图，持有的亮出数量，未拥有的置灰备查。 */
export function renderMyItems(shop: ShopState): string {
  const items = shop.items || [];
  const owned = items.filter(it => it.qty > 0);
  const totalQty = owned.reduce((sum, it) => sum + it.qty, 0);
  const rows = items.map(it => {
    const has = it.qty > 0;
    const hint = BAG_HINT[it.id];
    return '<div class="bag-item' + (has ? '' : ' is-none') + '">' +
      '<span class="bag-icon" aria-hidden="true">' + esc(it.icon) + '</span>' +
      '<div class="bag-main"><b>' + esc(it.name) + '</b>' +
      '<small>' + rich(it.summary) + '</small>' +
      (hint ? '<small class="bag-hint">用法 · ' + esc(hint) + '</small>' : '') +
      (it.id === 'bounty' && has ? '<small class="bag-hint">下一张使用实扣 ' + it.nextPaidPrice.toLocaleString('zh-CN') + ' 金币</small>' : '') +
      '</div>' +
      '<span class="bag-qty">' + (has ? '× ' + it.qty : '未拥有') + '</span></div>';
  }).join('');
  return '<p class="pokedex-summary">背包共 <b>' + totalQty + '</b> 件（' + owned.length + ' / ' + items.length + ' 种）' +
    ' · 用法见每张卡的说明</p><div class="bag-list">' + rows + '</div>';
}
