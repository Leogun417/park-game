'use strict';

/**
 * 抢车位 · 朋友局 —— 零依赖 Node 服务
 * 本地启动：npm start
 * 访问：http://<公网IP>:8080
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const { openStore } = require('./storage');
const { RELEASES } = require('./releases');
const { createGameServices } = require('./runtime/server/game-services');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

// 前端静态资源构建指纹：仅当前端文件实际变化后才变更，供在线页面感知新版本提示刷新
const CLIENT_BUILD_HASH = (() => {
  const hash = crypto.createHash('sha1');
  for (const rel of ['public/index.html', 'public/style.css', 'public/generated/app.bundle.js']) {
    try { hash.update(fs.readFileSync(path.join(__dirname, rel))); } catch {}
  }
  return hash.digest('hex').slice(0, 12);
})();
const PUBLIC_DIR = path.join(__dirname, 'public');

const db = openStore(DATA_DIR);

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(12).toString('hex');
}

// ---------------- 工具 ----------------

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

function json(res, status, obj, extraHeaders) {
  const dynamicHeaders = Object.assign({}, SECURITY_HEADERS, extraHeaders || {});
  if (typeof antiBot !== 'undefined' && antiBot) {
    const issuedToken = obj && typeof obj === 'object' && typeof obj.token === 'string' && obj.token.startsWith('t_') ? obj.token : null;
    if (issuedToken) dynamicHeaders['X-Action-Nonce'] = antiBot.issueNonce(issuedToken);
    else if (res._actionNonce) dynamicHeaders['X-Action-Nonce'] = res._actionNonce;
  }
  const raw = Buffer.from(JSON.stringify(obj), 'utf8');
  if (raw.length >= 1024 && res._acceptGzip) {
    const gz = zlib.gzipSync(raw, { level: 4 });
    res.writeHead(status, Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Content-Length': gz.length,
      'Cache-Control': 'no-store',
      'X-App-Build': CLIENT_BUILD_HASH,
      Vary: 'Accept-Encoding'
    }, dynamicHeaders));
    res.end(gz);
    return;
  }
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': raw.length,
    'Cache-Control': 'no-store',
    'X-App-Build': CLIENT_BUILD_HASH
  }, dynamicHeaders));
  res.end(raw);
}

function ok(res, data) {
  json(res, 200, Object.assign({ ok: true }, data || {}));
}

function fail(res, status, msg) {
  json(res, status, { ok: false, error: msg });
}

const MAX_BODY_BYTES = 16384;

async function readBodyChunks(req) {
  const declaredLen = Number(req.headers && req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
    if (typeof req.destroy === 'function') req.destroy();
    throw Object.assign(new Error('请求体过大'), { status: 413 });
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      if (typeof req.destroy === 'function') req.destroy();
      throw Object.assign(new Error('请求体过大'), { status: 413 });
    }
    chunks.push(chunk);
  }
  return { size, buffer: Buffer.concat(chunks) };
}

async function readBody(req) {
  const { size, buffer } = await readBodyChunks(req);
  try {
    const value = size ? JSON.parse(buffer.toString('utf8')) : {};
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error('JSON 格式错误'), { status: 400 });
  }
}

async function readRawBody(req) {
  const { buffer } = await readBodyChunks(req);
  return buffer.toString('utf8');
}

function getToken(req, url) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return url.pathname === '/api/events' ? url.searchParams.get('token') : null;
}

function findSession(req, url) {
  return db.get('SELECT * FROM sessions WHERE token = ? AND expiresAt > ?', getToken(req, url), Date.now());
}

function requireUser(req, url, res) {
  const s = findSession(req, url);
  if (s?.role === 'user') {
    purgeExpiredCars();
    const player = db.get("SELECT * FROM players WHERE id = ? AND status = 'active'", s.playerId);
    if (player) {
      const now = Date.now();
      res._actionNonce = antiBot.issueNonce(s.token, now);
      const guard = antiBot.guardPlayerRequest(req, url.pathname, req.method, player, s.token, now);
      if (!guard.allowed) {
        const body = { ok: false, error: guard.error || '请求受限' };
        if (guard.code) body.code = guard.code;
        if (guard.challenge) body.challenge = guard.challenge;
        json(res, guard.status || 429, body, guard.retryAfterSec ? { 'Retry-After': String(guard.retryAfterSec) } : undefined);
        return null;
      }
      if (req.method === 'POST' && url.pathname !== '/api/me/seen') {
        if (now - Number(player.lastActionAt || 0) >= 60000) {
          db.run('UPDATE players SET lastActionAt = ? WHERE id = ?', now, player.id);
          db.run('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)',
            'activeDay:' + player.id + ':' + new Date(now + 28800000).toISOString().slice(0, 10), '1');
          player.lastActionAt = now;
        }
      }
      return player;
    }
  }
  fail(res, 401, '请先登录');
  return null;
}

function requireAdmin(req, url, res) {
  const s = findSession(req, url);
  if (s?.role === 'admin') return s;
  fail(res, 403, '请先登录管理台');
  return null;
}

// ---------------- SSE ----------------

const streams = new Map();

function safeWriteSse(res, chunk) {
  if (res.destroyed || res.writableEnded || res.writableLength > 65536) {
    streams.delete(res);
    try { res.end(); } catch { /* ignore */ }
    return false;
  }
  try {
    res.write(chunk);
    return true;
  } catch {
    streams.delete(res);
    try { res.end(); } catch { /* ignore */ }
    return false;
  }
}

function sendSse(event, playerId) {
  const payload = 'data: ' + JSON.stringify(event) + '\n\n';
  for (const [res, client] of streams) {
    if (client.expiresAt <= Date.now()) {
      streams.delete(res);
      try { res.end(); } catch { /* ignore */ }
    } else if (!playerId || playerId === client.playerId) {
      safeWriteSse(res, payload);
    }
  }
}

function closeStream(token) {
  for (const [res, client] of streams) {
    if (token === client.token) {
      streams.delete(res);
      try { res.end(); } catch { /* ignore */ }
    }
  }
}

// 举报分红按北京时间逐日补结，未发放金额结转。

// 每周一 00:00 自动写入一条置顶「本周朋友局小报」

// ---------------- 结算 ----------------

// 回库清算：把车上挂账的待结算收益一次性打进车主钱包

// ---------------- 管理台玩家操作 ----------------

// ---------------- 路由 ----------------

const { vehicles, fleet, dispatch, events, shop, items, views, community, accounts, admin, inactiveArchive, publicLots, notices, parking, startup, wechat, antiBot } = createGameServices({
  db, crypto, uid, ok, fail, readBody, getToken, requireUser, requireAdmin, closeStream, streams, sendSse, RELEASES,
  wxCallbackToken: process.env.WXP_TOKEN,
  wxAppId: process.env.WXP_APPID,
  wxAppSecret: process.env.WXP_SECRET,
  wxTemplateId: process.env.WXP_TEMPLATE_ID,
  wxTemplateMap: {
    BIG_TICKET: process.env.WXP_TPL_BIG_TICKET,
    REVENGE_TICKET: process.env.WXP_TPL_REVENGE_TICKET,
    BIG_REPORT: process.env.WXP_TPL_BIG_REPORT,
    REPORT_FAIL: process.env.WXP_TPL_REPORT_FAIL,
    REPORT_DRIFT: process.env.WXP_TPL_REPORT_DRIFT,
    SHIELD_BLOCK: process.env.WXP_TPL_SHIELD_BLOCK,
    CONE_LOCK: process.env.WXP_TPL_CONE_LOCK,
    VALET_RETURN: process.env.WXP_TPL_VALET_RETURN,
    REPORT_REWARD: process.env.WXP_TPL_REPORT_REWARD,
    GAME_UPDATE: process.env.WXP_TPL_GAME_UPDATE
  },
  wxGameUrl: process.env.WXP_GAME_URL
}, process.env.ADMIN_PIN);
const { settleReportRewards, settleWeeklyReport, cleanupExpiredData } = community;
const { scanInactivePlayers } = inactiveArchive;
const { syncPublicLots } = publicLots;
const { purgeExpiredCars, settle } = vehicles;

if (startup.codes.length) console.log('初始邀请码：\n' + startup.codes.join('\n'));
if (startup.generatedPin) console.log('初始管理员口令：' + startup.generatedPin);

settle();

// 新版本上线提醒：每个已生效版本向绑定玩家推一次（支持 showFrom 定时生效，到点自动补推）
function notifyLatestPublishedUpdate(now = Date.now()) {
  const rel = notices.latestPublishedRelease(now);
  if (rel) {
    try { wechat.notifyGameUpdate({ version: rel.version, title: rel.title || rel.version }); } catch (e) { console.error('更新提醒推送失败', e); }
  }
}
notifyLatestPublishedUpdate(Date.now());

try { settleReportRewards(Date.now()); } catch (e) { console.error('举报奖励结算失败', e); }

try { settleWeeklyReport(Date.now()); } catch (e) { console.error('周报生成失败', e); }

try { scanInactivePlayers(Date.now()); } catch (e) { console.error('不活跃账号扫描失败', e); }

try { syncPublicLots(Date.now(), { broadcast: false }); } catch (e) { console.error('公共车场初始化失败', e); }

setInterval(() => {
  try { settle(); } catch (error) { console.error('[settle]', error); }
  try { notifyLatestPublishedUpdate(Date.now()); } catch (e) { console.error('定时更新提醒失败', e); }
  try { settleReportRewards(Date.now()); } catch (e) { console.error('举报奖励结算失败', e); }
  try { settleWeeklyReport(Date.now()); } catch (e) { console.error('周报生成失败', e); }
  try { scanInactivePlayers(Date.now()); } catch (e) { console.error('不活跃账号扫描失败', e); }
  try { syncPublicLots(Date.now()); } catch (e) { console.error('公共车场调度失败', e); }
  try { cleanupExpiredData(Date.now()); } catch (e) { console.error('过期数据清理失败', e); }
}, 60 * 1000).unref();

setInterval(() => {
  for (const [res, client] of streams) {
    if (client.expiresAt <= Date.now()) {
      streams.delete(res);
      try { res.end(); } catch { /* ignore */ }
    } else {
      safeWriteSse(res, 'event: ping\ndata: \n\n');
    }
  }
}, 25000).unref();

const routes = new Map([
  ['POST /api/auth/register', accounts.authRegister],
  ['POST /api/auth/login', accounts.authLogin],
  ['POST /api/auth/setup-pin', accounts.authSetupPin],
  ['POST /api/admin/login', accounts.adminLogin],
  ['GET /api/me', accounts.me],
  ['GET /api/bootstrap', bootstrap],
  ['POST /api/me/nickname', accounts.meNickname],
  ['POST /api/me/username', accounts.meUsername],
  ['POST /api/me/park-name', accounts.meParkName],
  ['POST /api/me/pin', accounts.mePin],
  ['GET /api/briefing', notices.briefing],
  ['POST /api/me/seen', notices.meSeen],
  ['GET /api/announcement', notices.announcement],
  ['POST /api/announcement/seen', notices.announcementSeen],
  ['POST /api/me/expand-fleet', fleet.meExpandFleet],
  ['GET /api/slots', views.slots],
  ['GET /api/shop', shop.shop],
  ['POST /api/shop/claim', shop.shopClaim],
  ['POST /api/shop/buy', shop.shopBuy],
  ['POST /api/items/use', items.itemsUse],
  ['POST /api/slots/unlock', items.slotsUnlock],
  ['GET /api/parking-history', views.parkingHistory],
  ['GET /api/cars', fleet.cars],
  ['POST /api/cars/buy', fleet.carsBuy],
  ['POST /api/cars/sell', fleet.carsSell],
  ['POST /api/cars/abandon-temp', fleet.carsAbandonTemp],
  ['POST /api/pokedex/claim', fleet.pokedexClaim],
  ['GET /api/event', events.eventOverview],
  ['POST /api/event/claim-gift', events.eventClaimGift],
  ['POST /api/event/claim-daily', events.eventClaimDaily],
  ['POST /api/event/vouchers/merge', events.eventMergeVouchers],
  ['POST /api/event/vouchers/cashout', events.eventCashoutVoucher],
  ['POST /api/admin/events/toggle', events.adminToggleEvent],
  ['GET /api/dispatch', dispatch.dispatchOverview],
  ['POST /api/dispatch/start', dispatch.dispatchStart],
  ['POST /api/dispatch/claim', dispatch.dispatchClaim],
  ['POST /api/dispatch/cancel', dispatch.dispatchCancel],
  ['GET /api/leaderboard', community.leaderboard],
  ['GET /api/feed', community.feed],
  ['POST /api/feed/react', community.reactFeed],
  ['POST /api/friendly/claim', community.claimFriendlyReward],
  ['GET /api/ledger', community.ledger],
  ['GET /api/disputes', community.disputes],
  ['GET /api/messages', community.messages],
  ['POST /api/admin/invites', admin.adminInvites],
  ['GET /api/admin/overview', admin.adminOverview],
  ['POST /api/admin/settle', admin.adminSettle],
  ['POST /api/admin/scan-inactive', inactiveArchive.adminScanInactive],
  ['POST /api/auth/logout', accounts.authLogout],
  ['POST /api/admin/logout', accounts.authLogout],
  ['POST /api/me/wechat-bind-code', wechat.meBindCode],
  ['POST /api/me/wechat-unbind', wechat.meUnbind],
  ['POST /api/me/wechat-prefs', wechat.mePrefs],
  ['GET /api/admin/wx-templates', wechat.adminWxTemplates],
  ['POST /api/admin/wx-templates', wechat.adminWxTemplatesSave],
  ['POST /api/admin/wx-qrcode', wechat.adminGenerateQr],
  ['GET /api/wx-qr', wechat.qrImage],
  ['POST /api/security/verify', async (req, res, url) => {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const vr = antiBot.verifyChallenge(player.id, String(b.challengeId || ''), b.answer, req, Date.now());
    if (!vr.ok) return fail(res, 400, vr.error || '验证失败');
    return ok(res, { verified: true, score: vr.score });
  }],
  ['GET /api/admin/security', (req, res, url) => {
    if (!requireAdmin(req, url, res)) return;
    return ok(res, antiBot.getSecurityOverview(Date.now()));
  }],
  ['POST /api/admin/security/clear', async (req, res, url) => {
    if (!requireAdmin(req, url, res)) return;
    const b = await readBody(req);
    const pid = String(b.playerId || '').trim();
    if (!pid) return fail(res, 400, '请提供玩家 ID');
    antiBot.clearPlayerRisk(pid, req, Date.now());
    return ok(res, { cleared: true, playerId: pid });
  }]
]);

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  // 微信测试号回调：无需登录态，GET 验签 / POST 收事件与消息（公开路由）
  if (pathname === '/api/wechat/callback') {
    if (method === 'GET') {
      const echo = wechat.verifyCallback(url.searchParams);
      if (echo) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(echo);
      } else {
        fail(res, 403, '校验失败');
      }
      return;
    }
    if (method === 'POST') {
      if (!wechat.verifySignature(url.searchParams)) return fail(res, 403, '校验失败');
      const reply = wechat.handleMessage(await readRawBody(req));
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      res.end(reply || 'success');
      return;
    }
    return fail(res, 405, '方法不支持');
  }

  if (method === 'POST' && (pathname === '/api/auth/login' || pathname === '/api/auth/register' || pathname === '/api/admin/login')) {
    const authGuard = antiBot.checkAuthRateLimit(req, pathname, Date.now());
    if (!authGuard.allowed) {
      return json(res, authGuard.status || 429, { ok: false, error: authGuard.error },
        authGuard.retryAfterSec ? { 'Retry-After': String(authGuard.retryAfterSec) } : undefined);
    }
  }

  const route = routes.get(method + ' ' + pathname);
  if (route) return route(req, res, url);

  if (pathname === '/api/park' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, parking.park(player, b));
  }

  if (pathname === '/api/unpark' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, parking.unpark(player, b));
  }

  if (pathname === '/api/unpark-all' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, parking.unparkAll(player, b));
  }

  if (pathname === '/api/ticket' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, parking.ticket(player, b));
  }

  if (pathname === '/api/report' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, parking.report(player, b));
  }

  if (pathname === '/api/events' && method === 'GET') {
    if (!requireUser(req, url, res)) return;
    const session = findSession(req, url);
    closeStream(session.token);
    const playerStreams = [];
    for (const [sRes, client] of streams) {
      if (client.playerId === session.playerId) playerStreams.push(sRes);
    }
    while (playerStreams.length >= 3) {
      const oldest = playerStreams.shift();
      streams.delete(oldest);
      try { oldest.end(); } catch { /* ignore */ }
    }
    if (streams.size >= 49) return fail(res, 429, '实时连接数已满');
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    }, SECURITY_HEADERS));
    res.write('event: ping\ndata: connected\n\n');
    streams.set(res, session);
    res.on('close', () => streams.delete(res));
    return;
  }

  const adminPlayerMatch = pathname.match(/^\/api\/admin\/players\/([^/]+)\/(reset|delete|adjust|gift|rename|archive|unarchive|kick|ban|unban)$/);
  if (method === 'POST' && (pathname === '/api/admin/players/batch' || pathname === '/api/admin/reset-pin' || adminPlayerMatch)) {
    return admin.playerActions(req, res, url, adminPlayerMatch);
  }

  return fail(res, 404, '接口不存在');
}

// 聚合首屏核心数据：1 次鉴权、1 次过期清理、直接组装纯数据并一次性序列化
function bootstrap(req, res, url) {
  const player = requireUser(req, url, res);
  if (!player) return;
  const now = Date.now();
  const scope = url.searchParams.get('scope') || 'home';
  const fleetData = Object.assign({ ok: true }, fleet.carsData(player, now));
  const lots = Object.assign({ ok: true }, views.slotsData(player, now));
  // views.slotsData 内的 dividendEstimate 可能刚结算了午夜分红，重读一次玩家余额确保首屏实时到账
  const freshPlayer = db.get("SELECT * FROM players WHERE id = ? AND status = 'active'", player.id) || player;
  const account = Object.assign({ ok: true }, accounts.meData(freshPlayer, now));
  if (scope === 'core') {
    return ok(res, { account, fleet: fleetData, lots });
  }
  const feedData = Object.assign({ ok: true }, community.feedData(player, now));
  const messagesData = Object.assign({ ok: true }, community.messagesData(player));
  const shopData = Object.assign({ ok: true }, shop.shopData(player, now));
  return ok(res, {
    account, fleet: fleetData, lots,
    feed: feedData, messages: messagesData, shop: shopData
  });
}

// ---------------- 静态文件 ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon'
};
const GZIP_EXTS = new Set(['.html', '.js', '.css', '.json', '.svg']);
const staticCache = new Map();

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) return fail(res, 403, '禁止访问');
  fs.stat(full, (statErr, st) => {
    if (statErr || !st.isFile()) return fail(res, 404, '页面不存在');
    const ext = path.extname(full).toLowerCase();
    const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
    // 统一走 ETag 协商缓存：文件没变返回 304 省流量，变了自动返回新内容。
    // 这样替换贴图后玩家一刷新就拿到新版，无需手动改 URL 版本号或通知清缓存。
    const cacheControl = 'no-cache';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      res.end();
      return;
    }
    const cached = staticCache.get(full);
    const sendEntry = (entry) => {
      const useGzip = Boolean(entry.gzip && res._acceptGzip);
      const body = useGzip ? entry.gzip : entry.raw;
      const headers = Object.assign({
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': body.length,
        'Cache-Control': cacheControl,
        ETag: entry.etag
      }, SECURITY_HEADERS);
      if (useGzip) {
        headers['Content-Encoding'] = 'gzip';
        headers.Vary = 'Accept-Encoding';
      }
      res.writeHead(200, headers);
      res.end(body);
    };
    if (cached && cached.etag === etag) return sendEntry(cached);
    fs.readFile(full, (err, data) => {
      if (err) return fail(res, 404, '页面不存在');
      const entry = {
        etag,
        raw: data,
        gzip: GZIP_EXTS.has(ext) && data.length >= 512 ? zlib.gzipSync(data, { level: 6 }) : null
      };
      if (data.length <= 512 * 1024) staticCache.set(full, entry);
      sendEntry(entry);
    });
  });
}

// ---------------- 启动 ----------------

const server = http.createServer(async (req, res) => {
  res._acceptGzip = /\bgzip\b/i.test((req.headers && req.headers['accept-encoding']) || '');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (url.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (e) {
    if (!e.status) console.error('[error]', e);
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : '服务器开小差了');
    else res.end();
  }
});

if (server) {
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
}

server.listen(PORT, HOST, () => {
  console.log('抢车位·朋友局 已启动，端口 ' + server.address().port);
});

if (typeof process !== 'undefined' && typeof process.on === 'function') {
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const [sRes] of streams) {
      streams.delete(sRes);
      try { sRes.end(); } catch { /* ignore */ }
    }
    const finish = () => {
      try { db.close(); } catch { /* ignore */ }
      if (typeof process.exit === 'function') process.exit(0);
    };
    if (server && typeof server.close === 'function') {
      server.close(finish);
      setTimeout(finish, 3000).unref?.();
    } else {
      finish();
    }
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
