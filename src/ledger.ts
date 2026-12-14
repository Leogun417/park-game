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
  CONE_UNLOCK: '拆除反光锥', POKEDEX_REWARD: '图鉴阶段奖励'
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

  const rows = entries.map(entry => {
    const positive = entry.amount > 0;
    const source = ledgerSource(entry, renderPlayer);
    return '<tr><td>' + formatTime(entry.createdAt) + '</td><td>' + esc(LEDGER_NAME[entry.type] || entry.type) +
      (source ? '<small class="ledger-source">' + source + '</small>' : '') + '</td>' +
      '<td class="ledger-amount ' + (positive ? 'is-in' : 'is-out') + '">' +
      '<span class="ledger-arrow" aria-hidden="true">' + (positive ? '↑' : '↓') + '</span>' +
      (positive ? '+' : '') + entry.amount.toLocaleString('zh-CN') + '</td></tr>';
  }).join('');

  return heading + '<div class="card scroll-list"><table><thead><tr><th>时间</th><th>类型</th><th>金额</th></tr></thead><tbody>' +
    rows + '</tbody></table></div>';
}
