/**
 * 企微群机器人速报 —— 零依赖微信通知通道
 *
 * 设计原则：
 * - 只读环境变量 WECOM_WEBHOOK_URL（完整 Webhook 地址，含 key）；未配置时整个模块为 no-op，不影响任何玩法
 * - 永不阻塞玩法：pushFeed 写库后仅入内存队列，真正的 HTTP 请求由定时器在事务外异步发出
 * - 合并限流：默认 30 秒把积压事件合并成一条群消息（机器人限流 20 条/分钟，远低于阈值）
 * - 密钥安全：日志只输出 HTTP 状态与 errcode，绝不输出 Webhook URL
 *
 * 本模块刻意不使用任何 Node 专属类型与运行时 API（与 src/server 其他模块一致：
 * 全部通过注入或 globalThis 转型获取 fetch/setTimeout，便于在零 @types/node 的 strict TS 下编译与测试）。
 */

export interface Notifier {
  onFeedEvent(type: string, text: string): void;
  flushNow(): Promise<void>;
  pendingCount(): number;
  dispose(): void;
}

interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<FetchResponse>;
type TimerLike = { unref?(): unknown };

export interface NotifyOptions {
  /** 企业微信群机器人完整 Webhook 地址（含 key），留空/未配置即整体停用 */
  webhookUrl?: string;
  /** 转发白名单：逗号分隔的大写 feed 类型；'all' 为全部；缺省用内置精选清单 */
  types?: string;
  /** 队列批量合并间隔，默认 30 秒 */
  flushIntervalMs?: number;
  /** 注入的 fetch 实现（测试用），缺省用全局 fetch */
  fetchImpl?: FetchLike;
  /** 注入的日志函数（测试用），缺省静默 */
  log?: (...args: unknown[]) => void;
}

// 默认只转发高信号事件；琐碎动态（买车卖车、改名、扩位）不上群，保持群内干净
const DEFAULT_TYPES = [
  'BIG_TICKET', 'REVENGE_TICKET', 'REPORT_FAIL', 'REPORT_STREAK', 'BIG_REPORT',
  'SHIELD_BLOCK', 'CONE_LOCK', 'REPORT_REWARD', 'WEEKLY_REPORT', 'POKEDEX_MILESTONE'
];

const TYPE_ICONS: Record<string, string> = {
  BIG_TICKET: '🚨', REVENGE_TICKET: '🎯', REPORT_FAIL: '🤡', REPORT_STREAK: '📈', BIG_REPORT: '🐟',
  SHIELD_BLOCK: '🛡️', CONE_LOCK: '🚧', REPORT_REWARD: '💰', WEEKLY_REPORT: '📰', POKEDEX_MILESTONE: '📚',
  BUY_CAR: '🚗', SELL_CAR: '💵', EXPAND_FLEET: '🅿️', RENAME: '✏️'
};

const MESSAGE_HEADER = '📣 抢车位·朋友局 速报\n';
const MAX_PENDING_LINES = 60;       // 队列积压上限：溢出丢最旧的，避免长时间断网后一次性轰炸群
const MAX_LINES_PER_MESSAGE = 15;   // 单条群消息行数
const MAX_BODY_BYTES = 1800;        // 企微 text.content 上限 2048 字节，给标题与追加省略号留余量
const MAX_LINE_CHARS = 200;
const FOLLOW_UP_DELAY_MS = 2000;    // 积压较多时的追加间隔（限流 20 条/分钟，2 秒一条远低于阈值）

function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length) { i++; bytes += 4; }
    else bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : 3;
  }
  return bytes;
}

function truncateLine(text: string): string {
  const line = text.trim();
  if (line.length <= MAX_LINE_CHARS) return line;
  return line.slice(0, MAX_LINE_CHARS - 1) + '…';
}

export function createNotifier(options: NotifyOptions = {}): Notifier {
  const webhookUrl = String(options.webhookUrl || '').trim();
  const flushIntervalMs = options.flushIntervalMs ?? 30000;
  const log = options.log || (() => {});
  const globalScope = globalThis as {
    fetch?: FetchLike;
    setTimeout?: (fn: () => void, ms: number) => TimerLike;
    clearTimeout?: (timer: unknown) => void;
  };
  const rawFetch = options.fetchImpl || globalScope.fetch;
  const scheduleFn = globalScope.setTimeout;
  const cancelFn = globalScope.clearTimeout;

  if (!webhookUrl || typeof rawFetch !== 'function' || typeof scheduleFn !== 'function' || typeof cancelFn !== 'function') {
    return { onFeedEvent() {}, flushNow: async () => {}, pendingCount: () => 0, dispose() {} };
  }
  const send = rawFetch as FetchLike;
  const scheduleWith = scheduleFn as (fn: () => void, ms: number) => TimerLike;
  const cancelWith = cancelFn as (timer: unknown) => void;

  let whitelist: Set<string> | null;
  const rawTypes = String(options.types || '').trim().toUpperCase();
  if (!rawTypes) whitelist = new Set(DEFAULT_TYPES);
  else if (rawTypes === 'ALL') whitelist = null;
  else {
    whitelist = new Set(rawTypes.split(/[\s,，]+/).filter(Boolean));
    if (!whitelist.size) whitelist = new Set(DEFAULT_TYPES);
  }

  let queue: string[] = [];
  let timer: TimerLike | null = null;

  function schedule(delay: number): void {
    if (timer) return;
    timer = scheduleWith(() => { timer = null; void flush(); }, delay);
    timer?.unref?.();
  }

  async function postBatch(lines: string[]): Promise<void> {
    let body = lines.join('\n');
    while (utf8Length(body) > MAX_BODY_BYTES && lines.length > 1) {
      lines.pop();
      body = lines.join('\n') + '\n…';
    }
    if (utf8Length(body) > MAX_BODY_BYTES) {
      let text = body;
      while (utf8Length(text + '…') > MAX_BODY_BYTES) text = text.slice(0, -4);
      body = text + '…';
    }
    const payload = JSON.stringify({ msgtype: 'text', text: { content: MESSAGE_HEADER + body } });
    try {
      const res = await send(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      });
      let data: unknown = null;
      try { data = await res.json(); } catch { /* 非 JSON 响应按 HTTP 状态判断 */ }
      const errcode = data && typeof data === 'object' ? (data as { errcode?: unknown }).errcode : undefined;
      if (!res.ok || (typeof errcode === 'number' && errcode !== 0)) {
        log(`[notify] 企微速报未送达 status=${res.status} errcode=${String(errcode)}`);
      }
    } catch (error) {
      log('[notify] 企微速报发送失败（不影响游戏）: ' + (error instanceof Error ? error.message : String(error)));
    }
  }

  async function flush(): Promise<void> {
    if (!queue.length) return;
    const batch = queue.splice(0, MAX_LINES_PER_MESSAGE);
    await postBatch(batch);
    if (queue.length) schedule(FOLLOW_UP_DELAY_MS);
  }

  function onFeedEvent(type: string, text: string): void {
    if (whitelist && !whitelist.has(type)) return;
    queue.push((TYPE_ICONS[type] || '•') + ' ' + truncateLine(text));
    if (queue.length > MAX_PENDING_LINES) queue.splice(0, queue.length - MAX_PENDING_LINES);
    schedule(flushIntervalMs);
  }

  async function flushNow(): Promise<void> {
    if (timer) { cancelWith(timer); timer = null; }
    while (queue.length) {
      const batch = queue.splice(0, MAX_LINES_PER_MESSAGE);
      await postBatch(batch);
    }
  }

  function dispose(): void {
    if (timer) { cancelWith(timer); timer = null; }
  }

  return { onFeedEvent, flushNow, pendingCount: () => queue.length, dispose };
}
