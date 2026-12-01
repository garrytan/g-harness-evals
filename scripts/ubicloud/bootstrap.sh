#!/usr/bin/env bash
# Mirror ci.yml's runner on a fresh Ubuntu 24.04 Ubicloud VM: Bun at the workflow's bun-version, python3 for
# scripts/check-links.py, jq for scripts/build-gbrain-image.sh, Node (tests/qm-directory.test.ts spawns `node`, which
# ubuntu-latest carries), and Docker, which ubuntu-latest has for every job (the container-level cases in
# tests/adapter-conformance.test.ts skip without it, so the checks job needs it too). Run by ubi-runner.sh --setup as
# user ubi (passwordless sudo) with the synced checkout as the working directory. Idempotent.
set -euo pipefail
[ -f .github/workflows/ci.yml ] || { echo "bootstrap: run from the repository root (no .github/workflows/ci.yml here)" >&2; exit 2; }
export DEBIAN_FRONTEND=noninteractive
t0=$(date +%s)
log() { echo "[bootstrap] $*"; }

bun_version=$(sed -n 's/^ *bun-version: *//p' .github/workflows/ci.yml | head -1)
[ -n "$bun_version" ] || { echo "bootstrap: no bun-version in .github/workflows/ci.yml" >&2; exit 2; }

# Network steps retry with backoff (internal-task, 2026-11-08: GitHub release downloads answered 504 for hours and six shard
# launches failed in this script or the image build). HE_RETRY_TRIES tries, waits doubling from HE_RETRY_BASE_S up to
# HE_RETRY_MAX_S. HE_BUN_INSTALL_URL and HE_BUN_NPM_REGISTRY point the Bun step at stubs in tests/ubicloud-lane-retry.test.ts,
# and HE_BOOTSTRAP_ONLY=bun runs the Bun step alone there.
tries=${HE_RETRY_TRIES:-6} base_s=${HE_RETRY_BASE_S:-5} max_s=${HE_RETRY_MAX_S:-120}
bun_ok() { [ -x "$HOME/.bun/bin/bun" ] && [ "$("$HOME/.bun/bin/bun" --version 2>/dev/null)" = "$bun_version" ]; }

# The same Bun version from the npm registry (@oven/bun-linux-<arch>, the package the bun npm wrapper installs), accepted
# only when the tarball's sha512 matches the registry's integrity field and the metadata names that package and version.
bun_from_npm() {
  local arch pkg reg=${HE_BUN_NPM_REGISTRY:-https://registry.npmjs.org} tmp i wait=$base_s url
  case $(uname -m) in x86_64) arch=x64 ;; aarch64 | arm64) arch=aarch64 ;; *) echo "bootstrap: no Bun npm package for $(uname -m)" >&2; return 1 ;; esac
  pkg="@oven/bun-linux-$arch"
  log "bun install script failed $tries times; trying the npm registry package $pkg@$bun_version"
  tmp=$(mktemp -d)
  for ((i = 1; i <= tries; i++)); do
    rm -f "$tmp/meta.json" "$tmp/bun.tgz"
    if curl -fsSL --connect-timeout 20 --max-time 60 "$reg/$pkg/$bun_version" -o "$tmp/meta.json" 2>/dev/null \
      && url=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["dist"]["tarball"])' "$tmp/meta.json") \
      && curl -fsSL --connect-timeout 20 --max-time 180 "$url" -o "$tmp/bun.tgz" 2>/dev/null; then break; fi
    rm -f "$tmp/bun.tgz"
    [ "$i" -lt "$tries" ] || break
    log "npm registry try $i of $tries failed; next try in ${wait}s"
    sleep "$wait"; wait=$(( wait * 2 > max_s ? max_s : wait * 2 ))
  done
  [ -s "$tmp/bun.tgz" ] || { echo "bootstrap: the npm registry did not serve $pkg@$bun_version after $tries tries" >&2; rm -rf "$tmp"; return 1; }
  python3 - "$tmp/meta.json" "$tmp/bun.tgz" "$pkg" "$bun_version" <<'PY' || { rm -rf "$tmp"; return 1; }
import base64, hashlib, json, sys
meta, tgz, pkg, version = sys.argv[1:5]
m = json.load(open(meta))
want = m.get('dist', {}).get('integrity', '')
got = 'sha512-' + base64.b64encode(hashlib.sha512(open(tgz, 'rb').read()).digest()).decode()
if m.get('name') != pkg or m.get('version') != version: sys.exit('bootstrap: registry metadata names %s@%s, not %s@%s' % (m.get('name'), m.get('version'), pkg, version))
if got != want: sys.exit('bootstrap: %s@%s tarball sha512 does not match the registry integrity' % (pkg, version))
PY
  tar -xzf "$tmp/bun.tgz" -C "$tmp" package/bin/bun && mkdir -p "$HOME/.bun/bin" && install -m 0755 "$tmp/package/bin/bun" "$HOME/.bun/bin/bun"
  local rc=$?
  rm -rf "$tmp"
  return $rc
}

# fetch_script <url> <file>: an install script into <file>, each try bounded by --connect-timeout 20 and --max-time 120
# and retried with the same backoff. The NodeSource and Docker steps piped curl straight into bash with no deadline, so a
# stalled download held the bootstrap, and the VM with it, until the reaper took it.
fetch_script() {
  local i wait=$base_s
  for ((i = 1; i <= tries; i++)); do
    rm -f "$2"
    if curl -fsSL --connect-timeout 20 --max-time 120 "$1" -o "$2" 2>/dev/null && [ -s "$2" ]; then return 0; fi
    [ "$i" -lt "$tries" ] || break
    log "download of $1, try $i of $tries, failed; next try in ${wait}s"
    sleep "$wait"; wait=$(( wait * 2 > max_s ? max_s : wait * 2 ))
  done
  echo "bootstrap: $1 could not be downloaded after $tries tries" >&2
  return 1
}
# Each install script and package step runs under this many seconds (the scripts fetch keys and run apt themselves).
step_s=900
apt_tries=${HE_APT_TRIES:-3}
apt_step_s=${HE_APT_STEP_S:-300}
node_setup_s=${HE_NODE_SETUP_TIMEOUT_S:-300}
last_apt_mirror=""

# Configure resilient apt timeouts/retries and probe for a healthy official Ubuntu mirror before any apt step runs.
# Extra arguments (such as --exclude-mirror URL) are forwarded to apt-mirror.sh.
configure_apt_mirror() {
  local helper="" here out="" sel=""
  here=$(cd "$(dirname "$0")" && pwd)
  if [ -f "$here/apt-mirror.sh" ]; then
    helper="$here/apt-mirror.sh"
  elif [ -f ./scripts/ubicloud/apt-mirror.sh ]; then
    helper="./scripts/ubicloud/apt-mirror.sh"
  fi
  if [ -n "$helper" ]; then
    out=$(sudo bash "$helper" "$@")
    [ -z "$out" ] || printf '%s\n' "$out"
    sel=$(printf '%s\n' "$out" | sed -n 's/^\[apt-mirror\] selected \([^ ]*\).*/\1/p' | tail -1)
    if [ -n "$sel" ]; then
      last_apt_mirror="$sel"
    fi
  else
    log "warning: apt-mirror.sh not found; writing fallback apt.conf.d timeouts/retries only"
    sudo tee /etc/apt/apt.conf.d/99-resilient-apt >/dev/null <<'APTCONF'
Acquire::Retries "5";
Acquire::http::Timeout "15";
Acquire::https::Timeout "15";
DPkg::Lock::Timeout "60";
APTCONF
  fi
}

# Refresh Ubuntu package indexes strictly (--error-on=any scoped to ubuntu.sources with APT::List-Cleanup=0 so
# third-party indexes like NodeSource and Docker are preserved and unrelated repo hiccups never fail Ubuntu mirror
# selection), then best-effort refresh any extra sources if present.
apt_update_ubuntu() {
  local f has_extra=0 etc_dir=${HE_APT_ETC_DIR:-/etc/apt}
  if [ -f "$etc_dir/sources.list.d/ubuntu.sources" ]; then
    sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 "$apt_step_s" apt-get update -qq --error-on=any \
      -o APT::List-Cleanup=0 \
      -o Dir::Etc::sourcelist="$etc_dir/sources.list.d/ubuntu.sources" -o Dir::Etc::sourceparts=- || return $?
    for f in "$etc_dir/sources.list.d"/*; do
      if [ -f "$f" ] && [ "${f##*/}" != "ubuntu.sources" ]; then
        has_extra=1
        break
      fi
    done
    if [ "$has_extra" = 1 ]; then
      sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 "$apt_step_s" apt-get update -qq >/dev/null 2>&1 || true
    fi
  else
    sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 "$apt_step_s" apt-get update -qq --error-on=any || return $?
  fi
}

# run_apt_retry <label> <timeout_s> <mirror_failover: 1|0> <cmd...>
# Scopes failed-mirror exclusions to this retry call only (never blacklisting a recovered mirror across later steps
# or on non-Ubuntu-mirror failures like NodeSource setup), repairs dpkg between tries, and tracks index_dirty so
# an apt-get install never runs against stale package lists after a mirror switch until apt_update_ubuntu succeeds.
run_apt_retry() {
  local label=$1 limit=$2 use_failover=$3
  shift 3
  case $use_failover in 0|1) ;; *) echo "bootstrap: invalid failover flag $use_failover for $label" >&2; return 2 ;; esac
  local preserve_env=0
  if [ "${1:-}" = "__preserve_env__" ]; then
    preserve_env=1
    shift
  fi
  local i wait=$base_s errlog rc=0 prev_mirror="" m index_dirty=0
  local failed_mirrors=() exclude_args=()
  errlog=$(mktemp)
  for ((i = 1; i <= apt_tries; i++)); do
    rc=0
    if [ "$1" = "__ubuntu_update__" ]; then
      apt_update_ubuntu >"$errlog" 2>&1 || rc=$?
    else
      if [ "$index_dirty" = 1 ]; then
        apt_update_ubuntu >"$errlog" 2>&1 || rc=$?
        [ "$rc" -eq 0 ] && index_dirty=0
      fi
      if [ "$rc" -eq 0 ]; then
        if [ "$preserve_env" = 1 ]; then
          sudo -E DEBIAN_FRONTEND=noninteractive timeout -k 15 "$limit" "$@" >"$errlog" 2>&1 || rc=$?
        else
          sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 "$limit" "$@" >"$errlog" 2>&1 || rc=$?
        fi
      fi
    fi
    if [ "$rc" -eq 0 ]; then
      rm -f "$errlog"
      return 0
    fi
    if [ "$i" -lt "$apt_tries" ]; then
      log "$label try $i of $apt_tries failed (exit $rc, limit ${limit}s); repairing dpkg and retrying in ${wait}s"
      sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 120 dpkg --configure -a >/dev/null 2>&1 || true
      sleep "$wait"; wait=$(( wait * 2 > max_s ? max_s : wait * 2 ))
      if [ "$use_failover" = 1 ]; then
        prev_mirror="$last_apt_mirror"
        [ -n "$prev_mirror" ] && failed_mirrors+=("$prev_mirror")
        exclude_args=()
        for m in "${failed_mirrors[@]+"${failed_mirrors[@]}"}"; do
          exclude_args+=(--exclude-mirror "$m")
        done
        configure_apt_mirror "${exclude_args[@]+"${exclude_args[@]}"}" || true
        if [ "$1" = apt-get ] && [ "${2:-}" != update ] && [ -n "$last_apt_mirror" ] && [ "$last_apt_mirror" != "$prev_mirror" ]; then
          index_dirty=1
        fi
      fi
    fi
  done
  echo "bootstrap: $label failed after $apt_tries tries (last exit $rc, limit ${limit}s)" >&2
  tail -20 "$errlog" >&2 || true
  rm -f "$errlog"
  return 1
}

install_bun() {
  local i wait=$base_s
  for ((i = 1; i <= tries; i++)); do
    if curl -fsSL --connect-timeout 20 --max-time 60 "${HE_BUN_INSTALL_URL:-https://bun.sh/install}" 2>/dev/null | BUN_INSTALL="$HOME/.bun" bash -s "bun-v$bun_version" >/dev/null 2>&1 && [ -x "$HOME/.bun/bin/bun" ]; then return 0; fi
    [ "$i" -lt "$tries" ] || break
    log "bun install try $i of $tries failed; next try in ${wait}s"
    sleep "$wait"; wait=$(( wait * 2 > max_s ? max_s : wait * 2 ))
  done
  bun_from_npm
}

if [ "${HE_BOOTSTRAP_ONLY:-}" != bun ]; then
  configure_apt_mirror || log "warning: apt-mirror.sh exited non-zero; continuing with existing apt sources"
  run_apt_retry "apt-get update" "$apt_step_s" 1 __ubuntu_update__ || exit 2
  run_apt_retry "apt-get install base packages" "$apt_step_s" 1 apt-get install -y -qq --no-install-recommends ca-certificates curl git jq python3 unzip || exit 2
  log "apt done ($(( $(date +%s) - t0 ))s)"
fi

if ! bun_ok; then
  rm -f "$HOME/.bun/bin/bun"
  install_bun || { echo "bootstrap: Bun $bun_version could not be installed from GitHub or the npm registry" >&2; exit 2; }
fi
ln -sf bun "$HOME/.bun/bin/bunx"
# The runner starts every remote command in a login shell, which reads ~/.profile and not the lines the installer adds to ~/.bashrc.
grep -q '/.bun/bin' ~/.profile 2>/dev/null || echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.profile
export PATH="$HOME/.bun/bin:$PATH"
[ "$(bun --version)" = "$bun_version" ] || { echo "bootstrap: bun $(bun --version) installed, ci.yml pins $bun_version" >&2; exit 2; }
[ "$(bunx --version 2>/dev/null)" = "$bun_version" ] || { echo "bootstrap: bunx is missing or is not Bun $bun_version" >&2; exit 2; }
[ "${HE_BOOTSTRAP_ONLY:-}" != bun ] || { log "bun $bun_version"; exit 0; }
log "bun $bun_version, python3 $(python3 --version | cut -d' ' -f2), jq $(jq --version) ($(( $(date +%s) - t0 ))s)"

if ! command -v node >/dev/null; then
  setup=$(mktemp)
  fetch_script "${HE_NODESOURCE_SETUP_URL:-https://deb.nodesource.com/setup_22.x}" "$setup" || { rm -f "$setup"; exit 2; }
  run_apt_retry "NodeSource setup" "$node_setup_s" 0 __preserve_env__ bash "$setup" || { rm -f "$setup"; exit 2; }
  rm -f "$setup"
  run_apt_retry "apt-get install nodejs" "$apt_step_s" 1 apt-get install -y -qq --no-install-recommends nodejs || exit 2
fi
case $(node --version) in
  v22.*) ;;
  *) echo "bootstrap: expected Node 22.x from NodeSource, got $(node --version)" >&2; exit 2 ;;
esac
log "node $(node --version) ($(( $(date +%s) - t0 ))s)"

if ! command -v docker >/dev/null; then
  setup=$(mktemp)
  fetch_script https://get.docker.com "$setup" || { rm -f "$setup"; exit 2; }
  sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 "$step_s" sh "$setup" >/dev/null || { echo "bootstrap: the Docker install script failed or ran past ${step_s}s" >&2; rm -f "$setup"; exit 2; }
  rm -f "$setup"
fi
sudo systemctl enable --now docker >/dev/null 2>&1
sudo usermod -aG docker "$USER"
log "$(sudo docker --version) ($(( $(date +%s) - t0 ))s)"

# Inbound firewall (2026-10-28): the VM has a public address and the metering proxy on a shard VM holds the provider keys,
# so only SSH is reachable from outside. Containers still reach the host over the docker bridges (the proxy and the world
# bind the bridge gateway), replies to the VM's own connections come back, and ICMP stays for path discovery and IPv6
# neighbour discovery. Its own nftables table, so Docker's iptables rules (FORWARD and NAT) are untouched. Idempotent.
# HE_LANE_FIREWALL=off skips it, for a debugging VM nobody runs a proxy on.
if [ "${HE_LANE_FIREWALL:-on}" != off ]; then
  command -v nft >/dev/null || run_apt_retry "apt-get install nftables" "$apt_step_s" 1 apt-get install -y -qq --no-install-recommends nftables || exit 2
  sudo nft -f - <<'EOF'
table inet he_lane
delete table inet he_lane
table inet he_lane {
  chain input {
    type filter hook input priority 0; policy drop;
    iif lo accept
    ct state established,related accept
    ct state invalid drop
    meta l4proto { icmp, ipv6-icmp } accept
    iifname "docker0" accept
    iifname "br-*" accept
    udp sport 67 udp dport 68 accept
    udp sport 547 udp dport 546 accept
    tcp dport 22 accept
  }
}
EOF
  log "firewall: inbound drop except ssh, loopback, docker bridges, replies, icmp ($(sudo nft list chain inet he_lane input | grep -c accept) accept rules)"
fi
log "done in $(( $(date +%s) - t0 ))s"
