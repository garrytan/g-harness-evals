#!/bin/bash
# Authoring helper for return-v1 episodes: runs a command on a working checkout inside a no-network container built
# from the same base image and hashed lock as the task images. No provider key, token or drive reaches the container:
# the docker CLI runs under env -i and the container gets only the variables named below.
#
#   scripts/repo-tasks/return/dev.sh image <name> <lockfile>          build harness-eval/return-dev:<name>
#   scripts/repo-tasks/return/dev.sh run <name> <dir> <src_root|.> <cmd...>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dk() { env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$HOME" docker "$@"; }
[ $# -ge 1 ] || { sed -n 2,7p "$0"; exit 2; }
case "$1" in
  image)
    name=$2; lock=$(realpath "$3")
    dk build -q -t harness-eval/return-fetch:1 "$here/fetch" >/dev/null
    d=$(mktemp -d); cp "$lock" "$d/requirements.lock"
    printf 'FROM harness-eval/return-fetch:1\nCOPY requirements.lock /tmp/requirements.lock\nRUN pip install --no-cache-dir --require-hashes --no-deps -r /tmp/requirements.lock && rm /tmp/requirements.lock\n' > "$d/Dockerfile"
    dk build -q -t "harness-eval/return-dev:$name" "$d" >/dev/null && rm -rf "$d" && echo "built harness-eval/return-dev:$name" ;;
  run)
    name=$2; dir=$(realpath "$3"); sr=$4; shift 4
    pp=/workspace/repo; [ "$sr" != "." ] && pp=/workspace/repo/$sr
    exec env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$HOME" docker run --rm --network none -u "$(id -u):$(id -g)" -e HOME=/tmp -e LANG=C.UTF-8 -e PYTHONPATH="$pp" -e PYTHONDONTWRITEBYTECODE=1 -e PYTEST_ADDOPTS="-p no:cacheprovider" -v "$dir":/workspace/repo -w /workspace/repo "harness-eval/return-dev:$name" "$@" ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
