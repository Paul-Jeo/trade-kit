#!/usr/bin/env bash
# Scheduled database backup with retention. Installed as /usr/local/sbin/trade-kit-backup.
# Reuses ops/backup.mjs (dump + SHA-256 manifest + COMPLETE marker), so ops/backup.mjs restore accepts the output.
# Deletes only its own scheduled-YYYYMMDDTHHMMSSZ directories. Never touches pre-deploy dumps, the database or volumes.
set -uo pipefail
umask 077
config=${TRADE_KIT_BACKUP_CONFIG:-/etc/trade-kit/backup.env}
if test -r "$config"; then set -a; source "$config" || exit 3; set +a; fi
dir=${BACKUP_DIR:-/var/backups/trade-kit/daily}
keep_days=${KEEP_DAYS:-14}
keep_min=${KEEP_MIN:-3}
lock=${BACKUP_LOCK-/run/lock/trade-kit-update.lock}
lock_wait=${BACKUP_LOCK_WAIT:-3600}
pattern='^scheduled-[0-9]{8}T[0-9]{6}Z$'

stamp() { date -u +%FT%TZ; }
note() { echo "$1"; test -d "$dir" && printf '%s %s\n' "$(stamp)" "$1" >> "$dir/backup.log"; return 0; }
fail() { echo "Trade Kit scheduled backup FAILED: $1" >&2; test -d "$dir" && printf '%s FAILED: %s\n' "$(stamp)" "$1" >> "$dir/backup.log"; exit "${2:-1}"; }

case "$keep_days" in ''|*[!0-9]*) fail 'KEEP_DAYS must be a whole number' 3;; esac
case "$keep_min" in ''|*[!0-9]*|0) fail 'KEEP_MIN must be a whole number of at least 1' 3;; esac
case "$dir" in /?*) ;; *) fail 'BACKUP_DIR must be an absolute path' 3;; esac
test "$dir" != / || fail 'BACKUP_DIR must not be /' 3
install -d -m 700 "$dir" || fail "cannot create $dir" 3

if test -n "$lock"; then
  # Shared with trade-kit-update: a backup waits for a running deployment; an update started meanwhile retries later.
  exec 9>"$lock" || fail 'cannot open lock file'
  flock -w "$lock_wait" 9 || fail 'deployment lock still held; backup skipped'
fi

name="scheduled-$(date -u +%Y%m%dT%H%M%SZ)"
out="$dir/$name"
default_backup() {
  # The application image carries ops/backup.mjs and the PostgreSQL 17 client; the container user node writes the mount.
  chown 1000:1000 "$dir" || return 1
  /usr/local/bin/trade-kit-compose run --rm --no-deps -T --entrypoint node -v "$dir:/backup" api \
    ops/backup.mjs backup --chat-media-root /app/chat-media --out "/backup/$(basename "$1")"
}
note "Backup started: $name"
if test -n "${BACKUP_COMMAND:-}"; then $BACKUP_COMMAND "$out"; else default_backup "$out"; fi
rc=$?
test "$rc" = 0 || fail "backup command exited $rc; $name is incomplete and old backups were kept"
test -f "$out/COMPLETE" && test -s "$out/database.dump" || fail "$name has no complete dump; old backups were kept"
note "Backup complete: $name"

# Retention by the timestamp in the name. The newest KEEP_MIN complete backups always stay.
now=$(date -u +%s)
cutoff_at=$((now - keep_days * 86400))
cutoff=$(date -u -d "@$cutoff_at" +%Y%m%dT%H%M%SZ 2>/dev/null || date -u -r "$cutoff_at" +%Y%m%dT%H%M%SZ) || fail 'cannot compute retention date'
complete=0
for entry in $(ls -1 "$dir" | grep -E "$pattern" | sort -r); do
  path="$dir/$entry"
  test -d "$path" && ! test -L "$path" || continue
  if test -f "$path/COMPLETE"; then
    complete=$((complete + 1))
    test "$complete" -le "$keep_min" && continue
  fi
  stamp_of=${entry#scheduled-}
  if [[ "$stamp_of" > "$cutoff" || "$stamp_of" == "$cutoff" ]]; then continue; fi
  rm -rf -- "$path" || fail "could not delete old backup $entry"
  note "Old backup deleted: $entry"
done
note "Retention done: keep ${keep_days} days, at least ${keep_min} complete backups"
