export const VALET_HOURS = [4, 6, 8];
export const VALET_LIMIT = 2;

export function valetRemaining(player: { valetUsed: number; valetDay: string }, today: string) {
  return player.valetDay === today ? VALET_LIMIT - player.valetUsed : VALET_LIMIT;
}

export function valetFee(gross: number) {
  return Math.floor(gross * 12 / 100);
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
