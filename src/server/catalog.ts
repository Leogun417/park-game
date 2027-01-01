import { CAP_MINUTES, pokedexBonusForCount } from '../shared/economy';
import { SPECIAL_MODEL_DEFS, specialDefById, type SpecialModelDef } from '../shared/special-cars';
import { BASE_INC8H_ANCHOR, BASE_PRICE_ANCHOR, BASE_RATE, FLEET_EXPANSIONS, INCOME_ALPHA, SELL_REFUND_RATE } from './rules';

const CAR_STYLES = {
  S: { code: 'S', label: '稳健', badge: '🛡️ 稳健型', inc: 0.82, risk: 0.50 },
  B: { code: 'B', label: '均衡', badge: '⚖️ 均衡型', inc: 0.86, risk: 0.72 },
  A: { code: 'A', label: '激进', badge: '⚡ 激进型', inc: 1.29, risk: 1.08 }
};

export function baseIncomeForPrice(price: number) {
  return BASE_INC8H_ANCHOR * Math.pow(price / BASE_PRICE_ANCHOR, INCOME_ALPHA);
}

// 仅 m01..m26（不含 m15 劳斯莱斯幻影）有独立氛围特效版贴图；其余车型直接复用主图缓存，避免重复下载
const HAS_FX_SHOWCASE = new Set(Array.from({ length: 26 }, (_, i) => 'm' + String(i + 1).padStart(2, '0')));
HAS_FX_SHOWCASE.delete('m15');

// 全公式驱动 36 款车型（全部新价 >= 旧价确保线上零资产缩水，未来追加 T8+ 只需往后加行）
function car(id: string, name: string, tier: number, style: keyof typeof CAR_STYLES, price: number, imgVer = '') {
  const styleInfo = CAR_STYLES[style];
  const baseInc = baseIncomeForPrice(price);
  const inc8h = Math.round((baseInc * styleInfo.inc) / 100) * 100;
  const image = '/art/cars/' + id + '.webp?v=3';
  return {
    id, name, tier, style, styleInfo, price, inc8h, maxIncome: inc8h,
    // 缓存键固定即可：server.js 用 ETag（文件大小 + 修改时间）协商缓存，
    // 替换贴图后自动失效并拉新版，无需递增版本号或通知玩家清缓存。
    image,
    // 车库 / 商店 / 详情等静态展示：有独立氛围特效图则用 cars-fx，否则复用主图缓存
    showcaseImage: HAS_FX_SHOWCASE.has(id) ? ('/art/cars-fx/' + id + '.webp?v=' + (imgVer || '1')) : image,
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
  car('m27', '兰博基尼 Urus', 6, 'B', 3000000),
  car('m25', '宾利飞驰', 6, 'S', 3800000),
  car('m28', '迈凯伦 720S', 6, 'A', 4600000),
  car('m29', '法拉利 Purosangue', 6, 'B', 5800000),
  car('m30', '劳斯莱斯库里南', 6, 'S', 7000000),
  car('m31', '兰博基尼 Revuelto', 6, 'A', 8500000),
  car('m15', '劳斯莱斯幻影', 6, 'B', 10000000),
  car('m32', '红旗国礼 L5', 7, 'S', 13000000),
  car('m33', '法拉利拉法', 7, 'A', 16500000),
  car('m34', '帕加尼风神', 7, 'B', 20000000),
  car('m35', '劳斯莱斯浮影', 7, 'S', 25000000),
  car('m36', '布加迪 Chiron', 7, 'A', 32000000)
];

export function buildSpecialModel(def: SpecialModelDef, effectivePrice: number) {
  const price = Math.max(BASE_PRICE_ANCHOR, effectivePrice || 1_280_000);
  const base = car(def.id, def.name, price >= 13_000_000 ? 7 : price >= 2_380_000 ? 6 : 5, def.style, price);
  return {
    ...base,
    purchasable: false,
    special: true,
    sellRefund: 0,
    skill: def.skill
  };
}

export const SPECIAL_MODELS = SPECIAL_MODEL_DEFS.map(def => buildSpecialModel(def, 1_280_000));
export const ALL_MODELS = [...MODELS, ...SPECIAL_MODELS];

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

const MODEL_BY_ID = new Map(MODELS.map(m => [m.id, m]));

export function modelOf(carObj: { modelId: string; effectivePrice?: number }) {
  const specialDef = specialDefById(carObj.modelId);
  if (specialDef) {
    return buildSpecialModel(specialDef, carObj.effectivePrice || 1_280_000);
  }
  return MODEL_BY_ID.get(carObj.modelId) || MODELS[0];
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
