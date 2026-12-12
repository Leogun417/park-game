// 先合并基数再折算金币，避免 0.7 浮点乘法在整十边界少算一枚。
export function poolCoins(basis: number) {
  return Math.floor(basis * 7 / 10);
}

export function poolShare(amount: number, credit: number, totalCredit: number) {
  if (credit <= 0 || totalCredit <= 0) return 0;
  return Number(BigInt(amount) * BigInt(credit) / BigInt(totalCredit));
}

export function reportPoolBasis(fine: number, instantReward: number) {
  return Math.floor(Math.max(0, poolCoins(fine) - instantReward) * 10 / 7);
}
