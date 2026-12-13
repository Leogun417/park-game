import { CAP_MINUTES, pokedexBonusForCount } from '../shared/economy';
import { BASE_INC8H_ANCHOR, BASE_PRICE_ANCHOR, BASE_RATE, FLEET_EXPANSIONS, INCOME_ALPHA, SELL_REFUND_RATE } from './rules';

const CAR_STYLES = {
  S: { code: 'S', label: '稳健', badge: '🛡️ 稳健型', inc: 0.82, risk: 0.50 },
  B: { code: 'B', label: '均衡', badge: '⚖️ 均衡型', inc: 0.86, risk: 0.72 },
  A: { code: 'A', label: '激进', badge: '⚡ 激进型', inc: 1.29, risk: 1.08 }
};

export function baseIncomeForPrice(price: number) {
  return BASE_INC8H_ANCHOR * Math.pow(price / BASE_PRICE_ANCHOR, INCOME_ALPHA);
}

// 全公式驱动 25 款车型（全部新价 >= 旧价确保线上零资产缩水，未来追加 T7/T8+ 只需往后加行）
function car(id: string, name: string, tier: number, style: keyof typeof CAR_STYLES, price: number, imgVer = '') {
  const styleInfo = CAR_STYLES[style];
  const baseInc = baseIncomeForPrice(price);
  const inc8h = Math.round((baseInc * styleInfo.inc) / 100) * 100;
  return {
    id, name, tier, style, styleInfo, price, inc8h, maxIncome: inc8h,
    // 缓存键固定即可：server.js 用 ETag（文件大小 + 修改时间）协商缓存，
    // 替换贴图后自动失效并拉新版，无需递增版本号或通知玩家清缓存。
    image: '/art/cars/' + id + '.webp?v=3',
    // 车库 / 商店 / 详情等静态展示用氛围特效版；停车场场景仍用 image 原图
    showcaseImage: '/art/cars-fx/' + id + '.webp?v=' + (imgVer || '1'),
    fine8h: Math.round((inc8h * baseFineRatioForPrice(price) * styleInfo.risk) / 10) * 10,
    multiplier: Number((inc8h / (CAP_MINUTES * BASE_RATE)).toFixed(2)),
    sellRefund: Math.floor(price * SELL_REFUND_RATE)
  };
}
export const MODELS = [
  car('m01', '五菱宏光 MINIEV', 1, 'B', 32800),
  car('m02', '比亚迪海鸥', 1, 'S', 69800),
  car('m16', '哈弗 H6', 2, 'B', 98000),
  car('m03', '比亚迪秦 PLUS', 2, 'S', 108000),
  car('m17', '比亚迪海豚', 2, 'A', 118000),
  car('m18', '大众朗逸', 2, 'S', 136000),
  car('m19', '丰田卡罗拉', 2, 'B', 148000),
  car('m20', '本田思域', 2, 'A', 162000),
  car('m06', '比亚迪汉 EV', 3, 'B', 218000),
  car('m05', '小米 SU7', 3, 'A', 230000),
  car('m04', '特斯拉 Model 3', 3, 'B', 250000),
  car('m08', '理想 L6', 3, 'S', 272000),
  car('m21', '特斯拉 Model Y', 3, 'B', 292000),
  car('m07', '极氪 001', 3, 'A', 308000),
  car('m09', '问界 M7', 3, 'S', 330000),
  car('m10', '蔚来 ET5', 3, 'A', 355000),
  car('m12', '奔驰 C 级', 4, 'S', 460000),
  car('m11', '宝马 3 系', 4, 'A', 500000),
  car('m13', '奥迪 A6L', 4, 'B', 600000),
  car('m22', '宝马 5 系', 4, 'A', 680000),
  car('m24', '路虎卫士', 5, 'B', 1050000),
  car('m23', '奔驰 S 级', 5, 'S', 1400000),
  car('m14', '保时捷 911', 5, 'A', 1880000),
  car('m26', '奔驰大G', 6, 'A', 2380000, '2'),
  car('m25', '宾利飞驰', 6, 'S', 3800000),
  car('m15', '劳斯莱斯幻影', 6, 'B', 10000000)
];

function baseFineRatioForPrice(price: number) {
  const octaves = Math.max(0, Math.log2(price / BASE_PRICE_ANCHOR));
  return 0.54 + 0.24 * (1 - Math.exp(-0.18 * octaves));
}

export function pokedexBonusPct(unlockedCount: number) {
  return pokedexBonusForCount(unlockedCount, MODELS.length);
}

export function nextFleetExpansion(maxActiveCars: number) {
  return FLEET_EXPANSIONS[maxActiveCars || 2] || null;
}

export function fleetLicenseAssetValue(maxActiveCars: number) {
  const cap = maxActiveCars || 2;
  let total = 0;
  for (let k = 2; k < cap; k++) {
    if (FLEET_EXPANSIONS[k]) total += FLEET_EXPANSIONS[k].price;
  }
  return total;
}

export function modelOf(car: { modelId: string }) {
  return MODELS.find(m => m.id === car.modelId) || MODELS[0];
}

// 统一回库专用，保留旧目录系数、运算顺序和浮点舍入。
export function legacyParkingIncomeAt(model: { price: number; style: string }, boostBps: number, minutes: number) {
  const [inc, linear, quadratic] = model.style === 'B' ? [1, 0.85, 0.15]
    : model.style === 'A' ? [1.18, 0.55, 0.45] : [0.86, 0.70, 0.30];
  const baseInc = BASE_INC8H_ANCHOR * Math.pow(model.price / BASE_PRICE_ANCHOR, INCOME_ALPHA);
  const inc8h = Math.round(baseInc * inc / 100) * 100;
  const p = Math.max(0, Math.min(CAP_MINUTES, Math.floor(minutes))) / CAP_MINUTES;
  return Math.floor(Math.floor(inc8h * (linear * p + quadratic * p * p)) * (boostBps / 10000));
}
