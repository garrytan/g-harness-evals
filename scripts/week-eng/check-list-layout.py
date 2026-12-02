#!/usr/bin/env python3
"""Check that the committed test-list layout grades exactly like the plain layout it replaced.

For every ticket of every tasks/week-eng window (or the --tickets given):
  1. The F2P and P2P lists week-grade.py loads from f2p.json.gz, p2p-shared.json.gz and
     p2p-baseline.json.gz have the sha256 digests the oracle receipt (oracle-check.json)
     recorded for the plain lists, so they are the same lists.
  2. week-grade.py's grade_tree, with the suite replaced by fixed results, gives the same
     report on the committed layout and on a plain-layout copy (the f2p list inside
     ticket.json, a plain p2p-baseline.json), for three results: everything passes, the
     first F2P test fails, and the first P2P test fails on every run.
Prints one JSON object: {"checked": [...ticket ids...], "problems": [...]}. Standard library only.
"""
import argparse
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TASKS = ROOT / "tasks" / "week-eng"


def grader():
    spec = importlib.util.spec_from_file_location("week_grade", Path(__file__).resolve().parent / "week-grade.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def verdicts(m, tests_dir, logs):
    m.TESTS = tests_dir
    m.LOGS = logs
    cfg, baseline = m.load_ticket(), m.load_baseline()
    everything = {t: "pass" for t in cfg["f2p"] + baseline["tests"]}
    scenarios = {"all pass": everything}
    if cfg["f2p"]:
        scenarios["first F2P fails"] = {**everything, cfg["f2p"][0]: "fail"}
    if baseline["tests"]:
        scenarios["first P2P fails"] = {**everything, baseline["tests"][0]: "fail"}
    out = {}
    for name, results in scenarios.items():
        m.changed_files = lambda c: []
        m.conventions_with_base = lambda c, d: {}
        m.apply_hidden = lambda c: None
        m.build = lambda c: {"exit": 0, "seconds": 0.0, "timed_out": False}
        m.run_suite = lambda c, o, targets=None, r=results: (r, {"exit": 0, "seconds": 0.0, "timed_out": False})
        m.test_file_gone = lambda c, t: False
        rep = m.grade_tree({**cfg, "workdir": str(logs)}, baseline)
        out[name] = {k: rep[k] for k in ("solved", "f2p", "p2p")}
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tickets", default="", help="comma-separated ticket ids (default: every ticket)")
    args = ap.parse_args()
    wanted = set(filter(None, args.tickets.split(",")))
    m = grader()
    checked, problems = [], []
    for wj in sorted(TASKS.glob("*/window.json")):
        manifest = json.loads(wj.read_text())
        receipt = {t["ticket_id"]: t for t in json.loads((wj.parent / "oracle-check.json").read_text())["tickets"]}
        for t in manifest["tickets"]:
            tid = t["ticket_id"]
            if wanted and tid not in wanted:
                continue
            tests = wj.parent / t["task_dir"] / "tests"
            m.TESTS = tests
            cfg, baseline = m.load_ticket(), m.load_baseline()
            for key, names in (("f2p", cfg["f2p"]), ("p2p", baseline["tests"])):
                if m.names_sha256(names) != receipt[tid][key]["sha256"] or len(names) != receipt[tid][key]["count"]:
                    problems.append(f"{tid}: the {key} list differs from the oracle receipt")
            with tempfile.TemporaryDirectory() as tmp:
                plain = Path(tmp) / "tests"
                shutil.copytree(tests, plain, ignore=shutil.ignore_patterns("hidden", "*.gz"))
                (plain / "ticket.json").write_text(json.dumps({**json.loads((plain / "ticket.json").read_text()), "f2p": cfg["f2p"]}))
                (plain / "p2p-baseline.json").write_text(json.dumps(baseline))
                logs = Path(tmp) / "logs"
                logs.mkdir()
                if verdicts(m, tests, logs) != verdicts(m, plain, logs):
                    problems.append(f"{tid}: the two layouts grade differently")
            checked.append(tid)
    print(json.dumps({"checked": checked, "problems": problems}))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
