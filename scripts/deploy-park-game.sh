#!/usr/bin/env bash
set -euo pipefail

# 抢车位 · 朋友局 生产服务器发布脚本
# 生产部署账号只被授予 systemctl restart/status/日志权限，因此发布流程使用 restart 作为切换点，
# 不依赖 stop/start/is-active；Docker node:22-alpine 容器用于无宿主 Node 时的热备份和恢复。
# 调用方式：bash deploy-park-game.sh incoming/park-game-<sha>.tar.gz

APP_DIR="${APP_DIR:-/opt/park-game}"
SERVICE_NAME="${SERVICE_NAME:-parkgame}"
DOCKER_CONTAINER="${DOCKER_CONTAINER:-parkgame}"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backup}"
DATA_DIR="${DATA_DIR:-$APP_DIR/data}"
DB_PATH="$DATA_DIR/park.sqlite"
BACKUP_PATH=""
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8080/}"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
KEEP_BACKUPS="${KEEP_BACKUPS:-15}"
HAS_DB=0
DEPLOY_OK=0
SWAP_STARTED=0
ROLLBACK_STARTED=0
ROLLBACK_FAILED=0
ROLLBACK_DONE=0

if [ $# -ne 1 ]; then
  echo "Usage: $0 incoming/park-game-<sha>.tar.gz" >&2
  exit 1
fi

PACKAGE_REL="$1"
case "$PACKAGE_REL" in
  incoming/park-game-*.tar.gz) ;;
  *)
    echo "Error: package path must match incoming/park-game-*.tar.gz" >&2
    exit 1
    ;;
esac

if [[ "$PACKAGE_REL" == *".."* ]]; then
  echo "Error: invalid package path" >&2
  exit 1
fi

PACKAGE_PATH="$HOME/$PACKAGE_REL"
if [ ! -f "$PACKAGE_PATH" ]; then
  echo "Error: package not found: $PACKAGE_PATH" >&2
  exit 1
fi

if [ ! -d "$APP_DIR" ]; then
  echo "Error: APP_DIR does not exist: $APP_DIR" >&2
  exit 1
fi

host_node_major() {
  if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then
    "$NODE_BIN" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0
  else
    echo 0
  fi
}

HOST_NODE_MAJOR="$(host_node_major)"

STAGE_DIR="$(mktemp -d)"
ROLLBACK_DIR="$(mktemp -d)"
cleanup() {
  if [ "$DEPLOY_OK" -ne 1 ] && [ "$ROLLBACK_STARTED" -eq 0 ] && [ "$ROLLBACK_FAILED" -eq 0 ] && [ "$ROLLBACK_DONE" -ne 1 ] && [ "$SWAP_STARTED" -eq 1 ]; then
    echo "Deploy aborted during/after swap; rolling back..." >&2
    rollback || true
  fi
  if [ "$DEPLOY_OK" -ne 1 ] && [ -n "${PACKAGE_PATH:-}" ] && [ -f "$PACKAGE_PATH" ]; then
    rm -f "$PACKAGE_PATH" || true
  fi
  rm -rf "$STAGE_DIR" "$ROLLBACK_DIR"
}
trap cleanup EXIT

echo "[1/6] Unpacking and verifying archive..."
tar -xzf "$PACKAGE_PATH" -C "$STAGE_DIR"

runtime_modules=(runtime/shared/economy.js runtime/server/wechat.js runtime/server/game-services.js runtime/server/parking.js runtime/server/economy-cutover.js runtime/server/dispatch.js)
for req in server.js storage.js releases.js backup.js public/index.html public/app.js public/generated/app.bundle.js public/generated/parking-scene.js "${runtime_modules[@]}"; do
  if [ ! -f "$STAGE_DIR/$req" ]; then
    echo "Error: missing required file in package: $req" >&2
    exit 1
  fi
done

if [ "$HOST_NODE_MAJOR" -ge 22 ]; then
  "$NODE_BIN" --check "$STAGE_DIR/server.js"
  "$NODE_BIN" --check "$STAGE_DIR/storage.js"
  "$NODE_BIN" --check "$STAGE_DIR/releases.js"
  "$NODE_BIN" --check "$STAGE_DIR/backup.js"
  "$NODE_BIN" --check "$STAGE_DIR/public/app.js"
  "$NODE_BIN" --check "$STAGE_DIR/public/generated/app.bundle.js"
  while IFS= read -r -d '' module; do
    "$NODE_BIN" --check "$module"
  done < <(find "$STAGE_DIR/runtime" -type f -name '*.js' -print0)
else
  echo "Host Node major=$HOST_NODE_MAJOR (<22); skipping host --check (verified in CI on Node 22)"
fi

wait_healthy() {
  local tries="$1" i base="${HEALTH_URL%/}" api_code
  for i in $(seq 1 "$tries"); do
    if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1 \
      && curl -fsS --max-time 2 "$base/generated/app.bundle.js" >/dev/null 2>&1; then
      api_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "$base/api/cars" 2>/dev/null || echo 000)"
      if [ "$api_code" = "401" ]; then
        return 0
      fi
    fi
    sleep 1
  done
  return 1
}

verify_database() {
  local code="const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1], { readOnly: true }); const r = db.prepare('PRAGMA integrity_check').get().integrity_check; db.close(); if (r !== 'ok') { console.error('integrity_check=' + r); process.exit(1); }"
  if [ "$HOST_NODE_MAJOR" -ge 22 ] && [ -f "$DB_PATH" ]; then
    "$NODE_BIN" -e "$code" "$DB_PATH"
  elif sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" test -f /app/data/park.sqlite 2>/dev/null; then
    sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" node -e "$code" /app/data/park.sqlite
  fi
}

restore_database() {
  if [ "$HAS_DB" -ne 1 ]; then
    return 0
  fi
  if [ -z "$BACKUP_PATH" ] || [ ! -f "$BACKUP_PATH" ]; then
    echo "Error: no pre-deploy database backup to restore." >&2
    return 1
  fi
  if [ -f "$DB_PATH" ]; then
    failed_db="$DB_PATH.failed"
    rm -f "$failed_db" "$failed_db-wal" "$failed_db-shm" 2>/dev/null || true
    cp -a "$DB_PATH" "$failed_db" 2>/dev/null || { echo "Error: could not preserve failed database copy." >&2; return 1; }
    restore_tmp="$DB_PATH.restore"
    rm -f "$restore_tmp" 2>/dev/null || true
    if ! install -m 600 "$BACKUP_PATH" "$restore_tmp" 2>/dev/null; then
      rm -f "$restore_tmp" 2>/dev/null || true
      echo "Error: failed to stage database restore." >&2
      return 1
    fi
    chown --reference="$failed_db" "$restore_tmp" 2>/dev/null || sudo -n chown --reference="$failed_db" "$restore_tmp" 2>/dev/null || true
    if ! mv "$restore_tmp" "$DB_PATH"; then
      rm -f "$restore_tmp" 2>/dev/null || true
      echo "Error: failed to replace $DB_PATH." >&2
      return 1
    fi
    rm -f "$DB_PATH-wal" "$DB_PATH-shm" 2>/dev/null || true
    if ! verify_database; then
      echo "Error: restored database failed integrity_check." >&2
      return 1
    fi
    echo "Database restored from $BACKUP_PATH (failed copy kept at $failed_db)." >&2
    return 0
  fi
  if sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" test -f /app/data/park.sqlite 2>/dev/null; then
    sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" rm -f /app/data/park.sqlite-wal /app/data/park.sqlite-shm >/dev/null 2>&1 || true
    if sudo -n /usr/bin/docker inspect -f '{{.State.Running}}' "$DOCKER_CONTAINER" 2>/dev/null | grep -q true; then
      sudo -n /usr/bin/docker stop "$DOCKER_CONTAINER" >/dev/null 2>&1 || true
    fi
    if sudo -n /usr/bin/docker cp "$BACKUP_PATH" "$DOCKER_CONTAINER:/app/data/park.sqlite" >/dev/null 2>&1; then
      echo "Database restored inside container $DOCKER_CONTAINER." >&2
      return 0
    fi
  fi
  echo "Error: no database found to restore at $DB_PATH." >&2
  return 1
}

rollback() {
  if [ "$ROLLBACK_STARTED" -eq 1 ]; then
    return 1
  fi
  ROLLBACK_STARTED=1
  echo "!!! Deploy failed — rolling back code and database..." >&2
  for f in server.js storage.js releases.js backup.js; do
    if [ -f "$ROLLBACK_DIR/$f" ]; then
      cp -a "$ROLLBACK_DIR/$f" "$APP_DIR/$f"
    else
      rm -f "$APP_DIR/$f"
    fi
  done
  for dir in public runtime; do
    rm -rf "$APP_DIR/$dir.failed"
    if [ -d "$APP_DIR/$dir" ]; then
      mv "$APP_DIR/$dir" "$APP_DIR/$dir.failed"
    fi
    if [ -d "$ROLLBACK_DIR/$dir" ]; then
      cp -a "$ROLLBACK_DIR/$dir" "$APP_DIR/$dir"
    fi
    rm -rf "$APP_DIR/$dir.failed"
  done
  if ! restore_database; then
    echo "CRITICAL: database rollback failed. Inspect $BACKUP_DIR and $DB_PATH.failed before restarting." >&2
    ROLLBACK_FAILED=1
    return 1
  fi
  if ! sudo -n /usr/bin/systemctl restart "$SERVICE_NAME"; then
    echo "CRITICAL: service restart failed after rollback." >&2
    ROLLBACK_FAILED=1
    return 1
  fi
  if ! wait_healthy 10; then
    echo "CRITICAL: previous version is not healthy after rollback. Inspect logs." >&2
    sudo -n /usr/bin/journalctl -u "$SERVICE_NAME" -n 40 --no-pager >&2 || true
    ROLLBACK_FAILED=1
    return 1
  fi
  ROLLBACK_DONE=1
  echo "Rollback completed; previous version is healthy. Recent service logs:" >&2
  sudo -n /usr/bin/journalctl -u "$SERVICE_NAME" -n 40 --no-pager >&2 || true
  return 0
}

echo "[2/6] Creating pre-deploy SQLite hot backup..."
if [ -f "$DB_PATH" ]; then HAS_DB=1; fi
if [ "$HAS_DB" -eq 0 ] && sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" test -f /app/data/park.sqlite 2>/dev/null; then
  HAS_DB=1
fi
BACKUP_NAME="pre-deploy-$(date +%F-%H%M%S)-$$.sqlite"
mkdir -p "$BACKUP_DIR"
if [ "$HAS_DB" -eq 1 ]; then
  if [ "$HOST_NODE_MAJOR" -ge 22 ] && [ -f "$DB_PATH" ] && [ -f "$APP_DIR/backup.js" ]; then
    (cd "$APP_DIR" && DATA_DIR="$DATA_DIR" "$NODE_BIN" "$APP_DIR/backup.js" "$BACKUP_DIR/$BACKUP_NAME") || true
    [ -s "$BACKUP_DIR/$BACKUP_NAME" ] && BACKUP_PATH="$BACKUP_DIR/$BACKUP_NAME"
  fi
  if [ -z "$BACKUP_PATH" ] && sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" test -f /app/data/park.sqlite 2>/dev/null; then
    if sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" node /app/backup.js "/app/backup/$BACKUP_NAME"; then
      sudo -n /usr/bin/docker cp "$DOCKER_CONTAINER:/app/backup/$BACKUP_NAME" "$BACKUP_DIR/$BACKUP_NAME" >/dev/null 2>&1 || true
      [ -s "$BACKUP_DIR/$BACKUP_NAME" ] && BACKUP_PATH="$BACKUP_DIR/$BACKUP_NAME"
    fi
  fi
  if [ -z "$BACKUP_PATH" ]; then
    if [ "${ALLOW_NO_BACKUP:-0}" = "1" ]; then
      echo "Warning: database backup failed; continuing because ALLOW_NO_BACKUP=1 (rollback will not restore data)." >&2
    else
      echo "Error: database exists but backup failed; refusing to upgrade without a recoverable snapshot (set ALLOW_NO_BACKUP=1 to override)." >&2
      exit 1
    fi
  fi
  echo "Backup saved: $BACKUP_PATH"
else
  echo "No existing database; first install, no backup needed."
fi
ls -1t "$BACKUP_DIR"/pre-deploy-*.sqlite 2>/dev/null | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm -f || true

echo "[3/6] Snapshotting current live code for rollback..."
for f in server.js storage.js releases.js backup.js; do
  if [ -f "$APP_DIR/$f" ]; then
    cp -a "$APP_DIR/$f" "$ROLLBACK_DIR/$f"
  fi
done
for dir in public runtime; do
  if [ -d "$APP_DIR/$dir" ]; then
    cp -a "$APP_DIR/$dir" "$ROLLBACK_DIR/$dir"
  fi
done

SWAP_STARTED=1
echo "[4/6] Swapping application files (preserving data/)..."
for f in server.js storage.js releases.js backup.js; do
  install -m 644 "$STAGE_DIR/$f" "$APP_DIR/$f"
done

for dir in public runtime; do
  rm -rf "$APP_DIR/$dir.new" "$APP_DIR/$dir.old"
  cp -a "$STAGE_DIR/$dir" "$APP_DIR/$dir.new"
  if [ -d "$APP_DIR/$dir" ]; then
    mv "$APP_DIR/$dir" "$APP_DIR/$dir.old"
  fi
  mv "$APP_DIR/$dir.new" "$APP_DIR/$dir"
  rm -rf "$APP_DIR/$dir.old"
done

echo "[5/6] Restarting systemd service: $SERVICE_NAME..."
if ! sudo -n /usr/bin/systemctl restart "$SERVICE_NAME"; then
  rollback
  exit 1
fi

echo "[6/6] Waiting for health check: $HEALTH_URL..."
if ! wait_healthy 20; then
  rollback
  exit 1
fi

DEPLOY_OK=1
rm -f "$PACKAGE_PATH"
echo "Deploy succeeded! Service $SERVICE_NAME is healthy."
