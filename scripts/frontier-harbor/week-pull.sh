#!/usr/bin/env bash
# Copies a week shard's results off its Ubicloud VM while the run goes on (internal-task; Harness Evals crew rule: results leave
# each VM during the run, and no paid fan-out depends on one controller's local state). Run it on the controller as a
# background job beside the VM's week.ts:
#
#   bash scripts/frontier-harbor/week-pull.sh --vm <vm name> --shard-dir <the shard folder on the VM> --dest <local folder>
#       [--phase look|rest|all, default all] [--interval <seconds, default 60>] [--keep <tarballs per week-run, default all>]
#
# Each round pulls the shard folder through ubi-runner.sh pull --since-mark, so only files changed since the last round
# travel: the packed backup tarballs week.ts writes after every scored ticket (backup/<week-run>/after-t<k>.tgz, each one
# week-run's work/, home/, records/ and, for QM, qm-state/), backup/index.jsonl, run.log, trials.jsonl, manifest.json and
# the ledger. A tarball still being written (.after-t<k>.tgz or .stop-t<k>.tgz) is skipped. Then every tarball index.jsonl names is checked
# against its size and sha256; a good one is added to <dest>/verified.jsonl, a bad one is pulled again by name. The VM keeps
# only the last two tarballs per week-run; the controller keeps every one, so a lost VM loses at most the running ticket.
# With --keep N the controller deletes verified tarballs beyond the newest N of each week-run (a tarball holds the whole
# week-run, records included, so the newest one is enough to resume or to read the evidence); a deleted one stays in
# verified.jsonl and is never pulled again.
# It stops after the round that sees week.ts's "done: phase=<phase>" line for the phase it watches (the look and the rest
# share one run.log, so a rest worker never stops on the look's line) and has pulled and verified every tarball, or when
# <dest>/STOP exists. If the last pulls keep failing it tries 5 more rounds, then exits 1 naming what is unverified.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
vm="" shard="" dest="" interval=60 keep=0 phase=all
while [ $# -gt 0 ]; do
  case $1 in
    --vm) vm=$2; shift 2 ;;
    --shard-dir) shard=${2%/}; shift 2 ;;
    --dest) dest=$2; shift 2 ;;
    --interval) interval=$2; shift 2 ;;
    --keep) keep=$2; shift 2 ;;
    --phase) phase=$2; shift 2 ;;
    *) echo "week-pull: unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$vm" ] && [ -n "$shard" ] && [ -n "$dest" ] || { echo "usage: week-pull.sh --vm <vm> --shard-dir <dir on the VM> --dest <local dir> [--interval <s>]" >&2; exit 2; }
mkdir -p "$dest"
name=$(basename "$shard")
local_shard="$dest/$name"
mark=".week-pull-$name.mark"
log() { echo "$(date -u +%FT%TZ) week-pull: $*" | tee -a "$dest/week-pull.log"; }
ubi() { bash "$repo/scripts/ubicloud/ubi-runner.sh" "$@"; }

# Prints the index entries whose local tarball is missing or wrong; appends the good ones to verified.jsonl.
verify() {
  python3 - "$local_shard/backup" "$dest/verified.jsonl" <<'EOF'
import hashlib, json, os, sys
from datetime import datetime, timezone
root, out = sys.argv[1:3]
index = os.path.join(root, "index.jsonl")
if not os.path.exists(index):
    sys.exit(0)
done = set()
if os.path.exists(out):
    done = {json.loads(l)["file"] for l in open(out) if l.strip()}
for line in open(index):
    if not line.strip():
        continue
    e = json.loads(line)
    if e["file"] in done:
        continue
    p = os.path.join(root, e["file"])
    if not os.path.exists(p):
        print(e["file"])
        continue
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    if h.hexdigest() == e["sha256"] and os.path.getsize(p) == e["bytes"]:
        with open(out, "a") as f:
            f.write(json.dumps({**e, "verified_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}) + "\n")
        done.add(e["file"])
    else:
        print(e["file"])
EOF
}

log "pulling $shard from $vm into $dest every ${interval}s"
case $phase in look|rest|all) ;; *) echo "week-pull: --phase is look, rest or all" >&2; exit 2 ;; esac
grace=5
while :; do
  finished=0 stopfile=0 pulled=1
  grep -q " done: phase=$phase " "$local_shard/run.log" 2>/dev/null && finished=1
  [ -e "$dest/STOP" ] && stopfile=1
  ubi pull "$vm" "$shard" "$dest" --since-mark "$mark" --exclude '*/.after-t*' --exclude '*/.stop-t*' >> "$dest/week-pull.log" 2>&1 || { pulled=0; log "pull exited $?; trying again next round"; }
  vout=$(verify) || { pulled=0; log "the backup index did not parse; trying again next round"; }
  for f in $vout; do
    ubi pull "$vm" "$shard/backup/$f" "$local_shard/backup/$(dirname "$f")" >> "$dest/week-pull.log" 2>&1 || true
  done
  vout=$(verify) || { pulled=0; log "the backup index did not parse; trying again next round"; }
  missing=$(printf '%s\n' "$vout" | grep -c .)
  [ "$keep" -gt 0 ] && python3 - "$local_shard/backup" "$dest/verified.jsonl" "$keep" <<'EOF'
import json, os, re, sys
root, out, keep = sys.argv[1], sys.argv[2], int(sys.argv[3])
done = {json.loads(l)["file"] for l in open(out) if l.strip()} if os.path.exists(out) else set()
runs = {}
for f in done:
    m = re.fullmatch(r"(.+)/after-t(\d+)\.tgz", f)
    if m and os.path.exists(os.path.join(root, f)):
        runs.setdefault(m[1], []).append((int(m[2]), f))
for files in runs.values():
    for _, f in sorted(files)[:-keep]:
        os.remove(os.path.join(root, f))
EOF
  log "round: $(cat "$dest/verified.jsonl" 2>/dev/null | wc -l) tarball(s) verified, $missing waiting"
  [ "$stopfile" = 1 ] && { log "stopped: STOP file"; exit 0; }
  if [ "$finished" = 1 ]; then
    [ "$pulled" = 1 ] && [ "$missing" = 0 ] && { log "stopped: week.ts done (phase $phase), every tarball verified"; exit 0; }
    grace=$((grace - 1))
    [ "$grace" -le 0 ] && { log "stopped: week.ts done (phase $phase), but the last pull failed or $missing tarball(s) are unverified"; exit 1; }
  fi
  grep -q " done: phase=$phase " "$local_shard/run.log" 2>/dev/null && continue
  sleep "$interval"
done
