#!/bin/sh
# The week run's QM docker shim (agents.py FrontierQmWeek, internal-task): qm-docker-shim.sh, mounted beside it as docker-base,
# answers every call as before, except the container-state inspect QM main asks for
# ([{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}], src/sandbox/local-sandbox.ts from 2026-11),
# which this answers as JSON: running from the shim's own state, the task container's image id as the shim reports it,
# and the task container's real CapDrop, which agents.py reads from Docker on the host and mounts read-only beside the
# shim at $(dirname "$0")/task-capdrop.json (falling back to $HE_QM_SHIM_STATE/task-capdrop.json for standalone tests).
# QM refuses a sandbox that keeps NET_RAW, as it ships.
set -u
state=${HE_QM_SHIM_STATE:-/tmp/he-qm-shim}
shim_dir=$(dirname "$0")
read_capdrop() {
  f=$1
  [ -f "$f" ] || return 1
  raw=$(tr -d '\r\n' < "$f" 2>/dev/null) || return 1
  raw=${raw#"${raw%%[![:space:]]*}"}
  raw=${raw%"${raw##*[![:space:]]}"}
  if [ "$raw" = "null" ]; then printf '%s' "null"; return 0; fi
  if printf '%s\n' "$raw" | grep -Eq '^\[([[:space:]]*"[A-Za-z0-9_]+"([[:space:]]*,[[:space:]]*"[A-Za-z0-9_]+")*)?[[:space:]]*\]$'; then
    printf '%s' "$raw"
    return 0
  fi
  return 1
}
case "$*" in
  'inspect -f [{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}] '*)
    mkdir -p "$state/known" "$state/running"
    printf '%s\n' "$*" >> "$state/calls.log"
    for a; do name=$a; done
    [ -e "$state/known/$name" ] || { echo "Error: No such object: $name" >&2; exit 1; }
    running=false
    [ -e "$state/running/$name" ] && running=true
    if [ -f "$shim_dir/task-capdrop.json" ]; then
      caps=$(read_capdrop "$shim_dir/task-capdrop.json") || caps=null
    else
      caps=$(read_capdrop "$state/task-capdrop.json") || caps=null
    fi
    printf '[%s,"sha256:harbor-task-container",%s]\n' "$running" "$caps" ;;
  *) exec "$shim_dir/docker-base" "$@" ;;
esac
