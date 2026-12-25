#!/usr/bin/env bash
# Copy the published state into the state folder, before the watchers run.
#
# The publish step replaces the djt-data branch, so a run that starts from
# nothing by mistake erases the record. Only a remote that answers and has no
# such branch is a first run. Any other failure stops the workflow here.
set -euo pipefail

state="${DJT_STATE_DIR:-state}"
mkdir -p "$state"

found=0
git ls-remote --exit-code origin refs/heads/djt-data >/dev/null || found=$?
case "$found" in
  0) ;;
  2) echo "no djt-data branch yet, so this is the first run"; exit 0 ;;
  *) echo "::error::cannot read the djt-data branch (git exit code $found), so nothing may be published"; exit 1 ;;
esac

git fetch --quiet --depth=1 origin refs/heads/djt-data
git archive FETCH_HEAD | tar -x -C "$state"
for file in "$state"/*.json; do
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$file" ||
    { echo "::error::$file is damaged, so nothing may be published"; exit 1; }
done
echo "restored" $(ls "$state")
