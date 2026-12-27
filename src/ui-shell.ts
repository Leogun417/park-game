import { onAppUpdate } from './game-api.js';
import { $, $$, isMobileUi, pokedexTitleOf } from './ui-dom.js';
import { animateCoinRoll } from './vfx.js';
import { escapeMarkup as esc, type ParkingScene } from './parking-scene.js';
import type { GameCar } from './game-api.js';
import type { createGameSync } from './game-sync.js';
import type { CarModel } from './garage.js';
import type { UiState } from './ui-state.js';
import { CAP_MINUTES, MINUTE_MS } from './shared/economy.js';
import { styleCopy } from './garage.js';

export function fmt(ts: number) {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

// Toast 挂载点：showModal 打开的 <dialog> 处于浏览器顶层（top layer），普通 fixed 元素
// 无论 z-index 多高都会被压在弹窗与遮罩之下——移动端面板/弹窗里操作时提示会整条不可见。
// 因此弹窗打开期间把 #toast-area 搬进顶层 dialog（fixed 定位在顶层内仍按视口定位），
// 全部关闭后搬回 body；modal 总是后开在上层，两弹窗同开时优先挂 modal。
function mountToastArea() {
  const box = document.getElementById('toast-area');
  if (!box) return;
  const modal = document.querySelector<HTMLDialogElement>('#modal-box');
  const sheet = document.querySelector<HTMLDialogElement>('#sheet-box');
  const host = modal?.open ? modal : sheet?.open ? sheet : document.body;
  if (box.parentElement !== host) host.appendChild(box);
}

export function toast(msg: string, warn?: boolean, duration = 3600) {
  mountToastArea();
  const box = $('#toast-area');
  const el = document.createElement('div');
  el.className = 'toast' + (warn ? ' warn' : '');
  // 前缀图标提升辨识度：警告 ⚠️、普通 📣；消息自带 emoji（✅/🏅…）就不再加
  const icon = /^\p{Extended_Pictographic}/u.test(msg) ? '' : warn ? '⚠️ ' : '📣 ';
  el.textContent = icon + msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

export function isCarFull(car: Pick<GameCar, 'factor' | 'settledMinutes' | 'parkedAt'> | null) {
  return Boolean(car && car.factor > 0 && ((car.settledMinutes ?? 0) >= CAP_MINUTES ||
    (car.parkedAt && Date.now() - car.parkedAt >= CAP_MINUTES * MINUTE_MS)));
}

export function modelStyleBadge(m: CarModel) {
  const code = m.style || 'B';
  const label = m.styleInfo?.badge || styleCopy(code).badge;
  return '<button type="button" class="badge style-' + esc(code) + '" data-style-info="' + esc(code) +
    '" title="点开看这个性格的详细数值">T' + (m.tier || 1) + ' · ' + esc(label) + ' ⓘ</button>';
}

export function fmtDuration(ms: number) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? (h + ' 小时 ' + (m ? m + ' 分钟' : '')) : (m + ' 分钟');
}

const TAB_TITLES: Record<string, string> = {
  friends: '朋友列表', garage: '我的车库', market: '商店',
  rank: '排行榜', ledger: '流水', settings: '设置'
};

// 弹窗面板的数据源（面板内容变化时自动同步到打开中的弹窗）
const SHEET_SOURCES = [
  '#tab-friends', '#tab-garage', '#tab-market', '#tab-rank', '#tab-ledger', '#tab-settings',
  '#lot-cars-card', '#my-cars-card', '#lot-messages', '#lot-feed-card'
];

export function createUiShell(
  state: UiState,
  parkingScene: ParkingScene,
  closeDetails: () => void,
  onTabChange?: (tab: string) => void
) {
  function syncMuteUi() {
    parkingScene.setMuted(state.muted);
    localStorage.setItem('q_muted', state.muted ? '1' : '0');
    const btn = $('#btn-mute');
    if (btn) {
      btn.classList.toggle('is-muted', state.muted);
      btn.setAttribute('aria-pressed', String(state.muted));
      btn.title = state.muted ? '音效已静音，点击开启' : '音效已开启，点击静音';
      // 「更多」菜单里的文字标签同步刷新
      const menuLabel = btn.querySelector('.menu-label');
      if (menuLabel) menuLabel.textContent = state.muted ? '开启音效' : '关闭音效';
    }
    const settingsBtn = $('#btn-toggle-mute');
    if (settingsBtn) settingsBtn.textContent = state.muted ? '开启音效' : '关闭音效';
    const settingsState = $('#settings-mute-state');
    if (settingsState) {
      settingsState.textContent = state.muted
        ? '当前：已静音（点击开启进出场提示音）'
        : '当前：已开启（停车与离场播放提示音）';
    }
  }

  let lastCoins: number | null = null;

  // 金币变化飘字：金币增减时在顶栏金币胶囊上方弹出 +N / -N
  function spawnCoinFloat(delta: number) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const pill = document.querySelector('#app .topbar .coin');
    if (!pill) return;
    const el = document.createElement('span');
    el.className = 'coin-float ' + (delta > 0 ? 'is-gain' : 'is-loss');
    el.textContent = (delta > 0 ? '+' : '-') + Math.abs(delta).toLocaleString('zh-CN');
    pill.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
    setTimeout(() => el.remove(), 1800);
  }

  // ---- 朋友圈动态未读红点：「置顶小报 id + 最新普通动态 id」指纹与「已读标记」不一致即亮点。
  // 只看 feed[0] 会被置顶的每周小报顶住（周一 00:00 起 48h 内新动态永远点不亮），所以两条都比对。
  // 标记按玩家 id 分开存（同机多账号互不干扰），点开「动态」面板即视为已读。
  function feedSeenKey(playerId: string) { return 'q_feed_seen_' + playerId; }

  function feedFingerprint() {
    if (state.feedLatestFingerprint) return state.feedLatestFingerprint;
    const pinned = state.feed.find(f => f.pinned)?.id || '';
    const newestEvent = state.feed.find(f => !f.pinned)?.id || '';
    return pinned + '|' + newestEvent;
  }

  function updateFeedDot() {
    const buttons = document.querySelectorAll('[data-sheet-source="#lot-feed-card"]');
    if (!buttons.length) return;
    const seen = state.me ? localStorage.getItem(feedSeenKey(state.me.id)) : null;
    const fp = feedFingerprint();
    const show = Boolean(state.me && fp !== '|' && fp !== seen);
    buttons.forEach(button => button.classList.toggle('has-dot', show));
  }

  function markFeedSeen() {
    if (state.me) {
      const fp = feedFingerprint();
      if (fp !== '|') {
        const prev = localStorage.getItem(feedSeenKey(state.me.id)) || '';
        const prevEventId = prev.split('|')[1] || '';
        const currEventId = fp.split('|')[1] || '';
        if (prevEventId && prevEventId !== currEventId) {
          state.feedLastSeenId = prevEventId;
        } else if (!prevEventId) {
          state.feedLastSeenId = '';
        }
        localStorage.setItem(feedSeenKey(state.me.id), fp);
      }
    }
    updateFeedDot();
  }

  function updateHeader() {
    updateFeedDot();
    if (!state.me) return;
    const nick = state.me.username || state.me.nickname;
    $('#me-nick').textContent = nick;
    animateCoinRoll($('#me-coins'), state.me.coins);
    // 移动端玩家身份条：头像首字 + 昵称 + 图鉴头衔（身份标识）+ 在途收益（真实挂账总额）。
    // 拜访好友时身份条整体切换为对方（由 lots-ui.renderParkingLot 写入），这里不覆盖头像/昵称/芯片；
    // 收益芯片始终是我的钱包信息，无论拜访与否都刷新
    const visiting = Boolean(state.activeLotOwnerId && state.activeLotOwnerId !== state.me.id);
    const stripNick = document.getElementById('strip-nick');
    const stripAvatar = document.getElementById('strip-avatar');
    const stripTitle = document.getElementById('strip-title');
    if (!visiting) {
      if (stripNick) stripNick.textContent = nick;
      if (stripAvatar) {
        stripAvatar.classList.remove('is-visiting');
        stripAvatar.textContent = [...nick][0] || '车';
      }
      if (stripTitle) {
        stripTitle.classList.remove('is-visiting');
        stripTitle.textContent = pokedexTitleOf(state.me, state.models, state.cars);
      }
    }
    const stripIncome = document.getElementById('strip-income');
    if (stripIncome) {
      const income = state.cars.reduce((sum, c) => sum + (c.status === 'PARKED' ? c.accruedCoin : 0), 0);
      stripIncome.textContent = income.toLocaleString('zh-CN');
    }
    // 未读提醒点：有新公告或置顶大活动未读时亮金点（关闭公告后由 closeModal 重算）
    const bell = document.getElementById('btn-announcement');
    if (bell) bell.classList.toggle('has-dot', Boolean(state.announcementState?.shouldShow));
    const feat = state.announcementState?.featured;
    const hasFeatDot = Boolean(state.announcementState?.featuredShouldShow);
    const eventPill = document.getElementById('btn-featured-event');
    if (eventPill) {
      eventPill.classList.toggle('hidden', !feat);
      eventPill.classList.toggle('has-dot', hasFeatDot);
      if (feat) eventPill.textContent = feat.featuredLabel || ('v' + feat.version + ' 活动');
    }
    const eventHud = document.getElementById('btn-featured-event-hud');
    if (eventHud) {
      eventHud.classList.toggle('hidden', !feat);
      eventHud.classList.toggle('has-dot', hasFeatDot);
      if (feat) {
        const raw = (feat.featuredLabel || '').trim();
        const m = raw.match(/^(\p{Extended_Pictographic}\uFE0F?)\s*(.*)$/u);
        const iconEl = document.getElementById('hud-event-icon');
        const labelEl = document.getElementById('hud-event-label');
        if (iconEl) iconEl.textContent = m ? m[1] : '🎉';
        if (labelEl) labelEl.textContent = ((m ? m[2] : raw).trim() || '活动').slice(0, 4);
      }
    }
    if (lastCoins !== null && state.me.coins !== lastCoins) spawnCoinFloat(state.me.coins - lastCoins);
    lastCoins = state.me.coins;
  }

  // ---- 移动端游戏弹窗面板（sheet）：直接搬迁真实 DOM 节点，避免 innerHTML 克隆导致重复 ID / 状态丢失 ----
  let sheetSource: string | null = null;
  let activeSheetMount: { el: HTMLElement; parent: Node; nextSibling: Node | null; wasHidden: boolean } | null = null;
  let enhancingHints = false;

  function restoreSheetMount() {
    if (!activeSheetMount) return;
    const { el, parent, nextSibling, wasHidden } = activeSheetMount;
    activeSheetMount = null;
    el.classList.remove('sheet-mounted');
    if (wasHidden) el.classList.add('hidden');
    if (nextSibling && nextSibling.parentNode === parent) parent.insertBefore(el, nextSibling);
    else parent.appendChild(el);
  }

  function syncSheetTitle() {
    if (sheetSource === '#lot-cars-card') {
      const title = document.getElementById('home-cars-title')?.textContent;
      if (title) $('#sheet-title').textContent = title;
    }
  }

  function openSheet(source: string, title: string) {
    const switching = source !== sheetSource;
    const body = $('#sheet-body');
    const sourceEl = document.querySelector<HTMLElement>(source);
    if (!sourceEl) return;
    if (switching) {
      restoreSheetMount();
      const parent = sourceEl.parentNode;
      if (parent) {
        activeSheetMount = {
          el: sourceEl,
          parent,
          nextSibling: sourceEl.nextSibling,
          wasHidden: sourceEl.classList.contains('hidden')
        };
      }
      sourceEl.classList.remove('hidden');
      sourceEl.classList.add('sheet-mounted');
      body.replaceChildren(sourceEl);
      body.scrollTop = 0;
      const innerScroll = sourceEl.querySelector<HTMLElement>('.sheet-scroll');
      if (innerScroll) innerScroll.scrollTop = 0;
    }
    sheetSource = source;
    const sheet = $<HTMLDialogElement>('#sheet-box');
    $('#sheet-title').textContent = title;
    syncSheetTitle();
    enhanceHints(sourceEl);
    if (!sheet.open) sheet.showModal();
    mountToastArea();
  }

  function closeSheet() {
    sheetSource = null;
    restoreSheetMount();
    const sheet = document.querySelector<HTMLDialogElement>('#sheet-box');
    if (sheet?.open) sheet.close();
    // 关掉面板后回到主场景
    applyTab('home');
  }

  // 面板内容再渲染时，仅对新节点做长提示折叠与标题同步，不再重写 #sheet-body.innerHTML
  function watchSheetSources() {
    const observer = new MutationObserver(() => {
      if (enhancingHints) return;
      enhancingHints = true;
      try {
        SHEET_SOURCES.forEach(sel => enhanceHints(document.querySelector(sel) ?? document));
        syncSheetTitle();
      } finally {
        enhancingHints = false;
      }
    });
    for (const selector of SHEET_SOURCES) {
      const el = document.querySelector(selector);
      if (el) observer.observe(el, { childList: true, subtree: true });
    }
    enhancingHints = true;
    try {
      SHEET_SOURCES.forEach(sel => enhanceHints(document.querySelector(sel) ?? document));
    } finally {
      enhancingHints = false;
    }
  }

  // 长提示折叠：.hint / .sub 超过一定长度就收进一个「?」圆钮，点击弹出说明。
  // 仅移动端启用——PC 沿用 main 的完整展开提示
  const HINT_MIN_CHARS = 26;
  function enhanceHints(root: ParentNode) {
    if (!isMobileUi() || !root || !root.querySelectorAll) return;
    root.querySelectorAll('.hint, .sub').forEach(el => {
      const holder = el as HTMLElement;
      if (
        holder.dataset.hintReady ||
        holder.dataset.noFold === '1' ||
        holder.closest('button, th, .special-skill-box, .car-market-metrics, .dispatch-card, .dispatch-guide-wrap, .dispatch-mission, .xmas-event-card')
      ) return;
      const text = (holder.textContent || '').replace(/\s+/g, '');
      if (text.length < HINT_MIN_CHARS) return;
      holder.dataset.hintReady = '1';
      const body = document.createElement('span');
      body.className = 'hint-body';
      while (holder.firstChild) body.appendChild(holder.firstChild);
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'hint-toggle';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-label', '查看说明');
      toggle.textContent = '?';
      holder.classList.add('hint-fold');
      // 问号（连同说明弹层）搬进就近标题的文字后面，不独占一行；找不到标题才留在原地
      let heading: Element | null = holder.previousElementSibling;
      let hops = 0;
      while (heading && hops < 6 && !heading.matches('h1, h2, h3, h4')) {
        heading = heading.previousElementSibling;
        hops += 1;
      }
      const host = heading && heading.matches('h1, h2, h3, h4') ? heading : holder;
      host.classList.add('hint-fold');
      host.append(toggle, body);
      if (host !== holder) holder.remove();
    });
  }

  // UI 滴答音：WebAudio 现场合成 60ms 短音（免音频资产），失败静默
let uiTickCtx: AudioContext | null = null;
function playUiTick() {
  try {
    uiTickCtx ??= new AudioContext();
    if (uiTickCtx.state === 'suspended') void uiTickCtx.resume();
    const osc = uiTickCtx.createOscillator();
    const gain = uiTickCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1150, uiTickCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(700, uiTickCtx.currentTime + 0.06);
    gain.gain.setValueAtTime(0.12, uiTickCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, uiTickCtx.currentTime + 0.07);
    osc.connect(gain).connect(uiTickCtx.destination);
    osc.start();
    osc.stop(uiTickCtx.currentTime + 0.08);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  } catch { /* 音频设备不可用时静默 */ }
}

// 「?」提示气泡防横向溢出：优先以所在滚动容器（.modal-scroll / #sheet-body）为边界裁剪，
// 避免气泡宽度超出弹窗内层而被 overflow 裁掉左右文字。
function clampHintBubble(holder: HTMLElement) {
  const body = holder.querySelector<HTMLElement>('.hint-body');
  if (!body) return;
  body.style.left = '';
  body.style.right = '';
  body.style.maxWidth = '';
  const container = holder.closest<HTMLElement>('.modal-scroll, #sheet-body');
  const rect = container?.getBoundingClientRect();
  const minLeft = rect ? rect.left + 4 : 12;
  const maxRight = rect ? rect.right - 4 : document.documentElement.clientWidth - 12;
  const availWidth = Math.max(160, Math.floor(maxRight - minLeft));
  body.style.maxWidth = availWidth + 'px';
  const bodyRect = body.getBoundingClientRect();
  if (bodyRect.right > maxRight) {
    const shift = bodyRect.right - maxRight;
    const holderLeft = holder.getBoundingClientRect().left;
    const targetLeft = Math.max(minLeft, bodyRect.left - shift);
    body.style.right = 'auto';
    body.style.left = Math.round(targetLeft - holderLeft) + 'px';
  }
  const afterRect = body.getBoundingClientRect();
  if (afterRect.left < minLeft) {
    const holderLeft = holder.getBoundingClientRect().left;
    body.style.right = 'auto';
    body.style.left = Math.round(minLeft - holderLeft) + 'px';
  }
}

function applyTab(name: string) {
    state.currentTab = name;
    $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.bottom-nav button[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  }

  function switchTab(name: string) {
    applyTab(name);
    // 手机端：场景是主页，其他 tab 内容以游戏弹窗面板打开（面板本身不显示）。
    // 先触发数据加载/渲染，再开面板——首开即有数据（渲染完成后由观察者同步进面板）
    if (isMobileUi() && name !== 'home') {
      onTabChange?.(name);
      openSheet('#tab-' + name, TAB_TITLES[name] || name);
      return;
    }
    // 切回主场景（含跨车场停车/挪车/回库触发的 openParkingLot）时收起打开中的弹窗面板，
    // 避免遮挡目标车场入库动画，也防止 #lot-cars-card 面板在切车场后变成对方车辆列表
    if (name === 'home') closeSheet();
    onTabChange?.(name);
  }

  function openModal(title: string, content: string, opts?: { wide?: boolean }) {
    closeDetails();
    const prevHook = state.modalCloseHook;
    state.modalCloseHook = null;
    if (prevHook) prevHook();
    const modal = $<HTMLDialogElement>('#modal-box');
    // 宽幅变体（PC）：车型图鉴等大列表用；移动端宽度由移动层收窄，不受此 class 影响（样式见 style.css #modal-box.modal-wide）
    modal.classList.toggle('modal-wide', !!opts?.wide);
    // 内容区包进 .modal-scroll：弹窗框架与标题固定不动，只有列表/表单区滚动（样式见 style.css 弹窗滚动收敛）
    $('#modal-content').innerHTML = '<header class="parking-dialog-header"><h2 id="modal-title">' + esc(title) +
      '</h2><button type="button" class="dialog-close" aria-label="关闭" id="modal-cancel"><span class="pc-only">×</span><svg class="icon m-only"><use href="#i-x"/></svg></button></header>' +
      '<div class="modal-scroll">' + content + '</div>';
    enhanceHints($('#modal-content'));
    $('#modal-cancel').onclick = closeModal;
    if (!modal.open) modal.showModal();
    mountToastArea();
  }

  function closeModal() {
    closeDetails();
    const hook = state.modalCloseHook;
    state.modalCloseHook = null;
    const modal = $<HTMLDialogElement>('#modal-box');
    if (modal.open) modal.close();
    modal.classList.remove('modal-wide');
    $('#modal-content').replaceChildren();
    if (hook) hook();
    // 弹窗关闭常伴随已读状态变化（公告/简报已看），顺手刷新顶栏提醒点
    updateHeader();
  }

  function toggleMute() {
    state.muted = !state.muted;
    syncMuteUi();
    toast(state.muted ? '已开启静音模式' : '已开启音效');
  }

  function showUpdateBanner() {
    if (document.getElementById('app-update-banner')) return;
    const bar = document.createElement('div');
    bar.id = 'app-update-banner';
    bar.className = 'update-banner';
    bar.setAttribute('role', 'status');
    bar.innerHTML = '<span>✨ 游戏已更新</span>' +
      '<button type="button" class="update-banner-btn">立即刷新</button>' +
      '<button type="button" class="update-banner-close" aria-label="稍后再说">×</button>';
    bar.querySelector<HTMLButtonElement>('.update-banner-btn')!.onclick = () => location.reload();
    bar.querySelector<HTMLButtonElement>('.update-banner-close')!.onclick = () => bar.remove();
    document.body.appendChild(bar);
  }

  function bindControls(sync: ReturnType<typeof createGameSync>, handleForegroundResume: () => void) {
    onAppUpdate(showUpdateBanner);
    $('#btn-mute').onclick = toggleMute;
    // 移动端「更多」菜单：教学/音效/退出三个圆钮搬进下拉（PC 保持顶排圆钮不动），
    // 搬入时补一行文字标签（圆钮里 pc-only 的 emoji 文案在移动端隐藏）
    if (isMobileUi()) {
      const moreMenu = document.getElementById('top-more-menu');
      const moreBtn = document.getElementById('top-more-btn');
      const menuLabels: Record<string, string> = {
        'btn-guide': '玩法教学',
        'btn-mute': state.muted ? '开启音效' : '关闭音效',
        'btn-logout': '退出登录'
      };
      for (const id of ['#btn-guide', '#btn-mute', '#btn-logout']) {
        const btn = document.querySelector<HTMLElement>(id);
        if (btn && moreMenu) {
          const label = document.createElement('span');
          label.className = 'menu-label';
          label.textContent = menuLabels[btn.id] || '';
          btn.appendChild(label);
          moreMenu.appendChild(btn);
        }
      }
      if (moreMenu && moreBtn) {
        moreBtn.onclick = () => {
          const open = moreMenu.classList.toggle('hidden');
          moreBtn.setAttribute('aria-expanded', String(!open));
        };
        document.addEventListener('click', event => {
          const target = event.target as Element | null;
          if (target?.closest?.('.top-more')) return;
          moreMenu.classList.add('hidden');
          moreBtn.setAttribute('aria-expanded', 'false');
        });
      }
      // 身份条/金币数字的低频自愈刷新：在途收益逐分钟自然增长，不需要事件驱动
      window.setInterval(() => updateHeader(), 30000);
    }
    // 顶部 tabs（PC）、底部导航与右侧悬浮钮（移动端）共用同一套切换逻辑；
    // 移动端切换 = 打开游戏弹窗面板，PC 端切换 = 切换页签
    $$('.tabs button[data-tab], .bottom-nav button[data-tab], .scene-hud button[data-tab]').forEach(button => button.onclick = () => {
      const tab = button.dataset.tab;
      if (!tab) return;
      switchTab(tab);
      if (Date.now() - sync.lastLoadAt > 5000) sync.scheduleRefresh();
    });
    // 悬浮钮触觉反馈：WebAudio 合成滴答声 + 轻震动（iOS Safari 无 vibrate 自动跳过）
    document.addEventListener('click', event => {
      if (!(event.target as Element | null)?.closest?.('.hud-btn')) return;
      if (!state.muted) playUiTick();
      navigator.vibrate?.(8);
    });
    // 场景悬浮按钮（我的车 / 留言 / 动态）→ 弹窗面板
    $$('[data-sheet-source]').forEach(button => button.onclick = () => {
      const source = button.dataset.sheetSource;
      if (source === '#lot-feed-card') markFeedSeen();
      if (source) openSheet(source, button.dataset.sheetTitle || '');
      if (source === '#lot-feed-card') onTabChange?.('feed-open');
    });
    const sheet = document.querySelector<HTMLDialogElement>('#sheet-box');
    if (sheet) {
      $('#sheet-close').onclick = closeSheet;
      sheet.addEventListener('cancel', event => {
        event.preventDefault();
        closeSheet();
      });
      sheet.onclick = event => {
        if (event.target === sheet) closeSheet();
      };
      // 弹窗关闭（按钮/Esc/点遮罩）时把 toast 搬回 body；Esc 走 cancel→close 同样触发
      sheet.addEventListener('close', mountToastArea);
      watchSheetSources();
    }
    document.querySelector('#modal-box')?.addEventListener('close', mountToastArea);
    // 「?」折叠提示的展开/收起（动态创建的按钮，走文档级委托）
    document.addEventListener('click', event => {
      const toggle = (event.target as Element | null)?.closest?.('.hint-toggle');
      if (!toggle) return;
      const holder = toggle.closest('.hint-fold');
      if (!holder) return;
      const open = holder.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', String(open));
      if (open) clampHintBubble(holder as HTMLElement);
    });
    // 点气泡外任何位置（含气泡本体）都收起已展开的提示气泡，避免浮层挡住下方按钮；
    // 只有再点「?」本身走上面的展开/收起切换
    document.addEventListener('click', event => {
      const target = event.target as Element | null;
      if (!target || target.closest?.('.hint-toggle')) return;
      document.querySelectorAll('.hint-fold.is-open').forEach(el => {
        el.classList.remove('is-open');
        const toggle = el.querySelector('.hint-toggle');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
      });
    });
    // 拜访好友（好友卡片 / 动态里的"去 XX 车场"）→ 收起面板，回到场景
    document.addEventListener('click', event => {
      const target = event.target as Element | null;
      if (target?.closest?.('[data-friend-id], [data-visit-player]')) closeSheet();
    });

    let lastResumeAt = 0;
    const throttledResume = () => {
      const now = Date.now();
      if (now - lastResumeAt < 400) return;
      lastResumeAt = now;
      handleForegroundResume();
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) throttledResume();
    });
    window.addEventListener('focus', throttledResume);
    window.addEventListener('pageshow', event => { if (event.persisted) throttledResume(); });
    window.addEventListener('online', throttledResume);

    const modal = $<HTMLDialogElement>('#modal-box');
    modal.addEventListener('cancel', event => {
      event.preventDefault();
      closeModal();
    });
    modal.onclick = event => {
      if (event.target === modal) closeModal();
    };
  }

  function resetShell() {
    lastCoins = null;
    closeSheet();
  }

  return { syncMuteUi, toggleMute, updateHeader, updateFeedDot, switchTab, openModal, closeModal, resetShell, bindControls };
}
