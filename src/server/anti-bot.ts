import type { GameDatabase, GameServices, PlayerRow, Request, Response } from './service-types';

declare const process: { env: Record<string, string | undefined> };
declare const Buffer: { from(s: string, enc?: string): Uint8Array };

interface CryptoLike {
  randomBytes(size: number): { toString(enc: string): string };
  createHmac(alg: string, key: string): { update(data: string): { digest(enc: string): string } };
  timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

type StreamEntry = { playerId: string };
type ReqLike = Request & { headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } };

const NONCE_BUCKET_MS = 180 * 1000; // 3-minute bucket, tolerating current + prev + next
const RISK_HALF_LIFE_MS = 6 * 3600 * 1000; // risk score halves every 6 hours
const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const SECURITY_EVENTS_MAX_ROWS = 3000;
const MAX_SESSIONS_PER_USER = 3;

const SCRIPT_UA_RE = /^(?:$|python|curl|wget|node|undici|axios|go-http-client|httpie|scrapy|postman|insomnia|java\/|okhttp|libwww|aiohttp|httpx)/i;
const HEADLESS_UA_RE = /HeadlessChrome|Playwright|Puppeteer|PhantomJS|Selenium/i;

export type RiskTier = 'NORMAL' | 'OBSERVE' | 'THROTTLE' | 'CHALLENGE';

export interface ActiveChallenge {
  id: string;
  question: string;
  answer: number;
  expiresAt: number;
  createdAt: number;
}

interface PlayerRiskState {
  score: number;
  updatedAt: number;
  lastIp: string;
  lastUa: string;
  lastWriteAt: number;
  firstWriteInSpanAt: number;
  writesInSpan: number;
  writeHistory: { ts: number; path: string }[];
  readHistory: { ts: number; path: string }[];
  activeHours: Map<number, number>; // hourBucket -> count
  fastEvictReparks: number[];
  fastDispatchClaims: number[];
  signalCooldowns: Map<string, number>;
  recentSignals: { type: string; at: number; delta: number }[];
  challenge: ActiveChallenge | null;
}

interface AntiBotDeps {
  db: GameDatabase;
  crypto: GameServices['crypto'] & Partial<CryptoLike>;
  uid: (prefix: string) => string;
  streams: Map<Response, StreamEntry>;
}

export interface AntiBotGuardResult {
  allowed: boolean;
  status?: number;
  error?: string;
  code?: string;
  retryAfterSec?: number;
  challenge?: { id: string; question: string; expiresAt: number };
}

export function createAntiBot({ db, crypto, uid, streams }: AntiBotDeps) {
  // Persistent HMAC secret for action nonces so active users survive server restarts
  let nonceSecret = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'security:nonceSecret'")?.value || '';
  if (!nonceSecret) {
    nonceSecret = crypto.randomBytes(32).toString('hex');
    try {
      db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('security:nonceSecret', ?)", nonceSecret);
    } catch { /* ignore in read-only edge cases */ }
  }

  const rateWindows = new Map<string, number[]>();
  const riskStates = new Map<string, PlayerRiskState>();
  let eventWriteCounter = 0;

  function isEnforcedForRequest(req: Request): boolean {
    const flag = process.env.ANTI_BOT_ENFORCE;
    if (flag === '0') return false;
    if (flag === '1') return true;
    // Real HTTP requests always have req.socket; vm unit-test mocks without socket skip enforcement unless opted in.
    return Boolean((req as unknown as { socket?: unknown }).socket);
  }

  function isNonceEnforced(req: Request): boolean {
    if (!isEnforcedForRequest(req)) return false;
    return process.env.ANTI_BOT_DISABLE_NONCE !== '1';
  }

  function getClientIp(req: Request): string {
    const r = req as ReqLike;
    const headers = r.headers || {};
    const xff = headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim().slice(0, 64);
    }
    const realIp = headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim().slice(0, 64);
    }
    return String(r.socket?.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 64);
  }

  function getUserAgent(req: Request): string {
    const ua = (req as ReqLike).headers?.['user-agent'];
    return typeof ua === 'string' ? ua.slice(0, 200) : '';
  }

  function hmacHex(data: string): string {
    if (typeof crypto.createHmac === 'function') {
      return crypto.createHmac('sha256', nonceSecret).update(data).digest('hex').slice(0, 24);
    }
    return crypto.createHash('sha256').update(nonceSecret + ':' + data).digest('hex').slice(0, 24);
  }

  function issueNonce(token: string, now = Date.now()): string {
    const bucket = Math.floor(now / NONCE_BUCKET_MS);
    const sig = hmacHex(`${token}:${bucket}`);
    return `${bucket}.${sig}`;
  }

  function verifyNonce(token: string, provided: string | undefined, now = Date.now()): boolean {
    if (!provided || typeof provided !== 'string') return false;
    const dot = provided.indexOf('.');
    if (dot <= 0) return false;
    const bucket = Number(provided.slice(0, dot));
    const sig = provided.slice(dot + 1);
    if (!Number.isSafeInteger(bucket) || sig.length !== 24) return false;
    const currentBucket = Math.floor(now / NONCE_BUCKET_MS);
    if (Math.abs(currentBucket - bucket) > 1) return false;
    const expected = hmacHex(`${token}:${bucket}`);
    if (typeof crypto.timingSafeEqual === 'function') {
      const a = Buffer.from(sig, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    return sig === expected;
  }

  function checkRateWindow(key: string, limit: number, windowMs: number, now: number): { ok: boolean; retryAfterSec: number } {
    let arr = rateWindows.get(key);
    if (!arr) {
      arr = [];
      rateWindows.set(key, arr);
    }
    const cutoff = now - windowMs;
    while (arr.length && arr[0] <= cutoff) arr.shift();
    if (arr.length >= limit) {
      const retryMs = Math.max(1000, arr[0] + windowMs - now);
      return { ok: false, retryAfterSec: Math.ceil(retryMs / 1000) };
    }
    arr.push(now);
    if (rateWindows.size > 2000) {
      for (const [k, v] of rateWindows) {
        if (!v.length || v[v.length - 1] < now - 3600 * 1000) rateWindows.delete(k);
      }
    }
    return { ok: true, retryAfterSec: 0 };
  }

  function getOrCreateRisk(playerId: string, now: number): PlayerRiskState {
    let st = riskStates.get(playerId);
    if (!st) {
      st = {
        score: 0,
        updatedAt: now,
        lastIp: '',
        lastUa: '',
        lastWriteAt: 0,
        firstWriteInSpanAt: 0,
        writesInSpan: 0,
        writeHistory: [],
        readHistory: [],
        activeHours: new Map(),
        fastEvictReparks: [],
        fastDispatchClaims: [],
        signalCooldowns: new Map(),
        recentSignals: [],
        challenge: null
      };
      riskStates.set(playerId, st);
    } else if (st.score > 0 && now > st.updatedAt) {
      const elapsed = now - st.updatedAt;
      const factor = Math.pow(0.5, elapsed / RISK_HALF_LIFE_MS);
      st.score = Math.round(st.score * factor * 100) / 100;
      if (st.score < 0.5) st.score = 0;
      st.updatedAt = now;
    }
    return st;
  }

  function tierOf(score: number): RiskTier {
    if (score >= 90) return 'CHALLENGE';
    if (score >= 60) return 'THROTTLE';
    if (score >= 30) return 'OBSERVE';
    return 'NORMAL';
  }

  function logSecurityEvent(
    playerId: string | null,
    eventType: string,
    riskDelta: number,
    req: Request | null,
    pathname: string,
    detail: Record<string, unknown>,
    now = Date.now()
  ) {
    try {
      db.run(
        `INSERT INTO security_events (id, playerId, eventType, riskDelta, ip, userAgent, path, detailJson, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid('sec'),
        playerId,
        eventType,
        Math.round(riskDelta),
        req ? getClientIp(req) : '',
        req ? getUserAgent(req) : '',
        pathname.slice(0, 120),
        JSON.stringify(detail || {}).slice(0, 500),
        now
      );
      eventWriteCounter++;
      if (eventWriteCounter % 100 === 0) {
        db.run(
          `DELETE FROM security_events WHERE id NOT IN (
             SELECT id FROM security_events ORDER BY createdAt DESC LIMIT ?
           )`,
          SECURITY_EVENTS_MAX_ROWS
        );
      }
    } catch { /* never break gameplay on audit write failure */ }
  }

  function addRisk(
    playerId: string,
    eventType: string,
    delta: number,
    cooldownMs: number,
    req: Request | null,
    pathname: string,
    detail: Record<string, unknown>,
    now: number
  ) {
    const st = getOrCreateRisk(playerId, now);
    const lastCd = st.signalCooldowns.get(eventType) || 0;
    if (cooldownMs > 0 && now - lastCd < cooldownMs) return;
    st.signalCooldowns.set(eventType, now);
    st.score = Math.min(200, Math.round((st.score + delta) * 100) / 100);
    st.updatedAt = now;
    st.recentSignals.push({ type: eventType, at: now, delta });
    if (st.recentSignals.length > 20) st.recentSignals.shift();
    logSecurityEvent(playerId, eventType, delta, req, pathname, detail, now);
  }

  function hasActiveSse(playerId: string): boolean {
    for (const client of streams.values()) {
      if (client.playerId === playerId) return true;
    }
    return false;
  }

  function isSameOriginValid(req: Request): boolean {
    const headers = (req as ReqLike).headers || {};
    const origin = typeof headers.origin === 'string' ? headers.origin : '';
    const host = typeof headers.host === 'string' ? headers.host : '';
    if (!origin || !host) return true;
    try {
      const parsed = new URL(origin);
      return parsed.host.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  }

  function checkAuthRateLimit(req: Request, pathname: string, now = Date.now()): AntiBotGuardResult {
    if (!isEnforcedForRequest(req)) return { allowed: true };
    const ip = getClientIp(req) || 'unknown';
    const isRegister = pathname === '/api/auth/register';
    const isAdmin = pathname === '/api/admin/login';
    const limit = isRegister ? 5 : isAdmin ? 10 : 15;
    const windowMs = isRegister ? 10 * 60 * 1000 : 5 * 60 * 1000;
    const r = checkRateWindow(`auth:${pathname}:${ip}`, limit, windowMs, now);
    if (!r.ok) {
      logSecurityEvent(null, 'AUTH_RATE_LIMIT', 0, req, pathname, { ip, limit }, now);
      return {
        allowed: false,
        status: 429,
        retryAfterSec: r.retryAfterSec,
        error: `操作过于频繁，请 ${r.retryAfterSec} 秒后再试`
      };
    }
    return { allowed: true };
  }

  function createChallengeFor(st: PlayerRiskState, now: number): ActiveChallenge {
    if (st.challenge && st.challenge.expiresAt > now + 15000) return st.challenge;
    const a = 11 + Math.floor(Math.random() * 29); // 11..39
    const b = 3 + Math.floor(Math.random() * 17);  // 3..19
    const isAdd = Math.random() < 0.65;
    const question = isAdd ? `${a} + ${b} = ?` : `${a + b} - ${b} = ?`;
    const answer = isAdd ? a + b : a;
    st.challenge = {
      id: uid('chl'),
      question,
      answer,
      createdAt: now,
      expiresAt: now + CHALLENGE_TTL_MS
    };
    return st.challenge;
  }

  function verifyChallenge(playerId: string, challengeId: string, rawAnswer: unknown, req: Request, now = Date.now()): { ok: boolean; error?: string; score?: number } {
    const st = getOrCreateRisk(playerId, now);
    const ch = st.challenge;
    if (!ch || ch.expiresAt <= now) {
      st.challenge = null;
      return { ok: false, error: '验证码已过期，请重新触发验证' };
    }
    if (ch.id !== challengeId) {
      return { ok: false, error: '验证码不匹配，请重试' };
    }
    const num = Number(String(rawAnswer ?? '').trim());
    if (!Number.isFinite(num) || num !== ch.answer) {
      logSecurityEvent(playerId, 'CHALLENGE_FAILED', 5, req, '/api/security/verify', { challengeId }, now);
      return { ok: false, error: '答案不正确，请重新计算' };
    }
    st.challenge = null;
    st.score = Math.min(45, Math.round((st.score * 0.5) * 100) / 100);
    st.updatedAt = now;
    logSecurityEvent(playerId, 'CHALLENGE_PASSED', -45, req, '/api/security/verify', { newScore: st.score }, now);
    return { ok: true, score: st.score };
  }

  function checkLowVarianceBurst(history: { ts: number; path: string }[], targetPath: string): { hit: boolean; meanMs: number; cv: number } {
    const same = history.filter(h => h.path === targetPath);
    if (same.length < 5) return { hit: false, meanMs: 0, cv: 1 };
    const tail = same.slice(-6);
    const deltas: number[] = [];
    for (let i = 1; i < tail.length; i++) {
      const dt = tail[i].ts - tail[i - 1].ts;
      if (dt < 100 || dt > 4000) return { hit: false, meanMs: 0, cv: 1 };
      deltas.push(dt);
    }
    if (deltas.length < 4) return { hit: false, meanMs: 0, cv: 1 };
    const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    const std = Math.sqrt(deltas.reduce((a, b) => a + (b - mean) * (b - mean), 0) / deltas.length);
    const cv = mean > 0 ? std / mean : 1;
    return { hit: cv < 0.06, meanMs: Math.round(mean), cv: Math.round(cv * 1000) / 1000 };
  }

  function checkPeriodicCadence(history: { ts: number; path: string }[], exclude45sHeartbeat: boolean): { hit: boolean; meanSec: number; cv: number } {
    if (history.length < 9) return { hit: false, meanSec: 0, cv: 1 };
    const tail = history.slice(-9);
    const deltas: number[] = [];
    for (let i = 1; i < tail.length; i++) {
      const dt = tail[i].ts - tail[i - 1].ts;
      if (dt < 10000 || dt > 600000) return { hit: false, meanSec: 0, cv: 1 };
      deltas.push(dt);
    }
    const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    // Ignore standard frontend 45s auto-refresh heartbeat when checking read cadence
    if (exclude45sHeartbeat && mean >= 43000 && mean <= 47500) return { hit: false, meanSec: 0, cv: 1 };
    const std = Math.sqrt(deltas.reduce((a, b) => a + (b - mean) * (b - mean), 0) / deltas.length);
    const cv = mean > 0 ? std / mean : 1;
    return { hit: cv < 0.03, meanSec: Math.round(mean / 100) / 10, cv: Math.round(cv * 1000) / 1000 };
  }

  function guardPlayerRequest(req: Request, pathname: string, method: string, player: PlayerRow, token: string, now = Date.now()): AntiBotGuardResult {
    if (!isEnforcedForRequest(req)) return { allowed: true };

    const st = getOrCreateRisk(player.id, now);
    const ip = getClientIp(req);
    const ua = getUserAgent(req);
    st.lastIp = ip;
    st.lastUa = ua;

    // 1. Detect script / headless User-Agent on any authenticated API call
    if (SCRIPT_UA_RE.test(ua) || HEADLESS_UA_RE.test(ua)) {
      addRisk(player.id, 'SCRIPT_UA', 25, 30 * 60 * 1000, req, pathname, { ua: ua || '(empty)' }, now);
    }

    // 2. Read polling rate limit + periodic cadence check
    if (method === 'GET') {
      if (['/api/bootstrap', '/api/slots', '/api/feed', '/api/cars'].includes(pathname)) {
        const r = checkRateWindow(`read:${player.id}`, 30, 60 * 1000, now);
        if (!r.ok) {
          addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { kind: 'read' }, now);
          return { allowed: false, status: 429, retryAfterSec: r.retryAfterSec, error: `刷新过于频繁，请 ${r.retryAfterSec} 秒后再试` };
        }
        st.readHistory.push({ ts: now, path: pathname });
        if (st.readHistory.length > 30) st.readHistory.shift();
        const cad = checkPeriodicCadence(st.readHistory, hasActiveSse(player.id) && !SCRIPT_UA_RE.test(ua));
        if (cad.hit) {
          addRisk(player.id, 'PERIODIC_CADENCE', 30, 10 * 60 * 1000, req, pathname, { meanSec: cad.meanSec, cv: cad.cv, kind: 'read' }, now);
        }
      }
      return { allowed: true };
    }

    if (method !== 'POST') return { allowed: true };
    // Exempt logout, seen heartbeat, announcement seen, and security challenge verification itself
    if (pathname === '/api/auth/logout' || pathname === '/api/me/seen' || pathname === '/api/announcement/seen' || pathname === '/api/security/verify') {
      return { allowed: true };
    }

    // 3. Same-Origin check when Origin header is present
    if (!isSameOriginValid(req)) {
      addRisk(player.id, 'ORIGIN_MISMATCH', 20, 5 * 60 * 1000, req, pathname, { origin: (req as ReqLike).headers?.origin || '' }, now);
      return { allowed: false, status: 403, error: '非法跨站请求' };
    }

    // 4. Dynamic Action Nonce enforcement
    if (isNonceEnforced(req)) {
      const reqHdrs = (req as ReqLike).headers;
      const provided = typeof reqHdrs?.['x-action-nonce'] === 'string' ? reqHdrs['x-action-nonce'] : undefined;
      if (!verifyNonce(token, provided, now)) {
        addRisk(player.id, 'NONCE_VIOLATION', 15, 60 * 1000, req, pathname, { hasHeader: Boolean(provided) }, now);
        return { allowed: false, status: 403, code: 'NONCE_EXPIRED', error: '操作凭证已过期，请刷新页面后重试' };
      }
    }

    // 5. Layered Sliding-Window Rate Limits
    const g10 = checkRateWindow(`w10:${player.id}`, 20, 10 * 1000, now);
    if (!g10.ok) {
      addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { bucket: 'w10' }, now);
      return { allowed: false, status: 429, retryAfterSec: g10.retryAfterSec, error: `操作太快了，请 ${g10.retryAfterSec} 秒后再试` };
    }
    const g60 = checkRateWindow(`w60:${player.id}`, 60, 60 * 1000, now);
    if (!g60.ok) {
      addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { bucket: 'w60' }, now);
      return { allowed: false, status: 429, retryAfterSec: g60.retryAfterSec, error: `操作过于频繁，请 ${g60.retryAfterSec} 秒后再试` };
    }

    if (pathname === '/api/ticket') {
      const minGap = checkRateWindow(`ticket_gap:${player.id}`, 1, 1500, now);
      const perMin = minGap.ok ? checkRateWindow(`ticket_60:${player.id}`, 10, 60 * 1000, now) : minGap;
      if (!perMin.ok) {
        addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { bucket: 'ticket' }, now);
        return { allowed: false, status: 429, retryAfterSec: perMin.retryAfterSec, error: `贴条操作过快，请 ${perMin.retryAfterSec} 秒后再试` };
      }
    } else if (pathname === '/api/report') {
      const minGap = checkRateWindow(`report_gap:${player.id}`, 1, 2000, now);
      const perMin = minGap.ok ? checkRateWindow(`report_60:${player.id}`, 5, 60 * 1000, now) : minGap;
      const perHr = perMin.ok ? checkRateWindow(`report_hr:${player.id}`, 20, 3600 * 1000, now) : perMin;
      if (!perHr.ok) {
        addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { bucket: 'report' }, now);
        return { allowed: false, status: 429, retryAfterSec: perHr.retryAfterSec, error: `举报操作过于频繁，请 ${perHr.retryAfterSec} 秒后再试` };
      }
    } else if (pathname === '/api/park' || pathname === '/api/unpark' || pathname === '/api/unpark-all') {
      const r = checkRateWindow(`park_30:${player.id}`, 10, 30 * 1000, now);
      if (!r.ok) {
        addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { bucket: 'park' }, now);
        return { allowed: false, status: 429, retryAfterSec: r.retryAfterSec, error: `停取车操作太快了，请 ${r.retryAfterSec} 秒后再试` };
      }
    } else if (pathname === '/api/feed/react') {
      const r10 = checkRateWindow(`react_10:${player.id}`, 8, 10 * 1000, now);
      const r60 = r10.ok ? checkRateWindow(`react_60:${player.id}`, 20, 60 * 1000, now) : r10;
      if (!r60.ok) {
        addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { bucket: 'react' }, now);
        return { allowed: false, status: 429, retryAfterSec: r60.retryAfterSec, error: `表态操作太快了，请 ${r60.retryAfterSec} 秒后再试` };
      }
    } else if (pathname.startsWith('/api/dispatch/') || pathname.startsWith('/api/shop/') || pathname === '/api/items/use') {
      const r = checkRateWindow(`biz_10:${player.id}`, 10, 10 * 1000, now);
      if (!r.ok) {
        addRisk(player.id, 'RATE_LIMIT_HIT', 10, 60 * 1000, req, pathname, { bucket: 'biz' }, now);
        return { allowed: false, status: 429, retryAfterSec: r.retryAfterSec, error: `操作太快了，请 ${r.retryAfterSec} 秒后再试` };
      }
    }

    // 6. Behavioral Risk Evaluation (before recording current write for throttle check)
    // Track rolling 24h active write hours
    const hourBucket = Math.floor(now / 3600000);
    st.activeHours.set(hourBucket, (st.activeHours.get(hourBucket) || 0) + 1);
    for (const hb of st.activeHours.keys()) {
      if (hb < hourBucket - 23) st.activeHours.delete(hb);
    }
    if (st.activeHours.size >= 20) {
      addRisk(player.id, 'CONTINUOUS_UPTIME', 30, 2 * 3600 * 1000, req, pathname, { activeHours24h: st.activeHours.size }, now);
    }

    // Track continuous headless drift (>2h writes without SSE and stale lastSeenAt)
    if (!st.firstWriteInSpanAt || now - st.lastWriteAt > 3600 * 1000) {
      st.firstWriteInSpanAt = now;
      st.writesInSpan = 0;
    }
    st.writesInSpan++;
    if (
      st.writesInSpan >= 10 &&
      now - st.firstWriteInSpanAt >= 2 * 3600 * 1000 &&
      !hasActiveSse(player.id) &&
      now - Number(player.lastSeenAt || 0) >= 2 * 3600 * 1000
    ) {
      addRisk(player.id, 'HEADLESS_DRIFT', 20, 60 * 60 * 1000, req, pathname, {
        writesInSpan: st.writesInSpan,
        seenLagMin: Math.round((now - Number(player.lastSeenAt || 0)) / 60000)
      }, now);
    }

    // Low-variance burst & periodic cadence on writes
    st.writeHistory.push({ ts: now, path: pathname });
    if (st.writeHistory.length > 30) st.writeHistory.shift();

    const burst = checkLowVarianceBurst(st.writeHistory, pathname);
    if (burst.hit) {
      addRisk(player.id, 'LOW_VARIANCE_BURST', 40, 5 * 60 * 1000, req, pathname, {
        meanMs: burst.meanMs, cv: burst.cv, path: pathname
      }, now);
    }
    const writeCad = checkPeriodicCadence(st.writeHistory, false);
    if (writeCad.hit) {
      addRisk(player.id, 'PERIODIC_CADENCE', 30, 10 * 60 * 1000, req, pathname, {
        meanSec: writeCad.meanSec, cv: writeCad.cv, kind: 'write'
      }, now);
    }

    // 7. Graduated Countermeasures
    const tier = tierOf(st.score);
    if (tier === 'CHALLENGE') {
      const ch = createChallengeFor(st, now);
      return {
        allowed: false,
        status: 428,
        code: 'CHALLENGE_REQUIRED',
        error: '检测到异常操作频率，请完成安全验证后继续',
        challenge: { id: ch.id, question: ch.question, expiresAt: ch.expiresAt }
      };
    }
    if (tier === 'THROTTLE' && st.lastWriteAt > 0 && now - st.lastWriteAt < 4000) {
      const waitSec = Math.ceil((4000 - (now - st.lastWriteAt)) / 1000);
      return {
        allowed: false,
        status: 429,
        retryAfterSec: waitSec,
        error: `当前操作频率偏高，请 ${waitSec} 秒后再试`
      };
    }

    st.lastWriteAt = now;
    return { allowed: true };
  }

  function recordSuperhumanEvictRepark(playerId: string, deltaMs: number, now = Date.now()) {
    if (deltaMs < 0 || deltaMs > 5000) return;
    const st = getOrCreateRisk(playerId, now);
    const cutoff = now - 24 * 3600 * 1000;
    st.fastEvictReparks = st.fastEvictReparks.filter(t => t >= cutoff);
    st.fastEvictReparks.push(now);
    if (st.fastEvictReparks.length >= 2) {
      addRisk(playerId, 'SUPERHUMAN_REACTION', 35, 10 * 60 * 1000, null, '/api/park', {
        kind: 'evict_repark', deltaMs, count24h: st.fastEvictReparks.length
      }, now);
    }
  }

  function recordSuperhumanDispatchClaim(playerId: string, deltaMs: number, now = Date.now()) {
    if (deltaMs < 0 || deltaMs > 3000) return;
    const st = getOrCreateRisk(playerId, now);
    const cutoff = now - 24 * 3600 * 1000;
    st.fastDispatchClaims = st.fastDispatchClaims.filter(t => t >= cutoff);
    st.fastDispatchClaims.push(now);
    if (st.fastDispatchClaims.length >= 3) {
      addRisk(playerId, 'SUPERHUMAN_REACTION', 35, 10 * 60 * 1000, null, '/api/dispatch/claim', {
        kind: 'dispatch_claim', deltaMs, count24h: st.fastDispatchClaims.length
      }, now);
    }
  }

  function recordLogin(playerId: string, req: Request, eventType: 'LOGIN' | 'REGISTER', now = Date.now()) {
    const st = getOrCreateRisk(playerId, now);
    st.lastIp = getClientIp(req);
    st.lastUa = getUserAgent(req);
    logSecurityEvent(playerId, eventType, 0, req, eventType === 'REGISTER' ? '/api/auth/register' : '/api/auth/login', {}, now);
  }

  function getSecurityOverview(now = Date.now()) {
    const playerRows = db.all<{ id: string; username: string; status: string }>(
      "SELECT id, username, status FROM players WHERE status NOT IN ('public', 'public_closed', 'public_draining')"
    );
    const nameMap = new Map<string, { id: string; username: string; status: string }>(
      playerRows.map((p: { id: string; username: string; status: string }) => [p.id, p])
    );
    const suspects: {
      playerId: string;
      username: string;
      status: string;
      score: number;
      tier: RiskTier;
      lastIp: string;
      lastUa: string;
      sseConnected: boolean;
      recentSignals: { type: string; at: number; delta: number }[];
    }[] = [];

    for (const [pid] of riskStates) {
      const st = getOrCreateRisk(pid, now);
      if (st.score <= 0 && !st.recentSignals.length) continue;
      const p = nameMap.get(pid);
      suspects.push({
        playerId: pid,
        username: p?.username || pid,
        status: p?.status || 'unknown',
        score: Math.round(st.score),
        tier: tierOf(st.score),
        lastIp: st.lastIp,
        lastUa: st.lastUa,
        sseConnected: hasActiveSse(pid),
        recentSignals: st.recentSignals.slice(-6)
      });
    }
    suspects.sort((a, b) => b.score - a.score);

    const events = db.all<{
      id: string;
      playerId: string | null;
      eventType: string;
      riskDelta: number;
      ip: string;
      userAgent: string;
      path: string;
      detailJson: string;
      createdAt: number;
    }>('SELECT * FROM security_events ORDER BY createdAt DESC LIMIT 50').map((e) => ({
      ...e,
      username: e.playerId ? (nameMap.get(e.playerId)?.username || e.playerId) : '系统/未登录'
    }));

    return {
      suspects,
      events,
      config: {
        maxSessionsPerUser: MAX_SESSIONS_PER_USER,
        nonceEnforced: process.env.ANTI_BOT_DISABLE_NONCE !== '1'
      }
    };
  }

  function clearPlayerRisk(playerId: string, req: Request, now = Date.now()) {
    riskStates.delete(playerId);
    logSecurityEvent(playerId, 'ADMIN_RISK_CLEAR', 0, req, '/api/admin/security/clear', {}, now);
  }

  return {
    MAX_SESSIONS_PER_USER,
    getClientIp,
    getUserAgent,
    issueNonce,
    verifyNonce,
    checkAuthRateLimit,
    guardPlayerRequest,
    verifyChallenge,
    recordSuperhumanEvictRepark,
    recordSuperhumanDispatchClaim,
    recordLogin,
    logSecurityEvent,
    getSecurityOverview,
    clearPlayerRisk
  };
}
