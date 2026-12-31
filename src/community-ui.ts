import { $ } from './ui-dom.js';
import { escapeMarkup as esc } from './parking-scene.js';
import { renderHistoryTable } from './parking-history.js';
import { renderLedgerEntries } from './ledger.js';
import type { LedgerFilter, LedgerPeriod } from './ledger.js';
import type { ApiResponses, DisputeRow } from './game-api.js';
import type { UiServices } from './ui-services.js';

export function createCommunityUi({
  api, fmt, isActiveOther, nickAction, state, toast, updateHeader, loadAll, onOpenHistory, onOpenDisputes, reloadLedger, reloadFeed
}: Pick<UiServices,
  'api' | 'fmt' | 'isActiveOther' | 'nickAction' | 'state' | 'toast' | 'updateHeader' | 'loadAll'
> & { onOpenHistory?: () => void; onOpenDisputes?: () => void; reloadLedger?: (force?: boolean) => void; reloadFeed?: (append?: boolean) => void }) {
  const refreshLedger = reloadLedger || (() => {});
  const refreshFeed = reloadFeed || (() => {});
  const FEED_CATEGORIES: readonly { id: string; label: string }[] = [
    { id: 'all', label: '全部' },
    { id: 'mine', label: '与我相关' },
    { id: 'enforce', label: '执法战报' },
    { id: 'fun', label: '整活奇遇' },
    { id: 'fleet', label: '车场动态' }
  ];
  function feedDayKey(ts: number) {
    const d = new Date(ts + 8 * 3600e3);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function feedDayLabel(dayKey: string, todayKey: string, yesterdayKey: string) {
    if (dayKey === todayKey) return '今天';
    if (dayKey === yesterdayKey) return '昨天';
    const [, m, d] = dayKey.split('-');
    return Number(m) + '月' + Number(d) + '日';
  }
  const REACTION_CHOICES: Record<string, { id: string; label: string }[]> = {
    penalty: [
      { id: 'mercy', label: '🙏 安慰一下' },
      { id: 'revenge', label: '😤 下次报仇' }
    ],
    celebrate: [
      { id: 'cheer', label: '🎉 沾沾喜气' },
      { id: 'respect', label: '🔥 大佬带带' }
    ],
    default: [
      { id: 'cheer', label: '🎉 点赞' },
      { id: 'escape', label: '😏 围观' }
    ]
  };
  function choicesForFeed(type: string) {
    if (type === 'BIG_TICKET' || type === 'REVENGE_TICKET' || type === 'BIG_REPORT' || type === 'REPORT_FAIL') {
      return REACTION_CHOICES.penalty;
    }
    if (type === 'BUY_CAR' || type === 'POKEDEX_MILESTONE' || type === 'REPORT_REWARD' || type === 'REPORT_STREAK' || type === 'DISPATCH_BONUS' || type === 'EVENT_GIFT' || type === 'CONE_LOCK') {
      return REACTION_CHOICES.celebrate;
    }
    return REACTION_CHOICES.default;
  }

  function renderFeed() {
    const rivalEl = $('#rival-banner');
    if (rivalEl) {
      const strips: string[] = [];
      if (state.friendlyLot?.claimable) {
        strips.push('<div class="status-strip is-friendly"><span>🌟 昨日友善车场达标（接待 ' +
          state.friendlyLot.eligibleCount + ' 位好友 · 0 贴条），可领口碑补贴 <b>+' +
          state.friendlyLot.rewardCoins.toLocaleString('zh-CN') + '</b> 金币</span>' +
          '<button type="button" class="nick-link" data-claim-friendly="1">立即领取 ↗</button></div>');
      }
      if (state.me?.escortActive || state.me?.hasValetVoucher) {
        const parts: string[] = [];
        if (state.me.escortActive) parts.push('🛡️ 轻量护航生效中（下次路人举报正常罚金减半）');
        if (state.me.hasValetVoucher) parts.push('🎫 免费代驾券 ×1');
        strips.push('<div class="status-strip is-escort"><span>' + parts.join(' · ') + '</span></div>');
      }
      if (state.topRival) {
        const tc = state.topRival.ticketCount || 0;
        const rc = state.topRival.reportCount || 0;
        const detail = tc > 0 && rc > 0
          ? '贴条 ' + tc + ' 次 · 举报 ' + rc + ' 次'
          : rc > 0
            ? '举报你 ' + rc + ' 次'
            : '贴你 ' + (tc || state.topRival.count) + ' 次';
        const dealt = state.topRival.dealtFine || 0;
        const fineSummary = dealt > 0
          ? '净仇恨 -' + state.topRival.totalFine.toLocaleString('zh-CN') + ' · 已还击 ' + dealt.toLocaleString('zh-CN')
          : '净仇恨 -' + state.topRival.totalFine.toLocaleString('zh-CN');
        strips.push('<div class="status-strip"><span>⚔️ 头号宿敌：<b>' + esc(state.topRival.username) + '</b>（' + detail + ' / ' +
          fineSummary + '）</span>' +
          '<button type="button" class="nick-link" data-visit-player="' + esc(state.topRival.id) + '">去报仇 ↗</button></div>');
      }
      if (strips.length) {
        rivalEl.innerHTML = strips.join('');
        rivalEl.classList.remove('hidden');
      } else {
        rivalEl.innerHTML = '';
        rivalEl.classList.add('hidden');
      }
    }
    const filterEl = $('#feed-filters');
    if (filterEl) {
      filterEl.innerHTML = FEED_CATEGORIES.map(c =>
        '<button type="button" class="lot-link" data-feed-cat="' + c.id + '" aria-pressed="' +
        String((state.feedCategory || 'all') === c.id) + '">' + c.label + '</button>'
      ).join('');
    }
    const box = $('#home-feed');
    if (!box) return;
    if (!state.feed.length) {
      box.innerHTML = state.feedLoading
        ? '<p class="lot-empty">正在加载动态…</p>'
        : '<p class="lot-empty">' + (state.feedCategory === 'all' ? '暂无社区动态' : '该分类下暂无动态') + '</p>';
      return;
    }
    const FEED_ICON: Record<string, string> = {
      WEEKLY_REPORT: '📰', REVENGE_TICKET: '⚔️', BIG_TICKET: '🎫', BIG_REPORT: '📸',
      REPORT_DRIFT: '🌀', REPORT_FAIL: '😅', REPORT_STREAK: '🏅', REPORT_REWARD: '💰',
      SHIELD_BLOCK: '🛡️', VALET_RETURN: '🛵', CONE_LOCK: '🏮', PARTY_GIFT: '🧧',
      BUY_CAR: '🚗', SELL_CAR: '🏷️', EXPAND_FLEET: '📈', POKEDEX_MILESTONE: '📖',
      DISPATCH_BONUS: '💼', EVENT_GIFT: '🎅', SPECIAL_SKILL: '✨', AUTO_ARCHIVE: '📦',
      PUBLIC_LOT_EXPAND: '🅿️', PUBLIC_LOT_SHRINK: '🚧', RENAME: '✏️'
    };
    const nowMs = Date.now();
    const todayKey = feedDayKey(nowMs);
    const yesterdayKey = feedDayKey(nowMs - 86400e3);
    const firstNormalId = state.feed.find(f => !f.pinned)?.id || '';
    const showUnreadId = state.feedCategory === 'all' && state.feedLastSeenId && state.feedLastSeenId !== firstNormalId
      ? state.feedLastSeenId
      : '';
    let lastDay = '';
    const parts: string[] = [];
    for (const item of state.feed) {
      if (!item.pinned) {
        const dk = feedDayKey(item.createdAt);
        if (dk !== lastDay) {
          lastDay = dk;
          parts.push('<div class="feed-day-sep"><span>' + esc(feedDayLabel(dk, todayKey, yesterdayKey)) + '</span></div>');
        }
        if (showUnreadId && item.id === showUnreadId) {
          parts.push('<div class="feed-unread-sep"><span>以上为新动态</span></div>');
        }
      }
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
      const rx = item.reactions || { counts: {}, total: 0, myReaction: null, recentActors: [] };
      const canReact = Boolean(meId && item.reactionTargetId !== meId && !rx.myReaction);
      const chips = choicesForFeed(item.type).map(ch => {
        const cnt = rx.counts[ch.id] || 0;
        const picked = rx.myReaction === ch.id;
        return '<button type="button" class="feed-react-btn' + (picked ? ' is-picked' : '') + '" data-feed-react="' + esc(ch.id) +
          '" data-feed-id="' + esc(item.id) + '"' + (canReact ? '' : ' disabled') + '>' +
          ch.label + (cnt > 0 ? ' <b>' + cnt + '</b>' : '') + '</button>';
      }).join('');
      const actorSummary = rx.recentActors.length
        ? '<small class="feed-react-who">' + esc(rx.recentActors.join('、')) + (rx.total > rx.recentActors.length ? ' 等 ' + rx.total + ' 人' : '') + '已互动</small>'
        : '';
      parts.push('<div class="' + cls + '">' +
        '<span class="feed-icon" aria-hidden="true">' + (FEED_ICON[item.type] || '💬') + '</span>' +
        '<div class="feed-main"><p>' + pinBadge + esc(item.text) + '</p>' +
        '<div class="feed-meta"><small>' + fmt(item.createdAt) + '</small>' +
        (links.length ? '<span class="feed-links">' + links.join(' · ') + '</span>' : '') +
        '</div>' +
        '<div class="feed-reactions">' + chips + actorSummary + '</div>' +
        '</div></div>');
    }
    if (state.feedHasMore) {
      parts.push('<div class="feed-more-wrap"><button type="button" class="lot-link feed-more-btn" data-feed-more="1"' +
        (state.feedLoading ? ' disabled' : '') + '>' +
        (state.feedLoading ? '加载中…' : '加载更早动态') + '</button></div>');
    } else {
      parts.push('<div class="feed-end-hint">已显示全部留存动态（共 ' + state.feed.length + ' 条）</div>');
    }
    box.innerHTML = parts.join('');
  }

  // 排行榜二级页签：第一级三组（财富/举报/受罚），第二级每组两个口径；state.rankTab 始终存二级口径 id
  const RANK_GROUPS = [
    { id: 'wealth', label: '💰 财富榜', tabs: [{ id: 'asset', label: '总资产' }, { id: 'cash', label: '现金' }] },
    { id: 'report', label: '📸 举报榜', tabs: [{ id: 'todayReports', label: '今日举报' }, { id: 'reportsAll', label: '累计举报' }] },
    { id: 'victim', label: '🎫 受罚榜', tabs: [{ id: 'victims', label: '今日受罚' }, { id: 'victimsAll', label: '累计受罚' }] }
  ];
  const lastLeaf = new Map<string, string>(RANK_GROUPS.map(g => [g.id, g.tabs[0].id]));

  function renderRank() {
    if (!state.rank || !state.rank.cash) return $('#tab-rank').innerHTML = '<h2>排行榜</h2><div class="empty-state">还没有玩家</div>';
    const fmtNum = (n = 0) => n.toLocaleString('zh-CN');
    const activeGroup = RANK_GROUPS.find(g => g.tabs.some(t => t.id === state.rankTab)) || RANK_GROUPS[0];
    const groupTabsHtml = '<div class="sub-tabs rank-group-tabs" role="tablist" aria-label="榜单分组">' +
      RANK_GROUPS.map(g => '<button type="button" class="sub-tab' + (g === activeGroup ? ' active' : '') +
        '" data-rank-group="' + g.id + '" role="tab" aria-selected="' + String(g === activeGroup) + '">' + g.label + '</button>').join('') + '</div>';
    const leafTabsHtml = '<div class="sub-tabs rank-leaf-tabs" role="tablist" aria-label="榜单切换">' +
      activeGroup.tabs.map(t => '<button type="button" class="sub-tab' + (state.rankTab === t.id ? ' active' : '') +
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
    const oldServerMsg = (title: string) => '<h2>' + title + '</h2><div class="empty-state">服务端版本较旧，暂无该榜单数据；重启服务端后即可查看。</div>';

    let bodyHtml = '';
    if (state.rankTab === 'asset') {
      bodyHtml = board('总资产排行榜', state.rank.asset, 'asset');
    } else if (state.rankTab === 'cash') {
      bodyHtml = board('现金排行榜', state.rank.cash, 'coins');
    } else if (state.rankTab === 'reportsAll') {
      const reps = Array.isArray(state.rank.reportsAll) ? state.rank.reportsAll : null;
      if (!reps) {
        // 旧版服务端不带 reportsAll 字段（更新未重启/未部署时），别误显「无人举报」
        bodyHtml = oldServerMsg('累计举报榜 · 荣誉堂');
      } else {
        const items = reps.map(r => rankItem(r,
          '<small>累计贡献 ' + fmtNum(r.totalCredit) + ' · 累计举报 ' + r.reports + ' 次</small>',
          fmtNum(r.reward))).join('');
        bodyHtml = '<h2>累计举报榜 · 荣誉堂</h2><ol class="rank-list">' + items + '</ol>' +
          (reps.length ? '' : '<div class="empty-state">还没有人成功举报过</div>');
      }
    } else if (state.rankTab === 'victims' || state.rankTab === 'victimsAll') {
      const allTime = state.rankTab === 'victimsAll';
      const victims = Array.isArray(allTime ? state.rank.victimsAll : state.rank.victims)
        ? (allTime ? state.rank.victimsAll : state.rank.victims) : null;
      const title = allTime ? '累计受罚排行榜 · 历史最惨车主' : '今日受罚排行榜 · 最惨车主';
      if (!victims) {
        // 旧版服务端不带受罚榜字段（更新未重启/未部署时），别误显「无人受罚」
        bodyHtml = oldServerMsg(title);
      } else {
        const items = victims.map(r => rankItem(r,
          '<small>' + (allTime ? '累计被贴 ' : '被贴 ') + r.tickets + ' 次 · ' + (allTime ? '累计被举报 ' : '被举报 ') + r.reportCount + ' 次</small>',
          fmtNum(r.totalFine))).join('');
        bodyHtml = '<h2>' + title + '</h2><ol class="rank-list">' + items + '</ol>' +
          (victims.length ? '' : '<div class="empty-state">' + (allTime ? '开服以来还没人吃过罚单，和谐小区' : '今天还没人吃过罚单，和谐小区') + '</div>');
      }
    } else {
      const reps = state.rank.todayReports;
      const pool = state.rank.todayPoolSummary;
      const mine = reps.find(r => r.id === state.me?.id);
      bodyHtml = '<h2>今日举报榜 · 奖池预告</h2><div class="card">';
      if (pool) {
        bodyHtml += '<div class="rank-pool"><p>昨天攒下 ' + fmtNum(pool.opening) + ' · 今天新进 <b>' + fmtNum(pool.added) +
          '</b> · 今天加发 ' + fmtNum(pool.released) + ' · 保底补足 ' + fmtNum(pool.subsidy) + '</p>' +
          '<p>现在池子里 ' + fmtNum(state.rank.todayPool) + ' · 预计发出 ' +
          fmtNum(pool.paid) + ' · 留给明天 ' + fmtNum(pool.closing) + '</p>' +
          '<p>我的分红贡献 <b>' + fmtNum(mine?.totalCredit) + '</b> · 预计分红' +
          ' <b>' + fmtNum(mine?.reward) + '</b> 金币</p></div>';
      } else {
        bodyHtml += '<div class="rank-pool"><p>我的分红贡献 <b>' + fmtNum(mine?.totalCredit) + '</b> · 预计分红' +
          ' <b>' + fmtNum(mine?.reward) + '</b> 金币</p></div>';
      }
      if (!reps.length) {
        bodyHtml += '<div class="empty-state">今日暂无成功举报</div>';
      } else {
        bodyHtml += '<ol class="rank-list">' + reps.map(r => rankItem(r,
          '<small>贡献 ' + fmtNum(r.totalCredit) + ' · ' + r.reports + ' 次</small>', fmtNum(r.reward))).join('') + '</ol>';
      }
      bodyHtml += '</div>';
    }
    const note = state.rankTab === 'todayReports'
      ? '<p class="sub">每天 00:00（北京时间）结算，只有大肥鱼成功举报计入贡献。当日无人贡献则全额结转；有人贡献时等额释放昨日结转，合计不足 <b>3,000</b> 补足，按贡献温和分配且单人封顶 <b>50%</b>，超出与零头结转至明日。预告随当天举报实时变化。</p>'
      : state.rankTab === 'reportsAll'
        ? '<p class="sub">累计统计开服以来所有成功举报：贡献为计入奖池的总额，分红为每日结算实发到账的总额。昨日结算结果可在金币流水中回看。</p>'
        : state.rankTab === 'victims'
          ? '<p class="sub">只统计北京时间今天 00:00 以来的罚单（被好友贴条 + 被路人举报，含随手拍加急单），每天 00:00 清零重算。少贴别人、停车别太嚣张，就能远离这份榜单。</p>'
          : state.rankTab === 'victimsAll'
            ? '<p class="sub">累计统计开服以来的全部罚单（被好友贴条 + 被路人举报，含随手拍加急单），不清零不重算。想看今天的战况请切「今日受罚」。</p>'
            : '<p class="sub">总资产 = 现金 + 全部车辆估值 + 同时出车名额执照（第3辆12万 / 第4辆45万）。</p>';
    // 二级页签栏放固定区，榜单与说明放滚动区：面板内只有列表滚动（样式见 style.css 页签面板滚动收敛）
    $('#tab-rank').innerHTML = '<div class="sheet-fixed">' + groupTabsHtml + leafTabsHtml + '</div>' +
      '<div class="sheet-scroll">' + bodyHtml + note + '</div>';
  }

  // ---- 经济纠纷：与每位好友的四向对账（贴条/举报 × 我方/对方），流水页第三页签 ----
  // 累计罚金可能到七位数以上：≥10 万缩写为「12.3 万」、≥1 亿为「1.2 亿」，保证胶囊与 legend 长度恒定
  function disputeAmount(n: number) {
    if (n >= 1e8) return (Math.round(n / 1e7) / 10) + ' 亿';
    if (n >= 1e5) return (Math.round(n / 1e4) / 10) + ' 万';
    return n.toLocaleString('zh-CN');
  }
  function disputeRelative(ts: number) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.max(1, Math.floor(diff / 60000)) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    if (diff < 2 * 86400000) return '昨天';
    if (diff < 30 * 86400000) return Math.floor(diff / 86400000) + ' 天前';
    return new Date(ts).toLocaleDateString('zh-CN');
  }

  // 单条对垒进度条：主题色段=我方金额，陶土红段=TA方金额，两端标注金额与次数
  // （仅在双方均 > 0 时各留 10% 下限保证窄段可辨，单边为 0 时真实画满 100% / 0%；领先一侧加胶囊+✌️）
  function disputeLine(icon: string, label: string, mine: { count: number; fine: number }, theirs: { count: number; fine: number }) {
    const total = mine.fine + theirs.fine;
    const pct = total <= 0
      ? 50
      : mine.fine <= 0
        ? 0
        : theirs.fine <= 0
          ? 100
          : Math.round(Math.min(90, Math.max(10, mine.fine / total * 100)));
    const leadOut = mine.fine > theirs.fine;
    const leadIn = theirs.fine > mine.fine;
    const legend = total > 0
      ? '<span class="is-out' + (leadOut ? ' is-leading' : ' is-trailing') + '">' + (leadOut ? '✌️ ' : '') + '我 ' + disputeAmount(mine.fine) + ' · ' + mine.count + '次</span>' +
        '<span class="is-in' + (leadIn ? ' is-leading' : ' is-trailing') + '">' + (leadIn ? '✌️ ' : '') + 'TA ' + disputeAmount(theirs.fine) + ' · ' + theirs.count + '次</span>'
      : '<span class="is-zero">无交手记录</span>';
    return '<div class="dispute-line' + (total > 0 ? '' : ' is-empty') + '">' +
      '<div class="dispute-line-title">' + icon + ' ' + esc(label) + '</div>' +
      '<div class="dispute-bar" role="img" aria-label="我方' + esc(label) + '合计 ' + mine.fine + '，对方合计 ' + theirs.fine + '">' +
      '<div class="dispute-bar-seg is-out" style="width:' + pct + '%"></div>' +
      '<div class="dispute-bar-seg is-in" style="width:' + (100 - pct) + '%"></div>' +
      '</div>' +
      '<div class="dispute-bar-legend">' + legend + '</div>' +
      '</div>';
  }

  function renderDisputesHtml(): string {
    if (!state.disputes.length) {
      return state.disputesLoading
        ? '<div class="empty-state">正在翻旧账…</div>'
        : '<div class="empty-state">还没有与其他朋友的纠纷记录。</div>';
    }
    const rows = state.disputes;
    const withDispute = rows.filter(r => r.myTickets.count + r.theirTickets.count + r.myReports.count + r.theirReports.count > 0);
    const totalFine = withDispute.reduce((sum, r) =>
      sum + r.myTickets.fine + r.theirTickets.fine + r.myReports.fine + r.theirReports.fine, 0);
    const rivalCandidate = rows
      .map(r => {
        const inFine = r.theirTickets.fine + r.theirReports.fine;
        const outFine = r.myTickets.fine + r.myReports.fine;
        const inCount = r.theirTickets.count + r.theirReports.count;
        return { id: r.id, username: r.username, net: inFine - outFine, inFine, inCount };
      })
      .filter(x => x.net > 0)
      .sort((a, b) => b.net - a.net || b.inFine - a.inFine || b.inCount - a.inCount || a.username.localeCompare(b.username, 'zh'))[0];
    const topRivalId = rivalCandidate?.id || '';
    const displayRows = topRivalId
      ? [...rows].sort((a, b) => Number(b.id === topRivalId) - Number(a.id === topRivalId))
      : rows;
    const summary = '<div class="dispute-summary">与 <b>' + rows.length + '</b> 位朋友共 <b>' + withDispute.length +
      '</b> 人有旧账 · 涉案 <b>' + disputeAmount(totalFine) + '</b> 金币</div>';
    const cards = displayRows.map((r: DisputeRow) => {
      const initial = [...(r.parkName || r.username)][0] || '友';
      const outFine = r.myTickets.fine + r.myReports.fine;
      const inFine = r.theirTickets.fine + r.theirReports.fine;
      const net = inFine - outFine;
      const isRival = r.id === topRivalId;
      const hasDispute = outFine + inFine > 0;
      const netHtml = !hasDispute
        ? '<span class="dispute-net is-calm">🕊️ 无恩怨 · 和气生财</span>'
        : net > 0
          ? '<span class="dispute-net is-owe" title="贴条+举报双向罚金差值：' + net.toLocaleString('zh-CN') + '">😤 TA 扣你多 ' + disputeAmount(net) + '</span>'
          : net < 0
            ? '<span class="dispute-net is-fierce" title="贴条+举报双向罚金差值：' + (-net).toLocaleString('zh-CN') + '">😎 你扣 TA 多 ' + disputeAmount(-net) + '</span>'
            : '<span class="dispute-net is-calm">🤝 谁也没占到便宜</span>';
      const lastHtml = r.lastAt
        ? '<span class="dispute-last">最近冲突 ' + esc(disputeRelative(r.lastAt)) + '</span>'
        : '<span class="dispute-last">尚无交手</span>';
      const head = '<div class="dispute-head">' +
        '<span class="friend-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
        '<span class="friend-identity"><span class="dispute-title-row"><strong>' + esc(r.parkName || r.username) + '</strong>' +
        (isRival ? '<span class="badge rival">⚔️ 头号宿敌</span>' : '') + '</span>' +
        (r.parkName && r.parkName !== r.username ? '<span class="park-sub-owner">' + esc(r.username) + '</span>' : '') +
        '</span>' +
        '<span class="dispute-head-side">' + netHtml + lastHtml + '</span>' +
        '</div>';
      // 两条对垒进度条（贴条/举报各一条）；无恩怨卡不渲染，靠「尚无交手」标记
      const lines = hasDispute
        ? '<div class="dispute-lines">' +
          disputeLine('🎫', '贴条', r.myTickets, r.theirTickets) +
          disputeLine('📸', '举报', r.myReports, r.theirReports) +
          '</div>'
        : '';
      const mood = !hasDispute ? ' is-quiet' : net > 0 ? ' is-owe' : net < 0 ? ' is-fierce' : ' is-even';
      return '<div class="dispute-card' + mood + (isRival ? ' is-rival' : '') + '">' + head + lines + '</div>';
    }).join('');
    return summary + '<div class="dispute-cards">' + cards + '</div>' +
      '<p class="dispute-scope-note">⚖️ 与「头号宿敌」同源永久对账：举报按车主实扣罚金累计（开服以来全量），贴条按罚金全额累计（含留存流水与停车记录回填）。翻车的早举报不算成功举报，仅展示当前活跃好友。</p>';
  }

  function renderLedger() {
    // 经济纠纷页签角标：有旧账的好友数（数据懒加载完成前不显示）
    const disputeCount = state.disputes.length
      ? state.disputes.filter(r => r.myTickets.count + r.theirTickets.count + r.myReports.count + r.theirReports.count > 0).length
      : 0;
    const tabsHtml = '<div class="sub-tabs" role="tablist" aria-label="记录切换">' +
      '<button type="button" class="sub-tab' + (state.ledgerTab === 'ledger' ? ' active' : '') + '" data-ledger-tab="ledger" role="tab" aria-selected="' + String(state.ledgerTab === 'ledger') + '">📜 金币流水</button>' +
      '<button type="button" class="sub-tab' + (state.ledgerTab === 'history' ? ' active' : '') + '" data-ledger-tab="history" role="tab" aria-selected="' + String(state.ledgerTab === 'history') + '">🚗 停我家记录 (' + state.parkingHistory.length + ')</button>' +
      '<button type="button" class="sub-tab' + (state.ledgerTab === 'disputes' ? ' active' : '') + '" data-ledger-tab="disputes" role="tab" aria-selected="' + String(state.ledgerTab === 'disputes') + '">⚖️ 经济纠纷' + (disputeCount > 0 ? ' (' + disputeCount + ')' : '') + '</button>' +
      '</div>';
    const content = state.ledgerTab === 'disputes'
      ? renderDisputesHtml()
      : state.ledgerTab === 'history'
        ? renderHistoryTable(state.parkingHistory, fmt, nickAction)
        : renderLedgerEntries(state.ledgerView, {
            period: state.ledgerPeriod as LedgerPeriod,
            filter: state.ledgerFilter as LedgerFilter,
            customStart: state.ledgerCustomStart,
            customEnd: state.ledgerCustomEnd
          }, fmt, nickAction);
    $('#tab-ledger').innerHTML = '<div class="sheet-fixed">' + tabsHtml + '</div>' +
      '<div class="sheet-scroll">' + content + '</div>';
  }

  const clicks = [
    { selector: '[data-rank-group]', run: (groupBtn: HTMLButtonElement) => {
        const group = RANK_GROUPS.find(g => g.id === groupBtn.dataset.rankGroup!);
        if (!group || group.tabs.some(t => t.id === state.rankTab)) return;
        // 切组时回到该组上次看过的口径，首次进入默认第一个
        state.rankTab = lastLeaf.get(group.id)!;
        renderRank();
    } },
    { selector: '[data-rank-tab]', run: (rankTabBtn: HTMLButtonElement) => {
        state.rankTab = rankTabBtn.dataset.rankTab!;
        const group = RANK_GROUPS.find(g => g.tabs.some(t => t.id === state.rankTab));
        if (group) lastLeaf.set(group.id, state.rankTab);
        renderRank();

    } },
    { selector: '[data-ledger-tab]', run: (ledgerTabBtn: HTMLButtonElement) => {
        state.ledgerTab = ledgerTabBtn.dataset.ledgerTab!;
        renderLedger();
        if (state.ledgerTab === 'history') onOpenHistory?.();
        else if (state.ledgerTab === 'disputes') onOpenDisputes?.();

    } },
    { selector: '[data-ledger-filter]', run: (filterBtn: HTMLButtonElement) => {
        const filter = filterBtn.dataset.ledgerFilter;
        if (filter === 'all' || filter === 'in' || filter === 'out') state.ledgerFilter = filter;
        renderLedger();

    } },
    { selector: '[data-ledger-period]', run: (periodBtn: HTMLButtonElement) => {
        const period = periodBtn.dataset.ledgerPeriod;
        if (!period || period === state.ledgerPeriod) return;
        state.ledgerPeriod = period;
        // 首次切自定义给默认窗：近 7 天（北京时间日界），可直接查询或改日期
        if (period === 'custom' && (!state.ledgerCustomStart || !state.ledgerCustomEnd)) {
          const bjDay = (t: number) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
          const now = Date.now();
          state.ledgerCustomStart = bjDay(now - 6 * 86400e3);
          state.ledgerCustomEnd = bjDay(now);
        }
        renderLedger();
        if (period !== 'custom' || (state.ledgerCustomStart && state.ledgerCustomEnd)) refreshLedger(true);

    } },
    { selector: '[data-ledger-custom]', run: (applyBtn: HTMLButtonElement) => {
        // 移动端抽屉克隆了面板，日期输入要从当前点击所在的容器取值
        const scope = applyBtn.closest('#sheet-body, #tab-ledger') || document;
        const from = scope.querySelector<HTMLInputElement>('[data-ledger-from]')?.value || '';
        const to = scope.querySelector<HTMLInputElement>('[data-ledger-to]')?.value || '';
        if (!from || !to) return toast('请选择起止日期', true);
        if (from > to) return toast('开始日期不能晚于结束日期', true);
        state.ledgerCustomStart = from;
        state.ledgerCustomEnd = to;
        renderLedger();
        refreshLedger(true);

    } },
    { selector: '[data-feed-cat]', run: (catBtn: HTMLButtonElement) => {
        const cat = catBtn.dataset.feedCat || 'all';
        if (cat === state.feedCategory && !state.feedLoading) return;
        state.feedCategory = cat;
        state.feedHasMore = false;
        state.feedNextBefore = 0;
        state.feedNextBeforeId = '';
        state.feed = [];
        const scrollEl = catBtn.closest('#lot-feed-card')?.querySelector<HTMLElement>('.sheet-scroll');
        if (scrollEl) scrollEl.scrollTop = 0;
        renderFeed();
        refreshFeed(false);
    } },
    { selector: '[data-feed-more]', run: () => {
        refreshFeed(true);
    } },
    { selector: '[data-feed-react]', run: async (btn: HTMLButtonElement) => {
        const feedId = btn.dataset.feedId || '';
        const reaction = btn.dataset.feedReact || '';
        if (!feedId || !reaction) return;
        btn.disabled = true;
        try {
          const d = await api('/api/feed/react', { method: 'POST', body: { feedId, reaction } });
          if (state.me) {
            state.me.coins = d.coins;
            updateHeader();
          }
          toast(d.actorReward > 0
            ? '互动成功，获彩蛋 +' + d.actorReward.toLocaleString('zh-CN') + ' 金币！'
            : '互动成功！（今日互动彩蛋已领满）');
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(err instanceof Error ? err.message : '互动失败', true);
        }
    } },
    { selector: '[data-claim-friendly]', run: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        try {
          const d = await api('/api/friendly/claim', { method: 'POST', body: {} });
          if (state.me) {
            state.me.coins = d.coins;
            updateHeader();
          }
          toast('🌟 已领取昨日友善车场口碑补贴 +' + d.rewardCoins.toLocaleString('zh-CN') + ' 金币！');
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(err instanceof Error ? err.message : '领取失败', true);
        }
    } },
  ];

  // 自定义日期的即时回写：面板渲染/移动端抽屉克隆都会重置 input 现值，
  // 若不实时同步进 state，后台刷新（SSE 触发全量渲染）会把用户刚选的日期抹回预填值，
  // 再点「查询」就用旧区间出旧数据，看起来像按钮失灵（移动端原生日期选择器慢，必踩中）。
  function bindControls() {
    const syncCustomDates = (target: EventTarget | null) => {
      if (!(target instanceof HTMLInputElement)) return;
      // 注意 data-ledger-from 是无值属性，dataset 里是 ''（falsy），必须用 in 判断
      const key = 'ledgerFrom' in target.dataset ? 'ledgerCustomStart'
        : 'ledgerTo' in target.dataset ? 'ledgerCustomEnd' : '';
      if (!key) return;
      if (target.value) state[key] = target.value;
    };
    document.addEventListener('change', e => syncCustomDates(e.target), true);
    document.addEventListener('input', e => syncCustomDates(e.target), true);
  }

  return { bindControls, clicks, renderFeed, renderRank, renderLedger };
}
