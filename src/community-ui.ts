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

    const board = (title: string, unit: string, list: ApiResponses['/api/leaderboard']['asset'], valueKey: 'asset' | 'coins') => {
      let html = '<h2>' + title + '</h2><div class="card"><table><thead><tr><th>排名</th><th>玩家</th><th>最好的车</th><th>' + unit + '</th></tr></thead><tbody>';
      list.forEach(r => {
        const uname = r.username || r.nickname;
        html += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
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
    } else if (state.rankTab === 'todayReports') {
      const todayReps = state.rank.todayReports || [];
      const poolStr = state.rank.todayPool ? ' · 明日全员分红池 ' + fmtNum(state.rank.todayPool) : '';
      bodyHtml = '<h2>今日实时举报榜 <span class="hint">今日已举报 ' + (state.rank.myReportsToday ?? 0) + ' 次（每日 00:00 结算重置）' +
        poolStr + '</span></h2><div class="card">';
      if (!todayReps.length) {
        bodyHtml += '<div class="empty-state">今日暂无人举报，停满 3 小时的外来车即可举报（6h+ 为大肥鱼）</div>';
      } else {
        bodyHtml += '<table><thead><tr><th>名次</th><th>玩家</th><th>举报次数</th><th>分红池贡献分</th></tr></thead><tbody>';
        todayReps.forEach(r => {
          const uname = r.username || r.nickname;
          const credit = r.totalCredit ?? r.totalFine ?? 0;
          bodyHtml += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
            '<td>' + nickAction(r.id, uname) + (r.id === state.me?.id ? ' <span class="badge">我</span>' : '') + '</td>' +
            '<td>' + r.reports + ' 次</td><td><b>' + fmtNum(credit) + '</b></td></tr>';
        });
        bodyHtml += '</tbody></table>';
      }
      bodyHtml += '</div>';
    } else {
      const reps = state.rank.reports || [];
      bodyHtml = '<h2>昨日举报奖 <span class="hint">每日北京时间 00:00 结算发放 · 全员有份</span></h2><div class="card">';
      if (!reps.length) {
        bodyHtml += '<div class="empty-state">昨日无人举报，快去巡逻抓停满 3 小时以上的外来车吧</div>';
      } else {
        bodyHtml += '<table><thead><tr><th>名次</th><th>玩家</th><th>贡献分</th><th>昨日分红</th></tr></thead><tbody>';
        reps.forEach(r => {
          const uname = r.username || r.nickname;
          const credit = r.totalCredit ?? r.totalFine ?? 0;
          bodyHtml += '<tr><td>' + (r.rank <= 3 ? ['\u{1F947}', '\u{1F948}', '\u{1F949}'][r.rank - 1] : r.rank) + '</td>' +
            '<td>' + nickAction(r.id, uname) + (r.id === state.me?.id ? ' <span class="badge">我</span>' : '') + '</td>' +
            '<td>' + fmtNum(credit) + ' (' + r.reports + '次)</td><td><b>' + fmtNum(r.reward) + '</b></td></tr>';
        });
        bodyHtml += '</tbody></table>';
      }
      bodyHtml += '</div>';
    }
    const note = '<p class="sub" style="margin-top:10px">总资产 = 现金 + 全部车辆估值 + 同时出车名额执照（第3辆12万 / 第4辆45万）。满 3 小时可举报（车主收益照常落袋，只扣罚金）：3–6h 早报成功率 55%→100%（翻车短冷却 5 分钟）、罚金折算 50%→100%、立得 15%→35% 赏金；6h–8h+ 大肥鱼 100% 必成、现场赏金 35%→45%（成功冷却 30 分钟）；随手拍加急单永远 100% 必成！剩余至 70% 每日北京时间 00:00 结算进全员分红池。</p>';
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
