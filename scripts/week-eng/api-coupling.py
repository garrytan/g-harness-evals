#!/usr/bin/env python3
"""Measure how tightly each week-eng ticket's hidden tests are tied to the fix's exact API.

Reads the probe output that oracle_check.py --probe wrote (the hidden tests run at base_k,
after the offline install, with nothing else changed), pulls out every identifier the
errors name, and keeps an identifier as "needed" when the same probe with the team's
fix applied no longer names it and the fix adds it (a line of the fix contains it, or for a
module, the fix adds that file). Each needed identifier is then looked up, by plain whole-word string
match, in the ticket text the agent is given (title, body and kept comments, from the
private cache). No model is involved.

  python3 scripts/week-eng/api-coupling.py --probe ~/.capy/work/week-eng/probe-a/res,... \
      --cache ~/.capy/work/week-eng/cache [--write]

--write adds "api_coupling" to every ticket of tasks/week-eng/<window>/oracle-check.json and
keeps the raw error lines in <cache>/<window>/api-coupling.json. It prints the table.
"""
import argparse
import json
import re
from pathlib import Path

TASKS = Path(__file__).resolve().parents[2] / "tasks" / "week-eng"
ROLES = ("counted", "dev")

ID = r"[A-Za-z_$][\w$]*"
PATTERNS = {
    "gojson": [
        (rf"undefined: (?:{ID}\.)?({ID})", "undefined"),
        (rf"has no field or method ({ID})", "missing field or method"),
        (rf"unknown field ({ID}) in struct literal", "missing field"),
        (rf"(?:not enough|too many) arguments in call to (?:[\w.()*]+\.)?({ID})", "signature"),
        (rf"cannot use .* in (?:argument|struct literal|return statement) to (?:[\w.()*]+\.)?({ID})", "type"),
    ],
    "pytest-json": [
        (rf"cannot import name '({ID})'", "import"),
        (rf"has no attribute '({ID})'", "attribute"),
        (rf"name '({ID})' is not defined", "name"),
        (rf"unexpected keyword argument '({ID})'", "keyword"),
        (r"No module named '([\w.]+)'", "module"),
        (r"unrecognized arguments: (--[\w-]+)", "flag"),
        (rf"({ID})\(\) (?:takes|missing) ", "signature"),
    ],
    "js": [
        (rf"has no exported member (?:named )?'({ID})'", "export"),
        (rf"does not provide an export named '({ID})'", "export"),
        (rf"Property '({ID})' does not exist on type", "property"),
        (rf"Cannot find name '({ID})'", "name"),
        (rf"'({ID})' does not exist in type", "property"),
        (rf"(?:^|[\s(])(?:[\w$]+\.)*({ID}) is not a function", "not a function"),
        (rf"(?:^|\s)({ID}) is not defined", "name"),
        (r"\x60(\$[\w.]+)\x60 is not a valid rune", "rune"),
        (r"Cannot find module '([^']+)'", "module"),
    ],
}


def error_lines(parser, text, hidden):
    """Lines of the probe output that report an error, limited for Go to errors inside the hidden test files."""
    lines = text.splitlines()
    if parser == "gojson":
        names = {Path(f).name for f in hidden if f.endswith("_test.go")}
        return [l for l in lines if re.match(r"^\s*\S+_test\.go:\d+", l) and Path(l.split(":", 1)[0].strip()).name in names]
    names = {Path(f).name for f in hidden}
    kept, keep = [], True
    for l in lines:
        if m := re.match(r"^(\S+?)\(\d+,\d+\): error TS", l):
            keep = Path(m.group(1)).name in names
        elif not l.startswith(" "):
            keep = True
        if keep:
            kept.append(l)
    return kept


def candidates(parser, lines):
    pats = PATTERNS["js" if parser in ("jest-json", "vitest-json") else parser]
    found = {}
    for line in lines:
        for pat, kind in pats:
            for m in re.finditer(pat, line):
                found.setdefault(m.group(1), kind)
    return found


def patch_files(patch_text):
    return [m.group(1) for m in re.finditer(r"^diff --git a/\S+ b/(\S+)$", patch_text, re.M)]


def fix_adds(ident, kind, added, files):
    if kind != "module":
        return ident in added or ident.split(".")[-1] in added
    if "/" in ident:
        stem = re.sub(r"\.[cm]?[jt]sx?$", "", re.sub(r"^(\.\.?/)+", "", ident))
    else:
        stem = ident.replace(".", "/")
    return any(re.sub(r"\.[cm]?[jt]sx?$|\.py$|/__init__\.py$", "", f).endswith(stem) for f in files)


def added_tokens(patch_text):
    toks = set()
    for line in patch_text.splitlines():
        if line.startswith("+") and not line.startswith("+++"):
            toks |= set(re.findall(r"--[\w-]+|\$?[A-Za-z_][\w$.]*", line[1:]))
    return toks | {t.split(".")[-1] for t in toks}


def in_text(ident, text):
    if ident.startswith("--"):
        return ident in text
    if "/" in ident:
        return ident in text or ident.rsplit("/", 1)[-1] in text
    if "." in ident:
        return ident in text or in_text(ident.split(".")[-1], text)
    return re.search(rf"(?<![\w$]){re.escape(ident)}(?![\w$])", text) is not None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--probe", required=True, help="comma-separated probe result dirs, each holding <window>/t<k>/probe.txt")
    ap.add_argument("--cache", required=True)
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    cache = Path(args.cache)
    probe_dirs = [Path(p) for p in args.probe.split(",")]
    rows = []
    for wdir in sorted(TASKS.glob("*/window.json")):
        manifest = json.loads(wdir.read_text())
        if manifest.get("role") not in ROLES:
            continue
        w = manifest["window"]
        oracle_path = wdir.parent / "oracle-check.json"
        if not oracle_path.exists() or not manifest.get("tickets"):
            print(f"{w}: not oracle-checked yet")
            continue
        oracle = json.loads(oracle_path.read_text())
        runs = {}
        for d in probe_dirs:
            if (d / w / "probe.json").exists():
                for r in json.loads((d / w / "probe.json").read_text()):
                    if "base" in r or r["ticket_id"] not in runs:
                        runs[r["ticket_id"]] = {**r, "dir": d / w}
        if not runs:
            print(f"{w}: no probe results")
            continue
        per, raw = {}, {}
        for t in manifest["tickets"]:
            tid, k = t["ticket_id"], t["k"]
            cfg = json.loads((wdir.parent / t["task_dir"] / "tests" / "ticket.json").read_text())
            run = runs.get(tid, {})
            def probe_text(name):
                f = run["dir"] / t["task_dir"] / name if run else None
                return f.read_text(errors="replace") if f and f.exists() else ""
            lines = error_lines(cfg["parser"], probe_text("probe.txt"), cfg["hidden"])
            found = candidates(cfg["parser"], lines)
            still = candidates(cfg["parser"], error_lines(cfg["parser"], probe_text("probe-fix.txt"), cfg["hidden"]))
            patch_text = (cache / w / "fix" / f"{t['merge_commit']}.patch").read_text(errors="replace")
            added, files = added_tokens(patch_text), patch_files(patch_text)
            needed = sorted(i for i in found if i not in still and fix_adds(i, found[i], added, files))
            ticket_text = (cache / "text" / w / f"{tid}.md").read_text(errors="replace")
            named = [i for i in needed if in_text(i, ticket_text)]
            entry = {"needed": needed, "named_in_ticket": named, "unnamed": [i for i in needed if i not in named],
                     "kinds": {i: found[i] for i in needed},
                     "probe": {"base": run.get("base"), "fix": run.get("fix"),
                               "error": run.get("error") or (f"install exit {run['install_exit']}" if "install_exit" in run else None)}}
            if tid == "scrapy-2026-10-14-t08":
                entry["base_hangs"] = True
                entry["grader_timeout_seconds"] = 600
                entry["note"] = ("at base_k the full suite hangs: both oracle base runs and the do-nothing grade hit the 1800 s suite "
                                 "timeout with no results, so every test the fix runs pass became F2P (5,871) and P2P is empty. The "
                                 "fix-applied grade took 177 s, and the first 500 F2P tests run on their own pass at base in 179 s, so "
                                 "the hang sits in the hidden subprocess tests. A 600 s suite timeout (over 3 times the fix run) grades "
                                 "a run that still hangs as failing in 10 minutes instead of 30")
            per[tid] = entry
            raw[tid] = {"cmd": run.get("cmd"), "error_lines": [l[:400] for l in lines if any(re.search(p, l) for p, _ in
                        PATTERNS["js" if cfg["parser"] in ("jest-json", "vitest-json") else cfg["parser"]])][:400]}
        n_unnamed = sum(1 for e in per.values() if e["unnamed"])
        n_needed = sum(1 for e in per.values() if e["needed"])
        rows.append((w, manifest["role"], len(per), n_needed, n_unnamed,
                     sum(1 for e in per.values() if e["probe"]["error"] or not e["probe"]["base"] or e["probe"]["base"]["timed_out"])))
        if args.write:
            oracle["api_coupling_rule"] = rule = ("needed: identifiers that the errors of the hidden tests at base_k name (compile, import and "
                                           "runtime errors), that the same probe with the team's fix applied no longer names, and that "
                                           "the fix adds (a line of it contains the name, or for a module, it adds the file); named_in_ticket: needed identifiers "
                                           "that appear, as a whole word, in the ticket text the agent is given; unnamed: the rest. "
                                           "String match only, no model, so a common word such as read can count as named.")
            for res in oracle["tickets"]:
                if res["ticket_id"] in per:
                    res["coupled_unnamed"] = bool(per[res["ticket_id"]]["unnamed"])
                    res["api_coupling"] = per[res["ticket_id"]]
            oracle_path.write_text(json.dumps(oracle, indent=1) + "\n")
            (cache / w / "api-coupling.json").write_text(json.dumps({"rule": rule, "tickets": per, "raw": raw}, indent=1) + "\n")
    print("| Window | Role | Tickets | With a needed identifier | With an unnamed identifier | Probe timed out or failed |")
    print("|---|---|---|---|---|---|")
    for r in rows:
        print("| " + " | ".join(map(str, r)) + " |")
    counted = [r for r in rows if r[1] == "counted"]
    print(f"| counted total | | {sum(r[2] for r in counted)} | {sum(r[3] for r in counted)} | {sum(r[4] for r in counted)} | {sum(r[5] for r in counted)} |")


if __name__ == "__main__":
    main()
