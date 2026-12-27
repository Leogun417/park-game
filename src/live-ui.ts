import { $, formatDateTime } from './ui-dom.js';
import { playShieldBurst } from './vfx.js';
import type { GameEvent } from './game-sync.js';
import type { GameSlot } from './game-api.js';
import type { CarModel } from './garage.js';
import type { MovementEvent } from './shared/movement.js';
import type { createLotsUi } from './lots-ui.js';
import type { UiServices } from './ui-services.js';

interface LiveUiOptions extends Pick<UiServices, 'state' | 'parkingScene' | 'sync' | 'toast' | 'closeModal'> {
  lots: ReturnType<typeof createLotsUi>;
  updateMovedSlot(slot: GameSlot): void;
  renderHomeCars?: () => void;
  renderGarage?: () => void;
}

export function createLiveUi({ state, parkingScene, sync, toast, closeModal, lots, updateMovedSlot, renderHomeCars, renderGarage }: LiveUiOptions) {
  const { scheduleRefresh } = sync;
  const { friendLots, renderParkingLot, renderFriends, openParkingLot } = lots;
  const appliedMovementIds = new Set<string>();

  function rememberMovement(id: string) {
    if (!id) return;
    appliedMovementIds.add(id);
    if (appliedMovementIds.size > 120) {
      const oldest = appliedMovementIds.values().next().value;
      if (oldest) appliedMovementIds.delete(oldest);
    }
  }

  function flushMovementRender() {
    const friends = friendLots();
    renderParkingLot(friends);
    renderHomeCars?.();
    if (state.currentTab === 'friends') renderFriends(friends);
    if (state.currentTab === 'garage') renderGarage?.();
  }

  function handleGameEvent(d: GameEvent) {
    if (!state.me) return;
    if (d.type === 'movement') {
      // 已由本次 HTTP 响应乐观应用过的同 ID 移动事件直接跳过，避免重复 invalidateLots 拖慢刷新
      if (appliedMovementIds.has(d.id)) return;
      showMovement(d);
      const applied = applyMovement(d);
      if (d.reason === 'valet' && d.carOwnerId === state.me.id) {
        toast('代驾已将「' + d.model.name + '」送回车库，停车收益和代驾费可在金币流水查看');
      }
      if (d.reason === 'park' && d.lotOwnerId === state.me.id && d.carOwnerId !== state.me.id) {
        toast(d.by + ' 将「' + d.model.name + '」停进了你的 ' + (d.slotIndex + 1) + ' 号车位' +
          (d.message ? ' · 「' + d.message + '」' : ''), false, 8000);
      }
      // 乐观更新失败（本地状态已过期）或正在围观该车场 / 朋友列表，均强制全量对齐
      if (!applied || d.lotOwnerId === state.activeLotOwnerId || state.currentTab === 'friends') {
        scheduleRefresh();
        return;
      }
      if (d.lotOwnerId !== state.me.id && d.carOwnerId !== state.me.id) return;
    } else if (d.type === 'income') {
      // 定时挂账收益静默刷新数据即可，不再弹出底部提示气泡
    } else if (d.type === 'report-reward') {
      const myUser = state.me.username || state.me.nickname;
      (d.list || []).forEach(w => {
        if ((w.username || w.nickname) === myUser) toast('举报榜第 ' + w.rank + ' 名（' + w.reports + ' 次举报）获奖 ' + w.reward.toLocaleString('zh-CN') + ' 金币');
      });
    } else if (d.type === 'ticketed') {
      if (d.reason === 'shield') playShieldBurst();
      const notice = d.reason === 'shield'
        ? d.by + ' 试图动你的「' + d.modelName + '」，已触发【你知道我爸是谁吗】免疫并开启金牌护盾至 8h！'
        : d.reason === 'ticket'
          ? d.by + ' 给你的「' + d.modelName + '」贴了条' + (d.nightRelocated ? '' : '，车辆已回库')
          : d.by;
      toast(notice +
        (d.fine ? '，罚款 −' + d.fine.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.income ? '，停车收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.message ? ' · ' + d.message : ''), d.reason !== 'shield', 8000);
    } else if (d.type === 'adjust') {
      toast('管理员调整 ' + (d.amount > 0 ? '+' : '') + d.amount);
    } else if (d.type === 'gift') {
      toast(d.expiresAt > 0
        ? '收到管理员限时体验车 ' + d.name + ' × ' + d.count + '（有效期至 ' + formatDateTime(d.expiresAt) + '），快去停进车位赚金币！'
        : '收到管理员赠送的 ' + d.name + ' × ' + d.count + '，已入库', false, 7000);
    } else if (d.type === 'renew') {
      toast('管理员将你的' + (d.name ? '「' + d.name + '」' : '') + '体验车 × ' + d.count +
        ' 的到期时间调整至 ' + formatDateTime(d.expiresAt), false, 7000);
    } else if (d.type === 'car-expired') {
      sync.invalidateLots();
      toast('活动体验车「' + d.modelName + '」已到期自动回收' +
        (d.income ? '，结算停车收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : ''), false, 7000);
    }
    scheduleRefresh();
  }

  function showMovement(event: MovementEvent<CarModel>) {
    if (!document.hidden && state.currentTab === 'home' && !$('#app').classList.contains('hidden')) parkingScene.play(event);
  }

  function applyMovement(event: MovementEvent<CarModel>, options?: { deferRender?: boolean; skipInvalidate?: boolean }) {
    if (appliedMovementIds.has(event.id)) return false;
    rememberMovement(event.id);
    if (!options?.skipInvalidate) sync.invalidateLots();
    const slot = state.slots.find(s => s.id === event.slotId);
    if (!slot) return false;
    const previous = slot.car?.id;
    const myCar = event.carOwnerId === state.me?.id ? state.cars.find(c => c.id === event.carId) : undefined;
    if (event.direction === 'in') {
      if (slot.car || myCar?.parkingId) return false;
      slot.car = {
        id: event.carId, valetAt: event.valetAt || 0, valetMode: event.valetMode, valetFree: event.valetFree,
        expiresAt: event.expiresAt || myCar?.expiresAt || 0, parkingId: event.parkingId, playerId: event.carOwnerId, ownerNickname: event.by, model: event.model,
        accruedCoin: 0, factor: event.carOwnerId === event.lotOwnerId ? 0 : event.model.multiplier,
        parkedAt: Date.now(), settledMinutes: 0
      };
      if (myCar) {
        myCar.status = 'PARKED';
        myCar.valetAt = event.valetAt || 0;
        myCar.valetMode = event.valetMode;
        myCar.valetFree = event.valetFree;
        myCar.parkingId = event.parkingId;
        myCar.parkedSlotId = event.slotId;
        myCar.parkedAtOwnerId = event.lotOwnerId;
        myCar.parkedAtOwner = slot.ownerUsername || slot.ownerNickname;
        myCar.parkedAtParkName = slot.ownerDisplayParkName || '';
        myCar.slotIndex = event.slotIndex;
        myCar.accruedCoin = 0;
        myCar.settledMinutes = 0;
        myCar.parkedAt = Date.now();
        myCar.factor = event.carOwnerId === event.lotOwnerId ? 0 : event.model.multiplier;
      }
    } else {
      if (previous !== event.carId || slot.car?.parkingId !== event.parkingId ||
          (myCar && myCar.parkingId !== event.parkingId)) return false;
      slot.car = null;
      if (myCar) {
        myCar.status = 'IDLE';
        myCar.driftUntil = 0;
        myCar.hiddenUntil = 0;
        myCar.valetAt = 0;
        myCar.valetMode = 'return';
        myCar.valetFree = false;
        myCar.parkingId = null;
        myCar.parkedSlotId = null;
        myCar.parkedAtOwnerId = null;
        myCar.parkedAtOwner = '';
        myCar.parkedAtParkName = '';
        myCar.slotIndex = null;
        myCar.accruedCoin = 0;
        myCar.settledMinutes = 0;
        myCar.parkedAt = 0;
        myCar.factor = 0;
        myCar.activeShield = null;
      }
    }
    updateMovedSlot(slot);
    if (!options?.deferRender) flushMovementRender();
    return true;
  }

  function applyMovementsBatch(events: readonly MovementEvent<CarModel>[]) {
    if (!events.length) return;
    sync.invalidateLots();
    for (const event of events) {
      showMovement(event);
      applyMovement(event, { deferRender: true, skipInvalidate: true });
    }
    flushMovementRender();
  }

  function handleForegroundResume() {
    if (!state.token || document.hidden || $('#app').classList.contains('hidden')) return;
    parkingScene.clearAnimations();
    sync.resume();
  }

  function finishMovement(event: MovementEvent<CarModel>, options?: { stay?: boolean }) {
    closeModal();
    if (!options?.stay) openParkingLot(event.lotOwnerId);
    showMovement(event);
    applyMovement(event);
    scheduleRefresh();
  }

  return { handleGameEvent, showMovement, applyMovement, applyMovementsBatch, handleForegroundResume, finishMovement };
}
