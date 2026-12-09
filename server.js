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

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const BASE_RATE = 20;
const CAP_MINUTES = 480;
const TICKET_RATE = 0.5;
const SLOT_PER_PLAYER = 3;
const MAX_PER_MODEL = 3;
const TOKEN_TTL = 30 * 24 * 3600 * 1000;
const NICKNAME_COOLDOWN = 30 * 24 * 3600 * 1000;
const PARK_COOLDOWN = 60 * 1000;
const TICKET_COOLDOWN = 30 * 1000;

// 车型：按真实落地价梯度排列。收益系数由车价和难度曲线自动推导：
// 车价越高，8 小时收益占车价的比例越低（85% → 6.5%），形成“先易后难”。
const WIKI = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/';
const INCOME_RATIO_START = 0.85;
const INCOME_EXPONENT = 0.45;
const car = (id, name, price, image) => ({ id, name, price, image });
const MODELS = [
  car('m01', '五菱宏光 MINIEV', 32800, WIKI + 'd/d9/2021_Wuling_Hongguang_Mini_EV_side_trimmed.jpg/500px-2021_Wuling_Hongguang_Mini_EV_side_trimmed.jpg'),
  car('m02', '比亚迪海鸥', 69800, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/98/2023_BYD_Seagull_%28front%29.jpg/500px-2023_BYD_Seagull_%28front%29.jpg'),
  car('m16', '哈弗 H6', 98000, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/52/2024_Haval_H6_front_view.png/500px-2024_Haval_H6_front_view.png'),
  car('m03', '比亚迪秦 PLUS', 99800, WIKI + '7/7c/BYD_Qin_Plus_006.jpg/500px-BYD_Qin_Plus_006.jpg'),
  car('m17', '比亚迪海豚', 115800, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/44/BYD_Dolphin_IAA_2023_1X7A0634.jpg/500px-BYD_Dolphin_IAA_2023_1X7A0634.jpg'),
  car('m18', '大众朗逸', 129900, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/ce/2018_SAIC-Volkswagen_Lavida_%28front%29.jpg/500px-2018_SAIC-Volkswagen_Lavida_%28front%29.jpg'),
  car('m19', '丰田卡罗拉', 135800, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b4/White_Toyota_Corolla_sedan_in_San_Jose_California_dllu.jpg/500px-White_Toyota_Corolla_sedan_in_San_Jose_California_dllu.jpg'),
  car('m20', '本田思域', 149900, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/6/63/Honda_Civic_Hybrid_%282022%2C_Europe%29_IAA_2023_1X7A0545_%282%29.jpg/500px-Honda_Civic_Hybrid_%282022%2C_Europe%29_IAA_2023_1X7A0545_%282%29.jpg'),
  car('m06', '比亚迪汉 EV', 209800, WIKI + '3/3d/BYD_Han_EV_IAA_2023_1X7A0646.jpg/500px-BYD_Han_EV_IAA_2023_1X7A0646.jpg'),
  car('m05', '小米 SU7', 215900, WIKI + 'f/fc/%28CHN-Shanghai%29_Private_Xiaomi_SU7_%E6%B2%AAA7WE106_2024-11-24.jpg/500px-%28CHN-Shanghai%29_Private_Xiaomi_SU7_%E6%B2%AAA7WE106_2024-11-24.jpg'),
  car('m04', '特斯拉 Model 3', 231900, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3c/2019_Tesla_Model_3_Long_Range_Dual_Motor_in_Red_Multi-Coat%2C_front_left%2C_2021-05-30.jpg/500px-2019_Tesla_Model_3_Long_Range_Dual_Motor_in_Red_Multi-Coat%2C_front_left%2C_2021-05-30.jpg'),
  car('m08', '理想 L6', 249800, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fd/2025_Li_Auto_L6_black_front.jpg/500px-2025_Li_Auto_L6_black_front.jpg'),
  car('m21', '特斯拉 Model Y', 263500, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/8/81/2024_Tesla_Model_Y_Long_Range%2C_front_left%2C_07-28-2024.jpg/500px-2024_Tesla_Model_Y_Long_Range%2C_front_left%2C_07-28-2024.jpg'),
  car('m07', '极氪 001', 269800, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/12/2023_Zeekr_001_purple_front.jpg/500px-2023_Zeekr_001_purple_front.jpg'),
  car('m09', '问界 M7', 289800, WIKI + '2/24/Aito_M7_001.jpg/500px-Aito_M7_001.jpg'),
  car('m10', '蔚来 ET5', 298000, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/75/NIO_ET5%2C_front_20220915.jpg/500px-NIO_ET5%2C_front_20220915.jpg'),
  car('m12', '奔驰 C 级', 332000, 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e2/2022_Mercedes_C_Class.jpg/500px-2022_Mercedes_C_Class.jpg'),
  car('m11', '宝马 3 系', 359900, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b8/2019_BMW_3-Series_335d_M-Sport_%28F31%29_-_3.0_xDrive_%28310PS%29_Automatic_-_2025-04-05%2C_Front_Left.jpg/500px-2019_BMW_3-Series_335d_M-Sport_%28F31%29_-_3.0_xDrive_%28310PS%29_Automatic_-_2025-04-05%2C_Front_Left.jpg'),
  car('m13', '奥迪 A6L', 429000, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a8/2019_FAW-Audi_A6_L_%28front%29.jpg/500px-2019_FAW-Audi_A6_L_%28front%29.jpg'),
  car('m22', '宝马 5 系', 449900, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/52/BMW_5-Series_%28G30%29_520d_%282020%29_%2853327095400%29.jpg/500px-BMW_5-Series_%28G30%29_520d_%282020%29_%2853327095400%29.jpg'),
  car('m24', '路虎卫士', 688000, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/cf/Land_Rover_Defender_110_Station_Wagon_2016_-_front.jpg/500px-Land_Rover_Defender_110_Station_Wagon_2016_-_front.jpg'),
  car('m23', '奔驰 S 级', 928000, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/58/Mercedes-Benz_S_500_%28W222%29_front_view.jpg/500px-Mercedes-Benz_S_500_%28W222%29_front_view.jpg'),
  car('m14', '保时捷 911', 1298000, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/99/2023_Porsche_992_Turbo_S_in_Peridot_Metallic%2C_front_left.jpg/500px-2023_Porsche_992_Turbo_S_in_Peridot_Metallic%2C_front_left.jpg'),
  car('m25', '宾利飞驰', 2580000, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/74/Bentley_Flying_Spur_Hybrid_%282019%29_1X7A0376.jpg/500px-Bentley_Flying_Spur_Hybrid_%282019%29_1X7A0376.jpg'),
  car('m15', '劳斯莱斯幻影', 10000000, 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0e/2019_Rolls-Royce_Phantom_VIII.jpg/500px-2019_Rolls-Royce_Phantom_VIII.jpg')
];

MODELS.forEach(m => {
  const ratio = INCOME_RATIO_START * Math.pow(m.price / MODELS[0].price, -INCOME_EXPONENT);
  m.multiplier = Math.round((m.price * ratio / (CAP_MINUTES * BASE_RATE)) * 100) / 100;
});

// ---------------- 存储层 ----------------

function defaultData() {
  return {
    players: [], invites: [], cars: [], slots: [],
    ledger: [], messages: [], sessions: [],
    meta: { lastSettleAt: Date.now(), adminPin: '' }
  };
}

function loadData() {
  try {
    if (!fs.existsSync(DATA_FILE)) return defaultData();
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return Object.assign(defaultData(), JSON.parse(raw));
  } catch (e) {
    console.error('[data] 读取失败，使用空库：', e.message);
    return defaultData();
  }
}

let db = loadData();

function save() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

function getAdminPin() {
  if (process.env.ADMIN_PIN) return String(process.env.ADMIN_PIN);
  if (!db.meta.adminPin) {
    db.meta.adminPin = String(crypto.randomInt(100000, 1000000));
    save();
  }
  return db.meta.adminPin;
}

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(6).toString('hex');
}

function now() {
  return Date.now();
}

function createCar(playerId, modelId) {
  return {
    id: uid('car'), playerId, modelId,
    status: 'IDLE', parkedSlotId: null, parkedAt: 0,
    lastSettleAt: now(), settledMinutes: 0, accruedCoin: 0,
    factor: 0, lastSlotId: null, lastParkAt: 0,
    createdAt: now()
  };
}

function createSlot(playerId, index) {
  return { id: uid('slot'), playerId, index, carId: null, lastTicketAt: 0, updatedAt: now() };
}

function seedInvites(count) {
  const made = [];
  for (let i = 0; i < count; i++) {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    db.invites.push({ code, usedBy: null, createdAt: now(), expiresAt: now() + 30 * 24 * 3600 * 1000 });
    made.push(code);
  }
  save();
  return made;
}

if (db.invites.filter(i => !i.usedBy).length === 0 && db.players.length === 0) {
  const codes = seedInvites(8);
  console.log('\n===== 初始邀请码（也可在管理页生成）=====');
  console.log(codes.join('\n'));
  console.log('======================================\n');
}

const adminPin = getAdminPin();
console.log('===== 管理员口令（仅控制台显示，前端不提供）=====');
console.log(adminPin);
console.log('==============================================\n');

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

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', chunk => {
      buf += chunk;
      if (buf.length > 1024 * 1024) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try {
        resolve(buf ? JSON.parse(buf) : {});
      } catch (e) {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function getToken(req, url) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return url.searchParams.get('token');
}

function findSession(req, url) {
  const token = getToken(req, url);
  if (!token) return null;
  const s = db.sessions.find(x => x.token === token && x.expiresAt > now());
  return s || null;
}

function requireUser(req, url, res) {
  const s = findSession(req, url);
  if (!s || s.role !== 'user') {
    fail(res, 401, '请先登录');
    return null;
  }
  const p = db.players.find(x => x.id === s.playerId && x.status === 'active');
  if (!p) {
    fail(res, 401, '账号不可用');
    return null;
  }
  return { session: s, player: p };
}

function requireAdmin(req, url, res) {
  const s = findSession(req, url);
  if (!s || s.role !== 'admin') {
    fail(res, 403, '管理员口令不正确');
    return null;
  }
  return s;
}

function publicPlayer(p) {
  return {
    id: p.id, nickname: p.nickname, coins: p.coins,
    createdAt: p.createdAt, nicknameChangedAt: p.nicknameChangedAt || 0
  };
}

function modelOf(car) {
  return MODELS.find(m => m.id === car.modelId) || MODELS[0];
}

function carView(car) {
  const owner = db.players.find(p => p.id === car.playerId);
  const slot = car.parkedSlotId ? db.slots.find(s => s.id === car.parkedSlotId) : null;
  const slotOwner = slot ? db.players.find(p => p.id === slot.playerId) : null;
  return {
    id: car.id, playerId: car.playerId, ownerNickname: owner ? owner.nickname : '',
    modelId: car.modelId, model: modelOf(car),
    status: car.status, accruedCoin: car.accruedCoin || 0,
    settledMinutes: car.settledMinutes || 0,
    factor: car.factor || 0,
    parkedAt: car.parkedAt || 0,
    parkedSlotId: car.parkedSlotId || null,
    parkedAtOwner: slotOwner ? slotOwner.nickname : '',
    slotIndex: slot ? slot.index : null
  };
}

function slotView(slot) {
  const owner = db.players.find(p => p.id === slot.playerId);
  const car = slot.carId ? db.cars.find(c => c.id === slot.carId) : null;
  return {
    id: slot.id, index: slot.index,
    ownerId: slot.playerId, ownerNickname: owner ? owner.nickname : '',
    car: car ? carView(car) : null
  };
}

function pushLedger(playerId, type, amount, ref) {
  db.ledger.push({ id: uid('l'), playerId, type, amount, ref: ref || null, createdAt: now() });
  if (db.ledger.length > 800) db.ledger.splice(0, db.ledger.length - 800);
}

// ---------------- SSE ----------------

const sseClients = new Map();

function addSse(playerId, res) {
  if (!sseClients.has(playerId)) sseClients.set(playerId, new Set());
  sseClients.get(playerId).add(res);
  res.on('close', () => {
    const set = sseClients.get(playerId);
    if (set) set.delete(res);
  });
}

function sendSse(playerId, event) {
  const set = sseClients.get(playerId);
  if (!set || set.size === 0) return;
  const payload = 'data: ' + JSON.stringify(event) + '\n\n';
  for (const r of set) {
    try { r.write(payload); } catch (e) { /* 忽略断开的连接 */ }
  }
}

setInterval(() => {
  for (const set of sseClients.values()) {
    for (const r of set) {
      try { r.write(': ping\n\n'); } catch (e) { /* ignore */ }
    }
  }
}, 25000).unref();

// ---------------- 定时结算 ----------------

function settle() {
  const t = now();
  let changed = false;
  for (const car of db.cars) {
    if (car.status !== 'PARKED') continue;
    const deltaMin = Math.floor((t - (car.lastSettleAt || t)) / 60000);
    if (deltaMin <= 0) continue;
    const remain = CAP_MINUTES - (car.settledMinutes || 0);
    if (remain <= 0) {
      car.lastSettleAt = t;
      changed = true;
      continue;
    }
    const eff = Math.min(deltaMin, remain);
    const income = Math.floor(eff * BASE_RATE * (car.factor || 0));
    if (income > 0) {
      const owner = db.players.find(p => p.id === car.playerId);
      if (owner) {
        owner.coins += income;
        pushLedger(owner.id, 'PARK_INCOME', income, car.id);
        sendSse(owner.id, { type: 'income', amount: income, total: owner.coins });
      }
      car.accruedCoin = (car.accruedCoin || 0) + income;
      changed = true;
    }
    car.settledMinutes = (car.settledMinutes || 0) + eff;
    if (eff >= remain) car.lastSettleAt = t;
    else car.lastSettleAt = (car.lastSettleAt || t) + eff * 60000;
  }
  db.meta.lastSettleAt = t;
  if (changed) save();
}

setInterval(settle, 60000).unref();
settle();

// ---------------- 路由 ----------------

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  // 注册
  if (pathname === '/api/auth/register' && method === 'POST') {
    const b = await readBody(req);
    const code = String(b.inviteCode || '').trim().toUpperCase();
    const nickname = String(b.nickname || '').trim().slice(0, 12);
    if (!nickname) return fail(res, 400, '请输入昵称');
    const invite = db.invites.find(i => i.code === code && !i.usedBy && i.expiresAt > now());
    if (!invite) return fail(res, 400, '邀请码无效或已过期');
    if (db.players.some(p => p.nickname === nickname)) return fail(res, 400, '昵称已被占用');

    const player = {
      id: uid('p'), nickname,
      coins: 0, status: 'active', createdAt: now(), lastLoginAt: now(), nicknameChangedAt: 0
    };
    db.players.push(player);
    db.cars.push(createCar(player.id, MODELS[0].id));
    for (let i = 0; i < SLOT_PER_PLAYER; i++) db.slots.push(createSlot(player.id, i));
    invite.usedBy = player.id;

    const token = uid('t');
    db.sessions.push({ token, role: 'user', playerId: player.id, createdAt: now(), expiresAt: now() + TOKEN_TTL });
    save();
    return ok(res, { token, player: publicPlayer(player) });
  }

  // 登录
  if (pathname === '/api/auth/login' && method === 'POST') {
    const b = await readBody(req);
    const nickname = String(b.nickname || '').trim();
    if (!nickname) return fail(res, 400, '请输入昵称');
    const player = db.players.find(p => p.nickname === nickname && p.status === 'active');
    if (!player) return fail(res, 401, '没有这个昵称，新朋友请填邀请码注册');
    player.lastLoginAt = now();
    const token = uid('t');
    db.sessions.push({ token, role: 'user', playerId: player.id, createdAt: now(), expiresAt: now() + TOKEN_TTL });
    save();
    return ok(res, { token, player: publicPlayer(player) });
  }

  // 管理员登录
  if (pathname === '/api/admin/login' && method === 'POST') {
    const b = await readBody(req);
    if (String(b.pin || '') !== getAdminPin()) return fail(res, 403, '管理员口令不正确');
    const token = uid('a');
    db.sessions.push({ token, role: 'admin', playerId: null, createdAt: now(), expiresAt: now() + TOKEN_TTL });
    save();
    return ok(res, { token });
  }

  // 管理员登出（独立管理台使用）
  if (pathname === '/api/admin/logout' && method === 'POST') {
    const s = findSession(req, url);
    if (s && s.role === 'admin') {
      db.sessions = db.sessions.filter(x => x.token !== s.token);
      save();
    }
    return ok(res);
  }

  // 登出
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const token = getToken(req, url);
    if (token) {
      db.sessions = db.sessions.filter(s => s.token !== token);
      save();
    }
    return ok(res);
  }

  // 我的信息
  if (pathname === '/api/me' && method === 'GET') {
    const a = requireUser(req, url, res);
    if (!a) return;
    return ok(res, { player: publicPlayer(a.player) });
  }

  // 改昵称
  if (pathname === '/api/me/nickname' && method === 'POST') {
    const a = requireUser(req, url, res);
    if (!a) return;
    if (a.player.nicknameChangedAt && now() - a.player.nicknameChangedAt < NICKNAME_COOLDOWN) {
      return fail(res, 400, '30 天内只能改一次昵称');
    }
    const b = await readBody(req);
    const nick = String(b.nickname || '').trim().slice(0, 12);
    if (!nick) return fail(res, 400, '昵称不能为空');
    if (db.players.some(p => p.id !== a.player.id && p.nickname === nick)) return fail(res, 400, '昵称已被占用');
    a.player.nickname = nick;
    a.player.nicknameChangedAt = now();
    save();
    return ok(res, { player: publicPlayer(a.player) });
  }

  // 车位列表
  if (pathname === '/api/slots' && method === 'GET') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const slots = db.slots.map(slotView);
    slots.sort((x, y) => {
      if (x.ownerId === a.player.id) return -1;
      if (y.ownerId === a.player.id) return 1;
      return x.ownerNickname.localeCompare(y.ownerNickname, 'zh');
    });
    return ok(res, { slots });
  }

  // 停车
  if (pathname === '/api/park' && method === 'POST') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const b = await readBody(req);
    const car = db.cars.find(c => c.id === b.carId && c.playerId === a.player.id);
    if (!car) return fail(res, 400, '没有这辆车');
    if (car.status !== 'IDLE') return fail(res, 400, '这辆车已经停着了');
    const slot = db.slots.find(s => s.id === b.slotId);
    if (!slot) return fail(res, 400, '车位不存在');
    if (slot.carId) return fail(res, 400, '车位已被占用');
    if (car.lastSlotId === slot.id && now() - car.lastParkAt < PARK_COOLDOWN) {
      return fail(res, 400, '同一车位 60 秒冷却中');
    }
    const isSelf = slot.playerId === a.player.id;
    car.status = 'PARKED';
    car.parkedSlotId = slot.id;
    car.parkedAt = now();
    car.lastSettleAt = now();
    car.settledMinutes = 0;
    car.accruedCoin = 0;
    car.factor = isSelf ? 0 : modelOf(car).multiplier;
    car.lastSlotId = slot.id;
    car.lastParkAt = now();
    slot.carId = car.id;
    slot.updatedAt = now();
    save();
    sendSse(slot.playerId, {
      type: 'parked', by: a.player.nickname,
      slotIndex: slot.index, model: modelOf(car).name, self: isSelf
    });
    return ok(res, { self: isSelf });
  }

  // 贴条
  if (pathname === '/api/ticket' && method === 'POST') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const b = await readBody(req);
    const slot = db.slots.find(s => s.id === b.slotId);
    if (!slot) return fail(res, 400, '车位不存在');
    if (slot.playerId !== a.player.id) return fail(res, 400, '只能贴自己车位的条');
    if (!slot.carId) return fail(res, 400, '车位是空的');
    if (slot.lastTicketAt && now() - slot.lastTicketAt < TICKET_COOLDOWN) {
      return fail(res, 400, '贴条冷却中（30 秒）');
    }
    const car = db.cars.find(c => c.id === slot.carId);
    const owner = car ? db.players.find(p => p.id === car.playerId) : null;
    const fine = Math.floor((car && car.accruedCoin ? car.accruedCoin : 0) * TICKET_RATE);
    if (owner && fine > 0 && owner.id !== a.player.id) {
      owner.coins -= fine;
      a.player.coins += fine;
      pushLedger(owner.id, 'TICKET_FINE', -fine, car.id);
      pushLedger(a.player.id, 'TICKET_FINE', fine, car.id);
    }
    const msg = String(b.message || '').trim().slice(0, 80);
    if (msg && owner) {
      db.messages.push({ id: uid('m'), from: a.player.id, to: owner.id, text: msg, createdAt: now() });
      if (db.messages.length > 300) db.messages.splice(0, db.messages.length - 300);
    }
    if (car) {
      car.status = 'IDLE';
      car.parkedSlotId = null;
      car.accruedCoin = 0;
      car.settledMinutes = 0;
      car.factor = 0;
      car.lastSettleAt = now();
    }
    slot.carId = null;
    slot.lastTicketAt = now();
    slot.updatedAt = now();
    save();
    if (owner) sendSse(owner.id, { type: 'ticketed', by: a.player.nickname, fine, message: msg });
    return ok(res, { fine });
  }

  // 我的车 + 车型
  if (pathname === '/api/cars' && method === 'GET') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const mine = db.cars.filter(c => c.playerId === a.player.id).map(carView);
    return ok(res, { cars: mine, models: MODELS, baseRate: BASE_RATE });
  }

  // 买车
  if (pathname === '/api/cars/buy' && method === 'POST') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const b = await readBody(req);
    const model = MODELS.find(m => m.id === b.modelId);
    if (!model) return fail(res, 400, '车型不存在');
    const ownedCount = db.cars.filter(c => c.playerId === a.player.id && c.modelId === model.id).length;
    if (ownedCount >= MAX_PER_MODEL) return fail(res, 400, '同一种车最多拥有 3 辆');
    if (a.player.coins < model.price) return fail(res, 400, '金币不够');
    a.player.coins -= model.price;
    db.cars.push(createCar(a.player.id, model.id));
    pushLedger(a.player.id, 'BUY_CAR', -model.price, model.id);
    save();
    return ok(res, { coins: a.player.coins });
  }

  // 排行榜
  if (pathname === '/api/leaderboard' && method === 'GET') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const list = db.players
      .filter(p => p.status === 'active')
      .slice()
      .sort((x, y) => y.coins - x.coins)
      .slice(0, 20)
      .map((p, i) => {
        const cars = db.cars.filter(c => c.playerId === p.id).map(modelOf);
        const best = cars.sort((x, y) => y.multiplier - x.multiplier)[0] || MODELS[0];
        return { rank: i + 1, id: p.id, nickname: p.nickname, coins: p.coins, bestModel: best.name };
      });
    return ok(res, { list });
  }

  // 流水
  if (pathname === '/api/ledger' && method === 'GET') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const list = db.ledger
      .filter(l => l.playerId === a.player.id)
      .slice(-100)
      .reverse()
      .map(l => ({ id: l.id, type: l.type, amount: l.amount, createdAt: l.createdAt }));
    return ok(res, { list });
  }

  // 留言
  if (pathname === '/api/messages' && method === 'GET') {
    const a = requireUser(req, url, res);
    if (!a) return;
    const list = db.messages
      .filter(m => m.to === a.player.id)
      .slice(-20)
      .reverse()
      .map(m => {
        const from = db.players.find(p => p.id === m.from);
        return { id: m.id, from: from ? from.nickname : '某人', text: m.text, createdAt: m.createdAt };
      });
    return ok(res, { list });
  }

  // SSE
  if (pathname === '/api/events' && method === 'GET') {
    const a = requireUser(req, url, res);
    if (!a) return;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');
    addSse(a.player.id, res);
    return;
  }

  // ---------- 管理接口 ----------

  if (pathname === '/api/admin/invites' && method === 'POST') {
    if (!requireAdmin(req, url, res)) return;
    const b = await readBody(req);
    const count = Math.min(50, Math.max(1, Number(b.count) || 1));
    return ok(res, { codes: seedInvites(count) });
  }

  if (pathname === '/api/admin/overview' && method === 'GET') {
    if (!requireAdmin(req, url, res)) return;
    const players = db.players.map(p => ({
      id: p.id, nickname: p.nickname, coins: p.coins,
      carCount: db.cars.filter(c => c.playerId === p.id).length,
      usedSlots: db.slots.filter(s => s.playerId === p.id && s.carId).length,
      createdAt: p.createdAt
    }));
    const slots = db.slots.map(slotView);
    const invites = db.invites.map(i => ({ code: i.code, usedBy: i.usedBy, expiresAt: i.expiresAt }));
    return ok(res, { players, slots, invites });
  }

  let m = pathname.match(/^\/api\/admin\/players\/([^/]+)\/reset$/);
  if (m && method === 'POST') {
    if (!requireAdmin(req, url, res)) return;
    const p = db.players.find(x => x.id === m[1]);
    if (!p) return fail(res, 404, '玩家不存在');
    db.cars = db.cars.filter(c => c.playerId !== p.id);
    db.slots = db.slots.filter(s => s.playerId !== p.id);
    db.cars.push(createCar(p.id, MODELS[0].id));
    for (let i = 0; i < SLOT_PER_PLAYER; i++) db.slots.push(createSlot(p.id, i));
    p.coins = 0;
    p.nicknameChangedAt = 0;
    db.ledger = db.ledger.filter(l => l.playerId !== p.id);
    db.messages = db.messages.filter(x => x.to !== p.id && x.from !== p.id);
    save();
    return ok(res);
  }

  m = pathname.match(/^\/api\/admin\/players\/([^/]+)\/adjust$/);
  if (m && method === 'POST') {
    if (!requireAdmin(req, url, res)) return;
    const p = db.players.find(x => x.id === m[1]);
    if (!p) return fail(res, 404, '玩家不存在');
    const b = await readBody(req);
    const amount = Math.trunc(Number(b.amount) || 0);
    if (!amount) return fail(res, 400, '金额不能为 0');
    p.coins += amount;
    pushLedger(p.id, 'ADMIN_ADJUST', amount, null);
    save();
    sendSse(p.id, { type: 'adjust', amount, total: p.coins });
    return ok(res, { coins: p.coins });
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
  '.ico': 'image/x-icon'
};

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR)) return fail(res, 403, '禁止访问');
  fs.readFile(full, (err, data) => {
    if (err) return fail(res, 404, '页面不存在');
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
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
    console.error('[error]', e);
    if (!res.headersSent) fail(res, 500, '服务器开小差了：' + e.message);
    else res.end();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('抢车位·朋友局 已启动');
  console.log('访问地址：http://<服务器IP>:' + PORT);
  console.log('管理员口令已在启动时打印到控制台（可用环境变量 ADMIN_PIN 指定）');
});
