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

/** 访客卡片：留言面板的「来访记录」与流水页的「停我家记录」共用同一套卡片样式。 */
function visitCard(entry: ParkingHistoryEntry, formatTime: (timestamp: number) => string, renderPlayer: RenderPlayer): string {
  const dur = entry.durationMin >= 60
    ? Math.floor(entry.durationMin / 60) + ' 小时' + (entry.durationMin % 60 ? ' ' + (entry.durationMin % 60) + ' 分' : '')
    : Math.max(1, entry.durationMin) + ' 分钟';
  return '<div class="visit-item">' +
    '<div class="visit-head"><b>' + renderPlayer(entry.visitorId, entry.visitorUsername) + '</b>' + reasonBadge(entry) + '</div>' +
    '<div class="visit-line">' + esc(entry.modelName) + ' · ' + (entry.slotIndex + 1) + ' 号位 · 停了 ' + dur + '</div>' +
    '<div class="visit-meta"><small>' + esc(formatTime(entry.leftAt)) + '</small>' +
    '<span class="visit-earn">赚走 <b>' + entry.earnedCoin.toLocaleString('zh-CN') + '</b> 金币' +
    (entry.fineAmount && entry.exitReason !== 'ticket' ? ' · 罚金 <b>+' + entry.fineAmount.toLocaleString('zh-CN') + '</b>' : '') + '</span></div>' +
    '</div>';
}

export function renderHistoryItems(
  entries: readonly ParkingHistoryEntry[],
  limit: number,
  formatTime: (timestamp: number) => string,
  renderPlayer: RenderPlayer
): string {
  if (!entries.length) return '<p class="lot-empty">还没有外来车辆来访记录</p>';
  return '<div class="visit-list">' + entries.slice(0, limit).map(entry => visitCard(entry, formatTime, renderPlayer)).join('') + '</div>';
}

export function renderHistoryTable(
  entries: readonly ParkingHistoryEntry[],
  formatTime: (timestamp: number) => string,
  renderPlayer: RenderPlayer
): string {
  const heading = '<h2>停我家车位的历史记录 <span class="hint">最近 50 条外来车来访</span></h2>';
  if (!entries.length) return heading + '<div class="empty-state">还没有外来车辆来访记录</div>';
  return heading + '<div class="visit-list">' +
    entries.map(entry => visitCard(entry, formatTime, renderPlayer)).join('') + '</div>';
}
