#!/bin/sh
# The week run's QM docker shim (agents.py FrontierQmWeek, internal-task): qm-docker-shim.sh, mounted beside it as docker-base,
# answers every call as before, except the container-state inspect QM main asks for
# ([{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}], src/sandbox/local-sandbox.ts from 2026-11),
# which this answers as JSON: running from the shim's own state, the task container's image id as the shim reports it,
# and the task container's real CapDrop, which agents.py reads from Docker on the host and writes to
# $HE_QM_SHIM_STATE/task-capdrop.json before core starts. QM refuses a sandbox that keeps NET_RAW, as it ships.
set -u
state=${HE_QM_SHIM_STATE:-/tmp/he-qm-shim}
case "$*" in
  'inspect -f [{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}] '*)
    mkdir -p "$state/known" "$state/running"
    printf '%s\n' "$*" >> "$state/calls.log"
    for a; do name=$a; done
    [ -e "$state/known/$name" ] || { echo "Error: No such object: $name" >&2; exit 1; }
    running=false
    [ -e "$state/running/$name" ] && running=true
    caps=$(cat "$state/task-capdrop.json" 2>/dev/null)
    printf '[%s,"sha256:harbor-task-container",%s]\n' "$running" "${caps:-null}" ;;
  *) exec "$(dirname "$0")/docker-base" "$@" ;;
esac
