import { $, $$, errorMessage, formField, isMobileUi } from './ui-dom.js';
import { escapeMarkup as esc } from './parking-scene.js';
import { createUiState } from './ui-state.js';
import type { UiServices } from './ui-services.js';

export function createAccountUi({
  api, checkAnnouncementAndBriefing, closeModal, loadAll, state, switchTab, sync, syncMuteUi, updateHeader, toast, openModal, scheduleRefresh, onReset
}: Pick<UiServices,
  'api' | 'checkAnnouncementAndBriefing' | 'closeModal' | 'loadAll' | 'state' | 'switchTab' | 'sync' | 'syncMuteUi' | 'updateHeader' | 'toast' | 'openModal' | 'scheduleRefresh'
> & { onReset?: () => void }) {
  let wxBindPollTimer: ReturnType<typeof setInterval> | null = null;
  function clearWxBindPoll() {
    if (wxBindPollTimer !== null) {
      clearInterval(wxBindPollTimer);
      wxBindPollTimer = null;
    }
  }
  function authMsg(msg: string) {
    $('#auth-msg').textContent = msg || '';
  }

  function setAuthTab(name: string) {
    $$('[data-auth]').forEach(b => b.classList.toggle('active', b.dataset.auth === name));
    ['enter', 'admin'].forEach(n => {
      $('#form-' + n).classList.toggle('hidden', n !== name);
    });
    authMsg('');
  }

  function localLogout() {
    clearWxBindPoll();
    localStorage.removeItem('q_token');
    localStorage.removeItem('q_admin_token');
    sync.stop();
    closeModal();
    const keepMuted = state.muted;
    Object.assign(state, createUiState());
    state.muted = keepMuted;
    onReset?.();
    $('#app').classList.add('hidden');
    $('#admin-page').classList.add('hidden');
    $('#auth').classList.remove('hidden');
  }

  async function enterApp() {
    const sessionToken = state.token;
    state.currentTab = 'home';
    await loadAll();
    if (state.token !== sessionToken || !state.me) {
      throw new Error('登录已过期');
    }
    $('#auth').classList.add('hidden');
    $('#admin-page').classList.add('hidden');
    $('#app').classList.remove('hidden');
    updateHeader();
    syncMuteUi();
    switchTab('home');
    sync.start();
    checkAnnouncementAndBriefing();
  }

  const WX_NOTIFY_TYPES = [
    { key: 'BIG_TICKET', label: '车被贴条' },
    { key: 'REVENGE_TICKET', label: '宿敌复仇贴条' },
    { key: 'BIG_REPORT', label: '车被举报拖走' },
    { key: 'REPORT_FAIL', label: '举报翻车播报' },
    { key: 'REPORT_DRIFT', label: '车甩尾躲过举报' },
    { key: 'SHIELD_BLOCK', label: '护盾挡下举报' },
    { key: 'CONE_LOCK', label: '空位被路霸锁' },
    { key: 'VALET_RETURN', label: '预约代驾已回库' },
    { key: 'REPORT_REWARD', label: '每日举报分红' },
    { key: 'GAME_UPDATE', label: '游戏更新提醒' }
  ];

  // 设置页分类页签：一次只看一类，避免全部堆一屏
  const SETTINGS_CATS = [
    { id: 'account', label: '👤 账号' },
    { id: 'notify', label: '🔔 通知' },
    { id: 'sound', label: '🔊 偏好' },
    { id: 'help', label: '📖 帮助' }
  ];
  let settingsCat = 'account';

  function renderSettings() {
    if (!state.me) return;
    if (!SETTINGS_CATS.some(c => c.id === settingsCat)) settingsCat = 'account';
    const uname = state.me.username || state.me.nickname;
    const wxNotifyOff = state.me.wxNotifyOff || [];
    const canRename = state.me.canChangeUsername ?? !(state.me.usernameChanged >= 1);
    if (!isMobileUi()) {
      // PC：沿用 main 的堆叠卡片设置页（控件 id 与事件绑定保持不变）
      const pcRenameBlock = canRename
        ? '<div class="sub">当前登录用户名：<b>' + esc(uname) + '</b>（新版开放 <b>1 次</b>自助改名机会，修改后登录用新用户名，原 4 位 PIN 不变）</div>' +
          '<div class="actions"><input id="new-username" class="inline-input wide" maxlength="12" placeholder="输入新用户名（1–12字）" value="' + esc(uname) + '">' +
          '<button class="btn primary" id="btn-change-username">修改用户名 (仅1次)</button></div>'
        : '<div class="sub">登录用户名（已使用改名机会，如需再改请联系管理员）：<b>' + esc(uname) + '</b></div>';
      const pcNotifyChecks = WX_NOTIFY_TYPES.map(t =>
        '<label style="display:inline-flex;align-items:center;gap:4px;margin:4px 10px 4px 0;white-space:nowrap">' +
        '<input type="checkbox" class="wx-type-check" data-wxtype="' + t.key + '"' +
        (wxNotifyOff.includes(t.key) ? '' : ' checked') + '>' + t.label + '</label>').join('');
      $('#tab-settings').innerHTML =
        '<h2>设置</h2><div class="card" style="max-width:460px">' +
        '<div class="title">登录用户名（身份标识）</div>' +
        pcRenameBlock +
        '</div>' +
        '<div class="card" style="max-width:460px;margin-top:12px">' +
        '<div class="title">停车场名称</div>' +
        '<div class="sub">可随时修改（最多 16 字，留空恢复默认“' + esc(uname) + '的停车场”）</div>' +
        '<div class="actions"><input id="new-park-name" class="inline-input wide" maxlength="16" placeholder="' + esc(uname) + '的停车场" value="' + esc(state.me.parkName || '') + '">' +
        '<button class="btn primary" id="btn-park-name">保存</button></div>' +
        '</div>' +
        '<div class="card" style="max-width:460px;margin-top:12px">' +
        '<div class="title">修改登录 PIN</div>' +
        '<div class="sub">输入当前 4 位 PIN 并设置新 PIN</div>' +
        '<form id="form-change-pin" class="settings-pin-form">' +
        '<input name="oldPin" type="password" inputmode="numeric" maxlength="4" placeholder="当前 PIN" required>' +
        '<input name="newPin" type="password" inputmode="numeric" maxlength="4" placeholder="新 4 位 PIN" required>' +
        '<input name="confirmPin" type="password" inputmode="numeric" maxlength="4" placeholder="确认新 PIN" required>' +
        '<button class="btn primary" type="submit">更新 PIN</button></form></div>' +
        '<div class="card" style="max-width:460px;margin-top:12px">' +
        '<div class="title">微信通知 <span class="badge ' + (state.me.wxBound ? 'idle">已绑定 ✓' : 'warn">未绑定') + '</span></div>' +
        '<div class="sub" id="settings-wx-state">' +
        (state.me.wxBound
          ? '当前：<b>已绑定</b>微信。被贴条、被举报、空位被锁、举报分红会通过公众号私信提醒。'
          : '绑定后，被贴条、被举报、空位被锁、举报分红会通过公众号（房主的测试号）私信提醒到微信。') + '</div>' +
        '<div class="sub" style="margin-top:10px">提醒类型（勾选 = 接收）</div>' +
        '<div>' + pcNotifyChecks + '</div>' +
        '<div class="actions">' +
        '<button type="button" class="btn primary" id="btn-wechat-bind">' + (state.me.wxBound ? '重新绑定' : '绑定微信') + '</button>' +
        (state.me.wxBound ? '<button type="button" class="btn" id="btn-wechat-unbind">解绑</button>' : '') +
        '<button type="button" class="btn" id="btn-wechat-prefs">保存提醒偏好</button>' +
        '</div></div>' +
        '<div class="card" style="max-width:460px;margin-top:12px">' +
        '<div class="title">音效设置</div>' +
        '<div class="sub" id="settings-mute-state">' +
        (state.muted ? '当前：已静音（点击开启进出场提示音）' : '当前：已开启（停车与离场播放提示音）') + '</div>' +
        '<div class="actions"><button type="button" class="btn" id="btn-toggle-mute">' +
        (state.muted ? '开启音效' : '关闭音效') + '</button></div></div>' +
        '<div class="card" style="max-width:460px;margin-top:12px">' +
        '<div class="title">玩法教学与更新公告</div>' +
        '<div class="sub">' + (state.announcementState?.latest ? '当前版本 v' + esc(state.announcementState.latest.version) + ' · ' + esc(state.announcementState.latest.date) + ' · 随时重温新手教程与版本变动' : '随时查看新手玩法教学与最新更新内容') + '</div>' +
        '<div class="actions"><button type="button" class="btn primary" id="btn-view-guide">📖 玩法教学</button>' +
        '<button type="button" class="btn" id="btn-view-announcement">📜 更新公告</button></div></div>' +
        (state.adminToken ? '<div class="card" style="max-width:460px;margin-top:12px"><div class="title">管理台</div>' +
          '<div class="sub">生成邀请码、批量管理、赠送车辆</div>' +
          '<div class="actions"><button class="btn" id="btn-open-admin">进入管理台</button></div></div>' : '');
      return;
    }
    // 移动端：分类页签 + 面板，一次只看一类，避免全部堆一屏
    const renameBlock = canRename
      ? '<div class="sub">新版开放 <b>1 次</b>自助改名机会，修改后登录用新用户名，原 4 位 PIN 不变。</div>' +
        '<div class="actions"><input id="new-username" class="inline-input wide" maxlength="12" placeholder="输入新用户名（1–12字）" value="' + esc(uname) + '">' +
        '<button class="btn primary" id="btn-change-username">修改用户名 (仅1次)</button></div>'
      : '<div class="sub">已使用改名机会，如需再改请联系管理员。</div>';
    const notifyRows = WX_NOTIFY_TYPES.map(t =>
      '<label class="notify-row"><span>' + t.label + '</span><span class="switch">' +
      '<input type="checkbox" class="wx-type-check" data-wxtype="' + t.key + '"' +
      (wxNotifyOff.includes(t.key) ? '' : ' checked') + '><i></i></span></label>').join('');
    const pane = (id: string, html: string) =>
      '<div class="settings-pane' + (settingsCat === id ? '' : ' hidden') + '" data-settings-pane="' + id + '">' + html + '</div>';
    const cats = $('#tab-settings').innerHTML =
      '<div class="sub-tabs settings-cats" role="tablist" aria-label="设置分类">' +
      SETTINGS_CATS.map(c =>
        '<button type="button" class="sub-tab' + (settingsCat === c.id ? ' active' : '') + '" data-settings-cat="' + c.id + '"' +
        ' role="tab" aria-selected="' + String(settingsCat === c.id) + '">' + c.label + '</button>').join('') +
      '</div>' +
      pane('account',
        '<div class="card">' +
        '<div class="settings-identity"><span class="settings-avatar">' + esc([...uname][0] || '车') + '</span>' +
        '<div><b class="settings-uname">' + esc(uname) + '</b><div class="sub">登录用户名 · 身份标识</div></div></div>' +
        renameBlock +
        '</div>' +
        '<div class="card">' +
        '<div class="settings-card-head"><b>🅿️ 停车场名称</b></div>' +
        '<div class="sub">可随时修改（最多 16 字，留空恢复默认「' + esc(uname) + '的停车场」）</div>' +
        '<div class="actions"><input id="new-park-name" class="inline-input wide" maxlength="16" placeholder="' + esc(uname) + '的停车场" value="' + esc(state.me.parkName || '') + '">' +
        '<button class="btn primary" id="btn-park-name">保存</button></div>' +
        '</div>' +
        '<div class="card">' +
        '<div class="settings-card-head"><b>🔑 修改登录 PIN</b></div>' +
        '<div class="sub">输入当前 4 位 PIN 并设置新 PIN</div>' +
        '<form id="form-change-pin" class="settings-pin-form">' +
        '<input name="oldPin" type="password" inputmode="numeric" maxlength="4" placeholder="当前 PIN" required>' +
        '<input name="newPin" type="password" inputmode="numeric" maxlength="4" placeholder="新 4 位 PIN" required>' +
        '<input name="confirmPin" type="password" inputmode="numeric" maxlength="4" placeholder="确认新 PIN" required>' +
        '<button class="btn primary" type="submit">更新 PIN</button></form></div>') +
      pane('notify',
        '<div class="card">' +
        '<div class="sub" id="settings-wx-state">' +
        (state.me.wxBound
          ? '已绑定微信，提醒将私信推送到公众号。'
          : '绑定微信后，贴条、举报等提醒会私信推送。') + '</div>' +
        '<div class="sub" style="margin-top:10px">提醒类型（开关 = 接收）</div>' +
        '<div class="notify-grid">' + notifyRows + '</div>' +
        '<div class="actions">' +
        '<button type="button" class="btn primary" id="btn-wechat-bind">' + (state.me.wxBound ? '重新绑定' : '绑定微信') + '</button>' +
        (state.me.wxBound ? '<button type="button" class="btn" id="btn-wechat-unbind">解绑</button>' : '') +
        '<button type="button" class="btn" id="btn-wechat-prefs">保存提醒偏好</button>' +
        '</div></div>') +
      pane('sound',
        '<div class="card">' +
        '<div class="settings-row-between"><span>进出场提示音</span>' +
        '<label class="switch"><input type="checkbox" id="mute-switch"' + (state.muted ? '' : ' checked') + '><i></i></label></div>' +
        '<div class="sub" id="settings-mute-state">' +
        (state.muted ? '当前：已静音（点击开启进出场提示音）' : '当前：已开启（停车与离场播放提示音）') + '</div></div>') +
      pane('help',
        '<div class="card">' +
        '<div class="sub">' + (state.announcementState?.latest ? '当前版本 v' + esc(state.announcementState.latest.version) + ' · ' + esc(state.announcementState.latest.date) + ' · 随时重温新手教程与版本变动' : '随时查看新手玩法教学与最新更新内容') + '</div>' +
        '<div class="actions"><button type="button" class="btn primary" id="btn-view-guide">📖 玩法教学</button>' +
        '<button type="button" class="btn" id="btn-view-announcement">📜 更新公告</button></div></div>' +
        (state.adminToken ? '<div class="card"><div class="settings-card-head"><b>🛠️ 管理台</b></div>' +
          '<div class="sub">生成邀请码、批量管理、赠送车辆</div>' +
          '<div class="actions"><button class="btn" id="btn-open-admin">进入管理台</button></div></div>' : ''));
    void cats;
  }

  function bindControls() {
    $$('[data-auth]').forEach(button => {
      button.onclick = () => {
        const tab = button.dataset.auth;
        if (tab) setAuthTab(tab);
      };
    });
    let pinSetupMode = false;
    const pinLabel = $<HTMLInputElement>('#pin-label input');
    $<HTMLFormElement>('#form-enter').addEventListener('input', () => {
      const body = Object.fromEntries(new FormData($<HTMLFormElement>('#form-enter')).entries());
      const isNew = !!String(body.inviteCode || '').trim();
      pinLabel.placeholder = pinSetupMode ? '设定 4 位数字 PIN'
        : isNew ? '新朋友在此设定你的 4 位 PIN' : '输入你的 4 位数字 PIN';
      $('#enter-btn').textContent = pinSetupMode ? '设置 PIN 并进入' : '进入';
    });
    $<HTMLFormElement>('#form-enter').onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement).entries());
      const isNew = !!String(body.inviteCode || '').trim();
      try {
        const path = pinSetupMode ? '/api/auth/setup-pin' : isNew ? '/api/auth/register' : '/api/auth/login';
        const d = await api(path, { method: 'POST', body });
        state.token = d.token;
        localStorage.setItem('q_token', state.token);
        pinSetupMode = false;
        await enterApp();
        toast(isNew && !pinSetupMode ? '欢迎加入，先去抢个车位吧' : '欢迎回来');
      } catch (err) {
        if (errorMessage(err) === 'NEED_PIN_SETUP') {
          // 老玩家首次在新环境登录：锁定用户名，转入补设 PIN 模式
          pinSetupMode = true;
          $<HTMLInputElement>('#form-enter input[name="username"]').readOnly = true;
          $('#form-enter input[name="inviteCode"]').closest('label')?.classList.add('hidden');
          pinLabel.focus();
          authMsg('该用户名首次在此设备登录，请设置 4 位 PIN 后进入');
          return;
        }
        authMsg(errorMessage(err));
      }
    };

    $('#btn-logout').onclick = async () => {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
      localLogout();
    };

    // 设置页音效开关（开关状态 = 开启音效；设置页内容每次渲染重建，走委托）
    document.addEventListener('change', e => {
      const sw = e.target instanceof HTMLInputElement ? e.target : null;
      if (!sw || sw.id !== 'mute-switch') return;
      state.muted = !sw.checked;
      syncMuteUi();
    });

    document.addEventListener('submit', async (e) => {
      if (!(e.target instanceof HTMLFormElement) || e.target.id !== 'form-change-pin') return;
      e.preventDefault();
      const form = e.target;
      const oldPin = formField(form, 'oldPin').value.trim();
      const newPin = formField(form, 'newPin').value.trim();
      const confirmPin = formField(form, 'confirmPin').value.trim();
      if (!/^\d{4}$/.test(newPin)) return toast('新 PIN 需为 4 位数字', true);
      if (newPin !== confirmPin) return toast('两次输入的新 PIN 不一致', true);
      const btn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      btn.disabled = true;
      try {
        await api('/api/me/pin', { method: 'POST', body: { oldPin, newPin } });
        form.reset();
        toast('PIN 已修改，下次登录请使用新 PIN');
      } catch (err) {
        toast(errorMessage(err), true);
      } finally {
        btn.disabled = false;
      }
    });
  }

  const clicks = [
    { selector: '[data-settings-cat]', run: (btn: HTMLButtonElement) => {
        settingsCat = btn.dataset.settingsCat || 'account';
        renderSettings();
    } },
    { selector: '#btn-change-username', run: async (btn: HTMLButtonElement) => {
        // 移动端抽屉克隆了 #tab-settings 到 #sheet-body，必须从当前点击按钮所在容器取值，
        // 避免全局 querySelector 命中隐藏原节点里的旧用户名
        const scope = btn.closest('#sheet-body, #tab-settings') || document;
        const nextName = (scope.querySelector<HTMLInputElement>('#new-username')?.value || '').trim().slice(0, 12);
        const curName = state.me?.username || state.me?.nickname || '';
        if (!nextName) return toast('请输入新用户名（1–12 字）', true);
        if (nextName === curName) return toast('新用户名不能与当前用户名相同', true);
        openModal('确认修改登录用户名',
          '<p>确定将登录用户名从 <b>「' + esc(curName) + '」</b> 修改为 <b>「' + esc(nextName) + '」</b> 吗？</p>' +
          '<p class="vehicle-status-note">每人仅有 <b>1 次</b>自助修改机会；修改后下次登录请使用新用户名，原有 4 位 PIN 保持不变。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="rename-cancel">再想想</button>' +
          '<button type="button" class="dialog-action" id="rename-confirm">确认修改</button></footer>');
        $('#rename-cancel').onclick = closeModal;
        $('#rename-confirm').onclick = async (ev) => {
          const confirmBtn = ev.currentTarget as HTMLButtonElement;
          confirmBtn.disabled = true;
          try {
            const d = await api('/api/me/username', { method: 'POST', body: { username: nextName } });
            state.me = d.player;
            closeModal();
            updateHeader();
            renderSettings();
            toast('用户名已修改为「' + state.me.username + '」（原 PIN 保持不变）');
            scheduleRefresh();
          } catch (err) {
            confirmBtn.disabled = false;
            toast(errorMessage(err), true);
          }
        };

    } },
    { selector: '#btn-park-name', run: async (btn: HTMLButtonElement) => {
        try {
          const scope = btn.closest('#sheet-body, #tab-settings') || document;
          const parkName = scope.querySelector<HTMLInputElement>('#new-park-name')?.value ?? '';
          const d = await api('/api/me/park-name', { method: 'POST', body: { parkName } });
          state.me = d.player;
          updateHeader();
          renderSettings();
          toast(state.me.parkName ? '停车场名称已改为「' + state.me.parkName + '」' : '已恢复默认停车场名称');
          scheduleRefresh();
        } catch (err) { toast(errorMessage(err), true); }
    } },
    { selector: '#btn-wechat-bind', run: async () => {
        try {
          clearWxBindPoll();
          const d = await api('/api/me/wechat-bind-code', { method: 'POST', body: {} });
          openModal('绑定微信通知',
            '<p><b>1. 微信扫码</b>关注房主的公众号测试号（已关注可跳过）：</p>' +
            '<p style="text-align:center;margin:10px 0"><img id="wx-bind-qr-img" src="/api/wx-qr?t=' + Date.now() + '" alt="关注二维码" ' +
            'style="width:180px;height:180px"></p>' +
            '<p><b>2. 在会话里回复绑定码</b>（<b>10 分钟内有效</b>，重复点「绑定微信」拿到的是同一个码）：</p>' +
            '<p style="text-align:center;margin:14px 0"><b style="font-size:26px;letter-spacing:3px">' + esc(d.code) + '</b></p>' +
            '<p class="vehicle-status-note">绑定成功后，被贴条、被举报、空位被锁、举报分红会私信提醒到微信；换微信号绑定会自动转移，回复「解绑」可随时取消。</p>' +
            '<footer class="parking-dialog-footer"><button type="button" class="btn" id="wx-bind-done">好的，我去回复</button></footer>');
          const qrImg = document.getElementById('wx-bind-qr-img') as HTMLImageElement | null;
          if (qrImg) {
            qrImg.addEventListener('error', () => {
              if (qrImg.parentElement) {
                qrImg.parentElement.textContent = '二维码未生成，请联系房主在管理台生成，或直接搜索测试号关注';
              }
            }, { once: true });
          }
          $('#wx-bind-done').onclick = closeModal;
          state.modalCloseHook = clearWxBindPoll;
          // 轮询绑定状态：玩家在微信里回复绑定码后自动感知、关弹窗并刷新设置页。
          // 仅首次绑定（从未绑定→已绑定）时轮询；换号重绑场景 wxBound 恒为 true，不轮询
          const wasBound = !!state.me?.wxBound;
          if (wasBound) return;
          wxBindPollTimer = setInterval(async () => {
            const dialog = $<HTMLDialogElement>('#modal-box');
            if (!dialog || !dialog.open) { clearWxBindPoll(); return; }
            try {
              const me = await api('/api/me');
              if (me.player?.wxBound) {
                clearWxBindPoll();
                if (state.me) {
                  state.me.wxBound = true;
                  if (Array.isArray(me.player.wxNotifyOff)) state.me.wxNotifyOff = me.player.wxNotifyOff;
                }
                closeModal();
                renderSettings();
                toast('✅ 微信绑定成功，提醒已开启');
                scheduleRefresh();
              }
            } catch { /* 单次失败忽略，下个周期重试 */ }
          }, 2500);
        } catch (err) { toast(errorMessage(err), true); }
    } },
    { selector: '#btn-wechat-unbind', run: async () => {
        try {
          await api('/api/me/wechat-unbind', { method: 'POST', body: {} });
          if (state.me) state.me.wxBound = false;
          renderSettings();
          toast('已解绑微信通知');
        } catch (err) { toast(errorMessage(err), true); }
    } },
    { selector: '#btn-wechat-prefs', run: async (btn: HTMLButtonElement) => {
        const scope = btn.closest('#sheet-body, #tab-settings') || document;
        const off = Array.from(scope.querySelectorAll<HTMLInputElement>('.wx-type-check'))
          .filter(c => !c.checked)
          .map(c => c.dataset.wxtype!)
          .filter(Boolean);
        try {
          const d = await api('/api/me/wechat-prefs', { method: 'POST', body: { off } });
          if (state.me) state.me.wxNotifyOff = d.off;
          toast('提醒偏好已保存');
        } catch (err) { toast(errorMessage(err), true); }
    } },
  ];

  return { bindControls, clicks, authMsg, setAuthTab, localLogout, enterApp, renderSettings };
}
