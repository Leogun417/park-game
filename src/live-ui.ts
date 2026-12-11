import { $ } from './ui-dom.js';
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
}

export function createLiveUi({ state, parkingScene, sync, toast, closeModal, lots, updateMovedSlot, renderHomeCars }: LiveUiOptions) {
  const { scheduleRefresh } = sync;
  const { friendLots, renderParkingLot, renderFriends, openParkingLot } = lots;

  function handleGameEvent(d: GameEvent) {
    if (!state.me) return;
    if (d.type === 'movement') {
      showMovement(d);
      const applied = applyMovement(d);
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
      toast('停车收益挂账 +' + d.amount + ' 金币（回车库时结算）');
    } else if (d.type === 'report-reward') {
      const myUser = state.me.username || state.me.nickname;
      (d.list || []).forEach(w => {
        if ((w.username || w.nickname) === myUser) toast('举报榜第 ' + w.rank + ' 名（' + w.reports + ' 次举报）获奖 ' + w.reward.toLocaleString('zh-CN') + ' 金币');
      });
    } else if (d.type === 'ticketed') {
      const notice = d.reason === 'shield'
        ? d.by + ' 试图动你的「' + d.modelName + '」，已触发【你知道我爸是谁吗】免疫并开启金牌护盾至 8h！'
        : d.reason === 'ticket' ? d.by + ' 给你的「' + d.modelName + '」贴了条，车辆已回库' : d.by;
      toast(notice +
        (d.fine ? '，罚款 −' + d.fine.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.income ? '，停车收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : '') +
        (d.message ? ' · ' + d.message : ''), d.reason !== 'shield', 8000);
    } else if (d.type === 'adjust') {
      toast('管理员调整 ' + (d.amount > 0 ? '+' : '') + d.amount);
    } else if (d.type === 'gift') {
      toast(d.durationHours > 0
        ? '收到管理员限时体验车 ' + d.name + ' × ' + d.count + '（有效期 ' + d.durationHours + ' 小时），快去停进车位赚金币！'
        : '收到管理员赠送的 ' + d.name + ' × ' + d.count + '，已入库', false, 7000);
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

  function applyMovement(event: MovementEvent<CarModel>) {
    sync.invalidateLots();
    const slot = state.slots.find(s => s.id === event.slotId);
    if (!slot) return false;
    const previous = slot.car?.id;
    if (event.direction === 'in') {
      if (previous === event.carId) return true;
      slot.car = {
        id: event.carId, playerId: event.carOwnerId, ownerNickname: event.by, model: event.model,
        accruedCoin: 0, factor: event.carOwnerId === event.lotOwnerId ? 0 : event.model.multiplier,
        parkedAt: Date.now(), settledMinutes: 0
      };
    } else {
      if (!previous) return true;
      if (previous !== event.carId) return false;
      slot.car = null;
    }
    updateMovedSlot(slot);
    const friends = friendLots();
    renderParkingLot(friends);
    renderHomeCars?.();
    renderFriends(friends);
    return true;
  }

  function handleForegroundResume() {
    if (!state.token || document.hidden || $('#app').classList.contains('hidden')) return;
    parkingScene.clearAnimations();
    sync.resume();
  }

  function finishMovement(event: MovementEvent<CarModel>) {
    closeModal();
    openParkingLot(event.lotOwnerId);
    showMovement(event);
    applyMovement(event);
    scheduleRefresh();
  }

  return { handleGameEvent, showMovement, applyMovement, handleForegroundResume, finishMovement };
}
