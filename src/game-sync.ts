import type { CoreSnapshot, GameSnapshot } from './game-api.js';
import type { CarModel } from './garage.js';
import type { MovementEvent } from './shared/movement.js';

export type GameEvent =
  | MovementEvent<CarModel>
  | { type: 'income' | 'adjust'; amount: number }
  | { type: 'gift'; name: string; count: number; expiresAt: number }
  | { type: 'renew'; name: string; count: number; expiresAt: number }
  | { type: 'car-expired'; modelName: string; income: number }
  | { type: 'ticketed'; by: string; reason?: string; modelName?: string; fine?: number; income?: number; nightRelocated?: boolean; message?: string }
  | { type: 'report-reward'; list: { username?: string; nickname?: string; rank: number; reports: number; reward: number }[] }
  | { type: 'refresh' | 'feed' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseEvent(raw: string): GameEvent | null {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!isRecord(data) || typeof data.type !== 'string') return null;

  switch (data.type) {
    case 'movement': {
      const model = data.model;
      if ((data.direction === 'in' || data.direction === 'out') && typeof data.slotIndex === 'number' &&
          [data.id, data.slotId, data.lotOwnerId, data.parkingId, data.carId, data.carOwnerId, data.by, data.reason]
            .every(value => typeof value === 'string') &&
          isRecord(model) && typeof model.name === 'string' && typeof model.image === 'string' &&
          typeof model.multiplier === 'number') {
        return data as unknown as MovementEvent<CarModel>;
      }
      break;
    }
    case 'income':
    case 'adjust':
      if (typeof data.amount === 'number') return { type: data.type, amount: data.amount };
      break;
    case 'gift':
      if (typeof data.name === 'string' && typeof data.count === 'number') {
        const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : 0;
        return { type: 'gift', name: data.name, count: data.count, expiresAt };
      }
      break;
    case 'renew':
      if (typeof data.name === 'string' && typeof data.count === 'number' && typeof data.expiresAt === 'number') {
        return { type: 'renew', name: data.name, count: data.count, expiresAt: data.expiresAt };
      }
      break;
    case 'car-expired':
      if (typeof data.modelName === 'string' && typeof data.income === 'number') {
        return { type: 'car-expired', modelName: data.modelName, income: data.income };
      }
      break;
    case 'ticketed':
      if (typeof data.by === 'string') {
        return {
          type: 'ticketed', by: data.by,
          reason: typeof data.reason === 'string' ? data.reason : undefined,
          modelName: typeof data.modelName === 'string' ? data.modelName : undefined,
          fine: typeof data.fine === 'number' ? data.fine : undefined,
          income: typeof data.income === 'number' ? data.income : undefined,
          nightRelocated: typeof data.nightRelocated === 'boolean' ? data.nightRelocated : undefined,
          message: typeof data.message === 'string' ? data.message : undefined
        };
      }
      break;
    case 'report-reward':
      if (Array.isArray(data.list)) {
        const list = data.list.flatMap((row: unknown) => {
          if (!isRecord(row) || typeof row.rank !== 'number' || typeof row.reports !== 'number' ||
              typeof row.reward !== 'number') return [];
          return [{
            username: typeof row.username === 'string' ? row.username : undefined,
            nickname: typeof row.nickname === 'string' ? row.nickname : undefined,
            rank: row.rank, reports: row.reports, reward: row.reward
          }];
        });
        return { type: 'report-reward', list };
      }
      break;
    case 'refresh':
    case 'feed':
      return { type: data.type };
  }
  return { type: 'refresh' };
}

interface SyncOptions {
  getToken: () => string;
  isVisible: () => boolean;
  readCore: () => Promise<CoreSnapshot>;
  readAll: () => Promise<GameSnapshot>;
  onCore: (snapshot: CoreSnapshot) => void;
  onFull: (snapshot: GameSnapshot) => void;
  onEvent: (event: GameEvent) => void;
  onError: (error: unknown) => void;
}

export function createGameSync(options: SyncOptions) {
  let stream: EventSource | undefined;
  let lastActivity = 0;
  let lastLoadAt = 0;
  let lotRevision = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let reloadRequested = false;

  function scheduleRefresh(immediate = false) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { void load(true); }, immediate ? 0 : 100);
  }

  function load(full: boolean): Promise<void> {
    const token = options.getToken();
    if (!token) return Promise.resolve();
    if (pending) {
      if (full) reloadRequested = true;
      return pending;
    }

    const revision = lotRevision;
    const isCurrent = () => pending === job && token === options.getToken();
    const canApply = () => {
      if (!isCurrent()) return false;
      if (revision !== lotRevision) {
        reloadRequested = true;
        return false;
      }
      return true;
    };
    const read = full ? options.readAll().then(snapshot => {
      if (!canApply()) return;
      lastLoadAt = Date.now();
      options.onFull(snapshot);
    }) : options.readCore().then(snapshot => {
      if (canApply()) options.onCore(snapshot);
    });
    const job = read.catch((error: unknown) => {
      if (full && isCurrent()) options.onError(error);
    }).finally(() => {
      if (pending !== job) return;
      pending = undefined;
      if (reloadRequested) {
        reloadRequested = false;
        scheduleRefresh();
      }
    });
    pending = job;
    return job;
  }

  function connect() {
    stream?.close();
    stream = undefined;
    const token = options.getToken();
    if (!token) return;
    lastActivity = Date.now();
    const source = new EventSource('/api/events?token=' + encodeURIComponent(token));
    stream = source;
    const isCurrent = () => stream === source && token === options.getToken();
    source.onopen = () => {
      if (!isCurrent()) return;
      lastActivity = Date.now();
      // 刚完成首屏加载（<5s）时不再重复拉全量，仅断线重连后补拉校准
      if (!lastLoadAt || Date.now() - lastLoadAt > 5000) scheduleRefresh();
    };
    source.addEventListener('ping', () => {
      if (isCurrent()) lastActivity = Date.now();
    });
    source.onmessage = event => {
      if (!isCurrent()) return;
      lastActivity = Date.now();
      const update = parseEvent(event.data);
      if (update) options.onEvent(update);
    };
  }

  function start() {
    connect();
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (options.isVisible()) void load(false);
    }, 45000);
  }

  function resume() {
    if (!options.getToken() || !options.isVisible()) return;
    if (!stream || stream.readyState === EventSource.CLOSED || Date.now() - lastActivity > 35000) connect();
    scheduleRefresh(true);
  }

  function stop() {
    stream?.close();
    stream = undefined;
    clearTimeout(refreshTimer);
    clearInterval(pollTimer);
    pending = undefined;
    reloadRequested = false;
    lastLoadAt = 0;
    lotRevision++;
  }

  return {
    start, stop, resume, scheduleRefresh,
    loadAll: () => load(true),
    invalidateLots: () => { lotRevision++; },
    get lastLoadAt() { return lastLoadAt; },
    get lotRevision() { return lotRevision; }
  };
}
