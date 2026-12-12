import { valetTime } from './shared/valet.js';
import { escapeMarkup as esc, vehicleImage as carImg, type VehicleModel } from './parking-scene.js';
import { pokedexProgress } from './shared/economy.js';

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
}

export interface OwnedCar {
  id: string;
  modelId: string;
  model: CarModel;
  status: 'IDLE' | 'PARKED';
  factor: number;
  settledMinutes: number;
  driftUntil?: number;
  hiddenUntil?: number;
  valetAt: number;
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
  modelCount: number;
  sellRefundRate: number;
  slot3Price: number;
  isCarFull: (car: OwnedCar) => boolean;
  modelStyleBadge: (model: CarModel) => string;
}

/**
 * 三性格的玩家文案。这里是唯一出处：购车卡片、车库卡片、车辆详情、新手教学都从这里取词，
 * 不允许出现 S / B / A 这类内部代号，也不写只有开发者看得懂的系数。
 */
export interface StyleCopy {
  name: string;
  badge: string;
  cardLine: string;
  income: string;
  fine: string;
  protect: string;
  report: string;
}

export function styleCopy(style?: string): StyleCopy {
  if (style === 'S') {
    return {
      name: '稳健型',
      badge: '🛡️ 稳健型',
      cardLine: '🛡️ 稳健型 · 罚金约收入 3 成 · 旺位 4 小时才可举报 · 收益略低但最抗揍',
      income: '停多久时薪都差不多，不用掐点收车，适合放着稳挂',
      fine: '8 小时最多扣收入的 3 成左右，三类里最轻',
      protect: '停入前 10 分钟不会被贴条',
      report: '旺位满 4 小时才可被举报，满 7 小时长成大肥鱼'
    };
  }
  if (style === 'A') {
    return {
      name: '激进型',
      badge: '⚡ 激进型',
      cardLine: '⚡ 激进型 · 收益约 1.5 倍 · 罚金约收入 7 成 · 起步慢、后 2 小时爆发',
      income: '起步只有平均时薪的一半，最后两小时时薪是刚停入时的 3 倍多',
      fine: '8 小时最多扣收入的 7 成左右，三类里最重',
      protect: '停入前 10 分钟不会被贴条',
      report: '旺位满 3 小时可被举报，满 7 小时长成大肥鱼，成鱼后还能甩尾'
    };
  }
  return {
    name: '均衡型',
    badge: '⚖️ 均衡型',
    cardLine: '⚖️ 均衡型 · 收益罚金都居中 · 停入 20 分钟免贴 · 白天短线最灵活',
    income: '停多久时薪都差不多，起身就能换位，白天短线最灵活',
    fine: '8 小时最多扣收入的 5 成左右',
    protect: '停入前 20 分钟不会被贴条，三类里最长',
    report: '旺位满 3 小时可被举报，满 6 小时长成大肥鱼'
  };
}

export function carStyleDesc(style?: string): string {
  return styleCopy(style).cardLine;
}

export function tempCarBadge(car: OwnedCar): string {
  if (!car?.expiresAt) return '';
  const leftMs = Math.max(0, car.expiresAt - Date.now());
  const leftH = Math.floor(leftMs / 3600000);
  const leftM = Math.ceil((leftMs % 3600000) / 60000);
  const text = leftH >= 24
    ? Math.floor(leftH / 24) + '天' + (leftH % 24 ? (leftH % 24) + '时' : '')
    : leftH > 0 ? leftH + 'h' + (leftM && leftM < 60 ? leftM + 'm' : '')
      : Math.max(1, leftM) + 'm';
  return ' <span class="badge hot">⏳体验剩 ' + text + '</span>';
}

export function renderGarageView({
  me, cars, modelCount, sellRefundRate, slot3Price, isCarFull, modelStyleBadge
}: GarageViewData): string {
  const unlocked = new Set(me.unlockedModels || []);
  for (const c of cars) if (!c.expiresAt) unlocked.add(c.modelId);
  const totalModels = modelCount || 26;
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
  let html = '<h2>我的车库 <span class="hint">空闲车辆支持按 ' + Math.round(sellRefundRate * 100) + '% 二手回收</span></h2>' +
    '<div class="card fleet-quota-card"><div><strong>同时出车上限：' + activeCount + ' / ' + maxActive + ' 辆 · 今日代驾剩余 ' + me.valetRemaining + ' 次</strong>' +
    '<div class="sub">' + (canExpand
      ? '决定你最多同时派出几辆车停放（含自停，与自家院子 3 个车位无关）。可解锁第 ' + nextExp.next + ' 辆出车名额（封顶 ' + maxLimit + ' 辆，执照费全额计入总资产）'
      : '已解锁最高 ' + maxLimit + ' 辆同时出车上限，四车齐发！') + '</div></div>' +
    (canExpand
      ? '<button type="button" class="btn primary" id="btn-expand-fleet"' + (canAffordExpand ? '' : ' disabled') + '>' +
        (canAffordExpand ? '解锁第 ' + nextExp.next + ' 辆出车名额 (' + nextExp.price.toLocaleString('zh-CN') + ')' : '需 ' + nextExp.price.toLocaleString('zh-CN') + ' 金币') + '</button>'
      : '<span class="badge idle">已满额</span>') + '</div>' +
    '<div class="card pokedex-card"><div class="pokedex-head"><div><strong>车型图鉴</strong>' +
    (pokedex.current ? ' <span class="badge parked">🏅 ' + esc(pokedex.current.title) + '</span>' : '') + '</div>' +
    '<span>已点亮 <b>' + unlocked.size + '</b> / ' + totalModels + ' 款 · 停车收益加成 <b>+' + bonusPct + '%</b></span></div>' +
    '<div class="pokedex-bar" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' +
    '<div class="pokedex-sub"><span>' + nextHint + '</span>' + claimAllBtn + '</div>' +
    '<div class="pokedex-tiers">' + tiersHtml + '</div>' +
    '<div class="sub" style="margin-top:8px">按累计解锁车型数永久生效，未来出新车不会让已得加成倒退，并自动开放更高阶奖励（加成最高 +12%）。</div></div>' +
    '<div class="grid cols-2">';
  cars.forEach(c => {
    const full = c.status === 'PARKED' && isCarFull(c);
    const refund = Math.floor(c.model.price * sellRefundRate);
    const sellBtn = c.expiresAt
      ? '<span class="badge">活动体验车 · 不可卖出</span>'
      : c.status === 'IDLE'
        ? '<button type="button" class="btn danger" data-sell-car="' + esc(c.id) + '"' +
          (canSell ? '' : ' disabled title="至少保留 1 辆永久车辆"') + '>' +
          (canSell ? '二手卖出 (+' + refund.toLocaleString('zh-CN') + ')' : '至少保留 1 辆') + '</button>'
        : '';
    html += '<div class="card"><div class="title">' + carImg(c.model, 'car-thumb sm') + '<span class="car-name">' + esc(c.model.name) + '</span>' +
      modelStyleBadge(c.model) + tempCarBadge(c) +
      (full ? '<span class="badge warn">已满载·快回库</span>' : '') +
      '<span class="badge ' + (c.status === 'IDLE' ? 'idle' : 'parked') + '">' +
      (c.status === 'IDLE' ? '空闲' : '停放中') + '</span></div>' +
      (c.driftUntil && c.driftUntil > Date.now() ? '<div class="sub">甩尾免疫剩余 ' + Math.ceil((c.driftUntil - Date.now()) / 60000) + ' 分钟</div>' : '') +
      (c.hiddenUntil && c.hiddenUntil > Date.now() ? '<div class="sub">隐匿剩余 ' + Math.ceil((c.hiddenUntil - Date.now()) / 60000) + ' 分钟</div>' : '') +
      (c.valetAt ? '<div class="sub">代驾回库 ' + valetTime(c.valetAt) + ' · 收取本次停车收入的 12%</div>' : '') +
      '<div class="car-style-desc style-' + esc(c.model.style || 'B') + '">' + carStyleDesc(c.model.style) + '</div>' +
      '<div class="stat-line"><span>8 小时满产 <b>' + (c.model.inc8h || c.model.maxIncome).toLocaleString('zh-CN') + '</b></span>' +
      '<span>最多被扣 <b>' + (c.model.fine8h || 0).toLocaleString('zh-CN') + '</b></span></div>' +
      '<div class="actions"><button class="btn" ' +
      (c.status === 'IDLE' ? 'data-park-car' : 'data-car-details') + '="' + esc(c.id) + '">' +
      (c.status === 'IDLE' ? '去停车' : '查看详情') + '</button>' + sellBtn + '</div></div>';
  });
  html += '</div>';
  return html;
}

export function renderSellConfirmation(car: OwnedCar, sellRefundRate: number): string {
  const refund = Math.floor(car.model.price * sellRefundRate);
  return '<section class="vehicle-hero">' + carImg(car.model, 'vehicle-hero-art', true) +
    '<div><h3>' + esc(car.model.name) + '</h3>' +
    '<p>新车价格：' + car.model.price.toLocaleString('zh-CN') + ' 金币</p>' +
    '<p>' + Math.round(sellRefundRate * 100) + '% 回收可得：<b>+' + refund.toLocaleString('zh-CN') + ' 金币</b></p></div></section>' +
    '<p class="vehicle-status-note">卖出后该车型图鉴仍保持点亮状态，操作不可撤销。</p>' +
    '<footer class="parking-dialog-footer"><p>出售前请确认车内无挂账收益</p>' +
    '<button type="button" class="dialog-action danger" id="sell-confirm">确认卖出</button></footer>';
}
