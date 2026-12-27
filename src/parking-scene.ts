import { CAP_MINUTES, MINUTE_MS, PRIME_SLOT_INDEX, PRIME_SLOT_MULTIPLIER, PUBLIC_SLOT_MULTIPLIER, reportThresholds, safeParkMinutes, slotMultiplier } from './shared/economy.js';
import { isNoiseTaxActive, isSpecialModelId, isStinkActive } from './shared/special-cars.js';
import { fmtCooldownSec, formatTempRemaining, isMobileUi } from './ui-dom.js';

export interface VehicleModel {
  id?: string;
  name: string;
  image: string;
  showcaseImage?: string;
  style?: string;
}

export interface SceneSlot {
  id: string;
  index: number;
  ownerId: string;
  ownerNickname: string;
  ownerUsername?: string;
  ownerParkName?: string;
  isPublic?: boolean;
  isDraining?: boolean;
  isHotspot?: boolean;
  isPrime?: boolean;
  slotMultiplier?: number;
  cone?: {
    id: string;
    ownerId: string;
    mode?: string;
    byUsername: string;
    message: string;
    rewardCoins?: number;
    createdAt: number;
    expiresAt: number;
  } | null;
  car: {
    id: string;
    playerId: string;
    ownerNickname: string;
    model: VehicleModel;
    accruedCoin: number;
    factor: number;
    parkedAt?: number;
    settledMinutes?: number;
    myEffect?: { type: string; expiresAt: number } | null;
    ticketPenalty?: { report: { immune: boolean } };
    driftUntil?: number;
    hiddenUntil?: number;
    expiresAt?: number;
    activeShield?: { expiresAt: number } | null;
  } | null;
}

export interface VehicleMovement {
  id: string;
  direction: 'in' | 'out';
  lotOwnerId: string;
  slotId: string;
  slotIndex: number;
  model: VehicleModel;
}

type ScenePoint = readonly [x: number, y: number];

interface SlotLayout {
  readonly bay: ScenePoint;
  readonly turn: ScenePoint;
  readonly exitControls: readonly [ScenePoint, ScenePoint];
  readonly entry: { readonly alignX: number; readonly controls: readonly [ScenePoint, ScenePoint] };
}

// 车场背景池：往这里加新图（同画风的手绘场景，3:2 比例）即可生效——
// 每位车场主按 ID 哈希稳定分配一张，拜访不同朋友能看到不同院子。
const LOT_BACKGROUNDS = ['/art/courtyard.webp'] as const;
// 竖屏（手机全屏）专用背景池：bg1-courtyard.jpg（1:2 手绘俯视庭院与质感沥青场地），
// 划线不画死在图里，由游戏按屏幕比例动态绘制（.parking-bay 道路漆面标线），避免 cover 裁切错位。
const PORTRAIT_BACKGROUNDS = ['/art/bg1-courtyard.jpg?v=2'] as const;

let activeSeasonalVisual: { landscapeBg?: string; portraitBg?: string; snow?: boolean; fireworks?: boolean; themeClass?: string } | null = null;

export function setActiveSeasonalVisual(ev: { landscapeBg?: string; portraitBg?: string; snow?: boolean; fireworks?: boolean; themeClass?: string } | null): void {
  activeSeasonalVisual = ev;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('event-xmas', Boolean(ev?.themeClass === 'event-xmas'));
    document.body.classList.toggle('event-newyear', Boolean(ev?.themeClass === 'event-newyear'));
    const existing = document.getElementById('xmas-snow-layer');
    if (ev?.snow) {
      if (!existing) {
        const layer = document.createElement('div');
        layer.id = 'xmas-snow-layer';
        layer.className = 'xmas-snow-layer';
        layer.setAttribute('aria-hidden', 'true');
        layer.innerHTML = Array.from({ length: 18 }, (_, i) =>
          `<i class="xmas-flake" style="--x:${(i * 37 + 5) % 98}%;--d:${(i % 6) * 1.4}s;--s:${7 + (i % 5) * 2}s;--sz:${3 + (i % 4)}px"></i>`
        ).join('');
        document.body.appendChild(layer);
      }
    } else if (existing) {
      existing.remove();
    }
    const existingFw = document.getElementById('newyear-spark-layer');
    if (ev?.fireworks) {
      if (!existingFw) {
        const layer = document.createElement('div');
        layer.id = 'newyear-spark-layer';
        layer.className = 'newyear-spark-layer';
        layer.setAttribute('aria-hidden', 'true');
        layer.innerHTML = Array.from({ length: 14 }, (_, i) =>
          `<i class="newyear-spark" style="--x:${(i * 41 + 6) % 94}%;--d:${(i % 7) * 1.3}s;--s:${8 + (i % 4) * 2}s;--sz:${4 + (i % 3)}px"></i>`
        ).join('');
        document.body.appendChild(layer);
      }
    } else if (existingFw) {
      existingFw.remove();
    }
  }
}

function defaultBackgroundFor(ownerId: string, orient: 'landscape' | 'portrait'): string {
  const pool = orient === 'portrait' ? PORTRAIT_BACKGROUNDS : LOT_BACKGROUNDS;
  if (pool.length < 2) return pool[0];
  let hash = 5381;
  for (let i = 0; i < ownerId.length; i++) hash = (hash * 33) ^ ownerId.charCodeAt(i);
  return pool[Math.abs(hash) % pool.length];
}

function backgroundFor(ownerId: string, orient: 'landscape' | 'portrait'): string {
  if (activeSeasonalVisual) {
    const seasonal = orient === 'portrait' ? activeSeasonalVisual.portraitBg : activeSeasonalVisual.landscapeBg;
    if (seasonal) return seasonal;
  }
  return defaultBackgroundFor(ownerId, orient);
}

// 时间氛围：同一张场景图靠 CSS 叠加色温（见 style.css 的 .parking-stage[data-time]）
function timeOfDayPeriod(date = new Date()): 'dawn' | 'day' | 'dusk' | 'night' {
  const h = date.getHours();
  if (h >= 5 && h < 9) return 'dawn';
  if (h >= 9 && h < 17) return 'day';
  if (h >= 17 && h < 20) return 'dusk';
  return 'night';
}

// 横屏（PC / 3:2 场景）车位布局
const gateLandscape: ScenePoint = [112, 76];
const slotLayouts: readonly SlotLayout[] = [
  {
    bay: [35, 44], turn: [45, 79], exitControls: [[21, 79], [42, 44]],
    entry: { alignX: 26, controls: [[22, 79], [29, 44]] }
  },
  {
    bay: [65, 44], turn: [86, 76], exitControls: [[73, 76], [82, 44]],
    entry: { alignX: 59, controls: [[75, 76], [77, 44]] }
  },
  {
    bay: [50, 63], turn: [72, 76], exitControls: [[62, 76], [63, 63]],
    entry: { alignX: 41, controls: [[61, 76], [55, 63]] }
  }
];

// 竖屏（手机全屏场景）布局：重绘后的 bg1-courtyard.jpg 将石板场地整体上移居中——
// 顶部 0..20% 为紧凑屋檐花墙，20%..60% 为宽敞深色石板车场（左缘 x≈17.5%，右通入口），
// 下方 60%..100% 为宽阔花圃小径（自然承托底栏与「逛一家/回家」浮条）。
// 3 个车位均匀分布于石板区左列（x=38%，宽 34% × 高 10.2%，与庭院家具/花木比例协调），
// 车位纵向中心 28.2 / 41.8 / 55.4（给 1 号位顶部旺位/商圈徽标留出完整石板空间，相邻间距 3.4%）。
const gatePortrait: ScenePoint = [112, 54];
const slotLayoutsPortrait: readonly SlotLayout[] = [
  {
    bay: [38, 28.2], turn: [68, 54], exitControls: [[50, 28.2], [46, 28.2]],
    entry: { alignX: 48, controls: [[62, 46], [50, 32]] }
  },
  {
    bay: [38, 41.8], turn: [68, 54], exitControls: [[50, 41.8], [46, 41.8]],
    entry: { alignX: 48, controls: [[62, 48], [50, 40]] }
  },
  {
    bay: [38, 55.4], turn: [68, 54], exitControls: [[50, 55.4], [46, 55.4]],
    entry: { alignX: 48, controls: [[62, 54], [50, 54]] }
  }
];

const centeredCar = 'translate(-50%, -50%)';
const leftFacingCar = centeredCar + ' scaleX(-1)';

function parkingMotion(layout: SlotLayout, gate: ScenePoint, direction: VehicleMovement['direction']) {
  const { bay, turn } = layout;
  const entering = direction === 'in';
  const [first, second] = entering ? layout.entry.controls : layout.exitControls;
  const end: ScenePoint = entering ? [layout.entry.alignX, bay[1]] : bay;
  const route: ScenePoint[] = [gate, [102, gate[1]], [turn[0] + 12, turn[1]], turn];
  // Sample the bend; the browser then interpolates between adjacent positions.
  for (let step = 1; step <= 16; step++) {
    const t = step / 16;
    const u = 1 - t;
    const coordinate = (axis: 0 | 1) => u ** 3 * turn[axis] +
      3 * u ** 2 * t * first[axis] + 3 * u * t ** 2 * second[axis] + t ** 3 * end[axis];
    route.push([coordinate(0), coordinate(1)]);
  }
  if (!entering) route.reverse();

  let distance = 0;
  const frames = route.map(([x, y], index) => {
    const [previousX, previousY] = route[Math.max(0, index - 1)];
    // Translate vertical percentages into horizontal ones for the 3:2 scene.
    distance += Math.hypot(x - previousX, (y - previousY) * 2 / 3);
    return { left: x + '%', top: y + '%', distance };
  });
  const driveTime = Math.round(370 + distance * 12);
  const pivotTime = entering ? 120 : 0;
  // 回摆入库距离：竖屏倒车入库时停点在车位右侧（end > bay），取绝对值兼容两种朝向
  const pullInTime = entering ? Math.abs(bay[0] - end[0]) * 42 : 0;
  const duration = driveTime + pivotTime + pullInTime;
  const keyframes: Keyframe[] = frames.map(({ left, top, distance: offset }) => ({
    left, top, offset: offset / distance * driveTime / duration,
    ...(entering ? { transform: leftFacingCar } : {})
  }));
  if (entering) {
    // Switch between the two full-width facings while stopped, without interpolating the mirror.
    keyframes[keyframes.length - 1].easing = 'step-end';
    keyframes.push(
      { left: end[0] + '%', top: end[1] + '%', transform: centeredCar,
        offset: (driveTime + pivotTime) / duration, easing: 'ease-out' },
      { left: bay[0] + '%', top: bay[1] + '%', transform: centeredCar, offset: 1 }
    );
  }
  return { keyframes, duration };
}

export function escapeMarkup(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

export function vehicleImage(model: VehicleModel, className: string, decorative = false): string {
  return `<img class="${escapeMarkup(className)}" src="${escapeMarkup(model.image)}" alt="${decorative ? '' : escapeMarkup(model.name)}" loading="lazy" decoding="async">`;
}

// 停车场地图与进出场动画用 vehicleImage（原图）；其它静态展示用氛围特效图，缺图时回退原图。
export function showcaseVehicleImage(model: VehicleModel, className: string, decorative = false): string {
  const src = model.showcaseImage || model.image;
  return `<img class="${escapeMarkup(className)}" src="${escapeMarkup(src)}" alt="${decorative ? '' : escapeMarkup(model.name)}" loading="lazy" decoding="async">`;
}

export class ParkingScene {
  private ownerId = '';
  private appliedBackground = '';
  private orient: 'landscape' | 'portrait' = 'landscape';
  private timeTimer: ReturnType<typeof setInterval> | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private lastShow: { ownerId: string; slots: SceneSlot[]; currentUserId?: string; lotCooldownSec: number } | null = null;
  private muted = false;
  private readonly stage: HTMLElement;
  private readonly background: HTMLImageElement;
  private readonly lotEnv: HTMLElement;
  private readonly bays: HTMLElement;
  private readonly details: HTMLElement;
  private appliedLotEnvKey = '';
  private readonly movements = new Map<string, { animation: Animation; sprite: HTMLElement; direction: 'in' | 'out' }>();
  private readonly played = new Set<string>();

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <div class="parking-stage" aria-label="停车场地图">
        <img class="parking-background" alt="" loading="lazy" decoding="async">
        <div class="parking-lot-env" aria-hidden="true"></div>
        <div class="parking-ground" aria-hidden="true">
          <span class="ground-p">P</span>
          <span class="ground-arrow">‹</span>
          <span class="ground-arrow">‹</span>
        </div>
        <div class="parking-bays"></div>
        <span class="parking-gate" aria-hidden="true">出入口</span>
      </div>
      <div class="parking-details"></div>`;
    this.stage = root.querySelector<HTMLElement>('.parking-stage')!;
    this.background = root.querySelector<HTMLImageElement>('.parking-background')!;
    this.lotEnv = root.querySelector<HTMLElement>('.parking-lot-env')!;
    this.bays = root.querySelector<HTMLElement>('.parking-bays')!;
    this.details = root.querySelector<HTMLElement>('.parking-details')!;
    // 先判定方向再选初始背景：手机竖屏首屏直接加载竖版图，不走横版图的弯路
    this.applyOrientation();
    this.applyBackground('');
    this.applyTimeOfDay();
    this.timeTimer = setInterval(() => this.applyTimeOfDay(), 60_000);
    // 手机竖屏 / PC 横屏切换时换车位布局并重绘
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        const previous = this.orient;
        this.applyOrientation();
        if (this.orient !== previous && this.lastShow) {
          this.show(this.lastShow.ownerId, this.lastShow.slots, this.lastShow.currentUserId, this.lastShow.lotCooldownSec);
        }
      });
      this.resizeObserver.observe(this.stage);
    }
  }

  // 方向跟随视口断点（与样式断点一致）：移动端竖屏布局，PC 沿用 main 的横屏 3:2 场景；
  // 出入口牌位置（--gate-y）随布局切换（车位坐标见 slotLayouts / slotLayoutsPortrait）
  private applyOrientation(): void {
    const orient = isMobileUi() ? 'portrait' : 'landscape';
    this.orient = orient;
    this.stage.dataset.orient = orient;
    this.stage.style.setProperty('--gate-y', (orient === 'portrait' ? gatePortrait[1] : gateLandscape[1]) + '%');
  }

  private layouts() {
    return this.orient === 'portrait' ? slotLayoutsPortrait : slotLayouts;
  }

  // 背景按「院主 ID + 屏幕方向」选取：竖屏用竖版专用图，换院子或横竖屏切换时重选，
  // 目标 src 没变就不动 DOM（appliedBackground 去重）。
  private applyBackground(ownerId: string): void {
    const background = backgroundFor(ownerId, this.orient);
    if (background !== this.appliedBackground) {
      const fallback = defaultBackgroundFor(ownerId, this.orient);
      this.background.onerror = background !== fallback
        ? () => {
            this.background.onerror = null;
            this.background.src = fallback;
          }
        : null;
      this.background.src = background;
      this.appliedBackground = background;
    }
  }

  private applyTimeOfDay(): void {
    this.stage.dataset.time = timeOfDayPeriod();
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
  }

  clearAnimations(): void {
    for (const { animation, sprite } of this.movements.values()) {
      animation.cancel();
      sprite.remove();
    }
    this.movements.clear();
    this.bays.querySelectorAll('.bay-car.moving, .bay-special-fx.moving').forEach(el => el.classList.remove('moving'));
  }

  // lotCooldownSec：本账号对该车场的驶离冷却剩余秒数（0 = 无冷却）。
  // 冷却期间整场不可新停，空位统一渲染为「⏳冷却」置灰态，避免玩家点进去才被服务器拒绝。
  show(ownerId: string, slots: SceneSlot[], currentUserId?: string, lotCooldownSec = 0): void {
    this.lastShow = { ownerId, slots, currentUserId, lotCooldownSec };
    // 横竖屏切换时 ResizeObserver 会带同一院主重入 show()，这里统一重选背景
    this.applyBackground(ownerId);
    if (this.ownerId !== ownerId) {
      this.clearAnimations();
      this.ownerId = ownerId;
    }
    // 注意：同车主重渲染时不主动取消「入库中」动画——挪车场景下 SSE 离场事件会先于
    // HTTP 响应落地，此刻新位在本地尚未有车，若在此取消会误杀刚启动的入库过场
    //（动画播完由 onfinish 自清理，车位真变空时幻影不超过一个动画时长）。

    const now = Date.now();
    const slotTag = (slot: SceneSlot) => {
      if (slot.cone && slot.cone.mode !== 'welcome') return { text: '施工锁', short: '🚧锁', kind: 'warn' };
      const car = slot.car;
      if (!car) {
        if (slot.isDraining) return { text: '即将撤场', short: '撤场中', kind: 'warn' };
        if (lotCooldownSec > 0) return { text: '驶离冷却 ' + fmtCooldownSec(lotCooldownSec), short: '⏳冷却', kind: 'cd' };
        if (slot.cone?.mode === 'welcome') return { text: '迎宾+10%', short: '🏮+10%', kind: 'ok' };
        return null;
      }
      const parkedMs = car.parkedAt ? Math.max(0, now - car.parkedAt) : 0;
      if (car.activeShield && car.activeShield.expiresAt > now) {
        return { text: '🛡️金牌护盾', short: '🛡️护盾', kind: 'safe' };
      }
      const isForeign = Boolean(currentUserId && slot.ownerId === currentUserId && car.playerId !== currentUserId);
      if (isForeign && parkedMs < safeParkMinutes(car.model.style) * MINUTE_MS) return { text: '落位保护', short: '保护', kind: 'safe' };
      if (isForeign) return { text: '可贴条', short: '可贴', kind: 'alert' };
      if (car.driftUntil && car.driftUntil > now) {
        return { text: '甩尾免疫 ' + Math.ceil((car.driftUntil - now) / MINUTE_MS) + ' 分钟', short: '甩尾', kind: 'safe' };
      }
      if (car.hiddenUntil && car.hiddenUntil > now) {
        return { text: '隐匿 ' + Math.ceil((car.hiddenUntil - now) / MINUTE_MS) + ' 分钟', short: '隐匿', kind: 'safe' };
      }
      if (car.ticketPenalty?.report.immune) return { text: '🧾 投保中 · 免费举报无效', short: '🧾投保', kind: 'safe' };
      const isOtherForeign = Boolean(currentUserId && slot.ownerId !== currentUserId &&
        car.playerId !== currentUserId && car.parkedAt);
      if (isOtherForeign && slot.ownerId !== car.playerId && !car.ticketPenalty?.report.immune) {
        const isPrime = Boolean(slot.isPublic || (slot.isPrime ?? slot.index === PRIME_SLOT_INDEX));
        const th = reportThresholds(car.model.style, isPrime);
        if (parkedMs >= th.fullMinutes * MINUTE_MS) return { text: '大肥鱼·可举报', short: '肥鱼', kind: 'alert' };
        if (parkedMs >= th.minMinutes * MINUTE_MS) return { text: '早举报·可举报', short: '早举报', kind: 'alert' };
      }
      const isFull = Boolean(car.factor > 0 &&
        ((car.settledMinutes ?? 0) >= CAP_MINUTES || (car.parkedAt && parkedMs >= CAP_MINUTES * MINUTE_MS)));
      if (isFull) return { text: '已满 8h', short: '满8h', kind: 'warn' };
      if (car.expiresAt && car.expiresAt > 0) {
        const leftText = formatTempRemaining(car.expiresAt, now);
        return { text: '⏳体验剩 ' + leftText, short: '⏳' + leftText, kind: 'temp' };
      }
      return null;
    };

    const stinkActiveInLot = slots.some(s =>
      s.car && s.car.playerId !== s.ownerId && s.car.model.id === 'sp06' && isStinkActive(s.car.parkedAt || 0, now)
    );
    const noiseActiveInLot = slots.some(s =>
      s.car && s.car.playerId !== s.ownerId && s.car.model.id === 'sp03' && isNoiseTaxActive(s.car.parkedAt || 0, now)
    );
    const weddingInLot = slots.some(s =>
      s.car && s.car.playerId !== s.ownerId && s.car.model.id === 'sp04'
    );
    const lotEnvKey = `${stinkActiveInLot ? 'S' : ''}${noiseActiveInLot ? 'N' : ''}${weddingInLot ? 'W' : ''}`;
    if (lotEnvKey !== this.appliedLotEnvKey) {
      this.appliedLotEnvKey = lotEnvKey;
      const parts: string[] = [];
      if (stinkActiveInLot) {
        parts.push(
          '<div class="lot-env-stink-edge"></div>' +
          '<i class="lot-stink-wisp w1"></i><i class="lot-stink-wisp w2"></i><i class="lot-stink-wisp w3"></i><i class="lot-stink-wisp w4"></i>' +
          '<i class="lot-stink-fly f1">🪰</i><i class="lot-stink-fly f2">🪰</i><i class="lot-stink-fly f3">🪰</i>'
        );
      }
      if (noiseActiveInLot) {
        parts.push(
          '<div class="lot-env-music-edge"></div>' +
          '<i class="lot-music-note n1">♪</i><i class="lot-music-note n2">♫</i><i class="lot-music-note n3">♪</i><i class="lot-music-note n4">♫</i>'
        );
      }
      if (weddingInLot) {
        parts.push(
          '<i class="lot-wedding-petal p1">🌸</i><i class="lot-wedding-petal p2">🌸</i><i class="lot-wedding-petal p3">🍬</i><i class="lot-wedding-petal p4">🌸</i>'
        );
      }
      this.lotEnv.innerHTML = parts.join('');
    }

    const occupied = slots.map(slot => {
      const [x, y] = this.layouts()[slot.index].bay;
      const car = slot.car;
      const cone = slot.cone;
      const isWelcomeCone = Boolean(cone && cone.mode === 'welcome');
      const isBlockCone = Boolean(cone && !isWelcomeCone);
      const tag = slotTag(slot);
      const isPublic = Boolean(slot.isPublic);
      const isDraining = Boolean(slot.isDraining);
      const isPrime = !isPublic && Boolean(slot.isPrime ?? slot.index === PRIME_SLOT_INDEX);
      const isHotspot = !isPublic && Boolean(slot.isHotspot);
      const number = String(slot.index + 1).padStart(2, '0');
      const primeLabel = isPublic
        ? ('🏛️' + PUBLIC_SLOT_MULTIPLIER + '×')
        : isPrime ? (isHotspot ? '🔥👑' + slotMultiplier(true, true).toFixed(2) + '×' : '👑' + PRIME_SLOT_MULTIPLIER + '×') : '';
      const isCdVacant = !car && !isBlockCone && !isDraining && lotCooldownSec > 0;
      const specialAttr = car && car.model.id && isSpecialModelId(car.model.id) ? ` data-special-car="${escapeMarkup(car.model.id)}"` : '';
      const title = isBlockCone && cone
        ? `施工锁定 · ${cone.message}`
        : car ? `${car.ownerNickname}的${car.model.name}`
          : isDraining ? '公共车位缩容撤场中，暂不可新停'
            : isCdVacant ? `驶离冷却中，剩 ${fmtCooldownSec(lotCooldownSec)}，整场暂不可新停`
              : isWelcomeCone && cone ? `迎宾招财位(+10%) · ${cone.message}`
                : isPublic ? `公共车位(${PUBLIC_SLOT_MULTIPLIER}× · 无贴条 · 公开举报)`
                  : (isPrime ? '1号黄金旺位(' + PRIME_SLOT_MULTIPLIER + '×)' : '空车位');
      return `<button type="button" class="parking-bay ${car ? 'occupied' : (isBlockCone || isDraining) ? 'locked' : 'vacant'}${isCdVacant ? ' cooldown' : ''}${isPrime ? ' prime-bay' : ''}${isPublic ? ' public-bay' : ''}${slot.index === 2 ? ' lower-bay' : ''}"
        style="--bay-x:${x}%;--bay-y:${y}%" data-scene-slot="${escapeMarkup(slot.id)}" data-slot-index="${slot.index}"${specialAttr}
        aria-label="${slot.index + 1}号位 · ${escapeMarkup(title)}">
        <span class="parking-bay-number">${isPublic ? '🏛️' : isPrime ? '👑' : ''}${number}</span>
        ${tag ? `<span class="bay-status is-${tag.kind}" aria-hidden="true">${tag.short}</span>` : (primeLabel && !isBlockCone ? `<span class="bay-status ${isPublic ? 'is-public' : 'is-prime'}" aria-hidden="true">${primeLabel}</span>` : '')}
        ${car ? vehicleImage(car.model, this.movements.has(slot.id) ? 'bay-car moving' : 'bay-car', true) +
          (car.model.id === 'sp05'
            ? `<div class="bay-special-fx is-sp05${this.movements.has(slot.id) ? ' moving' : ''}" aria-hidden="true"><span class="bay-stealth-scan"></span><i class="bay-stealth-dot d1"></i><i class="bay-stealth-dot d2"></i><i class="bay-stealth-dot d3"></i></div>`
            : '') +
          // 车主名牌：自家车位上的自家车不重复报名字，显示「我的车」
          `<span class="bay-owner" aria-hidden="true">${escapeMarkup(slot.ownerId === currentUserId && car.playerId === currentUserId ? '我的车' : car.ownerNickname)}</span>`
          : isBlockCone && cone ? `<span class="parking-bay-cone" aria-hidden="true">🚧</span><span class="bay-owner" aria-hidden="true">${escapeMarkup(cone.byUsername)}</span>`
            : isDraining ? `<span class="parking-bay-cone" aria-hidden="true">🚧</span><span class="bay-owner" aria-hidden="true">撤场中</span>`
              : isWelcomeCone && cone ? `<span class="parking-bay-cone" aria-hidden="true">🏮</span><span class="bay-owner" aria-hidden="true">迎宾 +10%</span>`
                : `<span class="parking-bay-empty" aria-hidden="true">${isPublic ? 'P' : isPrime ? '👑' : 'P'}</span>`}
      </button>`;
    }).join('');
    if (this.bays.innerHTML !== occupied) this.bays.innerHTML = occupied;
    this.details.innerHTML = slots.map(slot => {
      const car = slot.car;
      const cone = slot.cone;
      const isWelcomeCone = Boolean(cone && cone.mode === 'welcome');
      const isBlockCone = Boolean(cone && !isWelcomeCone);
      const isPublic = Boolean(slot.isPublic);
      const isDraining = Boolean(slot.isDraining);
      const isPrime = !isPublic && Boolean(slot.isPrime ?? slot.index === PRIME_SLOT_INDEX);
      const isHotspot = !isPublic && Boolean(slot.isHotspot);
      const subject = isBlockCone ? '🚧 施工锁定' : car ? escapeMarkup(car.model.name) : isDraining ? '🚧 即将撤场' : isWelcomeCone ? '🏮 迎宾招财位' : isPublic ? '🏛️ 公共车位' : (isPrime ? '👑 黄金旺位' : '空车位');
      const isCdVacant = !car && !isBlockCone && !isDraining && lotCooldownSec > 0;
      const info = isBlockCone && cone
        ? `${escapeMarkup(cone.byUsername)}：${escapeMarkup(cone.message)}`
        : car
          ? `${escapeMarkup(car.ownerNickname)} · ${car.factor ? '已赚 ' + car.accruedCoin.toLocaleString('zh-CN') : '自家车位'}`
          : isDraining
            ? '当前车位充足，本公共车场即将关闭，暂不接受新停入'
            : isCdVacant
              ? `驶离冷却中 · 剩 ${fmtCooldownSec(lotCooldownSec)} · 期间整场暂不可停入`
              : isWelcomeCone && cone
                ? `满 1h 安全离开 +10% 奖励 · ${escapeMarkup(cone.message)}`
                : isPublic
                  ? `收益 ${PUBLIC_SLOT_MULTIPLIER}× · 无车位主贴条 · 满 3h 公开可举报`
                  : (isPrime ? '收益 +' + Math.round((PRIME_SLOT_MULTIPLIER - 1) * 100) + '% · 抢手位' : '举报门槛 +1h · 雷达更晚曝光');
      const action = isBlockCone ? (slot.ownerId === currentUserId ? '拆反光锥' : '查看告示') : car ? '车辆详情' : isDraining ? '撤场中' : isCdVacant ? '冷却中' : isWelcomeCone ? (slot.ownerId === currentUserId ? '管理迎宾牌' : '去迎宾位停车') : '停车';
      const tempLeft = car && car.expiresAt && car.expiresAt > 0 ? formatTempRemaining(car.expiresAt, now) : '';
      if (!isMobileUi()) {
        // PC：沿用 main 的文字行详情（序号 + 状态徽标 + 名称 + 信息 + 动作）
        const tag = slotTag(slot);
        const slotBadge = isPublic
          ? `<span class="slot-tag is-public">🏛️公共 ${PUBLIC_SLOT_MULTIPLIER}×</span>`
          : isPrime
            ? `<span class="slot-tag is-prime">${isHotspot ? '🔥👑' + slotMultiplier(true, true).toFixed(2) + '×' : '👑旺位 ' + PRIME_SLOT_MULTIPLIER + '×'}</span>`
            : '<span class="slot-tag is-quiet">🌿低调位</span>';
        const tempTag = tempLeft && tag?.kind !== 'temp'
          ? ` <span class="slot-tag is-temp">⏳体验剩 ${escapeMarkup(tempLeft)}</span>`
          : '';
        return `<button type="button" class="parking-detail${isPrime ? ' is-prime-detail' : ''}" data-scene-slot="${escapeMarkup(slot.id)}">
        <span class="detail-index">${slot.index + 1}号位 ${slotBadge}${tag ? ` <span class="slot-tag is-${tag.kind}">${tag.text}</span>` : ''}${tempTag}</span>
        <span class="detail-name">${subject}</span><small>${info}</small>
        <span class="detail-action">${action} <span aria-hidden="true">↗</span></span>
      </button>`;
      }
      // 移动端：缩略图卡片式详情
      const art = car
        ? vehicleImage(car.model, 'detail-car-art', true)
        : `<span class="detail-art-mark" aria-hidden="true">${isBlockCone ? '🚧' : isCdVacant ? '⏳' : isWelcomeCone ? '🏮' : isPrime ? '👑' : 'P'}</span>`;
      const primeChip = isPrime
        ? `<i class="detail-prime">${isHotspot ? '🔥' : '👑'}${isHotspot ? slotMultiplier(true, true).toFixed(2) : PRIME_SLOT_MULTIPLIER}×</i>`
        : '';
      const mobileTempTag = tempLeft ? ` <span class="slot-tag is-temp">⏳剩${escapeMarkup(tempLeft)}</span>` : '';
      return `<button type="button" class="parking-detail${isPrime ? ' is-prime-detail' : ''}" data-scene-slot="${escapeMarkup(slot.id)}">
        <span class="detail-art" aria-hidden="true">${art}<i class="detail-no">${slot.index + 1}</i>${primeChip}</span>
        <span class="detail-body">
          <span class="detail-name"><b class="detail-subject">${subject}</b>${mobileTempTag}</span>
          <small>${info}</small>
        </span>
        <span class="detail-action">${action} <span aria-hidden="true">↗</span></span>
      </button>`;
    }).join('');
  }

  play(event: VehicleMovement): void {
    const gate = this.orient === 'portrait' ? gatePortrait : gateLandscape;
    const layout = this.layouts()[event.slotIndex];
    if (document.hidden || event.lotOwnerId !== this.ownerId || !layout || this.played.has(event.id) ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.played.add(event.id);
    if (this.played.size > 100) {
      const oldest = this.played.values().next().value;
      if (oldest) this.played.delete(oldest);
    }
    this.playSound(event.direction);

    const previous = this.movements.get(event.slotId);
    if (previous) {
      previous.animation.cancel();
      previous.sprite.remove();
    }
    const sprite = document.createElement('span');
    sprite.className = 'moving-car';
    sprite.dataset.direction = event.direction;
    const image = document.createElement('img');
    image.className = 'bay-car';
    image.src = event.model.image;
    image.alt = '';
    sprite.append(image);
    this.stage.append(sprite);
    const { keyframes, duration } = parkingMotion(layout, gate, event.direction);
    const animation = sprite.animate(keyframes, { duration, easing: 'ease-in-out', fill: 'both' });
    this.movements.set(event.slotId, { animation, sprite, direction: event.direction });
    this.toggleParkedCar(event.slotId, true);
    // 在车辆即将刹停入位的那一刻（结束前 180ms）同步触发技能特效，与刹车/甩尾动作无缝衔接
    let arrivalTimer: ReturnType<typeof setTimeout> | undefined;
    if (event.direction === 'in' && event.model.id && isSpecialModelId(event.model.id) && typeof window !== 'undefined') {
      const modelId = event.model.id;
      const slotIndex = event.slotIndex;
      const fireDelay = Math.max(0, duration - 180);
      arrivalTimer = setTimeout(() => {
        window.dispatchEvent(new CustomEvent('park:special-arrived', {
          detail: { modelId, slotIndex }
        }));
      }, fireDelay);
    }
    const clean = (finished = false) => {
      if (!finished && arrivalTimer !== undefined) clearTimeout(arrivalTimer);
      sprite.remove();
      if (this.movements.get(event.slotId)?.animation === animation) {
        this.movements.delete(event.slotId);
        this.toggleParkedCar(event.slotId, false);
      }
    };
    animation.onfinish = () => clean(true);
    animation.oncancel = () => clean(false);
  }

  // 动画音效：入库 = 倒车雷达滴滴，出库 = 引擎起步（浏览器需用户手势后才能出声，
  // 停车/取车均由点击触发，天然满足；失败静默不影响游戏）
  private soundCache = new Map<string, HTMLAudioElement>();

  private playSound(direction: 'in' | 'out'): void {
    if (this.muted) return;
    try {
      const key = direction === 'in' ? 'in' : 'out';
      let audio = this.soundCache.get(key);
      if (!audio) {
        audio = new Audio('/audio/park-' + key + '.wav');
        audio.volume = 0.5;
        audio.preload = 'auto';
        this.soundCache.set(key, audio);
      }
      audio.currentTime = 0;
      audio.play().catch(() => { /* 自动播放策略拦截时静默跳过 */ });
    } catch { /* 忽略音频异常 */ }
  }

  private toggleParkedCar(slotId: string, hidden: boolean): void {
    const sel = `[data-scene-slot="${CSS.escape(slotId)}"]`;
    this.bays.querySelector(`${sel} .bay-car`)?.classList.toggle('moving', hidden);
    this.bays.querySelector(`${sel} .bay-special-fx`)?.classList.toggle('moving', hidden);
  }
}
