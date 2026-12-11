export const BASE_RATE = 20;
export const BASE_PRICE_ANCHOR = 32800;
export const BASE_INC8H_ANCHOR = 16000;
export const INCOME_ALPHA = 0.40;
export const SLOT_PER_PLAYER = 3;
export const MAX_PER_MODEL = 2;
export const MAX_ACTIVE_CARS_LIMIT = 4;
export const FLEET_EXPANSIONS: Readonly<Record<number, { next: number; price: number }>> = {
  2: { next: 3, price: 120000 },
  3: { next: 4, price: 450000 }
};
export const SLOT3_PRICE = FLEET_EXPANSIONS[2].price;
export const TOKEN_TTL = 30 * 24 * 3600 * 1000;
export const PARK_COOLDOWN = 60 * 1000;
export const EXIT_LOT_COOLDOWN_MS = 5 * 60 * 1000;
export const PARK_NAME_COOLDOWN = 5 * 1000;
export const TICKET_COOLDOWN = 2 * 60 * 1000;
export const LEDGER_MAX_ROWS = 5000;
export const MESSAGES_MAX_ROWS = 500;
export const FEED_MAX_ROWS = 200;
export const HISTORY_MAX_ROWS = 2000;
export const REPORT_MIN_PARKED = 3 * 60 * 60 * 1000;   // 停满 3 小时可被举报
export const REPORT_BIG_FISH_MS = 6 * 60 * 60 * 1000;  // 停满 6 小时为大肥鱼（全额罚金）
export const REPORT_EARLY_FINE_RATE = 0.85;            // 3h–6h 路人举报按 85% 罚金折算
export const REPORT_STREAK_MILESTONE = 5;              // 每日满 5 次举报触发社区秩序五杀播报（不设次数上限）
export const REPORT_POOL_RETURN_RATE = 0.70;           // 昨日充公总额 70% 回流发奖，30% 永久销毁
export const REPORT_POOL_FLOOR = 10000;                // 昨日有举报但充公极低时的保底荣誉奖池
export const SELL_REFUND_RATE = 0.6;
export const BIG_FINE_FEED_THRESHOLD = 5000;
export const HOTSPOT_COUNT = 2;
export const HOTSPOT_REFRESH_HOUR = 8;
export const WEEKLY_REPORT_PIN_MS = 48 * 3600 * 1000;

export const INSURE_MAX_AGE_MS = 60 * 60 * 1000;
export const SHIELD_MAX_AGE_MS = 30 * 60 * 1000;
export const SHIELD_PAIR_CD_MS = 48 * 60 * 60 * 1000;
export const BOUNTY_MIN_PARKED_MS = 5 * 60 * 60 * 1000;
export const CONE_DURATION_MS = 2 * 60 * 60 * 1000;
export const CONE_FREE_KICK_MS = 60 * 60 * 1000;
export const CONE_HOST_CD_MS = 24 * 60 * 60 * 1000;
