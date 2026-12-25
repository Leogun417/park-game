/**
 * 微信公众号测试号通道 —— 定向个人私信推送（零依赖）
 *
 * 配置（全部来自环境变量，互不强制：只配 Token 也能用绑定流程，推送需三项齐全）：
 * - WXP_TOKEN        回调验签 Token（接口配置信息里自己定的那串）
 * - WXP_APPID        测试号 appID
 * - WXP_SECRET       测试号 appsecret
 * - WXP_TEMPLATE_ID  测试模板 ID（模板内容需含 first/keyword1/keyword2/remark 四个占位符）
 * - WXP_GAME_URL     模板消息点击跳转地址（可选）
 *
 * 绑定流程（防冒绑：不要求玩家在微信里发 PIN）：
 * 1. 玩家在游戏设置页「微信通知」点绑定 → 服务端发 10 分钟一次性绑定码
 * 2. 玩家关注测试号后，在会话里回复绑定码
 * 3. 服务端把 openid 绑到该玩家；换号重绑自动转移，回复「解绑」或游戏内解绑随时取消
 *
 * 推送策略（定向提醒，与企微全服速报互补）：
 * - 被贴条 / 被宿敌贴条 / 被举报拖走 / 举报翻车 / 空位被锁 → 只推给当事玩家（targetId）
 * - 每日举报分红 → 推给所有已绑定玩家
 * - 事件为 feed 出口统一转发，事务内只入内存队列，HTTP 全部异步
 *
 * 密钥安全：access_token 与 secret 只出现在出站 URL，日志绝不输出 URL 与密钥。
 */

import type { Request, RequestBody, Response } from './service-types';

export interface FeedEvent {
  type: string;
  actorId: string | null;
  targetId: string | null;
  text: string;
  time: number;
}

interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<FetchResponse>;
type TimerLike = { unref?(): unknown };

interface WechatDb {
  get<Row = any>(sql: string, ...params: (string | number | null)[]): Row | undefined;
  all<Row = any>(sql: string, ...params: (string | number | null)[]): Row[];
  run(sql: string, ...params: (string | number | null)[]): { changes: number | bigint };
  transaction<Result>(work: () => Result): Result;
}

export interface WechatChannelOptions {
  callbackToken?: string;
  appid?: string;
  secret?: string;
  /** 全局兜底模板 ID（WXP_TEMPLATE_ID） */
  templateId?: string;
  /** 按事件类型的模板 ID（WXP_TPL_<TYPE>）：标题即通知文案，缺省回退 templateId */
  templateMap?: Partial<Record<string, string>>;
  gameUrl?: string;
  db: WechatDb;
  requireUser(req: Request, url: URL, res: Response): { id: string } | undefined;
  requireAdmin(req: Request, url: URL, res: Response): object | undefined;
  ok(res: Response, data?: object): void;
  fail(res: Response, status: number, message: string): void;
  readBody(req: Request): Promise<RequestBody>;
  /** 生成 8 位绑定码（外部注入 crypto.randomBytes(4).toString('hex').toUpperCase()） */
  makeCode(): string;
  /** sha1 十六进制（外部注入 crypto.createHash） */
  sha1(value: string): string;
  fetchImpl?: FetchLike;
  log?: (...args: unknown[]) => void;
  now?: () => number;
  /** 队列 flush 延迟毫秒（测试用，默认 1500） */
  flushDelayMs?: number;
}

export interface WechatChannel {
  /** 回调签名校验（GET/POST 通用） */
  verifySignature(query: URLSearchParams): boolean;
  /** GET 验签：通过返回 echostr，失败返回 null */
  verifyCallback(query: URLSearchParams): string | null;
  /** 处理回调 XML：返回需被动回复的 XML 文本，无需回复返回 null */
  handleMessage(rawXml: string): string | null;
  onFeedEvent(event: FeedEvent): void;
  /** 版本更新提醒：每个版本只向全部绑定玩家推一次（meta 落盘标记） */
  notifyGameUpdate(info: { version: string; title?: string }): void;
  meBindCode(req: Request, res: Response, url: URL): void;
  meUnbind(req: Request, res: Response, url: URL): void;
  /** 保存玩家级提醒开关（wxNotifyOff CSV），合法值见 NOTIFY_TYPES */
  mePrefs(req: Request, res: Response, url: URL): Promise<void>;
  /** 管理台读取模板配置（meta wxTpl:* 与环境变量的关系见 docs/微信通知配置.md） */
  adminWxTemplates(req: Request, res: Response, url: URL): void;
  /** 管理台保存模板配置：优先于环境变量，保存即生效；配置了 appsecret 时会校验 ID 真实存在 */
  adminWxTemplatesSave(req: Request, res: Response, url: URL): Promise<void>;
  /** 管理台生成/刷新关注二维码（微信带参数永久二维码，图片存 meta） */
  adminGenerateQr(req: Request, res: Response, url: URL): Promise<void>;
  /** 公开路由：返回关注二维码图片（未生成时 404） */
  qrImage(req: Request, res: Response, url: URL): void;
}

// 定向推送路由：target=事件里的受害玩家（event.targetId）；actor=事件主角本人（event.actorId）；all=全体已绑定玩家
const PUSH_ROUTES: Record<string, { title: string; to: 'target' | 'actor' | 'all' }> = {
  BIG_TICKET: { title: '🚨 你的车被贴条了', to: 'target' },
  CAR_TICKET: { title: '🚨 你的车被贴条了', to: 'target' },
  REVENGE_TICKET: { title: '🎯 宿敌贴了你的车', to: 'target' },
  BIG_REPORT: { title: '🐟 你的车被举报拖走了', to: 'target' },
  CAR_REPORT: { title: '🐟 你的车被举报拖走了', to: 'target' },
  REPORT_FAIL: { title: '🤡 有人举报你的车，但证据不足', to: 'target' },
  REPORT_DRIFT: { title: '💨 你的车甩尾躲过举报', to: 'target' },
  // SHIELD_BLOCK 的 actorId 才是车主（actorId=被保护方，targetId=来犯者），只能推给 actor
  SHIELD_BLOCK: { title: '🛡️ 护盾挡下一次举报', to: 'actor' },
  CONE_LOCK: { title: '🚧 你的空位被路霸反光锥锁了', to: 'target' },
  VALET_RETURN: { title: '🛵 预约代驾已把车送回库', to: 'target' },
  REPORT_REWARD: { title: '💰 昨日举报分红揭晓', to: 'all' }
};

// 小额事件复用大额通知的模板与开关：玩家只看到一个「车被贴条 / 车被举报」，不必区分罚金大小
const NOTIFY_ALIAS: Record<string, string> = { CAR_TICKET: 'BIG_TICKET', CAR_REPORT: 'BIG_REPORT' };

/** 玩家可单独开关的提醒类型（设置页勾选组与 wxNotifyOff CSV 的合法值） */
export const NOTIFY_TYPES: readonly string[] =
  [...Object.keys(PUSH_ROUTES).filter(type => !NOTIFY_ALIAS[type]), 'GAME_UPDATE'];

const WELCOME_TEXT = '🅿️ 欢迎关注「抢车位·朋友局」速报！\n' +
  '① 打开游戏 → 设置 → 微信通知，点「绑定微信」获取绑定码\n' +
  '② 回复该绑定码（10 分钟内有效）完成绑定\n' +
  '绑定后被贴条、被举报、空位被锁、举报分红会在这里私信提醒；回复「解绑」可随时取消。';
const HELP_TEXT = '🅿️ 「抢车位·朋友局」速报助手\n' +
  '· 绑定：回复游戏设置页获取的绑定码\n' +
  '· 取消：回复「解绑」';

const BIND_CODE_TTL_MS = 10 * 60 * 1000;
const BIND_FAIL_LIMIT = 5;
const BIND_FAIL_WINDOW_MS = 10 * 60 * 1000;
const MAX_PENDING_SENDS = 200;
const UPDATE_NOTIFIED_KEY = 'wxUpdateNotifiedVersion';
const TPL_META_PREFIX = 'wxTpl:';
const QR_SCENE_STR = 'wx-follow';
const QR_META_IMAGE = 'wxQrImage';
const QR_META_URL = 'wxQrUrl';
const QR_META_AT = 'wxQrGeneratedAt';

function xmlField(rawXml: string, tag: string): string {
  const cdata = rawXml.match(new RegExp('<' + tag + '><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></' + tag + '>'));
  if (cdata) return cdata[1];
  const plain = rawXml.match(new RegExp('<' + tag + '>([^<]*)</' + tag + '>'));
  return plain ? plain[1] : '';
}

function xmlText(text: string): string {
  return '<![CDATA[' + String(text).replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]>';
}

export function createWechatChannel(options: WechatChannelOptions): WechatChannel {
  const callbackToken = String(options.callbackToken || '').trim();
  const appid = String(options.appid || '').trim();
  const secret = String(options.secret || '').trim();
  const templateId = String(options.templateId || '').trim();
  const templateMap = options.templateMap || {};
  const gameUrl = String(options.gameUrl || '').trim();
  const { db, requireUser, ok, fail, makeCode, sha1 } = options;
  const requireAdmin = options.requireAdmin;
  const readBody = options.readBody;
  const now = options.now || (() => Date.now());
  const log = options.log || (() => {});
  const flushDelayMs = options.flushDelayMs ?? 1500;

  const globalScope = globalThis as {
    fetch?: FetchLike;
    setTimeout?: (fn: () => void, ms: number) => TimerLike;
  };
  const rawFetch = options.fetchImpl || globalScope.fetch;
  const scheduleFn = globalScope.setTimeout;

  if (typeof rawFetch !== 'function' || typeof scheduleFn !== 'function') {
    log('[wxnotify] 运行环境缺少 fetch/setTimeout，私信推送停用');
  }
  const send = rawFetch as FetchLike;
  const scheduleWith = scheduleFn as (fn: () => void, ms: number) => TimerLike;

  // 配置解析优先级：管理台 meta（wxTpl:*/wxCallbackToken/wxAppId/wxAppSecret/wxGameUrl）> 环境变量兜底
  function storedValue(key: string): string {
    return String(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value || '').trim();
  }

  function resolveCallbackToken(): string { return storedValue('wxCallbackToken') || callbackToken; }
  function resolveAppId(): string { return storedValue('wxAppId') || appid; }
  function resolveSecret(): string { return storedValue('wxAppSecret') || secret; }
  function resolveGameUrl(): string { return storedValue('wxGameUrl') || gameUrl; }

  function templateIdFor(type: string): string {
    return storedValue(TPL_META_PREFIX + type) || String(templateMap[type] || templateId || '').trim();
  }

  function pushEnabledNow(): boolean {
    if (!resolveAppId() || !resolveSecret()) return false;
    if (templateId) return true;
    if (Object.values(templateMap).some(v => String(v || '').trim())) return true;
    return Boolean(db.get("SELECT 1 FROM meta WHERE key LIKE ? AND value != '' LIMIT 1", TPL_META_PREFIX + '%'));
  }

  let tokenCache: { value: string; expiresAt: number } | null = null;
  let tokenPromise: Promise<string | null> | null = null;
  let draining = false;
  let queue: { openid: string; type: string; title: string; body: string; time: number }[] = [];
  let timer: TimerLike | null = null;
  const bindFails = new Map<string, { count: number; resetAt: number }>();
  const MAX_BIND_FAILS = 1000;
  const WX_FETCH_TIMEOUT_MS = 8000;

  function fetchWithTimeout(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<FetchResponse> {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(WX_FETCH_TIMEOUT_MS)
      : undefined;
    return send(url, signal ? { ...init, signal } : init);
  }

  function constantTimeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  // ---------------- 回调验签与被动回复 ----------------

  function verifySignature(query: URLSearchParams): boolean {
    const token = resolveCallbackToken();
    if (!token) return false;
    const signature = query.get('signature') || '';
    if (!signature) return false;
    const expected = sha1([token, query.get('timestamp') || '', query.get('nonce') || ''].sort().join(''));
    return constantTimeEqual(expected, signature);
  }

  function verifyCallback(query: URLSearchParams): string | null {
    const echostr = query.get('echostr') || '';
    return verifySignature(query) && echostr ? echostr : null;
  }

  function replyText(fromUser: string, toUser: string, content: string): string {
    const time = Math.floor(now() / 1000);
    return '<xml><ToUserName>' + xmlText(fromUser) + '</ToUserName>' +
      '<FromUserName>' + xmlText(toUser) + '</FromUserName>' +
      '<CreateTime>' + time + '</CreateTime>' +
      '<MsgType>' + xmlText('text') + '</MsgType>' +
      '<Content>' + xmlText(content) + '</Content></xml>';
  }

  function parseBindCode(content: string): string | null {
    const explicit = content.match(/^(?:绑定|bind)\s+([0-9a-fA-F]{8})$/i);
    if (explicit) return explicit[1].toUpperCase();
    if (/^[0-9a-fA-F]{8}$/.test(content)) return content.toUpperCase();
    return null;
  }

  function handleMessage(rawXml: string): string | null {
    const from = xmlField(rawXml, 'FromUserName');
    const to = xmlField(rawXml, 'ToUserName');
    const msgType = xmlField(rawXml, 'MsgType');
    if (msgType === 'event') {
      if (xmlField(rawXml, 'Event') === 'subscribe' && from && to) return replyText(from, to, WELCOME_TEXT);
      return null;
    }
    if (msgType !== 'text' || !from || !to) return null;
    const content = xmlField(rawXml, 'Content').trim();
    if (!content) return null;

    if (content === '解绑' || content.toLowerCase() === 'unbind') {
      const bound = db.get("SELECT id FROM players WHERE wxOpenid = ?", from);
      if (!bound) return replyText(from, to, '当前微信尚未绑定游戏账号。');
      db.run("UPDATE players SET wxOpenid = '' WHERE wxOpenid = ?", from);
      return replyText(from, to, '✅ 已解绑，不再收到游戏提醒。随时可在游戏设置页重新绑定。');
    }

    const code = parseBindCode(content);
    if (!code) return replyText(from, to, HELP_TEXT);

    const fail = bindFails.get(from);
    if (fail && fail.count >= BIND_FAIL_LIMIT && now() < fail.resetAt) {
      return replyText(from, to, '❌ 尝试次数过多，请 ' + Math.ceil((fail.resetAt - now()) / 60000) + ' 分钟后再试。');
    }

    const row = db.get<{ playerId: string }>('SELECT playerId FROM wx_bind_codes WHERE code = ? AND expiresAt > ?', code, now());
    if (!row) {
      const currentTime = now();
      if (bindFails.size >= MAX_BIND_FAILS) {
        for (const [k, v] of bindFails) {
          if (currentTime >= v.resetAt) bindFails.delete(k);
        }
        while (bindFails.size >= MAX_BIND_FAILS) {
          const oldest = bindFails.keys().next().value;
          if (oldest === undefined) break;
          bindFails.delete(oldest);
        }
      }
      const next = fail && currentTime < fail.resetAt ? fail : { count: 0, resetAt: currentTime + BIND_FAIL_WINDOW_MS };
      next.count += 1;
      bindFails.set(from, next);
      return replyText(from, to, '❌ 绑定码无效或已过期（10 分钟内有效）。请到游戏「设置 → 微信通知」重新获取。');
    }
    bindFails.delete(from);
    const player = db.get<{ id: string; username: string }>("SELECT id, username FROM players WHERE id = ? AND status = 'active'", row.playerId);
    if (!player) {
      db.run('DELETE FROM wx_bind_codes WHERE code = ?', code);
      return replyText(from, to, '❌ 绑定码对应的账号已不存在，请联系房主。');
    }
    const previous = db.get<{ id: string; username: string }>("SELECT id, username FROM players WHERE wxOpenid = ? AND id != ?", from, player.id);
    db.transaction(() => {
      db.run('DELETE FROM wx_bind_codes WHERE code = ?', code);
      db.run("UPDATE players SET wxOpenid = '' WHERE wxOpenid = ? AND id != ?", from, player.id);
      db.run('UPDATE players SET wxOpenid = ? WHERE id = ?', from, player.id);
    });
    const suffix = previous ? '（已从「' + previous.username + '」改绑）' : '';
    return replyText(from, to, '✅ 绑定成功：' + player.username + suffix + '\n' +
      '被贴条、被举报、空位被锁、举报分红会在这里私信提醒；回复「解绑」可取消。');
  }

  // ---------------- 绑定码 API ----------------

  function meBindCode(req: Request, res: Response, url: URL): void {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = now();
    const existing = db.get<{ code: string; expiresAt: number }>(
      'SELECT code, expiresAt FROM wx_bind_codes WHERE playerId = ? AND expiresAt > ?', player.id, time);
    if (existing) {
      return ok(res, { code: existing.code, expiresAt: existing.expiresAt });
    }
    db.run('DELETE FROM wx_bind_codes WHERE expiresAt < ?', time);
    let code = makeCode();
    const expiresAt = time + BIND_CODE_TTL_MS;
    let inserted = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const changes = db.transaction(() => {
          db.run('DELETE FROM wx_bind_codes WHERE playerId = ?', player.id);
          return Number(db.run('INSERT INTO wx_bind_codes (code, playerId, createdAt, expiresAt) VALUES (?, ?, ?, ?)',
            code, player.id, time, expiresAt).changes);
        });
        if (changes === 1) { inserted = true; break; }
        code = makeCode();
      } catch {
        code = makeCode(); // 主键撞码（概率极低）时换码重试
      }
    }
    if (!inserted) return fail(res, 500, '生成绑定码失败，请重试');
    return ok(res, { code, expiresAt });
  }

  function meUnbind(req: Request, res: Response, url: URL): void {
    const player = requireUser(req, url, res);
    if (!player) return;
    db.run("UPDATE players SET wxOpenid = '' WHERE id = ?", player.id);
    return ok(res);
  }

  async function mePrefs(req: Request, res: Response, url: URL): Promise<void> {
    const player = requireUser(req, url, res);
    if (!player) return;
    const body = await readBody(req);
    const raw = Array.isArray(body.off) ? body.off : [];
    const off = [...new Set(raw.map(t => String(t).trim().toUpperCase()).filter(t => NOTIFY_TYPES.includes(t)))];
    db.run('UPDATE players SET wxNotifyOff = ? WHERE id = ?', off.join(','), player.id);
    return ok(res, { off });
  }

  function storedTemplates(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const row of db.all<{ key: string; value: string }>('SELECT key, value FROM meta WHERE key LIKE ?', TPL_META_PREFIX + '%')) {
      out[row.key.slice(TPL_META_PREFIX.length)] = row.value;
    }
    return out;
  }

  function storedCredentials(): Record<string, string> {
    return {
      callbackToken: resolveCallbackToken(),
      appId: resolveAppId(),
      appSecret: resolveSecret(),
      gameUrl: resolveGameUrl()
    };
  }

  function adminWxTemplates(req: Request, res: Response, url: URL): void {
    if (!requireAdmin(req, url, res)) return;
    return ok(res, { types: NOTIFY_TYPES, templates: storedTemplates(), credentials: storedCredentials() });
  }

  async function adminWxTemplatesSave(req: Request, res: Response, url: URL): Promise<void> {
    if (!requireAdmin(req, url, res)) return;
    const body = await readBody(req);
    const input = body.templates && typeof body.templates === 'object' && !Array.isArray(body.templates)
      ? body.templates as Record<string, unknown> : {};
    const cleaned: Record<string, string> = {};
    for (const [key, value] of Object.entries(input)) {
      if (!NOTIFY_TYPES.includes(key)) continue;
      cleaned[key] = String(value ?? '').trim();
    }
    const credInput = body.credentials && typeof body.credentials === 'object' && !Array.isArray(body.credentials)
      ? body.credentials as Record<string, unknown> : {};
    const credentials: Record<string, string> = {};
    for (const key of ['callbackToken', 'appId', 'appSecret', 'gameUrl']) {
      if (key in credInput) credentials[key] = String(credInput[key] ?? '').trim();
    }
    const appidNow = 'appId' in credentials ? credentials.appId : resolveAppId();
    const secretNow = 'appSecret' in credentials ? credentials.appSecret : resolveSecret();
    const nonEmpty = Object.values(cleaned).filter(Boolean);
    if (nonEmpty.length && appidNow && secretNow && typeof send === 'function') {
      // 尽力校验模板 ID 真实存在（微信 API 不可达或返回错误时跳过校验直接保存）
      try {
        const tokenData = await fetchWithTimeout('https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential' +
          '&appid=' + encodeURIComponent(appidNow) + '&secret=' + encodeURIComponent(secretNow))
          .then(r => r.json().catch(() => null)) as { access_token?: string } | null;
        if (tokenData && tokenData.access_token) {
          const listData = await fetchWithTimeout('https://api.weixin.qq.com/cgi-bin/template/get_all_private_template?access_token=' + tokenData.access_token)
            .then(r => r.json().catch(() => null)) as { template_list?: { template_id?: string }[] } | null;
          if (listData && Array.isArray(listData.template_list)) {
            const valid = new Set(listData.template_list.map(t => String(t.template_id || '')));
            const invalid = nonEmpty.filter(id => !valid.has(id));
            if (invalid.length) return fail(res, 400, '以下模板 ID 在测试号中不存在，请检查：' + invalid.join('、'));
          }
        }
      } catch { /* 校验通道不可用，按原样保存 */ }
    }
    db.transaction(() => {
      for (const [key, value] of Object.entries(cleaned)) {
        db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', TPL_META_PREFIX + key, value);
      }
      if ('callbackToken' in credentials) db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'wxCallbackToken', credentials.callbackToken);
      if ('appId' in credentials) db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'wxAppId', credentials.appId);
      if ('appSecret' in credentials) db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'wxAppSecret', credentials.appSecret);
      if ('gameUrl' in credentials) db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'wxGameUrl', credentials.gameUrl);
    });
    if ('appId' in credentials || 'appSecret' in credentials) tokenCache = null;
    return ok(res, { types: NOTIFY_TYPES, templates: cleaned, credentials: storedCredentials() });
  }

  function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  async function adminGenerateQr(req: Request, res: Response, url: URL): Promise<void> {
    if (!requireAdmin(req, url, res)) return;
    const appIdNow = resolveAppId();
    const secretNow = resolveSecret();
    if (!appIdNow || !secretNow) return fail(res, 400, '请先在上方填写并保存 appID/appSecret，再生成二维码');
    if (typeof send !== 'function') return fail(res, 500, '运行环境缺少 fetch');
    try {
      const tokenData = await fetchWithTimeout('https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential' +
        '&appid=' + encodeURIComponent(appIdNow) + '&secret=' + encodeURIComponent(secretNow))
        .then(r => r.json().catch(() => null)) as { access_token?: string; errcode?: number } | null;
      if (!tokenData || !tokenData.access_token) {
        return fail(res, 400, '获取 access_token 失败（errcode=' + String(tokenData && tokenData.errcode) + '），请检查 appID/appSecret');
      }
      const qrData = await fetchWithTimeout('https://api.weixin.qq.com/cgi-bin/qrcode/create?access_token=' + tokenData.access_token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action_name: 'QR_LIMIT_STR_SCENE', action_info: { scene: { scene_str: QR_SCENE_STR } } })
      }).then(r => r.json().catch(() => null)) as { ticket?: string; url?: string } | null;
      if (!qrData || !qrData.ticket) return fail(res, 400, '生成二维码失败：' + JSON.stringify(qrData).slice(0, 80));
      const imgRes = await fetchWithTimeout('https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=' + encodeURIComponent(qrData.ticket));
      if (!imgRes.ok) return fail(res, 400, '二维码图片下载失败（HTTP ' + String(imgRes.status) + '），请稍后重试');
      const bytes = new Uint8Array(await imgRes.arrayBuffer());
      if (bytes.length < 500) return fail(res, 400, '二维码图片下载失败，请稍后重试');
      const base64 = bytesToBase64(bytes);
      db.transaction(() => {
        db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', QR_META_IMAGE, base64);
        db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', QR_META_URL, String(qrData.url || ''));
        db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', QR_META_AT, String(now()));
      });
      return ok(res, { url: String(qrData.url || '') });
    } catch (error) {
      return fail(res, 500, '生成二维码失败：' + (error instanceof Error ? error.message : String(error)));
    }
  }

  function qrImage(req: Request, res: Response, url: URL): void {
    const base64 = storedValue(QR_META_IMAGE);
    if (!base64) {
      const raw = res as unknown as { writeHead(status: number, headers: Record<string, string>): void; end(body?: string): void };
      raw.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      raw.end('二维码未生成');
      return;
    }
    const raw = res as unknown as { writeHead(status: number, headers: Record<string, string>): void; end(body?: Uint8Array): void };
    raw.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache' });
    raw.end(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
  }

  // ---------------- 模板消息推送（事务外异步） ----------------

  function scheduleFlush(delay: number): void {
    if (timer || draining) return;
    timer = scheduleWith(() => { timer = null; void drain(); }, delay);
    timer?.unref?.();
  }

  async function accessToken(): Promise<string | null> {
    if (tokenCache && now() < tokenCache.expiresAt) return tokenCache.value;
    if (tokenPromise) return tokenPromise;
    tokenPromise = (async () => {
      try {
        const res = await fetchWithTimeout('https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential' +
          '&appid=' + encodeURIComponent(resolveAppId()) + '&secret=' + encodeURIComponent(resolveSecret()));
        const data = await res.json().catch(() => null) as { access_token?: string; expires_in?: number; errcode?: number } | null;
        if (data && data.access_token) {
          tokenCache = { value: data.access_token, expiresAt: now() + Math.max(60, (Number(data.expires_in) || 7200) - 300) * 1000 };
          return tokenCache.value;
        }
        log('[wxnotify] 获取 access_token 失败 errcode=' + String(data && data.errcode));
      } catch (error) {
        log('[wxnotify] 获取 access_token 失败（不影响游戏）: ' + (error instanceof Error ? error.message : String(error)));
      } finally {
        tokenPromise = null;
      }
      return null;
    })();
    return tokenPromise;
  }

  function formatBeijing(time: number): string {
    return new Date(time + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  }

  async function sendTemplateItem(item: { openid: string; type: string; title: string; body: string; time: number }, token: string): Promise<{ errcode: number; msgid?: number }> {
    const gameUrlNow = resolveGameUrl();
    const res = await fetchWithTimeout('https://api.weixin.qq.com/cgi-bin/message/template/send?access_token=' + token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        touser: item.openid,
        template_id: templateIdFor(item.type),
        url: gameUrlNow || undefined,
        data: {
          first: { value: item.title },
          keyword1: { value: item.body },
          keyword2: { value: formatBeijing(item.time) + ' 北京时间' },
          remark: { value: gameUrlNow ? '点击本条消息打开游戏' : '打开游戏查看详情' }
        }
      })
    });
    const data = await res.json().catch(() => null) as { errcode?: number; msgid?: number } | null;
    return { errcode: data && typeof data.errcode === 'number' ? data.errcode : -1, msgid: data?.msgid };
  }

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) {
        const token = await accessToken();
        if (!token) {
          log('[wxnotify] 暂无 access_token，丢弃 ' + queue.length + ' 条待发消息');
          queue = [];
          return;
        }
        const item = queue.shift();
        if (!item) break;
        try {
          let result = await sendTemplateItem(item, token);
          if (result.errcode === 40001 || result.errcode === 42001) {
            tokenCache = null;
            const freshToken = await accessToken();
            if (freshToken) result = await sendTemplateItem(item, freshToken);
          }
          if (result.errcode === 0) {
            log(`[wxnotify] 已受理 type=${item.type} tpl=${templateIdFor(item.type).slice(0, 8)}… openid=${item.openid.slice(0, 10)}… msgid=${String(result.msgid)}`);
            continue;
          }
          if (result.errcode === 43004) {
            db.run("UPDATE players SET wxOpenid = '' WHERE wxOpenid = ?", item.openid);
            continue;
          }
          log('[wxnotify] 模板消息未送达 errcode=' + String(result.errcode));
        } catch (error) {
          log('[wxnotify] 模板消息发送失败（不影响游戏）: ' + (error instanceof Error ? error.message : String(error)));
        }
      }
    } finally {
      draining = false;
      if (queue.length) scheduleFlush(flushDelayMs);
    }
  }

  function offHas(csv: string | undefined, type: string): boolean {
    return String(csv || '').split(',').includes(type);
  }

  function onFeedEvent(event: FeedEvent): void {
    const route = PUSH_ROUTES[event.type];
    if (!route) return;
    if (!pushEnabledNow()) return;
    const notifyType = NOTIFY_ALIAS[event.type] || event.type;
    if (!templateIdFor(notifyType)) {
      // 未配置模板 ID 的类型不推送；记一条日志便于排查“为什么没收到”
      log(`[wxnotify] ${event.type} 事件跳过：管理台/环境变量均未配置该类型模板 ID`);
      return;
    }
    const push = (openid: string) => queue.push({ openid, type: notifyType, title: route.title, body: event.text, time: event.time });
    if (route.to === 'all') {
      for (const row of db.all<{ wxOpenid: string; wxNotifyOff: string }>("SELECT wxOpenid, wxNotifyOff FROM players WHERE wxOpenid != '' AND status = 'active'")) {
        if (!offHas(row.wxNotifyOff, notifyType)) push(row.wxOpenid);
      }
    } else {
      const receiverId = route.to === 'actor' ? event.actorId : event.targetId;
      if (!receiverId) return;
      const row = db.get<{ wxOpenid: string; wxNotifyOff: string }>("SELECT wxOpenid, wxNotifyOff FROM players WHERE id = ? AND status = 'active'", receiverId);
      if (row && row.wxOpenid && !offHas(row.wxNotifyOff, notifyType)) push(row.wxOpenid);
    }
    if (queue.length > MAX_PENDING_SENDS) queue.splice(0, queue.length - MAX_PENDING_SENDS);
    if (queue.length) scheduleFlush(flushDelayMs);
  }

  function notifyGameUpdate(info: { version: string; title?: string }): void {
    if (!pushEnabledNow() || !info.version) return;
    if (!templateIdFor('GAME_UPDATE')) {
      // 未配置模板不写版本标记：补配模板后下次重启会补发本版本更新提醒
      log('[wxnotify] GAME_UPDATE 跳过：未配置模板 ID（补配后下次重启将补发）');
      return;
    }
    const last = db.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", UPDATE_NOTIFIED_KEY)?.value;
    if (last === info.version) return;
    // 先落盘再入队：崩溃最多漏发一次，绝不因重启对同一版本重复轰炸
    db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', UPDATE_NOTIFIED_KEY, info.version);
    const time = now();
    for (const row of db.all<{ wxOpenid: string; wxNotifyOff: string }>("SELECT wxOpenid, wxNotifyOff FROM players WHERE wxOpenid != '' AND status = 'active'")) {
      if (offHas(row.wxNotifyOff, 'GAME_UPDATE')) continue;
      queue.push({
        openid: row.wxOpenid, type: 'GAME_UPDATE',
        title: '游戏更新到 v' + info.version,
        // first 字段在部分微信版本不渲染，版本号放进会渲染的 keyword1
        body: '游戏更新到 v' + info.version + '：' + (info.title || '体验优化与问题修复'),
        time
      });
    }
    if (queue.length) scheduleFlush(flushDelayMs);
  }

  return { verifySignature, verifyCallback, handleMessage, onFeedEvent, notifyGameUpdate, meBindCode, meUnbind, mePrefs, adminWxTemplates, adminWxTemplatesSave, adminGenerateQr, qrImage };
}
