import { $, $$, errorMessage, formField, formatDateTime } from './ui-dom.js';
import { escapeMarkup as esc, showcaseVehicleImage as carImg } from './parking-scene.js';
import type { UiServices } from './ui-services.js';

function localDateTimeValue(timestamp: number) {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function createAdminUi({
  api, closeModal, loadAll, openModal, setAuthTab, state, toast, authMsg
}: Pick<UiServices,
  'api' | 'closeModal' | 'loadAll' | 'openModal' | 'setAuthTab' | 'state' | 'toast' | 'authMsg'
>) {
  const ADMIN_ACTIONS = [
    { id: 'rename', label: '修改用户名', hint: '管理员可无限制帮单个玩家修改登录用户名（不消耗其自助改名机会，原 4 位 PIN 不变）。' },
    { id: 'adjust', label: '调整金币', hint: '给每位玩家应用同一个金币增减数额。' },
    { id: 'gift', label: '送车', hint: '车辆直接入库，金币保持原值；支持永久赠送或选择截止时间发放限时体验车（到期自动结算收益并回收，不可卖出）。' },
    { id: 'renew', label: '体验车时间重设', hint: '为所选玩家现有的限时体验车重新设置截止时间（可提前也可延后）；可指定车型，新截止时间需晚于当前时间。' },
    { id: 'settle', label: '立即结算', hint: '立即更新这些玩家的停车挂账收益。车辆离场时收益进入钱包。' },
    { id: 'reset-pin', label: '重置 PIN', hint: '玩家下次登录时需要重新设置 PIN。' },
    { id: 'kick', label: '强制踢下线', hint: '立即吊销该玩家全部登录态并断开实时连接，不影响账号数据。' },
    { id: 'ban', label: '封禁账号', hint: '彻底暂停账号（结算回库并吊销登录态），玩家无法通过重新登录自动解封，仅管理员可解封。' },
    { id: 'unban', label: '解除封禁', hint: '将已封禁账号恢复为正常状态，允许玩家重新登录。' },
    { id: 'archive', label: '封存账号', hint: '封存后保留该玩家全部数据，但其他玩家将无法访问其车场与榜单；该玩家重新登录上线后会自动解封恢复正常。' },
    { id: 'unarchive', label: '解封账号', hint: '立即解除封存状态，恢复其他玩家对该账号的正常访问。' },
    { id: 'reset', label: '重置玩家', hint: '清空所选玩家的金币、车辆和流水，重新发放初始车辆与车位。' },
    { id: 'delete', label: '删除账号', hint: '永久删除所选玩家的账号、金币、车辆、车位、流水和登录态。' }
  ];

  const WX_TPL_LABELS: Record<string, string> = {
    BIG_TICKET: '车被贴条', REVENGE_TICKET: '宿敌复仇贴条', BIG_REPORT: '车被举报拖走',
    REPORT_FAIL: '举报翻车播报', REPORT_DRIFT: '车甩尾躲过举报', SHIELD_BLOCK: '护盾挡下举报',
    CONE_LOCK: '空位被路霸锁', VALET_RETURN: '预约代驾已回库', REPORT_REWARD: '每日举报分红',
    GAME_UPDATE: '游戏更新提醒'
  };
  let wxTplState: { ok?: boolean; types?: string[]; templates?: Record<string, string>;
    credentials?: { callbackToken: string; appId: string; appSecret: string; gameUrl: string } } | null = null;
  let securityState: {
    suspects: { playerId: string; username: string; status: string; score: number; tier: string; lastIp: string; lastUa: string; sseConnected: boolean; recentSignals: { type: string; at: number; delta: number }[] }[];
    events: { id: string; username: string; eventType: string; riskDelta: number; ip: string; path: string; detailJson: string; createdAt: number }[];
  } | null = null;

  async function loadAdmin() {
    try {
      state.overview = await api('/api/admin/overview');
    } catch (e) {
      state.overview = null;
    }
    try {
      securityState = await api('/api/admin/security') as typeof securityState;
    } catch (e) {
      securityState = null;
    }
    try {
      wxTplState = await api('/api/admin/wx-templates');
    } catch (e) {
      wxTplState = null;
    }
    renderAdminPage();
  }

  function refreshAdminView() {
    return $('#admin-page').classList.contains('hidden') ? loadAll() : loadAdmin();
  }

  function showAdminPage() {
    $('#auth').classList.add('hidden');
    $('#app').classList.add('hidden');
    $('#admin-page').classList.remove('hidden');
    loadAdmin();
  }

  function hideAdminPage() {
    $('#admin-page').classList.add('hidden');
    if (state.token && state.me) {
      $('#app').classList.remove('hidden');
      loadAll();
    } else {
      $('#auth').classList.remove('hidden');
      setAuthTab('enter');
    }
  }

  async function copyCode(code: string, message = '已复制邀请码') {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      toast(message);
    } catch (e) {
      toast('复制失败，请长按选中手动复制', true);
    }
  }

  function adminActionOptions(placeholder: string) {
    return '<option value="">' + esc(placeholder) + '</option>' +
      ADMIN_ACTIONS.map(action => '<option value="' + action.id + '">' + action.label + '</option>').join('');
  }

  function syncAdminSelection() {
    const total = state.overview?.players.length || 0;
    const checked = state.adminSelected.size;
    const selectAll = $<HTMLInputElement>('#adm-select-all');
    if (selectAll) {
      selectAll.checked = total > 0 && checked === total;
      selectAll.indeterminate = checked > 0 && checked < total;
    }
    $('#adm-selection').textContent = '已选 ' + checked + ' 位玩家';
    const action = $<HTMLSelectElement>('#adm-batch-action');
    action.disabled = !checked;
    $<HTMLButtonElement>('#adm-batch-open').disabled = !checked || !action.value;
  }

  function renderWxTemplates() {
    const box = $('#adm-wx-templates');
    if (!box) return;
    const st = wxTplStateSafe();
    if (!st) {
      box.innerHTML = '<div class="empty-state">配置不可用</div>';
      return;
    }
    const cred: Record<string, string> = st.credentials || { callbackToken: '', appId: '', appSecret: '', gameUrl: '' };
    const credField = (label: string, key: string, placeholder: string) =>
      '<label style="display:flex;align-items:center;gap:10px;margin:6px 0">' +
      '<span style="min-width:120px">' + label + '</span>' +
      '<input class="inline-input" style="flex:1;min-width:0" data-wx-cred="' + key + '" value="' + esc(cred[key] || '') + '" placeholder="' + placeholder + '"></label>';
    box.innerHTML =
      credField('回调 Token', 'callbackToken', '与测试号接口配置里填的一致') +
      credField('appID', 'appId', '测试号 appID') +
      credField('appSecret', 'appSecret', '测试号 appSecret（留空回退环境变量）') +
      credField('跳转地址', 'gameUrl', '模板卡片点击跳转，如 http://IP:8080/') +
      '<div class="sub" style="margin:10px 0 2px">关注二维码（玩家绑定弹窗直接展示，扫码即关注）</div>' +
      '<div class="actions" style="align-items:center">' +
      '<img id="adm-wx-qr-img" src="/api/wx-qr?t=' + Date.now() + '" alt="关注二维码" ' +
      'style="width:120px;height:120px;border:1px solid #dcc793">' +
      '<button class="btn" id="adm-wx-qr-gen" type="button">生成/刷新二维码</button>' +
      '</div>' +
      '<div class="sub" style="margin:10px 0 2px">模板 ID（留空回退环境变量）</div>' +
      (st.types || []).map(t =>
        '<label style="display:flex;align-items:center;gap:10px;margin:6px 0">' +
        '<span style="min-width:120px">' + esc(WX_TPL_LABELS[t] || t) + '</span>' +
        '<input class="inline-input" style="flex:1;min-width:0" data-wx-tpl="' + esc(t) + '" value="' + esc(st.templates[t] || '') + '" placeholder="留空回退环境变量"></label>').join('');
    const qrImg = box.querySelector<HTMLImageElement>('#adm-wx-qr-img');
    if (qrImg) {
      qrImg.addEventListener('error', () => {
        qrImg.replaceWith(document.createTextNode('尚未生成，点右侧按钮生成'));
      }, { once: true });
    }
  }

  function wxTplStateSafe(): { types: string[]; templates: Record<string, string>;
      credentials?: { callbackToken: string; appId: string; appSecret: string; gameUrl: string } } | null {
    return wxTplState && Array.isArray(wxTplState.types) ? wxTplState as { types: string[]; templates: Record<string, string>;
      credentials?: { callbackToken: string; appId: string; appSecret: string; gameUrl: string } } : null;
  }

  function renderAdminEvents() {
    const box = $('#adm-events');
    if (!box) return;
    const list = state.overview?.events || [];
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">暂无配置活动</div>';
      return;
    }
    box.innerHTML = list.map(ev => {
      const statusText = ev.activeNow ? '🟢 进行中' : ev.enabled ? '⏳ 未到时段/已结束' : '⛔ 已手动关闭';
      return '<div class="dispatch-active-row" style="margin:6px 0"><div><strong>' + esc(ev.name) + '</strong> ' +
        '<span class="badge ' + (ev.activeNow ? 'parked' : 'idle') + '">' + statusText + '</span>' +
        '<div class="sub">' + esc(ev.banner) + '</div>' +
        '<div class="sub">时段：' + esc(formatDateTime(ev.startAt)) + ' ～ ' + esc(formatDateTime(ev.endAt)) + '</div></div>' +
        '<button type="button" class="btn ' + (ev.enabled ? 'danger' : 'primary') + '" data-toggle-event="' + esc(ev.id) + '" data-event-next="' + (ev.enabled ? '0' : '1') + '">' +
        (ev.enabled ? '暂停/关闭活动' : '开启活动') + '</button></div>';
    }).join('');
  }

  function renderAdminSecurity() {
    const box = $('#adm-security');
    if (!box) return;
    if (!securityState) {
      box.innerHTML = '<div class="empty-state">安全监控数据不可用</div>';
      return;
    }
    const { suspects, events } = securityState;
    const suspectHtml = suspects.length
      ? '<table><thead><tr><th>玩家</th><th>风险分/等级</th><th>SSE</th><th>最近 IP / UA</th><th>命中信号</th><th>处置</th></tr></thead><tbody>' +
        suspects.map(s => {
          const sigs = s.recentSignals.map(x => esc(x.type) + '(+' + x.delta + ')').join('、') || '-';
          return '<tr><td><strong>' + esc(s.username) + '</strong></td>' +
            '<td><span class="badge">' + s.score + ' · ' + esc(s.tier) + '</span></td>' +
            '<td>' + (s.sseConnected ? '在线' : '离线') + '</td>' +
            '<td><small>' + esc(s.lastIp || '-') + '<br>' + esc((s.lastUa || '-').slice(0, 48)) + '</small></td>' +
            '<td><small>' + sigs + '</small></td>' +
            '<td><button type="button" class="btn" data-sec-act="kick" data-sec-pid="' + esc(s.playerId) + '">踢下线</button> ' +
            '<button type="button" class="btn danger" data-sec-act="ban" data-sec-pid="' + esc(s.playerId) + '">封禁</button> ' +
            '<button type="button" class="btn" data-sec-act="clear" data-sec-pid="' + esc(s.playerId) + '">清零</button></td></tr>';
        }).join('') + '</tbody></table>'
      : '<div class="sub">当前无异常风险账号。</div>';

    const eventHtml = events.length
      ? '<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">最近安全审计事件（' + events.length + ' 条）</summary>' +
        '<div style="max-height:260px;overflow:auto;margin-top:6px"><table><thead><tr><th>时间</th><th>玩家</th><th>事件</th><th>风险变化</th><th>IP</th><th>路径</th></tr></thead><tbody>' +
        events.slice(0, 30).map(ev =>
          '<tr><td><small>' + esc(formatDateTime(ev.createdAt)) + '</small></td>' +
          '<td>' + esc(ev.username) + '</td>' +
          '<td><small>' + esc(ev.eventType) + '</small></td>' +
          '<td>' + (ev.riskDelta > 0 ? '+' + ev.riskDelta : String(ev.riskDelta)) + '</td>' +
          '<td><small>' + esc(ev.ip || '-') + '</small></td>' +
          '<td><small>' + esc(ev.path || '-') + '</small></td></tr>'
        ).join('') + '</tbody></table></div></details>'
      : '';
    box.innerHTML = suspectHtml + eventHtml;
  }

  function renderAdminPage() {
    const codesBox = $('#adm-codes');
    const playersBox = $('#adm-players');
    renderAdminSecurity();
    renderWxTemplates();
    renderAdminEvents();
    if (!state.overview) {
      state.adminSelected.clear();
      $<HTMLButtonElement>('#adm-copy-unused').disabled = true;
      codesBox.innerHTML = '<div class="empty-state">加载中…</div>';
      playersBox.innerHTML = '<div class="empty-state">加载中…</div>';
      syncAdminSelection();
      return;
    }

    const all = state.overview.invites || [];
    const unused = all.filter(i => !i.usedBy);
    $('#adm-unused').textContent = String(unused.length);
    $('#adm-used').textContent = String(all.length - unused.length);
    $<HTMLButtonElement>('#adm-copy-unused').disabled = !unused.length;

    // 新的排前面，最多渲染 200 个避免 DOM 膨胀
    const shown = all.slice(-200).reverse();
    codesBox.innerHTML = shown.length
      ? shown.map(i => '<span class="code-box' + (i.usedBy ? ' used' : '') + '" data-code="' + esc(i.code) + '"' +
        ' title="' + (i.usedBy ? '已被使用' : '点击复制') + '">' + esc(i.code) + '</span>').join('')
      : '<div class="empty-state">还没有邀请码，点上面「生成邀请码」</div>';

    const players = state.overview.players || [];
    const activeIds = new Set(players.map(p => p.id));
    for (const id of state.adminSelected) {
      if (!activeIds.has(id)) state.adminSelected.delete(id);
    }
    if (!players.length) {
      playersBox.innerHTML = '<div class="empty-state">还没有玩家</div>';
    } else {
      const options = adminActionOptions('选择操作');
      playersBox.innerHTML = '<table><thead><tr>' +
        '<th><input type="checkbox" id="adm-select-all" aria-label="全选玩家"></th>' +
        '<th>昵称</th><th>状态</th><th>金币</th><th>车辆</th><th>占车位</th><th>操作</th></tr></thead><tbody>' +
        players.map(p => {
          const archived = p.status === 'archived';
          const banned = p.status === 'banned';
          return '<tr' + ((archived || banned) ? ' class="adm-row-archived"' : '') + '><td><input type="checkbox" data-admin-player="' + esc(p.id) +
            '" aria-label="选择 ' + esc(p.nickname) + '"' + (state.adminSelected.has(p.id) ? ' checked' : '') + '></td>' +
            '<td>' + esc(p.nickname) + '</td><td>' +
            (banned ? '<span class="badge danger">已封禁</span>' : archived ? '<span class="badge">已封存</span>' : '<span class="hint">正常</span>') +
            '</td><td>' + p.coins.toLocaleString('zh-CN') + '</td><td>' +
            p.carCount + (p.tempCarCount ? ' <small>(含' + p.tempCarCount + '体验)</small>' : '') + '</td><td>' + p.usedSlots + '/3</td>' +
            '<td><select class="admin-row-action" data-admin-row="' + esc(p.id) + '" aria-label="' +
            esc(p.nickname) + '的管理操作">' + options + '</select></td></tr>';
        }).join('') +
        '</tbody></table>';
    }
    syncAdminSelection();
  }

  function openAdminAction(actionId: string, playerIds: ReadonlySet<string>) {
    const action = ADMIN_ACTIONS.find(item => item.id === actionId);
    const overview = state.overview;
    if (!overview) return;
    const players = overview.players.filter(p => playerIds.has(p.id));
    if (!action || !players.length) return;
    const isRename = actionId === 'rename';
    if (isRename && players.length !== 1) {
      toast('修改用户名一次只能选择 1 位玩家', true);
      return;
    }
    const isDelete = actionId === 'delete';
    const isGift = actionId === 'gift';
    const isRenew = actionId === 'renew';
    const giftModels = overview.models || [];
    const now = Date.now();
    const latestTempExpiry = Math.max(0, ...players.map(p => p.tempCarMaxExpiresAt || 0));
    const expected = isDelete ? (players.length === 1 ? players[0].nickname : '确认删除') : '';
    let fields = '';
    if (isRename) {
      fields = '<label class="dialog-field">新用户名（1–12 字）<input name="username" maxlength="12" value="' +
        esc(players[0].nickname) + '" autocomplete="off" required></label>';
    } else if (actionId === 'adjust') {
      fields = '<label class="dialog-field">每人调整金币<input type="number" name="amount" step="1" ' +
        'placeholder="正数加金币，负数扣金币" required></label>';
    } else if (isGift) {
      fields = '<label class="dialog-field">车型<select name="modelId" required>' +
        '<option value="">请选择车型</option>' + giftModels.map(model =>
          '<option value="' + esc(model.id) + '">' + esc(model.name) + '（' + model.price.toLocaleString('zh-CN') + '）</option>').join('') +
        '</select></label><div class="admin-gift-preview hidden"></div>' +
        '<label class="dialog-field">每人赠送数量<input type="number" name="quantity" min="1" max="' +
        overview.maxPerModel + '" step="1" value="1" required></label>' +
        '<label class="dialog-field">赠送期限<select name="giftType">' +
        '<option value="permanent">永久赠送</option>' +
        '<option value="limited">限时体验 · 指定截止时间</option>' +
        '</select></label>' +
        '<label class="dialog-field hidden" id="adm-gift-deadline-wrap">截止时间（到期自动结算收益并回收）' +
        '<input type="datetime-local" name="expiresAt" value="' + localDateTimeValue(now + 86400000) +
        '" min="' + localDateTimeValue(now + 60000) + '"></label>';
    } else if (isRenew) {
      fields = '<label class="dialog-field">车型范围<select name="modelId">' +
        '<option value="">全部限时体验车</option>' + giftModels.map(model =>
          '<option value="' + esc(model.id) + '">' + esc(model.name) + '</option>').join('') +
        '</select></label>' +
        (latestTempExpiry > 0
          ? '<p class="admin-action-hint">所选玩家现有体验车最晚到期：' + formatDateTime(latestTempExpiry) + '（可设为更早或更晚，但须晚于当前时间）。</p>'
          : '<p class="admin-action-hint">所选玩家当前没有限时体验车。</p>') +
        '<label class="dialog-field">新的截止时间<input type="datetime-local" name="expiresAt" value="' +
        localDateTimeValue(latestTempExpiry > now ? latestTempExpiry : now + 86400000) +
        '" min="' + localDateTimeValue(now + 60000) + '" required></label>';
    } else if (isDelete) {
      fields = '<label class="dialog-field">输入「' + esc(expected) +
        '」确认删除<input name="confirmation" autocomplete="off" required></label>';
    }

    openModal(action.label, '<form id="admin-action-form">' +
      '<p class="admin-action-recipients">对象（' + players.length + ' 位）：' +
      players.map(p => esc(p.nickname)).join('、') + '</p>' +
      '<p class="admin-action-hint">' + action.hint + '</p>' + fields +
      '<p id="admin-action-error" class="msg hidden" role="alert"></p>' +
      '<footer class="parking-dialog-footer"><button class="dialog-action' +
      (isDelete || actionId === 'reset' ? ' danger' : '') + '">确认' + action.label + '</button></footer></form>');

    const form = $<HTMLFormElement>('#admin-action-form');
    const errorBox = $('#admin-action-error');
    const showError = (message: string) => {
      errorBox.textContent = message;
      errorBox.classList.remove('hidden');
    };
    if (isGift) {
      formField(form, 'modelId').onchange = (e) => {
        const model = giftModels.find(item => item.id === (e.target as HTMLSelectElement).value);
        const preview = form.querySelector('.admin-gift-preview');
        if (!preview) return;
        preview.innerHTML = model ? carImg(model, 'admin-gift-car', true) + '<strong>' + esc(model.name) + '</strong>' : '';
        preview.classList.toggle('hidden', !model);
      };
      formField(form, 'giftType').onchange = (e) => {
        const isLimited = (e.target as HTMLSelectElement).value === 'limited';
        $('#adm-gift-deadline-wrap').classList.toggle('hidden', !isLimited);
        formField(form, 'expiresAt').required = isLimited;
      };
    }
    form.onsubmit = async (event) => {
      event.preventDefault();
      errorBox.classList.add('hidden');
      const body: Record<string, unknown> = { action: actionId, playerIds: players.map(p => p.id) };
      if (isDelete && formField(form, 'confirmation').value.trim() !== expected) {
        showError('确认内容不匹配');
        return;
      }
      if (isRename) body.username = formField(form, 'username').value.trim();
      if (actionId === 'adjust') body.amount = Number(formField(form, 'amount').value);
      if (isGift) {
        body.modelId = formField(form, 'modelId').value;
        body.quantity = Number(formField(form, 'quantity').value);
        if (formField(form, 'giftType').value === 'limited') {
          const expiresAt = new Date(formField(form, 'expiresAt').value).getTime();
          if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
            showError('截止时间必须晚于当前时间');
            return;
          }
          body.expiresAt = expiresAt;
        } else {
          body.expiresAt = 0;
        }
      }
      if (isRenew) {
        body.modelId = formField(form, 'modelId').value;
        const expiresAt = new Date(formField(form, 'expiresAt').value).getTime();
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
          showError('截止时间必须晚于当前时间');
          return;
        }
        body.expiresAt = expiresAt;
      }
      const button = form.querySelector('button')!;
      button.disabled = true;
      try {
        const result = await api('/api/admin/players/batch', { method: 'POST', body });
        if (form.isConnected) closeModal();
        toast(isRename ? '已将「' + result.oldUsername + '」改名为「' + result.username + '」'
          : isGift ? ('已给 ' + result.count + ' 位玩家赠送 ' + result.giftedCount + ' 辆' +
            ((result.expiresAt ?? 0) > 0 ? '体验车（有效期至 ' + formatDateTime(result.expiresAt!) + '）' : '永久车'))
            : isRenew ? ('已将 ' + result.count + ' 位玩家的 ' + result.renewedCount + ' 辆体验车截止时间重设为 ' +
              formatDateTime(result.expiresAt!) + (result.modelName ? '（' + result.modelName + '）' : ''))
              : action.label + '完成 · ' + result.count + ' 位玩家');
        await refreshAdminView();
      } catch (error) {
        button.disabled = false;
        showError(errorMessage(error));
      }
    };
  }

  function bindControls() {
    $<HTMLFormElement>('#form-admin').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const body = Object.fromEntries(new FormData(form).entries());
      const btn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      btn.disabled = true;
      try {
        const d = await api('/api/admin/login', { method: 'POST', body });
        state.adminSelected.clear();
        state.adminToken = d.token;
        localStorage.setItem('q_admin_token', state.adminToken);
        form.reset();
        showAdminPage();
        toast('已进入管理台');
      } catch (err) {
        authMsg(errorMessage(err));
      } finally {
        btn.disabled = false;
      }
    };

    $<HTMLSelectElement>('#adm-batch-action').innerHTML = adminActionOptions('选择批量操作');
    $<HTMLSelectElement>('#adm-batch-action').onchange = syncAdminSelection;
    $('#adm-batch-open').onclick = () => openAdminAction($<HTMLSelectElement>('#adm-batch-action').value, state.adminSelected);
    $('#adm-copy-unused').onclick = () => {
      const codes = (state.overview?.invites ?? []).filter(item => !item.usedBy).map(item => item.code);
      copyCode(codes.join('\n'), '已复制 ' + codes.length + ' 个未用邀请码');
    };
    $('#adm-players').onchange = (event) => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return;
      if (field instanceof HTMLInputElement && field.id === 'adm-select-all') {
        state.adminSelected.clear();
        for (const checkbox of $$<HTMLInputElement>('[data-admin-player]')) {
          checkbox.checked = field.checked;
          if (field.checked) state.adminSelected.add(checkbox.dataset.adminPlayer!);
        }
      } else if (field instanceof HTMLInputElement && field.matches('[data-admin-player]')) {
        if (field.checked) state.adminSelected.add(field.dataset.adminPlayer!);
        else state.adminSelected.delete(field.dataset.adminPlayer!);
      } else if (field.matches('[data-admin-row]')) {
        const action = field.value;
        field.value = '';
        openAdminAction(action, new Set([field.dataset.adminRow!]));
      }
      syncAdminSelection();
    };

    $('#btn-admin-back').onclick = hideAdminPage;

    $('#adm-security').onclick = async (event) => {
      const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-sec-act]');
      if (!btn) return;
      const act = btn.dataset.secAct;
      const pid = btn.dataset.secPid;
      if (!act || !pid) return;
      btn.disabled = true;
      try {
        if (act === 'clear') {
          await api('/api/admin/security/clear', { method: 'POST', body: { playerId: pid } });
          toast('已清零风险分');
        } else {
          await api('/api/admin/players/batch', { method: 'POST', body: { action: act, playerIds: [pid] } });
          toast(act === 'ban' ? '已封禁该账号' : '已强制踢下线');
        }
        await loadAdmin();
      } catch (err) {
        btn.disabled = false;
        toast(errorMessage(err), true);
      }
    };

    $('#btn-admin-logout').onclick = async () => {
      state.adminSelected.clear();
      try { await api('/api/admin/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
      state.adminToken = '';
      localStorage.removeItem('q_admin_token');
      $('#admin-page').classList.add('hidden');
      if (state.token && state.me) {
        $('#app').classList.remove('hidden');
        loadAll();
      } else {
        $('#auth').classList.remove('hidden');
        setAuthTab('enter');
      }
      toast('已退出管理台');
    };
  }

  const clicks = [
    { selector: '.code-box[data-code]', run: (codeBox: HTMLButtonElement) => {
        copyCode(codeBox.dataset.code!);

    } },
    { selector: '#btn-open-admin', run: () => {
        showAdminPage();

    } },
    { selector: '#adm-gen', run: async () => {
        try {
          const n = Math.min(50, Math.max(1, Number($<HTMLInputElement>('#adm-count').value) || 1));
          const d = await api('/api/admin/invites', { method: 'POST', body: { count: n } });
          toast('生成 ' + d.codes.length + ' 个邀请码');
          await loadAdmin();
        } catch (err) { toast(errorMessage(err), true); }

    } },
    { selector: '#adm-settle', run: async () => {
        try {
          await api('/api/admin/settle', { method: 'POST', body: {} });
          toast('全员结算完成');
          await refreshAdminView();
        } catch (err) { toast(errorMessage(err), true); }

    } },
    { selector: '[data-toggle-event]', run: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        const eventId = btn.dataset.toggleEvent!;
        const enabled = btn.dataset.eventNext === '1';
        try {
          await api('/api/admin/events/toggle', { method: 'POST', body: { eventId, enabled } });
          toast(enabled ? '已开启活动' : '已关闭活动');
          await loadAdmin();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '#adm-wx-qr-gen', run: async () => {
        try {
          const d = await api('/api/admin/wx-qrcode', { method: 'POST', body: {} });
          toast('关注二维码已生成');
          renderWxTemplates();
        } catch (err) { toast(errorMessage(err), true); }

    } },
    { selector: '#adm-wx-save', run: async () => {
        const st = wxTplStateSafe();
        if (!st) return toast('模板配置尚未加载，无法保存', true);
        const templates: Record<string, string> = {};
        for (const t of st.types) {
          const input = $<HTMLInputElement>('[data-wx-tpl="' + t + '"]');
          if (input) templates[t] = input.value.trim();
        }
        const credentials: Record<string, string> = {};
        for (const key of ['callbackToken', 'appId', 'appSecret', 'gameUrl']) {
          const input = $<HTMLInputElement>('[data-wx-cred="' + key + '"]');
          if (input) credentials[key] = input.value.trim();
        }
        try {
          const d = await api('/api/admin/wx-templates', { method: 'POST', body: { templates, credentials } });
          wxTplState = { types: st.types, templates: d.templates || {}, credentials: d.credentials };
          renderWxTemplates();
          toast('微信通知配置已保存，即时生效');
        } catch (err) { toast(errorMessage(err), true); }

    } },
  ];

  return { bindControls, clicks, showAdminPage };
}
