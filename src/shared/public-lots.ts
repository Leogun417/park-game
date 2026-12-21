/**
 * 动态公共车场（市政公共车场）供需规划与常量定义。
 *
 * 全局经济目标：
 * 1. 绝不破坏玩家车场核心循环：玩家普通位 1.0× / 旺位 1.15× / 黄金商圈 1.25×，
 *    公共车位统一 0.75× 且无旺位、无商圈，收益显著低于玩家车位；
 * 2. 防“无风险提款机”：公共车位虽无车位主贴条，但全位视作公开露天区域（无低调位 +1h 延迟），
 *    停满 3h（稳健 4h）即进入全服路人举报雷达，持续为社区分红奖池供水；
 * 3. 动态弹性伸缩 + 滞回防抖：
 *    - 玩家车位宽裕时自动保持 0 个公共车场，不稀释社交；
 *    - 活跃玩家因车队扩编或部分好友封存导致供不应求时，自动按需补齐；
 *    - 收缩时绝不驱逐在停车辆，先标记 draining 禁止新停，等最后一辆车离开后自动关闭。
 */

export const PUBLIC_LOT_ID_PREFIX = 'public_lot_';
export const PUBLIC_LOT_SLOTS_PER_LOT = 3;
export const PUBLIC_LOT_MAX_COUNT = 8;
export const PUBLIC_LOT_STATUS_OPEN = 'public';
export const PUBLIC_LOT_STATUS_DRAINING = 'public_draining';
export const PUBLIC_LOT_STATUS_CLOSED = 'public_closed';

/** 有效需求融合系数：平时以 85% 理论出车上限托底，高峰期随实际在停车辆上浮 */
export const PUBLIC_LOT_DEMAND_FLOOR_RATIO = 0.85;
/** 目标总容量 = ceil(有效需求 * 1.15) + 1（留出适度周转缓冲，不太空也不死锁） */
export const PUBLIC_LOT_BUFFER_RATIO = 1.15;
export const PUBLIC_LOT_BASE_HEADROOM = 1;
/** 紧急低空位兜底阈值：全服可用空位低于 2 个时强制补 1 个公共车场 */
export const PUBLIC_LOT_MIN_VACANCY = 2;
/** 缩容滞回余量：撤掉 1 个公共车场后总容量仍需超出目标至少 2 个车位，避免边界抖动 */
export const PUBLIC_LOT_SHRINK_HYSTERESIS = 2;
export const PUBLIC_LOT_SHRINK_MIN_VACANCY = 4;

export function isPublicLotId(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith(PUBLIC_LOT_ID_PREFIX));
}

export function isPublicLotStatus(status: string | null | undefined): boolean {
  return status === PUBLIC_LOT_STATUS_OPEN
    || status === PUBLIC_LOT_STATUS_DRAINING
    || status === PUBLIC_LOT_STATUS_CLOSED;
}

export function publicLotIdForIndex(index: number): string {
  return PUBLIC_LOT_ID_PREFIX + index;
}

export function publicLotNameForIndex(index: number): string {
  return '市政公共车场 ' + index + ' 号';
}

export interface PublicLotDemandMetrics {
  /** 当前活跃真实玩家人数（status = 'active'） */
  activePlayers: number;
  /** 活跃玩家提供的总车位数（通常 = activePlayers * 3） */
  playerSlots: number;
  /** 活跃玩家的理论同时出车上限总和 sum(min(ownedCars, maxActiveCars)) */
  maxDemandCars: number;
  /** 当前实际停在任意车位上的活跃玩家车辆数 */
  parkedCars: number;
  /** 当前开放中（玩家 + 开放中公共车场）的可用空位数（不含被施工锁锁定的车位） */
  openVacantSlots: number;
  /** 当前处于开放状态（status = 'public'）的公共车场数量 */
  currentOpenLots: number;
}

export interface PublicLotPlan {
  /** 本次建议开放的公共车场数量（0..PUBLIC_LOT_MAX_COUNT） */
  targetOpenLots: number;
  /** 本次融合后的有效出车需求 */
  effectiveDemand: number;
  /** 目标全服总车位容量 */
  targetTotalSlots: number;
  /** 相比玩家车位的结构性缺口（可为负） */
  slotGap: number;
  /** 本次决策原因 */
  reason: 'no_friends' | 'emergency_vacancy' | 'expand' | 'shrink' | 'steady';
}

/**
 * 纯函数：根据当前全服供需指标，计算目标开放的公共车场数（含滞回防抖）。
 */
export function planPublicLotCount(metrics: PublicLotDemandMetrics): PublicLotPlan {
  const activePlayers = Math.max(0, Math.floor(metrics.activePlayers));
  const playerSlots = Math.max(0, Math.floor(metrics.playerSlots));
  const maxDemandCars = Math.max(0, Math.floor(metrics.maxDemandCars));
  const parkedCars = Math.max(0, Math.floor(metrics.parkedCars));
  const openVacantSlots = Math.max(0, Math.floor(metrics.openVacantSlots));
  const currentOpenLots = Math.max(0, Math.min(PUBLIC_LOT_MAX_COUNT, Math.floor(metrics.currentOpenLots)));

  // 少于 2 名活跃玩家时不存在朋友局供需竞争，不主动开启公共车场
  if (activePlayers < 2 || maxDemandCars <= 0) {
    return {
      targetOpenLots: 0,
      effectiveDemand: parkedCars,
      targetTotalSlots: 0,
      slotGap: -playerSlots,
      reason: 'no_friends'
    };
  }

  const effectiveDemand = Math.max(parkedCars, Math.ceil(maxDemandCars * PUBLIC_LOT_DEMAND_FLOOR_RATIO));
  const targetTotalSlots = Math.ceil(effectiveDemand * PUBLIC_LOT_BUFFER_RATIO) + PUBLIC_LOT_BASE_HEADROOM;
  const slotGap = targetTotalSlots - playerSlots;
  const rawLots = slotGap > 0
    ? Math.min(PUBLIC_LOT_MAX_COUNT, Math.ceil(slotGap / PUBLIC_LOT_SLOTS_PER_LOT))
    : 0;

  // 1) 结构性扩容
  if (rawLots > currentOpenLots) {
    return {
      targetOpenLots: rawLots,
      effectiveDemand,
      targetTotalSlots,
      slotGap,
      reason: 'expand'
    };
  }

  // 2) 应急低空位兜底（防全员满载或施工锁导致全服 0~1 空位死锁）
  if (openVacantSlots < PUBLIC_LOT_MIN_VACANCY && currentOpenLots < PUBLIC_LOT_MAX_COUNT) {
    return {
      targetOpenLots: Math.min(PUBLIC_LOT_MAX_COUNT, currentOpenLots + 1),
      effectiveDemand,
      targetTotalSlots,
      slotGap,
      reason: 'emergency_vacancy'
    };
  }

  // 3) 滞回收缩：逐个确认撤掉 1 个车场后容量与空位都仍宽裕，避免边界反复闪烁
  if (rawLots < currentOpenLots) {
    let nextLots = currentOpenLots;
    let simVacant = openVacantSlots;
    while (nextLots > rawLots) {
      const slotsAfterShrink = playerSlots + (nextLots - 1) * PUBLIC_LOT_SLOTS_PER_LOT;
      const vacantAfterShrink = simVacant - PUBLIC_LOT_SLOTS_PER_LOT;
      if (slotsAfterShrink >= targetTotalSlots + PUBLIC_LOT_SHRINK_HYSTERESIS
        && vacantAfterShrink >= PUBLIC_LOT_SHRINK_MIN_VACANCY) {
        nextLots -= 1;
        simVacant = vacantAfterShrink;
      } else {
        break;
      }
    }
    if (nextLots < currentOpenLots) {
      return {
        targetOpenLots: nextLots,
        effectiveDemand,
        targetTotalSlots,
        slotGap,
        reason: 'shrink'
      };
    }
  }

  return {
    targetOpenLots: currentOpenLots,
    effectiveDemand,
    targetTotalSlots,
    slotGap,
    reason: 'steady'
  };
}
