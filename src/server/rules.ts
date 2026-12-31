import {
  BOUNTY_INFORMANT_RATE, BOUNTY_MIN_MINUTES, MINUTE_MS, REPORT_COOLDOWN_MINUTES,
  REPORT_COFFEE_BONUS_RATE, REPORT_COFFEE_MAX_SUCCESS_RATE,
  REPORT_EARLY_MIN_RATE, REPORT_FAIL_COOLDOWN_MINUTES, REPORT_FULL_FINE_MINUTES, REPORT_MIN_MINUTES
} from '../shared/economy';

export { REPORT_COFFEE_BONUS_RATE, REPORT_COFFEE_MAX_SUCCESS_RATE };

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
export const FEED_MAX_ROWS = 1000;
export const HISTORY_MAX_ROWS = 2000;
// 举报门槛以「均衡车 · 旺位」为基准，稳健 +1h、低调位 +1h、激进大肥鱼 +1h，见 economy.ts reportThresholds()。
export const REPORT_MIN_PARKED = REPORT_MIN_MINUTES * MINUTE_MS;           // 基准 3 小时可被举报
export const REPORT_BIG_FISH_MS = REPORT_FULL_FINE_MINUTES * MINUTE_MS;    // 基准 6 小时为大肥鱼（全额罚金 + 养鱼贡献加成）
export const REPORT_EARLY_FINE_RATE = REPORT_EARLY_MIN_RATE;               // 早举报罚金折算 45% 起步，线性升至 100%
export const REPORT_COOLDOWN_MS = REPORT_COOLDOWN_MINUTES * MINUTE_MS;     // 免费举报成功冷却 30 分钟
export const REPORT_FAIL_COOLDOWN_MS = REPORT_FAIL_COOLDOWN_MINUTES * MINUTE_MS; // 普通失败冷却 25 分钟
export const REPORT_STREAK_MILESTONE = 5;              // 每日满 5 次举报触发社区秩序五杀播报（不设次数上限）
export const REPORT_POOL_FLOOR = 3000;                 // 昨日有举报但入池极低时的保底荣誉奖池
export const SELL_REFUND_RATE = 0.6;
export const BIG_FINE_FEED_THRESHOLD = 5000;
export const HOTSPOT_COUNT = 2;
export const HOTSPOT_REFRESH_HOUR = 8;
export const WEEKLY_REPORT_PIN_MS = 48 * 3600 * 1000;

export const INSURE_MAX_AGE_MS = 60 * 60 * 1000;
export const SHIELD_MAX_AGE_MS = 60 * 60 * 1000;
export const SHIELD_PAIR_CD_MS = 48 * 60 * 60 * 1000;
export const SHIELD_SAFE_REFUND_RATE = 0.25;
export const BOUNTY_MIN_PARKED_MS = BOUNTY_MIN_MINUTES * MINUTE_MS;        // 随手拍加急单停满 3 小时可用
export const BOUNTY_INFORMANT_SHARE = BOUNTY_INFORMANT_RATE;               // 大肥鱼随手拍现场拿 50% 线人费（封顶 3× 购价）；早举报为 35%（封顶 1.2× 购价）
export const CONE_DURATION_MS = 6 * 60 * 60 * 1000;
export const CONE_FREE_KICK_MS = 60 * 60 * 1000;
export const CONE_HOST_CD_MS = 24 * 60 * 60 * 1000;
export const CONE_MIN_PARK_MINUTES = 60;
export const CONE_VISITOR_BONUS_PCT = 10;
export const CONE_HOST_REWARD_MULT = 0.06;

export const ESCORT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ESCORT_MIN_REPORTS = 3;
export const ESCORT_MIN_DISTINCT_REPORTERS = 2;
export const ESCORT_MIN_FINE_MULT = 0.40;
export const ESCORT_DURATION_MS = 24 * 60 * 60 * 1000;
export const ESCORT_COOLDOWN_MS = 48 * 60 * 60 * 1000;
export const VALET_VOUCHER_TTL_MS = 48 * 60 * 60 * 1000;

export const FRIENDLY_MIN_VISITORS = 3;
export const FRIENDLY_MAX_VISITORS = 4;
export const FRIENDLY_MIN_DURATION_MIN = 60;
export const FRIENDLY_REWARD_PER_VISITOR_MULT = 0.015;
export const FRIENDLY_BADGE_TTL_MS = 24 * 60 * 60 * 1000;

export const REACTION_DAILY_ACTOR_LIMIT = 5;
export const REACTION_DAILY_TARGET_LIMIT = 5;
export const REACTION_REWARD_MIN = 200;
export const REACTION_REWARD_MULT = 0.005;

export const INACTIVE_ARCHIVE_MS = 24 * 60 * 60 * 1000; // 超过 1 天无任何动作自动封存

export const DRIFT_CHARM_MAX_AGE_MS = 60 * 60 * 1000;
export const DRIFT_CHARM_IMMUNE_MINUTES = 30;
export const REPORT_COFFEE_TTL_MS = 24 * 60 * 60 * 1000;
export const PARTY_GIFT_MIN_PARK_MINUTES = 15;
export const PARTY_GIFT_RATE = 0.03;
export const PARTY_GIFT_MIN_COINS = 500;
export const PARTY_GIFT_DAILY_RECV_LIMIT = 2;
export const DISPATCH_LUCK_BONUS_BPS = 500; // 5% 绝对值（仅加在特殊车/限定道具区间）
