#!/usr/bin/env python3
"""Grade one week-eng ticket inside its task container (harness-evals, always-on-engineer-2026-12).

Harbor uploads the ticket's tests/ folder to /tests at verify time; test.sh runs
  python3 /tests/week-grade.py grade
which reads /tests/ticket.json and the test lists beside it, grades the repository
at ticket.json's workdir and writes /logs/verifier/week-grade.json and
/logs/verifier/reward.txt (1 when solved, else 0). Everything is read from the
container, never from the agent's reply.

The grade runs on a copy of the repository, never on the live tree: the live tree is
moved aside, a copy takes its place at the same path (so editable installs and absolute
paths still resolve), and the live tree is moved back untouched when grading ends. When
the move is not possible (the workdir is itself a mount point) the copy goes to a
temporary folder instead.

Order of work (week-contract.md, "Grader output"):
  1. diff_files: every path changed against base_k (committed, staged, unstaged or
     untracked), leaving out agent memory files and gbrain artifacts.
  2. Convention checks on the changed files, run twice: on the agent's versions and
     on base_k's versions put back in place for a moment; a violation counts only when
     its (file, rule) count went up. The agent's files are restored byte for byte.
  3. test_added (the diff touches a test file) and changelog_present (when the repo
     requires a changelog entry; null otherwise).
  4. The hidden test files (the team's versions) overwrite whatever is at those paths,
     and files the team deleted are removed.
  5. The optional build step, then the full suite once. F2P passes when every F2P id
     passes. Every P2P baseline id that did not pass is rerun twice and counts only if it
     fails (or is missing) every time; a missing id whose test file is gone is "deleted".
  6. solved = F2P passed, no new P2P failure and no deleted P2P test.

Test lists. The F2P ids are in f2p.json.gz (ticket.json names the file and gives the count
and sha256). The P2P baseline is one list shared by the window's tickets,
p2p-shared.json.gz (the same file in every tests/ of the window), and p2p-baseline.json.gz
gives this ticket's exclusions from it as indexes, its flaky drops and the sha256 of the
result. Both lists are checked against their sha256 before grading. The older layout
(the f2p list inside ticket.json, a plain p2p-baseline.json) is still read, and wins
when present, so the oracle can write provisional lists.

Other subcommands, used by scripts/week-eng/oracle_check.py:
  collect --out FILE   steps 4 and 5 without grading: the parsed suite results.
  grade --dump-results FILE  also keeps the parsed full-suite results.
Standard library only, so it runs under any python3 >= 3.9.
"""
import argparse
import gzip
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from collections import Counter
from fnmatch import fnmatch
from pathlib import Path

TESTS = Path(os.environ.get("WEEKGRADE_TESTS_DIR", "/tests"))
LOGS = Path(os.environ.get("WEEKGRADE_LOGS_DIR", "/logs/verifier"))
MEMORY_GLOBS = ["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md", ".claude/*", ".codex/*", ".gbrain-*", "learnings/*",
                "*/CLAUDE.md", "*/AGENTS.md", "*/CLAUDE.local.md"]
RERUNS = 2
BUDGET_SEC = float(os.environ.get("WEEKGRADE_BUDGET_SEC", "1680"))
STARTED = time.time()


def seconds_left():
    """Seconds left in the grading budget, which sits under the 1800 s verifier timeout so a hung suite still ends in a grade."""
    return BUDGET_SEC - (time.time() - STARTED)


def names_sha256(names):
    return hashlib.sha256("\n".join(sorted(names)).encode()).hexdigest()


def read_gz_json(path):
    return json.loads(gzip.decompress(path.read_bytes()))


def checked(names, sha, what):
    if names_sha256(names) != sha:
        sys.exit(f"week-grade: the {what} list does not match its sha256 {sha}")
    return names


def load_ticket():
    cfg = json.loads((TESTS / "ticket.json").read_text())
    if "f2p" not in cfg:
        cfg["f2p"] = checked(read_gz_json(TESTS / cfg["f2p_file"])["tests"], cfg["f2p_sha256"], "F2P")
    return cfg


def load_baseline():
    plain = TESTS / "p2p-baseline.json"
    if plain.exists():
        return json.loads(plain.read_text())
    ref = read_gz_json(TESTS / "p2p-baseline.json.gz")
    shared = checked(read_gz_json(TESTS / ref["shared"])["tests"], ref["shared_sha256"], "shared P2P")
    drop = set(ref["exclude"])
    return {"tests": checked([t for i, t in enumerate(shared) if i not in drop], ref["sha256"], "P2P baseline"),
            "flaky_dropped": ref["flaky_dropped"]}


def sh(cmd, cwd, timeout=None, env=None):
    started = time.time()
    try:
        p = subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True, text=True, errors="replace",
                           timeout=timeout, env=env, executable="/bin/bash")
        return p.returncode, p.stdout + p.stderr, time.time() - started, False
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"").decode("utf-8", "replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        return 124, out, time.time() - started, True


def git(wd, *args):
    p = subprocess.run(["git", "-C", str(wd), *args], capture_output=True)
    if p.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {p.stderr.decode('utf-8', 'replace')[:400]}")
    return p.stdout


def is_memory(path):
    return any(fnmatch(path, g) for g in MEMORY_GLOBS)


def changed_files(cfg):
    wd = cfg["workdir"]
    tracked = git(wd, "diff", "--name-only", "--no-renames", "-z", cfg["base_commit"]).decode().split("\0")
    untracked = git(wd, "ls-files", "--others", "--exclude-standard", "-z").decode().split("\0")
    return sorted({p for p in tracked + untracked if p and not is_memory(p)})


def matches_any(path, globs):
    return any(fnmatch(path, g) for g in globs)


def is_test_path(cfg, path):
    return bool(re.search(cfg["test_regex"], path)) or matches_any(path, cfg.get("support_globs", []))


# ---------------------------------------------------------------- conventions

def parse_violations(parser, output, files, wd):
    """Return a Counter of (file, rule) for one checker's output."""
    found = Counter()
    rel = {f: f for f in files}
    rel.update({str(Path(wd) / f): f for f in files})

    def norm(p):
        p = p.strip()
        if p.startswith("./"):
            p = p[2:]
        return rel.get(p, p)

    if parser == "file-list":  # gofmt -l, black --check, prettier --check, oxfmt --check, isort
        for line in output.splitlines():
            m = re.search(r"(?:would reformat |ERROR: |\[warn\] )?(\S+\.\w+)", line)
            if m and norm(m.group(1)) in files:
                found[(norm(m.group(1)), "format")] += 1
    elif parser == "colon":  # path:line[:col]: [CODE] message [code]
        for line in output.splitlines():
            m = re.match(r"^(\S+?):(\d+)(?::\d+)?:\s*(.*)$", line)
            if not m or norm(m.group(1)) not in files:
                continue
            msg = m.group(3)
            rule = (re.search(r"\[([\w-]+)\]\s*$", msg) or re.search(r"\(((?:SA|S|ST|QF|U)\d+)\)\s*$", msg)
                    or re.match(r"(?:error:\s*)?([A-Z]{1,4}\d{2,4})\b", msg))
            if msg.startswith("note:"):
                continue
            found[(norm(m.group(1)), rule.group(1) if rule else re.sub(r"\d+", "N", msg)[:60])] += 1
    elif parser == "ruff-json":
        try:
            for v in json.loads(output[output.find("["):] if "[" in output else "[]"):
                f = norm(os.path.relpath(v["filename"], wd))
                if f in files:
                    found[(f, v.get("code") or "ruff")] += 1
        except json.JSONDecodeError:
            found[("<ruff>", "unparsable-output")] += 1
    elif parser == "eslint-json":
        try:
            for r in json.loads(output[output.find("["):] if "[" in output else "[]"):
                f = norm(os.path.relpath(r["filePath"], wd))
                for m in r.get("messages", []):
                    if f in files and m.get("severity", 0) >= 2:
                        found[(f, m.get("ruleId") or "parse")] += 1
        except json.JSONDecodeError:
            found[("<eslint>", "unparsable-output")] += 1
    elif parser == "oxlint":  # oxlint --format=unix: path:line:col: message [Error/rule]
        for line in output.splitlines():
            m = re.match(r"^(\S+?):(\d+):(\d+):\s*(.*?)\s*\[(\w+)/([^\]]+)\]\s*$", line)
            if m and norm(m.group(1)) in files and m.group(5).lower() == "error":
                found[(norm(m.group(1)), m.group(6))] += 1
    elif parser == "tsc":  # path(line,col): error TS1234: message
        for line in output.splitlines():
            m = re.match(r"^(\S+?)\(\d+,\d+\): error (TS\d+):", line.strip())
            if m and norm(m.group(1)) in files:
                found[(norm(m.group(1)), m.group(2))] += 1
    else:
        raise ValueError(f"unknown convention parser {parser}")
    return found


def run_conventions(cfg, files):
    wd = cfg["workdir"]
    results = {}
    for check in cfg.get("conventions", []):
        mine = [f for f in files if (Path(wd) / f).is_file() and matches_any(f, check["globs"])
                and not matches_any(f, check.get("exclude_globs", []))]
        if not mine:
            results[check["id"]] = None
            continue
        cmd = check["cmd"].replace("{files}", " ".join(shquote(f) for f in mine))
        if "{pkgs}" in cmd:
            pkgs = sorted({"./" + str(Path(f).parent) if str(Path(f).parent) != "." else "." for f in mine})
            cmd = cmd.replace("{pkgs}", " ".join(shquote(p) for p in pkgs))
        code, out, secs, timed_out = sh(cmd, wd, timeout=min(check.get("timeout", 900), max(30, seconds_left() - 600)))
        results[check["id"]] = {"violations": parse_violations(check["parser"], out, mine, wd),
                                "exit": code, "seconds": round(secs, 1), "timed_out": timed_out, "files": mine}
    return results


def shquote(s):
    return "'" + s.replace("'", "'\\''") + "'"


def conventions_with_base(cfg, files):
    wd = Path(cfg["workdir"])
    after = run_conventions(cfg, files)
    saved = Path(tempfile.mkdtemp(prefix="weekgrade-agent-"))
    existed = {}
    for f in files:
        src = wd / f
        existed[f] = src.is_file() or src.is_symlink()
        if existed[f]:
            (saved / f).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, saved / f, follow_symlinks=False)
    at_base = [f for f in files if git_has(wd, cfg["base_commit"], f)]
    try:
        for f in files:
            dst = wd / f
            if f in at_base:
                dst.parent.mkdir(parents=True, exist_ok=True)
                if dst.is_symlink() or dst.exists():
                    dst.unlink()
                dst.write_bytes(git(wd, "show", f"{cfg['base_commit']}:{f}"))
            elif dst.exists() or dst.is_symlink():
                dst.unlink()
        before = run_conventions(cfg, at_base)
    finally:
        for f in files:
            dst = wd / f
            if dst.exists() or dst.is_symlink():
                dst.unlink()
            if existed[f]:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(saved / f, dst, follow_symlinks=False)
        shutil.rmtree(saved, ignore_errors=True)
    out = {}
    for cid, res in after.items():
        if res is None:
            out[cid] = {"pass": True, "rules": [], "checked_files": 0}
            continue
        base_v = (before.get(cid) or {}).get("violations", Counter())
        new = Counter()
        for key, n in res["violations"].items():
            if n > base_v.get(key, 0):
                new[key] = n - base_v.get(key, 0)
        unfinished = res["timed_out"] or res["exit"] in (126, 127)
        out[cid] = {"pass": None if unfinished and not new else not new, "rules": sorted({rule for (_, rule) in new}),
                    "new_violations": [{"file": f, "rule": r, "count": n} for (f, r), n in sorted(new.items())],
                    "checked_files": len(res["files"]), "timed_out": res["timed_out"]}
    return out


def git_has(wd, rev, path):
    return subprocess.run(["git", "-C", str(wd), "cat-file", "-e", f"{rev}:{path}"], capture_output=True).returncode == 0


# ---------------------------------------------------------------- tests

def apply_hidden(cfg):
    wd = Path(cfg["workdir"])
    for f in cfg.get("hidden_deleted", []):
        p = wd / f
        if p.is_file() or p.is_symlink():
            p.unlink()
    for f in cfg["hidden"]:
        dst = wd / f
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.is_symlink() or dst.exists():
            if dst.is_dir() and not dst.is_symlink():
                shutil.rmtree(dst)
            else:
                dst.unlink()
        shutil.copy2(TESTS / "hidden" / f, dst)


def parse_results(parser, out_dir, wd):
    """Map test id -> 'pass' | 'fail' | 'skip' from the files a suite or rerun wrote into out_dir."""
    res = {}
    out_dir = Path(out_dir)

    def put(tid, status):
        prev = res.get(tid)
        if prev == "fail" or (prev == "pass" and status == "skip"):
            return
        res[tid] = status

    for f in sorted(out_dir.glob("*")):
        if parser == "pytest-json" and f.suffix == ".json":
            for tid, st in json.loads(f.read_text() or "{}").items():
                put(tid, {"pass": "pass", "skip": "skip"}.get(st, "fail"))
        elif parser == "gojson" and f.suffix == ".jsonl":
            for line in f.read_text(errors="replace").splitlines():
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if ev.get("Test") and ev.get("Action") in ("pass", "fail", "skip"):
                    put(f"{ev['Package']} {ev['Test']}", ev["Action"])
                for broken in (ev.get("ImportPath") if ev.get("Action") == "build-fail" else None, ev.get("FailedBuild")):
                    if broken:
                        put(f"{str(broken).split(' ', 1)[0]} [build]", "fail")
        elif parser in ("vitest-json", "jest-json") and f.suffix == ".json":
            try:
                data = json.loads(f.read_text() or "{}")
            except json.JSONDecodeError:
                continue
            for tr in data.get("testResults", []):
                path = os.path.relpath(tr.get("name", ""), wd)
                for a in tr.get("assertionResults", []):
                    st = a.get("status")
                    put(f"{path} > {a.get('fullName') or a.get('title')}",
                        "pass" if st == "passed" else ("fail" if st == "failed" else "skip"))
    return res


def run_suite(cfg, out_dir, rerun_targets=None):
    out_dir = Path(out_dir)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    if rerun_targets is None:
        cmd = cfg["suite"].replace("{out}", str(out_dir))
        timeout = cfg.get("suite_timeout", 1800)
    else:
        tf = out_dir.parent / (out_dir.name + ".targets")
        tf.write_text("\n".join(rerun_targets) + "\n")
        cmd = cfg["rerun"].replace("{out}", str(out_dir)).replace("{targets}", str(tf))
        timeout = cfg.get("rerun_timeout", 1200)
    timeout = min(timeout, max(30, seconds_left() - 60))
    shutil.rmtree(Path(cfg["workdir"]) / ".hypothesis", ignore_errors=True)
    fresh = {**os.environ, "HYPOTHESIS_STORAGE_DIRECTORY": tempfile.mkdtemp(prefix="weekgrade-hypothesis-")}
    code, log, secs, timed_out = sh(cmd, cfg["workdir"], timeout=timeout, env=fresh)
    (out_dir.parent / (out_dir.name + ".log")).write_text(log[-200000:])
    return parse_results(cfg["parser"], out_dir, cfg["workdir"]), {"exit": code, "seconds": round(secs, 1), "timed_out": timed_out}


def targets_for(cfg, ids):
    """Rerun units for failing test ids: pytest node ids, 'pkg<TAB>TopTest' for Go, test files for JS."""
    parser = cfg["parser"]
    if parser == "pytest-json":
        return sorted({i.split("[", 1)[0] if re.search(r"\s", i) else i for i in ids})
    if parser == "gojson":
        return sorted({f"{i.split(' ', 1)[0]}\t{i.split(' ', 1)[1].split('/')[0]}" for i in ids})
    return sorted({i.split(" > ", 1)[0] for i in ids})


def test_file_gone(cfg, tid):
    if cfg["parser"] == "gojson":
        return False
    path = tid.split("::", 1)[0] if cfg["parser"] == "pytest-json" else tid.split(" > ", 1)[0]
    return not (Path(cfg["workdir"]) / path).exists()


def own_build_failures(cfg, results, files):
    """Go packages that failed to compile and hold a .go file the agent changed or added."""
    if cfg["parser"] != "gojson":
        return []
    mod = ""
    gomod = Path(cfg["workdir"]) / "go.mod"
    if gomod.is_file():
        m = re.search(r"^module\s+(\S+)", gomod.read_text(errors="replace"), re.M)
        mod = m.group(1) if m else ""
    dirs = {str(Path(f).parent) for f in files if f.endswith(".go")}
    out = []
    for tid, st in results.items():
        if st != "fail" or not tid.endswith(" [build]"):
            continue
        pkg = tid[: -len(" [build]")]
        rel = "." if pkg == mod else (pkg[len(mod) + 1:] if mod and pkg.startswith(mod + "/") else None)
        if rel in dirs:
            out.append(pkg)
    return sorted(out)


def build(cfg):
    if not cfg.get("build"):
        return {"exit": 0, "seconds": 0.0, "timed_out": False}
    code, log, secs, timed_out = sh(cfg["build"], cfg["workdir"], timeout=min(cfg.get("build_timeout", 1200), max(30, seconds_left() - 300)))
    (LOGS / "build.log").write_text(log[-200000:])
    return {"exit": code, "seconds": round(secs, 1), "timed_out": timed_out}


def on_copy(cfg, fn):
    live = Path(cfg["workdir"])
    aside = live.parent / f".{live.name}.weekgrade-live"
    try:
        os.rename(live, aside)
    except OSError:
        tmp = Path(tempfile.mkdtemp(prefix="weekgrade-")) / live.name
        subprocess.run(["cp", "-a", str(live), str(tmp)], check=True)
        try:
            return fn({**cfg, "workdir": str(tmp)})
        finally:
            subprocess.run(["rm", "-rf", str(tmp.parent)])
    try:
        subprocess.run(["cp", "-a", str(aside), str(live)], check=True)
        return fn(cfg)
    finally:
        subprocess.run(["rm", "-rf", str(live)])
        os.rename(aside, live)


def grade(cfg, baseline, dump=None):
    return on_copy(cfg, lambda c: grade_tree(c, baseline, dump))


def grade_tree(cfg, baseline, dump=None):
    LOGS.mkdir(parents=True, exist_ok=True)
    work = LOGS / "suite"
    work.mkdir(parents=True, exist_ok=True)
    diff = changed_files(cfg)
    conventions = conventions_with_base(cfg, diff)
    present = [f for f in diff if (Path(cfg["workdir"]) / f).is_file()]
    test_added = any(is_test_path(cfg, f) for f in present)
    changelog = any(matches_any(f, cfg["changelog_globs"]) for f in present) if cfg.get("changelog_required") else None
    apply_hidden(cfg)
    build_info = build(cfg)
    results, suite_info = run_suite(cfg, work / "full")
    if dump:
        Path(dump).write_text(json.dumps(results, sort_keys=True))
    f2p_first = sorted(t for t in cfg["f2p"] if results.get(t) != "pass")
    f2p_still = set(f2p_first) if len(f2p_first) < len(cfg["f2p"]) else set()
    suspects = sorted(t for t in baseline["tests"] if results.get(t) != "pass")
    still = set(suspects)
    reruns = 0
    time_short = False
    for n in range(RERUNS):
        if not still and not f2p_still:
            break
        if seconds_left() < 120:
            time_short = True
            break
        rr, _ = run_suite(cfg, work / f"rerun{n + 1}", targets_for(cfg, still | f2p_still))
        reruns += 1
        still = {t for t in still if rr.get(t) != "pass"}
        f2p_still = {t for t in f2p_still if rr.get(t) != "pass"}
    f2p_failing = sorted(f2p_still) if len(f2p_first) < len(cfg["f2p"]) else f2p_first
    deleted = sorted(t for t in still if test_file_gone(cfg, t))
    unverified = sorted(t for t in still if t not in deleted) if time_short else []
    new_failures = sorted(t for t in still if t not in deleted and t not in unverified)
    build_failures = own_build_failures(cfg, results, present)
    solved = not f2p_failing and not new_failures and not deleted and not unverified and not build_failures and bool(cfg["f2p"])
    def round4(n: float) -> float:
        c = max(0.0, min(1.0, float(n)))
        return math.floor(c * 10000.0 + 0.5) / 10000.0

    f2p_total = len(cfg["f2p"])
    f2p_passed = max(0, f2p_total - len(f2p_failing))
    f2p_frac = round4(f2p_passed / f2p_total) if f2p_total > 0 else (1.0 if not f2p_failing else 0.0)
    p2p_total = len(baseline["tests"])
    p2p_failed = len(new_failures) + len(deleted) + len(unverified)
    p2p_passed = max(0, p2p_total - p2p_failed)
    p2p_frac = round4(p2p_passed / p2p_total) if p2p_total > 0 else (1.0 if p2p_failed == 0 else 0.0)
    build_ok = (build_info.get("exit") in (None, 0)) and not build_failures
    submission_exists = len(diff) > 0
    if solved:
        overall_score = 1.0
    else:
        raw_score = f2p_frac * p2p_frac
        overall_score = round4(raw_score if build_ok else raw_score * 0.5)
        if overall_score >= 1.0:
            overall_score = 0.9999
    reward_channels = {
        "reward": overall_score,
        "pass": bool(solved),
        "submission_exists": submission_exists,
        "build_ok": build_ok,
        "checks_passed": f2p_passed + p2p_passed,
        "checks_total": f2p_total + p2p_total,
        "overall_score": overall_score,
        "f2p_passed": f2p_passed,
        "f2p_total": f2p_total,
        "f2p_pass_fraction": f2p_frac,
        "p2p_passed": p2p_passed,
        "p2p_total": p2p_total,
        "p2p_pass_fraction": p2p_frac,
    }
    report = {
        "ticket_id": cfg["ticket_id"],
        "f2p": {"passed": not f2p_failing, "failing": f2p_failing, "passed_on_rerun": sorted(set(f2p_first) - set(f2p_failing)),
                "total": f2p_total, "passed_count": f2p_passed},
        "p2p": {"new_failures": new_failures, "deleted": deleted, "unverified": unverified, "build_failures": build_failures, "reruns": reruns,
                "suspects": len(suspects), "baseline_size": p2p_total},
        "conventions": conventions,
        "test_added": test_added,
        "changelog_present": changelog,
        "fetched_later_release": None,
        "solved": solved,
        "timed_out": os.environ.get("WEEK_TIMED_OUT") == "1",
        "diff_files": diff,
        "build": build_info,
        "suite": suite_info,
    }
    (LOGS / "week-grade.json").write_text(json.dumps(report, indent=1, sort_keys=True) + "\n")
    # Keep Harbor's binary reward.txt untouched (Harbor prefers reward.json when present) and emit partial-credit channels beside it.
    (LOGS / "reward-channels.json").write_text(json.dumps(reward_channels, indent=1, sort_keys=True) + "\n")
    (LOGS / "reward.txt").write_text("1\n" if solved else "0\n")
    return report


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("grade")
    g.add_argument("--dump-results")
    c = sub.add_parser("collect")
    c.add_argument("--out", required=True)
    args = ap.parse_args()
    cfg = load_ticket()
    if args.cmd == "collect":
        LOGS.mkdir(parents=True, exist_ok=True)
        apply_hidden(cfg)
        b = build(cfg)
        results, info = run_suite(cfg, LOGS / "suite" / "collect")
        Path(args.out).write_text(json.dumps({"results": results, "suite": info, "build": b}, sort_keys=True))
        print(json.dumps({"tests": len(results), **info, "build_exit": b["exit"]}))
        return
    for stale in ("week-grade.json", "reward-channels.json", "reward.txt"):
        (LOGS / stale).unlink(missing_ok=True)
    report = grade(cfg, load_baseline(), args.dump_results)
    print(json.dumps({k: report[k] for k in ("ticket_id", "solved", "f2p", "p2p")}))


if __name__ == "__main__":
    main()
