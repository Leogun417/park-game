export const VALET_HOURS = [2, 3, 4, 5, 6, 7, 8];
export const VALET_LIMIT = 2;
export const VALET_MODES = ['relocate', 'return'] as const;
export type ValetMode = (typeof VALET_MODES)[number];
export const VALET_RETURN_FEE_RATE = 8;
export const VALET_RELOCATE_FEE_RATE = 12;

export function valetRemaining(player: { valetUsed: number; valetDay: string }, today: string) {
  return player.valetDay === today ? VALET_LIMIT - player.valetUsed : VALET_LIMIT;
}

export function valetFee(gross: number, mode: ValetMode = 'return', discountPct = 0) {
  const baseRate = mode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE;
  const effectiveRate = discountPct > 0 ? Math.max(0, Math.round(baseRate * (100 - discountPct) / 100)) : baseRate;
  return Math.floor(gross * effectiveRate / 100);
}

export function valetTime(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  });
}

/** 列表里用的短时间：当天只显示时刻，跨天补月/日，避免窄屏被截断。 */
export function valetClock(timestamp: number, now = Date.now()) {
  const [date, clock] = valetTime(timestamp).split(' ');
  const [today] = valetTime(now).split(' ');
  return date === today ? clock : date + ' ' + clock;
}
