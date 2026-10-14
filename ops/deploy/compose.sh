#!/usr/bin/env bash
set -euo pipefail
set -a
source /etc/trade-kit/deployment.env
set +a
release=$(readlink -f /var/lib/trade-kit/current)
export TRADE_KIT_IMAGE_TAG=$(basename "$release")
exec docker compose --project-name trade-kit --project-directory "$release" --env-file /etc/trade-kit/deployment.env -f "$release/compose.yaml" -f /etc/trade-kit/compose.production.yaml "$@"
