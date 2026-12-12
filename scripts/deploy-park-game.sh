#!/usr/bin/env bash
set -euo pipefail

# 抢车位 · 朋友局 生产服务器发布脚本（同时兼容 Docker node:22-alpine 与宿主机 Node 22+）
# 自动发布从发布包读取此脚本。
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
  rm -rf "$STAGE_DIR" "$ROLLBACK_DIR"
}
trap cleanup EXIT

echo "[1/6] Unpacking and verifying archive..."
tar -xzf "$PACKAGE_PATH" -C "$STAGE_DIR"

runtime_modules=(runtime/shared/economy.js runtime/server/game-services.js runtime/server/parking.js runtime/server/economy-cutover.js)
for req in server.js storage.js releases.js backup.js public/index.html public/app.js public/generated/parking-scene.js "${runtime_modules[@]}"; do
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
  for module in "${runtime_modules[@]}"; do
    "$NODE_BIN" --check "$STAGE_DIR/$module"
  done
else
  echo "Host Node major=$HOST_NODE_MAJOR (<22); skipping host --check (verified in CI on Node 22)"
fi

echo "[2/6] Creating pre-deploy SQLite hot backup..."
BACKUP_NAME="pre-deploy-$(date +%F-%H%M%S)-$$.sqlite"
mkdir -p "$BACKUP_DIR"
if [ "$HOST_NODE_MAJOR" -ge 22 ] && [ -f "$DB_PATH" ] && [ -f "$APP_DIR/backup.js" ]; then
  (cd "$APP_DIR" && DATA_DIR="$DATA_DIR" "$NODE_BIN" "$APP_DIR/backup.js" "$BACKUP_DIR/$BACKUP_NAME")
  BACKUP_PATH="$BACKUP_DIR/$BACKUP_NAME"
  echo "Backup saved (host node): $BACKUP_PATH"
elif sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" test -f /app/data/park.sqlite 2>/dev/null; then
  sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" node /app/backup.js "/app/backup/$BACKUP_NAME"
  BACKUP_PATH="$BACKUP_DIR/$BACKUP_NAME"
  echo "Backup saved (docker exec): $BACKUP_PATH"
else
  echo "Skip backup (no active park.sqlite found via host node or docker)"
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

restore_database() {
  # 新版本启动时会把 SQLite 升级到 v11；旧程序无法打开新库，因此失败回滚必须同时恢复数据快照。
  if [ -z "$BACKUP_PATH" ] || [ ! -f "$BACKUP_PATH" ]; then
    echo "No pre-deploy database backup to restore." >&2
    return 0
  fi
  if [ -f "$DB_PATH" ]; then
    failed_db="$DB_PATH.failed"
    rm -f "$failed_db" "$failed_db-wal" "$failed_db-shm" 2>/dev/null || true
    mv "$DB_PATH" "$failed_db" 2>/dev/null || cp -a "$DB_PATH" "$failed_db" 2>/dev/null || true
    rm -f "$DB_PATH-wal" "$DB_PATH-shm" 2>/dev/null || true
    if install -m 600 "$BACKUP_PATH" "$DB_PATH" 2>/dev/null; then
      chown --reference="$failed_db" "$DB_PATH" 2>/dev/null || sudo -n chown --reference="$failed_db" "$DB_PATH" 2>/dev/null || true
      echo "Database restored from $BACKUP_PATH (failed copy kept at $failed_db)." >&2
    else
      echo "WARNING: failed to restore database from $BACKUP_PATH" >&2
    fi
  elif sudo -n /usr/bin/docker exec "$DOCKER_CONTAINER" test -f /app/data/park.sqlite 2>/dev/null; then
    if sudo -n /usr/bin/docker cp "$BACKUP_PATH" "$DOCKER_CONTAINER:/app/data/park.sqlite" >/dev/null 2>&1; then
      echo "Database restored inside container $DOCKER_CONTAINER." >&2
    else
      echo "WARNING: failed to restore database inside container $DOCKER_CONTAINER" >&2
    fi
  else
    echo "WARNING: no database found to restore at $DB_PATH" >&2
  fi
}

rollback() {
  echo "!!! Health check failed — rolling back code and database..." >&2
  sudo -n /usr/bin/systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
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
  restore_database
  sudo -n /usr/bin/systemctl restart "$SERVICE_NAME" || true
  echo "Rollback completed. Recent service logs:" >&2
  sudo -n /usr/bin/journalctl -u "$SERVICE_NAME" -n 40 --no-pager >&2 || true
}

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
HEALTHY=0
for i in $(seq 1 20); do
  if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  sleep 1
done

if [ "$HEALTHY" -ne 1 ]; then
  rollback
  exit 1
fi

rm -f "$PACKAGE_PATH"
echo "Deploy succeeded! Service $SERVICE_NAME is healthy."
