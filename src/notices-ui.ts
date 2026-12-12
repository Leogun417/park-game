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

  async function markAnnouncementSeen(version: string) {
    if (!version) return;
    try {
      await api('/api/announcement/seen', { method: 'POST', body: { version } });
      if (state.announcementState) {
        state.announcementState.seenVersion = version;
        state.announcementState.shouldShow = false;
      }
    } catch { /* ignore */ }
  }

  // 公告里用 **文字** 标注重点数字，先转义再替换成加粗，避免任何标签注入。
  const rich = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

  function renderReleaseSections(rel: Release) {
    const summaryHtml = (rel.sections || []).map(sec =>
      '<div class="release-section"><h3>' + esc(sec.heading) + '</h3><ul>' +
      (sec.items || []).map(line => '<li>' + rich(line) + '</li>').join('') +
      '</ul></div>'
    ).join('');
    const detailsHtml = (rel.details || []).length
      ? '<div class="release-details">' +
        (rel.details || []).map(box =>
          '<details class="release-detail-box"><summary>' + esc(box.title) + '</summary><ul>' +
          (box.items || []).map(line => '<li>' + rich(line) + '</li>').join('') +
          '</ul></details>'
        ).join('') + '</div>'
      : '';
    return summaryHtml + detailsHtml;
  }

  function openAnnouncementModal(rel: Release | null, history: Release[] = [], options: { markSeenOnClose?: boolean; onAfterClose?: () => void } = {}) {
    if (!rel) return;
    const past = (history || []).filter(item => item.version !== rel.version);
    const historyHtml = past.length
      ? '<details class="release-history"><summary>往期更新记录（' + past.length + '）</summary>' +
        past.map(item =>
          '<div class="release-past-item"><h4>v' + esc(item.version) + ' · ' + esc(item.title) +
          ' <small>' + esc(item.date || '') + '</small></h4>' + renderReleaseSections(item) + '</div>'
        ).join('') + '</details>'
      : '';
    const body =
      '<div class="release-meta"><span class="badge hot">v' + esc(rel.version) + '</span>' +
      (rel.date ? '<small>' + esc(rel.date) + '</small>' : '') +
      (rel.subtitle ? '<span class="release-sub">' + esc(rel.subtitle) + '</span>' : '') + '</div>' +
      '<div class="release-body">' + renderReleaseSections(rel) + historyHtml + '</div>' +
      '<footer class="parking-dialog-footer"><p>随时可点击顶部「📢」或在「设置」中再次查看</p>' +
      '<button type="button" class="dialog-action" id="announcement-ack">我知道了</button></footer>';
    openModal(rel.title || '更新公告', body);
    state.modalCloseHook = () => {
      if (options.markSeenOnClose) markAnnouncementSeen(rel.version);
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
      if (state.currentTab === 'settings') renderSettings();
      if (d.shouldShow && d.latest) {
        openAnnouncementModal(d.latest, d.history || [], {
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
          '趁好友还没发现，随时点<b>「开回车库」</b>把赚到的金币稳稳装进口袋——停得越久赚得越多，但罚金也越贵、越容易挨贴条或被举报；' +
            '不过就算被抓，一次停放最多也只扣掉这一趟赚的钱，不会动到你的存款。'
        ]
      },
      {
        heading: '⚔️ 2. 三大核心互动：抢位 · 贴条 · 举报',
        items: [
          '<b>抢车位</b>：每家院子 3 个车位——<b>👑 1 号旺位</b>赚得更多、<b>🌿 2/3 号低调位</b>更隐蔽难被举报；每天还会抽 2 家<b>🔥 黄金商圈</b>，停进去多赚 25%！',
          '<b>贴条（守自家）</b>：外车停进你家，过完刚停入的保护期就能随时<b>贴条赶走并收走罚金</b>，顺便留句骚话。',
          '<b>举报（抓外车）</b>：别人停在其他好友家太久的车可以举报，出手前先给你三种结局的报价。<b>成功</b>当场领赏金；<b>失败</b>自己赔钱（25 分钟内不能再报）；<b>甩尾</b>是车窜走、你扑空——仅激进车成鱼后有，<b>25% 概率（仅白天）</b>，不赔钱也没赏金。早报只有现场赏金，成鱼才计次日分红。'
        ]
      },
      {
        heading: '🏎️ 3. 三类车型 & 整活道具怎么选',
        items: [
          '<b>🛡️ 稳健车</b>：罚金最轻（约收入 3 成），旺位要停满 4 小时才能举报你——适合<b>白天没空盯手机</b>时稳挂保底。',
          '<b>⚖️ 均衡车</b>：收益与罚金都居中，停入 <b>20 分钟免贴</b>（三类最长）、起步就接近满速——适合<b>白天短线游击、抢热门 1 号旺位</b>。',
          '<b>⚡ 激进车</b>：8 小时收益约 <b>1.5 倍</b>，但罚金约 7 成；<b>2 小时出头就反超</b>另外两类，还更晚出现在可举报列表、成鱼后能甩尾——适合<b>睡前长挂</b>或<b>配道具</b>搏高回报。',
          '<b>🎁 商店道具</b>：保车用 <b>🧾 违停险</b>（6 小时前免路人举报 + 罚单减 60%）或 <b>👑 你知道我爸是谁吗</b>（挨打原地开无敌护盾护送到 8 小时）；整活用 <b>📸 随手拍</b>（无视冷却秒抓肥鱼）和 <b>🚧 路霸反光锥</b>（锁好友空位挂挑衅牌，不占出车位）。'
        ]
      },
      {
        heading: '💡 4. 新手马上能用的 5 条实用小策略',
        items: [
          '<b>开局先挑软柿子</b>：优先把车停进<b>平时不常上线的好友院子</b>，或者蹭今日 <b>🔥 黄金商圈</b>；前期攒够钱先多买几款不同车，凑满 3 款起就能去「车库」领<b>图鉴金币和永久收益加成</b>。',
          '<b>白天游击、晚上挂大车</b>：白天大家都在刷手机，派 <b>⚖️ 均衡车抢旺位</b>见好就收，或把 <b>🛡️ 稳健车藏进 2/3 号低调位</b>安心摸鱼；睡前再把 <b>⚡ 激进车</b>开出去挂通宵。',
          '<b>学会「养鱼」别秒举报</b>：刚到举报门槛的车赏金又少又容易翻车，忍一忍等它长成大肥鱼，白天必成、赏金也厚得多。',
          '<b>善用筛选与一键「定位」</b>：「朋友列表」顶部可一键筛出<b>空位优先 / 可举报 / 曾贴过我 / 曾举报过我</b>；逛别人家时右侧能看到对方每辆车在哪，点<b>「定位 ↗」</b>直接上门反击。',
          '<b>满载记得收菜</b>：停满 8 小时收益不再涨，超时罚金还会继续飙，看到「已满载」提示记得顺手点<b>「一键回库」</b>！',
          '<b>睡前顺手约代驾</b>：停车时就能约 4 / 6 / 8 小时后自动回库，每天 2 次，只收这一趟收益的 12%——睡着了也不怕车挂穿、罚金飙升。'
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
          if (!d.latest) return toast('暂无更新公告');
          openAnnouncementModal(d.latest, d.history || [], { markSeenOnClose: d.shouldShow });
        } catch (err) { toast(errorMessage(err), true); }

    } },
  ];

  return { clicks, checkAnnouncementAndBriefing };
}
