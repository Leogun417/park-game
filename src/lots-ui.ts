import { escapeMarkup as esc } from './parking-scene.js';
import { $, $$, fmtCooldownShort, formatTempRemaining, isMobileUi, lotCooldownLeft, pokedexTitleOf, setTabBadge } from './ui-dom.js';
import { HOTSPOT_MULTIPLIER, MINUTE_MS, PRIME_SLOT_INDEX, PRIME_SLOT_MULTIPLIER, PUBLIC_SLOT_MULTIPLIER, RECENT_ENFORCEMENT_WINDOW_MS, reportThresholds } from './shared/economy.js';
import { isNoiseTaxActive, isStinkActive, lotSpecialEffectTags } from './shared/special-cars.js';
import { renderHistoryItems } from './parking-history.js';
import type { UiServices } from './ui-services.js';
import type { GameSlot } from './game-api.js';
import type { FriendLot } from './ui-services.js';

export function createLotsUi({
  fmt, parkingScene, scheduleRefresh, state, switchTab, toast, closeModal, onLotSwitch, onOpenHistory
}: Pick<UiServices,
  'fmt' | 'parkingScene' | 'scheduleRefresh' | 'state' | 'switchTab' | 'toast' | 'closeModal'
> & { onLotSwitch?: () => void; onOpenHistory?: () => void }) {
  function playerNameToId(username: string | null) {
    if (!username) return '';
    const slot = state.slots.find(s => (s.ownerUsername || s.ownerNickname) === username);
    return slot && slot.ownerId !== state.me?.id ? slot.ownerId : '';
  }

  function isActiveOther(playerId: string | null) {
    return Boolean(playerId && playerId !== state.me?.id && state.slots.some(s => s.ownerId === playerId));
  }

  function nickAction(playerId: string | null, nickname: string | null, label = nickname) {
    const id = isActiveOther(playerId) ? playerId : playerNameToId(nickname);
    if (!id) return esc(label);
    return '<button type="button" class="nick-link" data-visit-player="' + esc(id) + '">' + esc(label) + '</button>';
  }

  function isSlotReportable(slot: GameSlot) {
    const now = Date.now();
    if (!slot?.car || slot.ownerId === state.me?.id || slot.car.playerId === state.me?.id || !slot.car.parkedAt) {
      return false;
    }
    if (slot.car.playerId === slot.ownerId || slot.car.ticketPenalty?.report.immune) return false;
    if (Math.max(slot.car.hiddenUntil || 0, slot.car.driftUntil || 0) > now) return false;
    if (slot.car.activeShield && slot.car.activeShield.expiresAt > now) return false;
    const isPrime = Boolean(slot.isPublic || (slot.isPrime ?? slot.index === PRIME_SLOT_INDEX));
    const { radarMinutes } = reportThresholds(slot.car.model.style, isPrime);
    return now - slot.car.parkedAt >= radarMinutes * MINUTE_MS;
  }

  function revengeNicknames() {
    const cutoff = Date.now() - RECENT_ENFORCEMENT_WINDOW_MS;
    const set = new Set<string>();
    const ticketedIds = new Set(state.ticketedMeIds || []);
    for (const s of state.slots) {
      if (ticketedIds.has(s.ownerId)) set.add(s.ownerUsername || s.ownerNickname);
    }
    for (const l of state.ledger) {
      if (l.type === 'TICKET_FINE' && l.amount < 0 && l.counterpartyNickname && l.createdAt >= cutoff) {
        set.add(l.counterpartyNickname);
      }
    }
    return set;
  }

  function reportedMeIdSet() {
    const cutoff = Date.now() - RECENT_ENFORCEMENT_WINDOW_MS;
    const set = new Set<string>(state.reportedMeIds || []);
    for (const l of state.ledger) {
      if (l.type === 'REPORT_FINE' && l.amount < 0 && l.counterpartyNickname && l.createdAt >= cutoff) {
        const id = playerNameToId(l.counterpartyNickname);
        if (id) set.add(id);
      }
    }
    return set;
  }

  function lotSlots(ownerId: string) {
    return state.slots.filter(s => s.ownerId === ownerId).sort((a, b) => a.index - b.index);
  }

  function isBlockingCone(slot: GameSlot) {
    return Boolean(slot.cone && slot.cone.mode !== 'welcome');
  }

  // PC（main 布局）的车位统计文案；移动端名牌用 chip 呈现同一数据
  function lotCount(list: GameSlot[]) {
    const locked = list.filter(s => !s.car && (isBlockingCone(s) || s.isDraining)).length;
    const free = list.filter(s => !s.car && !isBlockingCone(s) && !s.isDraining).length;
    const isDrainingLot = list.some(s => s.isDraining);
    return free + ' 个空位 / ' + list.length + ' 个车位' + (isDrainingLot ? '（即将撤场）' : locked ? '（' + locked + ' 个施工锁）' : '');
  }

  function openParkingLot(ownerId: string) {
    document.querySelector('#hotspot-banner details.hotspot-fold')?.removeAttribute('open');
    document.querySelector('#lot-effects-banner details.lot-effects-fold')?.removeAttribute('open');
    const animateThumbnail = state.currentTab === 'home' && !$('#friend-carousel').classList.contains('hidden') &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches;
    state.activeLotOwnerId = ownerId;
    renderParkingLot(friendLots());
    onLotSwitch?.();
    switchTab('home');
    centerActiveFriendThumbnail(animateThumbnail ? 'smooth' : 'instant');
  }

  function renderHotspotBanners() {
    // 移动端主场景：左上角紧凑折叠胶囊，点击展开两家完整名称直达；朋友抽屉内默认展开两行完整展示
    const hintBody = '<span class="hint-body">今日黄金商圈（每日 08:00 刷新）：在这两家车场停车收益 <b>' +
      HOTSPOT_MULTIPLIER + '×</b>，位子先到先得！</span>';
    const mobileListHtml = state.hotspots.map(h => {
      const isMe = state.me && h.id === state.me.id;
      const label = h.displayParkName + (isMe ? '（我家）' : '');
      return '<button type="button" class="hotspot-chip" data-visit-player="' + esc(h.id) + '">' +
        '<span class="hotspot-chip-name">' + esc(label) + '</span>' +
        '<span class="hotspot-chip-go" aria-hidden="true">›</span></button>';
    }).join('');
    const pcHtml = !state.hotspots.length
      ? ''
      : '<strong>🔥 今日黄金商圈（' + HOTSPOT_MULTIPLIER + '× · 每日 08:00 刷新）</strong>' +
        state.hotspots.map(h => {
          const isMe = state.me && h.id === state.me.id;
          const label = h.displayParkName + (isMe ? '（我家）' : '');
          return '<button type="button" class="hotspot-chip" data-visit-player="' + esc(h.id) + '">' + esc(label) + '</button>';
        }).join('');
    const sceneHtml = !state.hotspots.length
      ? ''
      : isMobileUi()
        ? '<details class="hotspot-fold">' +
            '<summary class="hotspot-fold-trigger">' +
              '<span>🔥 黄金商圈</span>' +
              '<span class="hotspot-dock-mult">' + HOTSPOT_MULTIPLIER + '×</span>' +
              '<span class="hotspot-fold-arrow" aria-hidden="true">▾</span>' +
            '</summary>' +
            '<div class="hotspot-fold-panel">' +
              '<div class="hotspot-fold-sub">每日 08:00 刷新 · 点击直达车场</div>' +
              '<div class="hotspot-dock-list">' + mobileListHtml + '</div>' +
            '</div>' +
          '</details>'
        : pcHtml;
    const drawerHtml = !state.hotspots.length
      ? ''
      : isMobileUi()
        ? '<div class="hotspot-dock">' +
            '<div class="hotspot-dock-head">' +
              '<span class="hotspot-dock-title">🔥 今日黄金商圈' +
                '<span class="hint-fold hotspot-dock-q"><button type="button" class="hint-toggle hotspot-q" aria-expanded="false" aria-label="黄金商圈说明">?</button>' + hintBody + '</span>' +
              '</span>' +
              '<span class="hotspot-dock-mult">' + HOTSPOT_MULTIPLIER + '× 收益</span>' +
            '</div>' +
            '<div class="hotspot-dock-list">' + mobileListHtml + '</div>' +
          '</div>'
        : pcHtml;
    const targets: Array<[string, string]> = [
      ['#hotspot-banner', sceneHtml],
      ['#friends-hotspot-banner', drawerHtml]
    ];
    for (const [id, content] of targets) {
      const el = $(id);
      if (!el) continue;
      el.innerHTML = content;
      el.classList.toggle('hidden', !content);
    }
  }

  function renderParkingLot(friends: FriendLot[]) {
    const me = state.me;
    if (!me) return;
    renderHotspotBanners();
    const activeIndex = friends.findIndex(friend => friend.id === state.activeLotOwnerId);
    const visited = friends[activeIndex];
    const isMine = !visited;
    state.activeLotOwnerId = visited?.id ?? me.id;
    const shown = lotSlots(state.activeLotOwnerId);
    const foreignCount = state.slots.filter(s => s.ownerId === me.id && s.car && s.car.playerId !== me.id).length;
    setTabBadge('home', foreignCount);
    const myTitle = me.parkName ? me.parkName : '我的停车场';
    const isMineLot = state.activeLotOwnerId === me.id;
    // 移动端：回家按钮已整合进底部快捷串门条（#friend-dock-action），不再悬浮压在场景上；
    // 底部导航（朋友/车库/商店/流水/设置）与右侧 HUD（车/留言/动态/排行）在自家与拜访态始终常驻，
    // 无需回家即可切换车库、商店、流水、设置、动态、排行与留言。
    const goHomeBtn = document.getElementById('go-home-btn');
    if (goHomeBtn) goHomeBtn.classList.add('hidden');
    const bottomNav = document.querySelector('.bottom-nav');
    if (bottomNav) bottomNav.classList.remove('hidden');
    const hud = document.querySelector('.scene-hud') as HTMLElement | null;
    if (hud) {
      const mode = isMineLot ? 'own' : 'visit';
      hud.classList.toggle('hud-visit', mode === 'visit');
      if (hud.dataset.hudMode !== mode) {
        hud.dataset.hudMode = mode;
        hud.classList.remove('is-entering');
        void hud.offsetWidth;
        hud.classList.add('is-entering');
      }
    }
    // 名牌头像：当前车场主名字首字（自己家 = 自己）
    const avatarEl = document.getElementById('lot-avatar');
    if (avatarEl) avatarEl.textContent = [...(visited ? visited.name : me.username)][0] || '';
    const isLotHot = state.hotspots.some(h => h.id === state.activeLotOwnerId);
    const isLotPublic = Boolean(visited?.isPublic);
    if (isMobileUi()) {
      // 移动端名牌：不自动拼「的停车场」后缀（有停车库名用停车库名，否则直接显示名字）；
      // 名字固定宽度，超长省略号截断，商圈倍率独立小标不参与截断
      const titleText = isMine ? myTitle : (visited.parkName || visited.name);
      $('#lot-title').innerHTML = '<span class="lot-name-text">' + esc(titleText) + '</span>' +
        (isLotPublic ? '<span class="lot-public-tag">🏛️' + PUBLIC_SLOT_MULTIPLIER + '×</span>'
          : isLotHot ? '<span class="lot-hot-tag">🔥' + HOTSPOT_MULTIPLIER + '×</span>' : '');
      // 信息 chip 化：图标 + 数字，少文字
      const lockedCount = shown.filter(s => !s.car && isBlockingCone(s)).length;
      const freeCount = shown.filter(s => !s.car && !isBlockingCone(s) && !s.isDraining).length;
      $('#lot-count').innerHTML =
        (isMine ? '' : isLotPublic
          ? '<span class="lot-meta-chip lot-meta-chip-public">🏛️ <span class="chip-text">' + (visited.isDraining ? '缩容撤场中' : '无贴条 · 公开举报') + '</span></span>'
          : '<span class="lot-meta-chip lot-meta-chip-owner">👑 <span class="chip-text">' + esc(visited.name) + '</span></span>') +
        '<span class="lot-meta-chip"><i class="chip-p" aria-hidden="true">P</i>' + freeCount + ' / ' + shown.length + '</span>' +
        (lockedCount ? '<span class="lot-meta-chip">🚧 ' + lockedCount + '</span>' : '');
      // 顶栏身份条整体随车场主切换（场景左上名牌已撤）：
      // 拜访时头像/昵称整体换成对方（头像换橄榄环标记「在他家」），芯片标注车场主；
      // 自家恢复我的头像昵称 + 图鉴头衔 + P 空位芯片。
      // 收益芯片始终是我的在途收益（钱包信息不随场景切换）
      const stripAvatar = document.getElementById('strip-avatar');
      const stripNick = document.getElementById('strip-nick');
      const stripTitle = document.getElementById('strip-title');
      const stripP = document.getElementById('strip-p');
      if (isMine) {
        if (state.me) {
          const myName = state.me.username || state.me.nickname;
          if (stripAvatar) {
            stripAvatar.classList.remove('is-visiting');
            stripAvatar.textContent = [...myName][0] || '车';
          }
          if (stripNick) stripNick.textContent = myName;
        }
        if (stripTitle) {
          stripTitle.classList.remove('is-visiting');
          stripTitle.textContent = state.me ? pokedexTitleOf(state.me, state.models, state.cars) : '';
        }
        if (stripP) {
          stripP.innerHTML = '<i class="chip-p" aria-hidden="true">P</i>' + freeCount + ' / ' + shown.length +
            (lockedCount ? ' 🚧' + lockedCount : '');
          stripP.classList.remove('hidden');
        }
      } else {
        const lotName = visited.parkName || visited.name;
        if (stripAvatar) {
          stripAvatar.classList.add('is-visiting');
          stripAvatar.textContent = visited.initial || [...visited.name][0] || '友';
        }
        if (stripNick) stripNick.textContent = lotName;
        if (stripTitle) {
          stripTitle.classList.add('is-visiting');
          // 车场名未改（与车主同名）时芯片只标状态，避免重复；图鉴称号归入独立芯片避免拼接过长缩略
          stripTitle.textContent = isLotPublic
            ? ('🏛️ 公共车场 · ' + PUBLIC_SLOT_MULTIPLIER + '×')
            : (lotName === visited.name ? '拜访中' : '车场主 · ' + visited.name);
        }
        if (stripP) {
          // 好友车场：独立图鉴芯片（称号 + 进度合为一枚，与车场主芯片并排占满底行）
          if (!isLotPublic && visited.pokedexTotal) {
            stripP.textContent = visited.pokedexTitle
              ? ('📖 ' + visited.pokedexTitle + ' · ' + visited.pokedexCount + '/' + visited.pokedexTotal)
              : ('📖 图鉴 ' + visited.pokedexCount + '/' + visited.pokedexTotal);
            stripP.setAttribute('aria-label', '车位主图鉴进度');
            stripP.classList.remove('hidden');
          } else {
            stripP.classList.add('hidden');
          }
        }
      }
    } else {
      // PC：沿用 main 的标题与统计文案；拜访好友时在车场主后追加图鉴称号与数量
      $('#lot-title').textContent = (isMine ? myTitle : visited.displayParkName) +
        (isLotPublic ? ' 🏛️' + PUBLIC_SLOT_MULTIPLIER + '×' : isLotHot ? ' 🔥' + HOTSPOT_MULTIPLIER + '×' : '');
      $('#lot-count').textContent = (isMine ? '' : isLotPublic
        ? ('公共车位 · 无贴条 · 3h起公开举报 · ')
        : ('车场主：' + visited.name + ' · ' +
          (visited.pokedexTitle ? '📖 ' + visited.pokedexTitle + ' · 图鉴 ' + visited.pokedexCount + '/' + visited.pokedexTotal + ' · ' : ''))) +
        lotCount(shown);
    }
    $('#lot-navigation').textContent = isMine ? '拜访车场' : '返回我的';
    $<HTMLButtonElement>('#lot-next-smart').disabled = !friends.length;
    const backBtn = $('#lot-back');
    const mobileBackBtn = document.getElementById('lot-back-mobile');
    if (backBtn || mobileBackBtn) {
      while (state.lotBackStack.length) {
        const top = state.lotBackStack[state.lotBackStack.length - 1];
        const valid = top !== state.activeLotOwnerId && (top === me.id || friends.some(f => f.id === top));
        if (valid) break;
        state.lotBackStack.pop();
      }
      const prevId = state.lotBackStack[state.lotBackStack.length - 1];
      if (prevId) {
        const prevFriend = friends.find(f => f.id === prevId);
        const rawName = prevId === me.id ? '我家' : (prevFriend?.name || '上一家');
        const shortName = rawName.length > 6 ? rawName.slice(0, 6) + '…' : rawName;
        const label = '← 返回 ' + shortName;
        if (backBtn) { backBtn.textContent = label; backBtn.classList.remove('hidden'); }
        if (mobileBackBtn) { mobileBackBtn.textContent = label; mobileBackBtn.classList.remove('hidden'); }
      } else {
        backBtn?.classList.add('hidden');
        mobileBackBtn?.classList.add('hidden');
      }
    }
    // 「留言与来访」卡常驻侧栏（含朋友圈页签）：拜访好友时也能看自己的记录，
    // 与移动端 HUD「留言」钮的行为一致
    renderLotEffects(shown, state.activeLotOwnerId);
    // 拜访别人车场时带上本账号的驶离冷却剩余秒数，空位在场景里直接标「⏳冷却」置灰
    parkingScene.show(state.activeLotOwnerId, shown, me.id,
      isMineLot ? 0 : lotCooldownLeft(state.lotCooldowns, state.activeLotOwnerId));
    renderFriendLotNavigation(friends, activeIndex);

    $$('[data-home-note]').forEach(btn => {
      const active = btn.dataset.homeNote === state.homeNoteTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#home-messages').classList.toggle('hidden', state.homeNoteTab !== 'messages');
    $('#home-history').classList.toggle('hidden', state.homeNoteTab !== 'history');
    $('#lot-feed-card').classList.toggle('hidden', state.homeNoteTab !== 'feed');

    $('#home-messages').innerHTML = state.messages.length
      ? '<div class="msg-list">' + state.messages.slice(0, 20).map(m =>
        '<div class="msg-item"><span class="msg-icon" aria-hidden="true">💬</span>' +
        '<div class="msg-main"><b>' + nickAction(m.fromId, m.from) + '</b><p>' + esc(m.text) + '</p>' +
        '<small>' + fmt(m.createdAt) + '</small></div></div>').join('') + '</div>'
      : '<p class="lot-empty">还没有留言</p>';
    $('#home-history').innerHTML = renderHistoryItems(state.parkingHistory, 20, fmt, nickAction);
  }

  function renderLotEffects(shown: GameSlot[], lotOwnerId: string) {
    const el = document.getElementById('lot-effects-banner');
    if (!el) return;
    const now = Date.now();
    const entries: Array<{ cls: string; shortLabel: string; title: string; desc: string; carId: string }> = [];
    for (const slot of shown) {
      const car = slot.car;
      if (!car || car.playerId === lotOwnerId) continue;
      const modelId = car.model?.id;
      const parkedMs = car.parkedAt ? Math.max(0, now - car.parkedAt) : 0;
      const slotTag = (slot.index + 1) + '号位';
      if (modelId === 'sp06') {
        const active = isStinkActive(car.parkedAt || 0, now);
        const leftMin = Math.max(1, Math.ceil((20 * MINUTE_MS - parkedMs) / MINUTE_MS));
        entries.push({
          cls: active ? 'is-prank' : 'is-pending',
          shortLabel: '🗑️ 臭气熏天',
          title: '🗑️ ' + slotTag + ' 臭气熏天' + (active ? '（生效中）' : '（' + leftMin + 'm 后生效）'),
          desc: '同院其他好友的车提前 30 分钟可被举报，被抓多交 15% 洗车费（不破护盾与保险）',
          carId: car.id
        });
      } else if (modelId === 'sp03') {
        const active = isNoiseTaxActive(car.parkedAt || 0, now);
        const leftMin = Math.max(1, Math.ceil((30 * MINUTE_MS - parkedMs) / MINUTE_MS));
        entries.push({
          cls: active ? 'is-prank' : 'is-pending',
          shortLabel: '🔊 广场舞噪音',
          title: '🔊 ' + slotTag + ' 凤凰传奇外放' + (active ? '（生效中）' : '（' + leftMin + 'm 后生效）'),
          desc: '贴该车分成降至 65%/10%，本位贴条冷却延至 5 分钟',
          carId: car.id
        });
      } else if (modelId === 'sp04') {
        entries.push({
          cls: 'is-social',
          shortLabel: '🍬 顺手蹭喜糖',
          title: '🍬 ' + slotTag + ' 顺手蹭喜糖',
          desc: '同院邻居停满 15m 助其收益 +8%/辆，被贴条时向同院邻居均分喜糖',
          carId: car.id
        });
      } else if (modelId === 'sp_xmas') {
        const ready = parkedMs >= 240 * MINUTE_MS;
        entries.push({
          cls: 'is-social',
          shortLabel: '🛷 烟囱空投',
          title: '🛷 ' + slotTag + ' 烟囱空投' + (ready ? '（已达 4h）' : ''),
          desc: '停满 4h 安全回库将给车位主空投 5%（上限 6% 车队基准）圣诞袜小礼',
          carId: car.id
        });
      }
    }
    if (!entries.length) {
      el.innerHTML = '';
      el.classList.add('hidden');
      return;
    }
    const chipsHtml = entries.map(e =>
      '<button type="button" class="lot-effect-chip ' + e.cls + '" data-car-details="' + esc(e.carId) + '">' +
      '<b>' + esc(e.title) + '</b><span>' + esc(e.desc) + '</span></button>'
    ).join('');
    if (isMobileUi()) {
      const summaryLabel = entries.length === 1
        ? esc(entries[0].shortLabel)
        : '✨ 车场特效 · ' + entries.length + ' 项';
      el.innerHTML = '<details class="lot-effects-fold">' +
        '<summary class="lot-effects-trigger">' +
          '<span>' + summaryLabel + '</span>' +
          '<span class="hotspot-fold-arrow" aria-hidden="true">▾</span>' +
        '</summary>' +
        '<div class="lot-effects-panel">' +
          '<div class="hotspot-fold-sub">当前院内特殊车影响 · 点击查看车辆详情</div>' +
          '<div class="lot-effects-panel-list">' + chipsHtml + '</div>' +
        '</div>' +
      '</details>';
    } else {
      el.innerHTML = chipsHtml;
    }
    el.classList.remove('hidden');
  }

  function renderFriendLotNavigation(friends: FriendLot[], activeIndex: number) {
    const dock = document.getElementById('friend-dock');
    const dockAction = document.getElementById('friend-dock-action') as HTMLButtonElement | null;
    const carousel = $('#friend-carousel');
    const visiting = activeIndex >= 0;
    const mobile = isMobileUi();
    // 场景左右箭头：PC 拜访好友时的切换控件（移动端由样式隐藏）
    $('#lot-scene-arrows').classList.toggle('hidden', !visiting);
    // 移动端：有好友时常驻 #friend-dock；在家只展示「逛一家」单钮，不铺其他玩家胶囊，
    // 进别人家后左侧切为「回家」并展开横向好友胶囊流；PC 端沿用拜访时显示底部轮播条。
    const showDock = mobile ? friends.length > 0 : visiting;
    const showCarousel = visiting;
    if (dock) {
      dock.classList.toggle('hidden', !showDock);
      dock.classList.toggle('is-visiting', visiting);
    }
    carousel.classList.toggle('hidden', !showCarousel);
    if (dockAction) {
      dockAction.dataset.dockMode = visiting ? 'home' : 'next';
      dockAction.setAttribute('aria-label', visiting ? '回到自己的车库' : '一键逛下一家');
      const labelEl = dockAction.querySelector('.dock-action-label');
      if (labelEl) labelEl.textContent = visiting ? '回家' : '逛一家';
    }
    if (!showCarousel) return;

    if (visiting) {
      const previous = $<HTMLButtonElement>('#lot-previous');
      const next = $<HTMLButtonElement>('#lot-next');
      previous.dataset.friendId = friends[activeIndex - 1]?.id ?? '';
      next.dataset.friendId = friends[activeIndex + 1]?.id ?? '';
      previous.disabled = !previous.dataset.friendId;
      next.disabled = !next.dataset.friendId;
    }

    // 移动端快捷串门条按「黄金商圈 → 有空位 → 可举报 → 昵称」排序，自家出发一眼先看到最值得逛的好友
    const orderedFriends = mobile
      ? [...friends].sort((a, b) =>
        Number(b.isHotspot) - Number(a.isHotspot) ||
        Number(b.available > 0) - Number(a.available > 0) ||
        b.available - a.available ||
        b.reportable - a.reportable ||
        a.name.localeCompare(b.name, 'zh'))
      : friends;
    const activeId = visiting ? friends[activeIndex]?.id : '';

    const orderChanged = carousel.childElementCount !== orderedFriends.length ||
      orderedFriends.some((friend, index) => (carousel.children[index] as HTMLElement).dataset.friendId !== friend.id);
    if (orderChanged) {
      carousel.innerHTML = orderedFriends.map(({ id }) =>
        '<button type="button" class="friend-thumbnail" data-friend-id="' + esc(id) + '">' +
        '<span class="friend-avatar-wrap"><span class="friend-avatar" aria-hidden="true"></span><span class="friend-hot-dot" aria-hidden="true">🔥</span></span>' +
        '<span class="friend-identity"><strong></strong><small></small></span></button>'
      ).join('');
    }
    orderedFriends.forEach(({ id, name, initial, available, spots, isHotspot }, index) => {
      const card = carousel.children[index];
      card.setAttribute('aria-current', String(Boolean(activeId && id === activeId)));
      card.classList.toggle('is-hotspot', Boolean(isHotspot));
      card.classList.toggle('is-full', available === 0);
      card.querySelector('.friend-avatar')!.textContent = initial;
      card.querySelector('strong')!.textContent = name;
      card.querySelector('small')!.textContent = mobile
        ? (available > 0 ? '空' + available : '满')
        : '剩余 ' + available + ' / ' + spots.length;
    });
    if (orderChanged && visiting) centerActiveFriendThumbnail();
  }

  function centerActiveFriendThumbnail(behavior: ScrollBehavior = 'instant') {
    const carousel = $('#friend-carousel');
    const current = carousel.querySelector<HTMLElement>('[aria-current="true"]');
    if (!current || !carousel.clientWidth) return;
    const left = current.offsetLeft + (current.offsetWidth - carousel.clientWidth) / 2;
    carousel.scrollTo({ left, behavior });
  }

  function friendLots(): FriendLot[] {
    const me = state.me;
    if (!me) return [];
    const grouped = new Map<string, GameSlot[]>();
    for (const slot of state.slots) {
      if (slot.ownerId === me.id) continue;
      if (!grouped.has(slot.ownerId)) grouped.set(slot.ownerId, []);
      grouped.get(slot.ownerId)!.push(slot);
    }
    const revenge = revengeNicknames();
    const reportedMe = reportedMeIdSet();
    return Array.from(grouped, ([id, spots]) => {
      spots.sort((a, b) => a.index - b.index);
      const name = spots[0].ownerUsername || spots[0].ownerNickname;
      const parkName = spots[0].ownerParkName || '';
      const displayParkName = spots[0].ownerDisplayParkName || (parkName || name + '的停车场');
      const isPublic = spots.some(s => s.isPublic);
      const isDraining = spots.some(s => s.isDraining);
      const initial = isPublic ? '公' : ([...name][0] || '');
      const available = spots.filter(s => !s.car && !isBlockingCone(s) && !s.isDraining).length;
      const primeVacant = !isPublic && Boolean(spots[0] && !spots[0].car && !isBlockingCone(spots[0]));
      const myParked = spots.filter(s => s.car?.playerId === me.id).length;
      const reportable = spots.filter(isSlotReportable).length;
      const isHotspot = !isPublic && spots.some(s => s.isHotspot);
      const isTopRival = !isPublic && Boolean(state.topRival && state.topRival.id === id);
      return {
        id, name, parkName, displayParkName, initial, spots, available, primeVacant, myParked,
        pokedexTitle: spots[0].ownerPokedexTitle || '',
        pokedexCount: spots[0].ownerPokedexCount || 0,
        pokedexTotal: state.models.length || 26,
        reportable, isPublic, isDraining, isHotspot, isTopRival, isRevenge: !isPublic && revenge.has(name), isReportedMe: !isPublic && reportedMe.has(id)
      };
    });
  }

  function visitNextFriend() {
    const entries = [...friendLots()];
    if (!entries.length) return toast('还没有其他朋友加入', true);
    entries.sort((a, b) =>
      Number(b.available > 0) - Number(a.available > 0) ||
      Number(b.reportable > 0) - Number(a.reportable > 0) ||
      b.available - a.available ||
      b.reportable - a.reportable ||
      a.name.localeCompare(b.name, 'zh'));
    const currentIdx = entries.findIndex(item => item.id === state.activeLotOwnerId);
    const next = entries[(currentIdx + 1) % entries.length];
    state.lotBackStack = [];
    openParkingLot(next.id);
    scheduleRefresh();
  }


  function renderFriends(allFriends = friendLots()) {
    $$('[data-friends-filter]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.friendsFilter === state.friendsFilter));
    });
    const list = $('#friends-list');
    if (!allFriends.length) {
      $('#friends-count').textContent = '';
      list.innerHTML = '<p class="friends-empty">还没有朋友加入。朋友注册后会出现在这里。</p>';
      return;
    }

    let items = [...allFriends];
    if (state.friendsFilter === 'reportable') items = items.filter(f => f.reportable > 0);
    else if (state.friendsFilter === 'revenge') items = items.filter(f => f.isRevenge);
    else if (state.friendsFilter === 'reportedMe') items = items.filter(f => f.isReportedMe);

    if (state.friendsFilter === 'vacancy') {
      items.sort((a, b) => Number(b.isHotspot) - Number(a.isHotspot) || Number(a.isPublic) - Number(b.isPublic) || b.available - a.available || b.reportable - a.reportable || a.name.localeCompare(b.name, 'zh'));
    } else if (state.friendsFilter === 'reportable') {
      items.sort((a, b) => b.reportable - a.reportable || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
    } else if (state.friendsFilter === 'revenge') {
      items.sort((a, b) => Number(b.isTopRival) - Number(a.isTopRival) || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
    } else if (state.friendsFilter === 'reportedMe') {
      items.sort((a, b) => b.reportable - a.reportable || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
    } else {
      items.sort((a, b) => Number(b.isHotspot) - Number(a.isHotspot) || Number(a.isPublic) - Number(b.isPublic) || a.name.localeCompare(b.name, 'zh'));
    }

    const publicCount = allFriends.filter(f => f.isPublic).length;
    const realFriendCount = allFriends.length - publicCount;
    $('#friends-count').textContent = publicCount
      ? (items.length + ' 个车场（' + realFriendCount + ' 位朋友 + ' + publicCount + ' 处公共）')
      : (items.length + ' / ' + allFriends.length + ' 位朋友');
    if (!items.length) {
      const msg = state.friendsFilter === 'reportable'
        ? '雷达暂无目标，主动拜访可发现已开放但未曝光的早举报车辆'
        : state.friendsFilter === 'revenge'
          ? '近3天还没有贴过你条的好友'
          : state.friendsFilter === 'reportedMe'
            ? '近3天还没有举报过你的好友'
            : '暂无符合条件的朋友';
      list.innerHTML = '<p class="friends-empty">' + msg + '</p>';
      return;
    }

    const now = Date.now();
    list.innerHTML = items.map(f => {
      const initial = f.initial || ([...f.name][0] || '');
      const tags = [];
      if (f.isPublic) {
        tags.push('<span class="badge public-lot">🏛️ 公共车场 ' + PUBLIC_SLOT_MULTIPLIER + '×</span>');
        tags.push(f.isDraining
          ? '<span class="badge warn">⏳ 缩容撤场中</span>'
          : '<span class="badge self">无贴条 · 3h起公开举报</span>');
      }
      if (f.isHotspot) tags.push('<span class="badge hot is-hotspot-badge">🔥 黄金商圈 ' + HOTSPOT_MULTIPLIER + '×</span>');
      if (f.primeVacant) tags.push('<span class="badge hot">👑 1号旺位空</span>');
      if (f.isTopRival) tags.push('<span class="badge rival">⚔️ 头号宿敌</span>');
      if (f.myParked) tags.push('<span class="badge parked">我停了 ' + f.myParked + ' 辆</span>');
      if (f.reportable) tags.push('<span class="badge warn">可举报 ' + f.reportable + '</span>');
      if (f.isRevenge && !f.isTopRival) tags.push('<span class="badge self">近3天贴过我</span>');
      if (f.isReportedMe) tags.push('<span class="badge warn">近3天举报过我</span>');
      for (const fx of lotSpecialEffectTags(f.spots, f.id)) {
        tags.push('<span class="badge ' + (fx.polarity === 'neg' ? 'effect-neg' : 'effect-pos') + '">' + esc(fx.badgeText) + '</span>');
      }
      // 本账号对该车场的驶离冷却剩余秒数：冷却期间整场不可新停，空位格从「可停」变「⏳冷却」
      const cdSec = lotCooldownLeft(state.lotCooldowns, f.id);
      const statuses = f.spots.map(s => {
        const canReport = isSlotReportable(s);
        const q = canReport ? s.car?.ticketPenalty?.report : undefined;
        const details = q
          ? '<small class="slot-report">' + (q.isBigFish ? '🐟 大肥鱼' : '早举报') + ' ' + Math.round(q.successRate * 100) +
            '% · 赏金 +' + q.instantReward + '</small>'
          : '';
        const isWelcome = Boolean(!s.car && s.cone?.mode === 'welcome');
        const isBlocked = Boolean(!s.car && (isBlockingCone(s) || s.isDraining));
        const isCooling = Boolean(!s.car && !isBlocked && cdSec > 0);
        const slotState = s.car ? 'is-occupied' : isBlocked ? 'is-locked' : isCooling ? 'is-cd' : 'is-vacant';
        // 车位上有车时标出车主：自己的车高亮显示「★ 我停的」，别人的车显示车主名
        const isMineCar = Boolean(s.car && s.car.playerId === state.me?.id);
        const owner = s.car
          ? '<small class="slot-owner' + (isMineCar ? ' is-mine-car' : '') + '">' +
            (isMineCar ? '★ 我停的' : '👤 ' + esc(s.car.ownerNickname)) + '</small>'
          : '';
        const tempInfo = s.car && s.car.expiresAt && s.car.expiresAt > 0
          ? '<small class="slot-temp">⏳体验剩 ' + esc(formatTempRemaining(s.car.expiresAt, now)) + '</small>'
          : '';
        // 不标 1/2/3 号位，也不按旺位/商圈特殊化车位格——商圈朋友整卡背景已是金调；
        // 空位显示可停（冷却中显示剩余时间），占用显示车型与车主
        const body = s.car
          ? '<strong>' + esc(s.car.model.name) + '</strong>' + owner + tempInfo
          : s.isDraining
            ? '<strong>🚧 撤场中</strong>'
            : isBlocked
              ? '<strong>🚧 施工中</strong>'
              : isCooling
                ? '<strong>⏳ 冷却 ' + esc(fmtCooldownShort(cdSec)) + '</strong>'
                : isWelcome
                  ? '<strong>🏮 迎宾</strong>'
                  : '<strong>可停</strong>';
        return '<span class="friend-slot ' + slotState +
          (canReport ? ' is-reportable' : '') + '" data-no="' + (s.index + 1) + '">' + body + details + '</span>';
      }).join('');
      return '<button type="button" class="friend-card' + (f.isHotspot ? ' is-hotspot' : '') + (f.isPublic ? ' is-public-lot' : '') + '" data-friend-id="' + esc(f.id) + '">' +
        '<span class="friend-card-header"><span class="friend-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
        // 停车库名与用户名分行各自省略：库名再长也不吞掉用户名
        '<span class="friend-identity"><strong>' + esc(f.parkName || f.name) + '</strong>' +
        (f.parkName && f.parkName !== f.name ? '<span class="park-sub-owner">' + esc(f.name) + '</span>' : '') +
        '<small>剩余 ' + f.available + ' / ' + f.spots.length + ' 个车位</small></span>' +
        '<span class="friend-visit">拜访 <span aria-hidden="true">↗</span></span></span>' +
        (tags.length ? '<span class="friend-tags">' + tags.join('') + '</span>' : '') +
        '<span class="friend-slots">' + statuses + '</span></button>';
    }).join('');
  }

  function bindControls() {
    $('#lot-next-smart').onclick = visitNextFriend;
    let carouselWidth = 0;
    new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (carouselWidth === width) return;
      carouselWidth = width;
      centerActiveFriendThumbnail();
    }).observe($('#friend-carousel'));

    $('#lot-back').onclick = () => {
      const prevId = state.lotBackStack.pop();
      if (!prevId) return;
      openParkingLot(prevId);
      scheduleRefresh();
    };

    $('#lot-navigation').onclick = () => {
      state.lotBackStack = [];
      if (state.activeLotOwnerId && state.activeLotOwnerId !== state.me!.id) openParkingLot(state.me!.id);
      else switchTab('friends');
      scheduleRefresh();
    };

  }

  const clicks = [
    { selector: '#lot-back-mobile', run: () => {
        const prevId = state.lotBackStack.pop();
        if (!prevId) return;
        openParkingLot(prevId);
        scheduleRefresh();
    } },
    { selector: '#friend-dock-action', run: (btn: HTMLButtonElement) => {
        if (btn.dataset.dockMode === 'home') {
          if (!state.me) return;
          state.lotBackStack = [];
          openParkingLot(state.me.id);
          scheduleRefresh();
        } else {
          visitNextFriend();
        }
    } },
    { selector: '#go-home-btn', run: () => {
        if (!state.me) return;
        state.lotBackStack = [];
        openParkingLot(state.me.id);
        scheduleRefresh();

    } },
    { selector: '[data-friends-filter]', run: (button: HTMLButtonElement) => {
        state.friendsFilter = button.dataset.friendsFilter!;
        renderFriends();

    } },
    { selector: '[data-visit-player]', run: (visitPlayer: HTMLButtonElement) => {
        const targetId = visitPlayer.dataset.visitPlayer!;
        if (visitPlayer.dataset.locateBack === '1' && state.activeLotOwnerId && targetId !== state.activeLotOwnerId) {
          if (state.lotBackStack[state.lotBackStack.length - 1] !== state.activeLotOwnerId) {
            state.lotBackStack.push(state.activeLotOwnerId);
            if (state.lotBackStack.length > 10) state.lotBackStack.shift();
          }
        }
        closeModal();
        openParkingLot(targetId);
        scheduleRefresh();

    } },
    { selector: '[data-home-note]', run: (homeNoteBtn: HTMLButtonElement) => {
        state.homeNoteTab = homeNoteBtn.dataset.homeNote!;
        renderParkingLot(friendLots());
        if (state.homeNoteTab === 'history') onOpenHistory?.();

    } },
    { selector: '[data-friend-id]', run: (friend: HTMLButtonElement) => {
        state.lotBackStack = [];
        openParkingLot(friend.dataset.friendId!);
        scheduleRefresh();

    } },
    { selector: '[data-go-garage]', run: () => {
        closeModal();
        switchTab('garage');
    } },
  ];

  return { bindControls, clicks, isActiveOther, nickAction, revengeNicknames, openParkingLot, renderParkingLot, friendLots, renderFriends };
}
