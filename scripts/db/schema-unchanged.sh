#!/usr/bin/env bash
# TEST-1: the SQL test suite must leave the schema as it found it.
#   scripts/db/schema-unchanged.sh save  <file>   # after build-fresh: fingerprint of the public schema
#   scripts/db/schema-unchanged.sh check <file>   # after the suite: fails and lists what changed
# The fingerprint (scripts/db/schema-fingerprint.sql) covers functions (body, grants, owner), views,
# triggers, row-level policies, column defaults and table/sequence grants. A test that re-runs an older
# migration must do it inside a transaction it rolls back (begin; \ir ...; rollback;), otherwise every later
# test runs against the older bodies.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
mode="${1:-}"; file="${2:-}"
[[ -n "$mode" && -n "$file" ]] || { sed -n '2,4p' "$0"; exit 2; }
fingerprint() { psql "$DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1 -f "$ROOT/scripts/db/schema-fingerprint.sql"; }
case "$mode" in
  save)
    fingerprint > "$file"
    echo "schema fingerprint: $(wc -l < "$file") objects saved to $file"
    ;;
  check)
    after="$(mktemp)"
    fingerprint > "$after"
    changed="$(diff "$file" "$after" | grep '^[<>]' | cut -c3- | cut -d'|' -f1,2 | sort -u || true)"
    rm -f "$after"
    if [[ -n "$changed" ]]; then
      echo "The SQL tests changed $(grep -c . <<< "$changed") schema object(s) (kind|name):"
      echo "$changed"
      echo "A test re-ran an older migration and kept it: wrap the re-run in begin; ... rollback;"
      exit 1
    fi
    echo "schema unchanged: $(wc -l < "$file") objects"
    ;;
  *) echo "unknown mode: $mode" >&2; exit 2 ;;
esac
