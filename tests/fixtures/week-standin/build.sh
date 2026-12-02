#!/usr/bin/env bash
# Builds the stand-in window: clones itsdangerous (network), writes one git bundle per ticket holding the history up to
# that ticket's base only (refs/heads/main at the base), fills window.json with full commit shas, and appends each
# ticket's FAKE-RUN-B64 line (tickets/t<k>.fake.sh, base64) to its text.
#   bash tests/fixtures/week-standin/build.sh <out dir>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=$1; mkdir -p "$out"; out=$(cd "$out" && pwd)
w=$out/standin-itsdangerous
rm -rf "$w"; mkdir -p "$w/bundles" "$w/tickets"
cp -r "$here/environment" "$here/tests" "$w/"
src=$(mktemp -d); trap 'rm -rf "$src"' EXIT
git clone -q https://github.com/pallets/itsdangerous.git "$src/repo"
python3 - "$here/window.template.json" "$w/window.json" "$src/repo" <<'PY'
import json, subprocess, sys
t = json.load(open(sys.argv[1])); repo = sys.argv[3]
full = lambda c: subprocess.check_output(["git", "-C", repo, "rev-parse", c + "^{commit}"], text=True).strip()
for k in t["tickets"]:
    k["base_commit"], k["merge_commit"] = full(k["base_commit"]), full(k["merge_commit"])
json.dump(t, open(sys.argv[2], "w"), indent=1)
PY
for k in 1 2 3; do
  base=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tickets"][int(sys.argv[2])-1]["base_commit"])' "$w/window.json" $k)
  git -C "$src/repo" branch -qf "wk$k" "$base"
  (cd "$src/repo" && git bundle create -q "$w/bundles/b$k.bundle" "refs/heads/wk$k" 2>/dev/null)
  git -C "$src/repo" update-ref -d "refs/heads/wk$k"
  { cat "$here/tickets/t$k.md"; echo; echo "FAKE-RUN-B64:$(base64 -w0 < "$here/tickets/t$k.fake.sh")"; } > "$w/tickets/t$k.md"
done
echo "$w"
