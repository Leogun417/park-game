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
  VALET_FEE: '预约代驾费', PARK_INCOME: '停车收益', TICKET_FINE: '贴条罚金', REPORT_FINE: '被举报罚金', REPORT_REWARD: '举报赏金/分红',
  BUY_CAR: '买车', SELL_CAR: '二手卖车', ADMIN_ADJUST: '管理员调整', MIGRATION_REFUND: '版本升级原价退车',
  EXPAND_FLEET: '解锁出车名额', BUY_ITEM: '购买道具', ITEM_REFUND: '道具安抚金', BOUNTY_REWARD: '悬赏线人费',
  CONE_UNLOCK: '拆除反光锥', POKEDEX_REWARD: '图鉴阶段奖励', DISPATCH_REWARD: '副业派遣酬劳',
  EVENT_GIFT: '节日活动礼包', EVENT_VOUCHER_CASHOUT: '焕新券折现红包', SKILL_BONUS: '特殊车技能奖励', TEMP_ABANDON: '体验车折现回收',
  WELCOME_BONUS: '迎宾位停车奖励', WELCOME_FEE: '迎宾招财牌场地费',
  NIGHT_CRUISE_BONUS: '夜间巡航补贴',
  FRIENDLY_LOT_REWARD: '友善车场口碑补贴', FEED_REACTION: '动态互动彩蛋', PARTY_GIFT: '满院发糖烟花'
};

const LEDGER_ICON: Record<string, string> = {
  PARK_INCOME: '🅿️', TICKET_FINE: '🎫', REPORT_FINE: '📸', REPORT_REWARD: '🏅',
  REPORT_FAILURE: '😞', REPORT_COMPENSATION: '💝', VALET_FEE: '🛵', BUY_CAR: '🚗',
  SELL_CAR: '🏷️', ADMIN_ADJUST: '🛠️', MIGRATION_REFUND: '↩️', EXPAND_FLEET: '📈',
  BUY_ITEM: '🎒', ITEM_REFUND: '💝', BOUNTY_REWARD: '🤝', CONE_UNLOCK: '🚧',
  POKEDEX_REWARD: '📖', DISPATCH_REWARD: '💼', EVENT_GIFT: '🎁', EVENT_VOUCHER_CASHOUT: '🧧', SKILL_BONUS: '✨', TEMP_ABANDON: '💱',
  WELCOME_BONUS: '🏮', WELCOME_FEE: '🏮', NIGHT_CRUISE_BONUS: '🌙', FRIENDLY_LOT_REWARD: '🌟', FEED_REACTION: '🎉', PARTY_GIFT: '🧧'
};

function ledgerSource(entry: LedgerEntry, renderPlayer: RenderPlayer): string {
  const name = entry.counterpartyNickname;
  if (entry.type === 'PARK_INCOME' || entry.type === 'NIGHT_CRUISE_BONUS') return name ? '来自「' + renderPlayer('', name) + '」的停车场' : '车场未记录';
  if (entry.type === 'TICKET_FINE') {
    if (entry.amount > 0) return name ? '来自「' + renderPlayer('', name) + '」的车辆' : '车主未记录';
    return name ? '由「' + renderPlayer('', name) + '」贴条' : '贴条人未记录';
  }
  if (entry.type === 'REPORT_FINE') return name ? '由「' + renderPlayer('', name) + '」举报' : '举报人未记录';
  return '';
}

export type LedgerFilter = 'all' | 'in' | 'out';

export type LedgerPeriod = 'today' | 'yesterday' | 'week' | 'month' | 'year' | 'all' | 'custom';

export const LEDGER_PERIODS: readonly { id: LedgerPeriod; label: string }[] = [
  { id: 'today', label: '今日' }, { id: 'yesterday', label: '昨日' }, { id: 'week', label: '本周' },
  { id: 'month', label: '本月' }, { id: 'year', label: '本年' }, { id: 'all', label: '累计' }, { id: 'custom', label: '自定义' }
];

export function ledgerPeriodLabel(period: string): string {
  return LEDGER_PERIODS.find(p => p.id === period)?.label || '';
}

// 服务端聚合的盈亏摘要（type 不带名称/图标，渲染时查表补齐）
export interface LedgerSummaryTypeStat {
  type: string;
  total: number; // 带符号：收入为正、支出为负
  count: number;
}

// 资产涨跌：期末总资产 + 本时段变动。变动 = 净盈亏 回补 窗口内买车/扩执照（现金转资产），
// 扣除窗口前买入、窗口内卖掉的车按目录折价率反推的原价（真·资产缩水）
export interface LedgerAssetChange {
  change: number;
  endTotal: number;
}

export interface LedgerSummary {
  incomeTotal: number;
  incomeCount: number;
  expenseTotal: number;
  expenseCount: number;
  net: number;
  incomeTop: LedgerSummaryTypeStat[];
  expenseTop: LedgerSummaryTypeStat[];
  assetChange?: LedgerAssetChange | null; // 旧服务端不带此字段，渲染时判空
}

// 流水页数据视图：列表限量展示，summary 对全时间窗聚合（不受列表条数限制）
export interface LedgerView {
  list: readonly LedgerEntry[];
  summary: LedgerSummary | null;
  total: number;
  truncated: boolean;
}

export interface LedgerUiState {
  period: LedgerPeriod;
  filter: LedgerFilter;
  customStart: string; // YYYY-MM-DD（北京时间）
  customEnd: string;
}

// 自定义起止日（北京时间的日界）转毫秒窗：end 取结束日次日 00:00（开区间）
export function ledgerCustomWindowMs(startDay: string, endDay: string): { start: number; end: number } | null {
  const start = Date.parse(startDay + 'T00:00:00+08:00');
  const end = Date.parse(endDay + 'T00:00:00+08:00');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { start, end: end + 86400000 };
}

function statName(type: string, amount?: number): string {
  if (type === 'TICKET_FINE' && amount !== undefined) {
    return amount > 0 ? '贴条收入' : '被贴条罚金';
  }
  return LEDGER_NAME[type] || type;
}

function statIcon(type: string): string {
  return LEDGER_ICON[type] || '🪙';
}

function renderLedgerSummary(summary: LedgerSummary, periodLabel: string): string {
  const fmt = (n: number) => n.toLocaleString('zh-CN');
  const net = summary.net;
  const netCls = net > 0 ? 'is-in' : net < 0 ? 'is-out' : '';
  const netText = net > 0 ? '+' + fmt(net) : fmt(net);
  const breakRow = (stat: LedgerSummaryTypeStat) =>
    '<div class="ledger-break-row ' + (stat.total > 0 ? 'is-in' : 'is-out') + '">' +
    '<span>' + statIcon(stat.type) + ' ' + esc(statName(stat.type, stat.total)) + ' ×' + stat.count + '</span><b>' +
    (stat.total > 0 ? '+' : '') + fmt(stat.total) + '</b></div>';
  const breakCol = (label: string, stats: readonly LedgerSummaryTypeStat[]) =>
    '<div class="ledger-break-col"><small>' + label + '</small>' +
    (stats.length ? stats.map(breakRow).join('') : '<span class="ledger-break-empty">暂无</span>') +
    '</div>';
  const scopeHint = periodLabel === '累计' ? '按当前留存流水统计' : '仅统计「' + periodLabel + '」内流水（北京时间）';
  const ac = summary.assetChange;
  const assetLine = ac
    ? '<div class="ledger-summary-asset' + (ac.change > 0 ? ' is-in' : ac.change < 0 ? ' is-out' : '') + '">' +
      '<b>🏦 本时段资产' + (ac.change > 0 ? '上涨' : ac.change < 0 ? '下跌' : '持平') +
      ' <span>' + (ac.change > 0 ? '+' : '') + fmt(ac.change) + '</span></b>' +
      '<small>期末总资产 ' + fmt(ac.endTotal) + ' · 买车/扩执照算转资产不算跌，卖车按目录折价计损失</small></div>'
    : '';
  return '<div class="ledger-summary">' +
    '<div class="ledger-summary-head"><b>📊 盈亏分析<span class="ledger-summary-scope"> · ' + esc(periodLabel) + '</span></b>' +
    '<span class="hint">' + esc(scopeHint) + '</span></div>' +
    '<div class="ledger-summary-tiles">' +
    '<div class="ledger-tile is-in"><small>收入 ' + summary.incomeCount + ' 笔</small><b>+' + fmt(summary.incomeTotal) + '</b></div>' +
    '<div class="ledger-tile is-out"><small>支出 ' + summary.expenseCount + ' 笔</small><b>' + fmt(summary.expenseTotal) + '</b></div>' +
    '<div class="ledger-tile ' + netCls + '"><small>净盈亏</small><b>' + netText + '</b></div>' +
    '</div>' +
    '<div class="ledger-summary-breakdown">' +
    breakCol('收入大头', summary.incomeTop) +
    breakCol('支出大头', summary.expenseTop) +
    '</div>' + assetLine + '</div>';
}

function renderLedgerPeriods(period: LedgerPeriod): string {
  const chip = (p: { id: LedgerPeriod; label: string }) =>
    '<button type="button" class="lot-link" data-ledger-period="' + p.id + '" aria-pressed="' +
    String(period === p.id) + '">' + p.label + '</button>';
  return '<div class="ledger-periods" role="group" aria-label="统计时段">' +
    LEDGER_PERIODS.map(chip).join('') + '</div>';
}

function renderLedgerCustomRow(ui: LedgerUiState): string {
  return '<div class="ledger-custom-row">' +
    '<span>起</span><input type="date" data-ledger-from value="' + esc(ui.customStart) + '">' +
    '<span>止</span><input type="date" data-ledger-to value="' + esc(ui.customEnd) + '">' +
    '<button type="button" class="lot-link" data-ledger-custom>查询</button></div>';
}

function renderLedgerFilters(filter: LedgerFilter, incomeCount: number, expenseCount: number): string {
  const chip = (value: LedgerFilter, label: string, count?: number) =>
    '<button type="button" class="lot-link" data-ledger-filter="' + value + '" aria-pressed="' +
    String(filter === value) + '">' + label + (count === undefined ? '' : ' (' + count + ')') + '</button>';
  return '<div class="ledger-filters" role="group" aria-label="收支筛选">' +
    chip('all', '全部') + chip('in', '只看收入', incomeCount) + chip('out', '只看支出', expenseCount) +
    '</div>';
}

export function renderLedgerEntries(
  view: LedgerView,
  ui: LedgerUiState,
  formatTime: (timestamp: number) => string,
  renderPlayer: RenderPlayer
): string {
  const periodLabel = ledgerPeriodLabel(ui.period);
  const heading = '<h2>金币流水 <span class="hint">' + esc(periodLabel) +
    (view.total ? ' · 共 ' + view.total.toLocaleString('zh-CN') + ' 条' : '') + '</span></h2>';

  let html = heading + renderLedgerPeriods(ui.period);
  if (ui.period === 'custom') html += renderLedgerCustomRow(ui);
  if (view.truncated) {
    html += '<p class="sub">该时段共 ' + view.total.toLocaleString('zh-CN') +
      ' 条，列表仅显示最新 ' + view.list.length + ' 条；盈亏分析仍按全时段统计。</p>';
  }
  if (view.summary) html += renderLedgerSummary(view.summary, periodLabel);

  const incomeCount = view.summary ? view.summary.incomeCount : view.list.filter(e => e.amount > 0).length;
  const expenseCount = view.summary ? view.summary.expenseCount : view.list.filter(e => e.amount < 0).length;
  html += renderLedgerFilters(ui.filter, incomeCount, expenseCount);

  const shown = ui.filter === 'in' ? view.list.filter(e => e.amount > 0)
    : ui.filter === 'out' ? view.list.filter(e => e.amount < 0)
      : view.list;

  const items = shown.map(entry => {
    const positive = entry.amount > 0;
    const source = ledgerSource(entry, renderPlayer);
    return '<div class="ledger-item ' + (positive ? 'is-in' : 'is-out') + '">' +
      '<span class="ledger-icon" aria-hidden="true">' + (LEDGER_ICON[entry.type] || '🪙') + '</span>' +
      '<div class="ledger-main"><b>' + esc(statName(entry.type, entry.amount)) + '</b>' +
      '<small>' + esc(formatTime(entry.createdAt)) + (source ? ' · ' + source : '') + '</small></div>' +
      '<span class="ledger-amount ' + (positive ? 'is-in' : 'is-out') + '">' +
      (positive ? '+' : '') + entry.amount.toLocaleString('zh-CN') + '</span></div>';
  }).join('');

  if (items) html += '<div class="ledger-list">' + items + '</div>';
  else if (view.summary && ui.filter !== 'all') html += '<div class="empty-state">' +
    (ui.filter === 'in' ? '该时段没有收入流水' : '该时段没有支出流水') + '</div>';
  else html += '<div class="empty-state">该时段暂无流水</div>';

  return html;
}
