#!/usr/bin/env bash
# Rebuild the self-contained web bundle. The generated files in web/ are checked in,
# so you only need to run this after editing web-src/.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund
fi

npx esbuild web-src/app.js \
  --bundle --minify --format=iife --platform=browser --target=es2020 \
  --outfile=web/app.js

cp web-src/style.css web/style.css
echo "Built web/app.js ($(wc -c < web/app.js | tr -d ' ') bytes) and web/style.css"
