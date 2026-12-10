function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
function parseEvent(raw) {
    let data;
    try {
        data = JSON.parse(raw);
    }
    catch {
        return null;
    }
    if (!isRecord(data) || typeof data.type !== 'string')
        return null;
    switch (data.type) {
        case 'movement': {
            const model = data.model;
            if ((data.direction === 'in' || data.direction === 'out') && typeof data.slotIndex === 'number' &&
                [data.id, data.slotId, data.lotOwnerId, data.carId, data.carOwnerId, data.by, data.reason]
                    .every(value => typeof value === 'string') &&
                isRecord(model) && typeof model.name === 'string' && typeof model.image === 'string' &&
                typeof model.multiplier === 'number') {
                return data;
            }
            break;
        }
        case 'income':
        case 'adjust':
            if (typeof data.amount === 'number')
                return { type: data.type, amount: data.amount };
            break;
        case 'gift':
            if (typeof data.name === 'string' && typeof data.count === 'number') {
                const durationHours = typeof data.durationHours === 'number' ? data.durationHours : 0;
                return { type: 'gift', name: data.name, count: data.count, durationHours };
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
                    message: typeof data.message === 'string' ? data.message : undefined
                };
            }
            break;
        case 'report-reward':
            if (Array.isArray(data.list)) {
                const list = data.list.flatMap((row) => {
                    if (!isRecord(row) || typeof row.rank !== 'number' || typeof row.reports !== 'number' ||
                        typeof row.reward !== 'number')
                        return [];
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
export function createGameSync(options) {
    let stream;
    let lastActivity = 0;
    let lastLoadAt = 0;
    let lotRevision = 0;
    let pollTimer;
    let refreshTimer;
    let pending;
    let reloadRequested = false;
    function scheduleRefresh(immediate = false) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { void load(true); }, immediate ? 0 : 100);
    }
    function load(full) {
        const token = options.getToken();
        if (!token)
            return Promise.resolve();
        if (pending) {
            if (full)
                reloadRequested = true;
            return pending;
        }
        const revision = lotRevision;
        const isCurrent = () => pending === job && token === options.getToken();
        const canApply = () => {
            if (!isCurrent())
                return false;
            if (revision !== lotRevision) {
                reloadRequested = true;
                return false;
            }
            return true;
        };
        const read = full ? options.readAll().then(snapshot => {
            if (!canApply())
                return;
            lastLoadAt = Date.now();
            options.onFull(snapshot);
        }) : options.readCore().then(snapshot => {
            if (canApply())
                options.onCore(snapshot);
        });
        const job = read.catch((error) => {
            if (full && isCurrent())
                options.onError(error);
        }).finally(() => {
            if (pending !== job)
                return;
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
        if (!token)
            return;
        lastActivity = Date.now();
        const source = new EventSource('/api/events?token=' + encodeURIComponent(token));
        stream = source;
        const isCurrent = () => stream === source && token === options.getToken();
        source.onopen = () => {
            if (!isCurrent())
                return;
            lastActivity = Date.now();
            scheduleRefresh();
        };
        source.addEventListener('ping', () => {
            if (isCurrent())
                lastActivity = Date.now();
        });
        source.onmessage = event => {
            if (!isCurrent())
                return;
            lastActivity = Date.now();
            const update = parseEvent(event.data);
            if (update)
                options.onEvent(update);
        };
    }
    function start() {
        connect();
        clearInterval(pollTimer);
        pollTimer = setInterval(() => {
            if (options.isVisible())
                void load(false);
        }, 45000);
    }
    function resume() {
        if (!options.getToken() || !options.isVisible())
            return;
        if (!stream || stream.readyState === EventSource.CLOSED || Date.now() - lastActivity > 35000)
            connect();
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
