#!/usr/bin/env bash
# Ends every login: access tokens, renewals and pending approval codes.
#
#   bash scripts/revoke-all.sh             # dry run: counts only
#   bash scripts/revoke-all.sh --confirm   # deletes them
#
# Every client then has to sign in again. Change MCP_APPROVAL_CODE first if it may
# have leaked. Add --local to work on wrangler dev's storage instead of production.
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIRM=0
WHERE="--remote"
for arg in "$@"; do
  case "$arg" in
    --confirm) CONFIRM=1 ;;
    --local) WHERE="--local" ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Renewals first, so nothing can mint a new access token while the rest is deleted.
for prefix in refresh_login: refresh: code: bearer:; do
  npx wrangler kv key list --binding GHL_OAUTH_KV "$WHERE" --prefix "$prefix" > "$TMP/list.json"
  count="$(node -e '
    const fs = require("fs");
    const names = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).map((k) => k.name);
    fs.writeFileSync(process.argv[2], JSON.stringify(names));
    console.log(names.length);
  ' "$TMP/list.json" "$TMP/names.json")"
  echo "$prefix $count"
  if [ "$CONFIRM" = 1 ] && [ "$count" -gt 0 ]; then
    npx wrangler kv bulk delete "$TMP/names.json" --binding GHL_OAUTH_KV "$WHERE" --force
  fi
done

if [ "$CONFIRM" = 1 ]; then echo "Done. Every client must sign in again."
else echo "Dry run: nothing deleted. Add --confirm to end these logins."; fi
