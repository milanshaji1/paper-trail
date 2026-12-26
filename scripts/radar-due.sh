#!/usr/bin/env bash
# Succeeds when the radar should run: 14 minutes or more after its last run.
#
# The safety providers are free services, so every quarter of an hour is as
# often as we ask them. GitHub starts this workflow late and at odd minutes, so
# the test is the time since the last run and not the clock. FORCE_RADAR=true
# skips it.
set -euo pipefail

[ "${FORCE_RADAR:-}" = "true" ] && exit 0

last=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).lastRun || 0' \
  "${DJT_STATE_DIR:-state}/meme-state.json" 2>/dev/null || echo 0)
minutes=$(( ($(date +%s) - last / 1000) / 60 ))
[ "$minutes" -ge 14 ] && exit 0

echo "the radar ran $minutes min ago, so it is not due"
exit 1
