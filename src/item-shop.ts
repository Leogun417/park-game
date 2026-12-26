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
  purchasable?: boolean;
  category?: 'defense' | 'offense' | 'limited';
  sourceNote?: string;
}

export interface ShopState {
  economyIndex: number;
  coneUnlockFee: number;
  reportCoffeeActive?: boolean;
  items: readonly ShopItem[];
}

const rich = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

function renderShopCard(it: ShopItem, coins: number): string {
  const purchasable = it.purchasable !== false;
  const fullBag = it.qty >= it.bagCap;
  if (!purchasable) {
    const sourceText = it.sourceNote || '副业派遣 / 活动掉落';
    return '<div class="card shop-item-card is-special-item"><div class="title"><span>' + esc(it.icon) + ' ' + esc(it.name) + '</span>' +
      '<span class="special-title-badges"><span class="badge hot">✨限定 · 不可购买</span>' +
      '<span class="badge ' + (it.qty ? 'idle' : '') + '">背包 ' + it.qty + '/' + it.bagCap + '</span></span></div>' +
      '<p class="shop-item-desc">' + rich(it.summary) + '</p>' +
      '<div class="shop-item-footer"><span class="market-unavailable">来源 · ' + esc(sourceText) + '</span></div></div>';
  }
  const periodText = it.period === 'week' ? '本周剩余 ' : '今日剩余 ';
  const limitOut = it.remainingLimit <= 0;
  const lackCoins = coins < it.price;
  const disabled = fullBag || limitOut || lackCoins;
  const reason = fullBag ? '背包已满' : limitOut ? '限购已满' : lackCoins ? '金币不足' : '购买';
  return '<div class="card shop-item-card"><div class="title"><span>' + esc(it.icon) + ' ' + esc(it.name) + '</span>' +
    '<span class="badge ' + (it.qty ? 'idle' : '') + '">背包 ' + it.qty + '/' + it.bagCap + '</span></div>' +
    '<p class="shop-item-desc">' + rich(it.summary) + '</p>' +
    (it.id === 'bounty' && it.qty ? '<p class="shop-item-note">先买先用 · 下一张购价 ' + it.nextPaidPrice.toLocaleString('zh-CN') + ' 金币</p>' : '') +
    '<div class="shop-item-footer"><div class="stat-line"><span>售价 <b>' + it.price.toLocaleString('zh-CN') + '</b></span>' +
    '<span>' + periodText + '<b>' + it.remainingLimit + '/' + it.limit + '</b></span></div>' +
    '<button type="button" class="btn primary" data-buy-item="' + esc(it.id) + '"' +
    (disabled ? ' disabled' : '') + '>' + reason + '</button></div>' +
    (it.pendingReturns?.length ? '<div class="actions"><button type="button" class="btn" data-claim-return="' +
      esc(it.pendingReturns[0]) + '"' + (fullBag ? ' disabled' : '') + '>领取回库补偿（剩 ' + it.pendingReturns.length +
      ' 件）</button>' + (fullBag ? '请先腾出背包空间' : '') + '</div>' : '') + '</div>';
}

export function renderItemShop(shop: ShopState, coins: number): { summary: string; cards: string } {
  const items = shop.items || [];
  const summary = '每日 00:00 按主力车队收益重算，今日基准 ' + (shop.economyIndex || 16000).toLocaleString('zh-CN') + ' 金币/8 小时 · 限购每日 00:00、每周一 00:00 重置';
  if (!items.length) return { summary, cards: '<p class="empty-state">暂无道具</p>' };

  const defense = items.filter(it => it.purchasable !== false && it.category !== 'offense');
  const offense = items.filter(it => it.purchasable !== false && it.category === 'offense');
  const limited = items.filter(it => it.purchasable === false);

  const parts: string[] = [];
  if (defense.length) {
    parts.push('<div class="shop-section-head">🛡️ 车主与经营</div>');
    parts.push(...defense.map(it => renderShopCard(it, coins)));
  }
  if (offense.length) {
    parts.push('<div class="shop-section-head">📸 路人执法</div>');
    parts.push(...offense.map(it => renderShopCard(it, coins)));
  }
  if (limited.length) {
    parts.push('<div class="shop-section-head is-limited">✨ 限定道具展柜 <small>不可购买 · 仅限派遣或活动掉落</small></div>');
    parts.push(...limited.map(it => renderShopCard(it, coins)));
  }
  return { summary, cards: parts.join('') };
}

const BAG_HINT: Record<string, string> = {
  insure: '停车后 1 小时内在车辆详情里投保，6h 免免费举报，罚单减免 60%',
  shield: '停入 1 小时内激活，首次被贴/举报免罚并开盾护 8 小时；平安未触发返还 25% 购价',
  valet_vip: '停车预约「直接回库」代驾时勾选，不占今日额度且手续费减半（8% → 4%）',
  cone: '挂在自家空位上持续 6 小时：好友停满 1 小时安全离开 +10%，你稳拿 6% 车队基准迎宾费',
  dispatch_luck: '派出 T2+ 常规副业派遣时勾选，特殊限定车/限定道具掉率 +5%（取消不退）',
  bounty: '对停满 3 小时的车必中加急举报（夜间 00:00–08:00 暂停使用）；先买先用，使用时按该张购价实扣',
  report_coffee: '直接饮用：清零免费举报冷却，且下一次免费早举报成功率 +10%（上限 85%）',
  drift_charm: '停入 1 小时内在车辆详情暗挂（秋名山五菱不可用），遭遇免费举报 100% 甩尾免疫 30m',
  report_waiver: '发起免费早举报时勾选，失败免罚款、不升翻车梯度、冷却减半（15m）',
  party_gift: '在活跃好友车场燃放烟花，给车位主及满 15m 外来车主（不含自己）发 3% 双方最小基准彩头'
};

function renderBagRow(it: ShopItem, coffeeActive: boolean): string {
  const has = it.qty > 0;
  const hint = BAG_HINT[it.id];
  const isLimited = it.purchasable === false;
  let quickAction = '';
  if (has && it.id === 'report_coffee') {
    quickAction = coffeeActive
      ? '<span class="badge self">☕ 提神生效中</span>'
      : '<button type="button" class="btn primary bag-use-btn" data-use-coffee>喝一杯</button>';
  } else if (has && it.id === 'party_gift') {
    quickAction = '<button type="button" class="btn primary bag-use-btn" data-open-party-gift>放烟花</button>';
  }
  return '<div class="bag-item' + (has ? '' : ' is-none') + (isLimited ? ' is-limited' : '') + '">' +
    '<span class="bag-icon" aria-hidden="true">' + esc(it.icon) + '</span>' +
    '<div class="bag-main"><b>' + esc(it.name) + (isLimited ? ' <span class="badge hot">✨限定</span>' : '') + '</b>' +
    '<small>' + rich(it.summary) + '</small>' +
    (hint ? '<small class="bag-hint">用法 · ' + esc(hint) + '</small>' : '') +
    (isLimited && it.sourceNote ? '<small class="bag-hint">获取 · ' + esc(it.sourceNote) + '</small>' : '') +
    (it.id === 'bounty' && has ? '<small class="bag-hint">下一张使用实扣 ' + it.nextPaidPrice.toLocaleString('zh-CN') + ' 金币</small>' : '') +
    '</div>' +
    '<div class="bag-right"><span class="bag-qty">' + (has ? '× ' + it.qty : '未拥有') + '</span>' + quickAction + '</div></div>';
}

/** 「我的道具」弹窗：已持有道具直接亮出，未拥有道具折叠收纳以减轻手机端长列表负担。 */
export function renderMyItems(shop: ShopState): string {
  const items = shop.items || [];
  const owned = items.filter(it => it.qty > 0);
  const unowned = items.filter(it => it.qty <= 0);
  const totalQty = owned.reduce((sum, it) => sum + it.qty, 0);
  const coffeeActive = Boolean(shop.reportCoffeeActive);
  const ownedHtml = owned.length
    ? '<div class="bag-list">' + owned.map(it => renderBagRow(it, coffeeActive)).join('') + '</div>'
    : '<p class="empty-state" style="margin:8px 0">背包暂空，去商店逛逛或派闲车做副业吧~</p>';
  const unownedHtml = unowned.length
    ? '<details class="bag-unowned-fold"><summary>查看未拥有道具（' + unowned.length + ' 种 · 含限定展柜）</summary>' +
      '<div class="bag-list">' + unowned.map(it => renderBagRow(it, coffeeActive)).join('') + '</div></details>'
    : '';
  return '<p class="pokedex-summary">背包共 <b>' + totalQty + '</b> 件（' + owned.length + ' / ' + items.length + ' 种）' +
    (coffeeActive ? ' · <span class="badge self">☕ 提神冰美式生效中</span>' : '') +
    '</p>' + ownedHtml + unownedHtml;
}
