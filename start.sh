#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Subline needs Node.js. Install it from https://nodejs.org and run this again."
  exit 1
fi
exec node scripts/start.mjs "$@"
