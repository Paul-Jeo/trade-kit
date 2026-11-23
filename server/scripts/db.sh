#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
PG_BIN="${QUOTE_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
DB_DIR="$PWD/.local/postgres"
export PGHOST=127.0.0.1 PGPORT=55432
case "${1:-start}" in
 start)
  mkdir -p "$PWD/.local"
  if [ ! -f "$DB_DIR/PG_VERSION" ]; then "$PG_BIN/initdb" -D "$DB_DIR" --auth-local=trust --auth-host=trust >/dev/null; fi
  if ! "$PG_BIN/pg_ctl" -D "$DB_DIR" status >/dev/null 2>&1; then "$PG_BIN/pg_ctl" -D "$DB_DIR" -l "$PWD/.local/postgres.log" -o "-h 127.0.0.1 -p 55432" -w start; fi
  "$PG_BIN/psql" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='trade_kit'" | grep -qx 1 || "$PG_BIN/createdb" trade_kit
  ;;
 stop) "$PG_BIN/pg_ctl" -D "$DB_DIR" -w stop ;;
 backup) [ -n "${2:-}" ]; "$PG_BIN/pg_dump" -Fc "${DATABASE_URL:-postgresql://localhost:55432/trade_kit}" -f "$2" ;;
 restore)
  [ -n "${2:-}" ]; [ -n "${3:-}" ]
  case "$3" in trade_kit_restore_*) ;; *) echo 'Restore requires a NEW trade_kit_restore_* database.' >&2; exit 1;; esac
  "$PG_BIN/createdb" "$3"
  "$PG_BIN/pg_restore" --exit-on-error -d "$3" "$2"
  ;;
 *) exit 1 ;;
esac
