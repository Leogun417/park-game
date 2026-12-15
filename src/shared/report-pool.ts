// 举报分红单人封顶比例（50%），超出部分结转至次日奖池。
export const REPORT_POOL_MAX_SHARE = 0.50;
// 贡献权重凹化指数（0.7），温和压缩前后排差距并保持单调递增。
export const REPORT_POOL_WEIGHT_EXP = 0.7;

export function poolWeight(credit: number) {
  if (credit <= 0) return 0;
  return Math.pow(credit, REPORT_POOL_WEIGHT_EXP);
}

// 先合并基数再折算金币，避免 0.7 浮点乘法在整十边界少算一枚。
export function poolCoins(basis: number) {
  return Math.floor(basis * 7 / 10);
}

export function poolShare(amount: number, credit: number, totalCredit: number) {
  if (credit <= 0 || totalCredit <= 0) return 0;
  return Number(BigInt(amount) * BigInt(credit) / BigInt(totalCredit));
}

export function poolConcaveShare(amount: number, weight: number, totalWeight: number, maxShare = REPORT_POOL_MAX_SHARE) {
  if (amount <= 0 || weight <= 0 || totalWeight <= 0) return 0;
  const raw = Math.floor(amount * (weight / totalWeight));
  const cap = Math.floor(amount * maxShare);
  return Math.min(raw, cap);
}

export function reportPoolBasis(fine: number, instantReward: number) {
  return Math.floor(Math.max(0, poolCoins(fine) - instantReward) * 10 / 7);
}
