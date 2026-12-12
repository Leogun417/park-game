import { escapeMarkup as esc } from './parking-scene.js';
import { $, $$ } from './ui-dom.js';
import { HOTSPOT_MULTIPLIER, MINUTE_MS, PRIME_SLOT_INDEX, PRIME_SLOT_MULTIPLIER, reportThresholds } from './shared/economy.js';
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
    const isPrime = Boolean(slot.isPrime ?? slot.index === PRIME_SLOT_INDEX);
    const { radarMinutes } = reportThresholds(slot.car.model.style, isPrime);
    return now - slot.car.parkedAt >= radarMinutes * MINUTE_MS;
  }

  function revengeNicknames() {
    const set = new Set<string>();
    const ticketedIds = new Set(state.ticketedMeIds || []);
    for (const s of state.slots) {
      if (ticketedIds.has(s.ownerId)) set.add(s.ownerUsername || s.ownerNickname);
    }
    for (const l of state.ledger) {
      if (l.type === 'TICKET_FINE' && l.amount < 0 && l.counterpartyNickname) {
        set.add(l.counterpartyNickname);
      }
    }
    return set;
  }

  function reportedMeIdSet() {
    const set = new Set<string>(state.reportedMeIds || []);
    for (const l of state.ledger) {
      if (l.type === 'REPORT_FINE' && l.amount < 0 && l.counterpartyNickname) {
        const id = playerNameToId(l.counterpartyNickname);
        if (id) set.add(id);
      }
    }
    return set;
  }

  function lotSlots(ownerId: string) {
    return state.slots.filter(s => s.ownerId === ownerId).sort((a, b) => a.index - b.index);
  }

  function lotCount(list: GameSlot[]) {
    const locked = list.filter(s => !s.car && s.cone).length;
    const free = list.filter(s => !s.car && !s.cone).length;
    return free + ' 个空位 / ' + list.length + ' 个车位' + (locked ? '（' + locked + ' 个施工锁）' : '');
  }

  function openParkingLot(ownerId: string) {
    const animateThumbnail = state.currentTab === 'home' && !$('#friend-carousel').classList.contains('hidden') &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches;
    state.activeLotOwnerId = ownerId;
    renderParkingLot(friendLots());
    onLotSwitch?.();
    switchTab('home');
    centerActiveFriendThumbnail(animateThumbnail ? 'smooth' : 'instant');
  }

  function renderHotspotBanners() {
    const html = state.hotspots.length
      ? '<strong>🔥 今日黄金商圈（' + HOTSPOT_MULTIPLIER + '× · 每日 08:00 刷新）</strong>' + state.hotspots.map(h => {
        const isMe = state.me && h.id === state.me.id;
        const label = h.displayParkName + (isMe ? '（我家）' : '');
        return '<button type="button" class="hotspot-chip" data-visit-player="' + esc(h.id) + '">' + esc(label) + '</button>';
      }).join('')
      : '';
    for (const id of ['#hotspot-banner', '#friends-hotspot-banner']) {
      const el = $(id);
      if (!el) continue;
      el.innerHTML = html;
      el.classList.toggle('hidden', !html);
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
    const homeBadge = $('#tab-home-badge');
    if (homeBadge) {
      homeBadge.textContent = String(foreignCount);
      homeBadge.classList.toggle('hidden', foreignCount === 0);
    }
    const myTitle = me.parkName ? me.parkName : '我的停车场';
    const isLotHot = state.hotspots.some(h => h.id === state.activeLotOwnerId);
    $('#lot-title').textContent = (isMine ? myTitle : visited.displayParkName) + (isLotHot ? ' 🔥' + HOTSPOT_MULTIPLIER + '×' : '');
    $('#lot-count').textContent = (isMine ? '' : '车场主：' + visited.name + ' · ') + lotCount(shown);
    $('#lot-navigation').textContent = isMine ? '拜访车场' : '返回我的';
    $<HTMLButtonElement>('#lot-next-smart').disabled = !friends.length;
    const backBtn = $('#lot-back');
    if (backBtn) {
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
        backBtn.textContent = '← 返回 ' + shortName;
        backBtn.classList.remove('hidden');
      } else {
        backBtn.classList.add('hidden');
      }
    }
    $('#lot-messages').classList.toggle('hidden', !isMine);
    parkingScene.show(state.activeLotOwnerId, shown, me.id);
    renderFriendLotNavigation(friends, activeIndex);

    $$('[data-home-note]').forEach(btn => {
      const active = btn.dataset.homeNote === state.homeNoteTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#home-messages').classList.toggle('hidden', state.homeNoteTab !== 'messages');
    $('#home-history').classList.toggle('hidden', state.homeNoteTab !== 'history');

    $('#home-messages').innerHTML = state.messages.length
      ? state.messages.slice(0, 5).map(m => '<div class="lot-note"><b>' + nickAction(m.fromId, m.from) + '</b><p>' +
        esc(m.text) + '</p><small>' + fmt(m.createdAt) + '</small></div>').join('')
      : '<p class="lot-empty">还没有留言</p>';
    $('#home-history').innerHTML = renderHistoryItems(state.parkingHistory, 8, fmt, nickAction);
  }

  function renderFriendLotNavigation(friends: FriendLot[], activeIndex: number) {
    const carousel = $('#friend-carousel');
    const visiting = activeIndex >= 0;
    $('#lot-scene-arrows').classList.toggle('hidden', !visiting);
    carousel.classList.toggle('hidden', !visiting);
    if (!visiting) return;

    const previous = $<HTMLButtonElement>('#lot-previous');
    const next = $<HTMLButtonElement>('#lot-next');
    previous.dataset.friendId = friends[activeIndex - 1]?.id ?? '';
    next.dataset.friendId = friends[activeIndex + 1]?.id ?? '';
    previous.disabled = !previous.dataset.friendId;
    next.disabled = !next.dataset.friendId;

    const orderChanged = carousel.childElementCount !== friends.length ||
      friends.some((friend, index) => (carousel.children[index] as HTMLElement).dataset.friendId !== friend.id);
    if (orderChanged) {
      carousel.innerHTML = friends.map(({ id }) =>
        '<button type="button" class="friend-thumbnail" data-friend-id="' + esc(id) + '">' +
        '<span class="friend-avatar" aria-hidden="true"></span>' +
        '<span class="friend-identity"><strong></strong><small></small></span></button>'
      ).join('');
    }
    friends.forEach(({ name, initial, available, spots }, index) => {
      const card = carousel.children[index];
      card.setAttribute('aria-current', String(index === activeIndex));
      card.querySelector('.friend-avatar')!.textContent = initial;
      card.querySelector('strong')!.textContent = name;
      card.querySelector('small')!.textContent = '剩余 ' + available + ' / ' + spots.length;
    });
    if (orderChanged) centerActiveFriendThumbnail();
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
      const initial = [...name][0] || '';
      const available = spots.filter(s => !s.car && !s.cone).length;
      const primeVacant = Boolean(spots[0] && !spots[0].car && !spots[0].cone);
      const myParked = spots.filter(s => s.car?.playerId === me.id).length;
      const reportable = spots.filter(isSlotReportable).length;
      const isHotspot = spots.some(s => s.isHotspot);
      const isTopRival = Boolean(state.topRival && state.topRival.id === id);
      return {
        id, name, parkName, displayParkName, initial, spots, available, primeVacant, myParked,
        reportable, isHotspot, isTopRival, isRevenge: revenge.has(name), isReportedMe: reportedMe.has(id)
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
      items.sort((a, b) => Number(b.isHotspot) - Number(a.isHotspot) || b.available - a.available || b.reportable - a.reportable || a.name.localeCompare(b.name, 'zh'));
    } else if (state.friendsFilter === 'reportable') {
      items.sort((a, b) => b.reportable - a.reportable || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
    } else if (state.friendsFilter === 'revenge') {
      items.sort((a, b) => Number(b.isTopRival) - Number(a.isTopRival) || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
    } else if (state.friendsFilter === 'reportedMe') {
      items.sort((a, b) => b.reportable - a.reportable || b.available - a.available || a.name.localeCompare(b.name, 'zh'));
    } else {
      items.sort((a, b) => Number(b.isHotspot) - Number(a.isHotspot) || a.name.localeCompare(b.name, 'zh'));
    }

    $('#friends-count').textContent = items.length + ' / ' + allFriends.length + ' 位朋友';
    if (!items.length) {
      const msg = state.friendsFilter === 'reportable'
        ? '雷达暂无目标，主动拜访可发现已开放但未曝光的早报车辆'
        : state.friendsFilter === 'revenge'
          ? '还没有贴过你条的好友'
          : state.friendsFilter === 'reportedMe'
            ? '还没有举报过你的好友'
            : '暂无符合条件的朋友';
      list.innerHTML = '<p class="friends-empty">' + msg + '</p>';
      return;
    }

    list.innerHTML = items.map(f => {
      const initial = [...f.name][0] || '';
      const tags = [];
      if (f.isHotspot) tags.push('<span class="badge hot">🔥 黄金商圈 ' + HOTSPOT_MULTIPLIER + '×</span>');
      if (f.primeVacant) tags.push('<span class="badge hot">👑 1号旺位空</span>');
      if (f.isTopRival) tags.push('<span class="badge rival">⚔️ 头号宿敌</span>');
      if (f.myParked) tags.push('<span class="badge parked">我停了 ' + f.myParked + ' 辆</span>');
      if (f.reportable) tags.push('<span class="badge warn">可举报 ' + f.reportable + '</span>');
      if (f.isRevenge && !f.isTopRival) tags.push('<span class="badge self">曾贴过我</span>');
      if (f.isReportedMe) tags.push('<span class="badge warn">曾举报过我</span>');
      const statuses = f.spots.map(s => {
        const canReport = isSlotReportable(s);
        const isPrime = Boolean(s.isPrime ?? s.index === PRIME_SLOT_INDEX);
        const q = canReport ? s.car?.ticketPenalty?.report : undefined;
        const details = q ? '<small>' + q.minMinutes / 60 + 'h 可报 · ' + q.radarMinutes / 60 + 'h 曝光 · ' + q.fullMinutes / 60 +
          'h 大肥鱼</small><small>成功率 ' + Number((q.successRate * 100).toFixed(2)) + '% · 预计扣 ' + q.fine +
          ' · 路人罚金倍率 ' + Number((q.nightMultiplier * 100).toFixed(2)) + '% · 甩尾 ' + Number((q.driftRate * 100).toFixed(2)) + '%' +
          (q.failureFine ? ' · 普通失败 ' + Number((q.failureRate * 100).toFixed(2)) + '% −' + q.failureFine : ' · 普通失败 0%') + ' · 赏金 +' + q.instantReward + (q.isBigFish ? ' · 分红估计 +' + q.estimatedDividendDelta : ' · 无贡献') + '</small>' : '';
        return '<span class="friend-slot ' + (s.car ? 'is-occupied' : '') + (canReport ? ' is-reportable' : '') + '">' +
          '<small>' + (isPrime ? '👑' : '') + (s.index + 1) + ' 号位' + (canReport ? (q?.isBigFish ? ' · 大肥鱼' : ' · 早报') : s.cone ? ' · 施工锁' : isPrime ? ' · ' + PRIME_SLOT_MULTIPLIER + '×' : '') + '</small>' +
          '<strong>' + (s.car ? esc(s.car.model.name) : s.cone ? '🚧 施工中' : '空位') + '</strong>' + details + '</span>';
      }).join('');
      return '<button type="button" class="friend-card" data-friend-id="' + esc(f.id) + '">' +
        '<span class="friend-card-header"><span class="friend-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
        '<span class="friend-identity"><strong>' + esc(f.parkName || f.name) +
        (f.parkName ? '<span class="park-sub-owner">(' + esc(f.name) + ')</span>' : '') + '</strong>' +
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

    $$('[data-friends-filter]').forEach(button => {
      button.onclick = () => {
        state.friendsFilter = button.dataset.friendsFilter!;
        renderFriends();
      };
    });
  }

  const clicks = [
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
  ];

  return { bindControls, clicks, isActiveOther, nickAction, revengeNicknames, openParkingLot, renderParkingLot, friendLots, renderFriends };
}
