#!/usr/bin/env bash
# Configure resilient apt timeouts/retries and consolidate official Ubuntu
# archive sources (archive.ubuntu.com, *.archive.ubuntu.com, security.ubuntu.com,
# mirror+file:/etc/apt/apt-mirrors.txt and mirror://mirrors.ubuntu.com/mirrors.txt)
# onto a single healthy official mirror (probing azure.archive.ubuntu.com before
# archive.ubuntu.com with a short timeout). Preserves all GPG Signed-By fields,
# file permissions/ownership, line endings and third-party entries, and never relaxes
# signature verification. Handles both DEB822
# (/etc/apt/sources.list.d/ubuntu.sources, Ubuntu 24.04+) and legacy
# (/etc/apt/sources.list, Ubuntu 22.04) formats.
#
#   sudo bash scripts/ubicloud/apt-mirror.sh [--etc-dir DIR] [--timeout S]
#       [--apt-retries N] [--apt-timeout S] [--dpkg-lock-timeout S]
#       [--probe-path PATH] [--mirror URL]... [--exclude-mirror URL]...
#       [--force-ipv4] [--strict]
set -euo pipefail

etc_dir=${HE_APT_ETC_DIR:-/etc/apt}
probe_timeout=${HE_APT_PROBE_TIMEOUT_S:-5}
apt_retries=${HE_APT_RETRIES:-5}
apt_timeout=${HE_APT_TIMEOUT_S:-15}
dpkg_lock_timeout=${HE_APT_DPKG_LOCK_TIMEOUT_S:-60}
probe_suffix=${HE_APT_PROBE_SUFFIX:-}
explicit_probe=0
[ -n "$probe_suffix" ] && explicit_probe=1
force_ipv4=${HE_APT_FORCE_IPV4:-0}
strict=0
explicit_mirrors=0
mirrors=()
excluded_mirrors=()
tmp_conf=""
trap 'rm -f "${tmp_conf:-}"' EXIT

usage() {
  echo "usage: apt-mirror.sh [--etc-dir DIR] [--timeout S] [--apt-retries N] [--apt-timeout S] [--dpkg-lock-timeout S] [--probe-path PATH] [--mirror URL]... [--exclude-mirror URL]... [--force-ipv4] [--strict]" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case $1 in
    --etc-dir) [ $# -ge 2 ] || usage; etc_dir=$2; shift 2 ;;
    --timeout) [ $# -ge 2 ] || usage; probe_timeout=$2; shift 2 ;;
    --apt-retries) [ $# -ge 2 ] || usage; apt_retries=$2; shift 2 ;;
    --apt-timeout) [ $# -ge 2 ] || usage; apt_timeout=$2; shift 2 ;;
    --dpkg-lock-timeout) [ $# -ge 2 ] || usage; dpkg_lock_timeout=$2; shift 2 ;;
    --probe-path) [ $# -ge 2 ] || usage; probe_suffix=$2; explicit_probe=1; shift 2 ;;
    --mirror) [ $# -ge 2 ] || usage; mirrors+=("$2"); explicit_mirrors=1; shift 2 ;;
    --exclude-mirror) [ $# -ge 2 ] || usage; excluded_mirrors+=("$2"); shift 2 ;;
    --force-ipv4) force_ipv4=1; shift ;;
    --strict) strict=1; shift ;;
    -h|--help) sed -n '2,/^set -euo pipefail/{/^set /!p}' "$0"; exit 0 ;;
    *) echo "apt-mirror: unknown argument $1" >&2; exit 2 ;;
  esac
done

log() { echo "[apt-mirror] $*"; }

is_pos_int() { [[ "$1" =~ ^[1-9][0-9]*$ ]]; }
is_pos_int "$probe_timeout" || { echo "apt-mirror: --timeout must be a positive integer (got $probe_timeout)" >&2; exit 2; }
is_pos_int "$apt_retries" || { echo "apt-mirror: --apt-retries must be a positive integer (got $apt_retries)" >&2; exit 2; }
is_pos_int "$apt_timeout" || { echo "apt-mirror: --apt-timeout must be a positive integer (got $apt_timeout)" >&2; exit 2; }
is_pos_int "$dpkg_lock_timeout" || { echo "apt-mirror: --dpkg-lock-timeout must be a positive integer (got $dpkg_lock_timeout)" >&2; exit 2; }
case $force_ipv4 in 0|1) ;; *) echo "apt-mirror: HE_APT_FORCE_IPV4 must be 0 or 1 (got $force_ipv4)" >&2; exit 2 ;; esac
[[ "$probe_suffix" =~ ^[A-Za-z0-9._/-]*$ ]] || { echo "apt-mirror: invalid probe path: $probe_suffix" >&2; exit 2; }

if [ ${#mirrors[@]} -eq 0 ] && [ -n "${HE_APT_MIRRORS:-}" ]; then
  read -r -a mirrors <<< "$HE_APT_MIRRORS"
  explicit_mirrors=1
fi
if [ ${#excluded_mirrors[@]} -eq 0 ] && [ -n "${HE_APT_EXCLUDE_MIRRORS:-}" ]; then
  read -r -a excluded_mirrors <<< "$HE_APT_EXCLUDE_MIRRORS"
fi
if [ ${#mirrors[@]} -eq 0 ]; then
  mirrors=(
    "https://azure.archive.ubuntu.com/ubuntu/"
    "https://archive.ubuntu.com/ubuntu/"
    "http://azure.archive.ubuntu.com/ubuntu/"
    "http://archive.ubuntu.com/ubuntu/"
  )
fi

valid_url() {
  [[ "$1" =~ ^https?://[A-Za-z0-9][A-Za-z0-9._:-]*(/[A-Za-z0-9._/~+-]*)?$ ]]
}

for m in "${mirrors[@]}"; do
  valid_url "$m" || { echo "apt-mirror: invalid mirror URL: $m" >&2; exit 2; }
done
for m in "${excluded_mirrors[@]+"${excluded_mirrors[@]}"}"; do
  valid_url "$m" || { echo "apt-mirror: invalid excluded mirror URL: $m" >&2; exit 2; }
done

is_excluded() {
  local norm="${1%/}" e
  for e in "${excluded_mirrors[@]+"${excluded_mirrors[@]}"}"; do
    if [ "${e%/}" = "$norm" ]; then return 0; fi
  done
  return 1
}

write_apt_conf() {
  local conf_dir="$etc_dir/apt.conf.d"
  local conf_file="$conf_dir/99-resilient-apt"
  mkdir -p "$conf_dir"
  if [ -L "$conf_file" ]; then
    echo "apt-mirror: refusing to overwrite symlink $conf_file" >&2
    exit 1
  fi
  tmp_conf=$(mktemp "$conf_dir/.99-resilient-apt.tmp.XXXXXX")
  {
    printf 'Acquire::Retries "%s";\n' "$apt_retries"
    printf 'Acquire::http::Timeout "%s";\n' "$apt_timeout"
    printf 'Acquire::https::Timeout "%s";\n' "$apt_timeout"
    printf 'DPkg::Lock::Timeout "%s";\n' "$dpkg_lock_timeout"
    if [ "$force_ipv4" = 1 ]; then
      printf 'Acquire::ForceIPv4 "true";\n'
    fi
  } > "$tmp_conf"
  chmod 0644 "$tmp_conf"
  mv -f "$tmp_conf" "$conf_file"
  tmp_conf=""
}

write_apt_conf

arch=${HE_APT_ARCH:-}
if [ -z "$arch" ]; then
  arch=$(dpkg --print-architecture 2>/dev/null || uname -m)
fi
if [ "$explicit_mirrors" = 0 ]; then
  case $arch in
    amd64|i386|x86_64|i686) ;;
    *)
      log "arch $arch does not use archive.ubuntu.com; configured apt timeouts/retries only"
      exit 0
      ;;
  esac
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "[apt-mirror] warning: curl not found; keeping existing apt sources with configured timeouts/retries" >&2
  if [ "$strict" = 1 ]; then exit 1; fi
  exit 0
fi

# Collect all managed mirror bases (candidates + excluded) so previously written explicit mirrors can fail over cleanly.
managed_mirrors=()
for m in "${mirrors[@]}" "${excluded_mirrors[@]+"${excluded_mirrors[@]}"}"; do
  managed_mirrors+=("${m%/}")
done

# Discover configured Ubuntu archive suites from target source files so probes verify real InRelease metadata when available.
probe_paths=()
if [ "$explicit_probe" = 1 ]; then
  probe_paths=("${probe_suffix#/}")
elif command -v python3 >/dev/null 2>&1; then
  mapfile -t discovered_suites < <(python3 -I - "$etc_dir" "${managed_mirrors[@]}" <<'PY'
import os
import re
import sys
from urllib.parse import urlsplit

etc_dir = sys.argv[1]


def norm_uri(tok: str) -> str:
    s = tok.rstrip("/")
    p = urlsplit(s)
    if p.scheme and p.netloc:
        return f"{p.scheme.lower()}://{p.netloc.lower()}{p.path}"
    return s.lower()


managed = {norm_uri(u) for u in sys.argv[2:] if u}

UBUNTU_ARCHIVE_URI_RE = re.compile(
    r"^(?:"
    r"https?://(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*archive\.ubuntu\.com|security\.ubuntu\.com)/ubuntu/?"
    r"|mirror\+file:(?://)?/etc/apt/apt-mirrors\.txt/?"
    r"|mirror://mirrors\.ubuntu\.com/mirrors\.txt/?"
    r")$",
    re.IGNORECASE,
)
SUITE_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*$", re.IGNORECASE)
FIELD_RE = re.compile(r"^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$")
LEGACY_RE = re.compile(r"^[ \t]*(?:deb|deb-src)[ \t]+(?:\[[^\]]+\][ \t]+)?(\S+)[ \t]+(\S+)")


def is_managed_uri(tok: str) -> bool:
    return bool(UBUNTU_ARCHIVE_URI_RE.match(tok)) or norm_uri(tok) in managed


suites: list[str] = []
seen: set[str] = set()


def add_suite(s: str) -> None:
    if SUITE_RE.match(s) and s not in seen:
        seen.add(s)
        suites.append(s)


ubuntu_sources = os.path.join(etc_dir, "sources.list.d", "ubuntu.sources")
if os.path.isfile(ubuntu_sources) and not os.path.islink(ubuntu_sources):
    with open(ubuntu_sources, "r", encoding="utf-8", errors="surrogateescape") as fh:
        stanza_uris: list[str] = []
        stanza_suites: list[str] = []
        stanza_enabled = True
        active_field = ""

        def flush() -> None:
            if stanza_enabled and any(is_managed_uri(u) for u in stanza_uris):
                for s in stanza_suites:
                    add_suite(s)

        for raw in fh:
            line = raw.rstrip("\r\n")
            if not line.strip():
                flush()
                stanza_uris, stanza_suites, stanza_enabled, active_field = [], [], True, ""
                continue
            if line.startswith("#"):
                continue
            if line[0] in (" ", "\t"):
                if active_field == "uris":
                    stanza_uris.extend(line.strip().split())
                elif active_field == "suites":
                    stanza_suites.extend(line.strip().split())
                continue
            m = FIELD_RE.match(line)
            if not m:
                active_field = ""
                continue
            key, val = m.group(1).lower(), m.group(2).strip()
            active_field = key
            if key == "uris":
                stanza_uris.extend(val.split())
            elif key == "suites":
                stanza_suites.extend(val.split())
            elif key == "enabled" and val.lower() in ("no", "false", "0"):
                stanza_enabled = False
        flush()

sources_list = os.path.join(etc_dir, "sources.list")
if os.path.isfile(sources_list) and not os.path.islink(sources_list):
    with open(sources_list, "r", encoding="utf-8", errors="surrogateescape") as fh:
        for raw in fh:
            line = raw.rstrip("\r\n").lstrip(" \t")
            if not line or line.startswith("#"):
                continue
            m = LEGACY_RE.match(line)
            if m and is_managed_uri(m.group(1)):
                add_suite(m.group(2))

for s in suites:
    print(f"dists/{s}/InRelease")
PY
  )
  if [ ${#discovered_suites[@]} -gt 0 ]; then
    probe_paths=("${discovered_suites[@]}")
  fi
fi
if [ ${#probe_paths[@]} -eq 0 ]; then
  probe_paths=("dists/")
fi

probe_one_url() {
  local mode=$1 url=$2
  if [ "$mode" = ipv4 ]; then
    curl -4 -fsSL -I --max-redirs 3 --proto =http,https --proto-redir =http,https \
      --connect-timeout "$probe_timeout" --max-time "$probe_timeout" \
      -o /dev/null "$url" 2>/dev/null
  else
    curl -fsSL -I --max-redirs 3 --proto =http,https --proto-redir =http,https \
      --connect-timeout "$probe_timeout" --max-time "$probe_timeout" \
      -o /dev/null "$url" 2>/dev/null
  fi
}

probe_mirror() {
  local mode=$1 mirror=$2 p url
  for p in "${probe_paths[@]}"; do
    url="${mirror%/}/${p#/}"
    probe_one_url "$mode" "$url" || return 1
  done
  return 0
}

selected=""
if [ "$force_ipv4" = 1 ]; then
  for m in "${mirrors[@]}"; do
    is_excluded "$m" && continue
    if probe_mirror ipv4 "$m"; then selected="$m"; break; fi
  done
else
  for m in "${mirrors[@]}"; do
    is_excluded "$m" && continue
    if probe_mirror default "$m"; then selected="$m"; break; fi
  done
  if [ -z "$selected" ]; then
    for m in "${mirrors[@]}"; do
      is_excluded "$m" && continue
      if probe_mirror ipv4 "$m"; then
        selected="$m"
        force_ipv4=1
        write_apt_conf
        break
      fi
    done
  fi
fi

if [ -z "$selected" ]; then
  echo "[apt-mirror] warning: no candidate mirror answered within ${probe_timeout}s; keeping existing apt sources with configured timeouts/retries" >&2
  if [ "$strict" = 1 ]; then exit 1; fi
  exit 0
fi

selected="${selected%/}/"

if ! command -v python3 >/dev/null 2>&1; then
  echo "[apt-mirror] warning: python3 not found; cannot rewrite apt sources (selected $selected)" >&2
  if [ "$strict" = 1 ]; then exit 1; fi
  exit 0
fi

updated=$(python3 -I - "$etc_dir" "$selected" "${managed_mirrors[@]}" <<'PY'
import os
import re
import stat
import sys
import tempfile
from urllib.parse import urlsplit

etc_dir, mirror = sys.argv[1], sys.argv[2]


def norm_uri(tok: str) -> str:
    s = tok.rstrip("/")
    p = urlsplit(s)
    if p.scheme and p.netloc:
        return f"{p.scheme.lower()}://{p.netloc.lower()}{p.path}"
    return s.lower()


managed = {norm_uri(u) for u in sys.argv[3:] if u}

UBUNTU_ARCHIVE_URI_RE = re.compile(
    r"^(?:"
    r"https?://(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*archive\.ubuntu\.com|security\.ubuntu\.com)/ubuntu/?"
    r"|mirror\+file:(?://)?/etc/apt/apt-mirrors\.txt/?"
    r"|mirror://mirrors\.ubuntu\.com/mirrors\.txt/?"
    r")$",
    re.IGNORECASE,
)

FIELD_RE = re.compile(r"^([A-Za-z0-9_-]+)([ \t]*:[ \t]*)(.*)$")
LEGACY_RE = re.compile(r"^([ \t]*(?:deb|deb-src)[ \t]+(?:\[[^\]]+\][ \t]+)?)(\S+)([ \t]+\S.*)$")


def is_managed_uri(tok: str) -> bool:
    return bool(UBUNTU_ARCHIVE_URI_RE.match(tok)) or norm_uri(tok) in managed


def split_eol(raw_line: str) -> tuple[str, str]:
    if raw_line.endswith("\r\n"):
        return raw_line[:-2], "\r\n"
    if raw_line.endswith("\n"):
        return raw_line[:-1], "\n"
    return raw_line, ""


def rewrite_deb822(text: str, target: str) -> str:
    out: list[str] = []
    in_uris = False
    emitted_target = False
    for raw_line in text.splitlines(keepends=True):
        line, eol = split_eol(raw_line)
        if not line.strip():
            in_uris = False
            emitted_target = False
            out.append(raw_line)
            continue
        if line.startswith("#"):
            out.append(raw_line)
            continue
        if line[0] in (" ", "\t"):
            if not in_uris:
                out.append(raw_line)
                continue
            indent = line[: len(line) - len(line.lstrip(" \t"))]
            tokens = line.strip().split()
            changed = False
            rewritten: list[str] = []
            for tok in tokens:
                if is_managed_uri(tok):
                    if tok != target:
                        changed = True
                    if not emitted_target:
                        emitted_target = True
                        rewritten.append(target)
                    else:
                        changed = True
                else:
                    rewritten.append(tok)
            if not changed:
                out.append(raw_line)
            elif rewritten:
                out.append(f"{indent}{' '.join(rewritten)}{eol}")
            continue

        m = FIELD_RE.match(line)
        if not m:
            in_uris = False
            emitted_target = False
            out.append(raw_line)
            continue

        key, sep, val = m.group(1), m.group(2), m.group(3)
        if key.lower() == "uris":
            in_uris = True
            emitted_target = False
            tokens = val.strip().split()
            if not tokens:
                out.append(raw_line)
                continue
            changed = False
            rewritten = []
            for tok in tokens:
                if is_managed_uri(tok):
                    if tok != target:
                        changed = True
                    if not emitted_target:
                        emitted_target = True
                        rewritten.append(target)
                    else:
                        changed = True
                else:
                    rewritten.append(tok)
            if not changed:
                out.append(raw_line)
            else:
                out_sep = sep if sep.endswith((" ", "\t")) else f"{sep} "
                out.append(f"{key}{out_sep}{' '.join(rewritten)}{eol}")
        else:
            in_uris = False
            emitted_target = False
            out.append(raw_line)
    return "".join(out)


def rewrite_sources_list(text: str, target: str) -> str:
    out: list[str] = []
    for raw_line in text.splitlines(keepends=True):
        line, eol = split_eol(raw_line)
        stripped = line.lstrip(" \t")
        if not stripped or stripped.startswith("#"):
            out.append(raw_line)
            continue
        m = LEGACY_RE.match(line)
        if not m:
            out.append(raw_line)
            continue
        prefix, uri, rest = m.group(1), m.group(2), m.group(3)
        if is_managed_uri(uri) and uri != target:
            out.append(f"{prefix}{target}{rest}{eol}")
        else:
            out.append(raw_line)
    return "".join(out)


def parse_legacy_signed_by(prefix: str) -> str:
    bm = re.search(r"\[([^\]]+)\]", prefix)
    if not bm:
        return ""
    for tok in bm.group(1).split():
        if "=" in tok:
            k, v = tok.split("=", 1)
            if k.lower() == "signed-by":
                return v.strip()
    return ""


def collect_deb822_signed_by(text: str, out_map: dict[tuple[str, str], set[str]]) -> None:
    stanza_uris: list[str] = []
    stanza_suites: list[str] = []
    stanza_signed_by: list[str] = []
    stanza_enabled = True
    active_field = ""

    def flush() -> None:
        if not stanza_enabled or not stanza_uris or not stanza_suites:
            return
        sb = "\n".join(x for x in stanza_signed_by if x).strip()
        for u in stanza_uris:
            nu = norm_uri(u)
            for s in stanza_suites:
                out_map.setdefault((nu, s), set()).add(sb)

    for raw in text.splitlines():
        line = raw.rstrip("\r\n")
        if not line.strip():
            flush()
            stanza_uris, stanza_suites, stanza_signed_by, stanza_enabled, active_field = [], [], [], True, ""
            continue
        if line.startswith("#"):
            continue
        if line[0] in (" ", "\t"):
            if active_field == "uris":
                stanza_uris.extend(line.strip().split())
            elif active_field == "suites":
                stanza_suites.extend(line.strip().split())
            elif active_field == "signed-by":
                stanza_signed_by.append(line.strip())
            continue
        m = FIELD_RE.match(line)
        if not m:
            active_field = ""
            continue
        key, val = m.group(1).lower(), m.group(3).strip()
        active_field = key
        if key == "uris":
            stanza_uris.extend(val.split())
        elif key == "suites":
            stanza_suites.extend(val.split())
        elif key == "signed-by":
            if val:
                stanza_signed_by.append(val)
        elif key == "enabled" and val.lower() in ("no", "false", "0"):
            stanza_enabled = False
    flush()


def collect_legacy_signed_by(text: str, out_map: dict[tuple[str, str], set[str]]) -> None:
    for raw in text.splitlines():
        line = raw.rstrip("\r\n")
        stripped = line.lstrip(" \t")
        if not stripped or stripped.startswith("#"):
            continue
        m = LEGACY_RE.match(line)
        if not m:
            continue
        prefix, uri, rest = m.group(1), m.group(2), m.group(3)
        parts = rest.strip().split()
        if not parts:
            continue
        suite = parts[0]
        sb = parse_legacy_signed_by(prefix)
        out_map.setdefault((norm_uri(uri), suite), set()).add(sb)


def atomic_write(path: str, st, content: str) -> None:
    parent = os.path.dirname(path) or "."
    fd, tmp_path = tempfile.mkstemp(prefix=".apt-mirror.tmp.", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", errors="surrogateescape", newline="") as fh:
            fh.write(content)
        os.chmod(tmp_path, stat.S_IMODE(st.st_mode))
        try:
            os.chown(tmp_path, st.st_uid, st.st_gid)
        except PermissionError:
            pass
        os.replace(tmp_path, path)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


targets = [
    (os.path.join(etc_dir, "sources.list.d", "ubuntu.sources"), rewrite_deb822, collect_deb822_signed_by),
    (os.path.join(etc_dir, "sources.list"), rewrite_sources_list, collect_legacy_signed_by),
]

# Pre-check both target files for symlinks before writing either so partial rewrites never occur.
for path, _, _ in targets:
    if os.path.islink(path):
        print(f"[apt-mirror] refusing to rewrite symlink {path}", file=sys.stderr)
        sys.exit(1)

planned: list[tuple[str, os.stat_result, str, str]] = []
proposed_texts: dict[str, str] = {}
for path, fn, _ in targets:
    if not os.path.isfile(path):
        continue
    st = os.stat(path)
    with open(path, "r", encoding="utf-8", errors="surrogateescape", newline="") as fh:
        before = fh.read()
    after = fn(before, mirror)
    proposed_texts[path] = after
    if after != before:
        planned.append((path, st, before, after))

if planned:
    signed_by_map: dict[tuple[str, str], set[str]] = {}
    for path, _, collector in targets:
        if path in proposed_texts:
            collector(proposed_texts[path], signed_by_map)
    sources_d = os.path.join(etc_dir, "sources.list.d")
    if os.path.isdir(sources_d):
        for name in sorted(os.listdir(sources_d)):
            if name == "ubuntu.sources":
                continue
            extra = os.path.join(sources_d, name)
            if os.path.islink(extra) or not os.path.isfile(extra):
                continue
            if name.endswith(".sources"):
                with open(extra, "r", encoding="utf-8", errors="surrogateescape", newline="") as fh:
                    collect_deb822_signed_by(fh.read(), signed_by_map)
            elif name.endswith(".list"):
                with open(extra, "r", encoding="utf-8", errors="surrogateescape", newline="") as fh:
                    collect_legacy_signed_by(fh.read(), signed_by_map)
    target_norm = norm_uri(mirror)
    for (u, suite), sbs in sorted(signed_by_map.items()):
        if u == target_norm and len(sbs) > 1:
            print(
                f"[apt-mirror] warning: skipping rewrite because consolidating onto {mirror} would create conflicting Signed-By values for suite {suite}",
                file=sys.stderr,
            )
            print("CONFLICT")
            sys.exit(0)
    for path, st, _, after in planned:
        atomic_write(path, st, after)

print(len(planned))
PY
)

if [ "$updated" = "CONFLICT" ]; then
  if [ "$strict" = 1 ]; then exit 1; fi
  exit 0
fi

ipv4_note=no
[ "$force_ipv4" = 1 ] && ipv4_note=yes
log "selected $selected (ipv4_only=$ipv4_note, retries=$apt_retries, timeout=${apt_timeout}s, updated=$updated file(s))"
