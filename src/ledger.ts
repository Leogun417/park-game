import { escapeMarkup as esc } from './parking-scene.js';

export interface LedgerEntry {
  type: string;
  amount: number;
  createdAt: number;
  counterpartyNickname?: string | null;
}

type RenderPlayer = (playerId: string, username: string) => string;

const LEDGER_NAME: Record<string, string> = {
  REPORT_FAILURE: '举报失败罚款', REPORT_COMPENSATION: '举报失败补偿',
  VALET_FEE: '预约代驾费', PARK_INCOME: '停车收益', TICKET_FINE: '贴条罚金', REPORT_FINE: '举报罚金', REPORT_REWARD: '举报榜奖励',
  BUY_CAR: '买车', SELL_CAR: '二手卖车', ADMIN_ADJUST: '管理员调整', MIGRATION_REFUND: '版本升级原价退车',
  EXPAND_FLEET: '解锁出车名额', BUY_ITEM: '购买道具', ITEM_REFUND: '道具安抚金', BOUNTY_REWARD: '悬赏线人费',
  CONE_UNLOCK: '拆除反光锥', POKEDEX_REWARD: '图鉴阶段奖励', DISPATCH_REWARD: '副业派遣酬劳',
  EVENT_GIFT: '圣诞节日大礼包', SKILL_BONUS: '特殊车技能奖励', TEMP_ABANDON: '体验车折现回收',
  WELCOME_BONUS: '迎宾位停车奖励', WELCOME_FEE: '迎宾招财牌场地费',
  FRIENDLY_LOT_REWARD: '友善车场口碑补贴', FEED_REACTION: '动态互动彩蛋', PARTY_GIFT: '满院发糖烟花'
};

const LEDGER_ICON: Record<string, string> = {
  PARK_INCOME: '🅿️', TICKET_FINE: '🎫', REPORT_FINE: '📸', REPORT_REWARD: '🏅',
  REPORT_FAILURE: '😞', REPORT_COMPENSATION: '💝', VALET_FEE: '🛵', BUY_CAR: '🚗',
  SELL_CAR: '🏷️', ADMIN_ADJUST: '🛠️', MIGRATION_REFUND: '↩️', EXPAND_FLEET: '📈',
  BUY_ITEM: '🎒', ITEM_REFUND: '💝', BOUNTY_REWARD: '🤝', CONE_UNLOCK: '🚧',
  POKEDEX_REWARD: '📖', DISPATCH_REWARD: '💼', EVENT_GIFT: '🎅', SKILL_BONUS: '✨', TEMP_ABANDON: '💱',
  WELCOME_BONUS: '🏮', WELCOME_FEE: '🏮', FRIENDLY_LOT_REWARD: '🌟', FEED_REACTION: '🎉', PARTY_GIFT: '🧧'
};

function ledgerSource(entry: LedgerEntry, renderPlayer: RenderPlayer): string {
  const name = entry.counterpartyNickname;
  if (entry.type === 'PARK_INCOME') return name ? '来自「' + renderPlayer('', name) + '」的停车场' : '车场未记录';
  if (entry.type === 'TICKET_FINE') {
    if (entry.amount > 0) return name ? '来自「' + renderPlayer('', name) + '」的车辆' : '车主未记录';
    return name ? '由「' + renderPlayer('', name) + '」贴条' : '贴条人未记录';
  }
  if (entry.type === 'REPORT_FINE') return name ? '由「' + renderPlayer('', name) + '」举报' : '举报人未记录';
  return '';
}

export function renderLedgerEntries(
  entries: readonly LedgerEntry[],
  formatTime: (timestamp: number) => string,
  renderPlayer: RenderPlayer
): string {
  const heading = '<h2>金币流水 <span class="hint">最近 100 条</span></h2>';
  if (!entries.length) return heading + '<div class="empty-state">暂无流水</div>';

  const items = entries.map(entry => {
    const positive = entry.amount > 0;
    const source = ledgerSource(entry, renderPlayer);
    return '<div class="ledger-item ' + (positive ? 'is-in' : 'is-out') + '">' +
      '<span class="ledger-icon" aria-hidden="true">' + (LEDGER_ICON[entry.type] || '🪙') + '</span>' +
      '<div class="ledger-main"><b>' + esc(LEDGER_NAME[entry.type] || entry.type) + '</b>' +
      '<small>' + esc(formatTime(entry.createdAt)) + (source ? ' · ' + source : '') + '</small></div>' +
      '<span class="ledger-amount ' + (positive ? 'is-in' : 'is-out') + '">' +
      (positive ? '+' : '') + entry.amount.toLocaleString('zh-CN') + '</span></div>';
  }).join('');

  return heading + '<div class="ledger-list">' + items + '</div>';
}
