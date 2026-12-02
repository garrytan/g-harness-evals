#!/usr/bin/env python3
"""Integrity pins for the week-eng hidden tests.

Readers on /ship never see tasks/week-eng/*/t*/tests/hidden/** (readers.forbid_paths in .gstack/ship-policy.json),
so two checks stand in for review:

  write      record the sha256 of every committed hidden test file in tasks/week-eng/hidden-sha256.json; the manifest
             stays readable, so an edited hidden file shows up in review as a changed digest, and
             tests/week-eng.test.ts fails when a file and the manifest disagree
  upstream   fetch each ticket's upstream merge commit (window.json "url" and "merge_commit") and compare every hidden
             file byte for byte with the file at that commit; prints HIDDEN_UPSTREAM: and exits 1 on any difference

Usage: hidden-pins.py write | upstream [--cache DIR]
"""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TREE = ROOT / "tasks" / "week-eng"
MANIFEST = TREE / "hidden-sha256.json"


def windows():
    for w in sorted(p.parent for p in TREE.glob("*/window.json")):
        yield w, json.loads((w / "window.json").read_text())


def hidden_files(w, ticket):
    hidden = w / ticket["task_dir"] / "tests" / "hidden"
    return sorted(p.relative_to(hidden).as_posix() for p in hidden.rglob("*") if p.is_file() or p.is_symlink())


def write():
    out = {}
    for w, man in windows():
        for t in man["tickets"]:
            files = hidden_files(w, t)
            if set(files) != set(t["hidden_test_files"]):
                sys.exit(f"{w.name}/{t['task_dir']}: hidden/ does not hold exactly window.json's hidden_test_files")
            hidden = w / t["task_dir"] / "tests" / "hidden"
            out[f"{w.name}/{t['task_dir']}"] = {f: hashlib.sha256((hidden / f).read_bytes()).hexdigest() for f in files}
    MANIFEST.write_text(json.dumps(out, indent=1, sort_keys=True) + "\n")
    print(f"HIDDEN_PINS: tickets={len(out)} files={sum(len(v) for v in out.values())} out={MANIFEST.relative_to(ROOT)}")


def git(repo, *args, data=False):
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.decode(errors='replace').strip()}")
    return r.stdout if data else r.stdout.decode()


def upstream(cache):
    cache.mkdir(parents=True, exist_ok=True)
    tickets = files = 0
    bad = []
    for w, man in windows():
        repo = cache / (man["repo"].replace("/", "__") + ".git")
        if not repo.exists():
            subprocess.run(["git", "init", "-q", "--bare", str(repo)], check=True)
            git(repo, "remote", "add", "origin", man["url"])
        need = sorted({t["merge_commit"] for t in man["tickets"]})
        missing = [c for c in need if subprocess.run(["git", "-C", str(repo), "cat-file", "-e", c + "^{commit}"], capture_output=True).returncode != 0]
        if missing:
            git(repo, "fetch", "-q", "--depth=1", "origin", *missing)
        for t in man["tickets"]:
            tickets += 1
            hidden = w / t["task_dir"] / "tests" / "hidden"
            for f in hidden_files(w, t):
                files += 1
                try:
                    want = git(repo, "show", f"{t['merge_commit']}:{f}", data=True)
                except RuntimeError:
                    bad.append(f"{w.name}/{t['task_dir']}/{f}: absent at {t['merge_commit'][:12]}")
                    continue
                if (hidden / f).read_bytes() != want:
                    bad.append(f"{w.name}/{t['task_dir']}/{f}: differs from {t['merge_commit'][:12]}")
    for b in bad:
        print(f"HIDDEN_UPSTREAM_MISMATCH: {b}")
    print(f"HIDDEN_UPSTREAM: windows={len(list(TREE.glob('*/window.json')))} tickets={tickets} files={files} match={files - len(bad)} mismatch={len(bad)}")
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("write")
    u = sub.add_parser("upstream")
    u.add_argument("--cache", default=str(Path.home() / ".capy/work/week-eng/upstream-pins"))
    a = ap.parse_args()
    if a.cmd == "write":
        write()
        return 0
    return upstream(Path(a.cache))


if __name__ == "__main__":
    sys.exit(main())
