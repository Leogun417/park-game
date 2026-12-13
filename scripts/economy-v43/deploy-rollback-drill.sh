#!/usr/bin/env bash
# 发布脚本失败回滚演练：模拟新版本已把 v10 库升级到 v11、健康检查失败，
# 验证回滚会同时恢复代码和数据库，且旧程序能重新打开恢复后的 v10 库。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE="${NODE:-$(command -v node)}"
if [ -z "$NODE" ]; then
  echo "需要 node（建议 22.16+）" >&2
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/park-deploy-drill.XXXXXX")"
APP="$WORK/app"
HOME_DIR="$WORK/home"
BIN="$WORK/bin"
LOG="$WORK/drill.log"
mkdir -p "$APP/data" "$APP/public" "$APP/runtime" "$APP/backup" "$HOME_DIR/incoming" "$BIN"
: > "$LOG"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

# 还原一份基线 v10 程序与存档
BASELINE="${V10_BASELINE:-bcabd7b}"
git -C "$ROOT" show "$BASELINE":storage.js > "$APP/storage.js" 2>/dev/null \
  || git -C "$ROOT" show origin/main:storage.js > "$APP/storage.js" 2>/dev/null \
  || git -C "$ROOT" show main:storage.js > "$APP/storage.js"
cp "$ROOT/backup.js" "$APP/backup.js"
printf "'use strict';\n// 回滚基线占位\n" > "$APP/server.js"
printf "'use strict';\nmodule.exports = { RELEASES: [] };\n" > "$APP/releases.js"
printf "<!-- baseline -->\n" > "$APP/public/index.html"

"$NODE" - "$APP" <<'NODE'
const path = require('node:path');
const app = process.argv[2];
const { openStore } = require(path.join(app, 'storage.js'));
const db = openStore(path.join(app, 'data'));
const t = 1793000000000;
db.run("INSERT INTO players(id,username,coins,status,createdAt,lastLoginAt,pinSalt,pinHash) VALUES('p_a','甲',101,'active',?,?,'salt','hash')", t, t);
db.run("INSERT INTO players(id,username,coins,status,createdAt,lastLoginAt,pinSalt,pinHash) VALUES('p_b','乙',29,'active',?,?,'salt','hash')", t, t);
db.run("INSERT INTO slots(id,playerId,\"index\",lastTicketAt) VALUES('slot_b','p_b',0,0)");
db.run(`INSERT INTO cars(id,playerId,modelId,parkedSlotId,parkedAt,lastSettleAt,settledMinutes,
  accruedCoin,factor,lastSlotId,lastParkAt,createdAt,expiresAt)
  VALUES('car_a','p_a','m04','slot_b',?,?,150,10000,10000,NULL,?,?,0)`, t - 240 * 60000, t - 90 * 60000, t - 240 * 60000, t - 240 * 60000);
db.run("INSERT INTO sessions(token,role,playerId,createdAt,expiresAt) VALUES('keep-me','user','p_a',?,?)", t, t + 86400000);
db.run("INSERT INTO ledger(id,playerId,type,amount,ref,createdAt) VALUES('old','p_a','PARK_INCOME',58,'car_a',?)", t);
db.run("INSERT INTO meta VALUES('adminPin','123456')");
db.run("INSERT INTO meta VALUES('reportRewardDay','2026-10-20')");
db.close();
console.log('v10 fixture seeded');
NODE

cp "$APP/storage.js" "$WORK/old-storage.js"

tar -czf "$HOME_DIR/incoming/park-game-drill.tar.gz" -C "$ROOT" \
  server.js storage.js releases.js backup.js public runtime scripts/deploy-park-game.sh

cat > "$BIN/sudo" <<'STUB'
#!/usr/bin/env bash
echo "sudo $*" >> "$DRILL_LOG"
case "$*" in
  *journalctl*) exit 0 ;;
  *"systemctl restart"*)
    n="$(cat "$DRILL_RESTART_COUNT" 2>/dev/null || echo 0)"
    n=$((n + 1)); echo "$n" > "$DRILL_RESTART_COUNT"
    echo "restart#$n" >> "$DRILL_LOG"
    ( cd "$DRILL_APP" && "$DRILL_NODE" -e "
      const { openStore } = require('./storage');
      const db = openStore('./data');
      const v = db.get('PRAGMA user_version').user_version;
      const coins = db.get(\"SELECT coins FROM players WHERE id='p_a'\").coins;
      console.log('open version=' + v + ' coins=' + coins);
      db.close();
    " ) >> "$DRILL_LOG" 2>&1
    rc=$?
    if [ "$n" -ge 2 ]; then touch "$DRILL_HEALTHY"; fi
    echo "restart#$n rc=$rc" >> "$DRILL_LOG"
    exit $rc
    ;;
  *) exit 0 ;;
esac
STUB
cat > "$BIN/curl" <<'STUB'
#!/usr/bin/env bash
[ -f "$DRILL_HEALTHY" ] && exit 0
exit 1
STUB
cat > "$BIN/sleep" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
chmod +x "$BIN/sudo" "$BIN/curl" "$BIN/sleep"

set +e
PATH="$BIN:$PATH" \
HOME="$HOME_DIR" \
APP_DIR="$APP" \
BACKUP_DIR="$APP/backup" \
SERVICE_NAME="parkgame" \
NODE_BIN="$NODE" \
HEALTH_URL="http://127.0.0.1:9/" \
DRILL_LOG="$LOG" \
DRILL_APP="$APP" \
DRILL_NODE="$NODE" \
DRILL_RESTART_COUNT="$WORK/restart-count" \
DRILL_HEALTHY="$WORK/healthy" \
bash "$ROOT/scripts/deploy-park-game.sh" incoming/park-game-drill.tar.gz > "$WORK/deploy.out" 2>&1
RC=$?
set -e
cat "$WORK/deploy.out"
echo "--- drill log ---"
cat "$LOG"

[ "$RC" -eq 1 ] || fail "健康检查失败时应以 1 退出，实际 $RC"
grep -q 'Database restored from' "$WORK/deploy.out" || fail "回滚日志缺少数据库恢复记录"
grep -q 'restart#1 rc=0' "$LOG" || fail "新版本首次启动未完成升级"
grep -q 'restart#2 rc=0' "$LOG" || fail "旧程序无法打开恢复后的库"

"$NODE" - "$APP" "$ROOT" <<'NODE' || exit 1
const path = require('node:path');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const app = process.argv[2];
const root = process.argv[3];
const db = new DatabaseSync(path.join(app, 'data', 'park.sqlite'), { readOnly: true });
try {
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10);
  assert.equal(db.prepare("SELECT coins FROM players WHERE id='p_a'").get().coins, 101);
  assert.equal(db.prepare("SELECT token FROM sessions").get().token, 'keep-me');
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='adminPin'").get().value, '123456');
} finally { db.close(); }
const failed = new DatabaseSync(path.join(app, 'data', 'park.sqlite.failed'), { readOnly: true });
try {
  // 预期版本以本次要发的 storage.js（$ROOT）为准：回滚已把 app 里的 storage.js 换回旧版，不能用它取版本。
  const os = require('node:os');
  const fs = require('node:fs');
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-drill-probe-'));
  let expected;
  const probe = require(path.join(root, 'storage.js')).openStore(probeDir);
  try { expected = probe.get('PRAGMA user_version').user_version; } finally {
    probe.close();
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
  assert.equal(failed.prepare('PRAGMA user_version').get().user_version, expected);
} finally { failed.close(); }
console.log('rollback state verified: live=v10, failed copy=current schema, credentials/history preserved');
NODE

cmp -s "$WORK/old-storage.js" "$APP/storage.js" || fail "回滚后 storage.js 未恢复为旧版本"
cmp -s "$ROOT/server.js" "$APP/server.js" && fail "回滚后 server.js 不应为新版本"

# 无备份保护：有库但 backup.js 丢失时必须中止，不能把 v11 库留给旧程序
APP2="$WORK/app2"
HOME2="$WORK/home2"
LOG2="$WORK/drill2.log"
cp -a "$APP" "$APP2"
rm -f "$APP2/backup.js" "$APP2/data/park.sqlite.failed"
mkdir -p "$HOME2/incoming"
cp "$HOME_DIR/incoming/park-game-drill.tar.gz" "$HOME2/incoming/"
: > "$LOG2"
set +e
PATH="$BIN:$PATH" HOME="$HOME2" APP_DIR="$APP2" BACKUP_DIR="$APP2/backup" \
SERVICE_NAME="parkgame" NODE_BIN="$NODE" HEALTH_URL="http://127.0.0.1:9/" \
DRILL_LOG="$LOG2" DRILL_APP="$APP2" DRILL_NODE="$NODE" \
DRILL_RESTART_COUNT="$WORK/restart-count2" DRILL_HEALTHY="$WORK/healthy2" \
bash "$ROOT/scripts/deploy-park-game.sh" incoming/park-game-drill.tar.gz > "$WORK/deploy2.out" 2>&1
RC2=$?
set -e
[ "$RC2" -eq 1 ] || fail "无备份时应以 1 中止，实际 $RC2"
grep -q 'refusing to upgrade without a recoverable snapshot' "$WORK/deploy2.out" || fail "无备份时未给出明确中止原因"
grep -q '\[4/6\] Swapping' "$WORK/deploy2.out" && fail "无备份时不应替换代码"
cmp -s "$ROOT/server.js" "$APP2/server.js" && fail "无备份中止后不应换上 server.js"
"$NODE" - "$APP2" <<'NODE' || exit 1
const path = require('node:path');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const app = process.argv[2];
const db = new DatabaseSync(path.join(app, 'data', 'park.sqlite'), { readOnly: true });
try {
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10);
  assert.equal(db.prepare("SELECT coins FROM players WHERE id='p_a'").get().coins, 101);
} finally { db.close(); }
console.log('no-backup guard verified: code untouched, database still v10');
NODE

echo "PASS: deploy rollback restores both code and v10 database"
