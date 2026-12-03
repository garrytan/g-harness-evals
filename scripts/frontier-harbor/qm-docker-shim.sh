#!/bin/sh
# Stand-in for the docker CLI inside QM core on the frontier Harbor path (scripts/frontier-harbor/qm_harbor.py).
# QM's local sandbox backend (src/sandbox/local-sandbox.ts at the pin) runs every sandbox through the docker CLI named by
# LOCAL_SANDBOX_DOCKER_BIN. Here every sandbox it asks for is the Harbor task container: `run` and `start` only mark the
# name running, `port` answers the port of QM's own exec daemon (cli/templates/aws/microvm-agent/agent.mjs at the pin),
# which FrontierQm starts inside the task container, and networks, volumes and images are answered as present. Every call
# is appended to $HE_QM_SHIM_STATE/calls.log. Any other command fails, so a new docker use in QM shows up as an error.
# `inspect` supports both containerState formats from yc-software/qm src/sandbox/local-sandbox.ts:
# - Current pin (d700336b) and main (3c8cb9fa+): [{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}]
#   parsed with JSON.parse, where ensureRunning requires CAP_NET_RAW in CapDrop.
# - Legacy pin (77024e79): "{{.State.Running}} {{.Image}}" split on whitespace.
# Truthful CapDrop reporting: for the JSON format, CapDrop is read from $HE_QM_SHIM_STATE/task-capdrop.json, written by
# agents.py from the task container's real Docker HostConfig.CapDrop before core starts (defaulting to null when absent
# so QM refuses any task container that retains NET_RAW in core's shared network namespace).
set -u
state=${HE_QM_SHIM_STATE:-/tmp/he-qm-shim}
port=${HE_QM_SANDBOX_PORT:?HE_QM_SANDBOX_PORT must name the port of the exec daemon}
image_id=sha256:harbor-task-container
mkdir -p "$state/known" "$state/running" "$state/volumes"
printf '%s\n' "$*" >> "$state/calls.log"
cmd=${1:-}
[ $# -gt 0 ] && shift
last() { for a; do :; done; printf '%s' "${a:-}"; }
case $cmd in
  version) echo "he-qm docker shim (sandbox = the Harbor task container)" ;;
  image)
    [ "${1:-}" = inspect ] || exit 1
    case "$*" in *'{{.Id}}'*) echo "$image_id" ;; *) echo "" ;; esac ;;
  inspect)
    fmt=
    name=
    parse_opts=1
    while [ $# -gt 0 ]; do
      if [ "$parse_opts" = 1 ]; then
        case $1 in
          --) parse_opts=0; shift; continue ;;
          -f|--format)
            [ $# -ge 2 ] || { printf 'flag needs an argument: %s\n' "$1" >&2; exit 1; }
            fmt=$2; shift 2; continue ;;
          --format=*) fmt=${1#--format=}; shift; continue ;;
          -f=*) fmt=${1#-f=}; shift; continue ;;
          -f?*) fmt=${1#-f}; shift; continue ;;
          --type)
            [ $# -ge 2 ] || { printf 'flag needs an argument: %s\n' "$1" >&2; exit 1; }
            shift 2; continue ;;
          --type=*) shift; continue ;;
          -*) shift; continue ;;
        esac
      fi
      name=$1
      shift
    done
    case $name in
      ''|.|..|*/*) printf 'Error: No such object: %s\n' "$name" >&2; exit 1 ;;
    esac
    [ -f "$state/known/$name" ] || { printf 'Error: No such object: %s\n' "$name" >&2; exit 1; }
    if [ -f "$state/running/$name" ]; then running=true; else running=false; fi
    case $fmt in
      *'.HostConfig.CapDrop'*)
        caps=null
        if [ -f "$state/task-capdrop.json" ]; then
          raw_caps=$(tr -d '\r\n' < "$state/task-capdrop.json" 2>/dev/null)
          raw_caps=${raw_caps#"${raw_caps%%[![:space:]]*}"}
          raw_caps=${raw_caps%"${raw_caps##*[![:space:]]}"}
          case $raw_caps in
            \[*\]|null) caps=$raw_caps ;;
          esac
        fi
        printf '[%s,"%s",%s]\n' "$running" "$image_id" "$caps" ;;
      *) printf '%s %s\n' "$running" "$image_id" ;;
    esac ;;
  run)
    name=
    while [ $# -gt 0 ]; do if [ "$1" = --name ]; then name=${2:-}; break; fi; shift; done
    [ -n "$name" ] || { echo "he-qm docker shim: run without --name" >&2; exit 1; }
    touch "$state/known/$name" "$state/running/$name"
    echo "$name" ;;
  start) name=$(last "$@"); touch "$state/known/$name" "$state/running/$name" ;;
  stop) rm -f "$state/running/$(last "$@")" ;;
  rm) for a; do case $a in -*) ;; *) rm -f "$state/running/$a" "$state/known/$a" ;; esac; done ;;
  port) echo "127.0.0.1:$port" ;;
  volume)
    sub=${1:-}
    [ $# -gt 0 ] && shift
    case $sub in
      inspect) [ -e "$state/volumes/$(last "$@")" ] ;;
      create) touch "$state/volumes/$(last "$@")"; last "$@"; echo ;;
      rm) for a; do case $a in -*) ;; *) rm -f "$state/volumes/$a" ;; esac; done ;;
      *) echo "he-qm docker shim: unsupported volume $sub" >&2; exit 1 ;;
    esac ;;
  network) : ;;
  ps) : ;;
  *) echo "he-qm docker shim: unsupported command $cmd" >&2; exit 1 ;;
esac
