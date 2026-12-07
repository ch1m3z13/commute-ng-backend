#!/usr/bin/env bash
# Build the Vue SPA and stage it into ./public so the backend image can serve
# the app and the API from one origin (the AppSail deployment shape).
#
#   ./scripts/stage-frontend.sh [path-to-frontend]
#
# Default assumes the sibling checkout used in this monorepo:
#   commute-ng/commute-ng-frontend
set -euo pipefail

cd "$(dirname "$0")/.."
FRONTEND_DIR="${1:-../commute-ng-frontend}"

if [ ! -f "$FRONTEND_DIR/package.json" ]; then
  echo "no frontend package.json at $FRONTEND_DIR — pass the path as \$1" >&2
  exit 1
fi

npm --prefix "$FRONTEND_DIR" run build

rm -rf public
mkdir -p public
cp -a "$FRONTEND_DIR/dist/." public/

echo "staged $(find public -type f | wc -l | tr -d ' ') files into $(pwd)/public"
