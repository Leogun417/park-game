import type { GameCar, GameSlot, createGameApi } from './game-api.js';
import type { createGameSync } from './game-sync.js';
import type { CarModel } from './garage.js';
import type { ParkingScene } from './parking-scene.js';
import type { UiState } from './ui-state.js';

export interface FriendLot {
  id: string;
  name: string;
  parkName: string;
  displayParkName: string;
  /** 车位主图鉴进度（拜访名牌展示）：称号、已解锁车型数与当前图鉴总数 */
  pokedexTitle: string;
  pokedexCount: number;
  pokedexTotal: number;
  initial: string;
  spots: GameSlot[];
  available: number;
  primeVacant: boolean;
  myParked: number;
  reportable: number;
  isPublic: boolean;
  isDraining: boolean;
  isHotspot: boolean;
  isTopRival: boolean;
  isRevenge: boolean;
  isReportedMe: boolean;
}

export interface UiServices {
  state: UiState;
  api: ReturnType<typeof createGameApi>['request'];
  sync: ReturnType<typeof createGameSync>;
  parkingScene: ParkingScene;
  fmt(time: number): string;
  isCarFull(car: Pick<GameCar, 'factor' | 'parkedAt' | 'settledMinutes'>): boolean;
  isActiveOther(playerId: string | null): boolean;
  modelStyleBadge(model: CarModel): string;
  nickAction(id: string | null, name: string | null, label?: string): string;
  toast(message: string, warn?: boolean, duration?: number): void;
  openModal(title: string, content: string, opts?: { wide?: boolean }): void;
  closeModal(): void;
  loadAll(): Promise<void>;
  scheduleRefresh(immediate?: boolean): void;
  switchTab(tab: string): void;
  setAuthTab(tab: string): void;
  authMsg(message: string): void;

  updateHeader(): void;
  syncMuteUi(): void;
  renderSettings(): void;
  checkAnnouncementAndBriefing(): Promise<void>;
}
