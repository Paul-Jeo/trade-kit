#!/usr/bin/env bash
set -euo pipefail
umask 077
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy || true
exec 9>/run/lock/trade-kit-update.lock
flock -n 9 || exit 0
repo=/root/repo/trade-kit
branch=main
base=/var/lib/trade-kit
install -d -m 700 "$base/releases" /var/backups/trade-kit
git -C "$repo" fetch origin "$branch:refs/remotes/origin/$branch"
target=$(git -C "$repo" rev-parse "origin/$branch")
current=$(cat /etc/trade-kit/deployed.sha 2>/dev/null || true)
if test "$target" = "$current"; then echo "Trade Kit is current: $target"; exit 0; fi
if test -n "$current"; then
  git -C "$repo" merge-base --is-ancestor "$current" "$target" || { echo 'Refusing non-fast-forward deployment.'; exit 3; }
  if ! git -C "$repo" diff --quiet "$current" "$target" -- server/migrations.sql compose.yaml ops/init-app-role.sql; then
    echo 'Database or container topology changed. Automatic deployment requires a migration review; running version is unchanged.'
    exit 3
  fi
fi
test -z "$(git -C "$repo" status --porcelain)" || { echo 'Server checkout has local changes; refusing overwrite.'; exit 3; }
release="$base/releases/$target"
if ! test -d "$release"; then
  install -d -m 755 "$release"
  git -C "$repo" archive "$target" | tar -x --no-same-owner --same-permissions -C "$release"
fi
chmod -R a+rX "$release"
if ! docker image inspect "trade-kit:$target" >/dev/null 2>&1; then
  docker build -t "trade-kit:$target" "$release"
fi
docker run --rm --network none --entrypoint /opt/quote-python/bin/python3 \
  -v /opt/trade-kit/fonts:/fonts:ro \
  -e QUOTE_FONT_ZH=/fonts/zh.ttf -e QUOTE_FONT_ZH_BOLD=/fonts/zh-bold.ttf \
  -e QUOTE_FONT_LATIN=/fonts/latin.ttf -e QUOTE_FONT_LATIN_BOLD=/fonts/latin-bold.ttf \
  "trade-kit:$target" ops/font-check.py --require-env
backup=''
if test -n "$current"; then
  backup="/var/backups/trade-kit/pre-deploy-$(date -u +%Y%m%dT%H%M%SZ)-$current.dump"
  /usr/local/bin/trade-kit-compose exec -T postgres pg_dump -U postgres -d trade_kit -Fc > "$backup"
  test -s "$backup"
  sha256sum "$backup" > "$backup.sha256"
  /usr/local/bin/trade-kit-compose stop api worker translation-worker
fi
ln -s "$release" "$base/current.next"
mv -Tf "$base/current.next" "$base/current"
set +e
/usr/local/bin/trade-kit-compose up -d --no-build --wait --wait-timeout 180
rc=$?
if test "$rc" = 0; then
  for attempt in $(seq 1 30); do
    if curl --noproxy '*' -fsS http://127.0.0.1:3300/api/session | python3 -c 'import json,sys; d=json.load(sys.stdin); assert isinstance(d.get("configured"),bool)'; then break; fi
    if test "$attempt" = 30; then rc=1; fi
    sleep 2
  done
fi
if test "$rc" = 0; then
  /usr/local/bin/trade-kit-compose exec -T api node ops/check.mjs --url http://127.0.0.1:3000
  rc=$?
  # Exit 2 reports task-history/backlog warnings, not application failure.
  if test "$rc" = 2; then rc=0; fi
fi
set -e
if test "$rc" != 0; then
  echo 'Deployment health check failed.'
  if test -n "$current"; then
    ln -s "$base/releases/$current" "$base/current.rollback"
    mv -Tf "$base/current.rollback" "$base/current"
    /usr/local/bin/trade-kit-compose up -d --no-build --wait --wait-timeout 180
    echo "Previous application image restored; database backup: $backup"
  fi
  exit 1
fi
git -C "$repo" merge --ff-only "$target"
printf '%s\n' "$target" > /etc/trade-kit/deployed.sha
date -u +%FT%TZ > /etc/trade-kit/deployed-at
echo "Trade Kit deployed: $target"
