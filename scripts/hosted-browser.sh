#!/usr/bin/env bash
# Run only against the migrated, disposable PostgreSQL fixture from check-postgres.
set -euo pipefail
cd "$(dirname "$0")/../server"
test -x ../web/node_modules/.bin/playwright
( cd ../web && node_modules/.bin/vite build )
exec .venv/bin/python ../scripts/hosted-browser.py
