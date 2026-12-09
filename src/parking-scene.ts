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

const slotPositions = [29, 50, 71];
const parkingY = 49;
const roadY = 76;
const gateX = 107;
const parkedHeading = -180;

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
        <span class="parking-gate" aria-hidden="true">← 入口</span>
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
      const x = slotPositions[slot.index];
      const car = slot.car;
      const number = String(slot.index + 1).padStart(2, '0');
      const title = car ? `${car.ownerNickname}的${car.model.name}` : '空车位';
      return `<button type="button" class="parking-bay ${car ? 'occupied' : 'vacant'}"
        style="--bay-x:${x}%" data-scene-slot="${escapeMarkup(slot.id)}"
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
    const x = slotPositions[event.slotIndex];
    if (event.lotOwnerId !== this.ownerId || x === undefined || this.played.has(event.id) ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.played.add(event.id);
    if (this.played.size > 100) {
      const oldest = this.played.values().next().value;
      if (oldest) this.played.delete(oldest);
    }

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
    const approachX = x - 8;
    const exitX = x + 12;
    const driveTime = event.direction === 'in' ? (gateX - approachX) * 11 : (gateX - exitX) * 11;
    const duration = driveTime + (event.direction === 'in' ? 890 : 640);
    const point = (left: number, top: number, angle: number, elapsed: number, easing = 'linear'): Keyframe =>
      ({ left: left + '%', top: top + '%', transform: `translate(-50%, -50%) rotate(${angle}deg)`,
        offset: elapsed / duration, easing });
    const motion = event.direction === 'in'
      ? [
          point(gateX, roadY, -90, 0, 'ease-out'),
          point(approachX, roadY, -90, driveTime),
          point(approachX, roadY, -90, driveTime + 130, 'ease-in'),
          point(x - 4, roadY - 2, -125, driveTime + 330),
          point(x, roadY - 9, parkedHeading, driveTime + 570, 'ease-out'),
          point(x, parkingY, parkedHeading, duration)
        ]
      : [
          point(x, parkingY, parkedHeading, 0, 'ease-in'),
          point(x, roadY - 11, parkedHeading, 250),
          point(x + 4, roadY - 4, -220, 450),
          point(exitX, roadY, -270, 640),
          point(gateX, roadY, -270, duration)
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

  private toggleParkedCar(slotId: string, hidden: boolean): void {
    this.bays.querySelector(`[data-scene-slot="${CSS.escape(slotId)}"] .bay-car`)
      ?.classList.toggle('moving', hidden);
  }
}
