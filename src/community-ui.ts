import { $ } from './ui-dom.js';
import { escapeMarkup as esc } from './parking-scene.js';
import { renderHistoryTable } from './parking-history.js';
import { renderLedgerEntries } from './ledger.js';
import type { ApiResponses } from './game-api.js';
import type { UiServices } from './ui-services.js';

export function createCommunityUi({
  fmt, isActiveOther, nickAction, state, onOpenHistory
}: Pick<UiServices,
  'fmt' | 'isActiveOther' | 'nickAction' | 'state'
> & { onOpenHistory?: () => void }) {
  function renderFeed() {
    const rivalEl = $('#rival-banner');
    if (rivalEl) {
      if (state.topRival) {
        rivalEl.innerHTML = '<span>⚔️ 头号宿敌：<b>' + esc(state.topRival.username) + '</b>（贴你 ' + state.topRival.count + ' 次 / -' +
          state.topRival.totalFine.toLocaleString('zh-CN') + '）</span>' +
          '<button type="button" class="nick-link" data-visit-player="' + esc(state.topRival.id) + '">去报仇 ↗</button>';
        rivalEl.classList.remove('hidden');
      } else {
        rivalEl.innerHTML = '';
        rivalEl.classList.add('hidden');
      }
    }
    const box = $('#home-feed');
    if (!box) return;
    if (!state.feed.length) {
      box.innerHTML = '<p class="lot-empty">暂无社区动态</p>';
      return;
    }
    const FEED_ICON: Record<string, string> = {
      WEEKLY_REPORT: '📰', REVENGE_TICKET: '⚔️', BIG_TICKET: '🎫', BIG_REPORT: '📸',
      REPORT_DRIFT: '🌀', REPORT_FAIL: '😅', REPORT_STREAK: '🏅', VALET_RETURN: '🛵',
      CONE_LOCK: '🚧', BUY_CAR: '🚗', SELL_CAR: '🏷️', EXPAND_FLEET: '📈', POKEDEX_MILESTONE: '📖'
    };
    box.innerHTML = state.feed.slice(0, 8).map(item => {
      const links = [];
      if (isActiveOther(item.actorId)) {
        links.push('<button type="button" class="nick-link" data-visit-player="' + esc(item.actorId) + '">拜访 ' +
          esc(item.actorNickname) + '</button>');
      }
      if (isActiveOther(item.targetId) && item.targetId !== item.actorId && item.targetNickname) {
        links.push('<button type="button" class="nick-link" data-visit-player="' + esc(item.targetId) + '">去 ' +
          esc(item.targetNickname) + ' 车场</button>');
      }
      const meId = state.me?.id;
      const cls = 'feed-item' + (item.pinned ? ' is-pinned' : '') +
        (item.type === 'REVENGE_TICKET' ? ' is-revenge' : '') +
        (meId && (item.actorId === meId || item.targetId === meId) ? ' is-mine' : '');
      const pinBadge = item.pinned ? '<span class="feed-pin-tag">📌 置顶</span>' : '';
      return '<div class="' + cls + '">' +
        '<span class="feed-icon" aria-hidden="true">' + (FEED_ICON[item.type] || '💬') + '</span>' +
        '<div class="feed-main"><p>' + pinBadge + esc(item.text) + '</p>' +
        '<div class="feed-meta"><small>' + fmt(item.createdAt) + '</small>' +
        (links.length ? '<span class="feed-links">' + links.join(' · ') + '</span>' : '') +
        '</div></div></div>';
    }).join('');
  }

  function renderRank() {
    if (!state.rank || !state.rank.cash) return $('#tab-rank').innerHTML = '<h2>排行榜</h2><div class="empty-state">还没有玩家</div>';
    const fmtNum = (n = 0) => n.toLocaleString('zh-CN');
    const tabsHtml = '<div class="sub-tabs" role="tablist" aria-label="排行榜切换">' + [
      { id: 'asset', label: '总资产' },
      { id: 'cash', label: '现金' },
      { id: 'todayReports', label: '今日举报' },
      { id: 'reports', label: '昨日举报' },
      { id: 'victims', label: '今日受罚' }
    ].map(t => '<button type="button" class="sub-tab' + (state.rankTab === t.id ? ' active' : '') +
      '" data-rank-tab="' + t.id + '" role="tab" aria-selected="' + String(state.rankTab === t.id) + '">' + t.label + '</button>').join('') + '</div>';

    const MEDALS = ['\u{1F947}', '\u{1F948}', '\u{1F949}'];
    const rankItem = <T extends { rank: number; id: string; username?: string; nickname?: string | null }>(r: T, main: string, value: string) => {
      const isSelf = r.id === state.me?.id;
      return '<li class="rank-item' + (r.rank <= 3 ? ' is-top' : '') + (isSelf ? ' is-self' : '') + '">' +
        '<span class="rank-medal" aria-hidden="true">' + (r.rank <= 3 ? MEDALS[r.rank - 1] : r.rank) + '</span>' +
        '<div class="rank-main">' + nickAction(r.id, r.username || r.nickname || null) +
        (isSelf ? ' <span class="badge self">我</span>' : '') + main + '</div>' +
        '<span class="rank-value">' + value + '</span></li>';
    };
    const board = (title: string, list: ApiResponses['/api/leaderboard']['asset'], valueKey: 'asset' | 'coins') => {
      const items = list.map(r => rankItem(r,
        '<small>最好的车 · ' + esc(r.bestModel || '—') + '</small>', fmtNum(r[valueKey]))).join('');
      return '<h2>' + title + '</h2><ol class="rank-list">' + items + '</ol>';
    };

    let bodyHtml = '';
    if (state.rankTab === 'asset') {
      bodyHtml = board('总资产排行榜', state.rank.asset, 'asset');
    } else if (state.rankTab === 'cash') {
      bodyHtml = board('现金排行榜', state.rank.cash, 'coins');
    } else if (state.rankTab === 'victims') {
      const victims = Array.isArray(state.rank.victims) ? state.rank.victims : null;
      if (!victims) {
        // 旧版服务端不带 victims 字段（更新未重启/未部署时），别误显「无人受罚」
        bodyHtml = '<h2>今日受罚排行榜 · 最惨车主</h2><div class="empty-state">服务端版本较旧，暂无受罚榜数据；重启服务端后即可查看。</div>';
      } else {
        const items = victims.map(r => rankItem(r,
          '<small>被贴 ' + r.tickets + ' 次 · 被举报 ' + r.reportCount + ' 次</small>',
          fmtNum(r.totalFine))).join('');
        bodyHtml = '<h2>今日受罚排行榜 · 最惨车主</h2><ol class="rank-list">' + items + '</ol>' +
          (victims.length ? '' : '<div class="empty-state">今天还没人吃过罚单，和谐小区</div>');
      }
    } else {
      const today = state.rankTab === 'todayReports';
      const reps = today ? state.rank.todayReports : state.rank.reports;
      const pool = today ? state.rank.todayPoolSummary : state.rank.yesterdayPoolSummary;
      const mine = reps.find(r => r.id === state.me?.id);
      const rewardLabel = today ? '预计分红' : '实发分红';
      bodyHtml = '<h2>' + (today ? '今日举报榜 · 奖池预告' : '昨日举报奖') + '</h2><div class="card">';
      if (pool) {
        bodyHtml += '<div class="rank-pool"><p>昨天攒下 ' + fmtNum(pool.opening) + ' · 今天新进 <b>' + fmtNum(pool.added) +
          '</b> · 今天加发 ' + fmtNum(pool.released) + ' · 保底补足 ' + fmtNum(pool.subsidy) + '</p>' +
          '<p>' + (today ? '现在池子里 ' + fmtNum(state.rank.todayPool) + ' · 预计发出 ' : '合计实发 ') +
          fmtNum(pool.paid) + ' · 留给明天 ' + fmtNum(pool.closing) + '</p>' +
          '<p>我的分红贡献 <b>' + fmtNum(mine?.totalCredit) + '</b> · ' + rewardLabel +
          ' <b>' + fmtNum(mine?.reward) + '</b> 金币</p></div>';
      } else {
        bodyHtml += '<div class="rank-pool"><p>我的分红贡献 <b>' + fmtNum(mine?.totalCredit) + '</b> · ' + rewardLabel +
          ' <b>' + fmtNum(mine?.reward) + '</b> 金币</p></div>';
      }
      if (!reps.length) {
        bodyHtml += '<div class="empty-state">' + (today ? '今日' : '昨日') + '暂无成功举报</div>';
      } else {
        bodyHtml += '<ol class="rank-list">' + reps.map(r => rankItem(r,
          '<small>贡献 ' + fmtNum(r.totalCredit) + ' · ' + r.reports + ' 次</small>', fmtNum(r.reward))).join('') + '</ol>';
      }
      bodyHtml += '</div>';
    }
    const note = state.rankTab === 'todayReports' || state.rankTab === 'reports'
      ? '<p class="sub">每天 00:00（北京时间）结算，只有大肥鱼成功举报计入贡献。当日无人贡献则全额结转；有人贡献时等额释放昨日结转，合计不足 <b>3,000</b> 补足，按贡献温和分配且单人封顶 <b>50%</b>，超出与零头结转至明日。预告随当天举报实时变化。</p>'
      : state.rankTab === 'victims'
        ? '<p class="sub">只统计北京时间今天 00:00 以来的罚单（被好友贴条 + 被路人举报，含随手拍加急单），每天 00:00 清零重算。少贴别人、停车别太嚣张，就能远离这份榜单。</p>'
        : '<p class="sub">总资产 = 现金 + 全部车辆估值 + 同时出车名额执照（第3辆12万 / 第4辆45万）。</p>';
    // 页签栏放固定区，榜单与说明放滚动区：面板内只有列表滚动（样式见 style.css 页签面板滚动收敛）
    $('#tab-rank').innerHTML = '<div class="sheet-fixed">' + tabsHtml + '</div>' +
      '<div class="sheet-scroll">' + bodyHtml + note + '</div>';
  }

  function renderLedger() {
    const tabsHtml = '<div class="sub-tabs" role="tablist" aria-label="记录切换">' +
      '<button type="button" class="sub-tab' + (state.ledgerTab === 'ledger' ? ' active' : '') + '" data-ledger-tab="ledger" role="tab" aria-selected="' + String(state.ledgerTab === 'ledger') + '">📜 金币流水</button>' +
      '<button type="button" class="sub-tab' + (state.ledgerTab === 'history' ? ' active' : '') + '" data-ledger-tab="history" role="tab" aria-selected="' + String(state.ledgerTab === 'history') + '">🚗 停我家记录 (' + state.parkingHistory.length + ')</button>' +
      '</div>';
    const content = state.ledgerTab === 'history'
      ? renderHistoryTable(state.parkingHistory, fmt, nickAction)
      : renderLedgerEntries(state.ledger, fmt, nickAction);
    $('#tab-ledger').innerHTML = '<div class="sheet-fixed">' + tabsHtml + '</div>' +
      '<div class="sheet-scroll">' + content + '</div>';
  }

  const clicks = [
    { selector: '[data-rank-tab]', run: (rankTabBtn: HTMLButtonElement) => {
        state.rankTab = rankTabBtn.dataset.rankTab!;
        renderRank();

    } },
    { selector: '[data-ledger-tab]', run: (ledgerTabBtn: HTMLButtonElement) => {
        state.ledgerTab = ledgerTabBtn.dataset.ledgerTab!;
        renderLedger();
        if (state.ledgerTab === 'history') onOpenHistory?.();

    } },
  ];

  return { clicks, renderFeed, renderRank, renderLedger };
}
