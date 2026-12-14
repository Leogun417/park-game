import { escapeMarkup as esc } from './parking-scene.js';

export interface ParkingHistoryEntry {
  visitorId: string;
  visitorUsername: string;
  modelName: string;
  slotIndex: number;
  leftAt: number;
  durationMin: number;
  earnedCoin: number;
  fineAmount: number;
  exitReason: string;
}

type RenderPlayer = (playerId: string, username: string) => string;

const EXIT_REASON_TEXT: Record<string, string> = {
  valet: '代驾回库',
  unpark: '主动开走',
  ticket: '被你贴条',
  report: '被路人举报',
  shield: '金牌逃生',
  admin: '系统清理'
};

function reasonBadge(entry: ParkingHistoryEntry): string {
  switch (entry.exitReason) {
    case 'ticket':
      return '<span class="badge parked">被贴 +' + entry.fineAmount.toLocaleString('zh-CN') + '</span>';
    case 'report':
      return '<span class="badge warn">被举报</span>';
    case 'shield':
      return '<span class="badge self">金牌逃生</span>';
    default:
      return '<span class="badge">' + esc(EXIT_REASON_TEXT[entry.exitReason] || entry.exitReason) + '</span>';
  }
}

export function renderHistoryItems(
  entries: readonly ParkingHistoryEntry[],
  limit: number,
  formatTime: (timestamp: number) => string,
  renderPlayer: RenderPlayer
): string {
  if (!entries.length) return '<p class="lot-empty">还没有外来车辆来访记录</p>';
  return entries.slice(0, limit).map(entry => {
    const dur = entry.durationMin >= 60
      ? Math.floor(entry.durationMin / 60) + ' 小时 ' + (entry.durationMin % 60 ? (entry.durationMin % 60) + ' 分' : '')
      : Math.max(1, entry.durationMin) + ' 分钟';
    return '<div class="history-item"><div class="history-head"><b>' + renderPlayer(entry.visitorId, entry.visitorUsername) +
      '</b>' + reasonBadge(entry) + '</div><p>' + esc(entry.modelName) + ' · ' + (entry.slotIndex + 1) + ' 号位 · 停了 ' + dur +
      (entry.earnedCoin ? ' · 赚走 ' + entry.earnedCoin.toLocaleString('zh-CN') : '') + '</p>' +
      '<small>' + formatTime(entry.leftAt) + '</small></div>';
  }).join('');
}

export function renderHistoryTable(
  entries: readonly ParkingHistoryEntry[],
  formatTime: (timestamp: number) => string,
  renderPlayer: RenderPlayer
): string {
  const heading = '<h2>停我家车位的历史记录 <span class="hint">最近 50 条外来车来访</span></h2>';
  if (!entries.length) return heading + '<div class="empty-state">还没有外来车辆来访记录</div>';

  const rows = entries.map(entry => {
    const dur = entry.durationMin >= 60
      ? Math.floor(entry.durationMin / 60) + 'h' + (entry.durationMin % 60 ? (entry.durationMin % 60) + 'm' : '')
      : Math.max(1, entry.durationMin) + 'm';
    return '<tr><td>' + formatTime(entry.leftAt) + '</td><td>' + renderPlayer(entry.visitorId, entry.visitorUsername) +
      '<small class="ledger-source">' + esc(entry.modelName) + ' · ' + (entry.slotIndex + 1) + ' 号位</small></td>' +
      '<td>' + dur + '<small class="ledger-source">赚走 ' + entry.earnedCoin.toLocaleString('zh-CN') + '</small></td>' +
      '<td>' + esc(EXIT_REASON_TEXT[entry.exitReason] || entry.exitReason) +
      (entry.fineAmount ? '<small class="ledger-source">罚金 ' + entry.fineAmount.toLocaleString('zh-CN') + '</small>' : '') + '</td></tr>';
  }).join('');

  return heading + '<div class="card scroll-list"><table><thead><tr><th>离场时间</th><th>访客与车辆</th><th>时长 / 赚走</th><th>离场方式</th></tr></thead><tbody>' +
    rows + '</tbody></table></div>';
}
