#!/usr/bin/env bash
# Run t0.sh or run-tier.sh of the gbrain canary suite on one Ubicloud VM, through the repository's lane
# (scripts/ubicloud/ubi-runner.sh run and bootstrap.sh, docs/ubicloud.md), and copy its results back:
#
#   scripts/canary/gbrain/remote.sh --entry t0|run-tier --out <local dir> --hours <expected wall hours> [--tasks <tasks.json>]
#       [--key ANTHROPIC_API_KEY ...] -- <the entry's arguments, without --out, --tasks and --remote>
#
# The VM gets a clean clone of this checkout's HEAD (a dirty checkout is refused, so the VM runs a commit), bootstrap.sh,
# bun install --frozen-lockfile, then the entry with --out /home/ubi/canary/out. Only the keys named by --key go to the VM,
# over SSH through ubi-runner.sh --pass into a 0600 file the command deletes before anything else runs; t0 names none. The
# VM is named ubirun-<UBI_OWNER>-<epoch>-<hex>-t<hours> (UBI_OWNER must be set by the caller), with a TTL of --hours or
# UBI_TTL_HOURS, whichever is longer, and ubi-runner.sh destroys it on every exit path. Every ten minutes the results are
# pulled into <out>/vm-replica, and at the end into <out>/vm/out and copied over <out>. <out>/remote.json records the VM,
# the commit, the times and the VM's list-price cost (standard-16 at $0.00831 a minute plus IPv4); <out>/lane.log the lane.
# Exit: the entry's exit code, 3 when the VM, the sync, the bootstrap or bun install failed, 2 for a usage error.
set -euo pipefail
cd "$(dirname "$0")/../../.."
root=$(pwd)
die() { echo "remote (gbrain canary): $*" >&2; exit 2; }
entry="" out="" hours="" tasks="" keys=()
while [ $# -gt 0 ]; do
  case "$1" in
    --entry) entry="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --hours) hours="$2"; shift 2 ;;
    --tasks) tasks="$2"; shift 2 ;;
    --key) keys+=("$2"); shift 2 ;;
    --) shift; break ;;
    *) die "unknown argument $1" ;;
  esac
done
rest=("$@")
case "$entry" in t0|run-tier) ;; *) die "--entry must be t0 or run-tier" ;; esac
[ -n "$out" ] && [[ "$hours" =~ ^[1-9][0-9]{0,2}$ ]] || die "--out and --hours (1 to 999) are required"
[ -n "${UBI_OWNER:+x}" ] || die "UBI_OWNER is not set; the caller sets it to its thread code"
[ -n "${UBICLOUD_API_KEY:+x}${UBICLOUD_API_TOKEN:+x}" ] || die "UBICLOUD_API_KEY is not set"
for k in ${keys[@]+"${keys[@]}"}; do
  case "$k" in ANTHROPIC_API_KEY|OPENAI_API_KEY|PARTICLE_API_KEY) ;; *) die "--key $k is not a model key" ;; esac
  [ -n "${!k:+x}" ] || die "$k is not set in this shell; the metering proxy on the VM needs it"
done
for a in ${rest[@]+"${rest[@]}"}; do [[ "$a" =~ ^[A-Za-z0-9._,/:=+-]+$ ]] || die "argument '$a' has characters the VM command does not pass"; done
[ -z "$(git status --porcelain)" ] || die "the checkout is not clean; commit first, the VM runs a commit"
commit=$(git rev-parse HEAD)
mkdir -p "$out"
out=$(cd "$out" && pwd)
ttl=$hours
if [ -n "${UBI_TTL_HOURS:+x}" ] && [[ "$UBI_TTL_HOURS" =~ ^[0-9]+$ ]] && [ "$UBI_TTL_HOURS" -gt "$ttl" ]; then ttl=$UBI_TTL_HOURS; fi
export UBI_TTL_HOURS=$ttl
runner="$root/scripts/ubicloud/ubi-runner.sh"
owner=$(bash "$runner" owner)
vm="ubirun-$owner-$(date +%s)-$(head -c4 /dev/urandom | od -An -tx1 | tr -d ' \n')-t$ttl"
log() { printf '%s remote (gbrain canary): %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$out/lane.log" >&2; }

scratch=$(mktemp -d "${TMPDIR:-/tmp}/canary-gbrain.XXXXXX")
rep_pid=""
# Only the wrapper's own shell cleans up: a subshell killed in the moment after its fork, before bash resets the traps it
# inherited, runs this EXIT trap too, and would delete $scratch while the try is still reading try.log.
cleanup() { [ "${BASHPID:-$$}" = "$$" ] || return 0; [ -z "$rep_pid" ] || kill "$rep_pid" 2>/dev/null || true; rm -rf "$scratch"; }
trap cleanup EXIT
git clone -q --no-checkout "$root" "$scratch/harness-evals"
git -C "$scratch/harness-evals" checkout -q --detach "$commit"
[ -z "$(git -C "$scratch/harness-evals" status --porcelain)" ] || die "the scratch checkout at $commit is not clean"

home=/home/ubi/canary
cmd="rm -f ~/.ubirun-env; mkdir -p $home"
task_args=""
if [ -n "$tasks" ]; then
  [ -f "$tasks" ] || die "--tasks $tasks does not exist"
  cmd+="; printf %s $(base64 -w0 < "$tasks") | base64 -d > $home/tasks.json"
  task_args="--tasks $home/tasks.json"
fi
cmd+="; bun install --frozen-lockfile > $home/bun-install.log 2>&1 || { tail -20 $home/bun-install.log; exit 3; }"
cmd+="; sg docker -c \"bash scripts/canary/gbrain/$entry.sh ${rest[*]+${rest[*]}} $task_args --out $home/out\""
pass=()
for k in ${keys[@]+"${keys[@]}"}; do pass+=(--pass "$k"); done
started=$(date +%s)
jq -n --arg vm "$vm" --arg owner "$UBI_OWNER" --argjson ttl "$ttl" --arg commit "$commit" --arg entry "$entry" --arg args "${rest[*]+${rest[*]}}" --arg keys "${keys[*]+${keys[*]}}" \
  --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{vm: $vm, owner: $owner, size: "standard-16", ttl_hours: $ttl, commit: $commit, entry: $entry, args: $args, keys: $keys, started_at: $at}' > "$out/remote.json"
# A VM that never leaves "waiting for capacity" ran nothing, so the next location is tried, but only when the runner
# confirmed that VM is gone (UBICLOUD: left=0, no "failed to destroy" or "cleanup not confirmed"); when none has room, an
# empty trials.jsonl records that no trial ran and the lease settles to $0. Every VM name a try used or reported goes to
# $scratch/vms, and each one still listed at the end is taken down.
locations=("${UBI_LOCATION:-eu-central-h1}"); for l in eu-central-h1 eu-north-h1 us-east-a2; do [[ " ${locations[*]} " == *" $l "* ]] || locations+=("$l"); done
no_room=0
: > "$scratch/vms"
for loc in "${locations[@]}"; do
  echo "$vm" >> "$scratch/vms"
  log "VM $vm in $loc (TTL $ttl h) for $entry at $commit; keys: ${keys[*]+${keys[*]}}"
  jq --arg vm "$vm" --arg loc "$loc" '. + {vm: $vm, location: $loc}' "$out/remote.json" > "$out/remote.json.tmp" && mv "$out/remote.json.tmp" "$out/remote.json"
  ( while sleep 600; do bash "$runner" pull "$vm" canary/out "$out/vm-replica" || true; done ) > /dev/null 2>&1 &
  rep_pid=$!
  set +e
  bash "$runner" run -n "$vm" -l "$loc" --src "$scratch/harness-evals" --setup "$root/scripts/ubicloud/bootstrap.sh" ${pass[@]+"${pass[@]}"} --pull "/home/ubi/canary/out:$out/vm" -- "$cmd" > "$scratch/try.log" 2>&1
  rc=$?
  set -e
  kill "$rep_pid" 2>/dev/null || true; rep_pid=""
  cat "$scratch/try.log" >> "$out/lane.log"
  grep -o 'UBICLOUD: left=[^ ]* owner=[^ ]* vm=[^ ]*' "$scratch/try.log" | sed 's/.* vm=//' >> "$scratch/vms" || true
  no_room=0
  if [ "$rc" -ne 0 ] && [ ! -d "$out/vm/out" ] && grep -q 'did not reach running in .*waiting for capacity' "$scratch/try.log" \
    && grep -q 'UBICLOUD: left=0 ' "$scratch/try.log" && ! grep -Eq 'UBICLOUD: left=([^0 ]|0[^ ])|failed to destroy|cleanup not confirmed' "$scratch/try.log"; then
    no_room=1; log "no capacity in $loc; nothing ran"
    vm="ubirun-$owner-$(date +%s)-$(head -c4 /dev/urandom | od -An -tx1 | tr -d ' \n')-t$ttl"
    continue
  fi
  break
done
if [ "$no_room" -eq 1 ] && [ "$entry" = run-tier ] && [ ! -e "$out/trials.jsonl" ]; then : > "$out/trials.jsonl"; log "no location had capacity; no trial ran (empty trials.jsonl)"; fi
lost=""
! grep -q 'pull failed: ' "$scratch/try.log" || lost="pulling the results off the VM"
if [ -d "$out/vm/out" ] && ! cp -a "$out/vm/out/." "$out/" 2>> "$out/lane.log"; then lost="copying the results back from $out/vm/out"; fi
if [ -n "$lost" ]; then
  rm -f "$out/trials.jsonl"; [ "$rc" -ne 0 ] || rc=3
  log "WARNING: $lost failed (lane.log); removed trials.jsonl so the lease charges the whole reservation; the pulled results stay in $out/vm/out"
fi
names=$(sort -u "$scratch/vms")
left=0
if listed=$(bash "$runner" list --mine 2>/dev/null); then
  listed=$(awk '{print $2}' <<<"$listed")
  for name in $names; do
    grep -qxF "$name" <<<"$listed" || continue
    log "VM $name is still listed; destroying it"
    bash "$runner" down "$name" >> "$out/lane.log" 2>&1 || { left=$(( left + 1 )); log "WARNING: down $name failed; run: UBI_OWNER=$UBI_OWNER bash $runner down $name"; }
  done
else
  left=null
  log "WARNING: could not list VMs to check that $(echo $names) are gone; run: UBI_OWNER=$UBI_OWNER bash $runner list --mine"
fi
minutes=$(( ($(date +%s) - started + 59) / 60 ))
jq --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson rc "$rc" --argjson min "$minutes" --argjson left "${left:-0}" \
  '. + {finished_at: $at, exit: $rc, vm_minutes: $min, vm_left: $left, vm_usd: (($min * 0.00831 + $min * 3 / (30 * 24 * 60)) * 10000 | round / 10000)}' "$out/remote.json" > "$out/remote.json.tmp" && mv "$out/remote.json.tmp" "$out/remote.json"
log "$entry exited $rc after $minutes min; VM left: ${left/null/unknown}; results in $out"
exit "$rc"
