import { escapeMarkup as esc } from './parking-scene.js';
import { $, errorMessage } from './ui-dom.js';
import type { UiServices } from './ui-services.js';
import type { Release, ApiResponses } from './game-api.js';

export function createNoticesUi({
  api, closeModal, fmt, nickAction, openModal, renderSettings, state, toast
}: Pick<UiServices,
  'api' | 'closeModal' | 'fmt' | 'nickAction' | 'openModal' | 'renderSettings' | 'state' | 'toast'
>) {
  async function markBriefingSeen() {
    try { await api('/api/me/seen', { method: 'POST', body: {} }); } catch { /* ignore */ }
  }

  function featuredHudParts(label?: string) {
    const raw = (label || '').trim();
    const m = raw.match(/^(\p{Extended_Pictographic}\uFE0F?)\s*(.*)$/u);
    const icon = m ? m[1] : '🎉';
    const text = (m ? m[2] : raw).trim();
    return { icon, shortLabel: text ? text.slice(0, 4) : '活动' };
  }

  function syncAnnouncementBadges() {
    const ann = state.announcementState;
    const bell = document.getElementById('btn-announcement');
    if (bell) bell.classList.toggle('has-dot', Boolean(ann?.shouldShow));
    const feat = ann?.featured;
    const hasFeatDot = Boolean(ann?.featuredShouldShow);
    const pill = document.getElementById('btn-featured-event');
    if (pill) {
      pill.classList.toggle('hidden', !feat);
      pill.classList.toggle('has-dot', hasFeatDot);
      if (feat) pill.textContent = feat.featuredLabel || ('v' + feat.version + ' 活动');
    }
    const hudBtn = document.getElementById('btn-featured-event-hud');
    if (hudBtn) {
      hudBtn.classList.toggle('hidden', !feat);
      hudBtn.classList.toggle('has-dot', hasFeatDot);
      if (feat) {
        const { icon, shortLabel } = featuredHudParts(feat.featuredLabel);
        const iconEl = document.getElementById('hud-event-icon');
        const labelEl = document.getElementById('hud-event-label');
        if (iconEl) iconEl.textContent = icon;
        if (labelEl) labelEl.textContent = shortLabel;
        hudBtn.title = feat.featuredLabel || feat.title || '查看置顶活动公告';
      }
    }
  }

  async function markAnnouncementsSeen(versions: string[]) {
    const unique = [...new Set(versions.filter(Boolean))];
    if (!unique.length) return;
    try {
      const res = await api('/api/announcement/seen', { method: 'POST', body: { versions: unique } }) as {
        seenVersion?: string;
        featuredSeenVersion?: string;
      };
      const ann = state.announcementState;
      if (ann) {
        if (res.seenVersion) ann.seenVersion = res.seenVersion;
        if (res.featuredSeenVersion) ann.featuredSeenVersion = res.featuredSeenVersion;
        if (ann.latest && unique.includes(ann.latest.version)) ann.latestShouldShow = false;
        if (ann.featured && unique.includes(ann.featured.version)) ann.featuredShouldShow = false;
        ann.shouldShow = Boolean(ann.latestShouldShow || ann.featuredShouldShow);
        ann.initialTab = ann.featuredShouldShow ? 'featured' : 'latest';
        syncAnnouncementBadges();
      }
    } catch { /* ignore */ }
  }

  // 公告里用 **文字** 标注重点数字，先转义再替换成加粗，避免任何标签注入。
  const rich = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

  function renderReleaseSections(rel: Release) {
    const box = (item: { title: string; items: string[] }) =>
      '<details class="release-detail-box"><summary>' + esc(item.title) + '</summary><ul>' +
      (item.items || []).map(line => '<li>' + rich(line) + '</li>').join('') +
      '</ul></details>';
    const summaryHtml = (rel.sections || []).map(sec =>
      '<div class="release-section"><h3>' + esc(sec.heading) + '</h3><ul>' +
      (sec.items || []).map(line => '<li>' + rich(line) + '</li>').join('') +
      '</ul>' + (sec.details || []).map(box).join('') + '</div>'
    ).join('');
    const detailsHtml = (rel.details || []).length
      ? '<div class="release-details">' + (rel.details || []).map(box).join('') + '</div>'
      : '';
    return summaryHtml + detailsHtml;
  }

  function renderReleasePanel(rel: Release, isFeatured: boolean) {
    return '<div class="release-meta">' +
      '<span class="badge ' + (isFeatured ? 'featured' : 'hot') + '">' +
      (isFeatured ? esc(rel.featuredLabel || '置顶活动') + ' · ' : '') + 'v' + esc(rel.version) + '</span>' +
      (rel.date ? '<small>' + esc(rel.date) + '</small>' : '') +
      (rel.subtitle ? '<span class="release-sub">' + esc(rel.subtitle) + '</span>' : '') + '</div>' +
      (rel.notice ? '<p class="release-notice">' + esc(rel.notice) + '</p>' : '') +
      renderReleaseSections(rel);
  }

  function openAnnouncementModal(
    data: ApiResponses['/api/announcement'],
    options: { initialTab?: 'featured' | 'latest'; markSeenOnClose?: boolean; onAfterClose?: () => void } = {}
  ) {
    const latest = data.latest;
    const featured = data.featured && (!latest || data.featured.version !== latest.version) ? data.featured : null;
    if (!latest && !featured) return;

    const hasDualTabs = Boolean(featured && latest);
    let activeTab: 'featured' | 'latest' = featured
      ? (options.initialTab || data.initialTab || 'featured')
      : 'latest';
    if (activeTab === 'featured' && !featured) activeTab = 'latest';
    if (activeTab === 'latest' && !latest) activeTab = 'featured';

    const activeRel = (activeTab === 'featured' ? featured : latest) || latest || featured;
    if (!activeRel) return;

    const shownVersions = new Set<string>([
      ...(latest ? [latest.version] : []),
      ...(featured ? [featured.version] : [])
    ]);
    const past = (data.history || []).filter(item => !shownVersions.has(item.version));
    const historyHtml = past.length
      ? '<details class="release-history"><summary>往期更新记录（' + past.length + '）</summary>' +
        past.map(item =>
          '<div class="release-past-item"><h4>v' + esc(item.version) + ' · ' + esc(item.title) +
          ' <small>' + esc(item.date || '') + '</small></h4>' + renderReleaseSections(item) + '</div>'
        ).join('') + '</details>'
      : '';

    const tabsHtml = hasDualTabs && featured && latest
      ? '<div class="release-tabs" role="tablist">' +
        '<button type="button" role="tab" class="release-tab is-featured' +
        (activeTab === 'featured' ? ' active' : '') + (data.featuredShouldShow ? ' has-dot' : '') +
        '" data-rel-tab="featured" aria-selected="' + (activeTab === 'featured') + '">' +
        esc(featured.featuredLabel || ('v' + featured.version + ' 活动')) + '</button>' +
        '<button type="button" role="tab" class="release-tab' +
        (activeTab === 'latest' ? ' active' : '') + (data.latestShouldShow ? ' has-dot' : '') +
        '" data-rel-tab="latest" aria-selected="' + (activeTab === 'latest') + '">' +
        '最新更新 v' + esc(latest.version) + '</button></div>'
      : '';

    const body =
      tabsHtml +
      '<div class="release-body" id="release-body">' +
      '<div id="release-active-content">' + renderReleasePanel(activeRel, activeTab === 'featured') + '</div>' +
      historyHtml + '</div>' +
      '<footer class="parking-dialog-footer"><p>随时可点击顶部「📢」或在「设置」中再次查看</p>' +
      '<button type="button" class="dialog-action" id="announcement-ack">我知道了</button></footer>';

    openModal(activeRel.title || '更新公告', body);

    const viewedVersions = new Set<string>([activeRel.version]);
    if (hasDualTabs && featured && latest) {
      document.querySelectorAll<HTMLButtonElement>('[data-rel-tab]').forEach(btn => {
        btn.onclick = () => {
          const nextTab = btn.dataset.relTab === 'featured' ? 'featured' : 'latest';
          if (nextTab === activeTab) return;
          activeTab = nextTab;
          const nextRel = nextTab === 'featured' ? featured : latest;
          viewedVersions.add(nextRel.version);
          document.querySelectorAll<HTMLButtonElement>('[data-rel-tab]').forEach(b => {
            const selected = b.dataset.relTab === nextTab;
            b.classList.toggle('active', selected);
            b.setAttribute('aria-selected', String(selected));
          });
          const titleEl = document.getElementById('modal-title');
          if (titleEl) titleEl.textContent = nextRel.title || '更新公告';
          const contentEl = document.getElementById('release-active-content');
          if (contentEl) contentEl.innerHTML = renderReleasePanel(nextRel, nextTab === 'featured');
          const scrollEl = document.getElementById('release-body');
          if (scrollEl) scrollEl.scrollTop = 0;
        };
      });
    }

    state.modalCloseHook = () => {
      if (options.markSeenOnClose) {
        const toMark = [...viewedVersions].filter(v =>
          (latest && v === latest.version && data.latestShouldShow) ||
          (featured && v === featured.version && data.featuredShouldShow)
        );
        if (toMark.length) markAnnouncementsSeen(toMark);
      }
      if (options.onAfterClose) options.onAfterClose();
    };
    $('#announcement-ack').onclick = closeModal;
  }

  async function checkAnnouncementAndBriefing() {
    if (!state.token) return;
    if (state.announcementChecked) {
      checkBriefing();
      return;
    }
    state.announcementChecked = true;
    try {
      const d = await api('/api/announcement');
      state.announcementState = d;
      syncAnnouncementBadges();
      if (state.currentTab === 'settings') renderSettings();
      if (d.shouldShow && (d.featured || d.latest)) {
        openAnnouncementModal(d, {
          initialTab: d.initialTab,
          markSeenOnClose: true,
          onAfterClose: () => checkBriefing()
        });
        return;
      }
    } catch { /* ignore */ }
    checkBriefing();
  }

  function openBriefingModal(b: ApiResponses['/api/briefing']) {
    const items = [];
    for (const t of b.tickets || []) {
      items.push('<li>被 ' + nickAction('', t.counterpartyNickname, t.counterpartyNickname || '好友') +
        ' 贴条，罚款 <b>−' + Math.abs(t.amount).toLocaleString('zh-CN') + '</b> 金币 <small>' + fmt(t.createdAt) + '</small></li>');
    }
    for (const r of b.reports || []) {
      items.push('<li>被 ' + nickAction('', r.counterpartyNickname, r.counterpartyNickname || '好友') +
        ' 举报，罚款 <b>−' + Math.abs(r.amount).toLocaleString('zh-CN') + '</b> 金币（充公） <small>' + fmt(r.createdAt) + '</small></li>');
    }
    for (const w of b.rewards || []) {
      items.push('<li>昨日举报榜发奖：获得 <b>+' + w.amount.toLocaleString('zh-CN') + '</b> 金币 <small>' + fmt(w.createdAt) + '</small></li>');
    }
    for (const p of b.parkedOnMe || []) {
      items.push('<li>' + nickAction(p.carOwnerId, p.carOwnerNickname) + ' 把「' + esc(p.modelName) +
        '」停进了你的 ' + (p.slotIndex + 1) + ' 号位</li>');
    }
    for (const c of b.fullCars || []) {
      items.push('<li>你的「' + esc(c.modelName) + '」在 ' + nickAction(c.hostId, c.hostNickname) +
        ' 家已停满 8 小时（挂账 <b>' + c.accruedCoin.toLocaleString('zh-CN') + '</b> 金币）</li>');
    }
    for (const m of b.messages || []) {
      items.push('<li>' + nickAction(m.fromId, m.from) + ' 留言：「' + esc(m.text) + '」 <small>' + fmt(m.createdAt) + '</small></li>');
    }
    openModal('你离开期间发生了什么',
      '<ul class="briefing-list">' + items.join('') + '</ul>' +
      '<footer class="parking-dialog-footer"><p>点击好友昵称可直接拜访车场</p>' +
      '<button type="button" class="dialog-action" id="briefing-ack">我知道了</button></footer>');
    state.modalCloseHook = markBriefingSeen;
    $('#briefing-ack').onclick = closeModal;
  }

  async function checkBriefing() {
    if (state.briefingShown || !state.token) return;
    state.briefingShown = true;
    try {
      const b = await api('/api/briefing');
      if (!b.hasUpdates) {
        await markBriefingSeen();
        return;
      }
      openBriefingModal(b);
    } catch { /* ignore */ }
  }

  function openGuideModal() {
    const sections = [
      {
        heading: '🎯 1. 一句话看懂怎么玩',
        items: [
          '把车开进<b>好友家的空车位</b>就能自动赚金币（停满 8 小时封顶；停自家院子不赚钱）。',
          '随时点<b>「开回车库」</b>落袋，或点好友空位直接<b>跨车场挪车</b>（自动结算原收益）。停得越久赚得越多，罚金也越贵；单次停放最多扣掉本趟收入，不动存款。'
        ]
      },
      {
        heading: '⚔️ 2. 三大核心互动：抢位 · 贴条 · 举报',
        items: [
          '<b>抢车位</b>：每家院子 3 个位——<b>👑 1 号旺位</b>收益 <b>+15%</b>、<b>🌿 2/3 号低调位</b>更隐蔽；每天抽 2 家 <b>🔥 黄金商圈</b>，收益 <b>+25%</b>。车位紧缺时还会动态开放 <b>🏛️ 市政公共车场</b>（<b>0.75×</b> 收益、无贴条、满 3h 起公开可举报）。',
          '<b>贴条（守自家）</b>：保护期过后可<b>贴条</b>收走罚金并要求挪车，可附一句留言。',
          '<b>举报（抓外车）</b>：可举报其他好友家或公共车场停久的车，出手前先看三态报价。<b>成功</b>当场拿赏金；<b>失败</b>自己赔钱并进冷却（基础 <b>30 分钟</b>，当日早举报连翻将按 4 档阶梯加罚、拉长冷却至最高 <b>120 分钟</b>，并扣当日分红贡献）；<b>甩尾</b>仅激进车成鱼后出现，<b>25% 独立概率</b>，车窜走、你扑空，不赔钱也无赏金；<b>夜间（00:00–08:00）</b>越夜深成功率越低（75%→40%）、收益越低（85%→55%）、失败罚款越高（115%→175%），且夜间被贴条或举报有 <b>30%→90%</b> 概率触发免费代驾自动挪至其他空位续停。早举报只有现场赏金，成鱼才计分红。'
        ]
      },
      {
        heading: '🏎️ 3. 三类车型 & 商店道具怎么选',
        items: [
          '<b>🛡️ 稳健车</b>：罚金约收入 <b>3 成</b>（最轻），旺位停满 <b>4 小时</b>才可被举报——适合白天没空盯手机时稳挂。',
          '<b>⚖️ 均衡车</b>：罚金约 <b>5 成</b>、免贴 <b>20 分钟</b>（最长）、起步即近满速——适合白天短线、抢 1 号旺位。',
          '<b>⚡ 激进车</b>：8 小时收益约 <b>1.5 倍</b>、罚金约 <b>7 成</b>；约 <b>4 小时</b>后反超另两类，晚 <b>2 小时</b>进可举报列表，成鱼后可甩尾——适合睡前长挂或配道具搏高回报。',
          '<b>🎁 商店道具</b>：保车用 <b>🧾 防破防违停险</b>（停入 1 小时内投保，6 小时前免免费举报 + 罚单减 60%）或 <b>👑 你知道我爸是谁吗</b>（停入 1 小时内激活，挨打免罚并开盾护送到 8 小时，未触发离开返 25% 购价）；互动用 <b>📸 随手拍加急单</b>（停满 3 小时必成、无视冷却与甩尾，夜间 00:00–08:00 暂停使用）和 <b>🏮 迎宾招财牌</b>（挂自家空位 6 小时，好友停满 1 小时安全离开双方各拿奖励）。'
        ]
      },
      {
        heading: '💡 4. 新手马上能用的 6 条实用小策略',
        items: [
          '<b>先蹭高收益位 & 闲车去派遣</b>：优先停不常上线的院子或今日 <b>🔥 黄金商圈</b>；攒钱买不同车型，满 3 款即可在「车库」领<b>图鉴金币与永久加成</b>，多余的空闲永久车还能走<b>副业派遣</b>赚保底金币、抽道具或特殊体验车（不占出车位）。',
          '<b>白天游击、晚上挂大车</b>：白天用 <b>⚖️ 均衡车</b>抢旺位、见好就收，或让 <b>🛡️ 稳健车</b>待在低调位；睡前把 <b>⚡ 激进车</b>开出去挂通宵。',
          '<b>别急着早举报</b>：刚到门槛赏金少、不计分红，连续翻车还会阶梯加罚并扣分红贡献；等成大肥鱼再出手，白天无失败赔款、赏金与分红更高。',
          '<b>善用筛选与一键「定位」</b>：「朋友列表」顶部可一键筛出<b>空位优先 / 可举报 / 近3天贴过我 / 近3天举报过我</b>；逛别人家时右侧能看到对方每辆车在哪，点<b>「定位 ↗」</b>直接上门反击。',
          '<b>满 8 小时就回库</b>：收益封顶，超时罚金继续涨；看到「已满载」点<b>「一键回库」</b>。',
          '<b>睡前顺手约代驾</b>：可约 <b>2～8 小时</b>后自动结算，每天 <b>2 次</b>，支持<b>直接回库（扣 8%）</b>或<b>找空位续停（扣 12%，无位自动回库退按 8%）</b>，睡着也不怕超时。'
        ]
      }
    ];
    const body =
      '<div class="release-meta"><span class="badge parked">1 分钟上手</span>' +
      '<span class="release-sub">极简规则 + 实用小策略 · 不看复杂公式也能玩明白</span></div>' +
      '<div class="release-body">' +
      sections.map(sec =>
        '<div class="release-section guide-section"><h3>' + sec.heading + '</h3><ul>' +
        sec.items.map(line => '<li>' + line + '</li>').join('') +
        '</ul></div>'
      ).join('') +
      '</div>' +
      '<footer class="parking-dialog-footer"><p>随时可点击顶部「📖」或在「设置」页重看</p>' +
      '<button type="button" class="dialog-action" id="guide-ack">学会了，去抢车位！</button></footer>';
    openModal('📖 抢车位 · 新手玩法教学', body);
    $('#guide-ack').onclick = closeModal;
  }

  const clicks = [
    { selector: '#btn-guide, #btn-view-guide, #btn-auth-guide', run: () => {
        openGuideModal();
    } },
    { selector: '#btn-view-announcement, #btn-announcement', run: async () => {
        try {
          const d = state.announcementState || await api('/api/announcement');
          state.announcementState = d;
          syncAnnouncementBadges();
          if (!d.latest && !d.featured) return toast('暂无更新公告');
          openAnnouncementModal(d, {
            initialTab: d.initialTab,
            markSeenOnClose: d.shouldShow
          });
        } catch (err) { toast(errorMessage(err), true); }

    } },
    { selector: '#btn-featured-event, #btn-featured-event-hud', run: async () => {
        try {
          const d = state.announcementState || await api('/api/announcement');
          state.announcementState = d;
          syncAnnouncementBadges();
          if (!d.featured && !d.latest) return toast('暂无活动公告');
          openAnnouncementModal(d, {
            initialTab: d.featured ? 'featured' : 'latest',
            markSeenOnClose: d.shouldShow
          });
        } catch (err) { toast(errorMessage(err), true); }

    } },
  ];

  return { clicks, checkAnnouncementAndBriefing };
}
