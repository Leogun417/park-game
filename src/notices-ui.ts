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

  function renderReleaseSections(rel: Release) {
    const summaryHtml = (rel.sections || []).map(sec =>
      '<div class="release-section"><h3>' + esc(sec.heading) + '</h3><ul>' +
      (sec.items || []).map(line => '<li>' + esc(line) + '</li>').join('') +
      '</ul></div>'
    ).join('');
    const detailsHtml = (rel.details || []).length
      ? '<div class="release-details">' +
        (rel.details || []).map(box =>
          '<details class="release-detail-box"><summary>' + esc(box.title) + '</summary><ul>' +
          (box.items || []).map(line => '<li>' + esc(line) + '</li>').join('') +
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

  const clicks = [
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
