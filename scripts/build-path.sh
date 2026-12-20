#!/usr/bin/env bash
# Build the frontend for hosting under a URL prefix (example: /tushuo/).
# Usage: ./scripts/build-path.sh [/tushuo/]
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="${1:-/tushuo/}"
case "$BASE" in */) ;; *) BASE="$BASE/" ;; esac
DEMO_PATH="$(node -e "console.log(JSON.parse(require('fs').readFileSync('demo/demo-meta.json','utf8')).sharePath || '')")"
DEMO_WITH_BASE=""
if [ -n "$DEMO_PATH" ]; then DEMO_WITH_BASE="${BASE%/}${DEMO_PATH}"; fi
echo "base=$BASE demo=$DEMO_WITH_BASE"
pnpm exec tsc --noEmit
VITE_BASE_PATH="$BASE" VITE_DEMO_SHARE_PATH="$DEMO_WITH_BASE" pnpm exec vite build --outDir dist-path --emptyOutDir
