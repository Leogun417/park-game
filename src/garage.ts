import { escapeMarkup as esc, vehicleImage as carImg, type VehicleModel } from './parking-scene.js';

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
  parkedAt: number;
  expiresAt: number;
}

export interface FleetExpansion {
  next: number;
  price: number;
}

export interface FleetPlayer {
  coins: number;
  unlockedModels?: readonly string[];
  pokedexBonusPct?: number;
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
  const pct = Math.min(100, Math.round((unlocked.size / totalModels) * 100));
  const bonusPct = me.pokedexBonusPct ?? Math.min(5, Math.floor((unlocked.size / totalModels) * 5));
  const activeCount = cars.filter(c => c.status === 'PARKED').length;
  const maxActive = me.maxActiveCars || 2;
  const maxLimit = me.maxActiveCarsLimit || 4;
  const nextExp = me.nextExpansion || (maxActive === 2 ? { next: 3, price: slot3Price } : maxActive === 3 ? { next: 4, price: 450000 } : null);
  const canExpand = nextExp && maxActive < maxLimit;
  const canAffordExpand = Boolean(nextExp && me.coins >= nextExp.price);
  const canSell = cars.filter(car => !car.expiresAt).length > 1;
  let html = '<h2>我的车库 <span class="hint">空闲车辆支持按 ' + Math.round(sellRefundRate * 100) + '% 二手回收</span></h2>' +
    '<div class="card fleet-quota-card"><div><strong>同时出车上限：' + activeCount + ' / ' + maxActive + ' 辆</strong>' +
    '<div class="sub">' + (canExpand
      ? '决定你最多同时派出几辆车停放（含自停，与自家院子 3 个车位无关）。可解锁第 ' + nextExp.next + ' 辆出车名额（封顶 ' + maxLimit + ' 辆，执照费全额计入总资产）'
      : '已解锁最高 ' + maxLimit + ' 辆同时出车上限，四车齐发！') + '</div></div>' +
    (canExpand
      ? '<button type="button" class="btn primary" id="btn-expand-fleet"' + (canAffordExpand ? '' : ' disabled') + '>' +
        (canAffordExpand ? '解锁第 ' + nextExp.next + ' 辆出车名额 (' + nextExp.price.toLocaleString('zh-CN') + ')' : '需 ' + nextExp.price.toLocaleString('zh-CN') + ' 金币') + '</button>'
      : '<span class="badge idle">已满额</span>') + '</div>' +
    '<div class="card pokedex-card"><div class="pokedex-head"><strong>车型图鉴</strong>' +
    '<span>已点亮 <b>' + unlocked.size + '</b> / ' + totalModels + ' 款（' + pct + '% · 停车收益加成 <b>+' + bonusPct + '%</b>）</span></div>' +
    '<div class="pokedex-bar" aria-hidden="true"><span style="width:' + pct + '%"></span></div></div>' +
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
      '<div class="stat-line"><span>8h 满产 <b>' + (c.model.inc8h || c.model.maxIncome).toLocaleString('zh-CN') + '</b></span>' +
      '<span>8h 罚金 <b>' + (c.model.fine8h || 0).toLocaleString('zh-CN') + '</b></span></div>' +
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
