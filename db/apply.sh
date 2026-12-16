#!/usr/bin/env bash
# Apply migrations (and optionally demo data) to $DATABASE_URL.
# Usage: DATABASE_URL=postgres://... db/apply.sh [--seed]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
for f in "$here"/migrations/*.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
if [[ "${1:-}" == "--seed" ]]; then
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$here/seed/demo.sql"
fi
