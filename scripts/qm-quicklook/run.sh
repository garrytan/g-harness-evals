#!/usr/bin/env bash
# Run one quick look of a gstack QM edition revision on Ubicloud (internal-task, R112): harnesses/qm/gstack/quicklook.ts, sharded
# by task over standard-16 VMs, one lease per shard, the shard leases summing to at most $100. The held-out bank and its seed
# go to each VM over ssh and never into git or a drive. Results come back to --dest/shards/<n>/ while the run goes (and the
# small files to --mirror), every VM is destroyed when its shard ends or this script exits, and the report is written last.
# A VM is kept (until its TTL) only when its results could not be pulled, and the log says how to pull and destroy it. A
# shard whose VM stops answering for 6 polls in a row, or is still running an hour before the VMs' TTL, counts as lost. The exit code is 0 only
# when every shard exited 0 and the report was written.
#
#   UBI_OWNER=<thread code> scripts/qm-quicklook/run.sh --attempt <n> --edition-sha <gstack sha> --qm-commit <qm sha>
#       --qm-commit-date <iso> --bank <bank.json> --seed-file <seed> --lease-usd <total, at most 100> --dest <empty dir>
#       [--shards 4] [--reps 3] [--mirror <dir>] [--note <one line>] [--poll-seconds 300]
#   UBI_OWNER=<thread code> scripts/qm-quicklook/run.sh --dry-run --edition-sha <sha> --qm-commit <sha> --dest <empty dir>
#
# --dry-run proves the VM path with no key and no spend: one VM runs quicklook.ts --dry-run (the scripted fakes) and
# the run's dry-run checks come back in --dest/shards/1/summary.json.
#
# Needs ANTHROPIC_API_KEY, OPENAI_API_KEY and UBICLOUD_API_KEY in the environment (read by name, never printed), a clean
# checkout whose HEAD is pushed (each VM gets a shallow fetch of HEAD from origin, recorded in --dest/launch.json), and room in the Ubicloud project: the project's vCPUs plus
# 16 per shard must stay at or under 464. UBI_TTL_HOURS defaults to 6.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
runner=${UBI_RUNNER:-$root/scripts/ubicloud/ubi-runner.sh}
attempt="" edition="" qm="" qm_date="" bank="" seed="" lease="" dest="" shards=4 reps=3 mirror="" note="" poll=300 dry=0
while [ $# -gt 0 ]; do
  case $1 in
    --attempt) attempt=$2; shift 2 ;; --edition-sha) edition=$2; shift 2 ;; --qm-commit) qm=$2; shift 2 ;;
    --qm-commit-date) qm_date=$2; shift 2 ;; --bank) bank=$2; shift 2 ;; --seed-file) seed=$2; shift 2 ;;
    --lease-usd) lease=$2; shift 2 ;; --dest) dest=$2; shift 2 ;; --shards) shards=$2; shift 2 ;; --reps) reps=$2; shift 2 ;;
    --mirror) mirror=$2; shift 2 ;; --note) note=$2; shift 2 ;; --poll-seconds) poll=$2; shift 2 ;; --dry-run) dry=1; shift ;;
    *) echo "qm-quicklook: unknown option $1" >&2; exit 2 ;;
  esac
done
die() { echo "qm-quicklook: $*" >&2; exit 2; }
if [ "$dry" = 1 ]; then attempt=0 qm_date=${qm_date:-none} bank=/dev/null seed=/dev/null lease=5 shards=1; fi
[ -n "$attempt" ] && [ -n "$edition" ] && [ -n "$qm" ] && [ -n "$qm_date" ] && [ -n "$bank" ] && [ -n "$seed" ] && [ -n "$lease" ] && [ -n "$dest" ] || die "--attempt, --edition-sha, --qm-commit, --qm-commit-date, --bank, --seed-file, --lease-usd and --dest are required"
[ -n "${UBI_OWNER:-}" ] || die "set UBI_OWNER to your thread code"
[ -n "${UBICLOUD_API_KEY:+x}" ] || die "UBICLOUD_API_KEY is not set"
[ "$dry" = 1 ] || for k in ANTHROPIC_API_KEY OPENAI_API_KEY; do [ -n "${!k:+x}" ] || die "$k is not set"; done
[ "$dry" = 1 ] || { [ -f "$bank" ] && [ -f "$seed" ]; } || die "--bank and --seed-file must be files"
[[ "$shards" =~ ^[1-9][0-9]?$ ]] || die "--shards must be 1 to 99"
for d in "$dest" "$mirror"; do
  [ -n "$d" ] || continue
  case $(realpath -m "$d") in
    "$HOME"/.capy/drive/project-user-*) ;;
    "$HOME"/.capy/drive/*) die "$d is in a Capy drive that is not a private project-user drive; --dest and --mirror hold replies (and --dest the answer keys), which quote held-out code" ;;
  esac
done
python3 -c 'import sys; t=float(sys.argv[1]); sys.exit(0 if 0 < t <= 100 else 1)' "$lease" || die "--lease-usd must be above 0 and at most 100 (R112)"
[ "$dry" = 1 ] || [ -n "$mirror" ] || die "a paid run needs --mirror <dir> off this machine, so the VM map and results outlive the controller"
[ ! -e "$dest" ] || [ -z "$(ls -A "$dest")" ] || die "--dest $dest is not empty"
[ -z "$(git -C "$root" status --porcelain --untracked-files=no)" ] || die "the checkout has uncommitted changes; the VMs run HEAD, so commit first"
commit=$(git -C "$root" rev-parse HEAD)
export UBI_TTL_HOURS=${UBI_TTL_HOURS:-6}
used=$(bash "$runner" usage | awk '$1 == "total" {print $3}')
[ $(( ${used:-0} + 16 * shards )) -le 464 ] || die "the project uses ${used} vCPUs; $shards more standard-16 VMs would pass 464"

mkdir -p "$dest/shards"
dest=$(cd "$dest" && pwd)
[ "$dry" = 0 ] || tasks=dry-rev-01
[ "$dry" = 1 ] || tasks=$(python3 -c 'import json,sys; b=json.load(open(sys.argv[1])); n=sum(1 for t in b["templates"] if t["family"]=="review"); print(" ".join("rev-%02d" % (i+1) for i in range(n)))' "$bank")
per_shard=$(python3 -c 'import sys; print("%.2f" % (int(float(sys.argv[1]) * 100 / int(sys.argv[2])) / 100))' "$lease" "$shards")
python3 -c 'import json,sys; print(json.dumps({"commit": sys.argv[1], "attempt": int(sys.argv[2]), "edition_sha": sys.argv[3], "qm_commit": sys.argv[4], "qm_commit_date": sys.argv[5], "shards": int(sys.argv[6]), "lease_usd_per_shard": float(sys.argv[7]), "owner": sys.argv[8], "ttl_hours": sys.argv[9], "tasks": sys.argv[10].split()}, indent=2))' "$commit" "$attempt" "$edition" "$qm" "$qm_date" "$shards" "$per_shard" "$UBI_OWNER" "$UBI_TTL_HOURS" "$tasks" > "$dest/launch.json"
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" | tee -a "$dest/controller.log" >&2; }
mirror_out() { [ -z "$mirror" ] || { mkdir -p "$mirror" && cp "$dest/launch.json" "$dest/vms.tsv" "$dest/controller.log" "$mirror/" 2>/dev/null || true; for d in "$dest"/shards/*/; do n=$(basename "$d"); mkdir -p "$mirror/shards/$n"; for f in run.json summary.json preflight.json turns.jsonl run.stdout.log; do [ ! -f "$d$f" ] || cp "$d$f" "$mirror/shards/$n/"; done; done; }; }

scratch=$(mktemp -d)
git init -q "$scratch/harness-evals"
git -C "$scratch/harness-evals" fetch -q --depth 1 "$(git -C "$root" remote get-url origin)" "$commit" && git -C "$scratch/harness-evals" checkout -q --detach FETCH_HEAD \
  || { rm -rf "$scratch"; die "could not fetch $commit from origin; push it first"; }
declare -A vm_of=() done_of=() misses_of=()
pull() { bash "$runner" pull "${vm_of[$1]}" ql/results "$dest/shards/$1/.pull" --skip-unreadable --exclude '*/work/*' >/dev/null 2>&1 && cp -a "$dest/shards/$1/.pull/results/." "$dest/shards/$1/" && rm -rf "$dest/shards/$1/.pull"; }
saved() {
  local r l
  r=$(bash "$runner" ssh "${vm_of[$1]}" 'wc -l < ~/ql/results/turns.jsonl 2>/dev/null || echo 0' < /dev/null 2>/dev/null) || return 1
  [ "$r" = 0 ] && return 0
  pull "$1" || return 1
  l=$(wc -l < "$dest/shards/$1/turns.jsonl" 2>/dev/null || echo 0)
  [ "$l" -ge "$r" ]
}
keep() { log "WARNING: shard $1: $2; VM ${vm_of[$1]} is kept until its TTL so nothing unpulled is lost: bash $runner pull ${vm_of[$1]} ql/results <dir>, then bash $runner down ${vm_of[$1]}"; }
end_shard() {
  local s=$1 code=$2 n
  for n in 1 2 3; do
    saved "$s" && break
    [ "$n" -lt 3 ] || { keep "$s" "exit $code and the final pull failed 3 times"; done_of[$s]=kept; return; }
    sleep 20
  done
  bash "$runner" pull "${vm_of[$s]}" ql/shard.out "$dest/shards/$s" >/dev/null 2>&1 || true
  if bash "$runner" down "${vm_of[$s]}" >/dev/null 2>&1; then log "shard $s: exit $code, VM ${vm_of[$s]} destroyed"; done_of[$s]=$code
  else log "WARNING: shard $s: exit $code, down ${vm_of[$s]} failed; destroy it by hand (bash $runner down ${vm_of[$s]})"; done_of[$s]=down-failed; fi
}
cleanup() {
  for s in "${!vm_of[@]}"; do
    [ -n "${done_of[$s]:-}" ] && continue
    if saved "$s" || saved "$s"; then
      bash "$runner" down "${vm_of[$s]}" >/dev/null 2>&1 && log "shard $s: VM ${vm_of[$s]} destroyed" || log "WARNING: shard $s: down ${vm_of[$s]} failed; destroy it by hand (bash $runner list --mine)"
    else
      keep "$s" "the controller stopped and the last pull failed"
    fi
  done
  rm -rf "$scratch"
  mirror_out
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
started=$(date +%s)

i=0
for s in $(seq 1 "$shards"); do
  slice=$(python3 -c 'import json,sys; t=sys.argv[3].split(); k,n=int(sys.argv[1]),int(sys.argv[2]); print(json.dumps({"tasks": t[k-1::n]}))' "$s" "$shards" "$tasks")
  [ "$slice" != '{"tasks": []}' ] || continue
  vm=$(bash "$runner" up --size standard-16 2>>"$dest/controller.log") || { log "shard $s: VM creation failed"; exit 3; }
  vm_of[$s]=$vm
  printf '%s\t%s\t%s\n' "$s" "$vm" "$slice" >> "$dest/vms.tsv"
  mirror_out
  log "shard $s: $vm, $slice, lease $per_shard"
  bash "$runner" sync "$vm" "$scratch/harness-evals" work/harness-evals >>"$dest/controller.log" 2>&1 || { log "shard $s: sync failed"; exit 3; }
  bash "$runner" ssh "$vm" "cd ~/work/harness-evals && bash -l scripts/ubicloud/bootstrap.sh" >>"$dest/controller.log" 2>&1 < /dev/null || { log "shard $s: bootstrap failed"; exit 3; }
  bash "$runner" ssh "$vm" "mkdir -p ~/ql/in && cat > ~/ql/in/bank.json" < "$bank"
  if [ "$dry" = 1 ]; then
    printf 'export QL_DRY_RUN=1\n' | bash "$runner" ssh "$vm" 'umask 077 && cat > ~/.ubirun-env'
    args=(--dry-run --edition-sha "$edition" --qm-commit "$qm")
  else
    bash "$runner" ssh "$vm" "cat > ~/ql/in/seed.txt" < "$seed"
    printf '%s\n' "$slice" | bash "$runner" ssh "$vm" "cat > ~/ql/in/slice.json"
    for k in ANTHROPIC_API_KEY OPENAI_API_KEY; do printf 'export %s=%q\n' "$k" "${!k}"; done | bash "$runner" ssh "$vm" 'umask 077 && cat > ~/.ubirun-env'
    args=(--attempt "$attempt" --edition-sha "$edition" --qm-commit "$qm" --qm-commit-date "$qm_date" --bank /home/ubi/ql/in/bank.json --seed-file /home/ubi/ql/in/seed.txt --slice /home/ubi/ql/in/slice.json --reps "$reps" --new-run)
  fi
  printf '#!/usr/bin/env bash\nset -u\n. ~/.ubirun-env\nrm -f ~/.ubirun-env\nsetsid nohup bash ~/work/harness-evals/scripts/qm-quicklook/shard.sh %q %q %s > ~/ql/shard.out 2>&1 < /dev/null &\n' "$s" "$per_shard" "$(printf '%q ' "${args[@]}")" | bash "$runner" ssh "$vm" 'cat > ~/ql/launch.sh'
  bash "$runner" ssh "$vm" 'bash ~/ql/launch.sh && ! test -e ~/.ubirun-env' < /dev/null >>"$dest/controller.log" 2>&1 || { log "shard $s: launch failed"; exit 3; }
  i=$((i + 1))
done
log "$i shards launched at commit $commit"
rm -rf "$scratch"
deadline=$(python3 -c 'import sys; print(int(int(sys.argv[1]) + max(0.5, float(sys.argv[2]) - 1) * 3600))' "$started" "$UBI_TTL_HOURS")
max_misses=6

while :; do
  live=0
  for s in "${!vm_of[@]}"; do
    [ -n "${done_of[$s]:-}" ] && continue
    pull "$s" || log "shard $s: pull failed; trying again next poll"
    if code=$(bash "$runner" ssh "${vm_of[$s]}" 'cat ~/ql/exit 2>/dev/null; true' < /dev/null 2>/dev/null); then misses_of[$s]=0; else misses_of[$s]=$(( ${misses_of[$s]:-0} + 1 )); code=""; fi
    if [ -z "$code" ] && { [ "${misses_of[$s]}" -ge "$max_misses" ] || [ "$(date +%s)" -ge "$deadline" ]; }; then
      log "shard $s: lost (${misses_of[$s]} unanswered polls in a row, or past the VMs' TTL)"
      code=lost
    fi
    if [ -n "$code" ]; then
      end_shard "$s" "$code"
    else
      live=$((live + 1))
    fi
  done
  mirror_out
  [ "$live" -gt 0 ] || break
  sleep "$poll"
done
rc=0
for s in "${!done_of[@]}"; do [ "${done_of[$s]}" = 0 ] || { log "shard $s ended with exit ${done_of[$s]}"; rc=1; }; done
if [ "$dry" = 1 ]; then python3 -c 'import json,sys; c=json.load(open(sys.argv[1])).get("checks",{}); print(json.dumps(c)); sys.exit(0 if c and all(c.values()) else 1)' "$dest/shards/1/summary.json" | tee -a "$dest/controller.log"; [ "${PIPESTATUS[0]}" = 0 ] && [ "$rc" = 0 ] && exit 0; exit 1; fi
(cd "$root" && bun harnesses/qm/gstack/quicklook-report.ts --results "$dest" ${note:+--note "$note"} --attempts "$(dirname "$dest")/attempts.jsonl") > "$dest/report.stdout.log" 2>&1 || { log "the report failed; see $dest/report.stdout.log"; rc=1; }
mirror_out
[ -z "$mirror" ] || cp "$dest/report.md" "$mirror/" 2>/dev/null || true
log "done: $dest/report.md (exit $rc)"
exit "$rc"
