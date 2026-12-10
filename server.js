'use strict';

/**
 * 抢车位 · 朋友局 —— 零依赖 Node 服务
 * 启动：node server.js
 * 访问：http://<公网IP>:8080
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { openStore } = require('./storage');
const { RELEASES } = require('./releases');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');

const BASE_RATE = 20;
const BASE_PRICE_ANCHOR = 32800;
const BASE_INC8H_ANCHOR = 16000;
const INCOME_ALPHA = 0.40;
const CAP_MINUTES = 480;
const OVERTIME_CAP_MINUTES = 720;
const SAFE_PARK_MINUTES = 10;
const SLOT_PER_PLAYER = 3;
const PRIME_SLOT_INDEX = 0;
const PRIME_SLOT_MULTIPLIER = 1.15;
const MAX_PER_MODEL = 2;
const MAX_ACTIVE_CARS_LIMIT = 4;
const FLEET_EXPANSIONS = {
  2: { next: 3, price: 120000 },
  3: { next: 4, price: 450000 }
};
const SLOT3_PRICE = FLEET_EXPANSIONS[2].price;
const TOKEN_TTL = 30 * 24 * 3600 * 1000;
const NICKNAME_COOLDOWN = 30 * 60 * 1000;
const PARK_COOLDOWN = 60 * 1000;
const EXIT_LOT_COOLDOWN_MS = 5 * 60 * 1000;
const PARK_NAME_COOLDOWN = 5 * 1000;
const TICKET_COOLDOWN = 2 * 60 * 1000;
const TICKET_DAILY_FULL_LIMIT = 6;
const TICKET_HOST_SHARE = 0.85;
const TICKET_EXTRA_SHARE = 0.15;
const LEDGER_MAX_ROWS = 5000;
const MESSAGES_MAX_ROWS = 500;
const FEED_MAX_ROWS = 200;
const HISTORY_MAX_ROWS = 2000;
const REPORT_MIN_PARKED = 3 * 60 * 60 * 1000;   // 停满 3 小时可被举报
const REPORT_BIG_FISH_MS = 6 * 60 * 60 * 1000;  // 停满 6 小时为大肥鱼（全额罚金）
const REPORT_EARLY_FINE_RATE = 0.85;            // 3h–6h 路人举报按 85% 罚金折算
const REPORT_STREAK_MILESTONE = 5;              // 每日满 5 次举报触发社区秩序五杀播报（不设次数上限）
const REPORT_POOL_RETURN_RATE = 0.70;           // 昨日充公总额 70% 回流发奖，30% 永久销毁
const REPORT_POOL_FLOOR = 10000;                // 昨日有举报但充公极低时的保底荣誉奖池
const SELL_REFUND_RATE = 0.6;
const BIG_FINE_FEED_THRESHOLD = 5000;
const HOTSPOT_COUNT = 2;
const HOTSPOT_MULTIPLIER = 1.25;
const HOTSPOT_REFRESH_HOUR = 8;
const WEEKLY_REPORT_PIN_MS = 48 * 3600 * 1000;

const SHOP_ITEMS = [
  {
    id: 'insure', name: '防破防违停险', icon: '🧾', mult: 0.25, period: 'day', limit: 2, bagCap: 2,
    summary: '停入 1 小时内投保，被贴条或被举报时罚单直接减免 60%（不保 8h 后超时加罚），离线生效。'
  },
  {
    id: 'shield', name: '你知道我爸是谁吗', icon: '👑', mult: 0.55, period: 'week', limit: 1, bagCap: 1,
    summary: '停入 30 分钟内激活，8 小时内被贴条或举报直接免罚并自动平安回库落袋，触发全服爆笑播报（同院 48h 限 1 次）。'
  },
  {
    id: 'bounty', name: '随手拍加急单', icon: '📸', mult: 0.10, period: 'day', limit: 1, bagCap: 2,
    summary: '专抓停满 5 小时以上的外来车，当场立刻赚取 30% 罚金作线人费（最高 3× 购价），不等次日分红；剩余充公计入贡献榜。'
  },
  {
    id: 'cone', name: '路霸反光锥', icon: '🚧', mult: 0.15, period: 'week', limit: 2, bagCap: 2,
    summary: '往好友空车位插锥锁 2 小时并挂 24 字公开告示上朋友圈；每院最多锁 1 位、每友 24h 限被锁 1 次，1h 后可免费踢飞。'
  }
];
const ITEM_MAP = Object.fromEntries(SHOP_ITEMS.map(item => [item.id, item]));
const INSURE_MAX_AGE_MS = 60 * 60 * 1000;
const SHIELD_MAX_AGE_MS = 30 * 60 * 1000;
const SHIELD_PAIR_CD_MS = 48 * 60 * 60 * 1000;
const BOUNTY_MIN_PARKED_MS = 5 * 60 * 60 * 1000;
const CONE_DURATION_MS = 2 * 60 * 60 * 1000;
const CONE_FREE_KICK_MS = 60 * 60 * 1000;
const CONE_HOST_CD_MS = 24 * 60 * 60 * 1000;

const CAR_STYLES = {
  S: { code: 'S', label: '稳健', badge: '🛡️ 稳健', inc: 0.93, risk: 0.68 },
  B: { code: 'B', label: '均衡', badge: '⚖️ 均衡', inc: 1.00, risk: 1.00 },
  A: { code: 'A', label: '激进', badge: '⚡ 激进', inc: 1.12, risk: 1.32 }
};

// 全公式驱动 25 款车型（全部新价 >= 旧价确保线上零资产缩水，未来追加 T7/T8+ 只需往后加行）
const car = (id, name, tier, style, price, imgVer = '') => ({
  id, name, tier, style, styleInfo: CAR_STYLES[style], price, image: '/art/cars/' + id + '.webp' + (imgVer ? '?v=' + imgVer : '')
});
const MODELS = [
  car('m01', '五菱宏光 MINIEV', 1, 'B', 32800),
  car('m02', '比亚迪海鸥', 1, 'S', 69800),
  car('m16', '哈弗 H6', 2, 'B', 98000),
  car('m03', '比亚迪秦 PLUS', 2, 'S', 108000),
  car('m17', '比亚迪海豚', 2, 'A', 118000),
  car('m18', '大众朗逸', 2, 'S', 136000),
  car('m19', '丰田卡罗拉', 2, 'B', 148000),
  car('m20', '本田思域', 2, 'A', 162000),
  car('m06', '比亚迪汉 EV', 3, 'B', 218000),
  car('m05', '小米 SU7', 3, 'A', 230000),
  car('m04', '特斯拉 Model 3', 3, 'B', 250000),
  car('m08', '理想 L6', 3, 'S', 272000),
  car('m21', '特斯拉 Model Y', 3, 'B', 292000),
  car('m07', '极氪 001', 3, 'A', 308000),
  car('m09', '问界 M7', 3, 'S', 330000),
  car('m10', '蔚来 ET5', 3, 'A', 355000),
  car('m12', '奔驰 C 级', 4, 'S', 460000),
  car('m11', '宝马 3 系', 4, 'A', 500000),
  car('m13', '奥迪 A6L', 4, 'B', 600000),
  car('m22', '宝马 5 系', 4, 'A', 680000),
  car('m24', '路虎卫士', 5, 'B', 1050000),
  car('m23', '奔驰 S 级', 5, 'S', 1400000),
  car('m14', '保时捷 911', 5, 'A', 1880000),
  car('m26', '奔驰大G', 6, 'A', 2380000, '2'),
  car('m25', '宾利飞驰', 6, 'S', 3800000),
  car('m15', '劳斯莱斯幻影', 6, 'B', 10000000)
];

function baseFineRatioForPrice(price) {
  const octaves = Math.max(0, Math.log2(price / BASE_PRICE_ANCHOR));
  return 0.54 + 0.24 * (1 - Math.exp(-0.18 * octaves));
}

MODELS.forEach(m => {
  const st = CAR_STYLES[m.style];
  const baseInc = BASE_INC8H_ANCHOR * Math.pow(m.price / BASE_PRICE_ANCHOR, INCOME_ALPHA);
  m.inc8h = Math.round((baseInc * st.inc) / 100) * 100;
  m.maxIncome = m.inc8h;
  m.fine8h = Math.round((m.inc8h * baseFineRatioForPrice(m.price) * st.risk) / 10) * 10;
  m.multiplier = Number((m.inc8h / (CAP_MINUTES * BASE_RATE)).toFixed(2));
  m.sellRefund = Math.floor(m.price * SELL_REFUND_RATE);
});

function curveIncome(inc8h, minutes) {
  const m = Math.max(0, Math.min(CAP_MINUTES, Math.floor(minutes)));
  if (m <= 240) return Math.floor(inc8h * 0.45 * (m / 240));
  return Math.floor(inc8h * (0.45 + 0.55 * ((m - 240) / 240)));
}

function pokedexBonusPct(unlockedCount) {
  return Math.min(5, Math.floor((unlockedCount / MODELS.length) * 5));
}

function localDayKey(time) {
  const d = new Date(time);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function localWeekKey(time) {
  const d = new Date(time);
  const day = (d.getDay() + 6) % 7; // Monday = 0
  const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  return localDayKey(mon.getTime());
}

function itemPeriodKey(item, time) {
  return item.period === 'week' ? ('W:' + localWeekKey(time)) : ('D:' + localDayKey(time));
}

function fleetEconomyIndex(playerId, maxActiveCars) {
  const cap = maxActiveCars || 2;
  const cars = db.all('SELECT modelId FROM cars WHERE playerId = ? AND expiresAt = 0', playerId);
  if (!cars.length) return BASE_INC8H_ANCHOR;
  const incList = cars.map(c => modelOf(c).inc8h).sort((a, b) => b - a);
  const take = Math.min(incList.length, cap);
  const avg = incList.slice(0, take).reduce((s, v) => s + v, 0) / take;
  return Math.max(BASE_INC8H_ANCHOR, Math.round(avg / 100) * 100);
}

function itemPriceForPlayer(item, eValue) {
  return Math.max(500, Math.round((eValue * item.mult) / 100) * 100);
}

function getActiveCarEffect(carId, time) {
  const row = db.get(`SELECT * FROM active_effects WHERE scopeType = 'car' AND targetId = ? AND expiresAt > ?
    ORDER BY createdAt DESC LIMIT 1`, carId, time);
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payloadJson || '{}'); } catch { /* ignore */ }
  return { ...row, payload };
}

function getActiveSlotCone(slotId, time) {
  const row = db.get(`SELECT * FROM active_effects WHERE scopeType = 'slot' AND targetId = ? AND effectType = 'CONE' AND expiresAt > ?
    ORDER BY createdAt DESC LIMIT 1`, slotId, time);
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payloadJson || '{}'); } catch { /* ignore */ }
  return {
    id: row.id, ownerId: row.ownerId, byUsername: payload.byUsername || '好友',
    message: payload.message || '施工中，请绕行',
    createdAt: row.createdAt, expiresAt: row.expiresAt
  };
}

function applyInsuranceDiscount(rawFine, model, carEffect) {
  if (!carEffect || carEffect.effectType !== 'INSURE' || rawFine <= 0) return { fine: rawFine, insured: false };
  const baseCap = model.fine8h;
  const normalPart = Math.min(rawFine, baseCap);
  const overtimePart = Math.max(0, rawFine - baseCap);
  const fine = Math.round(normalPart * 0.40) + overtimePart;
  return { fine, insured: true };
}

function triggerShieldEscape(slot, car, actor, time, actorKind) {
  const carEffect = getActiveCarEffect(car.id, time);
  if (!carEffect || carEffect.effectType !== 'SHIELD') return null;
  const carOwner = db.get('SELECT * FROM players WHERE id = ?', car.playerId);
  const ownerE = fleetEconomyIndex(car.playerId, carOwner?.maxActiveCars || 2);
  const paid = carEffect.payload?.lastPaidPrice || itemPriceForPlayer(ITEM_MAP.shield, ownerE);
  const consolation = Math.min(Math.round(ownerE * 0.12), Math.round(paid * 0.25));
  const income = settleToWallet(car, time);
  if (consolation > 0) {
    db.run('UPDATE players SET coins = coins + ? WHERE id = ?', consolation, actor.id);
    pushLedger(actor.id, 'ITEM_REFUND', consolation, car.id, time, carOwner?.username || null);
  }
  const pairKey = car.playerId + ':' + slot.playerId;
  db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'SHIELD_CD'", pairKey);
  db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
    VALUES (?, 'pair', ?, ?, 'SHIELD_CD', '{}', ?, ?)`,
  uid('ef'), pairKey, car.playerId, time + SHIELD_PAIR_CD_MS, time);
  recordExitCooldown(car.playerId, slot.playerId, time);
  recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, 0, 'shield');
  releaseCar(car.id);
  const actionWord = actorKind === 'report' ? '举报' : '贴条';
  pushFeed('SHIELD_BLOCK', car.playerId, carOwner?.username || '好友', actor.id, actor.username,
    `${actor.username} 试图${actionWord} ${carOwner?.username || '好友'} 的 ${modelOf(car).name}，对方亮出【你知道我爸是谁吗】免罚带走 ${income.toLocaleString('zh-CN')} 金币平安回库！`, time);
  trimHistory('ledger', LEDGER_MAX_ROWS);
  return { income, consolation, carOwnerUsername: carOwner?.username || '好友' };
}

// ---------------- 存储层 ----------------

const db = openStore(DATA_DIR);
try { settleReportRewards(Date.now()); } catch (e) { console.error('举报奖励结算失败', e); }
try { settleWeeklyReport(Date.now()); } catch (e) { console.error('周报生成失败', e); }
setInterval(() => {
  try { settleReportRewards(Date.now()); } catch (e) { console.error('举报奖励结算失败', e); }
  try { settleWeeklyReport(Date.now()); } catch (e) { console.error('周报生成失败', e); }
}, 60 * 1000).unref();

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(12).toString('hex');
}

function parseUnlocked(raw) {
  return [...new Set(String(raw || '').split(',').filter(Boolean))];
}

function unlockModel(playerId, modelId) {
  if (!modelId) return;
  const row = db.get('SELECT unlockedModels FROM players WHERE id = ?', playerId);
  if (!row) return;
  const list = parseUnlocked(row.unlockedModels);
  if (!list.includes(modelId)) {
    list.push(modelId);
    db.run('UPDATE players SET unlockedModels = ? WHERE id = ?', list.join(','), playerId);
  }
}

function createCar(playerId, modelId, time, expiresAt = 0) {
  const exp = expiresAt > 0 ? Math.trunc(expiresAt) : 0;
  db.run('INSERT INTO cars (id, playerId, modelId, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?)',
    uid('car'), playerId, modelId, time, exp);
  if (!exp) unlockModel(playerId, modelId);
}

function countCars(playerId, modelId) {
  return db.get('SELECT count(*) AS count FROM cars WHERE playerId = ? AND modelId = ?', playerId, modelId).count;
}

function createStarter(playerId, time) {
  createCar(playerId, MODELS[0].id, time);
  for (let index = 0; index < SLOT_PER_PLAYER; index++) {
    db.run('INSERT INTO slots (id, playerId, "index") VALUES (?, ?, ?)', uid('slot'), playerId, index);
  }
}

function seedInvites(count, time) {
  db.run('DELETE FROM invites WHERE usedBy IS NULL AND expiresAt <= ?', time);
  const codes = [];
  while (codes.length < count) {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    if (db.run('INSERT OR IGNORE INTO invites VALUES (?, NULL, ?, ?)',
      code, time, time + TOKEN_TTL).changes) codes.push(code);
  }
  return codes;
}

function hashPin(username, pin) {
  return crypto.scryptSync(String(pin), 'qcw:' + String(username), 16).toString('hex');
}

function newSession(role, playerId, time) {
  db.run('DELETE FROM sessions WHERE expiresAt <= ?', time);
  const token = uid(role === 'admin' ? 'a' : 't');
  db.run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', token, role, playerId, time, time + TOKEN_TTL);
  return token;
}

const startup = db.transaction(() => {
  const time = Date.now();
  const empty = !db.get('SELECT 1 FROM players LIMIT 1');
  const activeInvite = db.get('SELECT 1 FROM invites WHERE usedBy IS NULL AND expiresAt > ? LIMIT 1', time);
  const codes = empty && !activeInvite ? seedInvites(8, time) : [];
  const previousPin = db.get("SELECT value FROM meta WHERE key = 'adminPin'")?.value;
  const generatedPin = !process.env.ADMIN_PIN && !previousPin ? String(crypto.randomInt(100000, 1000000)) : null;
  if (generatedPin) db.run("INSERT INTO meta VALUES ('adminPin', ?)", generatedPin);
  return { codes, generatedPin, pin: process.env.ADMIN_PIN || previousPin || generatedPin };
});
if (startup.codes.length) console.log('初始邀请码：\n' + startup.codes.join('\n'));
if (startup.generatedPin) console.log('初始管理员口令：' + startup.generatedPin);

// ---------------- 工具 ----------------

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function ok(res, data) {
  json(res, 200, Object.assign({ ok: true }, data || {}));
}

function fail(res, status, msg) {
  json(res, status, { ok: false, error: msg });
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= 16384) chunks.push(chunk);
  }
  if (size > 16384) throw Object.assign(new Error('请求体过大'), { status: 413 });
  try {
    const value = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error('JSON 格式错误'), { status: 400 });
  }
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
    const player = db.get("SELECT * FROM players WHERE id = ? AND status = 'active'", s.playerId);
    if (player) return player;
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

function displayParkName(username, parkName) {
  const custom = String(parkName || '').trim();
  return custom || (username + '的停车场');
}

function nextFleetExpansion(maxActiveCars) {
  return FLEET_EXPANSIONS[maxActiveCars || 2] || null;
}

function fleetLicenseAssetValue(maxActiveCars) {
  const cap = maxActiveCars || 2;
  let total = 0;
  for (let k = 2; k < cap; k++) {
    if (FLEET_EXPANSIONS[k]) total += FLEET_EXPANSIONS[k].price;
  }
  return total;
}

function playerPinSalt(player) {
  return player.pinSalt || player.username;
}

function renamePlayerAccount(player, newUsername, { consumeSelfQuota, time }) {
  const oldUsername = player.username;
  const salt = playerPinSalt(player);
  db.run(`UPDATE players SET username = ?, pinSalt = ?, usernameChanged = CASE WHEN ? THEN 1 ELSE usernameChanged END
    WHERE id = ?`, newUsername, salt, consumeSelfQuota ? 1 : 0, player.id);
  db.run('UPDATE ledger SET counterpartyNickname = ? WHERE counterpartyNickname = ?', newUsername, oldUsername);
  db.run('UPDATE parking_history SET visitorUsername = ? WHERE visitorId = ?', newUsername, player.id);
  db.run('UPDATE feed SET actorNickname = ? WHERE actorId = ?', newUsername, player.id);
  db.run('UPDATE feed SET targetNickname = ? WHERE targetId = ?', newUsername, player.id);
  pushFeed('RENAME', player.id, newUsername, null, null,
    `「${oldUsername}」已更名为「${newUsername}」`, time);
}

function publicPlayer(p) {
  const unlockedModels = parseUnlocked(p.unlockedModels);
  const today = localDayKey(Date.now());
  const maxActiveCars = p.maxActiveCars || 2;
  const usernameChanged = Number(p.usernameChanged || 0);
  return {
    id: p.id, username: p.username, nickname: p.username, parkName: p.parkName || '',
    displayParkName: displayParkName(p.username, p.parkName),
    usernameChanged, canChangeUsername: usernameChanged < 1,
    coins: p.coins, maxActiveCars,
    maxActiveCarsLimit: MAX_ACTIVE_CARS_LIMIT,
    nextExpansion: nextFleetExpansion(maxActiveCars),
    slot3Price: SLOT3_PRICE,
    dailyTicketCount: p.dailyTicketDay === today ? (p.dailyTicketCount || 0) : 0,
    dailyTicketLimit: TICKET_DAILY_FULL_LIMIT,
    pokedexBonusPct: pokedexBonusPct(unlockedModels.length),
    createdAt: p.createdAt, nicknameChangedAt: p.nicknameChangedAt,
    unlockedModels,
    lastSeenAt: p.lastSeenAt || 0
  };
}

function modelOf(car) {
  return MODELS.find(m => m.id === car.modelId) || MODELS[0];
}

const carsWithContext = `
  SELECT c.*, owner.username AS ownerUsername, host.username AS parkedAtOwner,
    host.parkName AS parkedAtParkName, s."index" AS slotIndex
  FROM cars c JOIN players owner ON owner.id = c.playerId
  LEFT JOIN slots s ON s.id = c.parkedSlotId LEFT JOIN players host ON host.id = s.playerId`;

function carView(car) {
  const m = modelOf(car);
  const boost = (car.factor || 0) / 10000;
  return {
    id: car.id, playerId: car.playerId, ownerId: car.playerId,
    ownerUsername: car.ownerUsername, ownerNickname: car.ownerUsername,
    modelId: car.modelId, model: m, createdAt: car.createdAt,
    status: car.parkedSlotId ? 'PARKED' : 'IDLE', accruedCoin: car.accruedCoin,
    settledMinutes: car.settledMinutes, factor: car.factor > 0 ? Number((m.multiplier * boost).toFixed(2)) : 0,
    boostBps: car.factor || 0, parkedAt: car.parkedAt,
    parkedSlotId: car.parkedSlotId, parkedAtOwner: car.parkedAtOwner || '',
    parkedAtParkName: car.parkedAtOwner ? displayParkName(car.parkedAtOwner, car.parkedAtParkName) : '',
    slotIndex: car.slotIndex,
    lastSlotId: car.lastSlotId || null, lastParkAt: car.lastParkAt || 0,
    expiresAt: car.expiresAt || 0, isTemporary: Boolean(car.expiresAt && car.expiresAt > 0)
  };
}

function ticketPenalty(car, time) {
  const model = modelOf(car);
  const parkedMs = Math.max(0, time - car.parkedAt);
  const minutes = Math.floor(parkedMs / 60000);
  if (minutes < SAFE_PARK_MINUTES) {
    const safeLeftMs = SAFE_PARK_MINUTES * 60000 - parkedMs;
    return { amount: 0, refreshInMs: safeLeftMs, inSafeWindow: true, safeLeftMs, isOvertime: false };
  }
  let amount;
  let refreshInMs;
  if (minutes <= CAP_MINUTES) {
    const u = (minutes - SAFE_PARK_MINUTES) / (CAP_MINUTES - SAFE_PARK_MINUTES);
    amount = Math.round(model.fine8h * (0.18 * u + 0.82 * Math.pow(u, 2.4)));
    refreshInMs = minutes < CAP_MINUTES ? 60000 - parkedMs % 60000 : 60000 - parkedMs % 60000;
  } else {
    const otRange = OVERTIME_CAP_MINUTES - CAP_MINUTES;
    const ot = Math.min(otRange, minutes - CAP_MINUTES);
    amount = Math.round(model.fine8h * (1 + 0.35 * (ot / otRange)));
    refreshInMs = minutes < OVERTIME_CAP_MINUTES ? 60000 - parkedMs % 60000 : null;
  }
  return { amount, refreshInMs, inSafeWindow: false, safeLeftMs: 0, isOvertime: minutes > CAP_MINUTES };
}

function hotspotDayKey(time) {
  return localDayKey(time - HOTSPOT_REFRESH_HOUR * 3600 * 1000);
}

function getDailyHotspots(now = Date.now()) {
  const dayKey = hotspotDayKey(now);
  const allActive = db.all("SELECT id, username, parkName, createdAt, lastLoginAt, lastSeenAt FROM players WHERE status = 'active'");
  if (!allActive.length) return [];
  const activeMap = new Map(allActive.map(p => [p.id, p]));
  const storedDay = db.get("SELECT value FROM meta WHERE key = 'hotspotDay'")?.value;
  const storedRaw = db.get("SELECT value FROM meta WHERE key = 'hotspotIds'")?.value;
  let pickedIds = [];
  if (storedDay === dayKey && storedRaw) {
    try {
      const parsed = JSON.parse(storedRaw);
      if (Array.isArray(parsed)) pickedIds = parsed.filter(id => activeMap.has(id));
    } catch { /* ignore */ }
  }
  const targetCount = Math.min(HOTSPOT_COUNT, allActive.length);
  if (pickedIds.length < targetCount) {
    const cutoff = now - 7 * 24 * 3600 * 1000;
    const recent = allActive.filter(p => Math.max(p.lastSeenAt || 0, p.lastLoginAt || 0, p.createdAt || 0) >= cutoff);
    const pool = recent.length >= targetCount ? recent : allActive;
    const ranked = [...pool].sort((a, b) => {
      const ha = crypto.createHash('sha256').update(dayKey + ':' + a.id).digest('hex');
      const hb = crypto.createHash('sha256').update(dayKey + ':' + b.id).digest('hex');
      return ha.localeCompare(hb);
    });
    pickedIds = ranked.slice(0, targetCount).map(p => p.id);
    db.transaction(() => {
      db.run("INSERT OR REPLACE INTO meta VALUES ('hotspotDay', ?)", dayKey);
      db.run("INSERT OR REPLACE INTO meta VALUES ('hotspotIds', ?)", JSON.stringify(pickedIds));
    });
  }
  return pickedIds.map(id => {
    const p = activeMap.get(id);
    return {
      id: p.id, username: p.username, parkName: p.parkName || '',
      displayParkName: displayParkName(p.username, p.parkName)
    };
  });
}

function getTopRival(playerId) {
  const row = db.get(`SELECT counterpartyNickname AS username, count(*) AS count, sum(-amount) AS totalFine
    FROM ledger
    WHERE playerId = ? AND type = 'TICKET_FINE' AND amount < 0 AND counterpartyNickname IS NOT NULL
    GROUP BY counterpartyNickname
    ORDER BY totalFine DESC, count DESC LIMIT 1`, playerId);
  if (!row) return null;
  const rival = db.get("SELECT id, username, parkName FROM players WHERE username = ? AND status = 'active'", row.username);
  if (!rival) return null;
  return {
    id: rival.id, username: rival.username, parkName: rival.parkName || '',
    displayParkName: displayParkName(rival.username, rival.parkName),
    count: row.count, totalFine: row.totalFine
  };
}

function allSlots(viewerId = null, hotspotSet = null) {
  const time = Date.now();
  const hSet = hotspotSet || new Set(getDailyHotspots(time).map(h => h.id));
  const parked = new Map(db.all(carsWithContext + ' WHERE c.parkedSlotId IS NOT NULL')
    .map(car => [car.parkedSlotId, carView(car)]));
  const cones = new Map();
  for (const row of db.all("SELECT * FROM active_effects WHERE scopeType = 'slot' AND effectType = 'CONE' AND expiresAt > ?", time)) {
    let payload = {};
    try { payload = JSON.parse(row.payloadJson || '{}'); } catch { /* ignore */ }
    cones.set(row.targetId, {
      id: row.id, ownerId: row.ownerId, byUsername: payload.byUsername || '好友',
      message: payload.message || '施工中，请绕行', createdAt: row.createdAt, expiresAt: row.expiresAt
    });
  }
  const myCarEffects = new Map();
  if (viewerId) {
    for (const row of db.all("SELECT targetId, effectType, expiresAt FROM active_effects WHERE scopeType = 'car' AND ownerId = ? AND expiresAt > ?", viewerId, time)) {
      myCarEffects.set(row.targetId, { type: row.effectType, expiresAt: row.expiresAt });
    }
  }
  return db.all(`SELECT s.id, s."index", p.id AS ownerId, p.username AS ownerUsername, p.parkName AS ownerParkName
    FROM slots s JOIN players p ON p.id = s.playerId ORDER BY p.username, s."index"`)
    .map(slot => {
      const car = parked.get(slot.id) || null;
      if (car && car.playerId !== slot.ownerId) car.ticketPenalty = ticketPenalty(car, time);
      if (car && viewerId && car.playerId === viewerId) {
        car.myEffect = myCarEffects.get(car.id) || null;
      }
      const isHotspot = hSet.has(slot.ownerId);
      const isPrime = slot.index === PRIME_SLOT_INDEX;
      return {
        ...slot,
        ownerNickname: slot.ownerUsername,
        ownerDisplayParkName: displayParkName(slot.ownerUsername, slot.ownerParkName),
        isHotspot,
        isPrime,
        slotMultiplier: Number(((isHotspot ? HOTSPOT_MULTIPLIER : 1) * (isPrime ? PRIME_SLOT_MULTIPLIER : 1)).toFixed(4)),
        cone: cones.get(slot.id) || null,
        car
      };
    });
}

function trimHistory(table, maxRows) {
  db.run(`DELETE FROM ${table} WHERE rowid <=
    (SELECT rowid FROM ${table} ORDER BY rowid DESC LIMIT 1 OFFSET ?)`, maxRows);
}

function pushLedger(playerId, type, amount, ref, time, counterpartyNickname = null) {
  db.run(`INSERT INTO ledger (id, playerId, type, amount, ref, createdAt, counterpartyNickname)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, uid('l'), playerId, type, amount, ref, time, counterpartyNickname);
}

function pushFeed(type, actorId, actorNickname, targetId, targetNickname, text, time) {
  db.run(`INSERT INTO feed (id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  uid('f'), type, actorId || null, actorNickname, targetId || null, targetNickname || null, text, time);
  trimHistory('feed', FEED_MAX_ROWS);
}

function recordExitCooldown(playerId, hostId, time) {
  if (!playerId || !hostId || playerId === hostId) return;
  db.run(`INSERT INTO lot_cooldowns (playerId, hostId, untilAt) VALUES (?, ?, ?)
    ON CONFLICT(playerId, hostId) DO UPDATE SET untilAt = excluded.untilAt`,
  playerId, hostId, time + EXIT_LOT_COOLDOWN_MS);
}

function recordParkingHistory(slot, car, visitorUsername, time, earnedCoin, fineAmount, exitReason) {
  if (!slot || !car || slot.playerId === car.playerId) return;
  const durationMin = Math.max(0, Math.floor((time - (car.parkedAt || time)) / 60000));
  db.run(`INSERT INTO parking_history
    (id, hostId, slotId, slotIndex, visitorId, visitorUsername, carId, modelId, parkedAt, leftAt, durationMin, earnedCoin, fineAmount, exitReason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  uid('h'), slot.playerId, slot.id, slot.index, car.playerId, visitorUsername,
  car.id, car.modelId, car.parkedAt || time, time, durationMin,
  Math.max(0, Math.floor(earnedCoin || 0)), Math.max(0, Math.floor(fineAmount || 0)), exitReason);
  trimHistory('parking_history', HISTORY_MAX_ROWS);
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

// 昨日举报榜奖励：昨日全服充公总额 70% 按 Top 5 贡献充公额加权分红，30% 永久销毁（零印钞）
function settleReportRewards(now) {
  const y = new Date(now - 24 * 60 * 60 * 1000);
  const yKey = localDayKey(y.getTime());
  const last = db.get("SELECT value FROM meta WHERE key = 'reportRewardDay'")?.value;
  if (last === yKey) return;
  const yStart = new Date(y.getFullYear(), y.getMonth(), y.getDate()).getTime();
  const yEnd = yStart + 24 * 60 * 60 * 1000;
  const rows = db.all(`SELECT r.reporterId, count(*) AS c, coalesce(sum(r.fineAmount), 0) AS totalFine
    FROM reports r JOIN players p ON p.id = r.reporterId
    WHERE r.createdAt >= ? AND r.createdAt < ? AND p.status = 'active'
    GROUP BY r.reporterId
    ORDER BY totalFine DESC, c DESC, min(r.createdAt) ASC LIMIT 5`, yStart, yEnd);
  if (!rows.length) {
    db.run("INSERT OR REPLACE INTO meta VALUES ('reportRewardDay', ?)", yKey);
    return;
  }
  const totalConfiscated = db.get(`SELECT coalesce(sum(fineAmount), 0) AS s FROM reports
    WHERE createdAt >= ? AND createdAt < ?`, yStart, yEnd).s;
  const top5FineSum = rows.reduce((s, r) => s + r.totalFine, 0);
  const top5CountSum = rows.reduce((s, r) => s + r.c, 0);
  const useFineWeight = totalConfiscated > 0 && top5FineSum > 0;
  const distributable = useFineWeight
    ? Math.max(REPORT_POOL_FLOOR, Math.floor(totalConfiscated * REPORT_POOL_RETURN_RATE))
    : REPORT_POOL_FLOOR;

  const rewarded = [];
  db.transaction(() => {
    rows.forEach((row, i) => {
      const p = db.get("SELECT id, username FROM players WHERE id = ? AND status = 'active'", row.reporterId);
      if (!p) return;
      const weight = useFineWeight ? (row.totalFine / top5FineSum) : (row.c / top5CountSum);
      const reward = Math.floor(distributable * weight);
      if (reward <= 0) return;
      db.run('UPDATE players SET coins = coins + ? WHERE id = ?', reward, p.id);
      pushLedger(p.id, 'REPORT_REWARD', reward, 'daily-' + yKey, now);
      rewarded.push({ rank: i + 1, username: p.username, nickname: p.username, reports: row.c, totalFine: row.totalFine, reward });
    });
    db.run("INSERT OR REPLACE INTO meta VALUES ('reportRewardDay', ?)", yKey);
    if (rewarded.length) {
      const top = rewarded[0];
      pushFeed('REPORT_REWARD', null, top.username, null, null,
        `昨日举报榜揭晓：${top.username} 领跑充公贡献榜获奖 ${top.reward.toLocaleString('zh-CN')} 金币（奖池 ${distributable.toLocaleString('zh-CN')}，共 ${rewarded.length} 人分红）`, now);
    }
    trimHistory('ledger', LEDGER_MAX_ROWS);
  });
  if (rewarded.length) {
    sendSse({ type: 'report-reward', list: rewarded });
    sendSse({ type: 'feed' });
  }
}

// 每周一 00:00 自动写入一条置顶「本周朋友局小报」
function settleWeeklyReport(now) {
  const weekKey = localWeekKey(now);
  const last = db.get("SELECT value FROM meta WHERE key = 'weeklyReportKey'")?.value;
  if (last === weekKey) return null;
  const d = new Date(now);
  const dayOffset = (d.getDay() + 6) % 7; // Monday = 0
  const thisMon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayOffset).getTime();
  const prevMon = thisMon - 7 * 24 * 3600 * 1000;

  const topEarner = db.get(`SELECT p.id, p.username, sum(l.amount) AS total
    FROM ledger l JOIN players p ON p.id = l.playerId
    WHERE l.type = 'PARK_INCOME' AND l.amount > 0 AND l.createdAt >= ? AND l.createdAt < ? AND p.status = 'active'
    GROUP BY l.playerId ORDER BY total DESC LIMIT 1`, prevMon, thisMon);
  const topTicketer = db.get(`SELECT p.id, p.username, count(*) AS cnt, sum(l.amount) AS total
    FROM ledger l JOIN players p ON p.id = l.playerId
    WHERE l.type = 'TICKET_FINE' AND l.amount > 0 AND l.createdAt >= ? AND l.createdAt < ? AND p.status = 'active'
    GROUP BY l.playerId ORDER BY total DESC, cnt DESC LIMIT 1`, prevMon, thisMon);
  const topVictim = db.get(`SELECT p.id, p.username, sum(-l.amount) AS total
    FROM ledger l JOIN players p ON p.id = l.playerId
    WHERE l.type IN ('TICKET_FINE', 'REPORT_FINE') AND l.amount < 0 AND l.createdAt >= ? AND l.createdAt < ? AND p.status = 'active'
    GROUP BY l.playerId ORDER BY total DESC LIMIT 1`, prevMon, thisMon);

  let text = null;
  db.transaction(() => {
    db.run("INSERT OR REPLACE INTO meta VALUES ('weeklyReportKey', ?)", weekKey);
    if (topEarner || topTicketer || topVictim) {
      const earnerStr = topEarner ? `${topEarner.username}(+${topEarner.total.toLocaleString('zh-CN')})` : '暂无';
      const ticketerStr = topTicketer ? `${topTicketer.username}(${topTicketer.cnt}单/+${topTicketer.total.toLocaleString('zh-CN')})` : '暂无';
      const victimStr = topVictim ? `${topVictim.username}(-${topVictim.total.toLocaleString('zh-CN')})` : '暂无';
      text = `📰【本周朋友局小报】收益王：${earnerStr} ｜ 贴条狂魔：${ticketerStr} ｜ 最大冤种：${victimStr}`;
      pushFeed('WEEKLY_REPORT', topEarner?.id || null, topEarner?.username || '社区小报',
        topVictim?.id || null, topVictim?.username || null, text, now);
    }
  });
  if (text) sendSse({ type: 'feed' });
  return text;
}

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

// ---------------- 结算 ----------------

function settleCar(car, time) {
  const delta = Math.floor((time - car.lastSettleAt) / 60000);
  const minutes = Math.min(delta, CAP_MINUTES - car.settledMinutes);
  if (minutes <= 0) return 0;

  const totalMinutes = car.settledMinutes + minutes;
  const boost = (car.factor || 0) / 10000;
  const inc8h = modelOf(car).inc8h;
  // 两段曲线累计差值入账：任意结算间隔与老车升级过渡均严格单调正向
  const totalIncome = n => Math.floor(curveIncome(inc8h, n) * boost);
  const income = totalIncome(totalMinutes) - totalIncome(car.settledMinutes);
  db.run(`UPDATE cars SET settledMinutes = ?, accruedCoin = accruedCoin + ?,
    lastSettleAt = lastSettleAt + ? WHERE id = ?`,
  totalMinutes, income, minutes * 60000, car.id);
  return income;
}

// 回库清算：把车上挂账的待结算收益一次性打进车主钱包
function settleToWallet(car, time) {
  const income = settleCar(car, time);
  const total = Math.floor(car.accruedCoin) + income;
  if (total > 0) {
    const host = db.get('SELECT p.username FROM slots s JOIN players p ON p.id = s.playerId WHERE s.id = ?', car.parkedSlotId);
    db.run('UPDATE players SET coins = coins + ? WHERE id = ?', total, car.playerId);
    pushLedger(car.playerId, 'PARK_INCOME', total, car.id, time, host?.username ?? null);
  }
  return total;
}

function settle(playerIds) {
  const time = Date.now();
  const changes = db.transaction(() => {
    const totals = new Map();
    for (const car of db.all(`SELECT * FROM cars WHERE parkedSlotId IS NOT NULL
      AND settledMinutes < ? AND lastSettleAt <= ?`, CAP_MINUTES, time - 60000)) {
      if (playerIds && !playerIds.has(car.playerId)) continue;
      const income = settleCar(car, time);
      if (income) totals.set(car.playerId, (totals.get(car.playerId) || 0) + income);
    }
    if (totals.size) trimHistory('ledger', LEDGER_MAX_ROWS);
    return totals;
  });
  for (const [playerId, amount] of changes) {
    sendSse({ type: 'income', amount, total: db.get('SELECT coins FROM players WHERE id = ?', playerId).coins }, playerId);
  }
}

function releaseCar(carId) {
  db.run(`UPDATE cars SET parkedSlotId = NULL, parkedAt = 0, lastSettleAt = 0,
    settledMinutes = 0, accruedCoin = 0, factor = 0 WHERE id = ?`, carId);
  db.run("DELETE FROM active_effects WHERE scopeType = 'car' AND targetId = ?", carId);
}

function movement(slot, car, direction, reason) {
  return {
    type: 'movement', id: uid('move'), direction, reason, slotId: slot.id, slotIndex: slot.index,
    lotOwnerId: slot.playerId, carId: car.id, carOwnerId: car.playerId, model: modelOf(car)
  };
}

function unparkCar(car, time, username) {
  const slot = db.get('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
  const income = settleToWallet(car, time);
  if (slot && slot.playerId !== car.playerId) {
    recordExitCooldown(car.playerId, slot.playerId, time);
    recordParkingHistory(slot, car, username, time, income, 0, 'unpark');
  }
  releaseCar(car.id);
  const event = { ...movement(slot, car, 'out', 'unpark'), by: username };
  return { income, event };
}

function purgeExpiredCars(now = Date.now()) {
  const expired = db.all(carsWithContext + ' WHERE c.expiresAt > 0 AND c.expiresAt <= ?', now);
  if (!expired.length) return 0;
  const notifications = [];
  db.transaction(() => {
    for (const car of expired) {
      let income = 0;
      let moveEvent = null;
      if (car.parkedSlotId) {
        const slot = db.get('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
        income = settleToWallet(car, now);
        if (slot && slot.playerId !== car.playerId) {
          recordParkingHistory(slot, car, car.ownerUsername || '好友', now, income, 0, 'admin');
        }
        if (slot) moveEvent = { ...movement(slot, car, 'out', 'expired'), by: '系统' };
      }
      db.run("DELETE FROM active_effects WHERE scopeType = 'car' AND targetId = ?", car.id);
      db.run('DELETE FROM cars WHERE id = ?', car.id);
      notifications.push({ playerId: car.playerId, modelName: modelOf(car).name, income, moveEvent });
    }
    trimHistory('ledger', LEDGER_MAX_ROWS);
  });
  for (const n of notifications) {
    if (n.moveEvent) sendSse(n.moveEvent);
    sendSse({ type: 'car-expired', modelName: n.modelName, income: n.income }, n.playerId);
  }
  return notifications.length;
}

setInterval(() => {
  try { purgeExpiredCars(); } catch (error) { console.error('[purgeExpiredCars]', error); }
  try { settle(); } catch (error) { console.error('[settle]', error); }
}, 60000).unref();
purgeExpiredCars();
settle();

// ---------------- 管理台玩家操作 ----------------

function clearPlayerAssets(playerId, time, affectedIds) {
  for (const car of db.all(`SELECT c.* FROM cars c JOIN slots s ON c.parkedSlotId = s.id
    WHERE s.playerId = ? AND c.playerId != ?`, playerId, playerId)) {
    if (!affectedIds.has(car.playerId)) settleToWallet(car, time);
    releaseCar(car.id);
  }
  db.run("DELETE FROM active_effects WHERE ownerId = ? OR (scopeType = 'slot' AND targetId IN (SELECT id FROM slots WHERE playerId = ?))", playerId, playerId);
  db.run('DELETE FROM lot_cooldowns WHERE playerId = ? OR hostId = ?', playerId, playerId);
  db.run('DELETE FROM parking_history WHERE hostId = ?', playerId);
  db.run('UPDATE parking_history SET visitorId = NULL WHERE visitorId = ?', playerId);
  db.run('DELETE FROM player_items WHERE playerId = ?', playerId);
  db.run('DELETE FROM shop_purchases WHERE playerId = ?', playerId);
  db.run('DELETE FROM cars WHERE playerId = ?', playerId);
  db.run('DELETE FROM slots WHERE playerId = ?', playerId);
  db.run('DELETE FROM ledger WHERE playerId = ?', playerId);
  db.run('DELETE FROM messages WHERE "to" = ? OR "from" = ?', playerId, playerId);
}

function managePlayers(res, action, playerIds, body) {
  if (!['adjust', 'reset-pin', 'reset', 'delete', 'settle', 'gift', 'rename'].includes(action)) {
    return fail(res, 400, '请选择有效的管理操作');
  }
  if (!Array.isArray(playerIds) || !playerIds.length || playerIds.some(id => typeof id !== 'string' || !id)) {
    return fail(res, 400, '请选择至少一名玩家');
  }
  const ids = new Set(playerIds);
  const players = [...ids].map(id => db.get('SELECT id, username, coins, pinSalt, usernameChanged FROM players WHERE id = ?', id));
  if (players.some(player => !player)) return fail(res, 404, '有玩家已不存在，请刷新管理台');

  const result = { count: players.length };
  const time = Date.now();
  if (action === 'settle') {
    settle(ids);
    return ok(res, result);
  }

  let amount, model, quantity, newUsername, durationHours = 0, expiresAt = 0;
  if (action === 'rename') {
    if (players.length !== 1) return fail(res, 400, '修改用户名一次只能选择 1 位玩家');
    newUsername = String(body.username ?? body.nickname ?? '').trim().slice(0, 12);
    if (!newUsername) return fail(res, 400, '请输入新用户名（1–12 字）');
    if (newUsername === players[0].username) return fail(res, 400, '新用户名与当前相同');
    if (db.get('SELECT 1 FROM players WHERE username = ? AND id != ?', newUsername, players[0].id)) {
      return fail(res, 409, '该用户名已被其他玩家占用');
    }
  } else if (action === 'adjust') {
    amount = Number(body.amount);
    if (!amount || !Number.isSafeInteger(amount) || players.some(p => !Number.isSafeInteger(p.coins + amount))) {
      return fail(res, 400, '请输入有效的非零整数金额');
    }
  } else if (action === 'gift') {
    purgeExpiredCars(time);
    model = MODELS.find(m => m.id === body.modelId);
    quantity = Number(body.quantity ?? 1);
    const rawHours = body.durationHours;
    durationHours = (rawHours === undefined || rawHours === null || rawHours === '') ? 0 : Number(rawHours);
    if (!model) return fail(res, 400, '请选择存在的车型');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PER_MODEL) {
      return fail(res, 400, '每位玩家的赠送数量必须为 1–' + MAX_PER_MODEL + ' 辆');
    }
    if (!Number.isFinite(durationHours) || durationHours < 0 || durationHours > 720) {
      return fail(res, 400, '临时赠送期限须为 0（永久）或 1–720 小时');
    }
    expiresAt = durationHours > 0 ? time + Math.round(durationHours * 3600000) : 0;
    const full = players.filter(p => countCars(p.id, model.id) + quantity > MAX_PER_MODEL);
    if (full.length) return fail(res, 409, full.map(p => p.username).join('、') +
      '的同款车型将超过 ' + MAX_PER_MODEL + ' 辆，本次未赠送任何车辆');
  }

  db.transaction(() => {
    for (const player of players) {
      if (action === 'rename') {
        renamePlayerAccount(player, newUsername, { consumeSelfQuota: false, time });
      } else if (action === 'adjust') {
        const coins = player.coins + amount;
        db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
        pushLedger(player.id, 'ADMIN_ADJUST', amount, null, time);
      } else if (action === 'gift') {
        for (let i = 0; i < quantity; i++) createCar(player.id, model.id, time, expiresAt);
      } else if (action === 'reset-pin') {
        db.run('UPDATE players SET pinHash = NULL, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?', player.id);
      } else {
        clearPlayerAssets(player.id, time, ids);
        if (action === 'reset') {
          createStarter(player.id, time);
          db.run(`UPDATE players SET coins = 0, parkName = '', nicknameChangedAt = 0, lastSeenAt = ?,
            unlockedModels = ?, maxActiveCars = 2, dailyTicketCount = 0, dailyTicketDay = '' WHERE id = ?`,
          time, MODELS[0].id, player.id);
        } else {
          db.run('DELETE FROM sessions WHERE playerId = ?', player.id);
          db.run('DELETE FROM reports WHERE reporterId = ?', player.id);
          db.run('DELETE FROM meta WHERE key = ?', 'releaseSeen:' + player.id);
          db.run('UPDATE feed SET actorId = NULL WHERE actorId = ?', player.id);
          db.run('UPDATE feed SET targetId = NULL WHERE targetId = ?', player.id);
          db.run('UPDATE invites SET usedBy = NULL WHERE usedBy = ?', player.id);
          db.run('DELETE FROM players WHERE id = ?', player.id);
        }
      }
    }
    if (['adjust', 'reset', 'delete'].includes(action)) trimHistory('ledger', LEDGER_MAX_ROWS);
  });

  if (action === 'adjust') {
    for (const player of players) {
      sendSse({ type: 'adjust', amount, total: player.coins + amount }, player.id);
    }
    if (players.length === 1) result.coins = players[0].coins + amount;
  } else if (action === 'gift') {
    for (const player of players) {
      sendSse({ type: 'gift', name: model.name, count: quantity, durationHours, expiresAt }, player.id);
    }
    result.giftedCount = players.length * quantity;
    result.durationHours = durationHours;
    result.expiresAt = expiresAt;
  } else if (action === 'rename') {
    sendSse({ type: 'refresh' });
    sendSse({ type: 'feed' });
    result.username = newUsername;
    result.nickname = newUsername;
    result.oldUsername = players[0].username;
    return ok(res, result);
  } else if (action === 'reset' || action === 'delete') {
    sendSse({ type: 'refresh' });
    if (action === 'delete') {
      for (const [res, client] of streams) {
        if (ids.has(client.playerId)) {
          streams.delete(res);
          try { res.end(); } catch { /* ignore */ }
        }
      }
    }
  }
  if (players.length === 1) {
    result.username = players[0].username;
    result.nickname = players[0].username;
  }
  return ok(res, result);
}

// ---------------- 路由 ----------------

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  if (pathname === '/api/auth/register' && method === 'POST') {
    const b = await readBody(req);
    const code = String(b.inviteCode || '').trim().toUpperCase();
    const username = String(b.username ?? b.nickname ?? '').trim().slice(0, 12);
    if (!username) return fail(res, 400, '请输入用户名');
    const pin = String(b.pin || '').trim();
    if (!/^\d{4}$/.test(pin)) return fail(res, 400, '请设置 4 位数字 PIN');

    const time = Date.now();
    const invite = db.get('SELECT code FROM invites WHERE code = ? AND usedBy IS NULL AND expiresAt > ?', code, time);
    if (!invite) return fail(res, 400, '邀请码无效或已过期');
    if (db.get('SELECT 1 FROM players WHERE username = ?', username)) return fail(res, 400, '用户名已被占用');
    if (db.get('SELECT count(*) AS count FROM players').count >= 30) return fail(res, 409, '朋友局人数已满');

    const id = uid('p');
    const token = db.transaction(() => {
      db.run(`INSERT INTO players (id, username, parkName, coins, status, createdAt, lastLoginAt, nicknameChangedAt, pinHash, pinSalt, lastSeenAt, unlockedModels)
        VALUES (?, ?, '', 0, 'active', ?, ?, 0, ?, ?, ?, ?)`,
      id, username, time, time, hashPin(username, pin), username, time, MODELS[0].id);
      createStarter(id, time);
      db.run('UPDATE invites SET usedBy = ? WHERE code = ?', id, code);
      return newSession('user', id, time);
    });
    const player = publicPlayer(db.get('SELECT * FROM players WHERE id = ?', id));
    sendSse({ type: 'refresh' });
    return ok(res, { token, player });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const b = await readBody(req);
    const username = String(b.username ?? b.nickname ?? '').trim();
    if (!username) return fail(res, 400, '请输入用户名');
    const player = db.get("SELECT * FROM players WHERE username = ? AND status = 'active'", username);
    if (!player) return fail(res, 401, '没有这个用户名，新朋友请填邀请码注册');
    const time = Date.now();
    // 老玩家（PIN 上线前注册）首次在新环境登录：先补设 PIN
    if (!player.pinHash) return fail(res, 409, 'NEED_PIN_SETUP');
    if (player.pinLockUntil > time) {
      return fail(res, 429, 'PIN 错误次数过多，请 ' + Math.ceil((player.pinLockUntil - time) / 60000) + ' 分钟后再试');
    }
    if (hashPin(playerPinSalt(player), String(b.pin || '').trim()) !== player.pinHash) {
      const fails = player.pinFailCount + 1;
      const lock = fails >= 5 ? time + 10 * 60 * 1000 : 0;
      db.run('UPDATE players SET pinFailCount = ?, pinLockUntil = ? WHERE id = ?', fails, lock, player.id);
      return fail(res, 403, lock ? 'PIN 连续错误 5 次，已锁定 10 分钟' : 'PIN 不正确（' + fails + '/5）');
    }
    const token = db.transaction(() => {
      db.run('UPDATE players SET lastLoginAt = ?, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?', time, player.id);
      return newSession('user', player.id, time);
    });
    return ok(res, { token, player: publicPlayer(player) });
  }

  // 老玩家补设 PIN（仅当从未设置过；已被设置过的用户名无法借此绕过验证）
  if (pathname === '/api/auth/setup-pin' && method === 'POST') {
    const b = await readBody(req);
    const username = String(b.username ?? b.nickname ?? '').trim();
    const pin = String(b.pin || '').trim();
    if (!username) return fail(res, 400, '请输入用户名');
    if (!/^\d{4}$/.test(pin)) return fail(res, 400, 'PIN 需为 4 位数字');
    const player = db.get("SELECT * FROM players WHERE username = ? AND status = 'active'", username);
    if (!player) return fail(res, 404, '玩家不存在');
    if (player.pinHash) return fail(res, 403, '该用户名已设置过 PIN，请直接登录或联系房主重置');
    const time = Date.now();
    const salt = playerPinSalt(player);
    const token = db.transaction(() => {
      db.run('UPDATE players SET pinHash = ?, pinSalt = ?, lastLoginAt = ?, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?',
        hashPin(salt, pin), salt, time, player.id);
      return newSession('user', player.id, time);
    });
    return ok(res, { token, player: publicPlayer(player) });
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const b = await readBody(req);
    if (String(b.pin || '') !== startup.pin) return fail(res, 403, '管理员口令不正确');
    const token = db.transaction(() => newSession('admin', null, Date.now()));
    return ok(res, { token });
  }

  if ((pathname === '/api/auth/logout' || pathname === '/api/admin/logout') && method === 'POST') {
    const token = getToken(req, url);
    const role = pathname.startsWith('/api/admin/') ? 'admin' : 'user';
    if (token) {
      db.run('DELETE FROM sessions WHERE token = ? AND role = ?', token, role);
      closeStream(token);
    }
    return ok(res);
  }

  if (pathname === '/api/me' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (player) return ok(res, { player: publicPlayer(player), topRival: getTopRival(player.id) });
    return;
  }

  if (pathname === '/api/me/nickname' && method === 'POST') {
    if (!requireUser(req, url, res)) return;
    return fail(res, 400, '请在设置页使用「修改用户名」（每人 1 次机会）或「修改停车场名称」');
  }

  if (pathname === '/api/me/username' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    if (Number(player.usernameChanged || 0) >= 1) {
      return fail(res, 400, '每人仅有 1 次自助修改用户名的机会，如需再次修改请联系管理员');
    }
    const newUsername = String(b.username ?? b.nickname ?? '').trim().slice(0, 12);
    if (!newUsername) return fail(res, 400, '请输入新用户名（1–12 字）');
    if (newUsername === player.username) return fail(res, 400, '新用户名不能与当前用户名相同');
    if (db.get('SELECT 1 FROM players WHERE username = ? AND id != ?', newUsername, player.id)) {
      return fail(res, 409, '该用户名已被占用，请换一个');
    }
    const time = Date.now();
    db.transaction(() => {
      renamePlayerAccount(player, newUsername, { consumeSelfQuota: true, time });
    });
    const updated = db.get('SELECT * FROM players WHERE id = ?', player.id);
    sendSse({ type: 'refresh' });
    sendSse({ type: 'feed' });
    return ok(res, { player: publicPlayer(updated) });
  }

  if (pathname === '/api/me/park-name' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    if (player.nicknameChangedAt && time - player.nicknameChangedAt < PARK_NAME_COOLDOWN) {
      return fail(res, 429, '操作太快了，请稍等几秒再改');
    }
    const parkName = String(b.parkName ?? '').trim().slice(0, 16);
    db.run('UPDATE players SET parkName = ?, nicknameChangedAt = ? WHERE id = ?', parkName, time, player.id);
    sendSse({ type: 'refresh' });
    return ok(res, { player: publicPlayer({ ...player, parkName, nicknameChangedAt: time }) });
  }

  if (pathname === '/api/me/pin' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const time = Date.now();
    if (player.pinLockUntil > time) {
      return fail(res, 429, 'PIN 错误次数过多，请 ' + Math.ceil((player.pinLockUntil - time) / 60000) + ' 分钟后再试');
    }
    if (!player.pinHash) return fail(res, 400, '请先通过登录页设置初始 PIN');
    const oldPin = String(b.oldPin || '').trim();
    const newPin = String(b.newPin || '').trim();
    if (!/^\d{4}$/.test(newPin)) return fail(res, 400, '新 PIN 需为 4 位数字');
    if (oldPin === newPin) return fail(res, 400, '新 PIN 不能与当前 PIN 相同');
    const salt = playerPinSalt(player);
    if (hashPin(salt, oldPin) !== player.pinHash) {
      const fails = player.pinFailCount + 1;
      const lock = fails >= 5 ? time + 10 * 60 * 1000 : 0;
      db.run('UPDATE players SET pinFailCount = ?, pinLockUntil = ? WHERE id = ?', fails, lock, player.id);
      return fail(res, 403, lock ? '当前 PIN 连续错误 5 次，已锁定 10 分钟' : '当前 PIN 不正确（' + fails + '/5）');
    }
    db.transaction(() => {
      db.run('UPDATE players SET pinHash = ?, pinSalt = ?, pinFailCount = 0, pinLockUntil = 0 WHERE id = ?',
        hashPin(salt, newPin), salt, player.id);
    });
    return ok(res);
  }

  if (pathname === '/api/briefing' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    const since = player.lastSeenAt || player.lastLoginAt || player.createdAt;
    const tickets = db.all(`SELECT id, amount, counterpartyNickname, createdAt FROM ledger
      WHERE playerId = ? AND type = 'TICKET_FINE' AND amount < 0 AND createdAt > ?
      ORDER BY rowid DESC LIMIT 10`, player.id, since);
    const reports = db.all(`SELECT id, amount, counterpartyNickname, createdAt FROM ledger
      WHERE playerId = ? AND type = 'REPORT_FINE' AND amount < 0 AND createdAt > ?
      ORDER BY rowid DESC LIMIT 10`, player.id, since);
    const rewards = db.all(`SELECT id, amount, ref, createdAt FROM ledger
      WHERE playerId = ? AND type = 'REPORT_REWARD' AND createdAt > ?
      ORDER BY rowid DESC LIMIT 5`, player.id, since);
    const messages = db.all(`SELECT m.id, m."from" AS fromId, p.username AS "from", m.text, m.createdAt
      FROM messages m JOIN players p ON p.id = m."from"
      WHERE m."to" = ? AND m.createdAt > ? ORDER BY m.rowid DESC LIMIT 10`, player.id, since);
    const parkedOnMe = db.all(`SELECT s."index" AS slotIndex, c.playerId AS carOwnerId, p.username AS carOwnerNickname, c.modelId, c.parkedAt
      FROM cars c JOIN slots s ON s.id = c.parkedSlotId JOIN players p ON p.id = c.playerId
      WHERE s.playerId = ? AND c.playerId != ? AND c.parkedAt > ? ORDER BY c.parkedAt DESC`,
    player.id, player.id, since).map(r => ({
      slotIndex: r.slotIndex, carOwnerId: r.carOwnerId, carOwnerNickname: r.carOwnerNickname,
      modelName: modelOf(r).name, parkedAt: r.parkedAt
    }));
    const fullCars = db.all(`SELECT c.id, c.modelId, c.accruedCoin, c.settledMinutes, c.parkedAt, s."index" AS slotIndex,
      host.id AS hostId, host.username AS hostNickname, host.parkName AS hostParkName
      FROM cars c JOIN slots s ON s.id = c.parkedSlotId JOIN players host ON host.id = s.playerId
      WHERE c.playerId = ? AND c.parkedSlotId IS NOT NULL AND c.factor > 0
        AND (c.settledMinutes >= ? OR (? - c.parkedAt) >= ?)`,
    player.id, CAP_MINUTES, time, CAP_MINUTES * 60000).map(r => ({
      id: r.id, modelName: modelOf(r).name, accruedCoin: r.accruedCoin,
      slotIndex: r.slotIndex, hostId: r.hostId, hostNickname: r.hostNickname,
      hostDisplayParkName: displayParkName(r.hostNickname, r.hostParkName)
    }));
    const hasUpdates = Boolean(tickets.length || reports.length || rewards.length ||
      messages.length || parkedOnMe.length || fullCars.length);
    return ok(res, { since, hasUpdates, tickets, reports, rewards, messages, parkedOnMe, fullCars });
  }

  if (pathname === '/api/me/seen' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const lastSeenAt = Date.now();
    db.run('UPDATE players SET lastSeenAt = ? WHERE id = ?', lastSeenAt, player.id);
    return ok(res, { lastSeenAt });
  }

  if (pathname === '/api/announcement' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const latest = RELEASES[0] || null;
    const seenVersion = db.get('SELECT value FROM meta WHERE key = ?', 'releaseSeen:' + player.id)?.value || '';
    return ok(res, {
      latest,
      history: RELEASES,
      seenVersion,
      shouldShow: Boolean(latest && seenVersion !== latest.version)
    });
  }

  if (pathname === '/api/announcement/seen' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const reqVersion = String(b.version || RELEASES[0]?.version || '').trim();
    if (!reqVersion || !RELEASES.some(r => r.version === reqVersion)) {
      return fail(res, 400, '公告版本号无效');
    }
    db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', 'releaseSeen:' + player.id, reqVersion);
    return ok(res, { seenVersion: reqVersion });
  }

  if (pathname === '/api/me/expand-fleet' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const curCap = player.maxActiveCars || 2;
    const exp = nextFleetExpansion(curCap);
    if (!exp) {
      return fail(res, 400, '已解锁最高同时出车上限（' + MAX_ACTIVE_CARS_LIMIT + ' 辆）');
    }
    if (player.coins < exp.price) {
      return fail(res, 400, '金币不足，解锁第 ' + exp.next + ' 辆同时出车名额需要 ' + exp.price.toLocaleString('zh-CN') + ' 金币');
    }
    const time = Date.now();
    const coins = player.coins - exp.price;
    db.transaction(() => {
      db.run('UPDATE players SET coins = ?, maxActiveCars = ? WHERE id = ?', coins, exp.next, player.id);
      pushLedger(player.id, 'EXPAND_FLEET', -exp.price, 'active-' + exp.next, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('EXPAND_FLEET', player.id, player.username, null, null,
        `${player.username} 花费 ${exp.price.toLocaleString('zh-CN')} 金币解锁了第 ${exp.next} 辆同时出车名额，正式 ${exp.next} 车齐发！`, time);
    });
    sendSse({ type: 'feed' });
    return ok(res, { coins, maxActiveCars: exp.next, nextExpansion: nextFleetExpansion(exp.next) });
  }

  if (pathname === '/api/slots' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    purgeExpiredCars(time);
    const hotspots = getDailyHotspots(time);
    const hotspotSet = new Set(hotspots.map(h => h.id));
    const slots = allSlots(player.id, hotspotSet).sort((a, b) =>
      Number(b.ownerId === player.id) - Number(a.ownerId === player.id) ||
      a.ownerUsername.localeCompare(b.ownerUsername, 'zh') || a.index - b.index);
    const cooldownRows = db.all('SELECT hostId, untilAt FROM lot_cooldowns WHERE playerId = ? AND untilAt > ?', player.id, time);
    const lotCooldowns = Object.fromEntries(cooldownRows.map(r => [r.hostId, r.untilAt]));
    return ok(res, {
      slots, hotspots, hotspotMultiplier: HOTSPOT_MULTIPLIER, primeSlotMultiplier: PRIME_SLOT_MULTIPLIER,
      lotCooldowns, exitLotCooldownMs: EXIT_LOT_COOLDOWN_MS,
      ticketRule: {
        safeMinutes: SAFE_PARK_MINUTES, capMinutes: CAP_MINUTES, overtimeCapMinutes: OVERTIME_CAP_MINUTES,
        hostShare: TICKET_HOST_SHARE, extraShare: TICKET_EXTRA_SHARE,
        dailyFullLimit: TICKET_DAILY_FULL_LIMIT, cooldownSec: Math.round(TICKET_COOLDOWN / 1000),
        reportMinMinutes: Math.round(REPORT_MIN_PARKED / 60000),
        reportBigFishMinutes: Math.round(REPORT_BIG_FISH_MS / 60000),
        reportEarlyRate: REPORT_EARLY_FINE_RATE
      }
    });
  }

  if (pathname === '/api/shop' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    const eValue = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
    const invRows = db.all('SELECT itemId, qty, lastPaidPrice FROM player_items WHERE playerId = ?', player.id);
    const invMap = Object.fromEntries(invRows.map(r => [r.itemId, r]));
    const items = SHOP_ITEMS.map(item => {
      const periodKey = itemPeriodKey(item, time);
      const bought = db.get('SELECT coalesce(sum(qty), 0) AS c FROM shop_purchases WHERE playerId = ? AND itemId = ? AND periodKey = ?',
        player.id, item.id, periodKey).c;
      const inv = invMap[item.id] || { qty: 0, lastPaidPrice: 0 };
      const price = itemPriceForPlayer(item, eValue);
      return {
        ...item, price, qty: inv.qty, lastPaidPrice: inv.lastPaidPrice,
        boughtInPeriod: bought, remainingLimit: Math.max(0, item.limit - bought)
      };
    });
    return ok(res, {
      economyIndex: eValue,
      coneUnlockFee: Math.max(500, Math.round((eValue * 0.05) / 100) * 100),
      items
    });
  }

  if (pathname === '/api/shop/buy' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const item = ITEM_MAP[String(b.itemId || '')];
    if (!item) return fail(res, 400, '道具不存在');
    const time = Date.now();
    const eValue = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
    const price = itemPriceForPlayer(item, eValue);
    const periodKey = itemPeriodKey(item, time);
    const result = db.transaction(() => {
      const fresh = db.get('SELECT coins FROM players WHERE id = ?', player.id);
      if (fresh.coins < price) throw Object.assign(new Error('金币不足'), { status: 400 });
      const inv = db.get('SELECT qty FROM player_items WHERE playerId = ? AND itemId = ?', player.id, item.id);
      const curQty = inv?.qty || 0;
      if (curQty >= item.bagCap) throw Object.assign(new Error('背包已满（上限 ' + item.bagCap + ' 个）'), { status: 400 });
      const bought = db.get('SELECT coalesce(sum(qty), 0) AS c FROM shop_purchases WHERE playerId = ? AND itemId = ? AND periodKey = ?',
        player.id, item.id, periodKey).c;
      if (bought >= item.limit) {
        throw Object.assign(new Error((item.period === 'week' ? '本周' : '今日') + '限购已满（' + item.limit + ' 个）'), { status: 429 });
      }
      const coins = fresh.coins - price;
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      db.run(`INSERT INTO player_items (playerId, itemId, qty, lastPaidPrice) VALUES (?, ?, 1, ?)
        ON CONFLICT(playerId, itemId) DO UPDATE SET qty = qty + 1, lastPaidPrice = excluded.lastPaidPrice`,
      player.id, item.id, price);
      db.run('INSERT INTO shop_purchases (id, playerId, itemId, periodKey, qty, spent, createdAt) VALUES (?, ?, ?, ?, 1, ?, ?)',
        uid('sp'), player.id, item.id, periodKey, price, time);
      pushLedger(player.id, 'BUY_ITEM', -price, item.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return { coins, price, qty: curQty + 1, itemName: item.name };
    });
    return ok(res, result);
  }

  if (pathname === '/api/items/use' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const itemId = String(b.itemId || '');
    const item = ITEM_MAP[itemId];
    if (!item) return fail(res, 400, '道具不存在');
    const targetId = String(b.targetId || '');
    const extra = (b.extra && typeof b.extra === 'object') ? b.extra : {};
    const time = Date.now();
    const inv = db.get('SELECT qty, lastPaidPrice FROM player_items WHERE playerId = ? AND itemId = ?', player.id, itemId);
    if (!inv || inv.qty <= 0) return fail(res, 400, '背包中没有「' + item.name + '」');

    if (itemId === 'insure' || itemId === 'shield') {
      const car = db.get('SELECT * FROM cars WHERE id = ? AND playerId = ?', targetId, player.id);
      if (!car || !car.parkedSlotId) return fail(res, 400, '请选择一辆正在好友车场停放的自家车辆');
      const slot = db.get('SELECT * FROM slots WHERE id = ?', car.parkedSlotId);
      if (!slot || slot.playerId === player.id) return fail(res, 400, '自家车位不会挨贴条，无需使用该道具');
      const parkedMs = Math.max(0, time - car.parkedAt);
      if (itemId === 'insure' && parkedMs > INSURE_MAX_AGE_MS) {
        return fail(res, 400, '防破防违停险须在停入 1 小时内投保');
      }
      if (itemId === 'shield' && parkedMs > SHIELD_MAX_AGE_MS) {
        return fail(res, 400, '「你知道我爸是谁吗」须在停入 30 分钟内激活');
      }
      if (getActiveCarEffect(car.id, time)) {
        return fail(res, 409, '该车已挂载防护道具，同车不可叠加');
      }
      if (itemId === 'shield') {
        const pairKey = player.id + ':' + slot.playerId;
        const pairCd = db.get("SELECT expiresAt FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'SHIELD_CD' AND expiresAt > ?", pairKey, time);
        if (pairCd) {
          const leftH = Math.ceil((pairCd.expiresAt - time) / 3600000);
          return fail(res, 400, '同一好友车场 48 小时内只能触发一次金牌（还剩约 ' + leftH + ' 小时）');
        }
      }
      const effectType = itemId === 'insure' ? 'INSURE' : 'SHIELD';
      const expiresAt = itemId === 'insure' ? (car.parkedAt + 24 * 3600 * 1000) : (car.parkedAt + CAP_MINUTES * 60000);
      db.transaction(() => {
        db.run('UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = ? AND qty > 0', player.id, itemId);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'car', ?, ?, ?, ?, ?, ?)`,
        uid('ef'), car.id, player.id, effectType, JSON.stringify({ lastPaidPrice: inv.lastPaidPrice }), expiresAt, time);
      });
      return ok(res, { itemId, carId: car.id, effectType, expiresAt });
    }

    if (itemId === 'cone') {
      const slot = db.get('SELECT * FROM slots WHERE id = ?', targetId);
      if (!slot) return fail(res, 400, '车位不存在');
      if (slot.playerId === player.id) return fail(res, 400, '不能给自己家车位插反光锥');
      if (db.get('SELECT 1 FROM cars WHERE parkedSlotId = ?', slot.id)) return fail(res, 409, '只能锁空车位');
      if (getActiveSlotCone(slot.id, time)) return fail(res, 409, '该车位已被施工锁定');
      const hostSlots = db.all('SELECT id FROM slots WHERE playerId = ?', slot.playerId);
      if (hostSlots.some(s => getActiveSlotCone(s.id, time))) {
        return fail(res, 409, '每位好友同时最多被锁 1 个车位');
      }
      const hostCdKey = 'cone:' + slot.playerId;
      const hostCd = db.get("SELECT expiresAt FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'CONE_HOST_CD' AND expiresAt > ?", hostCdKey, time);
      if (hostCd) {
        return fail(res, 429, '该好友 24 小时内已被锁过 1 次，放他一马吧');
      }
      const msg = String(extra.message || '').trim().slice(0, 24) || '今日铺沥青，闲人免进！';
      const host = db.get('SELECT username FROM players WHERE id = ?', slot.playerId);
      const expiresAt = time + CONE_DURATION_MS;
      db.transaction(() => {
        db.run('UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = ? AND qty > 0', player.id, itemId);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'slot', ?, ?, 'CONE', ?, ?, ?)`,
        uid('ef'), slot.id, player.id, JSON.stringify({ byUsername: player.username, message: msg }), expiresAt, time);
        db.run("DELETE FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'CONE_HOST_CD'", hostCdKey);
        db.run(`INSERT INTO active_effects (id, scopeType, targetId, ownerId, effectType, payloadJson, expiresAt, createdAt)
          VALUES (?, 'pair', ?, ?, 'CONE_HOST_CD', '{}', ?, ?)`,
        uid('ef'), hostCdKey, player.id, time + CONE_HOST_CD_MS, time);
        pushFeed('CONE_LOCK', player.id, player.username, slot.playerId, host?.username || null,
          `${player.username} 往 ${host?.username || '好友'} 的 ${slot.index + 1} 号位砸了路霸反光锥：「${msg}」`, time);
      });
      sendSse({ type: 'refresh' });
      sendSse({ type: 'feed' });
      return ok(res, { itemId, slotId: slot.id, expiresAt, message: msg });
    }

    if (itemId === 'bounty') {
      const slot = db.get('SELECT * FROM slots WHERE id = ?', targetId);
      if (!slot) return fail(res, 400, '车位不存在');
      if (slot.playerId === player.id) return fail(res, 400, '自家车位请直接贴条');
      const car = db.get('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
      if (!car) return fail(res, 409, '车位上没有车辆');
      if (car.playerId === player.id) return fail(res, 400, '不能举报自己的车');
      const parkedMs = time - car.parkedAt;
      if (parkedMs < BOUNTY_MIN_PARKED_MS) {
        const left = Math.ceil((BOUNTY_MIN_PARKED_MS - parkedMs) / 60000);
        return fail(res, 400, '随手拍加急单需停满 5 小时才可用（还差 ' + left + ' 分钟）');
      }
      const isBigFish = parkedMs >= REPORT_BIG_FISH_MS;
      const result = db.transaction(() => {
        db.run('UPDATE player_items SET qty = qty - 1 WHERE playerId = ? AND itemId = ? AND qty > 0', player.id, itemId);
        const shieldRes = triggerShieldEscape(slot, car, player, time, 'report');
        if (shieldRes) return { shielded: true, ...shieldRes };
        const income = settleToWallet(car, time);
        const carEffect = getActiveCarEffect(car.id, time);
        const base = ticketPenalty(car, time).amount;
        const scaled = isBigFish ? base : Math.round(base * REPORT_EARLY_FINE_RATE);
        const { fine: amount, insured } = applyInsuranceDiscount(scaled, modelOf(car), carEffect);
        const carOwner = db.get('SELECT username FROM players WHERE id = ?', car.playerId);
        const paidRef = inv.lastPaidPrice || itemPriceForPlayer(item, fleetEconomyIndex(player.id, player.maxActiveCars || 2));
        const informantFee = Math.min(Math.floor(amount * 0.30), Math.round(paidRef * 3));
        const maxPoolPayout = Math.max(0, Math.floor(amount * REPORT_POOL_RETURN_RATE) - informantFee);
        const poolBasis = Math.floor(maxPoolPayout / REPORT_POOL_RETURN_RATE);
        if (amount > 0) {
          db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
          pushLedger(car.playerId, 'REPORT_FINE', -amount, car.id, time, player.username);
        }
        if (informantFee > 0) {
          db.run('UPDATE players SET coins = coins + ? WHERE id = ?', informantFee, player.id);
          pushLedger(player.id, 'BOUNTY_REWARD', informantFee, car.id, time, carOwner?.username || null);
        }
        pushFeed('BIG_REPORT', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 使用「随手拍加急单」拿下 ${carOwner?.username || '好友'} 的 ${modelOf(car).name}，现场赚取线人费 ${informantFee.toLocaleString('zh-CN')} 金币！`, time);
        recordExitCooldown(car.playerId, slot.playerId, time);
        recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'report');
        releaseCar(car.id);
        db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
        db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount) VALUES (?, ?, ?, ?, ?, ?, ?)',
          uid('rb'), player.id, car.playerId, slot.playerId, slot.id, time, poolBasis);
        trimHistory('ledger', LEDGER_MAX_ROWS);
        return { shielded: false, fine: amount, informantFee, insured, income };
      });
      const event = { ...movement(slot, car, 'out', result.shielded ? 'shield' : 'report'), by: player.username };
      sendSse(event);
      if (result.shielded) {
        sendSse({ type: 'ticketed', reason: 'shield', by: player.username, modelName: event.model.name,
          fine: 0, income: result.income, message: '【你知道我爸是谁吗】免罚触发，车辆已自动平安回库！' }, car.playerId);
      } else {
        sendSse({ type: 'ticketed', by: player.username + '（随手拍）', fine: result.fine, income: result.income,
          message: result.insured ? '违停保单生效帮你砍掉了 60% 罚单！' : '你的车被随手拍加急单举报赶走' }, car.playerId);
      }
      sendSse({ type: 'feed' });
      return ok(res, { ...result, event });
    }
  }

  if (pathname === '/api/slots/unlock' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const slot = db.get('SELECT * FROM slots WHERE id = ?', String(b.slotId || ''));
    if (!slot) return fail(res, 400, '车位不存在');
    if (slot.playerId !== player.id) return fail(res, 403, '只能拆除自己车位的反光锥');
    const time = Date.now();
    const cone = getActiveSlotCone(slot.id, time);
    if (!cone) return fail(res, 404, '该车位没有施工反光锥');
    const mode = b.mode === 'paid' ? 'paid' : 'free';
    if (mode === 'free') {
      if (time - cone.createdAt < CONE_FREE_KICK_MS) {
        const leftMin = Math.ceil((CONE_FREE_KICK_MS - (time - cone.createdAt)) / 60000);
        return fail(res, 400, '反光锥放满 1 小时后可免费踢飞（还差 ' + leftMin + ' 分钟）');
      }
      db.run('DELETE FROM active_effects WHERE id = ?', cone.id);
      sendSse({ type: 'refresh' });
      return ok(res, { fee: 0 });
    }
    const fee = Math.max(500, Math.round((fleetEconomyIndex(player.id, player.maxActiveCars || 2) * 0.05) / 100) * 100);
    if (player.coins < fee) return fail(res, 400, '金币不足，拆桩需 ' + fee.toLocaleString('zh-CN') + ' 金币');
    const coins = player.coins - fee;
    db.transaction(() => {
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      db.run('DELETE FROM active_effects WHERE id = ?', cone.id);
      pushLedger(player.id, 'CONE_UNLOCK', -fee, slot.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
    });
    sendSse({ type: 'refresh' });
    return ok(res, { fee, coins });
  }

  if (pathname === '/api/parking-history' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const list = db.all(`SELECT id, slotIndex, visitorId, visitorUsername, modelId, parkedAt, leftAt,
      durationMin, earnedCoin, fineAmount, exitReason
      FROM parking_history WHERE hostId = ? ORDER BY leftAt DESC, rowid DESC LIMIT 50`, player.id)
      .map(r => ({ ...r, modelName: modelOf(r).name }));
    return ok(res, { list });
  }

  if (pathname === '/api/park' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const time = Date.now();
    purgeExpiredCars(time);
    const car = db.get('SELECT * FROM cars WHERE id = ? AND playerId = ?', String(b.carId || ''), player.id);
    if (!car) return fail(res, 400, '没有这辆车（或活动体验车已到期回收）');
    if (car.parkedSlotId) return fail(res, 409, '这辆车已经停着了');
    const slot = db.get('SELECT * FROM slots WHERE id = ?', String(b.slotId || ''));
    if (!slot) return fail(res, 400, '车位不存在');
    if (db.get('SELECT 1 FROM cars WHERE parkedSlotId = ?', slot.id)) return fail(res, 409, '车位已被占用');
    const cone = getActiveSlotCone(slot.id, time);
    if (cone) return fail(res, 409, '该车位已被路霸反光锥锁定：「' + cone.message + '」');
    const activeCount = db.get('SELECT count(*) AS c FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id).c;
    const maxActive = player.maxActiveCars || 2;
    if (activeCount >= maxActive) {
      const nextExp = nextFleetExpansion(maxActive);
      return fail(res, 409, '同时最多派出 ' + maxActive + ' 辆车' + (nextExp ? '（可在车库解锁第 ' + nextExp.next + ' 辆出车名额）' : ''));
    }
    const self = slot.playerId === player.id;
    if (!self) {
      const cd = db.get('SELECT untilAt FROM lot_cooldowns WHERE playerId = ? AND hostId = ?', player.id, slot.playerId);
      if (cd && cd.untilAt > time) {
        const leftSec = Math.ceil((cd.untilAt - time) / 1000);
        const min = Math.floor(leftSec / 60);
        const sec = leftSec % 60;
        const leftText = min > 0 ? (min + ' 分 ' + (sec ? sec + ' 秒' : '')) : (sec + ' 秒');
        return fail(res, 400, '刚从该停车场驶离，需冷却 ' + leftText + ' 后才能再次停入');
      }
    } else if (car.lastSlotId === slot.id && time - car.lastParkAt < PARK_COOLDOWN) {
      return fail(res, 400, '同一车位 60 秒冷却中');
    }
    const bonusPct = pokedexBonusPct(parseUnlocked(player.unlockedModels).length);
    const isHotspot = !self && getDailyHotspots(time).some(h => h.id === slot.playerId);
    const isPrime = !self && slot.index === PRIME_SLOT_INDEX;
    const slotMult = (isHotspot ? HOTSPOT_MULTIPLIER : 1) * (isPrime ? PRIME_SLOT_MULTIPLIER : 1);
    const factor = self ? 0 : Math.round(10000 * (1 + bonusPct / 100) * slotMult);
    const msg = String(b.message || '').trim().slice(0, 40);
    db.transaction(() => {
      db.run(`UPDATE cars SET parkedSlotId = ?, parkedAt = ?, lastSettleAt = ?, settledMinutes = 0,
        accruedCoin = 0, factor = ?, lastSlotId = ?, lastParkAt = ? WHERE id = ?`,
      slot.id, time, time, factor, slot.id, time, car.id);
      if (!self && msg) {
        db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)',
          uid('m'), player.id, slot.playerId, '【借停】' + msg, time);
        trimHistory('messages', MESSAGES_MAX_ROWS);
      }
    });
    const event = { ...movement(slot, car, 'in', 'park'), by: player.username, message: !self ? msg : '' };
    sendSse(event);
    return ok(res, { self, isHotspot, isPrime, factor, event });
  }

  if (pathname === '/api/unpark' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const result = db.transaction(() => {
      const car = db.get('SELECT * FROM cars WHERE id = ? AND playerId = ?', String(b.carId || ''), player.id);
      if (!car?.parkedSlotId) throw Object.assign(new Error('找不到这辆正在停放的车'), { status: 409 });
      if (b.slotId && b.slotId !== car.parkedSlotId) throw Object.assign(new Error('车辆位置已变化，请刷新'), { status: 409 });
      const returned = unparkCar(car, Date.now(), player.username);
      if (returned.income) trimHistory('ledger', LEDGER_MAX_ROWS);
      return returned;
    });
    sendSse(result.event);
    return ok(res, result);
  }

  if (pathname === '/api/unpark-all' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const result = db.transaction(() => {
      const time = Date.now();
      const cars = db.all('SELECT * FROM cars WHERE playerId = ? AND parkedSlotId IS NOT NULL', player.id);
      const events = [];
      let income = 0;
      for (const car of cars) {
        const returned = unparkCar(car, time, player.username);
        income += returned.income;
        events.push(returned.event);
      }
      if (income) trimHistory('ledger', LEDGER_MAX_ROWS);
      return { count: events.length, income, events };
    });
    for (const event of result.events) sendSse(event);
    return ok(res, result);
  }

  if (pathname === '/api/ticket' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const slot = db.get('SELECT * FROM slots WHERE id = ?', String(b.slotId || ''));
    if (!slot) return fail(res, 400, '车位不存在');
    if (slot.playerId !== player.id) return fail(res, 403, '只能贴自己车位的条');
    const car = db.get('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
    if (!car || (b.carId && b.carId !== car.id)) return fail(res, 409, '车位上的车辆已变化');
    if (car.playerId === player.id) return fail(res, 400, '自己的车可以直接取回');
    const time = Date.now();
    if (time - car.parkedAt < SAFE_PARK_MINUTES * 60000) {
      const left = Math.ceil((SAFE_PARK_MINUTES * 60000 - (time - car.parkedAt)) / 60000);
      return fail(res, 400, '落位保护期内（10 分钟）不可贴条，还差 ' + left + ' 分钟');
    }
    if (slot.lastTicketAt && time - slot.lastTicketAt < TICKET_COOLDOWN) {
      const leftSec = Math.ceil((TICKET_COOLDOWN - (time - slot.lastTicketAt)) / 1000);
      return fail(res, 400, '贴条冷却中（还剩 ' + leftSec + ' 秒）');
    }
    const msg = String(b.message || '').trim().slice(0, 80);
    const todayKey = localDayKey(time);
    const prevTicketCount = player.dailyTicketDay === todayKey ? (player.dailyTicketCount || 0) : 0;
    const shareRate = prevTicketCount < TICKET_DAILY_FULL_LIMIT ? TICKET_HOST_SHARE : TICKET_EXTRA_SHARE;
    const txRes = db.transaction(() => {
      const shieldRes = triggerShieldEscape(slot, car, player, time, 'ticket');
      if (shieldRes) {
        db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
        return { shielded: true, ...shieldRes };
      }
      const income = settleToWallet(car, time);
      const carEffect = getActiveCarEffect(car.id, time);
      const rawAmount = ticketPenalty(car, time).amount;
      const { fine: amount, insured } = applyInsuranceDiscount(rawAmount, modelOf(car), carEffect);
      const hostReward = Math.floor(amount * shareRate);
      const taxBurned = Math.max(0, amount - hostReward);
      const carOwner = db.get('SELECT username FROM players WHERE id = ?', car.playerId);
      if (amount > 0) {
        db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
        pushLedger(car.playerId, 'TICKET_FINE', -amount, car.id, time, player.username);
      }
      if (hostReward > 0) {
        db.run('UPDATE players SET coins = coins + ? WHERE id = ?', hostReward, player.id);
        pushLedger(player.id, 'TICKET_FINE', hostReward, car.id, time, carOwner.username);
      }
      db.run('UPDATE players SET dailyTicketCount = ?, dailyTicketDay = ? WHERE id = ?',
        prevTicketCount + 1, todayKey, player.id);
      if (msg) {
        db.run('INSERT INTO messages VALUES (?, ?, ?, ?, ?)', uid('m'), player.id, car.playerId, msg, time);
        trimHistory('messages', MESSAGES_MAX_ROWS);
      }
      const topRival = getTopRival(player.id);
      const isRevenge = Boolean(topRival && topRival.id === car.playerId && amount >= BIG_FINE_FEED_THRESHOLD);
      if (isRevenge) {
        pushFeed('REVENGE_TICKET', player.id, player.username, car.playerId, carOwner?.username || null,
          `⚔️ 君子报仇！${player.username} 反手给头号宿敌 ${carOwner?.username || '好友'} 的 ${modelOf(car).name} 贴了大条（罚金 ${amount.toLocaleString('zh-CN')}，到手 ${hostReward.toLocaleString('zh-CN')}）！`, time);
      } else if (amount >= BIG_FINE_FEED_THRESHOLD) {
        pushFeed('BIG_TICKET', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 给 ${carOwner?.username || '好友'} 的 ${modelOf(car).name} 贴了大条（罚金 ${amount.toLocaleString('zh-CN')}，到手 ${hostReward.toLocaleString('zh-CN')}）`, time);
      }
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'ticket');
      releaseCar(car.id);
      db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return { shielded: false, amount, hostReward, taxBurned, insured, isRevenge, income };
    });
    if (txRes.shielded) {
      const event = { ...movement(slot, car, 'out', 'shield'), by: player.username };
      sendSse(event);
      sendSse({ type: 'ticketed', reason: 'shield', by: player.username, modelName: event.model.name,
        fine: 0, income: txRes.income, message: '【你知道我爸是谁吗】生效，车辆已免罚平安回库！' }, car.playerId);
      sendSse({ type: 'feed' });
      return ok(res, {
        shielded: true, fine: 0, hostReward: txRes.consolation, consolation: txRes.consolation,
        income: txRes.income, event, dailyTicketCount: prevTicketCount, dailyTicketLimit: TICKET_DAILY_FULL_LIMIT
      });
    }
    const { amount: fine, hostReward, taxBurned, insured, isRevenge, income } = txRes;
    const event = { ...movement(slot, car, 'out', 'ticket'), by: player.username };
    sendSse(event);
    sendSse({ type: 'ticketed', reason: 'ticket', by: player.username, modelName: event.model.name,
      fine, income, message: (insured ? '【违停险减免60%】' : '') + msg }, car.playerId);
    if (fine >= BIG_FINE_FEED_THRESHOLD) sendSse({ type: 'feed' });
    return ok(res, {
      shielded: false, insured, isRevenge, fine, hostReward, taxBurned, income, event,
      dailyTicketCount: prevTicketCount + 1, dailyTicketLimit: TICKET_DAILY_FULL_LIMIT
    });
  }

  // 举报：满 3 小时可举报（3–6h 按 85% 罚金，6h+ 大肥鱼全额/超时罚金），罚金充公并计入次日充公贡献分红池
  if (pathname === '/api/report' && method === 'POST') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const b = await readBody(req);
    const slot = db.get('SELECT * FROM slots WHERE id = ?', String(b.slotId || ''));
    if (!slot) return fail(res, 400, '车位不存在');
    if (slot.playerId === player.id) return fail(res, 400, '自家车位请直接贴条');
    const car = db.get('SELECT * FROM cars WHERE parkedSlotId = ?', slot.id);
    if (!car || (b.carId && b.carId !== car.id)) return fail(res, 409, '车位上的车辆已变化');
    if (car.playerId === player.id) return fail(res, 400, '不能举报自己的车');
    const time = Date.now();
    const parkedMs = time - car.parkedAt;
    if (parkedMs < REPORT_MIN_PARKED) {
      const left = Math.ceil((REPORT_MIN_PARKED - parkedMs) / 60000);
      return fail(res, 400, '该车停放未满 3 小时（还差 ' + left + ' 分钟）');
    }
    const dayStart = new Date(time); dayStart.setHours(0, 0, 0, 0);
    const usedToday = db.get("SELECT count(*) AS c FROM reports WHERE reporterId = ? AND createdAt >= ? AND id NOT LIKE 'rb_%'",
      player.id, dayStart.getTime()).c;
    const isBigFish = parkedMs >= REPORT_BIG_FISH_MS;
    const txRes = db.transaction(() => {
      const shieldRes = triggerShieldEscape(slot, car, player, time, 'report');
      if (shieldRes) {
        db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
        return { shielded: true, ...shieldRes };
      }
      const income = settleToWallet(car, time);
      const carEffect = getActiveCarEffect(car.id, time);
      const base = ticketPenalty(car, time).amount;
      const scaled = isBigFish ? base : Math.round(base * REPORT_EARLY_FINE_RATE);
      const { fine: amount, insured } = applyInsuranceDiscount(scaled, modelOf(car), carEffect);
      const carOwner = db.get('SELECT username FROM players WHERE id = ?', car.playerId);
      if (amount > 0) {
        db.run('UPDATE players SET coins = coins - ? WHERE id = ?', amount, car.playerId);
        pushLedger(car.playerId, 'REPORT_FINE', -amount, car.id, time, player.username);
      }
      if (usedToday + 1 === REPORT_STREAK_MILESTONE) {
        pushFeed('REPORT_STREAK', player.id, player.username, null, null,
          `${player.username} 今日已完成 ${REPORT_STREAK_MILESTONE} 次举报，达成社区秩序五杀！`, time);
      } else if (amount >= BIG_FINE_FEED_THRESHOLD) {
        pushFeed('BIG_REPORT', player.id, player.username, car.playerId, carOwner?.username || null,
          `${player.username} 举报了 ${carOwner?.username || '好友'} 的${isBigFish ? '大肥鱼 ' : '超时 '}${modelOf(car).name}，${amount.toLocaleString('zh-CN')} 金币充公入池`, time);
      }
      recordExitCooldown(car.playerId, slot.playerId, time);
      recordParkingHistory(slot, car, carOwner?.username || '好友', time, income, amount, 'report');
      releaseCar(car.id);
      db.run('UPDATE slots SET lastTicketAt = ? WHERE id = ?', time, slot.id);
      db.run('INSERT INTO reports (id, reporterId, carOwnerId, hostId, slotId, createdAt, fineAmount) VALUES (?, ?, ?, ?, ?, ?, ?)',
        uid('r'), player.id, car.playerId, slot.playerId, slot.id, time, amount);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return { shielded: false, amount, insured, income };
    });
    if (txRes.shielded) {
      const event = { ...movement(slot, car, 'out', 'shield'), by: player.username };
      sendSse(event);
      sendSse({ type: 'ticketed', reason: 'shield', by: player.username, modelName: event.model.name,
        fine: 0, income: txRes.income, message: '【你知道我爸是谁吗】生效，车辆已免罚平安回库！' }, car.playerId);
      sendSse({ type: 'feed' });
      return ok(res, {
        shielded: true, fine: 0, consolation: txRes.consolation, income: txRes.income,
        isBigFish, event, todayCount: usedToday, creditsLeft: null
      });
    }
    const { amount: fine, insured, income } = txRes;
    const event = { ...movement(slot, car, 'out', 'report'), by: player.username };
    sendSse(event);
    sendSse({ type: 'ticketed', by: player.username + '（举报）', fine, income,
      message: insured ? '违停保单生效帮你砍掉了 60% 罚单！' : '你的车被其他玩家举报赶走，罚款已充公进入次日奖池' }, car.playerId);
    if (usedToday + 1 === REPORT_STREAK_MILESTONE || fine >= BIG_FINE_FEED_THRESHOLD) sendSse({ type: 'feed' });
    return ok(res, { shielded: false, insured, fine, income, isBigFish, event, todayCount: usedToday + 1, creditsLeft: null });
  }

  if (pathname === '/api/cars' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    purgeExpiredCars(Date.now());
    const cars = db.all(carsWithContext + ' WHERE c.playerId = ? ORDER BY c.createdAt, c.id', player.id).map(carView);
    const maxActiveCars = player.maxActiveCars || 2;
    return ok(res, {
      cars, models: MODELS, baseRate: BASE_RATE,
      maxPerModel: MAX_PER_MODEL, sellRefundRate: SELL_REFUND_RATE,
      slot3Price: SLOT3_PRICE, fleetExpansions: FLEET_EXPANSIONS,
      maxActiveCars, maxActiveCarsLimit: MAX_ACTIVE_CARS_LIMIT,
      nextExpansion: nextFleetExpansion(maxActiveCars)
    });
  }

  if (pathname === '/api/cars/buy' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const model = MODELS.find(m => m.id === b.modelId);
    if (!model) return fail(res, 400, '车型不存在');
    if (countCars(player.id, model.id) >= MAX_PER_MODEL) return fail(res, 400, '同一种车最多拥有 ' + MAX_PER_MODEL + ' 辆');
    if (player.coins < model.price) return fail(res, 400, '金币不够');
    const time = Date.now();
    const coins = player.coins - model.price;
    db.transaction(() => {
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      createCar(player.id, model.id, time);
      pushLedger(player.id, 'BUY_CAR', -model.price, model.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('BUY_CAR', player.id, player.username, null, null,
        `${player.username} 花费 ${model.price.toLocaleString('zh-CN')} 金币喜提 ${model.name}`, time);
    });
    sendSse({ type: 'feed' });
    return ok(res, { coins });
  }

  if (pathname === '/api/cars/sell' && method === 'POST') {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const carId = String(b.carId || '');
    const result = db.transaction(() => {
      const car = db.get('SELECT * FROM cars WHERE id = ? AND playerId = ?', carId, player.id);
      if (!car) throw Object.assign(new Error('没有这辆车'), { status: 400 });
      if (car.expiresAt > 0) throw Object.assign(new Error('活动体验车不可二手卖出'), { status: 400 });
      if (car.parkedSlotId) throw Object.assign(new Error('车辆正在停放中，请先开回车库再卖出'), { status: 409 });
      const totalPermanent = db.get('SELECT count(*) AS count FROM cars WHERE playerId = ? AND expiresAt = 0', player.id).count;
      if (totalPermanent <= 1) throw Object.assign(new Error('至少保留 1 辆永久车辆，无法卖出'), { status: 400 });
      const model = modelOf(car);
      const refund = Math.floor(model.price * SELL_REFUND_RATE);
      const time = Date.now();
      const coins = db.get('SELECT coins FROM players WHERE id = ?', player.id).coins + refund;
      db.run('DELETE FROM cars WHERE id = ?', car.id);
      db.run('UPDATE players SET coins = ? WHERE id = ?', coins, player.id);
      pushLedger(player.id, 'SELL_CAR', refund, model.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      pushFeed('SELL_CAR', player.id, player.username, null, null,
        `${player.username} 二手卖出一辆 ${model.name}，回收 ${refund.toLocaleString('zh-CN')} 金币`, time);
      return { coins, refund, modelName: model.name };
    });
    sendSse({ type: 'feed' });
    return ok(res, result);
  }

  if (pathname === '/api/leaderboard' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    purgeExpiredCars(Date.now());
    const players = db.all("SELECT id, username, parkName, coins, maxActiveCars, createdAt FROM players WHERE status = 'active'");
    const withAsset = players.map(p => {
      const fleetAsset = fleetLicenseAssetValue(p.maxActiveCars);
      const permCars = db.all('SELECT modelId FROM cars WHERE playerId = ? AND expiresAt = 0', p.id);
      const asset = p.coins + fleetAsset + permCars.reduce((sum, c) => sum + modelOf(c).price, 0);
      const models = permCars.map(modelOf);
      const best = models.sort((x, y) => y.price - x.price)[0] || MODELS[0];
      return {
        id: p.id, username: p.username, nickname: p.username, parkName: p.parkName || '',
        coins: p.coins, asset, bestModel: best.name, createdAt: p.createdAt
      };
    });
    const cash = [...withAsset].sort((a, b) => b.coins - a.coins || a.createdAt - b.createdAt)
      .slice(0, 20).map((p, i) => ({ ...p, rank: i + 1 }));
    const asset = [...withAsset].sort((a, b) => b.asset - a.asset || a.createdAt - b.createdAt)
      .slice(0, 20).map((p, i) => ({ ...p, rank: i + 1 }));
    const now = new Date();
    const y = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const yStart = new Date(y.getFullYear(), y.getMonth(), y.getDate()).getTime();
    const yKey = localDayKey(y.getTime());
    const topReports = db.all(`SELECT p.id, p.username, count(*) AS c, coalesce(sum(r.fineAmount), 0) AS totalFine FROM reports r
      JOIN players p ON p.id = r.reporterId
      WHERE r.createdAt >= ? AND r.createdAt < ? AND p.status = 'active' GROUP BY r.reporterId
      ORDER BY totalFine DESC, c DESC, min(r.createdAt) LIMIT 10`, yStart, yStart + 24 * 60 * 60 * 1000);
    const rewardRows = db.all("SELECT playerId, amount FROM ledger WHERE type = 'REPORT_REWARD' AND ref = ?", 'daily-' + yKey);
    const rewardMap = Object.fromEntries(rewardRows.map(row => [row.playerId, row.amount]));
    const reports = topReports.map((row, i) => ({
      id: row.id, username: row.username, nickname: row.username, rank: i + 1,
      reports: row.c, totalFine: row.totalFine, reward: rewardMap[row.id] || 0
    }));
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const todayReports = db.all(`SELECT p.id, p.username, count(*) AS c, coalesce(sum(r.fineAmount), 0) AS totalFine FROM reports r
      JOIN players p ON p.id = r.reporterId
      WHERE r.createdAt >= ? AND p.status = 'active' GROUP BY r.reporterId
      ORDER BY totalFine DESC, c DESC, min(r.createdAt) LIMIT 10`, todayStart).map((row, i) => ({
      id: row.id, username: row.username, nickname: row.username, rank: i + 1,
      reports: row.c, totalFine: row.totalFine
    }));
    const todayPool = db.get('SELECT coalesce(sum(fineAmount), 0) AS s FROM reports WHERE createdAt >= ?', todayStart).s;
    const myReportsToday = db.get('SELECT count(*) AS c FROM reports WHERE reporterId = ? AND createdAt >= ?',
      player.id, todayStart).c;
    return ok(res, {
      cash, asset, reports, todayReports, todayPool,
      myReportsToday, reportDailyLimit: null
    });
  }

  if (pathname === '/api/feed' && method === 'GET') {
    if (!requireUser(req, url, res)) return;
    const now = Date.now();
    const pinnedRow = db.get(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
      FROM feed WHERE type = 'WEEKLY_REPORT' AND createdAt >= ? ORDER BY rowid DESC LIMIT 1`, now - WEEKLY_REPORT_PIN_MS);
    const rows = db.all(`SELECT id, type, actorId, actorNickname, targetId, targetNickname, text, createdAt
      FROM feed ORDER BY rowid DESC LIMIT 30`);
    const list = [];
    if (pinnedRow) list.push({ ...pinnedRow, pinned: true });
    for (const r of rows) {
      if (pinnedRow && r.id === pinnedRow.id) continue;
      list.push({ ...r, pinned: false });
    }
    return ok(res, { list });
  }

  if (pathname === '/api/ledger' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const list = db.all(`SELECT id, type, amount, createdAt, counterpartyNickname FROM ledger
      WHERE playerId = ? ORDER BY rowid DESC LIMIT 100`, player.id);
    return ok(res, { list });
  }

  if (pathname === '/api/messages' && method === 'GET') {
    const player = requireUser(req, url, res);
    if (!player) return;
    const list = db.all(`SELECT m.id, m."from" AS fromId, p.username AS "from", m.text, m.createdAt
      FROM messages m JOIN players p ON p.id = m."from" WHERE m."to" = ? ORDER BY m.rowid DESC LIMIT 20`, player.id);
    return ok(res, { list });
  }

  if (pathname === '/api/events' && method === 'GET') {
    if (!requireUser(req, url, res)) return;
    const session = findSession(req, url);
    closeStream(session.token);
    if (streams.size >= 49) return fail(res, 429, '实时连接数已满');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('event: ping\ndata: connected\n\n');
    streams.set(res, session);
    res.on('close', () => streams.delete(res));
    return;
  }

  if (pathname === '/api/admin/invites' && method === 'POST') {
    const b = await readBody(req);
    if (!requireAdmin(req, url, res)) return;
    const count = Math.min(50, Math.max(1, Math.trunc(Number(b.count)) || 1));
    const codes = db.transaction(() => seedInvites(count, Date.now()));
    return ok(res, { codes });
  }

  if (pathname === '/api/admin/overview' && method === 'GET') {
    if (!requireAdmin(req, url, res)) return;
    purgeExpiredCars(Date.now());
    const players = db.all(`SELECT p.id, p.username, p.username AS nickname, p.parkName, p.usernameChanged, p.coins, p.maxActiveCars, p.createdAt,
      (SELECT count(*) FROM cars c WHERE c.playerId = p.id) AS carCount,
      (SELECT count(*) FROM cars c WHERE c.playerId = p.id AND c.expiresAt > 0) AS tempCarCount,
      (SELECT count(*) FROM slots s JOIN cars c ON c.parkedSlotId = s.id WHERE s.playerId = p.id) AS usedSlots
      FROM players p ORDER BY p.createdAt, p.id`);
    const invites = db.all('SELECT code, usedBy, expiresAt FROM invites WHERE usedBy IS NOT NULL OR expiresAt > ? ORDER BY rowid', Date.now());
    return ok(res, { players, slots: allSlots(), invites, models: MODELS, maxPerModel: MAX_PER_MODEL });
  }

  if (method === 'POST') {
    const match = pathname.match(/^\/api\/admin\/players\/([^/]+)\/(reset|delete|adjust|gift|rename)$/);
    if (pathname === '/api/admin/players/batch' || pathname === '/api/admin/reset-pin' || match) {
      if (!requireAdmin(req, url, res)) return;
      const b = await readBody(req);
      if (match) return managePlayers(res, match[2], [match[1]], b);
      if (pathname === '/api/admin/reset-pin') return managePlayers(res, 'reset-pin', [b.playerId], b);
      return managePlayers(res, b.action, b.playerIds, b);
    }
  }

  if (pathname === '/api/admin/settle' && method === 'POST') {
    if (!requireAdmin(req, url, res)) return;
    settle();
    return ok(res);
  }

  return fail(res, 404, '接口不存在');
}

// ---------------- 静态文件 ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon'
};

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) return fail(res, 403, '禁止访问');
  fs.readFile(full, (err, data) => {
    if (err) return fail(res, 404, '页面不存在');
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.webp' ? 'public, max-age=604800' : 'no-cache'
    });
    res.end(data);
  });
}

// ---------------- 启动 ----------------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (url.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
    } else {
      serveStatic(res, url.pathname);
    }
  } catch (e) {
    if (!e.status) console.error('[error]', e);
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : '服务器开小差了');
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log('抢车位·朋友局 已启动，端口 ' + server.address().port);
});
