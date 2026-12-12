#!/bin/sh
set -e

KONOMI_DB_DATA="/config/mysql"
SOCKET="/run/mysqld/mysqld.sock"
MARIADB_PID=""
APP_PID=""
STOP_REQUESTED=""

# ── Run as root, switch to PUID/PGID for the app ─────────────
# The entrypoint starts MariaDB as the mysql user and the app as PUID/PGID, so
# it has to start as root. `docker run --user` is not supported.
if [ "$(id -u)" != "0" ]; then
  echo "ERROR: the container must start as root; set PUID/PGID instead of --user" >&2
  exit 1
fi

# ── Require explicit PUID/PGID ───────────────────────────────
# A wrong default silently produces empty scans (EACCES on bind-mounted
# volumes), which is harder to debug than a startup failure. Force the
# operator to state the host UID/GID that owns the mounted images.
missing=""
[ -z "$PUID" ] && missing="$missing PUID"
[ -z "$PGID" ] && missing="$missing PGID"
if [ -n "$missing" ]; then
  echo "ERROR: required environment variable(s) not set:$missing" >&2
  echo "       Set PUID and PGID to the host user/group that owns the mounted /images volume." >&2
  echo "       Example (Synology with shared 'users' group): -e PUID=1026 -e PGID=100" >&2
  exit 1
fi
case "$PUID" in *[!0-9]*) echo "ERROR: PUID must be numeric, got: $PUID" >&2; exit 1 ;; esac
case "$PGID" in *[!0-9]*) echo "ERROR: PGID must be numeric, got: $PGID" >&2; exit 1 ;; esac

# ── MariaDB ──────────────────────────────────────────────────
# root authenticates over the socket (unix_socket), so no password is stored.
mariadb_root() {
  mariadb --protocol=socket --socket="$SOCKET" -uroot "$@"
}

start_mariadb() {
  mkdir -p /run/mysqld "$KONOMI_DB_DATA"
  chown mysql:mysql /run/mysqld
  chown -R mysql:mysql "$KONOMI_DB_DATA"

  if [ ! -d "$KONOMI_DB_DATA/mysql" ]; then
    echo "Initializing MariaDB data directory..."
    if ! mariadb-install-db --user=mysql --datadir="$KONOMI_DB_DATA" \
        --skip-test-db > /tmp/mariadb-install-db.log 2>&1; then
      cat /tmp/mariadb-install-db.log >&2
      echo "ERROR: mariadb-install-db failed" >&2
      exit 1
    fi
  fi

  echo "Starting MariaDB..."
  mariadbd --user=mysql --datadir="$KONOMI_DB_DATA" \
    --skip-networking=0 --bind-address=127.0.0.1 --port=3306 \
    --socket="$SOCKET" &
  MARIADB_PID=$!

  i=0
  until mariadb_root -e "SELECT 1" > /dev/null 2>&1; do
    if ! kill -0 "$MARIADB_PID" 2> /dev/null; then
      echo "ERROR: MariaDB exited during startup" >&2
      exit 1
    fi
    i=$((i + 1))
    if [ "$i" -ge 30 ]; then
      echo "ERROR: MariaDB failed to start within 30 seconds" >&2
      exit 1
    fi
    sleep 1
  done

  # A data directory written by an older MariaDB (e.g. an earlier image) needs
  # its system tables upgraded. No-op once the directory matches this server.
  mariadb-upgrade --protocol=socket --socket="$SOCKET" -uroot --silent \
    || echo "WARNING: mariadb-upgrade failed; continuing" >&2

  # Every boot, not only the first: a first run interrupted after
  # mariadb-install-db would otherwise never get the user. The database itself
  # and all schema migrations are applied by the app at startup
  # (src/core/lib/db.ts:runMigrations + src/server/db.ts:ensureDatabase).
  mariadb_root <<'EOSQL'
CREATE USER IF NOT EXISTS 'konomi'@'127.0.0.1' IDENTIFIED BY 'konomi';
GRANT ALL PRIVILEGES ON `konomi`.* TO 'konomi'@'127.0.0.1';
FLUSH PRIVILEGES;
EOSQL

  echo "MariaDB ready."
}

stop_mariadb() {
  [ -n "$MARIADB_PID" ] || return 0
  echo "Stopping MariaDB..."
  mariadb_root -e "SHUTDOWN" > /dev/null 2>&1 \
    || kill -TERM "$MARIADB_PID" 2> /dev/null \
    || true
  wait "$MARIADB_PID" 2> /dev/null || true
  MARIADB_PID=""
  echo "MariaDB stopped."
}

# ── Signals ──────────────────────────────────────────────────
# tini (PID 1) forwards `docker stop`'s SIGTERM to this shell only. Pass it on
# to the app; the app drains its scans and closes its DB connections, and
# MariaDB is shut down after the app exits (below). Exiting with `exec` here
# would leave MariaDB to be SIGKILLed when the container stops.
forward_signal() {
  STOP_REQUESTED=1
  if [ -n "$APP_PID" ]; then
    kill -TERM "$APP_PID" 2> /dev/null || true
  fi
}
trap forward_signal TERM INT HUP

# ── Main ─────────────────────────────────────────────────────
mkdir -p /config
start_mariadb

# Stopped while MariaDB was starting: do not start the app at all.
if [ -n "$STOP_REQUESTED" ]; then
  stop_mariadb
  exit 0
fi

# /config (except the MariaDB data directory) belongs to the app user. Only
# entries with another owner are changed, so a large thumb-cache is walked but
# not rewritten on every boot, and a PUID/PGID change is picked up.
find /config -path "$KONOMI_DB_DATA" -prune -o \
  \( ! -user "$PUID" -o ! -group "$PGID" \) -exec chown "$PUID:$PGID" {} + \
  || echo "WARNING: could not change the owner of every file under /config" >&2

echo "Starting Konomi as uid=$PUID gid=$PGID"
gosu "$PUID:$PGID" "$@" &
APP_PID=$!
# A signal that arrived between the check above and here found no APP_PID.
if [ -n "$STOP_REQUESTED" ]; then
  kill -TERM "$APP_PID" 2> /dev/null || true
fi

status=0
wait "$APP_PID" || status=$?
# A trapped signal interrupts `wait` (status > 128) while the app is still
# shutting down; keep waiting for its real exit status.
while kill -0 "$APP_PID" 2> /dev/null; do
  status=0
  wait "$APP_PID" || status=$?
done
APP_PID=""

stop_mariadb
exit "$status"
