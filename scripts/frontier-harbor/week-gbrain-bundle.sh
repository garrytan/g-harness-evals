#!/usr/bin/env bash
# Builds the offline gbrain bundle the gbrain and both arms of the week run upload into each ticket's task container
# (week.ts --gbrain-bundle, week_arms.py): gbrain's own compiled linux-x64 release binary (embedded PGLite, tree-sitter
# wasm and skills), either downloaded from a GitHub release tag or packaged from a locally compiled binary (--binary).
# Network is needed only in tag mode. It writes <out>/gbrain-bundle-<tag-or-label>.tgz (reproducible: sorted names,
# fixed owner, gzip -n) and <out>/gbrain-bundle.json; week.ts refuses a tarball whose sha256 is not the pin's
# gbrain.tarball.sha256 unless --uncounted <reason> --allow-unpinned-gbrain-bundle is passed.
#   bash scripts/frontier-harbor/week-gbrain-bundle.sh <tag> <out dir>
#   bash scripts/frontier-harbor/week-gbrain-bundle.sh --binary <linux-x64 binary> <label> <out dir>
set -euo pipefail
mode=release
if [ "${1:-}" = "--binary" ]; then
  [ $# -eq 4 ] || { echo "usage: week-gbrain-bundle.sh --binary <path> <label> <out dir>" >&2; exit 2; }
  mode=binary; src_bin=$2; tag=$3; out=$4
  [ -f "$src_bin" ] || { echo "week-gbrain-bundle: binary not found: $src_bin" >&2; exit 2; }
else
  [ $# -eq 2 ] || { echo "usage: week-gbrain-bundle.sh <tag> <out dir>" >&2; exit 2; }
  tag=$1; out=$2
fi
mkdir -p "$out"; out=$(cd "$out" && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir -p "$work/gbrain/bin"
if [ "$mode" = binary ]; then
  cp "$src_bin" "$work/gbrain/bin/gbrain"
else
  curl -fsSL --retry 3 -o "$work/gbrain/bin/gbrain" "https://github.com/garrytan/gbrain/releases/download/$tag/gbrain-linux-x64"
fi
chmod 0755 "$work/gbrain/bin/gbrain"
sha=$(sha256sum "$work/gbrain/bin/gbrain" | cut -d' ' -f1)
ver=$(HOME="$work/h" "$work/gbrain/bin/gbrain" --version 2>&1 | head -1)
name="gbrain-bundle-$tag.tgz"
tar --sort=name --owner=0 --group=0 --numeric-owner -C "$work" -cf - gbrain | gzip -n -6 > "$out/$name"
python3 - "$out/gbrain-bundle.json" "$tag" "$sha" "$ver" "$name" "$(sha256sum "$out/$name" | cut -d' ' -f1)" "$(stat -c %s "$out/$name")" "$(stat -c %s "$work/gbrain/bin/gbrain")" <<'PY'
import json,sys
p,tag,sha,ver,name,tsha,tsize,bsize=sys.argv[1:9]
json.dump({"tag":tag,"binary_sha256":sha,"binary_bytes":int(bsize),"version_output":ver,"tarball":{"file":name,"sha256":tsha,"bytes":int(tsize)}},open(p,"w"),indent=2)
PY
cat "$out/gbrain-bundle.json"
