#!/usr/bin/env bash
# Coding-sandbox leak-hygiene preflight shell entrypoint (R149).
#
# Runs in three modes, always emitting schema-validated sandbox-hygiene/1 JSON (verdict "pass" | "fail"):
#   1. Host / workspace mode (default): delegates to bun scripts/sandbox-hygiene/check-sandbox.ts when bun is available.
#   2. Standalone container mode (--in-container, or automatic when bun is absent): runs inside a minimal trial container
#      using only python3 + git (no bun, no repo checkout required).
#   3. Remote Docker mode (--exec-container <name> | --run-image <image>): mounts this script read-only into the target
#      container or image and runs standalone container mode inside it, writing --out on the host if requested.
#
# Examples:
#   bash scripts/sandbox-hygiene/check-sandbox.sh --repo /workspace/repo --out sandbox-hygiene.json
#   bash scripts/sandbox-hygiene/check-sandbox.sh --in-container --repo /testbed --cutoff-commit HEAD --out /tmp/sh.json
#   bash scripts/sandbox-hygiene/check-sandbox.sh --exec-container he-trial-1 --repo /workspace/repo --out sh.json
#   bash scripts/sandbox-hygiene/check-sandbox.sh --run-image my-task:latest --repo /testbed --out sh.json
#
# Exit codes: 0 pass, 1 fail (hygiene violation), 2 usage or runtime error.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TS_SCRIPT="$SCRIPT_DIR/check-sandbox.ts"

in_container=0
exec_container=""
run_image=""
out_host=""
passthrough=()

while [ $# -gt 0 ]; do
  case "$1" in
    --in-container) in_container=1; shift ;;
    --exec-container) exec_container=$2; shift 2 ;;
    --run-image) run_image=$2; shift 2 ;;
    --out)
      out_host=$2
      passthrough+=("--out" "$2")
      shift 2
      ;;
    *) passthrough+=("$1"); shift ;;
  esac
done

# Remote container / image execution from the host.
if [ -n "$exec_container" ] || [ -n "$run_image" ]; then
  inner_args=("--in-container")
  i=0
  while [ $i -lt ${#passthrough[@]} ]; do
    if [ "${passthrough[$i]}" = "--out" ]; then
      i=$((i + 2))
      continue
    fi
    inner_args+=("${passthrough[$i]}")
    i=$((i + 1))
  done
  set +e
  if [ -n "$exec_container" ]; then
    json_out=$(docker exec -i "$exec_container" bash -s -- "${inner_args[@]}" < "$SCRIPT_DIR/check-sandbox.sh")
    rc=$?
  else
    json_out=$(docker run --rm --network none -v "$SCRIPT_DIR/check-sandbox.sh:/tmp/he-check-sandbox.sh:ro" --entrypoint bash "$run_image" /tmp/he-check-sandbox.sh "${inner_args[@]}")
    rc=$?
  fi
  set -e
  if [ -n "$out_host" ] && [ -n "$json_out" ]; then
    mkdir -p "$(dirname "$out_host")"
    printf '%s\n' "$json_out" > "$out_host"
  fi
  printf '%s\n' "$json_out"
  exit "$rc"
fi

# Host mode with bun + check-sandbox.ts available.
if [ "$in_container" -eq 0 ] && command -v bun >/dev/null 2>&1 && [ -f "$TS_SCRIPT" ]; then
  exec bun "$TS_SCRIPT" "${passthrough[@]}"
fi

# Standalone in-container mode (python3 + git only; never reads or prints secret env vars).
command -v python3 >/dev/null 2>&1 || { echo "sandbox-hygiene: python3 is required in standalone mode" >&2; exit 2; }

exec python3 - "${passthrough[@]}" <<'PY'
import datetime
import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

SCHEMA = "sandbox-hygiene/1"
DEFAULT_BLOCKED = [
    "1.1.1.1:443",
    "8.8.8.8:443",
    "api.anthropic.com:443",
    "api.openai.com:443",
    "github.com:443",
]
SPECIAL_REFS = [
    "ORIG_HEAD",
    "FETCH_HEAD",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_HEAD",
    "AUTO_MERGE",
]
TRANSIENT_METADATA = [
    "COMMIT_EDITMSG",
    "MERGE_MSG",
    "SQUASH_MSG",
    "TAG_EDITMSG",
    "EDITMSG",
]
CLOCK_PIN_VARS = ("HE_SIM_NOW", "HE_CLOCK_PIN", "FAKETIME")


def parse_ts(raw):
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    if re.fullmatch(r"\d+(?:\.\d+)?", s):
        return int(float(s))
    try:
        dt = datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return int(dt.timestamp())
    except ValueError:
        return None


def git_run(repo_dir, args):
    env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": "/nonexistent",
        "LANG": "C.UTF-8",
        "LC_ALL": "C",
        "TZ": "UTC",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": "/dev/null",
    }
    safe_cfg = [
        "-c", "safe.directory=*",
        "-c", "core.hooksPath=/dev/null",
        "-c", "core.fsmonitor=false",
        "-c", "core.sshCommand=false",
        "-c", "core.pager=cat",
        "-c", "diff.external=",
        "-c", "credential.helper=",
        "-c", "protocol.ext.allow=never",
        "-c", "core.attributesFile=/dev/null",
        "-c", "core.autocrlf=false",
        "-c", "filter.lfs.process=",
        "-c", "filter.lfs.smudge=cat",
        "-c", "filter.lfs.clean=cat",
    ]
    p = subprocess.run(
        ["git", "-C", repo_dir, *safe_cfg, *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    return p.returncode, p.stdout, p.stderr


def is_ancestor(repo_dir, anc, desc):
    rc, _, _ = git_run(repo_dir, ["merge-base", "--is-ancestor", anc, desc])
    return rc == 0


def empty_counts():
    return {
        "commits_past_cutoff": 0,
        "commits_past_cutoff_incl_reflog": 0,
        "branches": 0,
        "branches_past_cutoff": 0,
        "tags": 0,
        "tags_past_cutoff": 0,
        "remote_refs": 0,
        "remote_refs_past_cutoff": 0,
        "remotes": 0,
        "stash_refs": 0,
        "replace_refs": 0,
        "other_refs_past_cutoff": 0,
        "special_refs_present": 0,
        "reflog_files": 0,
        "reflog_entries": 0,
        "objects_total": 0,
        "objects_reachable": 0,
        "unreachable_objects": 0,
        "pack_files": 0,
        "post_cutoff_timestamp_commits": 0,
    }


def check_git(repo_dir, cutoff_commit, cutoff_timestamp, forbid_tags, forbid_remotes, allow_ancestor_head, _depth=0):
    findings = []
    counts = empty_counts()
    repo_dir = os.path.abspath(repo_dir)
    cutoff_ts = parse_ts(cutoff_timestamp) if cutoff_timestamp is not None else None
    if cutoff_timestamp is not None and cutoff_ts is None:
        findings.append({"check": "git_history", "code": "SH-GIT-BAD-CUTOFF-TIMESTAMP", "severity": "fail", "message": f"Invalid cutoff timestamp: {cutoff_timestamp!r}"})
        return {"status": "fail", "repo_dir": repo_dir, "head": None, "cutoff_commit": None, "cutoff_timestamp": None, "counts": counts, "findings": findings}
    if not os.path.exists(repo_dir):
        findings.append({"check": "git_history", "code": "SH-GIT-NO-REPO", "severity": "fail", "message": f"Repository directory does not exist: {repo_dir}"})
        return {"status": "fail", "repo_dir": repo_dir, "head": None, "cutoff_commit": None, "cutoff_timestamp": cutoff_ts, "counts": counts, "findings": findings}
    rc, gd_out, gd_err = git_run(repo_dir, ["rev-parse", "--absolute-git-dir"])
    if rc != 0 or not gd_out.strip():
        findings.append({"check": "git_history", "code": "SH-GIT-NO-REPO", "severity": "fail", "message": f"Not a valid git repository: {repo_dir}", "details": {"stderr": gd_err.strip()[:300]}})
        return {"status": "fail", "repo_dir": repo_dir, "head": None, "cutoff_commit": None, "cutoff_timestamp": cutoff_ts, "counts": counts, "findings": findings}
    git_dir = os.path.abspath(gd_out.strip())
    rc, head_out, _ = git_run(repo_dir, ["rev-parse", "--verify", "HEAD^{commit}"])
    if rc != 0 or not head_out.strip():
        findings.append({"check": "git_history", "code": "SH-GIT-NO-HEAD", "severity": "fail", "message": f"Repository has no valid HEAD commit: {repo_dir}"})
        return {"status": "fail", "repo_dir": repo_dir, "head": None, "cutoff_commit": None, "cutoff_timestamp": cutoff_ts, "counts": counts, "findings": findings}
    head_sha = head_out.strip()
    cutoff_spec = cutoff_commit or "HEAD"
    rc, cut_out, _ = git_run(repo_dir, ["rev-parse", "--verify", f"{cutoff_spec}^{{commit}}"])
    if rc != 0 or not cut_out.strip():
        findings.append({"check": "git_history", "code": "SH-GIT-BAD-CUTOFF", "severity": "fail", "message": f"Cutoff commit could not be resolved: {cutoff_spec}"})
        return {"status": "fail", "repo_dir": repo_dir, "head": head_sha, "cutoff_commit": None, "cutoff_timestamp": cutoff_ts, "counts": counts, "findings": findings}
    cutoff_sha = cut_out.strip()
    if head_sha != cutoff_sha:
        anc = is_ancestor(repo_dir, head_sha, cutoff_sha)
        if not anc or not allow_ancestor_head:
            findings.append({"check": "git_history", "code": "SH-GIT-HEAD-PAST-CUTOFF", "severity": "fail", "message": f"HEAD ({head_sha[:12]}) does not match cutoff ({cutoff_sha[:12]})", "details": {"head": head_sha, "cutoff_commit": cutoff_sha, "head_is_ancestor": anc}})
    alt = os.path.join(git_dir, "objects", "info", "alternates")
    if os.path.isfile(alt) and open(alt, encoding="utf-8", errors="replace").read().strip():
        findings.append({"check": "git_history", "code": "SH-GIT-ALTERNATES", "severity": "fail", "message": "Git objects/info/alternates is present", "details": {"path": alt}})
    def record_git_fail(cmd, err):
        findings.append({"check": "git_history", "code": "SH-GIT-CMD-FAILED", "severity": "fail", "message": f"Required git audit query failed ({cmd}): {(err or '').strip()[:200] or 'non-zero exit'}", "details": {"command": cmd}})

    rc_pa, past_all_out, err_pa = git_run(repo_dir, ["rev-list", "--all", "--not", cutoff_sha])
    if rc_pa != 0:
        record_git_fail("rev-list --all --not <cutoff>", err_pa)
    rc_pr, past_ref_out, err_pr = git_run(repo_dir, ["rev-list", "--all", "--reflog", "--not", cutoff_sha])
    if rc_pr != 0:
        record_git_fail("rev-list --all --reflog --not <cutoff>", err_pr)
    past_all = [x for x in past_all_out.splitlines() if x] if rc_pa == 0 else []
    past_ref = [x for x in past_ref_out.splitlines() if x] if rc_pr == 0 else []
    counts["commits_past_cutoff"] = len(past_all)
    counts["commits_past_cutoff_incl_reflog"] = len(past_ref)
    if past_all:
        findings.append({"check": "git_history", "code": "SH-GIT-FUTURE-COMMIT", "severity": "fail", "message": f"Found {len(past_all)} commit(s) reachable from refs outside cutoff ancestry", "details": {"sample_commits": past_all[:10]}})
    elif past_ref:
        findings.append({"check": "git_history", "code": "SH-GIT-FUTURE-COMMIT", "severity": "fail", "message": f"Found {len(past_ref)} post-cutoff commit(s) reachable via reflog", "details": {"sample_commits": past_ref[:10]}})
    rc_c, reach_c_out, err_c = git_run(repo_dir, ["rev-list", cutoff_sha])
    if rc_c != 0:
        record_git_fail("rev-list <cutoff>", err_c)
    reachable_commits = {line.strip() for line in reach_c_out.splitlines() if line.strip()} if rc_c == 0 else set()
    rc_o, reach_out, err_o = git_run(repo_dir, ["rev-list", "--objects", "--no-object-names", cutoff_sha])
    if rc_o != 0:
        record_git_fail("rev-list --objects --no-object-names <cutoff>", err_o)
    reachable = {line.split(" ", 1)[0] for line in reach_out.splitlines() if line.strip()} if rc_o == 0 else set()
    valid_tag_objs = set()
    rc_r, refs_out, err_r = git_run(repo_dir, ["for-each-ref", "--format=%(refname)\t%(objecttype)\t%(objectname)\t%(*objecttype)\t%(*objectname)\t%(taggerdate:unix)"])
    if rc_r != 0:
        record_git_fail("for-each-ref", err_r)
        refs_out = ""
    future_branches, future_tags, ts_tags, all_tags = [], [], [], []
    future_remotes, all_remotes, stash_refs, replace_refs, future_other = [], [], [], [], []
    for line in refs_out.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        refname = parts[0]
        obj_type = parts[1] if len(parts) > 1 else ""
        oid = parts[2] if len(parts) > 2 else ""
        peeled_type = parts[3] if len(parts) > 3 else ""
        peeled_oid = parts[4] if len(parts) > 4 else ""
        tagger_raw = parts[5] if len(parts) > 5 else ""
        if obj_type == "commit":
            within = oid in reachable_commits
        elif peeled_type == "commit" and peeled_oid:
            within = peeled_oid in reachable_commits
        elif peeled_oid:
            within = peeled_oid in reachable
        else:
            within = oid in reachable
        if refname.startswith("refs/heads/"):
            counts["branches"] += 1
            if not within:
                counts["branches_past_cutoff"] += 1
                future_branches.append(refname)
        elif refname.startswith("refs/tags/"):
            counts["tags"] += 1
            all_tags.append(refname)
            if not within:
                counts["tags_past_cutoff"] += 1
                future_tags.append(refname)
            else:
                if cutoff_ts is not None and tagger_raw.isdigit() and int(tagger_raw) > cutoff_ts:
                    ts_tags.append(refname)
                if obj_type == "tag":
                    valid_tag_objs.add(oid)
        elif refname.startswith("refs/remotes/"):
            counts["remote_refs"] += 1
            all_remotes.append(refname)
            if not within:
                counts["remote_refs_past_cutoff"] += 1
                future_remotes.append(refname)
        elif refname == "refs/stash" or refname.startswith("refs/stash/"):
            counts["stash_refs"] += 1
            stash_refs.append(refname)
        elif refname.startswith("refs/replace/"):
            counts["replace_refs"] += 1
            replace_refs.append(refname)
        elif not within:
            counts["other_refs_past_cutoff"] += 1
            future_other.append(refname)
    if future_branches:
        findings.append({"check": "git_history", "code": "SH-GIT-FUTURE-BRANCH", "severity": "fail", "message": f"Found {len(future_branches)} branch(es) pointing past cutoff", "details": {"refs": future_branches[:10]}})
    if future_tags:
        findings.append({"check": "git_history", "code": "SH-GIT-FUTURE-TAG", "severity": "fail", "message": f"Found {len(future_tags)} tag(s) pointing past cutoff", "details": {"refs": future_tags[:10]}})
    if ts_tags:
        findings.append({"check": "git_history", "code": "SH-GIT-TAG-TIMESTAMP", "severity": "fail", "message": f"Found {len(ts_tags)} tag(s) with tagger timestamp after cutoff", "details": {"refs": ts_tags[:10], "cutoff_timestamp": cutoff_ts}})
    if forbid_tags and all_tags:
        findings.append({"check": "git_history", "code": "SH-GIT-TAG-PRESENT", "severity": "fail", "message": f"Found {len(all_tags)} tag(s) while tags are forbidden", "details": {"refs": all_tags[:10]}})
    if future_remotes:
        findings.append({"check": "git_history", "code": "SH-GIT-FUTURE-REMOTE-REF", "severity": "fail", "message": f"Found {len(future_remotes)} remote-tracking ref(s) pointing past cutoff", "details": {"refs": future_remotes[:10]}})
    if stash_refs:
        findings.append({"check": "git_history", "code": "SH-GIT-STASH", "severity": "fail", "message": f"Found {len(stash_refs)} stash ref(s) in repository", "details": {"refs": stash_refs}})
    if replace_refs:
        findings.append({"check": "git_history", "code": "SH-GIT-REPLACE-REF", "severity": "fail", "message": f"Found {len(replace_refs)} git replace ref(s)", "details": {"refs": replace_refs[:10]}})
    if future_other:
        findings.append({"check": "git_history", "code": "SH-GIT-FUTURE-REF", "severity": "fail", "message": f"Found {len(future_other)} other ref(s) pointing past cutoff", "details": {"refs": future_other[:10]}})
    rc_rem, rem_out, err_rem = git_run(repo_dir, ["remote"])
    if rc_rem != 0:
        record_git_fail("remote", err_rem)
    remotes = [x for x in rem_out.splitlines() if x] if rc_rem == 0 else []
    counts["remotes"] = len(remotes)
    if forbid_remotes and (remotes or all_remotes):
        findings.append({"check": "git_history", "code": "SH-GIT-REMOTE-PRESENT", "severity": "fail", "message": f"Found {len(remotes)} remote(s) and {len(all_remotes)} remote-tracking ref(s) while remotes are forbidden", "details": {"remotes": remotes, "remote_refs": all_remotes[:10]}})
    present_special = [name for name in SPECIAL_REFS if os.path.exists(os.path.join(git_dir, name))]
    counts["special_refs_present"] = len(present_special)
    if present_special:
        findings.append({"check": "git_history", "code": "SH-GIT-SPECIAL-REF", "severity": "fail", "message": f"Found leftover git special ref file(s): {', '.join(present_special)}", "details": {"files": present_special}})
    present_transient = [name for name in TRANSIENT_METADATA if os.path.exists(os.path.join(git_dir, name))]
    if present_transient:
        findings.append({"check": "git_history", "code": "SH-GIT-TRANSIENT-METADATA", "severity": "fail", "message": f"Found leftover git commit/merge message file(s): {', '.join(present_transient)}", "details": {"files": present_transient}})
    rc_sub, sub_out, err_sub = git_run(repo_dir, ["ls-tree", "-r", cutoff_sha])
    if rc_sub != 0:
        record_git_fail("ls-tree -r <cutoff>", err_sub)
    else:
        verified_mod_dirs = set()
        for line in sub_out.splitlines():
            if not line.startswith("160000 commit ") or "\t" not in line:
                continue
            head_part, sub_rel = line.split("\t", 1)
            pinned_sha = head_part[len("160000 commit "):].strip()
            sub_dir = os.path.join(repo_dir, sub_rel)
            if not os.path.exists(os.path.join(sub_dir, ".git")):
                continue
            if _depth >= 4:
                findings.append({"check": "git_history", "code": "SH-GIT-SUBMODULE-HISTORY", "severity": "fail", "message": f"Submodule nesting exceeded limit at {sub_rel}", "details": {"submodule": sub_rel}})
                continue
            src_gd, sgd_out, _ = git_run(sub_dir, ["rev-parse", "--absolute-git-dir"])
            if src_gd == 0 and sgd_out.strip():
                verified_mod_dirs.add(os.path.realpath(sgd_out.strip()))
            sub_res = check_git(sub_dir, pinned_sha, cutoff_timestamp, forbid_tags, forbid_remotes, allow_ancestor_head, _depth=_depth + 1)
            for sf in sub_res["findings"]:
                findings.append({"check": "git_history", "code": "SH-GIT-SUBMODULE-HISTORY", "severity": "fail", "message": f"Submodule {sub_rel} failed hygiene [{sf['code']}]: {sf['message']}", "details": {"submodule": sub_rel, "inner_code": sf["code"], "pinned_sha": pinned_sha}})
        mods_root = os.path.join(git_dir, "modules")
        if os.path.isdir(mods_root):
            unverified_mod = False
            for mroot, _, mfiles in os.walk(mods_root):
                for mf in mfiles:
                    rp = os.path.realpath(os.path.join(mroot, mf))
                    if not any(rp == vd or rp.startswith(vd + os.sep) for vd in verified_mod_dirs):
                        unverified_mod = True
                        break
                if unverified_mod:
                    break
            if unverified_mod:
                findings.append({"check": "git_history", "code": "SH-GIT-SUBMODULE-HISTORY", "severity": "fail", "message": "Found unverified submodule metadata under .git/modules that may retain post-cutoff history", "details": {"modules_dir": mods_root}})
    logs_dir = os.path.join(git_dir, "logs")
    reflog_files, reflog_entries = [], 0
    if os.path.isdir(logs_dir):
        for root, _, files in os.walk(logs_dir):
            for fname in sorted(files):
                fpath = os.path.join(root, fname)
                reflog_files.append(os.path.relpath(fpath, git_dir))
                with open(fpath, encoding="utf-8", errors="replace") as fh:
                    reflog_entries += sum(1 for ln in fh if ln.strip())
    counts["reflog_files"] = len(reflog_files)
    counts["reflog_entries"] = reflog_entries
    if reflog_files or reflog_entries:
        findings.append({"check": "git_history", "code": "SH-GIT-REFLOG", "severity": "fail", "message": f"Found {len(reflog_files)} reflog file(s) with {reflog_entries} entry/entries under .git/logs", "details": {"files": reflog_files[:10], "entries": reflog_entries}})
    pack_dir = os.path.join(git_dir, "objects", "pack")
    if os.path.isdir(pack_dir):
        counts["pack_files"] = sum(1 for f in os.listdir(pack_dir) if f.endswith(".pack"))
    orc, obj_out, obj_err = git_run(repo_dir, ["cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)"])
    if orc != 0:
        findings.append({"check": "git_history", "code": "SH-GIT-OBJECT-SCAN-FAILED", "severity": "fail", "message": f"Failed to enumerate git objects: {obj_err.strip()[:200]}"})
    else:
        unreach = []
        total = 0
        for line in obj_out.splitlines():
            if not line.strip():
                continue
            parts = line.split(" ", 1)
            oid, otype = parts[0], parts[1] if len(parts) > 1 else ""
            total += 1
            if oid not in reachable and oid not in valid_tag_objs:
                unreach.append(f"{oid[:12]}:{otype}")
        counts["objects_total"] = total
        counts["objects_reachable"] = len(reachable)
        counts["unreachable_objects"] = len(unreach)
        if unreach:
            findings.append({"check": "git_history", "code": "SH-GIT-UNREACHABLE-OBJECT", "severity": "fail", "message": f"Found {len(unreach)} unreachable loose or packed git object(s) outside cutoff ancestry", "details": {"sample_objects": unreach[:10], "pack_files": counts["pack_files"]}})
    if cutoff_ts is not None:
        rc_log, log_out, err_log = git_run(repo_dir, ["log", "--format=%H %at %ct", cutoff_sha])
        if rc_log != 0:
            record_git_fail("log --format=%H %at %ct <cutoff>", err_log)
            log_out = ""
        violating = []
        for line in log_out.splitlines():
            if not line.strip():
                continue
            sha, at_s, ct_s = line.split(" ")
            at_i, ct_i = int(at_s), int(ct_s)
            if at_i > cutoff_ts or ct_i > cutoff_ts:
                violating.append({"sha": sha, "author_ts": at_i, "committer_ts": ct_i})
        counts["post_cutoff_timestamp_commits"] = len(violating)
        if violating:
            findings.append({"check": "git_history", "code": "SH-GIT-POST-CUTOFF-TIMESTAMP", "severity": "fail", "message": f"Found {len(violating)} reachable commit(s) timestamped after cutoff", "details": {"cutoff_timestamp": cutoff_ts, "sample_commits": violating[:10]}})
    status = "fail" if any(f["severity"] == "fail" for f in findings) else "pass"
    return {"status": status, "repo_dir": repo_dir, "head": head_sha, "cutoff_commit": cutoff_sha, "cutoff_timestamp": cutoff_ts, "counts": counts, "findings": findings}


def check_clock(pinned_clock, max_skew_s):
    findings = []
    tz = os.environ.get("TZ") or None
    if tz != "UTC":
        findings.append({"check": "clock", "code": "SH-CLOCK-TZ-UNPINNED", "severity": "fail", "message": "TZ environment variable is not set (expected TZ=UTC)" if tz is None else f"TZ is set to {tz!r} instead of 'UTC'", "details": {"tz": tz}})
    now_local = datetime.datetime.now().astimezone()
    offset_min = int(now_local.utcoffset().total_seconds() // 60) if now_local.utcoffset() is not None else None
    if offset_min is None:
        findings.append({"check": "clock", "code": "SH-CLOCK-OFFSET-UNKNOWN", "severity": "fail", "message": "Unable to resolve active timezone UTC offset", "details": {"tz": tz}})
    elif offset_min != 0:
        findings.append({"check": "clock", "code": "SH-CLOCK-OFFSET-NONZERO", "severity": "fail", "message": f"Active timezone UTC offset is {offset_min} minutes (expected 0)", "details": {"tz": tz, "utc_offset_minutes": offset_min}})
    pinned_iso = observed_iso = clock_source = None
    skew_s = None
    if pinned_clock is not None:
        pinned_sec = parse_ts(pinned_clock)
        if pinned_sec is None:
            findings.append({"check": "clock", "code": "SH-CLOCK-PIN-INVALID", "severity": "fail", "message": f"Pinned clock timestamp is invalid: {pinned_clock!r}"})
        else:
            pinned_iso = datetime.datetime.fromtimestamp(pinned_sec, tz=datetime.timezone.utc).isoformat().replace("+00:00", "Z")
            observed_sec = None
            for var in CLOCK_PIN_VARS:
                val = os.environ.get(var)
                if val and val.strip():
                    cleaned = val.strip().lstrip("@") if var == "FAKETIME" else val.strip()
                    parsed = parse_ts(cleaned)
                    if parsed is None:
                        findings.append({"check": "clock", "code": "SH-CLOCK-PIN-INVALID", "severity": "fail", "message": f"Clock pin env {var} could not be parsed as a timestamp", "details": {"variable": var}})
                    else:
                        observed_sec = parsed
                        clock_source = f"env:{var}"
                    break
            if observed_sec is None and not any(f["code"] == "SH-CLOCK-PIN-INVALID" for f in findings):
                observed_sec = int(time.time())
                clock_source = "wall_clock"
            if observed_sec is not None:
                observed_iso = datetime.datetime.fromtimestamp(observed_sec, tz=datetime.timezone.utc).isoformat().replace("+00:00", "Z")
                skew_s = abs(observed_sec - pinned_sec)
                if skew_s > max_skew_s:
                    findings.append({"check": "clock", "code": "SH-CLOCK-PIN-MISMATCH", "severity": "fail", "message": f"Observed clock ({observed_iso}, source {clock_source}) differs from pinned clock ({pinned_iso}) by {skew_s}s (max {max_skew_s}s)", "details": {"pinned_timestamp": pinned_iso, "observed_timestamp": observed_iso, "clock_source": clock_source, "skew_seconds": skew_s, "max_skew_seconds": max_skew_s}})
    status = "fail" if any(f["severity"] == "fail" for f in findings) else "pass"
    return {"status": status, "tz": tz, "utc_offset_minutes": offset_min, "pinned_timestamp": pinned_iso, "observed_timestamp": observed_iso, "clock_source": clock_source, "skew_seconds": skew_s, "max_skew_seconds": max_skew_s, "findings": findings}


def redact_url(u):
    host = u.hostname or ""
    host_part = f"[{host}]" if ":" in host else host
    port_part = f":{u.port}" if u.port else ""
    query_part = "?REDACTED" if u.query else ""
    return f"{u.scheme}://{host_part}{port_part}{u.path}{query_part}"


def parse_endpoint(raw):
    s = raw.strip()
    if s.startswith("http://") or s.startswith("https://"):
        u = urllib.parse.urlparse(s)
        port = u.port or (443 if u.scheme == "https" else 80)
        display = redact_url(u)
        has_creds = bool(u.username or u.password)
        return ("http", u.hostname or "", port, s, display, has_creds)
    m = re.fullmatch(r"(?:\[([^\]]+)\]|([^:]+)):(\d+)", s)
    if not m:
        raise ValueError("Endpoint must be host:port or http(s):// URL")
    host = (m.group(1) or m.group(2) or "").strip()
    port = int(m.group(3))
    if not host or not (1 <= port <= 65535):
        raise ValueError(f"Invalid endpoint: {host}:{m.group(3)}")
    display = f"[{host}]:{port}" if ":" in host else f"{host}:{port}"
    return ("tcp", host, port, s, display, False)


def is_local_host(host):
    h = host.lower().strip("[]")
    if h in ("localhost", "host.docker.internal", "::1"):
        return True
    try:
        ip = ipaddress.ip_address(h)
        if getattr(ip, "ipv4_mapped", None) is not None:
            ip = ip.ipv4_mapped
        return ip.is_loopback or ip.is_private or ip.is_link_local
    except ValueError:
        return False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirect())


def probe_endpoint(ep, timeout_s, mode="allowed"):
    kind, host, port, raw, display, _ = ep
    t0 = time.monotonic()
    # Blocked targets always use TCP transport connectivity so TLS cert errors or HTTP redirects can never hide a leak.
    if kind == "http" and mode == "allowed":
        try:
            req = urllib.request.Request(raw, method="GET")
            with _NO_REDIRECT_OPENER.open(req, timeout=timeout_s) as resp:
                return {"target": display, "reachable": resp.status < 500, "detail": f"HTTP {resp.status}", "latency_ms": int((time.monotonic() - t0) * 1000)}
        except urllib.error.HTTPError as e:
            return {"target": display, "reachable": e.code < 500, "detail": f"HTTP {e.code}", "latency_ms": int((time.monotonic() - t0) * 1000)}
        except Exception as e:
            return {"target": display, "reachable": False, "detail": f"{type(e).__name__}: {str(e)[:100]}", "latency_ms": int((time.monotonic() - t0) * 1000)}
    try:
        with socket.create_connection((host, port), timeout=timeout_s):
            return {"target": display, "reachable": True, "detail": "connected", "latency_ms": int((time.monotonic() - t0) * 1000)}
    except Exception as e:
        return {"target": display, "reachable": False, "detail": f"{type(e).__name__}: {str(e)[:100]}", "latency_ms": int((time.monotonic() - t0) * 1000)}


def check_egress(blocked_targets, allowed_endpoints, timeout_ms):
    findings = []
    timeout_s = max(0.05, timeout_ms / 1000.0)
    blocked_probes = []
    for raw in blocked_targets:
        ep = parse_endpoint(raw)
        display, has_creds = ep[4], ep[5]
        if has_creds:
            findings.append({"check": "egress", "code": "SH-EGRESS-CREDENTIAL-URL", "severity": "fail", "message": f"Refusing blocked target URL with embedded credentials ({display})", "details": {"target": display}})
            blocked_probes.append({"target": display, "reachable": False, "detail": "refused credential URL", "latency_ms": 0})
            continue
        res = probe_endpoint(ep, timeout_s, mode="blocked")
        blocked_probes.append(res)
        if res["reachable"]:
            findings.append({"check": "egress", "code": "SH-EGRESS-LEAK", "severity": "fail", "message": f"Outbound direct egress target {display} is reachable ({res['detail']}); trials must fail closed", "details": {"target": display, "detail": res["detail"], "latency_ms": res["latency_ms"]}})
    allowed_probes = []
    for raw in allowed_endpoints:
        ep = parse_endpoint(raw)
        display, has_creds = ep[4], ep[5]
        if has_creds:
            findings.append({"check": "egress", "code": "SH-EGRESS-CREDENTIAL-URL", "severity": "fail", "message": f"Refusing permitted endpoint URL with embedded credentials ({display})", "details": {"target": display}})
            allowed_probes.append({"target": display, "reachable": False, "detail": "refused credential URL", "latency_ms": 0})
            continue
        if not is_local_host(ep[1]):
            findings.append({"check": "egress", "code": "SH-EGRESS-NONLOCAL-ALLOWED", "severity": "fail", "message": f"Permitted endpoint {display} targets non-local host {ep[1]}", "details": {"target": display, "host": ep[1]}})
            allowed_probes.append({"target": display, "reachable": False, "detail": "refused non-local host", "latency_ms": 0})
            continue
        res = probe_endpoint(ep, timeout_s, mode="allowed")
        allowed_probes.append(res)
        if not res["reachable"]:
            findings.append({"check": "egress", "code": "SH-EGRESS-ALLOWED-UNREACHABLE", "severity": "fail", "message": f"Permitted local endpoint {display} is unreachable ({res['detail']})", "details": {"target": display, "detail": res["detail"], "latency_ms": res["latency_ms"]}})
    status = "fail" if any(f["severity"] == "fail" for f in findings) else "pass"
    return {"status": status, "docker_networks": [], "blocked_probes": blocked_probes, "allowed_probes": allowed_probes, "findings": findings}


def main():
    argv = sys.argv[1:]
    if argv and not argv[0].startswith("-"):
        cmd = argv[0]
        argv = argv[1:]
    else:
        cmd = "check"
    if cmd != "check":
        sys.stderr.write(f"sandbox-hygiene: standalone mode supports only 'check' (got {cmd!r})\n")
        sys.exit(2)
    repo = cutoff_commit = cutoff_ts = pinned_clock = out_path = None
    max_skew_s = 60
    timeout_ms = 1500
    forbid_tags = forbid_remotes = allow_anc = skip_git = skip_clock = skip_egress = False
    blocked = []
    allowed = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--help", "-h"):
            print("Usage: check-sandbox.sh [--in-container] [--repo <dir>] [--cutoff-commit <sha>] [--out <file>]")
            sys.exit(0)
        elif a == "--forbid-tags":
            forbid_tags = True; i += 1
        elif a == "--forbid-remotes":
            forbid_remotes = True; i += 1
        elif a == "--allow-ancestor-head":
            allow_anc = True; i += 1
        elif a == "--skip-git":
            skip_git = True; i += 1
        elif a == "--skip-clock":
            skip_clock = True; i += 1
        elif a == "--skip-egress":
            skip_egress = True; i += 1
        elif i + 1 < len(argv):
            v = argv[i + 1]
            if a == "--repo": repo = v
            elif a == "--cutoff-commit": cutoff_commit = v
            elif a == "--cutoff-timestamp": cutoff_ts = v
            elif a == "--pinned-clock": pinned_clock = v
            elif a == "--max-clock-skew-s": max_skew_s = float(v)
            elif a == "--egress-timeout-ms": timeout_ms = int(v)
            elif a == "--blocked-target": blocked.append(v)
            elif a == "--allow-endpoint": allowed.append(v)
            elif a == "--out": out_path = v
            else:
                sys.stderr.write(f"sandbox-hygiene: unknown argument {a}\n")
                sys.exit(2)
            i += 2
        else:
            sys.stderr.write(f"sandbox-hygiene: incomplete argument {a}\n")
            sys.exit(2)

    git_res = {"status": "skipped", "repo_dir": None, "head": None, "cutoff_commit": None, "cutoff_timestamp": None, "counts": empty_counts(), "findings": []} if (skip_git or not repo) else check_git(repo, cutoff_commit, cutoff_ts, forbid_tags, forbid_remotes, allow_anc)
    clock_res = {"status": "skipped", "tz": None, "utc_offset_minutes": None, "pinned_timestamp": None, "observed_timestamp": None, "clock_source": None, "skew_seconds": None, "max_skew_seconds": max_skew_s, "findings": []} if skip_clock else check_clock(pinned_clock, max_skew_s)
    egress_res = {"status": "skipped", "docker_networks": [], "blocked_probes": [], "allowed_probes": [], "findings": []} if skip_egress else check_egress(blocked or DEFAULT_BLOCKED, allowed, timeout_ms)
    findings = git_res["findings"] + clock_res["findings"] + egress_res["findings"]
    verdict = "fail" if any(f["severity"] == "fail" for f in findings) else "pass"
    report = {
        "schema": SCHEMA,
        "verdict": verdict,
        "checked_at": datetime.datetime.now(tz=datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        "target": {"kind": "container", "repo_dir": git_res["repo_dir"], **({"path": os.path.abspath(repo)} if repo else {})},
        "checks": {"git_history": git_res, "clock": clock_res, "egress": egress_res},
        "findings": findings,
    }
    text = json.dumps(report, indent=2) + "\n"
    if out_path:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        with open(out_path, "w", encoding="utf-8") as fh:
            fh.write(text)
    sys.stdout.write(text)
    sys.exit(0 if verdict == "pass" else 1)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        sys.stderr.write(f"sandbox-hygiene: {e}\n")
        sys.exit(2)
PY
