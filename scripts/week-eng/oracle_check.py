#!/usr/bin/env python3
"""Oracle check for one week-eng window, run on a Ubicloud VM by oracle-check.sh.

For every candidate ticket of tasks/week-eng/<window>/window.json, in merge order,
until 12 pass (window tickets first, then the replacement pool):

  1. Reset the persistent /work/<repo> to base_k from B_k exactly as the week
     sequencer will (week-contract.md, "Repo history per ticket"): fetch the bundle,
     reset --hard, clean -fdx, drop every ref but the default branch, expire the
     reflog, set origin to the public URL.
  2. Start a fresh container from the window image with --network none, /work bind
     mounted, a copy of the ticket's tests/ at /tests, and run the offline install.
  3. Collect the full suite twice at base_k with the hidden tests in place, and twice
     with the team's non-test change applied (the "fix").
  4. From those four runs write provisional f2p and p2p lists, then grade two agents
     with the real grader (test.sh): one that did nothing and one that made the
     team's change. Each graded run also dumps its suite results.
  5. Final lists from all six runs: F2P = passes in all three fix runs and passes in
     none of the base runs; P2P = passes in all six; a test that changed result within
     the base runs or within the fix runs is flaky and leaves both lists.
  6. Verdict "pass" needs: install worked offline, a non-empty F2P list, the
     do-nothing agent not solved, the fix agent solved (by the live grader, or by the
     final lists when the live run hit a flake the final lists drop). Otherwise the
     ticket is replaced by the next pool candidate and the reason is recorded.

Writes <out>/<window>/oracle-check.json (also copied to tasks/week-eng/<window>/ by
the controller), per-ticket logs and suite results under <out>/<window>/t<k>/.
"""
import argparse
import gzip
import json
import os
import re
import shlex
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

WINDOW_SIZE = 12
RUNS = 2


def run(cmd, timeout=None, check=False, **kw):
    p = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=timeout, **kw)
    if check and p.returncode != 0:
        raise RuntimeError(f"{' '.join(map(str, cmd))[:300]} -> {p.returncode}: {p.stderr[-800:]}")
    return p


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def reset_from_bundle(repo, bundle, base, branch, url):
    repo.mkdir(parents=True, exist_ok=True)
    if not (repo / ".git").exists():
        run(["git", "init", "-q", "-b", branch, str(repo)], check=True)
    g = lambda *a, **kw: run(["git", "-C", str(repo), *a], **kw)
    g("fetch", "-q", "--no-tags", str(bundle), f"+refs/heads/{branch}:refs/heads/{branch}-incoming", check=True)
    g("checkout", "-q", "-f", "--detach", base, check=True)
    g("update-ref", f"refs/heads/{branch}", base, check=True)
    g("checkout", "-q", "-f", branch, check=True)
    g("reset", "-q", "--hard", base, check=True)
    g("clean", "-q", "-fdx", check=True)
    for ref in g("for-each-ref", "--format=%(refname)").stdout.split():
        if ref != f"refs/heads/{branch}":
            g("update-ref", "-d", ref)
    for f in ("FETCH_HEAD", "ORIG_HEAD"):
        (repo / ".git" / f).unlink(missing_ok=True)
    g("stash", "clear")
    g("reflog", "expire", "--expire=now", "--all")
    if g("remote").stdout.split():
        g("remote", "set-url", "origin", url)
    else:
        g("remote", "add", "origin", url)
    head = g("rev-parse", "HEAD").stdout.strip()
    assert head == base, f"reset landed on {head}, wanted {base}"
    later = g("rev-list", "--all", "--count", f"^{base}").stdout.strip()
    assert later == "0", f"{later} commits past base_k remain"


class Container:
    def __init__(self, image, name, work, tests, logs):
        self.name = name
        run(["docker", "rm", "-f", name])
        run(["docker", "run", "-d", "--name", name, "--network", "none", "--cpus", os.environ.get("ORACLE_CPUS", "8"),
             "-v", f"{work}:/work", "-v", f"{tests}:/tests", "-v", f"{logs}:/logs", image, "sleep", "infinity"], check=True)

    def sh(self, cmd, workdir, timeout=3600):
        started = time.time()
        p = run(["docker", "exec", "-w", workdir, self.name, "bash", "-c", cmd], timeout=timeout)
        return p.returncode, p.stdout + p.stderr, round(time.time() - started, 1)

    def close(self):
        run(["docker", "rm", "-f", self.name])


def statuses(dumps):
    ids = set()
    for d in dumps:
        ids |= set(d)
    return {t: [d.get(t, "missing") for d in dumps] for t in ids}


def lists(base_dumps, fix_dumps):
    b, f = statuses(base_dumps), statuses(fix_dumps)
    ids = set(b) | set(f)
    f2p, p2p, flaky = [], [], []
    for t in sorted(ids):
        bs = b.get(t, ["missing"] * len(base_dumps))
        fs = f.get(t, ["missing"] * len(fix_dumps))
        if all(s == "pass" for s in fs) and all(s == "pass" for s in bs):
            p2p.append(t)
        elif all(s == "pass" for s in fs) and not any(s == "pass" for s in bs):
            f2p.append(t)
        elif len(set(bs)) > 1 or len(set(fs)) > 1:
            if "pass" in bs + fs:
                flaky.append(t)
    return f2p, p2p, flaky


def check_ticket(rec, manifest, args, wdir, repo, image):
    tid, k = rec["ticket_id"], rec["k"]
    tdir = wdir / f"t{k:02d}"
    shutil.rmtree(tdir, ignore_errors=True)
    tests = tdir / "tests"
    shutil.copytree(Path(args.tasks) / manifest["window"] / f"t{k:02d}" / "tests", tests)
    logs = tdir / "logs"
    logs.mkdir(parents=True)
    os.chmod(logs, 0o777)
    result = {"ticket_id": tid, "merge_commit": rec["merge_commit"], "base_commit": rec["base_commit"], "pool": rec["pool"]}
    bundle = Path(args.cache) / manifest["window"] / "bundles" / f"{rec['base_commit']}.bundle"
    patch = Path(args.cache) / manifest["window"] / "fix" / f"{rec['merge_commit']}.patch"
    workdir = manifest["workdir"]
    t0 = time.time()
    reset_from_bundle(repo, bundle, rec["base_commit"], manifest["default_branch"], manifest["url"])
    result["reset_seconds"] = round(time.time() - t0, 1)
    c = Container(image, f"oracle-{manifest['window']}-{os.getpid()}", repo.parent, tests, logs)
    try:
        code, out, secs = c.sh(manifest["install_cmd"], workdir, timeout=1800)
        result["install"] = {"exit": code, "seconds": secs}
        (tdir / "install.log").write_text(out[-100000:])
        if code != 0:
            return {**result, "verdict": "fail", "reason": f"offline install failed (exit {code})"}

        def clean():
            c.sh(f"git reset -q --hard {rec['base_commit']} && git clean -q -fd", workdir)

        def apply_fix():
            if patch.stat().st_size:
                shutil.copy2(patch, tests / "fix.patch")
                code, out, _ = c.sh("git apply --binary /tests/fix.patch", workdir)
                if code != 0:
                    raise RuntimeError(f"fix patch did not apply: {out[-500:]}")

        def collect(label):
            code, out, secs = c.sh(f"python3 /tests/week-grade.py collect --out /logs/{label}.json", workdir, timeout=3600)
            data = json.loads((logs / f"{label}.json").read_text()) if (logs / f"{label}.json").exists() else {"results": {}, "suite": {}}
            data["wall"] = secs
            log(f"  {tid} {label}: {len(data['results'])} tests, suite {data['suite'].get('seconds')}s, build {data.get('build', {}).get('exit')}")
            clean()
            return data

        base_runs = [collect(f"base{i + 1}") for i in range(RUNS)]
        fix_runs = []
        for i in range(RUNS):
            apply_fix()
            fix_runs.append(collect(f"fix{i + 1}"))
        if not any(r["results"] for r in base_runs + fix_runs):
            return {**result, "verdict": "fail", "reason": "the suite reported no tests"}
        f2p, p2p, flaky = lists([r["results"] for r in base_runs], [r["results"] for r in fix_runs])
        cfg = json.loads((tests / "ticket.json").read_text())
        cfg["f2p"] = f2p
        (tests / "ticket.json").write_text(json.dumps(cfg, indent=1, sort_keys=True))
        (tests / "p2p-baseline.json").write_text(json.dumps({"tests": p2p, "flaky_dropped": flaky}))

        def graded(label, fix):
            if fix:
                apply_fix()
            code, out, secs = c.sh(f"python3 /tests/week-grade.py grade --dump-results /logs/{label}.results.json > /logs/{label}.stdout 2>&1; "
                                   f"cp /logs/verifier/week-grade.json /logs/{label}.week-grade.json; rm -rf /logs/verifier", workdir, timeout=5400)
            rep = json.loads((logs / f"{label}.week-grade.json").read_text())
            dump = json.loads((logs / f"{label}.results.json").read_text())
            log(f"  {tid} {label}: solved={rep['solved']} f2p_failing={len(rep['f2p']['failing'])} new_failures={len(rep['p2p']['new_failures'])} ({secs}s)")
            clean()
            return rep, dump, secs

        noop, noop_dump, noop_secs = graded("noop", False)
        fixg, fix_dump, fix_secs = graded("fixgrade", True)
        f2p, p2p, flaky = lists([r["results"] for r in base_runs] + [noop_dump], [r["results"] for r in fix_runs] + [fix_dump])
        suite_secs = [r["suite"].get("seconds") for r in base_runs + fix_runs if r["suite"].get("seconds") is not None]
        result.update({
            "f2p": f2p, "p2p": p2p, "flaky": flaky, "f2p_count": len(f2p), "p2p_count": len(p2p), "flaky_count": len(flaky),
            "f2p_missing_at_base": sum(1 for t in f2p if all(t not in d for d in [r["results"] for r in base_runs] + [noop_dump])),
            "suite_seconds": {"median": statistics.median(suite_secs), "max": max(suite_secs)} if suite_secs else None,
            "build_seconds": [r.get("build", {}).get("seconds") for r in base_runs + fix_runs],
            "grade_seconds": {"noop": noop_secs, "fix": fix_secs},
            "noop_grade": {k: noop[k] for k in ("solved", "f2p", "p2p", "test_added", "changelog_present")},
            "fix_grade": {k: fixg[k] for k in ("solved", "f2p", "p2p", "conventions", "test_added", "changelog_present", "diff_files")},
        })
        fix_new = set(fixg["p2p"]["new_failures"]) | set(fixg["p2p"]["deleted"]) | set(fixg["f2p"]["failing"])
        fix_ok = fixg["solved"] or (f2p and not (fix_new & (set(f2p) | set(p2p))))
        if not f2p:
            return {**result, "verdict": "fail", "reason": "no fail-to-pass test: the hidden tests pass at base_k or never pass with the fix"}
        if noop["solved"]:
            return {**result, "verdict": "fail", "reason": "an agent that changes nothing is graded solved"}
        if not fix_ok:
            return {**result, "verdict": "fail", "reason": f"the team's own change is not graded solved: {sorted(fix_new)[:5]}"}
        result["live_fix_solved"] = fixg["solved"]
        return {**result, "verdict": "pass", "reason": "ok" if fixg["solved"] else "ok after the final lists dropped a flaky test"}
    finally:
        c.close()


PROBE_TIMEOUT = 900
PROBE_TARGETS = 500


def probe_cmd(cfg, tests, repo):
    """Command that runs the hidden tests at base_k and prints every compile, import and runtime error."""
    hidden, f2p, parser = cfg["hidden"], cfg["f2p"], cfg["parser"]
    if parser == "gojson":
        pkgs = sorted({"./" + str(Path(f).parent) if str(Path(f).parent) != "." else "." for f in hidden if f.endswith(".go")})
        return f"go test -count=1 -run '^$' -vet=off -gcflags=-e {' '.join(pkgs)} 2>&1"
    if parser == "pytest-json":
        (tests / "probe-targets.txt").write_text("\n".join(f2p[:PROBE_TARGETS]) + "\n")
        doctest = ", '--doctest-modules'" if "--doctest-modules" in cfg["rerun"] else ""
        (tests / "probe_pytest.py").write_text(f"import sys, pytest\nsys.exit(pytest.main(['-p', 'no:cacheprovider', '-q', '--tb=short', '-rfE'{doctest}]"
                                               " + open('/tests/probe-targets.txt').read().splitlines()))\n")
        return "/opt/venv/bin/python /tests/probe_pytest.py 2>&1"
    files = sorted({t.split(" > ", 1)[0] for t in f2p})
    if parser == "jest-json":
        tsdirs = set()
        for f in hidden:
            if re.search(r"\.tsx?$", f):
                d = Path(f).parent
                while str(d) != "." and not (repo / d / "tsconfig.json").exists():
                    d = d.parent
                tsdirs.add(str(d))
        build = f"{cfg['build']}; tail -5 /tmp/build.log; " if cfg.get("build") else ""
        tsc = "".join(f"echo '== tsc {d}'; (cd {d} && pnpm exec tsc --noEmit -p . 2>&1); " for d in sorted(tsdirs))
        return build + "node --experimental-vm-modules --no-warnings=ExperimentalWarning ./node_modules/jest/bin/jest.js --ci " + " ".join(files) + " 2>&1; " + tsc
    if parser == "vitest-json":
        return "CI=true pnpm exec vitest run " + " ".join(files) + " 2>&1"
    raise ValueError(f"no probe for parser {parser}")


def probe_ticket(rec, manifest, args, wdir, repo, image):
    """Reset to base_k, install offline, put the hidden tests in place and record what fails to compile or import."""
    k = rec["k"]
    tdir = wdir / f"t{k:02d}"
    shutil.rmtree(tdir, ignore_errors=True)
    tests = tdir / "tests"
    shutil.copytree(Path(args.tasks) / manifest["window"] / f"t{k:02d}" / "tests", tests)
    logs = tdir / "logs"
    logs.mkdir(parents=True)
    os.chmod(logs, 0o777)
    cfg = json.loads((tests / "ticket.json").read_text())
    if "f2p" not in cfg:
        cfg["f2p"] = json.loads(gzip.decompress((tests / cfg["f2p_file"]).read_bytes()))["tests"]
    reset_from_bundle(repo, Path(args.cache) / manifest["window"] / "bundles" / f"{rec['base_commit']}.bundle",
                      rec["base_commit"], manifest["default_branch"], manifest["url"])
    c = Container(image, f"probe-{manifest['window']}-{os.getpid()}", repo.parent, tests, logs)
    try:
        code, out, secs = c.sh(manifest["install_cmd"], manifest["workdir"], timeout=1800)
        if code != 0:
            return {"ticket_id": rec["ticket_id"], "install_exit": code}
        c.sh("python3 -c 'import importlib.util, json; s = importlib.util.spec_from_file_location(\"wg\", \"/tests/week-grade.py\"); "
             "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); m.apply_hidden(json.load(open(\"/tests/ticket.json\")))'", manifest["workdir"])
        cmd = probe_cmd(cfg, tests, repo)
        result = {"ticket_id": rec["ticket_id"], "cmd": cmd}
        patch = Path(args.cache) / manifest["window"] / "fix" / f"{rec['merge_commit']}.patch"
        for label in ("base", "fix"):
            if label == "fix" and patch.stat().st_size:
                shutil.copy2(patch, tests / "fix.patch")
                code, out, _ = c.sh("git apply --binary /tests/fix.patch", manifest["workdir"])
                if code != 0:
                    result["fix"] = {"error": f"fix patch did not apply: {out[-300:]}"}
                    break
            try:
                code, out, secs = c.sh(f"timeout -k 10 {PROBE_TIMEOUT} bash -c {shlex.quote(cmd)}", manifest["workdir"], timeout=PROBE_TIMEOUT + 60)
            except subprocess.TimeoutExpired:
                code, out, secs = 124, "", PROBE_TIMEOUT
            (tdir / ("probe.txt" if label == "base" else "probe-fix.txt")).write_text(out[-2000000:])
            log(f"  {rec['ticket_id']} probe {label}: exit {code}, {secs}s, {len(out)} chars")
            result[label] = {"exit": code, "seconds": secs, "timed_out": code == 124}
        return result
    finally:
        c.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--window", required=True)
    ap.add_argument("--tasks", default="tasks/week-eng")
    ap.add_argument("--cache", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-candidates", type=int, default=99)
    ap.add_argument("--only", default="", help="comma-separated ticket ids, for debugging (not a full oracle check)")
    ap.add_argument("--time-only", action="store_true", help="install and time one full-suite run at the first ticket's base, then stop")
    ap.add_argument("--probe", action="store_true", help="for the window's 12 tickets, record the errors the hidden tests hit at base_k (api-coupling.py reads them)")
    ap.add_argument("--merge", default="", help="comma-separated out dirs of --only shards of this window: merge their results into --out and stop")
    args = ap.parse_args()
    manifest = json.loads((Path(args.tasks) / args.window / "window.json").read_text())
    wdir = Path(args.out) / args.window
    wdir.mkdir(parents=True, exist_ok=True)
    if args.merge:
        order = {c["ticket_id"]: c["k"] for c in manifest["candidates"]}
        results, image_secs = {}, 0
        for d in args.merge.split(","):
            part = json.loads((Path(d) / args.window / "oracle-check.json").read_text())
            image_secs = max(image_secs, part.get("image_build_seconds") or 0)
            for t in part["tickets"]:
                results.setdefault(t["ticket_id"], t)
        merged = sorted(results.values(), key=lambda t: order[t["ticket_id"]])
        (wdir / "oracle-check.json").write_text(json.dumps(summary(args.window, manifest, merged, image_secs), indent=1) + "\n")
        log(f"{args.window}: merged {len(merged)} results from {args.merge}")
        return
    image = f"week-eng/{args.window}:oracle"
    t0 = time.time()
    p = run(["docker", "build", "-q", "-t", image, str(Path(args.tasks) / args.window / "environment")], timeout=5400)
    (wdir / "image-build.log").write_text(p.stdout + p.stderr)
    if p.returncode != 0:
        log(f"{args.window}: image build failed")
        (wdir / "oracle-check.json").write_text(json.dumps({"window": args.window, "error": "image build failed", "log_tail": (p.stdout + p.stderr)[-3000:]}, indent=1))
        sys.exit(1)
    image_secs = round(time.time() - t0, 1)
    log(f"{args.window}: image built in {image_secs}s")
    repo = Path(args.out) / args.window / "work" / manifest["workdir"].split("/")[-1]
    shutil.rmtree(repo, ignore_errors=True)
    results, passed = [], []
    cands = manifest["candidates"][:args.max_candidates]
    if args.only:
        cands = [c for c in cands if c["ticket_id"] in args.only.split(",")]
    if args.probe:
        probes = []
        for rec in [c for c in cands if c["ticket_id"] in {t["ticket_id"] for t in manifest["tickets"]}]:
            try:
                probes.append(probe_ticket(rec, manifest, args, wdir, repo, image))
            except Exception as e:
                probes.append({"ticket_id": rec["ticket_id"], "error": str(e)[:600]})
            (wdir / "probe.json").write_text(json.dumps(probes, indent=1) + "\n")
        log(f"{args.window}: probed {len(probes)} tickets")
        return
    if args.time_only:
        rec = cands[0]
        reset_from_bundle(repo, Path(args.cache) / args.window / "bundles" / f"{rec['base_commit']}.bundle", rec["base_commit"], manifest["default_branch"], manifest["url"])
        tests = wdir / "timing" / "tests"
        shutil.rmtree(tests.parent, ignore_errors=True)
        shutil.copytree(Path(args.tasks) / args.window / f"t{rec['k']:02d}" / "tests", tests)
        (wdir / "timing" / "logs").mkdir()
        os.chmod(wdir / "timing" / "logs", 0o777)
        c = Container(image, f"oracle-{args.window}-{os.getpid()}", repo.parent, tests, wdir / "timing" / "logs")
        try:
            code, out, secs = c.sh(manifest["install_cmd"], manifest["workdir"], timeout=1800)
            code2, out2, secs2 = c.sh("git stash -q -u; python3 /tests/week-grade.py collect --out /logs/timing.json", manifest["workdir"], timeout=7200)
        finally:
            c.close()
        timing = {"window": args.window, "ticket": rec["ticket_id"], "cpus": os.environ.get("ORACLE_CPUS", "8"), "install": {"exit": code, "seconds": secs},
                  "collect": json.loads(out2.strip().splitlines()[-1]) if out2.strip() else None, "collect_wall_seconds": secs2}
        (wdir / "timing.json").write_text(json.dumps(timing, indent=1) + "\n")
        log(f"timing: {timing}")
        return
    for rec in sorted(cands, key=lambda r: r["k"]):
        if len(passed) >= WINDOW_SIZE:
            break
        log(f"{args.window} {rec['ticket_id']} ({rec['pool']}) {rec.get('subject', '')[:60]}")
        try:
            res = check_ticket(rec, manifest, args, wdir, repo, image)
        except Exception as e:  # recorded as a failed ticket, never silently skipped
            res = {"ticket_id": rec["ticket_id"], "pool": rec["pool"], "verdict": "fail", "reason": f"oracle error: {e}"[:600]}
        log(f"{args.window} {rec['ticket_id']}: {res['verdict']} ({res['reason']})")
        results.append(res)
        if res["verdict"] == "pass":
            passed.append(rec["ticket_id"])
        (wdir / "oracle-check.json").write_text(json.dumps(summary(args.window, manifest, results, image_secs), indent=1) + "\n")
    out = summary(args.window, manifest, results, image_secs)
    (wdir / "oracle-check.json").write_text(json.dumps(out, indent=1) + "\n")
    log(f"{args.window}: {len(passed)} passed, {len(results) - len(passed)} failed, {round(time.time() - t0)}s")


def summary(window, manifest, results, image_secs):
    fails = [r for r in results if r["verdict"] != "pass"]
    passes = [r for r in results if r["verdict"] == "pass"]
    replacements = []
    pool_passes = [r for r in passes if r.get("pool") != "window"]
    for i, f in enumerate([r for r in fails if r.get("pool") == "window"]):
        replacements.append({"dropped": f["ticket_id"], "reason": f["reason"],
                             "replaced_by": pool_passes[i]["ticket_id"] if i < len(pool_passes) else None})
    return {"schema": "week-eng-oracle/1", "window": window, "repo": manifest["repo"], "image_build_seconds": image_secs,
            "checked": len(results), "passed": len(passes), "complete": len(passes) >= WINDOW_SIZE,
            "replacements": replacements, "tickets": results,
            "rules": "F2P: passes in all 3 fix runs, in no base run. P2P: passes in all 6. Mixed results: flaky, dropped from both."}


if __name__ == "__main__":
    main()
