import { VALET_HOURS, VALET_LIMIT, VALET_RELOCATE_FEE_RATE, VALET_RETURN_FEE_RATE, valetClock, valetTime, valetFee, type ValetMode } from './shared/valet.js';
import { escapeMarkup as esc, vehicleImage as carImg, showcaseVehicleImage as fxCarImg } from './parking-scene.js';
import { playShieldBurst, playSpecialSkillFx } from './vfx.js';
import { fmtCooldownSec, isMobileUi, lotCooldownLeft } from './ui-dom.js';
import { sortOwnedCars, tempCarBadge, type CarModel } from './garage.js';
import { dispatchMissionById } from './shared/dispatch.js';
import { isNoiseTaxActive, isStinkActive, lotSpecialEffectTags, SPECIAL_MODEL_MAP, specialModsForCar } from './shared/special-cars.js';
import type { createGameApi, DispatchState, GamePlayer, GameCar, GameSlot, TicketRule, TicketPenalty } from './game-api.js';
import type { createGameSync } from './game-sync.js';
import type { ShopState } from './item-shop.js';
import type { MovementEvent } from './shared/movement.js';
import {
  BOOST_BPS, MINUTE_MS, CAP_MINUTES, OVERTIME_CAP_MINUTES,
  PRIME_SLOT_INDEX, PRIME_SLOT_MULTIPLIER, HOTSPOT_MULTIPLIER, PUBLIC_SLOT_MULTIPLIER, TICKET_DAILY_FULL_LIMIT,
  TICKET_HOST_SHARE, TICKET_EXTRA_SHARE, FINE_CURVE,
  REPORT_COOLDOWN_MINUTES, coffeeReportSuccessRate, slotMultiplier, parkingBoostBps,
  holdIncentiveQuote, incomeCurveForStyle, incomeCurveRates, nightCruiseBonusAmount, parkingHourlyRateAt,
  parkingIncomeAt, daylightMinutes, enforcementQuote, reportThresholds, safeParkMinutes, ticketHostReward
} from './shared/economy.js';

/** 先转义，再把 **文字** 变成加粗。只用于我们自己写死的玩家文案。 */
const rich = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

interface ParkingUiOptions {
  view: () => {
    token: string; me: GamePlayer | null; cars: GameCar[]; models: CarModel[]; specialModels?: CarModel[]; slots: GameSlot[];
    ownerCars: Record<string, GameCar[]>; activeLotOwnerId: string; currentTab: string;
    lotCooldowns: Record<string, number>; reportCooldownUntil: number; reportCoffeeActive?: boolean; shopState: ShopState;
    dispatchState?: DispatchState | null;
  };
  api: ReturnType<typeof createGameApi>['request'];
  sync: Pick<ReturnType<typeof createGameSync>, 'lotRevision' | 'invalidateLots' | 'loadAll' | 'scheduleRefresh'>;
  openModal(title: string, content: string, opts?: { wide?: boolean }): void;
  closeModal(): void;
  updateHeader(): void;
  showMovement(event: MovementEvent<CarModel>): void;
  applyMovement(event: MovementEvent<CarModel>, options?: { deferRender?: boolean; skipInvalidate?: boolean }): boolean;
  applyMovementsBatch(events: readonly MovementEvent<CarModel>[]): void;
  finishMovement(event: MovementEvent<CarModel>, options?: { stay?: boolean }): void;
  fmt(time: number): string;
  fmtDuration(ms: number): string;
  toast(message: string, warn?: boolean): void;
  nickAction(id: string, name: string, label?: string): string;
  modelStyleBadge(model: CarModel): string;
  revengeNicknames(): Set<string>;
  isCarFull(car: Pick<GameCar, 'factor' | 'parkedAt' | 'settledMinutes'>): boolean;
}

function $<ElementType extends HTMLElement = HTMLElement>(selector: string): ElementType {
  return document.querySelector<ElementType>(selector)!;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败';
}

export function createParkingUi({
  view, api, sync, openModal, closeModal, updateHeader, showMovement, applyMovement, applyMovementsBatch, finishMovement,
  fmt, fmtDuration, toast, nickAction, modelStyleBadge, revengeNicknames, isCarFull
}: ParkingUiOptions) {
  const { loadAll, scheduleRefresh } = sync;
  let vehicleDetail: { slotId: string; carId: string; parkingId: string | null } | null = null;
  let detailTimer: ReturnType<typeof setTimeout>;
  let previewTimer: ReturnType<typeof setInterval> | undefined;
  let ticketRule: TicketRule | null = null;
  let unparkingAll = false;
  const shopItem = (id: string) => view().shopState.items.find(item => item.id === id);

  function updateUnparkAllButton() {
    const { cars } = view();
    const disabled = unparkingAll || !cars.some(car => car.status === 'PARKED');
    const text = unparkingAll ? '回库中…' : '一键回库';
    document.querySelectorAll<HTMLButtonElement>('[data-unpark-all]').forEach(button => {
      button.disabled = disabled;
      button.textContent = text;
    });
  }

  function renderHomeCars() {
    const { cars, me, models, specialModels, slots, ownerCars, activeLotOwnerId, dispatchState } = view();
    if (!me) return;
    const lotOwnerId = activeLotOwnerId || me.id;
    const isMine = lotOwnerId === me.id;
    const titleEl = $('#home-cars-title');
    const totalLabelEl = $('#home-car-total-label');
    const totalValueEl = $('#home-car-total-value');
    const unparkBtn = $<HTMLButtonElement>('#unpark-all');
    // 移动端场景悬浮按钮：拜访好友时"我的车"→"Ta的车"（面板内容本就随对象切换）。
    // 必须圈定 .scene-hud——顶栏「在途收益」钮共用同一 data-sheet-source，
    // 裸 querySelector 会先命中顶栏按钮，导致悬浮钮文案与标题永不更新
    const hudCarsBtn = document.querySelector<HTMLButtonElement>('.scene-hud [data-sheet-source="#lot-cars-card"]');
    if (hudCarsBtn) {
      const hudLabel = hudCarsBtn.querySelector('.hud-label');
      if (hudLabel) hudLabel.textContent = isMine ? '我的车' : 'Ta的车';
      hudCarsBtn.dataset.sheetTitle = isMine ? '我的车辆' : 'Ta的车辆';
    }

    // 始终渲染一份「我的车辆」内容：自家时同时用于侧栏 #lot-cars-card 与移动端顶栏「在途收益」#my-cars-card；
    // 拜访好友时 #my-cars-card 仍保留我的车辆与一键回库，点顶栏「在途收益」无需回家即可管理自己的车。
    const myIncome = cars.reduce((sum, car) => sum + car.accruedCoin, 0);
    const nowForMine = Date.now();
    const carTips = new Map<string, ReturnType<typeof holdIncentiveQuote>>();
    const earningMeta: { curMin: number; inc8h: number; boostBps: number; style?: string; waitMinutes: number }[] = [];
    let fullEarningCount = 0;
    for (const c of cars) {
      if (c.status !== 'PARKED' || c.factor <= 0 || c.parkedAtOwnerId === me.id) continue;
      const boostBps = c.boostBps ?? BOOST_BPS;
      const carSlot = c.parkedSlotId ? slots.find(s => s.id === c.parkedSlotId) : null;
      const isPrime = Boolean(carSlot?.isPublic || (carSlot?.isPrime ?? (c.slotIndex === PRIME_SLOT_INDEX)));
      const parkedMs = c.parkedAt ? Math.max(0, nowForMine - c.parkedAt) : (c.settledMinutes ?? 0) * MINUTE_MS;
      const inc8h = c.model.inc8h || c.model.maxIncome;
      const tip = holdIncentiveQuote({
        role: 'owner', parkedMs, inc8h, fine8h: c.model.fine8h || 0, boostBps, style: c.model.style, isPrime
      });
      if (!tip) continue;
      carTips.set(c.id, tip);
      if (tip.urgent) {
        fullEarningCount++;
      } else {
        earningMeta.push({ curMin: Math.floor(parkedMs / MINUTE_MS), inc8h, boostBps, style: c.model.style, waitMinutes: tip.waitMinutes });
      }
    }
    let fleetTemptHtml = '';
    if (earningMeta.length > 0) {
      const minWait = Math.min(...earningMeta.map(m => m.waitMinutes));
      const fleetDelta = earningMeta.reduce((sum, m) => {
        const cur = parkingIncomeAt(m.inc8h, m.boostBps, m.curMin, m.style);
        const next = parkingIncomeAt(m.inc8h, m.boostBps, Math.min(CAP_MINUTES, m.curMin + minWait), m.style);
        return sum + Math.max(0, next - cur);
      }, 0);
      if (fleetDelta > 0) {
        fleetTemptHtml = '<div class="fleet-tempt-strip">' +
          '<span class="fleet-tempt-text">🔥 再撑 <b>' + minWait + ' 分钟</b>，' + (earningMeta.length > 1 ? '全队再赚' : '还能再赚') +
          '</span><span class="tempt-inline-gain">+' + fleetDelta.toLocaleString('zh-CN') + '</span>' +
          (fullEarningCount > 0 ? '<small class="fleet-tempt-note">（已有 ' + fullEarningCount + ' 辆满8h，可点单车回库）</small>' : '') +
          '</div>';
      }
    } else if (fullEarningCount > 0) {
      fleetTemptHtml = '<div class="fleet-tempt-strip is-urgent">' +
        '<span class="fleet-tempt-text">🚨 全部在停车已满 8h 封顶，快点「一键回库」落袋！</span></div>';
    }
    const activeDispatchByCar = new Map((dispatchState?.active || []).map(d => [d.carId, d]));
    const dispatchedTodaySet = new Set(dispatchState?.dispatchedCarIdsToday || []);
    const dispatchSlotsOpen = Boolean(
      dispatchState &&
      dispatchState.remainingToday > 0 &&
      dispatchState.activeCount < dispatchState.maxConcurrent
    );
    const myCarsListHtml = fleetTemptHtml + (sortOwnedCars(cars).map(c => {
      const parked = c.status === 'PARKED';
      const dispatched = c.status === 'DISPATCHED';
      const full = parked && isCarFull(c);
      const tip = carTips.get(c.id);
      if (dispatched) {
        const entry = activeDispatchByCar.get(c.id);
        const missionId = entry?.missionId || c.dispatch?.missionId || '';
        const mission = dispatchMissionById(missionId, dispatchState?.missions as never);
        const missionIcon = entry?.missionIcon || mission?.icon || '💼';
        const missionName = entry?.missionName || mission?.name || '副业派遣';
        const endsAt = entry?.endsAt || c.dispatch?.endsAt || 0;
        const ready = Boolean(entry?.ready || (endsAt > 0 && endsAt <= nowForMine));
        const expectedCoins = entry?.expectedCoins || c.dispatch?.rewardCoins || 0;
        const bonusPct = entry?.bonusChance ? Number((entry.bonusChance * 100).toFixed(1)) : 0;
        const dispatchId = entry?.id || c.dispatch?.id || '';
        const timeText = ready
          ? '已收工，可领取酬劳'
          : endsAt > nowForMine
            ? '约 ' + fmtDuration(endsAt - nowForMine) + ' 后收工'
            : '派遣中';
        const btnHtml = ready && dispatchId
          ? '<button class="lot-link is-claim" type="button" data-dispatch-claim="' + esc(dispatchId) + '">领酬劳</button>'
          : '<button class="lot-link" type="button" data-dispatch-details="' + esc(c.id) + '">详情</button>';
        return '<div class="lot-car">' + carImg(c.model, 'lot-car-art', true) +
          '<div class="lot-car-text"><b>' + esc(c.model.name) + tempCarBadge(c) +
          ' <span class="badge dispatched">' + (ready ? '待领酬劳' : '派遣中') + '</span></b>' +
          '<small>' + esc(missionIcon) + ' ' + esc(missionName) + ' · ' + esc(timeText) + '</small>' +
          '<span class="lot-car-income">预计酬劳 +' + expectedCoins.toLocaleString('zh-CN') + ' 金币' +
          (bonusPct > 0 ? ' · 额外奖励 ' + bonusPct + '%' : '') + '</span></div>' +
          btnHtml + '</div>';
      }
      const stateText = parked ? '停在 ' + esc(c.parkedAtOwner) + ' · ' + ((c.slotIndex ?? 0) + 1) + ' 号位' : '待出发';
      const parkedMs = parked && c.parkedAt ? Math.max(0, nowForMine - c.parkedAt) : 0;
      const temptChip = tip
        ? (tip.urgent
          ? '<span class="lot-car-tempt is-urgent">🚨 已满 8h · 建议回库</span>'
          : '<span class="lot-car-tempt">' + (tip.badge.startsWith('🏁') ? '🏁' : '🔥') + ' 再等' + tip.waitMinutes + 'm <b>+' + tip.deltaCoins.toLocaleString('zh-CN') + '</b></span>')
        : '';
      const carUsedDispatch = dispatchedTodaySet.has(c.id);
      const canQuickDispatch = !parked && !c.expiresAt && dispatchSlotsOpen && !carUsedDispatch;
      const rightActs = parked
        ? '<button class="lot-link" type="button" data-car-details="' + esc(c.id) + '">详情</button>'
        : '<div class="lot-car-actions">' +
            '<button class="lot-link" type="button" data-park-car="' + esc(c.id) + '">去停车</button>' +
            (!c.expiresAt
              ? '<button class="lot-link is-dispatch" type="button" data-dispatch-car="' + esc(c.id) + '"' +
                (canQuickDispatch ? '' : ' disabled title="' + (carUsedDispatch ? '本车今日已派遣过' : '今日派遣次数或并发位已满') + '"') +
                '>' + (carUsedDispatch ? '已派' : '派遣') + '</button>'
              : '') +
          '</div>';
      return '<div class="lot-car">' + carImg(c.model, 'lot-car-art', true) +
        '<div class="lot-car-text"><b>' + esc(c.model.name) + tempCarBadge(c) +
        (full && !tip ? ' <span class="badge warn">已满载·快回库</span>' : '') + '</b><small>' + stateText + '</small>' +
        '<span class="lot-car-income">' + (parked ? '已停 ' + (parkedMs / 3600000).toFixed(1) + 'h · ' : '') +
        '收益 ' + c.accruedCoin.toLocaleString('zh-CN') + ' 金币</span>' +
        (c.driftUntil && c.driftUntil > nowForMine ? '<small>甩尾免疫剩余 ' + fmtDuration(c.driftUntil - nowForMine) + '</small>' : '') +
        (c.hiddenUntil && c.hiddenUntil > nowForMine ? '<small>隐匿剩余 ' + fmtDuration(c.hiddenUntil - nowForMine) + '</small>' : '') +
        (c.valetAt ? '<small>⏰ 代驾 ' + valetClock(c.valetAt) + ' ' + (c.valetMode === 'relocate' ? '续停' : '回库') + ' · ' +
          (c.valetFree ? '免费'
            : c.valetDiscount ? '半价 ' + Math.round((c.valetMode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE) * (100 - c.valetDiscount) / 100) + '%'
              : '扣 ' + (c.valetMode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE) + '%') + '</small>' : '') +
        temptChip + '</div>' +
        rightActs + '</div>';
    }).join('') || '<p class="lot-empty">暂无车辆</p>');

    const myCarsCard = document.getElementById('my-cars-card');
    if (myCarsCard) {
      myCarsCard.innerHTML =
        '<div class="lot-car-heading"><h2>我的车辆</h2>' +
        '<button class="lot-link" type="button" data-unpark-all>一键回库</button></div>' +
        '<p class="lot-car-total"><span>待结算总收益</span><span>' +
        '<svg class="icon coin-icon m-only" aria-hidden="true"><use href="#i-coin"/></svg>' +
        '<strong>' + myIncome.toLocaleString('zh-CN') + '</strong></span></p>' +
        '<div>' + myCarsListHtml + '</div>';
    }

    if (isMine) {
      if (titleEl) titleEl.textContent = '我的车辆';
      unparkBtn.classList.remove('hidden');
      if (totalLabelEl) totalLabelEl.textContent = '待结算总收益';
      if (totalValueEl) totalValueEl.innerHTML = '<strong id="home-car-income">' + myIncome.toLocaleString('zh-CN') + '</strong> 金币';
      $('#home-cars').innerHTML = myCarsListHtml;
      updateUnparkAllButton();
      return;
    }

    // 拜访好友车场：展示对应车场主的车辆动态，支持一键定位其车所在停车场
    const hostSlot = slots.find(s => s.ownerId === lotOwnerId);
    const hostName = hostSlot?.ownerUsername || hostSlot?.ownerNickname || '好友';
    if (titleEl) titleEl.textContent = hostName + ' 的车辆';
    if (hudCarsBtn) hudCarsBtn.dataset.sheetTitle = hostName + ' 的车辆';
    unparkBtn.classList.add('hidden');
    updateUnparkAllButton();

    const now = Date.now();
    const reportMinMs = (ticketRule?.reportMinMinutes ?? 180) * MINUTE_MS;
    const rawHostCars = ownerCars?.[lotOwnerId] || slots
      .filter(s => s.car?.playerId === lotOwnerId)
      .map(s => ({
        ...s.car!,
        modelId: s.car!.model.id,
        status: 'PARKED' as const,
        boostBps: s.car!.boostBps || 0,
        createdAt: 0,
        parkedSlotId: s.id,
        parkedAtOwnerId: s.ownerId,
        parkedAtOwner: s.ownerUsername || s.ownerNickname,
        parkedAtParkName: s.ownerDisplayParkName,
        slotIndex: s.index,
        lastSlotId: null,
        lastParkAt: 0,
        expiresAt: s.car!.expiresAt || 0
      }));

    const parkedCars = rawHostCars.filter(c => c.status === 'PARKED');
    const inMyLot = parkedCars.filter(c => c.parkedAtOwnerId === me.id).length;
    if (totalLabelEl) totalLabelEl.textContent = '停放动态';
    if (totalValueEl) {
      totalValueEl.innerHTML = '在停 <strong>' + parkedCars.length + '</strong> / ' + rawHostCars.length + ' 辆' +
        (inMyLot ? ' <span class="badge warn">停我家 ' + inMyLot + '</span>' : '');
    }

    const sortedHostCars = [...rawHostCars].sort((a, b) =>
      Number(b.status === 'PARKED') - Number(a.status === 'PARKED') ||
      Number(b.parkedAtOwnerId === me.id) - Number(a.parkedAtOwnerId === me.id) ||
      (a.parkedAt || 0) - (b.parkedAt || 0));

    const modelMap = new Map([...models, ...(specialModels || [])].map(m => [m.id, m]));
    $('#home-cars').innerHTML = sortedHostCars.map(c => {
      const parked = c.status === 'PARKED' && Boolean(c.parkedSlotId);
      const hostTargetSlot = parked ? slots.find(s => s.id === c.parkedSlotId) : null;
      const carModel = c.model || hostTargetSlot?.car?.model || modelMap.get(c.modelId) || models[0];
      if (!carModel) return '';
      const parkedMs = parked && c.parkedAt ? Math.max(0, now - c.parkedAt) : 0;
      const shielded = Boolean(c.activeShield && c.activeShield.expiresAt > now);
      const isInMine = parked && c.parkedAtOwnerId === me.id;
      const isInSelf = parked && c.parkedAtOwnerId === lotOwnerId;
      const isTargetPrime = Boolean(hostTargetSlot?.isPrime ?? hostTargetSlot?.index === PRIME_SLOT_INDEX);
      const targetMinMs = reportThresholds(carModel.style, isTargetPrime).minMinutes * MINUTE_MS;
      const canReport = Math.max(c.hiddenUntil || 0, c.driftUntil || 0) <= now && !hostTargetSlot?.car?.ticketPenalty?.report.immune && parked && !isInMine && !isInSelf && !shielded && parkedMs >= targetMinMs;
      const full = parked && isCarFull(c);
      const dispatched = c.status === 'DISPATCHED';
      const badges = [];
      if (isInMine) badges.push('<span class="badge warn">在我家</span>');
      if (dispatched) badges.push('<span class="badge dispatched">派遣中</span>');
      if (shielded) badges.push('<span class="badge self">🛡️护盾</span>');
      else if (canReport) badges.push('<span class="badge warn">可举报</span>');
      if (full) badges.push('<span class="badge warn">已满8h</span>');

      const hostDispatchMission = dispatched && c.dispatch?.missionId
        ? dispatchMissionById(c.dispatch.missionId, dispatchState?.missions as never)
        : undefined;
      const hostDispatchEnds = c.dispatch?.endsAt || 0;
      const hostDispatchTime = hostDispatchEnds > now
        ? ' · 约 ' + fmtDuration(hostDispatchEnds - now) + ' 后收工'
        : hostDispatchEnds > 0 ? ' · 已收工' : '';
      const locText = dispatched
        ? (hostDispatchMission
          ? esc(hostDispatchMission.icon) + ' ' + esc(hostDispatchMission.name) + hostDispatchTime
          : '外出副业派遣中' + hostDispatchTime)
        : !parked
          ? '停在车库待出发'
          : isInMine
            ? '停在我家 · ' + ((c.slotIndex ?? 0) + 1) + ' 号位'
            : isInSelf
              ? '停在自家 · ' + ((c.slotIndex ?? 0) + 1) + ' 号位'
              : '停在 ' + esc(c.parkedAtOwner || '好友') + ' · ' + ((c.slotIndex ?? 0) + 1) + ' 号位';
      const subLine = !parked
        ? '<span class="lot-car-income">空闲中</span>'
        : '<span class="lot-car-income">已停 ' + (parkedMs / 3600000).toFixed(1) + 'h' +
          (c.factor > 0 ? ' · 收益 ' + c.accruedCoin.toLocaleString('zh-CN') : ' · 自家车位') + '</span>';

      let btnHtml = '<span class="badge idle">空闲</span>';
      if (parked) {
        if (c.parkedAtOwnerId === lotOwnerId) {
          btnHtml = '<button class="lot-link" type="button" data-car-details="' + esc(c.id) + '">详情</button>';
        } else if (c.parkedAtOwnerId) {
          btnHtml = '<button class="lot-link" type="button" data-visit-player="' + esc(c.parkedAtOwnerId) + '" data-locate-back="1">定位 ↗</button>';
        }
      }

      return '<div class="lot-car">' + carImg(carModel, 'lot-car-art', true) +
        '<div class="lot-car-text"><b>' + esc(carModel.name) + tempCarBadge(c) +
        (badges.length ? ' ' + badges.join(' ') : '') + '</b><small>' + locText + '</small>' +
        (c.driftUntil && c.driftUntil > Date.now() ? '<small>甩尾免疫剩余 ' + fmtDuration(c.driftUntil - Date.now()) + '</small>' : '') +
        (c.hiddenUntil && c.hiddenUntil > Date.now() ? '<small>隐匿剩余 ' + fmtDuration(c.hiddenUntil - Date.now()) + '</small>' : '') +
        (c.valetAt ? '<small>⏰ 代驾 ' + valetClock(c.valetAt) + ' ' + (c.valetMode === 'relocate' ? '续停' : '回库') + ' · ' +
          (c.valetFree ? '免费'
            : c.valetDiscount ? '半价 ' + Math.round((c.valetMode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE) * (100 - c.valetDiscount) / 100) + '%'
              : '扣 ' + (c.valetMode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE) + '%') + '</small>' : '') +
        subLine + '</div>' + btnHtml + '</div>';
    }).join('') || '<p class="lot-empty">对方暂无车辆</p>';
  }

  function openUnparkAllModal() {
    const parked = view().cars.filter(car => car.status === 'PARKED');
    if (!parked.length) return toast('没有停放中的车辆', true);
    const income = parked.reduce((sum, car) => sum + car.accruedCoin, 0);
    const valetCount = parked.filter(car => car.valetAt).length;
    openModal('确认一键回库',
      '<p>将把 <b>' + parked.length + '</b> 辆停放中的车辆全部开回车库，预计结算停车收益 <b>' +
      income.toLocaleString('zh-CN') + '</b> 金币。</p>' +
      (valetCount ? '<p class="vehicle-status-note">其中 ' + valetCount + ' 辆已预约代驾，提前手动回库不收代驾费、不退预约次数。</p>' : '') +
      '<p class="vehicle-status-note">回库后车辆回到空闲状态，可随时再次外出停车。</p>' +
      '<footer class="parking-dialog-footer"><button type="button" class="btn" id="unpark-all-cancel">再想想</button>' +
      '<button type="button" class="dialog-action" id="unpark-all-confirm">确认全部回库</button></footer>');
    $('#unpark-all-cancel').onclick = closeModal;
    $('#unpark-all-confirm').onclick = () => {
      closeModal();
      void unparkAll();
    };
  }

  async function unparkAll() {
    const sessionToken = view().token;
    unparkingAll = true;
    updateUnparkAllButton();
    try {
      const parkingIds = view().cars.filter(car => car.status === 'PARKED').map(car => car.parkingId);
      const { count, income, events } = await api('/api/unpark-all', { method: 'POST', body: { parkingIds } });
      if (sessionToken !== view().token) return;
      const currentMe = view().me;
      if (income > 0 && currentMe) {
        currentMe.coins += income;
        updateHeader();
      }
      applyMovementsBatch(events);
      toast(count ? '已回库 ' + count + ' 辆车，结算停车收益 ' + income.toLocaleString('zh-CN') + ' 金币' : '没有待回库的车辆');
      scheduleRefresh();
    } catch (error) {
      if (sessionToken === view().token) {
        sync.invalidateLots();
        toast(errorMessage(error), true);
        scheduleRefresh();
      }
    } finally {
      unparkingAll = false;
      updateUnparkAllButton();
    }
  }

  function slotLabel(slot: GameSlot) {
    const title = slot.ownerDisplayParkName || (slot.ownerNickname + '的停车场');
    return title + ' · ' + (slot.index + 1) + ' 号位';
  }

  function lotCooldownSeconds(ownerId: string) {
    return lotCooldownLeft(view().lotCooldowns, ownerId);
  }

  function cooldownSeconds(car: GameCar | undefined, slot: GameSlot) {
    const { me } = view();
    if (!slot) return 0;
    if (slot.ownerId !== me?.id) return lotCooldownSeconds(slot.ownerId);
    if (!car || car.lastSlotId !== slot.id || !car.lastParkAt) return 0;
    const left = 60000 - (Date.now() - car.lastParkAt);
    return left > 0 ? Math.ceil(left / 1000) : 0;
  }

  const PARK_PHRASES = ['顺路借停一会~', '求不贴条，马上开走', '给你院子加点人气'];
  const TICKET_PHRASES = ['交保护费了！', '车位费结一下~', '停太久了哥', '借你油费一用', '下次停远点😄', '贴条手下留情'];

  function openParkModal(carId: string | null, slotId: string | null) {
    const { cars, slots, me: player } = view();
    if (!player) return;
    const me = player;
    const idleCars = cars.filter(c => c.status === 'IDLE')
      .sort((a, b) => (b.model.inc8h || b.model.maxIncome) - (a.model.inc8h || a.model.maxIncome) || a.createdAt - b.createdAt);
    const activeCount = cars.filter(c => c.status === 'PARKED').length;
    const maxActive = me.maxActiveCars || 2;
    const nextExp = me.nextExpansion;
    const emptySlots = slots.filter(s => !s.car && !s.isDraining && (!s.cone || s.cone.mode === 'welcome'));
    const fixedSlot = emptySlots.find(s => s.id === slotId);
    // 跨车场挪车：仅场景里点选的具体空位提供；排除已停在同一车场的车（同场换位需先回库）。
    // 挪车不改变同时出车数量，满编时也能挪。
    const movableCars = fixedSlot
      ? cars.filter(c => c.status === 'PARKED' && c.parkedAtOwnerId !== fixedSlot.ownerId)
        .sort((a, b) => b.accruedCoin - a.accruedCoin || (b.model.inc8h || b.model.maxIncome) - (a.model.inc8h || a.model.maxIncome))
      : [];
    const canPickIdle = idleCars.length > 0 && activeCount < maxActive;
    const coneItem = shopItem('cone');
    const canPlaceCone = Boolean(fixedSlot && fixedSlot.ownerId === me.id && !fixedSlot.cone && coneItem && coneItem.qty > 0);
    // 迎宾招财牌不占用出车名额：点自家空位且无车可停时直接弹出挂牌窗口
    if (!canPickIdle && !movableCars.length) {
      if (canPlaceCone && fixedSlot) return openPlaceConeModal(fixedSlot);
      if (activeCount >= maxActive) return toast('已达同时出车上限（' + maxActive + ' 辆）' + (nextExp ? '，可在车库解锁第 ' + nextExp.next + ' 辆出车名额' : ''), true);
      return toast('没有空闲车辆，先去商店买一辆', true);
    }
    if (!emptySlots.length) return toast('暂时没有空车位', true);

    if (slotId && !fixedSlot) return toast('这个车位已被占用或施工锁定', true);
    const pickCars = [...(canPickIdle ? idleCars : []), ...movableCars];
    const selectedCar = pickCars.find(c => c.id === carId) || pickCars[0];
    const revenge = revengeNicknames();
    const vacantByOwner = new Map<string, number>();
    for (const s of emptySlots) vacantByOwner.set(s.ownerId, (vacantByOwner.get(s.ownerId) || 0) + 1);
    const slotBoost = (s: GameSlot) => s.slotMultiplier ?? slotMultiplier(Boolean(s.isHotspot), s.isPrime ?? s.index === PRIME_SLOT_INDEX, Boolean(s.isPublic));
    if (!fixedSlot) {
      emptySlots.sort((a, b) =>
        Number(a.ownerId === me.id) - Number(b.ownerId === me.id) ||
        Number(lotCooldownSeconds(a.ownerId) > 0) - Number(lotCooldownSeconds(b.ownerId) > 0) ||
        slotBoost(b) - slotBoost(a) ||
        Number(revenge.has(b.ownerUsername || b.ownerNickname)) - Number(revenge.has(a.ownerUsername || a.ownerNickname)) ||
        (vacantByOwner.get(b.ownerId) || 0) - (vacantByOwner.get(a.ownerId) || 0) ||
        (a.ownerUsername || a.ownerNickname).localeCompare(b.ownerUsername || b.ownerNickname, 'zh') || a.index - b.index);
    }
    const slotOptionText = (s: GameSlot, car: GameCar | undefined) => {
      const parts = [];
      const ownerName = s.ownerUsername || s.ownerNickname;
      const isPublic = Boolean(s.isPublic);
      const isPrime = !isPublic && Boolean(s.isPrime ?? s.index === PRIME_SLOT_INDEX);
      if (s.ownerId === me.id) parts.push('自家 · 无收益');
      else if (isPublic) {
        parts.push('🏛️公共' + PUBLIC_SLOT_MULTIPLIER + '×');
        parts.push('无贴条');
        parts.push('空' + (vacantByOwner.get(s.ownerId) || 1));
      } else {
        if (s.isHotspot && isPrime) parts.push('🔥👑' + slotMultiplier(true, true).toFixed(2) + '×');
        else if (s.isHotspot) parts.push('🔥' + HOTSPOT_MULTIPLIER + '×');
        else if (isPrime) parts.push('👑旺位' + PRIME_SLOT_MULTIPLIER + '×');
        if (revenge.has(ownerName)) parts.push('近3天贴过我');
        parts.push('空' + (vacantByOwner.get(s.ownerId) || 1));
        for (const fx of lotSpecialEffectTags(slots, s.ownerId)) {
          parts.push(fx.shortTag);
        }
      }
      const cd = cooldownSeconds(car, s);
      if (cd > 0) parts.push('冷却中 ' + fmtCooldownSec(cd));
      return slotLabel(s) + '（' + parts.join(' · ') + '）';
    };
    const target = fixedSlot
      ? '<p class="parking-target">' + esc(slotLabel(fixedSlot)) + '</p>'
      : '<label class="dialog-field">停车场<select id="park-slot">' + emptySlots.map(s =>
        '<option value="' + esc(s.id) + '">' + esc(slotOptionText(s, selectedCar)) + '</option>').join('') + '</select></label>';
    const pickOption = (c: GameCar, sub: string) =>
      '<label class="pick-option"><input type="radio" name="park-car" value="' + esc(c.id) + '"' +
      (c.id === selectedCar.id ? ' checked' : '') + '><span class="pick-card">' +
      fxCarImg(c.model, 'pick-car-art', true) + '<strong>' + esc(c.model.name) + '</strong>' +
      '<small>' + sub + '</small></span></label>';
    const idleSub = (c: GameCar) =>
      esc(c.model.styleInfo?.badge || '') + ' · 8h ' + (c.model.inc8h || c.model.maxIncome).toLocaleString('zh-CN') + (c.expiresAt ? ' · ⏳体验' : '');
    const idleSection = canPickIdle
      ? '<fieldset class="pick-vehicles"><legend class="visually-hidden">空闲车辆</legend>' +
        idleCars.map(c => pickOption(c, idleSub(c))).join('') + '</fieldset>'
      : '';
    const moveSection = movableCars.length
      ? '<div class="pick-section-title">🚚 从其他车场挪来 · 自动结算挂账收益</div>' +
        '<fieldset class="pick-vehicles"><legend class="visually-hidden">停放中的车辆</legend>' +
        movableCars.map(c => {
          const fromSlot = slots.find(s => s.id === c.parkedSlotId);
          const sub = '现停 ' + esc(fromSlot ? slotLabel(fromSlot) : '其他车场') +
            ' · 挂账 +' + Math.max(0, Math.round(c.accruedCoin)).toLocaleString('zh-CN') + (c.valetAt ? ' · ⏰代驾中' : '');
          return pickOption(c, sub);
        }).join('') + '</fieldset>'
      : '';
    const voucherTag = me.hasValetVoucher ? ' · <span class="badge self">🎫 免单券可用</span>' : '';
    const valetVipItem = shopItem('valet_vip');
    const valetVipQty = valetVipItem?.qty || 0;
    const valetVipRow = valetVipQty > 0
      ? '<label class="item-check-row" id="valet-vip-wrap"><input type="checkbox" id="use-valet-vip"><span><b>🎩 使用「金牌代驾券」</b>（余 ' + valetVipQty +
        '）· 仅限直接回库，不占今日额度且手续费减半（8% → 4%）；提前离场/被抓不退券</span></label>'
      : '';
    const parkMsgBlock = '<div id="park-msg-wrap" class="park-msg-wrap">' +
      '<h4 class="park-field-title" id="valet-title">预约代驾（今日剩余 ' + me.valetRemaining + ' / ' + VALET_LIMIT + ' 次' + voucherTag + '）</h4>' +
      valetVipRow +
      '<div class="valet-controls">' +
      '<label class="dialog-field" aria-label="预约代驾时长">' +
      '<select id="valet-hours"><option value="">手动取车</option>' +
      VALET_HOURS.map(h => '<option value="' + h + '">' + h + ' 小时后代驾</option>').join('') + '</select></label>' +
      '<label class="dialog-field" aria-label="代驾模式">' +
      '<select id="valet-mode"><option value="relocate">🚕 找空位续停（12%，无位回库退 8%）</option><option value="return">🛵 直接回库（8%）</option></select></label>' +
      '</div>' +
      '<div class="sub" id="valet-preview" aria-live="polite"></div>' +
      '<div class="sub">挪车续停自动找非热点空位继续赚金币（不套娃预约，无空位安全回库并按 8% 实收）；预约期间仍可能被贴条或举报，提前离场不收费、不退次。</div>' +
      '<div id="park-note-fields"><label class="dialog-field">借停留言（可选，发给车位主）<input id="park-msg" maxlength="40" placeholder="顺路借停一会~"></label>' +
      '<div class="quick-phrases">' + PARK_PHRASES.map(p =>
        '<button type="button" class="phrase-chip" data-phrase="' + esc(p) + '" data-phrase-target="#park-msg">' + esc(p) + '</button>'
      ).join('') + '</div></div></div>';

    const coneBtn = (fixedSlot && fixedSlot.ownerId === me.id && !fixedSlot.cone && coneItem && coneItem.qty > 0)
      ? '<div class="detail-item-bar"><span>背包有 🏮 迎宾招财牌 ×' + coneItem.qty + '（挂自家空位 6h）</span>' +
        '<button type="button" class="btn" id="switch-to-cone">改为挂迎宾招财牌</button></div>'
      : '';

    openModal('选一辆车', '<form id="park-form">' + target +
      idleSection + moveSection +
      parkMsgBlock + coneBtn +
      '<footer class="parking-dialog-footer"><p id="park-estimate"></p>' +
      '<button class="dialog-action" id="park-confirm">确认停车</button></footer></form>');
    const coneSwitch = $('#switch-to-cone');
    if (coneSwitch && fixedSlot) {
      coneSwitch.onclick = () => openPlaceConeModal(fixedSlot);
    }
    const form = $('#park-form');
    const valet = $<HTMLSelectElement>('#valet-hours');
    const valetModeEl = $<HTMLSelectElement>('#valet-mode');
    const selected = () => ({
      car: pickCars.find(c => c.id === form.querySelector<HTMLInputElement>('[name="park-car"]:checked')?.value),
      slot: fixedSlot || emptySlots.find(s => s.id === $<HTMLSelectElement>('#park-slot').value)
    });
    let lastSelectedCarId = '';
    function updateEstimate() {
      const { car, slot } = selected();
      const slotSelect = $<HTMLSelectElement>('#park-slot');
      if (slotSelect) {
        for (const option of Array.from(slotSelect.options)) {
          const s = emptySlots.find(item => item.id === option.value);
          if (s) option.textContent = slotOptionText(s, car);
        }
      }
      if (!car || !slot) return;
      const isPublic = Boolean(slot.isPublic);
      $('#park-msg-wrap').classList.toggle('hidden', slot.ownerId === me.id);
      document.getElementById('park-note-fields')?.classList.toggle('hidden', isPublic);
      const cd = cooldownSeconds(car, slot);
      const isPrime = !isPublic && Boolean(slot.isPrime ?? slot.index === PRIME_SLOT_INDEX);
      const isReportPublic = isPublic || isPrime;
      const boost = parkingBoostBps(slotBoost(slot), me.pokedexBonusPct ?? 0);
      const now = Date.now();
      if (slot.ownerId === me.id) valet.value = '';
      const sp02FreeDaily = SPECIAL_MODEL_MAP.sp02.skill.params.freeValetDaily;
      const sp02FreeLeft = car.model.id === 'sp02' ? (car.freeValetRemaining ?? 0) : 0;
      const hasSp02Free = sp02FreeLeft > 0;
      const vipCheck = document.getElementById('use-valet-vip') as HTMLInputElement | null;
      const vipWrap = document.getElementById('valet-vip-wrap');
      const freeAlreadyCovers = hasSp02Free || (me.valetRemaining > 0 && Boolean(me.hasValetVoucher));
      if (vipCheck && vipWrap) {
        vipWrap.classList.toggle('hidden', freeAlreadyCovers);
        if (freeAlreadyCovers) vipCheck.checked = false;
      }
      const useValetVip = Boolean(vipCheck?.checked && !freeAlreadyCovers);
      const canUseAnyValet = me.valetRemaining > 0 || hasSp02Free || useValetVip;
      const carChanged = car.id !== lastSelectedCarId;
      lastSelectedCarId = car.id;
      const valetTitleEl = document.getElementById('valet-title');
      if (valetTitleEl) {
        const sp02Tag = car.model.id === 'sp02'
          ? ' · <span class="badge self">🛡️ 装甲车免费回库剩 ' + sp02FreeLeft + ' / ' + sp02FreeDaily + ' 次</span>'
          : '';
        valetTitleEl.innerHTML = '预约代驾（今日剩余 ' + me.valetRemaining + ' / ' + VALET_LIMIT + ' 次' + sp02Tag + voucherTag + '）';
      }
      if (valetModeEl) {
        const relocateOpt = valetModeEl.querySelector<HTMLOptionElement>('option[value="relocate"]');
        const returnOpt = valetModeEl.querySelector<HTMLOptionElement>('option[value="return"]');
        if (relocateOpt) {
          relocateOpt.disabled = !me.valetRemaining || useValetVip;
          relocateOpt.textContent = '🚕 找空位续停（12%，无位回库退 8%' +
            (useValetVip ? ' · 金牌券仅限回库' : !me.valetRemaining && hasSp02Free ? ' · 常规次数已用完' : '') + '）';
        }
        if (returnOpt) {
          returnOpt.textContent = useValetVip
            ? '🎩 直接回库（金牌券半价 4%，不扣常规次数）'
            : hasSp02Free
              ? '🛡️ 直接回库（装甲车免费，不扣常规次数）'
              : '🛵 直接回库（8%）';
        }
        // 切到有免费回库额度的装甲运钞车或勾选金牌代驾券时强制切「直接回库」
        if (useValetVip || (carChanged && hasSp02Free) || (!me.valetRemaining && hasSp02Free)) {
          valetModeEl.value = 'return';
        }
      }
      const modeVal: ValetMode = valetModeEl?.value === 'return' ? 'return' : 'relocate';
      if (valetModeEl) valetModeEl.disabled = !valet.value;
      for (const option of Array.from(valet.options)) {
        if (!option.value) continue;
        const duration = Number(option.value) * 60 * MINUTE_MS;
        const tooLong = car.expiresAt > 0 && car.expiresAt <= now + duration;
        option.disabled = !canUseAnyValet || tooLong;
        option.textContent = option.value + ' 小时后' + (modeVal === 'relocate' ? '挪车续停' : '回库') + (tooLong ? '（体验车有效期不足）' : '');
        if (option.selected && option.disabled) valet.value = '';
      }
      const minutes = Number(valet.value) * 60;
      const gross = parkingIncomeAt(car.model.inc8h || car.model.maxIncome, boost, minutes, car.model.style);
      const isSp02FreeUse = hasSp02Free && modeVal === 'return';
      const isVoucherFreeUse = !useValetVip && Boolean(me.hasValetVoucher) && modeVal === 'return';
      const fee = (isSp02FreeUse || isVoucherFreeUse) ? 0 : valetFee(gross, modeVal, useValetVip ? 50 : 0);
      $('#valet-preview').textContent = minutes
        ? '预计北京时间 ' + valetTime(now + minutes * MINUTE_MS) + (modeVal === 'relocate' ? ' 结算并挪车续停' : ' 结算回库') +
          (useValetVip ? '，🎩 金牌券半价（4%，不扣常规次数），费用 ' + fee + '，到手 ' + (gross - fee) + ' 金币'
            : isSp02FreeUse ? '，🛡️ 装甲车免费回库（不扣常规次数），到手 ' + gross + ' 金币'
              : isVoucherFreeUse ? '，免单券抵扣回库代驾费，到手 ' + gross + ' 金币'
                : '，费用 ' + fee + '，到手 ' + (gross - fee) + ' 金币')
        : '';
      const rates = incomeCurveRates(car.model.inc8h || car.model.maxIncome, boost, car.model.style);
      const est8h = rates.total.toLocaleString('zh-CN');
      const risk = enforcementQuote({
        lightMinutes: daylightMinutes(now + CAP_MINUTES * MINUTE_MS),
        parkedMs: CAP_MINUTES * MINUTE_MS, inc8h: car.model.inc8h || car.model.maxIncome,
        fine8h: car.model.fine8h || 0, boostBps: boost, style: car.model.style, isPrime: isReportPublic
      });
      const ratePair = ' · 时薪 ' + rates.start.toLocaleString('zh-CN') + ' → ' +
        rates.end.toLocaleString('zh-CN') + (isPublic
          ? ' · 无贴条 · 满 3h 公开可举报'
          : ' · 8h 贴条上限 ' + risk.hostFine.toLocaleString('zh-CN'));
      const moveNote = car.status === 'PARKED'
        ? '挪车自动结算原车位挂账 +' + Math.max(0, Math.round(car.accruedCoin)).toLocaleString('zh-CN') + ' 金币 → '
        : '';
      $('#park-estimate').textContent = moveNote + (cd > 0
        ? (slot.ownerId === me.id
          ? '冷却中：同一车位需间隔 60 秒（还剩 ' + cd + ' 秒）'
          : '驶离冷却中：5 分钟内本账号车辆不可再停该车场（还剩 ' + fmtCooldownSec(cd) + '）')
        : slot.ownerId === me.id ? '自家车位无收益（仍占用同时出车名额）'
          : isPublic ? '🏛️ 公共车场 ' + PUBLIC_SLOT_MULTIPLIER + '× · 8h 满产 ' + est8h + ratePair
            : (slot.isHotspot && isPrime ? '黄金商圈 1 号旺位 ' + slotMultiplier(true, true).toFixed(2) + '× · 8h 满产 ' + est8h + ratePair
              : slot.isHotspot ? '黄金商圈 ' + HOTSPOT_MULTIPLIER + '× · 8h 满产 ' + est8h + ratePair
                : isPrime ? '1 号旺位 ' + PRIME_SLOT_MULTIPLIER + '× · 8h 满产 ' + est8h + ratePair
                  : '低调位（举报门槛 +1h）· 8h 满产 ' + est8h + ratePair));
    }
    updateEstimate();
    form.onchange = updateEstimate;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const button = $<HTMLButtonElement>('#park-confirm');
      const { car, slot } = selected();
      if (!car || !slot) return;
      const chosenHours = Number(valet.value) || undefined;
      const chosenMode: ValetMode | undefined = chosenHours ? (valetModeEl?.value === 'return' ? 'return' : 'relocate') : undefined;
      const vipEl = document.getElementById('use-valet-vip') as HTMLInputElement | null;
      const useValetVip = Boolean(chosenHours && chosenMode === 'return' && vipEl?.checked);
      if (car.status === 'PARKED') {
        // 挪车：二次确认后再原子地「结算旧位 + 停入新位」
        const message = slot.ownerId === me.id ? '' : ($<HTMLInputElement>('#park-msg')?.value || '');
        openMoveConfirm(car, slot, message, chosenHours, chosenMode, useValetVip);
        return;
      }
      button.disabled = true;
      try {
        const message = slot.ownerId === me.id ? '' : ($<HTMLInputElement>('#park-msg')?.value || '');
        const d = await api('/api/park', { method: 'POST', body: { carId: car.id, slotId: slot.id, message, valetHours: chosenHours, valetMode: chosenMode, useValetVip } });
        toast(d.valetAt ? '停车成功，代驾 ' + valetTime(d.valetAt) + (chosenMode === 'relocate' ? ' 自动挪车续停' : ' 回库') : d.self ? '已停入自家车位'
          : d.isPublic ? '已停入市政公共车场（' + PUBLIC_SLOT_MULTIPLIER + '× 收益 · 无贴条 · 满 3h 可被举报）'
            : (d.isHotspot && d.isPrime) ? '已停入黄金商圈 1 号旺位（' + slotMultiplier(true, true).toFixed(2) + '×）'
              : d.isHotspot ? '已停入今日黄金商圈（' + HOTSPOT_MULTIPLIER + '×）'
                : d.isPrime ? '已停入 1 号旺位（' + PRIME_SLOT_MULTIPLIER + '×）'
                  : '停车成功，开始赚金币');
        // 目标车位就在当前车场时留在原地（快停不跳页）；跨车场时切到目标车场播入库过场动画
        finishMovement(d.event, { stay: slot.ownerId === view().activeLotOwnerId });
      } catch (error) {
        button.disabled = false;
        toast(errorMessage(error), true);
        scheduleRefresh();
      }
    };
  }

  // 挪车二次确认：展示从哪挪到哪、自动结算的挂账收益与驶离冷却提示；
  // 「再想想」带原选中项回到选车弹窗，确认后调 /api/park（带 moveFrom）原子完成挪车。
  function openMoveConfirm(car: GameCar, slot: GameSlot, message: string, valetHours?: number, valetMode?: ValetMode, useValetVip = false) {
    const { me, slots } = view();
    if (!me) return;
    const fromSlot = slots.find(s => s.id === car.parkedSlotId);
    const estimate = ($('#park-estimate')?.textContent || '').trim();
    const estimateOk = estimate && !estimate.includes('冷却');
    openModal('确认挪车',
      '<p>将 <b>' + esc(car.model.name) + '</b> 从 <b>' + esc(fromSlot ? slotLabel(fromSlot) : '原车场') + '</b>' +
      ' 挪到 <b>' + esc(slotLabel(slot)) + '</b>。</p>' +
      '<p>自动结算原车位挂账收益 <b>+' + Math.max(0, Math.round(car.accruedCoin)).toLocaleString('zh-CN') + '</b> 金币' +
      (car.valetAt ? '，原代驾预约自动取消（提前挪车不收代驾费、不退预约次数）' : '') + '。</p>' +
      (estimateOk ? '<p class="vehicle-status-note">' + esc(estimate) + '</p>' : '') +
      (fromSlot && fromSlot.ownerId !== me.id
        ? '<p class="vehicle-status-note">驶离冷却：挪出后 5 分钟内本账号车辆不可再停回「' +
          esc(fromSlot.ownerDisplayParkName || (fromSlot.ownerNickname + '的停车场')) + '」。</p>' : '') +
      '<footer class="parking-dialog-footer"><button type="button" class="btn" id="move-cancel">再想想</button>' +
      '<button type="button" class="dialog-action" id="move-confirm">确认挪车</button></footer>');
    $('#move-cancel').onclick = () => openParkModal(car.id, slot.id);
    const btn = $<HTMLButtonElement>('#move-confirm');
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const d = await api('/api/park', { method: 'POST', body: { carId: car.id, slotId: slot.id, moveFrom: car.parkingId, message, valetHours, valetMode, useValetVip } });
        const currentMe = view().me;
        if (d.income > 0 && currentMe) {
          currentMe.coins += d.income;
          updateHeader();
        }
        closeModal();
        toast('已挪到 ' + slotLabel(slot) + (d.income > 0 ? '，结算收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : ''));
        if (d.outEvent) applyMovement(d.outEvent, { skipInvalidate: true });
        finishMovement(d.event, { stay: view().activeLotOwnerId === slot.ownerId });
      } catch (err) {
        btn.disabled = false;
        toast(errorMessage(err), true);
        sync.invalidateLots();
      }
    };
  }

  function ticketQuote(label: string) {
    return '<div class="ticket-quote"><span class="ticket-quote-label">' + esc(label) + '</span>' +
      '<strong id="ticket-quote-amount" aria-live="polite">计算中…</strong>' +
      '<details class="ticket-rule"><summary aria-label="罚金计算规则">?</summary>' +
      '<p id="ticket-rule-text">正在同步计算规则…</p></details></div>';
  }

  function updateVehicleDetail(slot?: GameSlot) {
    const { me } = view();
    if (!me || !vehicleDetail) return;
    const car = slot?.car;
    const current = slot && car && car.id === vehicleDetail.carId && car.parkingId === vehicleDetail.parkingId;
    // 详情面板可能已被 openModal 的其他弹窗替换（openModal 不经过 closeDetails），
    // 此时直接返回，避免对已不存在的 #vehicle-detail-stats 赋值报错。
    if (!$('#vehicle-detail-stats')) return;
    const actions = $('#vehicle-detail-actions');
    if (actions) actions.classList.toggle('hidden', !current);
    if (!current) {
      $('#vehicle-detail-stats').textContent = '停放状态已变化，请重新查看车位';
      document.querySelectorAll('.detail-item-bar').forEach(bar => bar.classList.add('hidden'));
      return;
    }
    const quote = $('#ticket-quote-amount');
    if (quote && car.ticketPenalty) {
      const isHostView = slot.ownerId === me.id && car.playerId !== me.id;
      let text;
      if (car.ticketPenalty.inSafeWindow) {
        const leftMin = Math.ceil((car.ticketPenalty.safeLeftMs || 60000) / 60000);
        text = '落位保护中（还差 ' + leftMin + ' 分钟）';
      } else if (isHostView) {
        const hostGain = ticketHostReward(car.ticketPenalty.hostFine, me.dailyTicketCount || 0,
          me.dailyTicketLimit ?? TICKET_DAILY_FULL_LIMIT, ticketRule?.hostShare, ticketRule?.extraShare);
        text = hostGain.toLocaleString('zh-CN') + ' 金币（罚单 ' + car.ticketPenalty.hostFine.toLocaleString('zh-CN') + '）';
      } else {
        text = car.ticketPenalty.hostFine.toLocaleString('zh-CN') + ' 金币';
      }
      if (quote.textContent !== text) quote.textContent = text;
      const ticketBtn = $<HTMLButtonElement>('#ticket-confirm');
      if (ticketBtn) ticketBtn.disabled = Boolean(car.ticketPenalty.inSafeWindow);
    }
    const rule = $('#ticket-rule-text');
    const carMods = specialModsForCar(car.model.id);
    const safeMin = carMods.safeMinutesOverride ?? safeParkMinutes(car.model.style);
    if (rule && ticketRule) {
      rule.textContent = '停入前 ' + safeMin + ' 分钟贴条 0 罚金；之后越停越贵，' + (ticketRule.capMinutes ?? CAP_MINUTES) / 60 +
        ' 小时封顶，拖到 ' + (ticketRule.overtimeCapMinutes ?? OVERTIME_CAP_MINUTES) / 60 + ' 小时最多再涨 ' +
        Math.round(FINE_CURVE.overtime * 100) + '%。你每天前 ' + (ticketRule.dailyFullLimit ?? TICKET_DAILY_FULL_LIMIT) + ' 单拿罚金的 ' +
        Math.round((ticketRule.hostShare ?? TICKET_HOST_SHARE) * 100) + '%，第 ' + ((ticketRule.dailyFullLimit ?? TICKET_DAILY_FULL_LIMIT) + 1) +
        ' 单起只拿 ' + Math.round((ticketRule.extraShare ?? TICKET_EXTRA_SHARE) * 100) + '%。';
    }
    const baseInc8h = car.model.inc8h || car.model.maxIncome;
    const boostBps = car.boostBps ?? (car.factor > 0 ? BOOST_BPS : 0);
    const boost = boostBps / BOOST_BPS;
    const curve = incomeCurveForStyle(car.model.style);
    const { total: est8h, start: rateStart, end: rateEnd } = incomeCurveRates(baseInc8h, boostBps, car.model.style);
    const time = car.parkedAt ? fmt(car.parkedAt) : '正在同步';
    const full = isCarFull(car);
    const now = Date.now();
    const parkedMs = car.parkedAt ? Math.max(0, now - car.parkedAt) : (car.settledMinutes ?? 0) * MINUTE_MS;
    const curRate = car.factor <= 0 || full ? 0 : parkingHourlyRateAt(baseInc8h, boostBps, parkedMs / MINUTE_MS, car.model.style);
    const isPrime = Boolean(slot.isPublic || (slot.isPrime ?? slot.index === PRIME_SLOT_INDEX));
    const th = reportThresholds(car.model.style, isPrime);
    const reportMinMs = th.minMinutes * MINUTE_MS;
    const bigFishMs = th.fullMinutes * MINUTE_MS;
    const minHStr = Number((th.minMinutes / 60).toFixed(1));
    const fullHStr = Number((th.fullMinutes / 60).toFixed(1));
    const isShieldActive = Boolean(car.activeShield && car.activeShield.expiresAt > now);
    const facts: Array<[string, string]> = [];
    const pct = (n: number) => Math.round(n * 100) + '%';
    const money = (n: number) => n.toLocaleString('zh-CN');

    if (car.factor > 0) {
      if (full) {
        facts.push(['⏱', '已满 **8 小时**，再停只涨罚金']);
      } else {
        facts.push(['⏱', '时薪 **' + money(curRate) + ' → ' + money(rateEnd) + '**']);
      }
    }

    let flow: TicketPenalty['report'] | null = null;
    if (slot.ownerId !== car.playerId && !isShieldActive) {
      flow = car.ticketPenalty?.report ?? enforcementQuote({
        lightMinutes: daylightMinutes(now), driftUsed: Boolean(car.driftUntil),
        parkedMs, inc8h: car.model.inc8h || car.model.maxIncome, fine8h: car.model.fine8h || 0,
        boostBps: car.boostBps || 0, style: car.model.style, isPrime, insured: car.ticketPenalty?.insured
      }).report;
      const q = flow;

      if (parkedMs < safeMin * MINUTE_MS) {
        facts.push(['🛡', '免贴还有 **' + fmtDuration(safeMin * MINUTE_MS - parkedMs) + '**']);
      } else {
        const hostFine = enforcementQuote({
          lightMinutes: daylightMinutes(now), parkedMs, inc8h: baseInc8h, fine8h: car.model.fine8h || 0,
          boostBps, style: car.model.style, isPrime
        }).hostFine;
        facts.push(['✂', '贴条 **' + money(hostFine) + ' → ' + money(car.model.fine8h || 0) + '**']);
      }

      const coffeeActive = Boolean(view().reportCoffeeActive || view().shopState.reportCoffeeActive);
      const isBystanderView = car.playerId !== me.id && slot.ownerId !== me.id;
      const shownSuccessRate = isBystanderView && coffeeActive && !q.isBigFish && q.reportable
        ? coffeeReportSuccessRate(q.successRate, q.driftRate, q.nightSuccessCap ?? 1)
        : q.successRate;
      const coffeeNote = isBystanderView && coffeeActive && !q.isBigFish && q.reportable ? '（☕含冰美式）' : '';

      if (parkedMs < reportMinMs) {
        facts.push(['🎣', '可报还差 **' + fmtDuration(reportMinMs - parkedMs) + '**']);
      } else {
        facts.push(['🎣', (q.isBigFish ? '大肥鱼' : '早举报') + ' · 成功 **' + pct(shownSuccessRate) + '**' + coffeeNote]);
        facts.push(['💰', '扣 **' + money(q.fine) + '** · 赏金 **' + money(q.instantReward) + '**']);
      }

      if (car.model.style === 'A') {
        facts.push(['💨', '成鱼后甩尾 **25%**']);
      }

      if (car.playerId === me.id && q.reportable) {
        facts.push(['📥', '到手约 **' + money(car.accruedCoin - q.fine) + '**']);
      }
    }

    if (car.valetAt) {
      const vMode: ValetMode = car.valetMode === 'relocate' ? 'relocate' : 'return';
      const vBaseRate = vMode === 'relocate' ? VALET_RELOCATE_FEE_RATE : VALET_RETURN_FEE_RATE;
      const vDiscount = car.valetDiscount || 0;
      const vRate = vDiscount ? Math.round(vBaseRate * (100 - vDiscount) / 100) : vBaseRate;
      const vAction = vMode === 'relocate' ? '续停' : '回库';
      facts.push(['⏰', valetClock(car.valetAt) + ' ' + vAction + ' · ' + (car.valetFree
        ? '**免代驾费**'
        : (vDiscount ? '金牌券扣 **' : '扣 **') + vRate + '%** 约 **' + money(valetFee(car.accruedCoin, vMode, vDiscount)) + '**')]);
    }
    const tempBadgeEl = document.getElementById('vehicle-detail-temp-badge');
    if (tempBadgeEl) tempBadgeEl.innerHTML = tempCarBadge(car, now);
    if (car.expiresAt && car.expiresAt > 0) {
      const leftMs = car.expiresAt - now;
      facts.push(['⏳', leftMs > 0
        ? '体验剩余 **' + fmtDuration(leftMs) + '**（' + fmt(car.expiresAt) + ' 到期回收）'
        : '体验车 **即将到期回收**（' + fmt(car.expiresAt) + '）']);
    }
    if (isShieldActive && car.activeShield) {
      facts.push(['🛡️', '护盾还有 **' + fmtDuration(car.activeShield.expiresAt - now) + '**']);
    }
    if (car.driftUntil && car.driftUntil > now) facts.push(['💨', '甩尾免疫还有 **' + fmtDuration(car.driftUntil - now) + '**']);
    if (car.hiddenUntil && car.hiddenUntil > now) facts.push(['🫥', '隐匿还有 **' + fmtDuration(car.hiddenUntil - now) + '**']);
    if (car.ticketPenalty?.insured) facts.push(['🧾', '投保中 · 罚单 **-60%**']);
    if (slot.ownerId !== car.playerId && !slot.isPublic && car.parkedAt && (car.model.style === 'S' || car.model.style === 'B')) {
      const isTempOrSpecial = Boolean((car.expiresAt && car.expiresAt > 0) || car.model.special);
      const curIncomeEst = Math.max(car.accruedCoin, parkingIncomeAt(baseInc8h, boostBps, Math.min(CAP_MINUTES, Math.floor(parkedMs / MINUTE_MS)), car.model.style));
      const curNight = nightCruiseBonusAmount({
        style: car.model.style, income: curIncomeEst, parkedAt: car.parkedAt, exitTime: now, isPublic: false, isTempOrSpecial
      });
      const fullNight = nightCruiseBonusAmount({
        style: car.model.style, income: est8h, parkedAt: car.parkedAt, exitTime: car.parkedAt + CAP_MINUTES * MINUTE_MS, isPublic: false, isTempOrSpecial
      });
      if (fullNight.amount > 0) {
        if (curNight.amount > 0 && curNight.amount < fullNight.amount) {
          facts.push(['🌙', '夜间巡航补贴：当前 **+' + money(curNight.amount) + '** · 满 8h 预计 **+' + money(fullNight.amount) + '**（离场必发）']);
        } else if (curNight.amount > 0) {
          facts.push(['🌙', '夜间巡航补贴 **+' + money(curNight.amount) + '**（离场必发）']);
        } else {
          facts.push(['🌙', '夜间巡航补贴：夜间满 1h 起发 · 满 8h 预计 **+' + money(fullNight.amount) + '**（离场必发）']);
        }
      }
    }
    if (slot.ownerId !== car.playerId && car.model.id === 'sp06') {
      const stinkOn = isStinkActive(car.parkedAt || 0, now);
      facts.push(['🗑️', stinkOn ? '臭气 **生效中**（同院他车早 30m 被报 / 洗车费 +15%）' : '臭气光环 **' + Math.max(1, Math.ceil((20 * MINUTE_MS - parkedMs) / MINUTE_MS)) + 'm 后生效**']);
    }
    if (slot.ownerId !== car.playerId && car.model.id === 'sp03') {
      const noiseOn = isNoiseTaxActive(car.parkedAt || 0, now);
      facts.push(['🔊', noiseOn ? '噪音税 **生效中**（贴条分成 65%/10% · 冷却 5m）' : '噪音税 **' + Math.max(1, Math.ceil((30 * MINUTE_MS - parkedMs) / MINUTE_MS)) + 'm 后生效**']);
    }

    const factsHtml = '<div class="vehicle-facts">' +
      facts.map(([icon, val]) => '<span class="fact-chip"><i aria-hidden="true">' + esc(icon) + '</i>' + rich(val) + '</span>').join('') +
      '</div>';

    $('#vehicle-detail-stats').innerHTML = '<dl class="vehicle-metrics">' +
      '<div class="metric-earned"><dt>当前挂账收益</dt><dd>' + car.accruedCoin.toLocaleString('zh-CN') + ' <small>金币（回库入账）</small></dd></div>' +
      '<div><dt>当前实时时薪</dt><dd>' + curRate.toLocaleString('zh-CN') + ' <small>金币/时</small></dd></div>' +
      '<div class="' + (full ? 'metric-warn' : '') + '"><dt>已停放</dt><dd>' + (parkedMs / 3600000).toFixed(1) + ' <small>/ 8 小时</small></dd></div></dl>' +
      '<p class="vehicle-parked-at">停入时间 <time>' + time + '</time></p>' + factsHtml;
    const temptEl = $('#vehicle-tempt-banner');
    if (temptEl) {
      const role = car.playerId === me.id ? 'owner' : (slot.ownerId === me.id ? 'host' : 'reporter');
      const showTempt = !(role === 'reporter' && (car.ticketPenalty?.report.immune || Math.max(car.driftUntil || 0, car.hiddenUntil || 0) > now)) && slot.ownerId !== car.playerId && (!isShieldActive || role === 'owner');
      const tip = showTempt
        ? holdIncentiveQuote({
          role, time: now, driftUsed: Boolean(car.driftUntil), parkedMs, inc8h: baseInc8h, fine8h: car.model.fine8h || 0, boostBps,
          style: car.model.style, isPrime,
          insured: car.ticketPenalty?.insured,
          dailyTicketCount: me.dailyTicketCount || 0,
          dailyFullLimit: me.dailyTicketLimit ?? TICKET_DAILY_FULL_LIMIT,
          hostShare: ticketRule?.hostShare ?? TICKET_HOST_SHARE,
          extraShare: ticketRule?.extraShare ?? TICKET_EXTRA_SHARE
        })
        : null;
      if (!tip) {
        temptEl.innerHTML = '';
        temptEl.classList.add('hidden');
      } else {
        const gainPill = tip.urgent
          ? '<span class="tempt-gain is-urgent">⚡ 立刻行动</span>'
          : '<span class="tempt-gain">收益 <b>+' + tip.deltaCoins.toLocaleString('zh-CN') + '</b></span>';
        temptEl.classList.remove('hidden');
        temptEl.innerHTML =
          '<div class="tempt-card is-' + tip.role + (tip.urgent ? ' is-urgent' : '') + '">' +
          '<div class="tempt-top"><span class="tempt-badge">' + esc(tip.badge) + '</span>' + gainPill + '</div>' +
          '<div class="tempt-main"><strong>' + esc(tip.headline) + '</strong><span>' + esc(tip.extraTag) + '</span></div>' +
          '<div class="tempt-bar" aria-hidden="true"><span style="width:' + tip.progressPct + '%"></span></div>' +
          '<p class="tempt-sub">' + esc(tip.subline) + '</p></div>';
      }
    }
    const formulaEl = $('#vehicle-formula-text');
    if (formulaEl) {
      if (car.factor > 0) {
        const inc4h = parkingIncomeAt(baseInc8h, boostBps, 240, car.model.style);
        const share4h = Math.round(inc4h / (est8h || 1) * 100);
        const riskPct = Math.round((car.model.fine8h || 0) / (est8h || 1) * 100);
        formulaEl.innerHTML =
          '<p><b>怎么赚钱</b>：8 小时满产 ' + money(est8h) + (boost !== 1 ? '（已含旺位/商圈/图鉴 ' + boost.toFixed(2) + '×）' : '') +
            '。时薪从 ' + money(rateStart) + '/时 慢慢涨到 ' + money(rateEnd) + '/时，停满 8 小时封顶，再停不会多赚。<br>' +
            '曲线只有两个数：<code>累计 = 满产 × (' + curve.linear.toFixed(2) + 't + ' + curve.quadratic.toFixed(2) + 't²)</code>，' +
            't = 已停分钟 ÷ 480。举例：这辆车停 4 小时能拿 ' + money(inc4h) + '（占满产的 ' + share4h + '%）。</p>' +
          '<p><b>被扣钱最多扣多少</b>：前 ' + safeMin + ' 分钟 0 罚金；之后越停越贵，8 小时封顶 ' + money(car.model.fine8h || 0) +
            '（约占本次收入的 ' + riskPct + '%），拖到 12 小时最多再涨 35%。<br>' +
            '一次停放最多只扣掉这一趟的收入，不会动到你之前的存款；违停险还能把这笔罚单再打 4 折。</p>' +
          '<p><b>什么时候轮到你被举报</b>：这辆 <b>' + minHStr + ' 小时</b> 起可被举报、<b>' + fullHStr + ' 小时</b> 成大肥鱼。' +
            '早举报成功率 <b>40%→80%</b>（激进车再打 8 折），罚金只按 <b>45%→100%</b> 折算；成大肥鱼后白天必成、赏金 <b>35%→45%</b>。<br>' +
            '报价随昼夜变化：<b>00:00–08:00</b> 夜间路人举报成功率（<b>75%→40%</b>）与收益（<b>85%→55%</b>）下降、失败罚款升高（<b>115%→175%</b>），随手拍加急单暂停使用；同时夜间被贴条或举报还有 <b>30%→90%</b> 概率触发免费代驾（04:00 最高），自动挪至其他空位续停（优先玩家车场）。' +
            (car.model.style === 'A' ? '<br>成鱼后每次停放还有 <b>25%</b> 概率甩尾让举报人扑空。' : '') + '</p>';
      } else {
        formulaEl.innerHTML = '<p>停在自家车位不产生金币收益（但仍占用同时出车名额），也不会被贴条或举报。</p>';
      }
    }
  }

  function reportDescription(q: TicketPenalty['report'], hiddenUntil = 0, driftUntil = 0, coffeeActive = false) {
    const pct = (n: number) => Math.round(n * 100) + '%';
    const money = (n: number) => n.toLocaleString('zh-CN');
    const now = Date.now();
    if (driftUntil > now) return '刚被甩尾：60 分钟内不能再免费举报这辆车（贴条、随手拍照常）。';
    if (hiddenUntil > now) return '这辆车隐匿中，还要 ' + fmtDuration(hiddenUntil - now) + ' 才能免费举报（贴条、随手拍照常）。';
    if (q.immune) return '车主买了违停险，停满 6 小时前免费举报拦不住（贴条、随手拍照常）。';
    if (!q.reportable) return '现在还不能举报：要停满 ' + q.minMinutes / 60 + ' 小时，主动拜访也报不了。';

    const useCoffeeRate = coffeeActive && !q.isBigFish && q.reportable;
    const shownSuccess = useCoffeeRate
      ? coffeeReportSuccessRate(q.successRate, q.driftRate, q.nightSuccessCap ?? 1)
      : q.successRate;
    const shownFailure = useCoffeeRate
      ? Math.max(0, 1 - shownSuccess - q.driftRate)
      : q.failureRate;
    const coffeeTag = useCoffeeRate ? '（☕含冰美式）' : '';

    const lines: string[] = [];
    lines.push((q.isBigFish ? '🐟 大肥鱼 · 成功 ' + pct(shownSuccess) : '早举报 · 成功 ' + pct(shownSuccess)) + coffeeTag +
      '：扣车主 ' + money(q.fine) + '、你现场拿 ' + money(q.instantReward) +
      (q.isBigFish ? '，另计次日分红' : '（不计分红）'));
    if (q.driftRate > 0) {
      lines.push((q.isNightStealth ? '🌙 雾夜隐匿 ' : '被甩尾 ') + pct(q.driftRate) + '：双方都不扣钱，你 15 分钟不能再举报');
    }
    if (shownFailure > 0) {
      const cdMin = q.failCooldownMinutes || 30;
      // 次数用真实累计值持续往上加；次数超过封顶档位（第 4 档）后罚款/冷却不再递增，文案注明封顶
      const failCount = q.failCountToday || 0;
      const capped = failCount > (q.failTier || 1);
      const tierText = !q.isBigFish && failCount > 0
        ? `（今日已翻车 ${failCount} 次 · 第 ${q.failTier || 1} 档 ${q.failMultiplier}× 加罚${capped ? '，档位已封顶' : ''}）`
        : '';
      const creditText = !q.isBigFish && (q.failCreditPenaltyRate || 0) > 0
        ? `，并扣当日分红贡献 ${pct(q.failCreditPenaltyRate)}`
        : '';
      const comp = Math.floor((q.baseFailureFine || q.failureFine) / 2);
      lines.push('普通失败 ' + pct(shownFailure) + tierText + '：你付 ' + money(q.failureFine) +
        '（车主拿 ' + money(comp) + '），冷却 ' + cdMin + ' 分钟' + creditText);
    }
    if (q.isNight || q.nightMultiplier < 1) {
      const succPct = q.nightSuccessCap !== undefined ? pct(q.nightSuccessCap) : '';
      const failPct = q.nightFailFineMultiplier !== undefined ? pct(q.nightFailFineMultiplier) : '';
      const relocPct = q.nightRelocateRate ? ' · 免费代驾 ' + pct(q.nightRelocateRate) : '';
      lines.push('🌙 夜间（00:00–08:00）：成功率乘区 ' + succPct + ' · 路人收益 ' + pct(q.nightMultiplier) + ' · 失败罚款 ' + failPct + relocPct);
    }
    return lines.join(' ｜ ');
  }

  function bountyDescription(penalty: TicketPenalty) {
    const { bounty, report, insured, bountyFine } = penalty;
    if (!bounty) return '';
    const money = (n: number) => n.toLocaleString('zh-CN');
    if (bounty.nightBlocked) {
      return '🌙 夜间保护时段（00:00–08:00）随手拍暂停受理，08:00 后恢复使用（本张购价 ' + money(bounty.paidPrice) + '）。';
    }
    const net = bounty.informantFee - bounty.paidPrice;
    return '📸 随手拍 ' + (report.isBigFish ? '（大肥鱼）' : '（早举报）') +
      '：必定成功，跳过冷却与甩尾。本张购价 ' + money(bounty.paidPrice) +
      ' → 扣车主 ' + money(bountyFine) + '，你拿线人费 ' + money(bounty.informantFee) +
      '（上限 ' + money(bounty.feeCap) + '），' + (net < 0 ? '亏 ' : '净赚 ') + money(Math.abs(net)) +
      (report.isBigFish ? '，另计次日分红' : '，不计分红') +
      (insured ? '；已计入违停险减免' : '') + '。';
  }

  async function refreshVehicleDetail() {
    clearTimeout(detailTimer);
    const current = vehicleDetail;
    if (!current) return;
    const revision = sync.lotRevision;
    let delay = 30000;
    try {
      const state = await api('/api/slots');
      if (vehicleDetail === current && revision === sync.lotRevision) {
        const slot = state.slots.find(slot => slot.id === current.slotId);
        ticketRule = state.ticketRule;
        updateVehicleDetail(slot);
        if (slot?.car?.id !== current.carId || slot.car.parkingId !== current.parkingId) {
          scheduleRefresh();
          return;
        }
        const reportText = $('#report-description');
        const fresh = slot.car.ticketPenalty?.report;
        if (reportText && fresh) {
          const blocked = Boolean(slot.car.activeShield && slot.car.activeShield.expiresAt > Date.now());
          const stage = fresh.stage + ':' + fresh.reportable + ':' + blocked;
          const bountyText = $('#bounty-description');
          const price = slot.car.ticketPenalty?.bounty?.paidPrice;
          const nightBlocked = Boolean(slot.car.ticketPenalty?.bounty?.nightBlocked);
          if (reportText.dataset.stage !== stage || bountyText?.dataset.price !== price?.toString() ||
            (bountyText && bountyText.dataset.nightBlocked !== String(nightBlocked))) {
            openVehicleDetails(slot);
            toast('举报阶段、保护状态或库存已变化，请重新确认报价');
            return;
          }
          if (bountyText && slot.car.ticketPenalty) bountyText.textContent = bountyDescription(slot.car.ticketPenalty);
          const freshCoffee = Boolean((state as { reportCoffeeActive?: boolean }).reportCoffeeActive ?? view().reportCoffeeActive ?? view().shopState.reportCoffeeActive);
          reportText.textContent = reportDescription(fresh, slot.car.hiddenUntil, slot.car.driftUntil, freshCoffee);
        }
        const next = slot.car.ticketPenalty?.refreshInMs;
        if (($('#ticket-quote-amount') || reportText) && typeof next === 'number' && Number.isFinite(next)) delay = Math.min(delay, next + 120);
      }
    } catch { /* Keep the last displayed values until the next refresh. */ }
    if (vehicleDetail === current) {
      clearTimeout(detailTimer);
      detailTimer = setTimeout(refreshVehicleDetail, delay);
    }
  }

  function openPlaceConeModal(slot: GameSlot) {
    openModal('🏮 挂迎宾招财牌',
      '<p class="parking-target">' + esc(slotLabel(slot)) + '（挂自家空位 6 小时，吸引好友来停）</p>' +
      '<form id="cone-form"><label class="dialog-field" style="margin-top:10px">迎宾欢迎语（最多 24 字，同步上朋友圈）' +
      '<input id="cone-msg" maxlength="24" placeholder="欢迎来停，满 1h 享 +10% 奖励！" value="欢迎来停，满 1h 享 +10% 奖励！"></label>' +
      '<footer class="parking-dialog-footer"><p>好友停满 1h 且未被贴条安全离开：好友 +10%，你稳拿 6% 车队基准迎宾费；贴条则作废</p>' +
      '<button class="dialog-action" id="cone-confirm">挂起迎宾牌</button></footer></form>');
    $('#cone-form').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $<HTMLButtonElement>('#cone-confirm');
      btn.disabled = true;
      try {
        await api('/api/items/use', { method: 'POST', body: { itemId: 'cone', targetId: slot.id, extra: { message: $<HTMLInputElement>('#cone-msg').value } } });
        closeModal();
        toast('🏮 迎宾招财牌已挂起，快等好友来停吧！');
        await loadAll();
      } catch (err) {
        btn.disabled = false;
        toast(errorMessage(err), true);
      }
    };
  }

  function openConeModal(slot: GameSlot) {
    const { me, shopState } = view();
    if (!me || !slot.cone) return;
    const cone = slot.cone;
    const isHost = slot.ownerId === me.id;
    const now = Date.now();
    const leftMs = Math.max(0, cone.expiresAt - now);
    if (cone.mode === 'welcome') {
      openModal('🏮 迎宾招财牌生效中',
        '<p class="parking-target">' + esc(slotLabel(slot)) + '</p>' +
        '<div class="card" style="background:' + (isMobileUi() ? '#fdf3dc;border-color:#dfa63e' : '#fff7e6;border-color:#f59e0b') + '"><b>「' + esc(cone.message) + '」</b></div>' +
        '<p class="vehicle-status-note" style="margin-top:10px">剩余有效时间约 ' + fmtDuration(leftMs) + ' · 好友停满 1h 安全离开 +10%，你稳拿 ' + (cone.rewardCoins || 0).toLocaleString('zh-CN') + ' 金币迎宾费</p>' +
        (isHost
          ? '<footer class="parking-dialog-footer"><button type="button" class="btn" id="cone-unlock-free">撤下迎宾牌</button></footer>'
          : ''));
      const rmBtn = $<HTMLButtonElement>('#cone-unlock-free');
      if (rmBtn) {
        rmBtn.onclick = async () => {
          rmBtn.disabled = true;
          try {
            await api('/api/slots/unlock', { method: 'POST', body: { slotId: slot.id, mode: 'free' } });
            closeModal();
            toast('已撤下迎宾招财牌');
            await loadAll();
          } catch (err) {
            rmBtn.disabled = false;
            toast(errorMessage(err), true);
          }
        };
      }
      return;
    }
    const canFree = now - cone.createdAt >= 60 * 60 * 1000;
    const freeLeftMin = Math.ceil((60 * 60 * 1000 - (now - cone.createdAt)) / 60000);
    const fee = shopState.coneUnlockFee || 800;
    openModal('🚧 车位施工锁定中',
      '<p class="parking-target">' + esc(slotLabel(slot)) + '</p>' +
      '<p style="margin:12px 0 4px"><strong>' + nickAction(cone.ownerId, cone.byUsername) + '</strong> 留下施工牌匾：</p>' +
      '<div class="card" style="background:' + (isMobileUi() ? '#fdf3dc;border-color:#dfa63e' : '#fff7e6;border-color:#f59e0b') + '"><b>「' + esc(cone.message) + '」</b></div>' +
      '<p class="vehicle-status-note" style="margin-top:10px">距自动解除还剩约 ' + fmtDuration(leftMs) + '</p>' +
      (isHost
        ? '<footer class="parking-dialog-footer">' +
          '<button type="button" class="btn" id="cone-unlock-free"' + (canFree ? '' : ' disabled') + '>' +
          (canFree ? '免费一脚踢飞' : '满 1h 可免费踢（还差 ' + freeLeftMin + 'm）') + '</button>' +
          '<button type="button" class="dialog-action" id="cone-unlock-paid">花 ' + fee.toLocaleString('zh-CN') + ' 立刻拆</button></footer>'
        : '<footer class="parking-dialog-footer"><p>该车位施工中，暂不可停车</p></footer>'));
    if (isHost) {
      const runUnlock = async (mode: 'free' | 'paid', btn: HTMLButtonElement) => {
        btn.disabled = true;
        try {
          const d = await api('/api/slots/unlock', { method: 'POST', body: { slotId: slot.id, mode } });
          closeModal();
          toast(d.fee ? '已花 ' + d.fee.toLocaleString('zh-CN') + ' 金币拆除反光锥' : '已免费一脚踢飞反光锥！');
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
      };
      const freeBtn = $<HTMLButtonElement>('#cone-unlock-free');
      if (freeBtn) freeBtn.onclick = () => runUnlock('free', freeBtn);
      const paidBtn = $<HTMLButtonElement>('#cone-unlock-paid');
      if (paidBtn) paidBtn.onclick = () => runUnlock('paid', paidBtn);
    }
  }

  function openVehicleDetails(slot: GameSlot) {
    const { me } = view();
    if (!me || !slot.car) return;
    const car = slot.car;
    const ownCar = car.playerId === me.id;
    const canTicket = !ownCar && slot.ownerId === me.id;
    const now = Date.now();
    const parkedMs = Math.max(0, now - (car.parkedAt || 0));
    const isShieldActive = Boolean(car.activeShield && car.activeShield.expiresAt > now);
    const shieldLeftText = isShieldActive && car.activeShield ? fmtDuration(car.activeShield.expiresAt - now) : '';
    let itemBar = '';
    let actions = '';
    if (ownCar) {
      if (slot.ownerId !== me.id) {
        if (car.myEffect?.type === 'SHIELD_ACTIVE' || isShieldActive) {
          itemBar = '<div class="detail-item-bar"><span class="badge self">🛡️ 金牌护盾生效中</span><small>免疫一切贴条与举报，还剩约 ' + shieldLeftText + ' 满 8h（满 8h 后自动失效）</small></div>';
        } else if (car.myEffect?.type === 'SHIELD') {
          itemBar = '<div class="detail-item-bar"><span class="badge self">👑 已潜伏激活「你知道我爸是谁吗」</span><small>首次被贴/举报自动免罚并开启金牌护盾安全停满 8h</small></div>';
        } else if (car.myEffect?.type === 'INSURE') {
          itemBar = '<div class="detail-item-bar"><span class="badge idle">🧾 已投保「防破防违停险」</span><small>6h 前免疫路人免费举报；被贴/举报罚单直接减免 60%</small></div>';
        } else if (car.myEffect?.type === 'DRIFT_CHARM') {
          itemBar = '<div class="detail-item-bar"><span class="badge self">🛞 已暗挂「排水渠甩尾符」</span><small>遭遇路人免费举报 100% 触发一次甩尾闪避 + 30 分钟免疫（不防贴条与随手拍）</small></div>';
        } else {
          const btns = [];
          const ins = shopItem('insure');
          const shd = shopItem('shield');
          const charm = shopItem('drift_charm');
          if (ins && ins.qty > 0 && parkedMs <= 60 * 60 * 1000) {
            btns.push('<button type="button" class="btn" id="use-insure-btn">🧾 投保违停险 (余' + ins.qty + ')</button>');
          }
          if (shd && shd.qty > 0 && parkedMs <= 60 * 60 * 1000) {
            btns.push('<button type="button" class="btn primary" id="use-shield-btn">👑 激活「你知道我爸是谁吗」</button>');
          }
          if (charm && charm.qty > 0 && parkedMs <= 60 * 60 * 1000 && car.model.id !== 'sp01') {
            btns.push('<button type="button" class="btn" id="use-drift-charm-btn">🛞 挂排水渠甩尾符 (余' + charm.qty + ')</button>');
          }
          if (btns.length) itemBar = '<div class="detail-item-bar">' + btns.join('') + '</div>';
        }
      }
      actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions">' +
        (slot.ownerId !== me.id ? ticketQuote('当前贴条罚金') : '<p>回车库时统一结算停车收益</p>') +
        '<button type="button" class="dialog-action" id="unpark-confirm">开回车库</button></footer>';
    } else if (canTicket) {
      if (isShieldActive) {
        actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions">' +
          '<p>🛡️ 该车【你知道我爸是谁吗】金牌护盾生效中，免疫贴条与举报（还剩约 ' + shieldLeftText + ' 满 8h，满 8h 后可正常贴条）。</p></footer>';
      } else {
        actions = '<form id="vehicle-detail-actions"><label class="dialog-field">留言（可选）<input id="ticket-msg" maxlength="80"></label>' +
          '<div class="quick-phrases">' + TICKET_PHRASES.map(p =>
            '<button type="button" class="phrase-chip" data-phrase="' + esc(p) + '" data-phrase-target="#ticket-msg">' + esc(p) + '</button>'
          ).join('') + '</div>' +
          '<footer class="parking-dialog-footer">' + ticketQuote('现在贴条到手') +
          '<button class="dialog-action danger" id="ticket-confirm">贴条赶走</button></footer></form>';
      }
    } else if (slot.ownerId === car.playerId) {
      actions = '<footer class="parking-dialog-footer"><p>自家车位不接受举报。</p></footer>';
    } else if (isShieldActive) {
      actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions">' +
        '<p>🛡️ 该车【你知道我爸是谁吗】金牌护盾生效中，免疫一切举报与随手拍（还剩约 ' + shieldLeftText + ' 满 8h，满 8h 后可举报）。</p></footer>';
    } else {
      const quote = car.ticketPenalty?.report;
      if (!quote) { scheduleRefresh(true); return; }
      const repCdLeftMin = Math.max(0, Math.ceil((view().reportCooldownUntil - now) / MINUTE_MS));
      const coffeeActive = Boolean(view().reportCoffeeActive || view().shopState.reportCoffeeActive);
      const coffeeItem = shopItem('report_coffee');
      const waiverItem = shopItem('report_waiver');
      const bounty = car.ticketPenalty?.bounty;
      const barParts: string[] = [];
      if (bounty && car.ticketPenalty) {
        const nightBlocked = Boolean(bounty.nightBlocked);
        barParts.push('<div class="detail-item-bar"><span id="bounty-description" data-price="' + bounty.paidPrice +
          '" data-night-blocked="' + String(nightBlocked) + '">' +
          bountyDescription(car.ticketPenalty) + '</span>' +
          '<button type="button" class="btn primary" id="use-bounty-btn"' + (nightBlocked ? ' disabled' : '') + '>' +
          (nightBlocked ? '夜间暂停（08:00 恢复）' : '确认消耗一张随手拍') + '</button></div>');
      }
      if (coffeeActive && !quote.isBigFish && quote.reportable) {
        barParts.push('<div class="detail-item-bar"><span class="badge self">☕ 提神冰美式生效中</span><small>本次免费早举报成功率 +10%（上限 85%）</small></div>');
      } else if (repCdLeftMin > 0 && coffeeItem && coffeeItem.qty > 0 && !coffeeActive) {
        barParts.push('<div class="detail-item-bar"><span>☕ 免费举报冷却中，喝杯冰美式立刻清零冷却 + 下次早报 +10%</span>' +
          '<button type="button" class="btn" id="use-coffee-inline">☕ 喝提神冰美式 (余' + coffeeItem.qty + ')</button></div>');
      }
      if (!quote.isBigFish && quote.reportable && waiverItem && waiverItem.qty > 0) {
        barParts.push('<label class="item-check-row"><input type="checkbox" id="use-report-waiver"><span><b>🪪 使用「执法免责券」</b>（余 ' +
          waiverItem.qty + '）· 若本次早举报失败，免除罚款、不升翻车梯度、冷却减半（15 分钟）</span></label>');
      }
      itemBar = barParts.join('');
      actions = '<footer class="parking-dialog-footer" id="vehicle-detail-actions">' +
        '<p id="report-description" data-stage="' + quote.stage + ':' + quote.reportable + ':false">' + reportDescription(quote, car.hiddenUntil, car.driftUntil, coffeeActive) + '</p>' +
        (quote.reportable ? '<button class="dialog-action danger" id="report-confirm"' + (repCdLeftMin > 0 ? ' disabled' : '') + '>' +
          (repCdLeftMin > 0 ? '冷却中 (' + repCdLeftMin + 'm)' : '确认免费举报') + '</button>' : '') + '</footer>';
    }

    const detailSkillBox = car.model.skill
      ? '<div class="special-skill-box detail-skill-box"><b>' + esc(car.model.skill.icon) + ' 特殊技能 · ' + esc(car.model.skill.name) + '</b><div class="sub">' + esc(car.model.skill.summary) + '</div></div>'
      : '';
    openModal('车辆详情',
      '<section class="vehicle-hero">' + fxCarImg(car.model, 'vehicle-hero-art', true) +
      '<div><h3>' + esc(car.model.name) + ' ' + modelStyleBadge(car.model) +
      (car.model.special ? ' <span class="badge hot">✨特殊车辆</span>' : '') +
      '<span id="vehicle-detail-temp-badge">' + tempCarBadge(car, now) + '</span>' +
      '</h3><p>车主 · ' + nickAction(car.playerId, car.ownerNickname) + '</p>' +
      '<p>' + nickAction(slot.ownerId, slot.ownerNickname, slotLabel(slot)) + '</p></div></section>' +
      detailSkillBox +
      '<div id="vehicle-detail-stats" aria-live="polite"></div>' +
      '<div id="vehicle-tempt-banner" class="hidden" aria-live="polite"></div>' +
      '<details class="formula-box" id="vehicle-formula-box"><summary>查看这辆车的收益与罚金明细</summary><div class="formula-lines" id="vehicle-formula-text"></div></details>' +
      itemBar + actions);
    const parkingId = car.parkingId;
    vehicleDetail = { slotId: slot.id, carId: car.id, parkingId };
    function actionFailed(error: unknown) {
      toast(errorMessage(error), true);
      sync.invalidateLots();
      scheduleRefresh(true);
    }
    updateVehicleDetail(slot);
    refreshVehicleDetail();

    const useInsureBtn = $<HTMLButtonElement>('#use-insure-btn');
    if (useInsureBtn) useInsureBtn.onclick = async () => {
      useInsureBtn.disabled = true;
      try {
        await api('/api/items/use', { method: 'POST', body: { parkingId, itemId: 'insure', targetId: car.id } });
        closeModal();
        toast('🧾 防破防违停险已生效，被贴/举报罚单直接减免 60%！');
        await loadAll();
      } catch (err) { useInsureBtn.disabled = false; actionFailed(err); }
    };

    const useShieldBtn = $<HTMLButtonElement>('#use-shield-btn');
    if (useShieldBtn) useShieldBtn.onclick = async () => {
      useShieldBtn.disabled = true;
      try {
        await api('/api/items/use', { method: 'POST', body: { parkingId, itemId: 'shield', targetId: car.id } });
        closeModal();
        playShieldBurst(slot.index);
        toast('👑「你知道我爸是谁吗」已潜伏激活！首次被贴/举报将免疫并开启金牌护盾安全停满 8h');
        await loadAll();
      } catch (err) { useShieldBtn.disabled = false; actionFailed(err); }
    };

    const useDriftCharmBtn = $<HTMLButtonElement>('#use-drift-charm-btn');
    if (useDriftCharmBtn) useDriftCharmBtn.onclick = async () => {
      useDriftCharmBtn.disabled = true;
      try {
        await api('/api/items/use', { method: 'POST', body: { parkingId, itemId: 'drift_charm', targetId: car.id } });
        closeModal();
        toast('🛞「排水渠甩尾符」已暗挂！遭遇路人免费举报将 100% 甩尾免疫 30 分钟');
        await loadAll();
      } catch (err) { useDriftCharmBtn.disabled = false; actionFailed(err); }
    };

    const useCoffeeInline = $<HTMLButtonElement>('#use-coffee-inline');
    if (useCoffeeInline) useCoffeeInline.onclick = async () => {
      useCoffeeInline.disabled = true;
      try {
        await api('/api/items/use', { method: 'POST', body: { itemId: 'report_coffee' } });
        toast('☕ 提神冰美式生效！冷却已清零，本次早报成功率 +10%');
        await loadAll();
        const freshSlot = view().slots.find(s => s.id === slot.id);
        if (freshSlot?.car) openVehicleDetails(freshSlot);
      } catch (err) { useCoffeeInline.disabled = false; actionFailed(err); }
    };

    const useBountyBtn = $<HTMLButtonElement>('#use-bounty-btn');
    if (useBountyBtn) useBountyBtn.onclick = async () => {
      useBountyBtn.disabled = true;
      try {
        const d = await api('/api/items/use', { method: 'POST', body: {
          parkingId, itemId: 'bounty', targetId: slot.id, reportStage: car.ticketPenalty?.report.stage,
          bountyPrice: car.ticketPenalty?.bounty?.paidPrice
        } });
        if (d.shielded) {
          closeModal();
          playShieldBurst(slot.index);
          toast('对方亮出【你知道我爸是谁吗】免疫随手拍并开启金牌护盾至 8h！你获得安抚费 +' + (d.consolation || 0).toLocaleString('zh-CN'));
          scheduleRefresh();
        } else {
          toast('📸 随手拍实扣 ' + d.fine?.toLocaleString('zh-CN') + '，线人费 +' +
            d.informantFee?.toLocaleString('zh-CN') + '，分红贡献 +' + d.poolCredit?.toLocaleString('zh-CN'));
          if (d.event) finishMovement(d.event);
        }
      } catch (err) { useBountyBtn.disabled = false; actionFailed(err); void refreshVehicleDetail(); }
    };

    const reportBtn = $<HTMLButtonElement>('#report-confirm');
    if (reportBtn) reportBtn.onclick = async () => {
      reportBtn.disabled = true;
      try {
        const waiverEl = document.getElementById('use-report-waiver') as HTMLInputElement | null;
        const useWaiver = Boolean(waiverEl?.checked);
        const d = await api('/api/report', { method: 'POST', body: { reportStage: car.ticketPenalty?.report.stage, parkingId, slotId: slot.id, carId: car.id, useWaiver } });
        if (d.drifted) {
          closeModal();
          playSpecialSkillFx(d.nightStealth ? 'stealth' : 'drift', slot.index,
            d.nightStealth ? '🌙 雾夜隐匿！' : d.driftCharmTriggered ? '🛞 神龙摆尾逃脱！' : undefined);
          toast(d.nightStealth
            ? '🌙 对方触发雾夜隐匿避开举报！本次无收支，免费举报冷却 15 分钟，车辆免疫免费举报 60 分钟。'
            : d.driftCharmTriggered
              ? '🛞 对方触发「排水渠甩尾符」神龙摆尾逃脱！本次无收支，你冷却 15 分钟，对方免疫免费举报 30 分钟。'
              : '对方甩尾，本次无收支，免费举报冷却 15 分钟，车辆免疫免费举报 60 分钟。');
          scheduleRefresh();
        } else if (d.failed) {
          closeModal();
          if (car.model.id === 'sp05') playSpecialSkillFx('stealth', slot.index);
          toast(d.message || '举报失败（冷却 25 分钟）', true);
          scheduleRefresh();
        } else if (d.shielded) {
          closeModal();
          playShieldBurst(slot.index);
          toast('对方亮出【你知道我爸是谁吗】免疫举报并开启金牌护盾至 8h！你获得安抚费 +' + (d.consolation || 0).toLocaleString('zh-CN') + '（不触发举报冷却）');
          scheduleRefresh();
        } else {
          const relocateTip = d.nightRelocated && d.relocateHostName
            ? ' · 🌙 对方触发夜间免费代驾，已挪至 ' + d.relocateHostName + ' 的 ' + ((d.relocateSlotIndex ?? 0) + 1) + ' 号位续停'
            : '';
          toast('举报成功！现场赏金 +' + (d.instantReward || 0).toLocaleString('zh-CN') + ' 金币（扣罚 ' + d.fine.toLocaleString('zh-CN') + '，分红贡献 +' + (d.poolCredit || 0).toLocaleString('zh-CN') + ' · 今日第 ' + (d.todayCount ?? 1) + ' 次）' + relocateTip);
          if (d.event) finishMovement(d.event);
        }
      } catch (err) { actionFailed(err); reportBtn.disabled = false; void refreshVehicleDetail(); }
    };

    if (ownCar) {
      $('#unpark-confirm').onclick = async (e) => {
        const button = e.currentTarget as HTMLButtonElement;
        button.disabled = true;
        try {
          const d = await api('/api/unpark', { method: 'POST', body: { parkingId, carId: car.id, slotId: slot.id } });
          const currentMe = view().me;
          if (car.model.id === 'sp02' && car.parkedAt && Date.now() - car.parkedAt >= 360 * MINUTE_MS) {
            playSpecialSkillFx('armor', slot.index, '🛡️ 武装押运 +15%！');
          }
          if (d.income > 0 && currentMe) {
            currentMe.coins += d.income;
            updateHeader();
          }
          toast(d.income ? '已回车库，结算停车收益 +' + d.income.toLocaleString('zh-CN') + ' 金币' : '车辆已开回车库');
          finishMovement(d.event, { stay: view().activeLotOwnerId !== slot.ownerId });
        } catch (error) {
          button.disabled = false;
          actionFailed(error);
        }
      };
    } else if (canTicket && !isShieldActive) {
      $('#vehicle-detail-actions').onsubmit = async (e) => {
        e.preventDefault();
        const button = $<HTMLButtonElement>('#ticket-confirm');
        button.disabled = true;
        try {
          const d = await api('/api/ticket', {
            method: 'POST', body: { parkingId, slotId: slot.id, carId: car.id, message: $<HTMLInputElement>('#ticket-msg').value }
          });
          if (d.shielded) {
            closeModal();
            playShieldBurst(slot.index);
            toast('对方亮出【你知道我爸是谁吗】免疫贴条并开启金牌护盾至 8h！你获得安抚费 +' + (d.consolation || 0).toLocaleString('zh-CN') + '（不扣今日贴条次数）');
            scheduleRefresh();
          } else {
            if (car.model.id === 'sp03') playSpecialSkillFx('music', slot.index);
            else if (car.model.id === 'sp04') playSpecialSkillFx('wedding', slot.index);
            const relocateTip = d.nightRelocated && d.relocateHostName
              ? ' · 🌙 对方触发夜间免费代驾，已挪至 ' + d.relocateHostName + ' 的 ' + ((d.relocateSlotIndex ?? 0) + 1) + ' 号位续停'
              : '';
            toast((d.isRevenge ? '⚔️ 君子报仇！给头号宿敌贴了大条，到手 +' : '贴条成功，到手 +') + (d.hostReward ?? d.fine).toLocaleString('zh-CN') + ' 金币（罚单 ' + d.fine.toLocaleString('zh-CN') + (d.insured ? '，对方用险砍了60%' : '') + '，今日 ' + d.dailyTicketCount + '/' + d.dailyTicketLimit + '）' + relocateTip);
            if (d.event) finishMovement(d.event);
          }
        } catch (error) {
          button.disabled = false;
          actionFailed(error);
        }
      };
    }
  }

  function selectSceneSlot(slotId: string) {
    const { slots, me } = view();
    const slot = slots.find(s => s.id === slotId);
    if (!slot) return;
    if (slot.car) openVehicleDetails(slot);
    else if (slot.isDraining) toast('该公共车场正在缩容撤场，暂不接受新停入，请选择其他车位', true);
    else if (slot.cone && (slot.cone.mode !== 'welcome' || slot.ownerId === me?.id)) openConeModal(slot);
    // 驶离冷却未过：整场不可新停，直接提示剩余时间，不再点进选车弹窗白走一趟
    else if (slot.ownerId !== me?.id && lotCooldownSeconds(slot.ownerId) > 0) {
      toast('刚从该停车场驶离，冷却中还剩 ' + fmtCooldownSec(lotCooldownSeconds(slot.ownerId)) + '，先去别家或稍后再来', true);
    }
    else openParkModal(null, slotId);
  }

  function updateParkingView(slots: GameSlot[], nextRule: TicketRule | null) {
    ticketRule = nextRule;
    if (vehicleDetail) updateVehicleDetail(slots.find(slot => slot.id === vehicleDetail?.slotId));
  }

  function updateMovedSlot(slot: GameSlot) {
    if (vehicleDetail?.slotId === slot.id) updateVehicleDetail(slot);
  }

  function closeDetails() {
    clearTimeout(detailTimer);
    vehicleDetail = null;
  }


  // 收益预告的分钟数完全由本地 Date.now() 与车辆 parkedAt 推算，无需请求服务器。
  // 用一个轻量本地定时器驱动重绘，让「再等 N 分钟」逐分钟实时递减，而不是等 45s 轮询。
  // 开销控制：仅在「我的车辆」视图重绘，且只有停放的分钟数变化时才重建列表 DOM，
  // 避免每 10s 无条件 innerHTML 替换导致的流光/脉冲动画重启与跨重绘点击失效。
  let lastPreviewKey = '';
  function tickPreview() {
    if (typeof document !== 'undefined' && document.hidden) return;
    const { me, cars, slots, activeLotOwnerId, currentTab } = view();
    if (!me) return;
    try {
      if (vehicleDetail) {
        const slot = slots.find(s => s.id === vehicleDetail?.slotId);
        if (slot) updateVehicleDetail(slot);
      }
      if (currentTab === 'home' && (activeLotOwnerId || me.id) === me.id) {
        const now = Date.now();
        const key = cars.map(c => c.status === 'PARKED' ? Math.floor((now - (c.parkedAt || 0)) / MINUTE_MS) : 'x').join(',');
        if (key !== lastPreviewKey) {
          lastPreviewKey = key;
          renderHomeCars();
        }
      }
    } catch { /* 预览刷新失败不应影响主流程，等待下一个 tick 或轮询自愈 */ }
  }

  function startPreviewTicker() {
    if (previewTimer) return;
    previewTimer = setInterval(tickPreview, 10000);
  }

  function bindControls() {
    startPreviewTicker();
  }

  const clicks = [
    { selector: '[data-unpark-all]', run: () => { openUnparkAllModal(); } },
    { selector: '[data-phrase]', run: (phraseBtn: HTMLButtonElement) => {
        const input = $<HTMLInputElement>(phraseBtn.dataset.phraseTarget!);
        if (input) {
          input.value = phraseBtn.dataset.phrase!;
          input.focus();
        }

    } },
    { selector: '[data-scene-slot]', run: (sceneSlot: HTMLButtonElement) => {
        selectSceneSlot(sceneSlot.dataset.sceneSlot!);
    } },
    { selector: '[data-car-details]', run: (detail: HTMLButtonElement) => {
        document.querySelector('#lot-effects-banner details.lot-effects-fold')?.removeAttribute('open');
        const slot = view().slots.find(s => s.car?.id === detail.dataset.carDetails!);
        if (slot) openVehicleDetails(slot);
    } },
    { selector: '[data-park-car]', run: (parkCar: HTMLButtonElement) => {
        openParkModal(parkCar.dataset.parkCar!, null);
    } },
  ];

  return { bindControls, clicks, renderHomeCars, updateParkingView, updateMovedSlot, closeDetails };
}
