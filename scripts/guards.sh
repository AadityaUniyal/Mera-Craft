#!/usr/bin/env bash
# Repository guards, run in CI on every push (GAME_PLAN.md §7).
#   1. IP guard: no third-party game names or assets in tracked files or file names.
#   2. Honesty guard: no hardcoded "real model" flags or literal confidence numbers in app code.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail=0

IP_TERMS='minecraft|mojang|crafatar|mc-heads|creeper|enderman|nether|redstone|villager|steve|alex|mc-(btn|panel|slot|xp)'

# Documents that must name the old IP in order to explain its removal.
ALLOW=(':!docs/AUDIT.md' ':!GAME_PLAN.md' ':!scripts/guards.sh')

echo "== IP guard: file contents"
hits=$(git grep -n -I -i -w -E "$IP_TERMS" -- . "${ALLOW[@]}" || true)
if [[ -n "$hits" ]]; then
  echo "$hits"
  echo "IP guard failed: remove the terms above (allowlist: docs/AUDIT.md, GAME_PLAN.md)."
  fail=1
else
  echo "ok"
fi

echo "== IP guard: file names"
names=$(git ls-files | grep -i -E "$IP_TERMS" || true)
if [[ -n "$names" ]]; then
  echo "$names"
  echo "IP guard failed: rename the files above."
  fail=1
else
  echo "ok"
fi

echo "== Honesty guard: app code"
honesty=$(git grep -n -I -E 'isRealInference|isModelReal|REAL_MODEL|confidence[[:space:]]*[:=][[:space:]]*[0-9]' -- 'apps/web/*.ts' 'apps/web/*.tsx' 'apps/web/*.js' || true)
if [[ -n "$honesty" ]]; then
  echo "$honesty"
  echo "Honesty guard failed: AI numbers must come from a live forward pass or eval/results.json, never literals."
  fail=1
else
  echo "ok"
fi

exit $fail
