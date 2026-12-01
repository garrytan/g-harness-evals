#!/usr/bin/env bash
# Builds a return task's agent image: <harness image repo>-py:<harness image tag>-<first 12 hex of requirements.lock's sha256>,
# the harness image plus the Python of the task's environment/Dockerfile and its hashed requirements (Dockerfile.python).
# runner/trial/return.ts names the same tag (returnPythonImage) and builds it when it is missing.
# usage: bash harnesses/_return/build-python.sh <harness image, e.g. harness-eval/claude-code:dev> <task environment dir>
set -euo pipefail
base=${1:?harness image} env_dir=${2:?task environment dir}
dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
from=$(awk 'toupper($1)=="FROM"{print $2; exit}' "$env_dir/Dockerfile")
[[ "$from" =~ ^python@sha256:[0-9a-f]{64}$ ]] || { echo "$env_dir/Dockerfile does not start FROM a pinned python@sha256 image" >&2; exit 2; }
docker image inspect "$from" >/dev/null 2>&1 || docker pull -q "$from" >/dev/null
py=$(docker run --rm --entrypoint python3 "$from" -c 'import sys; print("%d.%d" % sys.version_info[:2])')
lock=$(sha256sum "$env_dir/requirements.lock" | cut -c1-12)
tag="${base%:*}-py:${base##*:}-$lock"
ctx=$(mktemp -d); trap 'rm -rf "$ctx"' EXIT
cp "$dir/Dockerfile.python" "$env_dir/requirements.lock" "$ctx/"
docker build -q -f "$ctx/Dockerfile.python" --label harness-eval.repo-task=true --build-arg BASE="$base" --build-arg PYTHON_IMAGE="$from" --build-arg PY="$py" -t "$tag" "$ctx" >/dev/null
echo "RETURN_PYTHON_IMAGE: $tag"
