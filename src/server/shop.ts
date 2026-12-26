import { baseIncomeForPrice } from './catalog';
import type { GameServices, Request, Response, ShopItem } from './service-types';

export const SHOP_ITEMS: readonly ShopItem[] = [
  {
    id: 'insure', name: '防破防违停险', icon: '🧾', mult: 0.11, period: 'day', limit: 2, bagCap: 2,
    purchasable: true, category: 'defense',
    summary: '**停车后 1 小时内**投保：**6 小时**内不被免费举报，挨罚时罚单再减 **60%**。不防贴条与随手拍，8 小时后的超时加罚不保；离线同样生效。'
  },
  {
    id: 'shield', name: '你知道我爸是谁吗', icon: '👑', mult: 0.20, period: 'week', limit: 1, bagCap: 1,
    purchasable: true, category: 'defense',
    summary: '**停入 1 小时内**激活：首次被贴条或举报**免罚一次**，并公开开盾护到 **8 小时**；若平安离开未触发护盾，**自动返还 25% 购价**。同一院子 **48 小时**限用一次。'
  },
  {
    id: 'valet_vip', name: '金牌代驾券', icon: '🎩', mult: 0.05, period: 'week', limit: 2, bagCap: 2,
    purchasable: true, category: 'defense',
    summary: '预约**直接回库**时勾选使用：**不占每日 2 次代驾额度**，且本次回库手续费**减半（8% → 4%）**。装甲车免费回库或持有护航免单券时不可叠加；提前离场/被抓不退券。'
  },
  {
    id: 'cone', name: '迎宾招财牌', icon: '🏮', mult: 0.04, period: 'week', limit: 2, bagCap: 2,
    purchasable: true, category: 'defense',
    summary: '挂在**自家空位**上持续 **6 小时**（每院限挂 1 位）：好友停满 **1 小时**且未被你贴条安全离开时，好友额外拿 **+10%** 停车奖励，你稳拿 **6% 车队基准**迎宾场地费；若中途贴条则作废。'
  },
  {
    id: 'dispatch_luck', name: '副业幸运符', icon: '🍀', mult: 0.07, period: 'week', limit: 1, bagCap: 2,
    purchasable: true, category: 'defense',
    summary: '派出 **T2+ 常规派遣**时勾选使用：本次派遣的**特殊限定车 / 限定道具**掉率绝对值 **+5%**（不加成常规体验车）；主动取消派遣不退券。'
  },
  {
    id: 'bounty', name: '随手拍加急单', icon: '📸', mult: 0.08, period: 'day', limit: 1, bagCap: 2,
    purchasable: true, category: 'offense',
    summary: '**停满 3 小时**可用（**夜间 00:00–08:00 暂停使用**）：**必定成功**，跳过冷却、隐匿与甩尾，按全额罚金结算。线人费为实扣的 **35%**（早举报，封顶 **1.2 倍**购价，不计分红）或 **50%**（大肥鱼，封顶 **3 倍**购价，计分红）；先买先用，逐张按购价结算。'
  },
  {
    id: 'report_coffee', name: '提神冰美式', icon: '☕', mult: 0.03, period: 'week', limit: 3, bagCap: 2,
    purchasable: true, category: 'offense',
    summary: '**立即清零**当前免费举报冷却（不重置当日早报失败梯度），并使你**下一次免费早举报成功率 +10%（上限 85%）**；提神状态生效期间不可重复饮用。'
  },
  {
    id: 'drift_charm', name: '排水渠甩尾符', icon: '🛞', mult: 0, convertMult: 0.05, period: 'week', limit: 0, bagCap: 1,
    purchasable: false, category: 'limited', sourceNote: '剧组替身 / 神秘大佬派遣、活动掉落',
    summary: '**停入 1 小时内**暗挂在普通车上（与保险/金牌互斥，秋名山五菱不可用）：离线生效，遭遇路人免费举报时 **100% 触发一次甩尾闪避 + 30 分钟免疫**（不防贴条与随手拍）。'
  },
  {
    id: 'report_waiver', name: '执法免责券', icon: '🪪', mult: 0, convertMult: 0.04, period: 'week', limit: 0, bagCap: 2,
    purchasable: false, category: 'limited', sourceNote: '顺风接单 / 神秘大佬派遣、活动掉落',
    summary: '发起**免费早举报**时勾选消耗：若本次举报失败，**免除失败罚款、不升当日失败梯度，且冷却减半（15 分钟）**；大肥鱼无需使用。'
  },
  {
    id: 'party_gift', name: '满院发糖烟花', icon: '🧧', mult: 0, convertMult: 0.04, period: 'week', limit: 0, bagCap: 2,
    purchasable: false, category: 'limited', sourceNote: '节日活动礼包 / 活动派遣、大佬接机彩蛋',
    summary: '在活跃好友车场燃放烟花 + 20 字祝福（禁公共车场、院内须至少有 1 辆停满 15m 外来车）：给车位主及符合条件的外来车主（不含自己）每人发 **3% 双方最小车队基准**彩头（保底 500，每人每日限领 2 次）。'
  }
];
export const ITEM_MAP = Object.fromEntries(SHOP_ITEMS.map(item => [item.id, item]));
// Caller holds the write transaction for both inventory and the per-effect receipt.
export function claimReturn(db: GameServices['db'], playerId: string, id: string, time: number) {
  const receipt = db.get('SELECT itemId, paid FROM item_returns WHERE id=? AND playerId=? AND claimedAt IS NULL', id, playerId);
  if (!receipt) return null;
  const item = ITEM_MAP[receipt.itemId];
  const result = db.run(`INSERT INTO player_items(playerId,itemId,qty,lastPaidPrice) VALUES (?,?,1,?)
    ON CONFLICT(playerId,itemId) DO UPDATE SET qty=qty+1,
      lastPaidPrice=CASE WHEN qty=0 THEN excluded.lastPaidPrice ELSE lastPaidPrice END WHERE qty < ?`,
  playerId, item.id, receipt.paid, item.bagCap);
  if (!result.changes) return null;
  db.run('UPDATE item_returns SET claimedAt=? WHERE id=?', time, id);
  return item.name;
}

export function createShop(services: Pick<GameServices,
  'BASE_INC8H_ANCHOR' | 'ITEM_MAP' | 'LEDGER_MAX_ROWS' | 'SHOP_ITEMS' | 'db' | 'fail' | 'localDayKey'
  | 'localWeekKey' | 'modelOf' | 'ok' | 'pushLedger' | 'readBody' | 'requireUser' | 'trimHistory' | 'uid'
>) {
  const {
    BASE_INC8H_ANCHOR, ITEM_MAP, LEDGER_MAX_ROWS, SHOP_ITEMS, db, fail, localDayKey, localWeekKey, modelOf,
    ok, pushLedger, readBody, requireUser, trimHistory, uid
  } = services;

  function itemPeriodKey(item: ShopItem, time: number) {
    return item.period === 'week' ? ('W:' + localWeekKey(time)) : ('D:' + localDayKey(time));
  }

  function computeEconomyIndex(playerId: string, maxActiveCars: number) {
    const cap = maxActiveCars || 2;
    const cars = db.all('SELECT modelId FROM cars WHERE playerId = ? AND expiresAt = 0', playerId);
    if (!cars.length) return BASE_INC8H_ANCHOR;
    const incList = cars.map(c => baseIncomeForPrice(modelOf(c).price)).sort((a, b) => b - a);
    const take = Math.min(incList.length, cap);
    const maxInc = incList[0];
    const avg = incList.slice(0, take).reduce((s, v) => s + v, 0) / take;
    // 偏重头部车型（60% 最高车 + 40% 前 cap 辆均值），封死「一神带三五菱」压低 E 基准的套利空间
    const blended = 0.60 * maxInc + 0.40 * avg;
    return Math.max(BASE_INC8H_ANCHOR, Math.round(blended / 100) * 100);
  }

  // 商店经济基准按北京时间每日 00:00 锁定当日值；跨日首次读取或重启初始化时重算并写库。
  // 当日购入更高档新车或扩充车位时立即向上抬高（只升不降），防止卡 00:01 锁低价买车套利。
  function fleetEconomyIndex(playerId: string, maxActiveCars: number, time = Date.now()) {
    const day = localDayKey(time);
    const cached = db.get('SELECT economyIndex, economyIndexDay FROM players WHERE id = ?', playerId);
    if (cached && cached.economyIndexDay === day && cached.economyIndex >= BASE_INC8H_ANCHOR) {
      return cached.economyIndex;
    }
    const value = computeEconomyIndex(playerId, maxActiveCars);
    if (cached) {
      db.run('UPDATE players SET economyIndex = ?, economyIndexDay = ? WHERE id = ?', value, day, playerId);
    }
    return value;
  }

  function bumpEconomyIndexUp(playerId: string, maxActiveCars: number, time = Date.now()) {
    const day = localDayKey(time);
    const next = computeEconomyIndex(playerId, maxActiveCars);
    const cached = db.get<{ economyIndex: number; economyIndexDay: string }>(
      'SELECT economyIndex, economyIndexDay FROM players WHERE id = ?', playerId
    );
    if (!cached) return next;
    if (cached.economyIndexDay !== day || next > cached.economyIndex) {
      db.run('UPDATE players SET economyIndex = ?, economyIndexDay = ? WHERE id = ?', next, day, playerId);
      return next;
    }
    return cached.economyIndex;
  }

  function refreshAllEconomyIndexes(time = Date.now(), force = false) {
    const day = localDayKey(time);
    const rows = db.all("SELECT id, maxActiveCars, economyIndexDay FROM players WHERE status = 'active'");
    db.transaction(() => {
      for (const row of rows) {
        if (!force && row.economyIndexDay === day) continue;
        const value = computeEconomyIndex(row.id, row.maxActiveCars || 2);
        db.run('UPDATE players SET economyIndex = ?, economyIndexDay = ? WHERE id = ?', value, day, row.id);
      }
    });
  }

  // 新版本上线首次启动时强制重算一次全服活跃玩家的商店基准。
  const DAILY_ECONOMY_INIT_KEY = 'dailyEconomyIndexInitV1';
  if (!db.get('SELECT value FROM meta WHERE key = ?', DAILY_ECONOMY_INIT_KEY)) {
    refreshAllEconomyIndexes(Date.now(), true);
    db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', DAILY_ECONOMY_INIT_KEY, String(Date.now()));
  }

  function itemPriceForPlayer(item: ShopItem, eValue: number) {
    const mult = item.purchasable === false ? (item.convertMult ?? 0.04) : item.mult;
    return Math.max(500, Math.round((eValue * mult) / 100) * 100);
  }

  function shopData(player: { id: string; maxActiveCars?: number }, time = Date.now()) {
    const eValue = fleetEconomyIndex(player.id, player.maxActiveCars || 2);
    const invRows = db.all(`SELECT itemId, qty, lastPaidPrice,
      json_extract(bountyPrices, '$[0]') AS nextPaidPrice FROM player_items WHERE playerId = ?`, player.id);
    const invMap = Object.fromEntries(invRows.map(r => [r.itemId, r]));
    const returns = db.all('SELECT id, itemId FROM item_returns WHERE playerId=? AND claimedAt IS NULL ORDER BY rowid', player.id);
    const coffeeActive = Boolean(db.get(
      "SELECT 1 FROM active_effects WHERE scopeType = 'pair' AND targetId = ? AND effectType = 'REPORT_COFFEE' AND expiresAt > ?",
      'report_coffee:' + player.id, time
    ));
    const dayPeriodKey = 'D:' + localDayKey(time);
    const weekPeriodKey = 'W:' + localWeekKey(time);
    const purchaseRows = db.all<{ itemId: string; periodKey: string; c: number }>(
      `SELECT itemId, periodKey, coalesce(sum(qty), 0) AS c
       FROM shop_purchases
       WHERE playerId = ? AND periodKey IN (?, ?)
       GROUP BY itemId, periodKey`,
      player.id, dayPeriodKey, weekPeriodKey
    );
    const boughtMap = new Map<string, number>();
    for (const r of purchaseRows) boughtMap.set(r.itemId + '|' + r.periodKey, r.c);
    const items = SHOP_ITEMS.map(item => {
      const purchasable = item.purchasable !== false;
      const periodKey = itemPeriodKey(item, time);
      const bought = purchasable ? (boughtMap.get(item.id + '|' + periodKey) || 0) : 0;
      const inv = invMap[item.id] || { qty: 0, lastPaidPrice: 0 };
      const price = purchasable ? itemPriceForPlayer(item, eValue) : 0;
      return {
        pendingReturns: returns.filter(r => r.itemId === item.id).map(r => r.id),
        ...item, purchasable, price, qty: inv.qty, lastPaidPrice: inv.lastPaidPrice,
        nextPaidPrice: Math.abs(Number(inv.nextPaidPrice ?? 0)),
        boughtInPeriod: bought, remainingLimit: purchasable ? Math.max(0, item.limit - bought) : 0
      };
    });
    return {
      economyIndex: eValue,
      coneUnlockFee: Math.max(500, Math.round((eValue * 0.05) / 100) * 100),
      reportCoffeeActive: coffeeActive,
      items
    };
  }

  function shop(req: Request, res: Response, url: URL) {
    const player = requireUser(req, url, res);
    if (!player) return;
    return ok(res, shopData(player, Date.now()));
  }

  async function shopClaim(req: Request, res: Response, url: URL) {
    const body = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const itemName = db.transaction(() => claimReturn(db, player.id, String(body.returnId || ''), Date.now()));
    if (!itemName) return fail(res, 409, '背包已满或补偿已领取，请刷新');
    return ok(res, { itemName });
  }

  async function shopBuy(req: Request, res: Response, url: URL) {
    const b = await readBody(req);
    const player = requireUser(req, url, res);
    if (!player) return;
    const item = ITEM_MAP[String(b.itemId || '')];
    if (!item) return fail(res, 400, '道具不存在');
    if (item.purchasable === false) return fail(res, 400, '该限定道具不可购买，仅限副业派遣或活动掉落');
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
      if (item.id === 'bounty') {
        db.run(`UPDATE player_items SET bountyPrices = json_insert(bountyPrices, '$[#]', CAST(? AS INTEGER))
          WHERE playerId = ? AND itemId = 'bounty'`, price, player.id);
      }
      db.run('INSERT INTO shop_purchases (id, playerId, itemId, periodKey, qty, spent, createdAt) VALUES (?, ?, ?, ?, 1, ?, ?)',
        uid('sp'), player.id, item.id, periodKey, price, time);
      pushLedger(player.id, 'BUY_ITEM', -price, item.id, time);
      trimHistory('ledger', LEDGER_MAX_ROWS);
      return { coins, price, qty: curQty + 1, itemName: item.name };
    });
    return ok(res, result);
  }

  return { itemPeriodKey, fleetEconomyIndex, bumpEconomyIndexUp, itemPriceForPlayer, shopData, shop, shopBuy, shopClaim };
}
