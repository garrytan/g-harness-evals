#!/usr/bin/env bash
# Called by the runner (runner/trial/docker.ts), harnesses/run-trial.sh and
# harnesses/serve-smoke.ts before the stack starts, with the trial's output
# directory. Creates the paths compose binds into core so docker does not
# create them as root, and prints the per-trial values core needs as
# NAME=value lines (secrets stay in memory; the caller exports them).
#
# HE_HARNESS_CONFIG (the cell's config, internal-task) selects the probe settings
# (harnesses/qm/README.md, pin.json configs). QM has one agent loop (Pi) at
# the pin; the Claude harness and the HARNESS variable were removed upstream
# (yc-software/qm#2768), so QM_HARNESS is always pi and only labels the loop:
#   empty, pi       QM as shipped (memory capture quiet time 180 s)
#   pi-probe        MEMORY_CAPTURE_QUIET_MS=5000 (the probe cells)
#   pi-strict       pi-probe plus the org security posture strict, set by adapter.sh serve
#   pi-command-deny pi-probe plus an org command policy that denies uname, set by adapter.sh serve
#   pi-memory-provider  pi plus gbrain as QM's per-turn memory provider (internal-task, harnesses/qm/memory-provider.ts): the
#                   runner hands core MEMORY_PROVIDER_CONFIG and the provider's client pair through the stack's environment
#                   and registers no gbrain MCP server; refused here when any of the three is missing (presence only)
#   pi-memory-off   pi with QM's own memory off through its shipped settings (MEMORY_RECALL, MEMORY_CAPTURE and
#                   MEMORY_CARD off; harnesses/qm/memory-off.ts): the runner hands core the three settings through the
#                   stack's environment; refused here unless MEMORY_RECALL and MEMORY_CAPTURE arrive as off
#   pi-skills-native, pi-skills-push, pi-skills-pull, pi-skills-none
#                   internal-task skill-resolver arms (docs/benchmarks/2026-11-08-skill-resolver/PREREGISTRATION.md), pi otherwise:
#                   the catalog, the stand-in or pinned gbrain and its build receipt come from a skill-arm image
#                   (scripts/skill-resolver/step0/qm/arms/Dockerfile.arms), whose harness-eval.skill-arm label must match
#                   the config (catalog for native and push, catalog-pull for pull, no-catalog for none); adapter.sh runs
#                   the per-turn part. pi-skills-pull also uses the arm's sandbox image (QM_SANDBOX_IMAGE, default
#                   harness-eval/qm-sandbox:harn52-arm-pull). Other configs make no skill-arm check (their output is unchanged).
set -euo pipefail
out=$1
mkdir -p "$out/state/qm"
rnd() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
config=${HE_HARNESS_CONFIG:-pi}
case "$config" in
  pi) harness=pi; quiet=180000; probe="" ;;
  pi-probe) harness=pi; quiet=5000; probe="" ;;
  pi-strict|pi-command-deny) harness=pi; quiet=5000; probe=$config ;;
  pi-memory-provider) harness=pi; quiet=180000; probe=""
    for v in MEMORY_PROVIDER_CONFIG QM_GBRAIN_READ_CLIENT_ID QM_GBRAIN_READ_CLIENT_SECRET; do
      [ -n "${!v:-}" ] || { echo "qm prepare: HE_HARNESS_CONFIG=pi-memory-provider needs $v from the runner (runner/trial/trial.ts wires it per trial); it is not set" >&2; exit 2; }
    done ;;
  pi-memory-off) harness=pi; quiet=180000; probe=""
    for v in MEMORY_RECALL MEMORY_CAPTURE; do
      [ "${!v:-}" = off ] || { echo "qm prepare: HE_HARNESS_CONFIG=pi-memory-off needs $v=off on core from the runner (runner/trial/trial.ts, harnesses/qm/memory-off.ts); it is not set to off, so QM would run with its memory on" >&2; exit 2; }
    done ;;
  pi-skills-native|pi-skills-push|pi-skills-pull|pi-skills-none) harness=pi; quiet=180000; probe="" ;;
  *) echo "qm prepare: HE_HARNESS_CONFIG=$config is not a QM config (pi, pi-probe, pi-strict, pi-command-deny, pi-memory-provider, pi-memory-off, pi-skills-native, pi-skills-push, pi-skills-pull, pi-skills-none)" >&2; exit 2 ;;
esac
case "$config" in
  pi-skills-native|pi-skills-push) core_arm=catalog; sandbox_arm="" ;;
  pi-skills-pull) core_arm=catalog-pull; sandbox_arm=catalog-pull ;;
  pi-skills-none) core_arm=no-catalog; sandbox_arm="" ;;
  *) core_arm=""; sandbox_arm="" ;;
esac
sandbox_image=${QM_SANDBOX_IMAGE:-harness-eval/qm-sandbox:dev}
[ "$config" != pi-skills-pull ] || sandbox_image=${QM_SANDBOX_IMAGE:-harness-eval/qm-sandbox:harn52-arm-pull}
# Both images must be builds of the pinned commit. The tags are reused across
# pins, and a v0.1.15 core with HARNESS unset runs QM's mock harness (canned
# replies, no model call), so a stale or missing image stops the trial here.
# QM_PIN_COMMIT names another commit to hold the images to: QM main at launch, which the run records. Only the quick
# look (harnesses/qm/gstack/quicklook.ts) and the review-proven-bugs rig (scripts/review-proven-bugs/rig/qm-session.ts,
# through qm-stack.ts's qmCommit) set it.
pin=${QM_PIN_COMMIT:-$(jq -r '.commit // empty' "$(dirname "$0")/pin.json")}
[[ "$pin" =~ ^[0-9a-f]{40}$ ]] || { echo "qm prepare: no commit in pin.json or QM_PIN_COMMIT" >&2; exit 2; }
for image in "${QM_IMAGE:-harness-eval/qm:dev}" "$sandbox_image"; do
  label=$(docker image inspect --format '{{index .Config.Labels "harness-eval.commit"}}' "$image" 2>/dev/null) \
    || { echo "qm prepare: image $image is missing; build it (harnesses/qm/README.md, Images)" >&2; exit 2; }
  [ "$label" = "$pin" ] \
    || { echo "qm prepare: image $image is QM ${label:-<no harness-eval.commit label>}, not the pinned $pin; rebuild it (harnesses/qm/README.md, Images)" >&2; exit 2; }
  [ -n "$core_arm" ] || continue
  arm=$(docker image inspect --format '{{index .Config.Labels "harness-eval.skill-arm"}}' "$image" 2>/dev/null)
  [ "$arm" != "<no value>" ] || arm=""
  if [ "$image" = "$sandbox_image" ]; then want=$sandbox_arm; else want=$core_arm; fi
  [ "$arm" = "$want" ] \
    || { echo "qm prepare: image $image has harness-eval.skill-arm ${arm:-<none>}, but HE_HARNESS_CONFIG=$config needs ${want:-<none>} (scripts/skill-resolver/step0/qm/arms/Dockerfile.arms)" >&2; exit 2; }
done
printf 'QM_SIGNING_SECRET=%s\n' "${QM_SIGNING_SECRET:-$(rnd)}"
printf 'QM_CONNECTOR_SECRET_KEY=%s\n' "${QM_CONNECTOR_SECRET_KEY:-$(rnd)}"
printf 'QM_DOCKER_GID=%s\n' "$(stat -c %g /var/run/docker.sock)"
printf 'QM_HARNESS=%s\n' "$harness"
printf 'QM_MEMORY_CAPTURE_QUIET_MS=%s\n' "$quiet"
printf 'QM_PROBE_CONFIG=%s\n' "$probe"
printf 'HE_HARNESS_CONFIG=%s\n' "$config"
[ "$config" != pi-skills-pull ] || printf 'QM_SANDBOX_IMAGE=%s\n' "$sandbox_image"
# internal-task: a Particle cell (HE_MODEL_BASE_URL ending in /particle, runner/trial/proxy.ts baseUrlFor) runs Pi on the custom
# provider adapter.sh registers before the first turn (model custom/particle/<model>, protocol openai: Chat Completions at
# <base>/v1), and core gets no model provider and no Anthropic credential (MODEL_PROVIDER=anthropic would make core refuse to
# start without ANTHROPIC_API_KEY, src/deployment/secret-schema.ts at the pin). Every other cell prints nothing more, so compose.yaml interpolates
# exactly what it did before.
base_url=${HE_MODEL_BASE_URL:-}
case "${base_url%/}" in
  */particle)
    printf 'QM_PI_MODEL=custom/particle/%s\n' "${HE_MODEL_NAME:?HE_MODEL_NAME must be set on a Particle cell}"
    printf 'QM_MODEL_PROVIDER=\n'
    printf 'QM_ANTHROPIC_API_KEY=\n'
    printf 'QM_ANTHROPIC_BASE_URL=\n'
    ;;
esac
# internal-task re-pin (README.md, "Re-pin to main 7689355c"): QM core refuses an MCP server, its OAuth endpoints and a custom
# model provider on a private address unless that exact origin is in core's PRIVATE_NETWORK_ALLOWED_ORIGINS
# (yc-software/qm#3206, docs/mcp-connectors.md at the pin), and never allows loopback. The trial's servers sit on the Docker
# bridge at host ports picked at trial start, so the list is built here from the URLs the trial hands the adapter: the world
# MCP server (HE_WORLD_MCP_URL), the gbrain MCP server in a gbrain cell (HE_GBRAIN_MCP_URL, the world's /gbrain tap, so
# usually the same origin) and, on a Particle cell, the metering proxy, which QM now calls as a custom provider through the
# same guard. Each entry is scheme://host[:port], nothing wider; a URL that does not parse or names a loopback host exits 2.
# With none of them set (a run cell on Anthropic or OpenAI) nothing is printed, the list is empty and core allows no private
# origin, as before.
origins=()
for v in HE_WORLD_MCP_URL HE_GBRAIN_MCP_URL particle; do
  if [ "$v" = particle ]; then case "${base_url%/}" in */particle) url=$base_url ;; *) continue ;; esac; else url=${!v:-}; fi
  [ -n "$url" ] || continue
  [[ "$url" =~ ^([A-Za-z][A-Za-z0-9+.-]*)://([^/?#@]+)([/?#]|$) ]] \
    || { echo "qm prepare: $v is not an http(s) URL with a host; QM's PRIVATE_NETWORK_ALLOWED_ORIGINS needs its exact origin" >&2; exit 2; }
  scheme=${BASH_REMATCH[1],,} hostport=${BASH_REMATCH[2],,}
  case "$scheme:$hostport" in http:*:80) hostport=${hostport%:80} ;; https:*:443) hostport=${hostport%:443} ;; esac
  case "$scheme" in http|https) ;; *) echo "qm prepare: $v is $scheme://, not http(s)" >&2; exit 2 ;; esac
  host=${hostport%:*}; [[ "$hostport" != \[* ]] || host=${hostport%%]*}]
  case "$host" in
    localhost|127.*|0.0.0.0|'[::1]'|'[::]')
      echo "qm prepare: $v is on loopback ($scheme://$hostport); QM never allows a loopback origin, so serve the world on the Docker bridge (host.docker.internal)" >&2; exit 2 ;;
  esac
  origin=$scheme://$hostport
  [[ " ${origins[*]} " == *" $origin "* ]] || origins+=("$origin")
done
[ ${#origins[@]} -eq 0 ] || printf 'QM_PRIVATE_NETWORK_ALLOWED_ORIGINS=%s\n' "$(IFS=,; printf '%s' "${origins[*]}")"
