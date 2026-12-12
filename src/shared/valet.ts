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
