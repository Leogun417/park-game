export interface VehicleModel {
  name: string;
  image: string;
}

export interface SceneSlot {
  id: string;
  index: number;
  ownerId: string;
  ownerNickname: string;
  car: {
    id: string;
    playerId: string;
    ownerNickname: string;
    model: VehicleModel;
    accruedCoin: number;
    factor: number;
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

// 横版车位布局：上排 2 个，下排 1 个（适配横向车辆贴图，车头朝右下）
const slotLayouts = [
  { x: 35, y: 44 },
  { x: 65, y: 44 },
  { x: 50, y: 63 },
];
const roadY = 76;
const gateX = 107;
const parkedHeading = 0;

export function escapeMarkup(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

export function vehicleImage(model: VehicleModel, className: string, decorative = false): string {
  return `<img class="${escapeMarkup(className)}" src="${escapeMarkup(model.image)}" alt="${decorative ? '' : escapeMarkup(model.name)}" loading="lazy" decoding="async">`;
}

export class ParkingScene {
  private ownerId = '';
  private readonly stage: HTMLElement;
  private readonly bays: HTMLElement;
  private readonly details: HTMLElement;
  private readonly movements = new Map<string, { animation: Animation; sprite: HTMLImageElement }>();
  private readonly played = new Set<string>();

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <div class="parking-stage" aria-label="停车场地图">
        <img class="parking-background" src="/art/courtyard.webp" alt="" loading="lazy" decoding="async">
        <div class="parking-bays"></div>
        <span class="parking-gate" aria-hidden="true">出入口</span>
      </div>
      <div class="parking-details"></div>`;
    this.stage = root.querySelector<HTMLElement>('.parking-stage')!;
    this.stage.style.setProperty('--parked-heading', parkedHeading + 'deg');
    this.bays = root.querySelector<HTMLElement>('.parking-bays')!;
    this.details = root.querySelector<HTMLElement>('.parking-details')!;
  }

  show(ownerId: string, slots: SceneSlot[]): void {
    if (this.ownerId !== ownerId) {
      for (const { animation, sprite } of this.movements.values()) {
        animation.cancel();
        sprite.remove();
      }
      this.movements.clear();
      this.ownerId = ownerId;
    }

    const occupied = slots.map(slot => {
      const layout = slotLayouts[slot.index];
      const x = layout.x, y = layout.y;
      const car = slot.car;
      const number = String(slot.index + 1).padStart(2, '0');
      const title = car ? `${car.ownerNickname}的${car.model.name}` : '空车位';
      return `<button type="button" class="parking-bay ${car ? 'occupied' : 'vacant'}"
        style="--bay-x:${x}%;--bay-y:${y}%" data-scene-slot="${escapeMarkup(slot.id)}"
        aria-label="${slot.index + 1}号位 · ${escapeMarkup(title)}">
        <span class="parking-bay-number">${number}</span>
        ${car ? vehicleImage(car.model, this.movements.has(slot.id) ? 'bay-car moving' : 'bay-car', true)
          : '<span class="parking-bay-empty" aria-hidden="true">P</span>'}
      </button>`;
    }).join('');
    if (this.bays.innerHTML !== occupied) this.bays.innerHTML = occupied;
    this.details.innerHTML = slots.map(slot => {
      const car = slot.car;
      const subject = car ? escapeMarkup(car.model.name) : '空车位';
      const info = car
        ? `${escapeMarkup(car.ownerNickname)} · ${car.factor ? '已赚 ' + car.accruedCoin.toLocaleString('zh-CN') : '自家车位'}`
        : '可停车';
      const action = car ? '车辆详情' : '停车';
      return `<button type="button" class="parking-detail" data-scene-slot="${escapeMarkup(slot.id)}">
        <span class="detail-index">${slot.index + 1}号位</span>
        <span class="detail-name">${subject}</span><small>${info}</small>
        <span class="detail-action">${action} <span aria-hidden="true">↗</span></span>
      </button>`;
    }).join('');
  }

  play(event: VehicleMovement): void {
    const layout = slotLayouts[event.slotIndex];
    const x = layout.x, bayY = layout.y;
    if (event.lotOwnerId !== this.ownerId || x === undefined || this.played.has(event.id) ||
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
    const sprite = document.createElement('img');
    sprite.className = 'moving-car';
    sprite.dataset.direction = event.direction;
    sprite.src = event.model.image;
    sprite.alt = '';
    this.stage.append(sprite);
    // 车辆贴图车头始终朝右：全程纯平移，无旋转无变形
    // 入库：车从右侧出入口沿车位所在高度平移倒车进入；出库：直接平移开走
    const driveTime = Math.round((gateX - x) * 12);
    const duration = driveTime;
    const point = (left: number, top: number, angle: number, elapsed: number, easing = 'linear'): Keyframe =>
      ({ left: left + '%', top: top + '%', transform: `translate(-50%, -50%) rotate(${angle}deg)`,
        offset: elapsed / duration, easing });
    const motion = event.direction === 'in'
      ? [
          point(gateX, bayY, 0, 0, 'ease-out'),
          point(x, bayY, 0, duration)
        ]
      : [
          point(x, bayY, 0, 0, 'ease-in'),
          point(gateX, bayY, 0, duration)
        ];
    const animation = sprite.animate(motion, { duration, fill: 'both' });
    this.movements.set(event.slotId, { animation, sprite });
    this.toggleParkedCar(event.slotId, true);
    const clean = () => {
      sprite.remove();
      if (this.movements.get(event.slotId)?.animation === animation) {
        this.movements.delete(event.slotId);
        this.toggleParkedCar(event.slotId, false);
      }
    };
    animation.onfinish = clean;
    animation.oncancel = clean;
  }

  // 动画音效：入库 = 倒车雷达滴滴，出库 = 引擎起步（浏览器需用户手势后才能出声，
  // 停车/取车均由点击触发，天然满足；失败静默不影响游戏）
  private soundCache = new Map<string, HTMLAudioElement>();

  private playSound(direction: 'in' | 'out'): void {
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
    this.bays.querySelector(`[data-scene-slot="${CSS.escape(slotId)}"] .bay-car`)
      ?.classList.toggle('moving', hidden);
  }
}
