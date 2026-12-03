#!/usr/bin/env bash
# Regenerate src/types/supabase.generated.ts from the schema in this repo
# (supabase/baseline + supabase/migrations), never from a hosted project.
#
#   npm run db:types                         # builds a fresh plain Postgres DB, then generates
#   DATABASE_URL=postgres://... npm run db:types   # use this local database as it is
#                                                  # (must be built by scripts/db/build-fresh.sh)
#
# Without DATABASE_URL it needs a running local Postgres 17 at
# postgresql://postgres@127.0.0.1:55432/postgres (as in .github/workflows/db-baseline.yml)
# and builds the schema there with build-fresh.sh --plain-postgres.
#
# `supabase gen types --db-url` runs the postgres-meta image, so Docker must be running.
# The CLI version is pinned so CI and local runs produce the same file.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$ROOT/src/types/supabase.generated.ts"
SUPABASE_CLI_VERSION="${SUPABASE_CLI_VERSION:-2.117.0}"

if [[ -n "${DATABASE_URL:-}" ]]; then
  BUILD=0
else
  DATABASE_URL="postgresql://postgres@127.0.0.1:55432/postgres"
  BUILD=1
fi

# Local databases only: never production or any hosted Supabase project.
if [[ "$DATABASE_URL" == *supabase.co* || "$DATABASE_URL" == *supabase.com* ]]; then
  echo "Refusing: DATABASE_URL points at a hosted Supabase project. Types come from a local build of the repo schema." >&2
  exit 1
fi
host="$(sed -E 's#^[a-z]+://([^@/]*@)?\[?([^]:/?]+)\]?.*$#\2#' <<<"$DATABASE_URL")"
case "$host" in
  127.0.0.1|localhost|::1|host.docker.internal) ;;
  *) echo "Refusing: $host is not a local database host." >&2; exit 1 ;;
esac

if [[ $BUILD == 1 ]]; then
  DATABASE_URL="$DATABASE_URL" "$ROOT/scripts/db/build-fresh.sh" --plain-postgres
fi

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
npx --yes "supabase@$SUPABASE_CLI_VERSION" gen types typescript \
  --db-url "$DATABASE_URL" --schema public > "$tmp"

# A failed generation can print an error document instead of types: never write that.
if ! grep -q "export type Database" "$tmp"; then
  echo "supabase gen types did not return TypeScript types:" >&2
  head -c 2000 "$tmp" >&2
  exit 1
fi

mv "$tmp" "$OUT"
trap - EXIT
echo "Wrote $OUT ($(grep -c 'Row: {' "$OUT") tables and views)"
