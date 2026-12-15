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
      const cls = 'feed-item' + (item.pinned ? ' is-pinned' : '') + (item.type === 'REVENGE_TICKET' ? ' is-revenge' : '');
      const pinBadge = item.pinned ? '<span class="feed-pin-tag">📌 置顶</span>' : '';
      return '<div class="' + cls + '"><p>' + pinBadge + esc(item.text) + '</p><div class="feed-meta"><small>' +
        fmt(item.createdAt) + '</small>' + (links.length ? '<span class="feed-links">' + links.join(' · ') + '</span>' : '') +
        '</div></div>';
    }).join('');
  }

  function renderRank() {
    if (!state.rank || !state.rank.cash) return $('#tab-rank').innerHTML = '<h2>排行榜</h2><div class="empty-state">还没有玩家</div>';
    const fmtNum = (n = 0) => n.toLocaleString('zh-CN');
    const tabsHtml = '<div class="sub-tabs" role="tablist" aria-label="排行榜切换">' + [
      { id: 'asset', label: '🏆 总资产榜' },
      { id: 'cash', label: '💰 现金榜' },
      { id: 'todayReports', label: '🚨 今日举报榜' },
      { id: 'reports', label: '🏅 昨日举报奖' }
    ].map(t => '<button type="button" class="sub-tab' + (state.rankTab === t.id ? ' active' : '') +
      '" data-rank-tab="' + t.id + '" role="tab" aria-selected="' + String(state.rankTab === t.id) + '">' + t.label + '</button>').join('') + '</div>';

    const rankCell = (rank: number) => '<td>' + (rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][rank - 1] : rank) + '</td>';
    const board = (title: string, unit: string, list: ApiResponses['/api/leaderboard']['asset'], valueKey: 'asset' | 'coins') => {
      let html = '<h2>' + title + '</h2><div class="card scroll-list"><table><thead><tr><th>排名</th><th>玩家</th><th>最好的车</th><th>' + unit + '</th></tr></thead><tbody>';
      list.forEach(r => {
        const uname = r.username || r.nickname;
        html += '<tr' + (r.rank <= 3 ? ' class="rank-' + r.rank + '"' : '') + '>' + rankCell(r.rank) +
          '<td>' + nickAction(r.id, uname) + (r.id === state.me?.id ? ' <span class="badge">我</span>' : '') + '</td>' +
          '<td>' + esc(r.bestModel) + '</td><td><b>' + fmtNum(r[valueKey]) + '</b></td></tr>';
      });
      html += '</tbody></table></div>';
      return html;
    };

    let bodyHtml = '';
    if (state.rankTab === 'asset') {
      bodyHtml = board('总资产排行榜', '总资产', state.rank.asset, 'asset');
    } else if (state.rankTab === 'cash') {
      bodyHtml = board('现金排行榜', '现金', state.rank.cash, 'coins');
    } else {
      const today = state.rankTab === 'todayReports';
      const reps = today ? state.rank.todayReports : state.rank.reports;
      const pool = today ? state.rank.todayPoolSummary : state.rank.yesterdayPoolSummary;
      const mine = reps.find(r => r.id === state.me?.id);
      const rewardLabel = today ? '预计分红' : '实发分红';
      bodyHtml = '<h2>' + (today ? '今日举报榜 · 奖池预告' : '昨日举报奖') + '</h2><div class="card">';
      if (pool) {
        bodyHtml += '<p>昨天攒下 ' + fmtNum(pool.opening) + ' · 今天新进 <b>' + fmtNum(pool.added) +
          '</b> · 今天加发 ' + fmtNum(pool.released) + ' · 保底补足 ' + fmtNum(pool.subsidy) + '</p>' +
          '<p>' + (today ? '现在池子里 ' + fmtNum(state.rank.todayPool) + ' · 预计发出 ' : '合计实发 ') +
          fmtNum(pool.paid) + ' · 留给明天 ' + fmtNum(pool.closing) + '</p>';
      }
      bodyHtml += '<p>我的分红贡献 <b>' + fmtNum(mine?.totalCredit) + '</b> · ' + rewardLabel +
        ' <b>' + fmtNum(mine?.reward) + '</b> 金币</p>';
      if (!reps.length) {
        bodyHtml += '<div class="empty-state">' + (today ? '今日' : '昨日') + '暂无成功举报</div>';
      } else {
        bodyHtml += '<div class="scroll-list"><table><thead><tr><th>名次</th><th>玩家</th><th>贡献（次数）</th><th>' + rewardLabel + '</th></tr></thead><tbody>';
        reps.forEach(r => {
          bodyHtml += '<tr' + (r.rank <= 3 ? ' class="rank-' + r.rank + '"' : '') + '>' + rankCell(r.rank) +
            '<td>' + nickAction(r.id, r.username || r.nickname) + (r.id === state.me?.id ? '（我）' : '') + '</td>' +
            '<td>' + fmtNum(r.totalCredit) + ' (' + r.reports + '次)</td><td><b>' + fmtNum(r.reward) + '</b></td></tr>';
        });
        bodyHtml += '</tbody></table></div>';
      }
      bodyHtml += '</div>';
    }
    const note = state.rankTab === 'todayReports' || state.rankTab === 'reports'
      ? '<p class="sub">每天 00:00（北京时间）结算，只有大肥鱼成功举报计入贡献。当日无人贡献则全额结转；有人贡献时等额释放昨日结转，合计不足 <b>3,000</b> 补足，按贡献温和分配且单人封顶 <b>50%</b>，超出与零头结转至明日。预告随当天举报实时变化。</p>'
      : '<p class="sub">总资产 = 现金 + 全部车辆估值 + 同时出车名额执照（第3辆12万 / 第4辆45万）。</p>';
    $('#tab-rank').innerHTML = tabsHtml + bodyHtml + note;
  }

  function renderLedger() {
    const tabsHtml = '<div class="sub-tabs" role="tablist" aria-label="记录切换">' +
      '<button type="button" class="sub-tab' + (state.ledgerTab === 'ledger' ? ' active' : '') + '" data-ledger-tab="ledger" role="tab" aria-selected="' + String(state.ledgerTab === 'ledger') + '">📜 金币流水</button>' +
      '<button type="button" class="sub-tab' + (state.ledgerTab === 'history' ? ' active' : '') + '" data-ledger-tab="history" role="tab" aria-selected="' + String(state.ledgerTab === 'history') + '">🚗 停我家记录 (' + state.parkingHistory.length + ')</button>' +
      '</div>';
    const content = state.ledgerTab === 'history'
      ? renderHistoryTable(state.parkingHistory, fmt, nickAction)
      : renderLedgerEntries(state.ledger, fmt, nickAction);
    $('#tab-ledger').innerHTML = tabsHtml + content;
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
