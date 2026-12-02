#!/bin/bash
# Oracle check for week-eng windows, run on a Ubicloud VM (as root, Docker installed).
#
#   sudo bash scripts/week-eng/oracle-check.sh --windows sh-2026-10-18,black-2026-10-04 \
#        --cache ~/work/cache --out /oracle/out [--parallel 3] [--clones /oracle/clones]
#
# For each window it makes a bare clone of the repository (git only, no API), writes the
# per-ticket bundles B_k with build-tasks.py bundles, then runs oracle_check.py, which builds the
# window image, resets a persistent /work/<repo> from B_k for each ticket, installs offline in a
# --network none container and grades a do-nothing agent and the team's own fix (see its header).
# Windows run in parallel (--parallel, default 3); tickets inside a window run in order.
# Results: <out>/<window>/oracle-check.json plus per-ticket logs; progress in <out>/<window>.log.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
windows="" cache="" out="" parallel=3 clones=/oracle/clones only="" timing=""
while [ $# -gt 0 ]; do
  case $1 in
    --windows) windows=$2; shift 2 ;;
    --cache) cache=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --parallel) parallel=$2; shift 2 ;;
    --clones) clones=$2; shift 2 ;;
    --only) only=$2; shift 2 ;;
    --time-only) timing=--time-only; shift ;;
    --probe) timing=--probe; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$windows" ] && [ -n "$cache" ] && [ -n "$out" ] || { echo "need --windows, --cache and --out" >&2; exit 2; }
mkdir -p "$out" "$clones"
cd "$root"
for w in ${windows//,/ }; do
  repo=$(python3 -c "import json;print(json.load(open('tasks/week-eng/$w/window.json'))['repo'])")
  dir="$clones/${repo//\//__}.git"
  [ -d "$dir" ] || git clone -q --bare "https://github.com/$repo.git" "$dir"
done
python3 scripts/week-eng/build-tasks.py bundles --windows "$windows" --clones "$clones" --cache "$cache" --scratch "$out/.scratch" ${only:+--only $only} 2>&1 | tail -3
printf '%s\n' ${windows//,/ } | xargs -P "$parallel" -I{} bash -c \
  "python3 '$here/oracle_check.py' --window {} --tasks tasks/week-eng --cache '$cache' --out '$out' ${only:+--only $only} $timing > '$out/{}.log' 2>&1; echo \"{} exit \$?\" >> '$out/done.txt'"
echo "all windows finished" >> "$out/done.txt"
