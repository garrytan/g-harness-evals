#!/usr/bin/env python3
"""Mine candidate "weeks of tickets" for the always-on-engineer-2026-12 eval.

What it does
------------
For every repository cloned under REPOS_DIR (blob-less, shallow clones made with
  git clone --filter=blob:none --no-checkout --shallow-since=2026-08-15 <url> <owner>__<repo>
) it walks the default branch's first-parent history with git only, lists the
"qualifying tickets" merged on or after SINCE, and scans every run of
WINDOW_SIZE consecutive qualifying tickets for "windows": runs that span at most
MAX_SPAN_DAYS and where at least MIN_OVERLAP_TICKETS tickets touch a non-test
source file that an earlier ticket in the same window touched.

A qualifying ticket is a first-parent commit (merge or squash) that
  * references an issue it fixes: a closing keyword ("fixes/closes/resolves #N")
    in its message, or a pull request number ("(#PR)" squash subject or
    "Merge pull request #PR") whose PR closes an issue. The second case cannot
    be seen in git, so such tickets are "pr_only" until the optional linkage
    cache (LINKAGE_FILE, written by the "verify" subcommand through batched
    GitHub GraphQL calls) confirms the PR closes a closed issue;
  * changes at least one test file AND at least one non-test source file;
  * changes no dependency manifest or lockfile (lockfiles and requirements
    files always count; package.json, pyproject.toml, Cargo.toml, setup.cfg and
    setup.py count only when a dependency field changed, which is the one place
    the script reads blobs);
  * is not a release, revert, CI/build/style/chore commit or bot-authored
    commit (docs-only and CI-only commits also fail the test+source rule).

Three linkage modes are reported per repo:
  git       only tickets with a closing keyword visible in git
  provisional  git-linked plus pr_only tickets (upper bound before verification)
  verified  tickets whose issue linkage and closed state the cache confirms

Output is deterministic for a given set of clones and linkage cache: repos are
processed in sorted order, history in first-parent merge order, and ties in
window ranking break on span, then on the first ticket's position.

Usage (from scripts/week-eng/; WEEK_ENG_WORK sets the work folder, default ~/.capy/work/week-eng)
-----
  python3 mine.py mine   [--repos-dir DIR] [--out candidates.json]
  python3 mine.py verify --repos owner/repo,... [--max-calls N]   # GraphQL, 1 call / 2 s
No model API calls are made. The verify subcommand is the only network use
beyond git, and it batches up to GRAPHQL_BATCH lookups per call.
"""
import argparse
import configparser
import datetime as dt
import json
import os
import re
import subprocess
import sys
import time
import tomllib
from collections import Counter
from pathlib import Path

WORK = Path(os.environ.get("WEEK_ENG_WORK", str(Path.home() / ".capy/work/week-eng")))
REPOS_DIR = WORK / "repos"
LINKAGE_FILE = WORK / "linkage.json"
API_CALLS_FILE = WORK / "api_calls.log"

SINCE = "2026-10-01"
WINDOW_SIZE = 12
MAX_SPAN_DAYS = 21
MIN_OVERLAP_RATIO = 0.40
MIN_OVERLAP_TICKETS = 5  # ceil(0.40 * 12)
MAX_WINDOWS_PER_REPO_REPORTED = 4
GRAPHQL_BATCH = 50
API_MIN_INTERVAL_S = 2.0
API_MAX_CALLS_TOTAL = 300

CLOSING_REF = re.compile(
    r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s+"
    r"(?:(?P<repo>[\w.-]+/[\w.-]+)#|https://github\.com/(?P<urlrepo>[\w.-]+/[\w.-]+)/issues/|#)(?P<num>\d+)",
    re.IGNORECASE,
)
SQUASH_PR = re.compile(r"\(#(\d+)\)\s*$")
MERGE_PR = re.compile(r"^Merge pull request #(\d+) from ")
RELEASE_SUBJECT = re.compile(
    r"^(?:chore\(release\)|release[:\s]|releas(?:e|ing) v?\d|bump(?:ed)? (?:the )?version|"
    r"v?\d+\.\d+\.\d+(?:[-.]\w+)?\s*$|prepare (?:for )?(?:release|v?\d)|version packages|\[ci\] release)",
    re.IGNORECASE,
)
REVERT_SUBJECT = re.compile(r"^(?:revert\b|Revert \")", re.IGNORECASE)
CHORE_SUBJECT = re.compile(
    r"^(?:\[pre-commit\.ci\]|pre-commit autoupdate|(?:\W+\s*)?(?:ci|build|style|chore)(?:\([^)]*\))?!?:|"
    r"(?:update|bump|upgrade) (?:pre-commit|dependencies|deps|lint|ruff|eslint|typescript)\b)",
    re.IGNORECASE,
)
BOT_AUTHOR = re.compile(r"\[bot\]$|^(?:dependabot|renovate|pre-commit-ci|github-actions)", re.IGNORECASE)

TEST_PATH = re.compile(
    r"(?:^|/)(?:tests?|testing|__tests__|testdata|test-data|fixtures?|__snapshots__|spec|e2e|"
    r"integration[-_]tests?|test[-_]?cases|test[-_]?suite)(?:/|$)"
    r"|(?:^|/)test_[^/]*\.py$|_test\.(?:py|go|rs)$|(?:^|/)conftest\.py$"
    r"|\.(?:test|spec|test-d)\.[cm]?[jt]sx?$|\.(?:test|spec)\.(?:svelte|vue)$"
    r"|(?:^|/)tests?\.rs$|\.snap$",
    re.IGNORECASE,
)
SOURCE_EXT = re.compile(r"\.(?:py|pyi|pyx|go|rs|[cm]?[jt]sx?|svelte|vue|astro)$")
NON_SOURCE_DIR = re.compile(
    r"(?:^|/)(?:docs?|documentation|\.github|\.circleci|changelog\.d|changes|newsfragments|"
    r"\.changeset|benchmarks?|bench|examples?|scripts|website|site|playground)(?:/|$)",
    re.IGNORECASE,
)
LOCKFILE = re.compile(
    r"(?:^|/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|"
    r"bun\.lockb?|poetry\.lock|uv\.lock|pdm\.lock|Pipfile(?:\.lock)?|Cargo\.lock|go\.mod|go\.sum|go\.work(?:\.sum)?|"
    r"requirements[^/]*\.(?:txt|in)|constraints[^/]*\.txt|Gemfile(?:\.lock)?|deno\.lock)$"
    r"|(?:^|/)requirements/[^/]+\.(?:txt|in)$",
    re.IGNORECASE,
)
CONDITIONAL_MANIFEST = re.compile(r"(?:^|/)(?:package\.json|pyproject\.toml|Cargo\.toml|setup\.cfg|setup\.py)$")
PKG_JSON_DEP_FIELDS = (
    "dependencies", "devDependencies", "peerDependencies", "optionalDependencies",
    "bundledDependencies", "bundleDependencies", "overrides", "resolutions", "pnpm", "packageManager",
)
CARGO_DEP_FIELDS = ("dependencies", "dev-dependencies", "build-dependencies")

CONVENTION_FILES = {
    "pre-commit": re.compile(r"^\.pre-commit-config\.ya?ml$"),
    "ruff": re.compile(r"^(?:\.?ruff\.toml)$"),
    "flake8": re.compile(r"^\.flake8$"),
    "mypy": re.compile(r"^(?:mypy\.ini|\.mypy\.ini)$"),
    "pyright": re.compile(r"^pyrightconfig\.json$"),
    "tox": re.compile(r"^tox\.ini$"),
    "nox": re.compile(r"^noxfile\.py$"),
    "eslint": re.compile(r"^(?:\.eslintrc(?:\.\w+)?|eslint\.config\.[cm]?[jt]s)$"),
    "prettier": re.compile(r"^(?:\.prettierrc(?:\.\w+)?|prettier\.config\.[cm]?js)$"),
    "biome": re.compile(r"^biome\.jsonc?$"),
    "oxlint": re.compile(r"^\.?oxlintrc\.json$"),
    "tsconfig": re.compile(r"^tsconfig(?:\.\w+)?\.json$"),
    "editorconfig": re.compile(r"^\.editorconfig$"),
    "golangci": re.compile(r"^\.golangci\.ya?ml$"),
    "rustfmt": re.compile(r"^\.?rustfmt\.toml$"),
    "clippy": re.compile(r"^\.?clippy\.toml$"),
    "contributing": re.compile(r"^(?:\.github/|docs/)?CONTRIBUTING(?:\.\w+)?$", re.IGNORECASE),
    "changelog": re.compile(r"^(?:CHANGELOG|CHANGES|HISTORY|NEWS)(?:\.\w+)?$", re.IGNORECASE),
}
FRAGMENT_DIRS = ("changelog.d", "changelog", "changes", "newsfragments", "news", ".changeset", "doc/changelog.d", "docs/changelog.d")


def git(repo: Path, *args: str, check: bool = True) -> str:
    out = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if check and out.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed in {repo.name}: {out.stderr.strip()[:300]}")
    return out.stdout


def blob(repo: Path, rev: str, path: str) -> str | None:
    out = subprocess.run(["git", "-C", str(repo), "show", f"{rev}:{path}"], capture_output=True)
    return out.stdout.decode("utf-8", "replace") if out.returncode == 0 else None


def repo_slug(d: Path) -> str:
    return d.name.replace("__", "/", 1)


def default_ref(repo: Path) -> str:
    return git(repo, "symbolic-ref", "refs/remotes/origin/HEAD").strip()


def is_test(path: str) -> bool:
    return bool(TEST_PATH.search(path))


def is_source(path: str) -> bool:
    return bool(SOURCE_EXT.search(path)) and not is_test(path) and not NON_SOURCE_DIR.search(path)


def _dep_view_pkg_json(text: str | None) -> dict:
    if text is None:
        return {}
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return {"_unparsable": text}
    return {k: data.get(k) for k in PKG_JSON_DEP_FIELDS if k in data}


def _dep_view_pyproject(text: str | None) -> dict:
    if text is None:
        return {}
    try:
        data = tomllib.loads(text)
    except tomllib.TOMLDecodeError:
        return {"_unparsable": text}
    project = data.get("project", {})
    poetry = data.get("tool", {}).get("poetry", {})
    hatch_envs = data.get("tool", {}).get("hatch", {}).get("envs", {})
    return {
        "project.dependencies": project.get("dependencies"),
        "project.optional-dependencies": project.get("optional-dependencies"),
        "dependency-groups": data.get("dependency-groups"),
        "build-system.requires": data.get("build-system", {}).get("requires"),
        "poetry.dependencies": poetry.get("dependencies"),
        "poetry.group": poetry.get("group"),
        "poetry.dev-dependencies": poetry.get("dev-dependencies"),
        "hatch.envs.deps": {k: (v.get("dependencies"), v.get("extra-dependencies")) for k, v in hatch_envs.items() if isinstance(v, dict)},
    }


def _dep_view_cargo(text: str | None) -> dict:
    if text is None:
        return {}
    try:
        data = tomllib.loads(text)
    except tomllib.TOMLDecodeError:
        return {"_unparsable": text}
    view = {f: data.get(f) for f in CARGO_DEP_FIELDS}
    view["workspace.dependencies"] = data.get("workspace", {}).get("dependencies")
    view["target"] = {t: {f: v.get(f) for f in CARGO_DEP_FIELDS} for t, v in data.get("target", {}).items()}
    return view


def _dep_view_setup_cfg(text: str | None) -> dict:
    if text is None:
        return {}
    cp = configparser.RawConfigParser()
    try:
        cp.read_string(text)
    except configparser.Error:
        return {"_unparsable": text}
    opts = dict(cp.items("options")) if cp.has_section("options") else {}
    extras = dict(cp.items("options.extras_require")) if cp.has_section("options.extras_require") else {}
    return {"install_requires": opts.get("install_requires"), "setup_requires": opts.get("setup_requires"), "extras": extras}


def changes_dependencies(repo: Path, sha: str, parent: str, path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    if name == "setup.py":
        diff = git(repo, "diff", "--no-renames", parent, sha, "--", path)
        return bool(re.search(r"^[+-].*(?:install_requires|extras_require|setup_requires|tests_require)", diff, re.MULTILINE))
    view = {"package.json": _dep_view_pkg_json, "pyproject.toml": _dep_view_pyproject,
            "Cargo.toml": _dep_view_cargo, "setup.cfg": _dep_view_setup_cfg}[name]
    return view(blob(repo, parent, path)) != view(blob(repo, sha, path))


def read_history(repo: Path, ref: str) -> list[dict]:
    fmt = "%x1e%H%x1f%P%x1f%cI%x1f%an%x1f%s%x1f%b%x1f"
    raw = git(repo, "log", "--first-parent", "--diff-merges=first-parent", "--no-renames", "--name-status",
              f"--since={SINCE}T00:00:00Z", f"--format={fmt}", ref)
    commits = []
    for rec in raw.split("\x1e")[1:]:
        sha, parents, date, author, subject, body, files_blob = rec.split("\x1f", 6)
        files = []
        for line in files_blob.strip().splitlines():
            parts = line.split("\t")
            if len(parts) >= 2:
                files.append((parts[0][0], parts[-1]))
        commits.append({"sha": sha, "parent": parents.split()[0] if parents else None, "date": date, "author": author,
                        "subject": subject, "body": body, "files": files})
    commits.reverse()
    return [c for c in commits if c["date"][:10] >= SINCE]


def classify(repo: Path, slug: str, c: dict) -> dict:
    subject, msg = c["subject"], c["subject"] + "\n" + c["body"]
    pr = None
    if m := (SQUASH_PR.search(subject) or MERGE_PR.match(subject)):
        pr = int(m.group(1))
    issues = []
    for m in CLOSING_REF.finditer(msg):
        other = m.group("repo") or m.group("urlrepo")
        if other and other.lower() != slug.lower():
            continue
        n = int(m.group("num"))
        if n != pr and n not in issues:
            issues.append(n)
    paths = [p for _, p in c["files"]]
    tests = [p for p in paths if is_test(p)]
    sources = [p for p in paths if is_source(p)]
    reasons = []
    if c["parent"] is None:
        reasons.append("no_parent")
    if REVERT_SUBJECT.search(subject):
        reasons.append("revert")
    if RELEASE_SUBJECT.search(subject):
        reasons.append("release")
    if CHORE_SUBJECT.search(subject) or BOT_AUTHOR.search(c["author"]):
        reasons.append("ci_chore_or_bot")
    if not tests:
        reasons.append("no_test_file")
    if not sources:
        reasons.append("no_source_file")
    if not issues and pr is None:
        reasons.append("no_issue_or_pr_ref")
    if not reasons:
        locks = [p for p in paths if LOCKFILE.search(p)]
        manifests = [p for st, p in c["files"] if CONDITIONAL_MANIFEST.search(p) and st == "M"]
        added_or_deleted = [p for st, p in c["files"] if CONDITIONAL_MANIFEST.search(p) and st != "M"]
        if locks or added_or_deleted or any(changes_dependencies(repo, c["sha"], c["parent"], p) for p in manifests):
            reasons.append("dependency_change")
    return {"sha": c["sha"], "merge_date": c["date"], "subject": subject, "pr": pr, "issues": issues,
            "linkage": "git" if issues else "pr_only", "tests": tests, "sources": sources,
            "files": [f"{st} {p}" for st, p in c["files"]], "reject": reasons}


def load_linkage() -> dict:
    return json.loads(LINKAGE_FILE.read_text()) if LINKAGE_FILE.exists() else {}


def verified_issues(slug: str, t: dict, linkage: dict) -> list[int] | None:
    """Closed issues confirmed for this ticket, or None when the repo was never verified."""
    repo_cache = linkage.get(slug)
    if repo_cache is None:
        return None
    found = []
    if t["pr"] is not None:
        found += [i for i in repo_cache.get("pr_closes", {}).get(str(t["pr"]), [])]
    for n in t["issues"]:
        state = repo_cache.get("issues", {}).get(str(n))
        if state == "CLOSED_ISSUE" and n not in found:
            found.append(n)
    return found


def scan_windows(tickets: list[dict]) -> list[dict]:
    windows = []
    for i in range(len(tickets) - WINDOW_SIZE + 1):
        w = tickets[i:i + WINDOW_SIZE]
        d0 = dt.datetime.fromisoformat(w[0]["merge_date"])
        d1 = dt.datetime.fromisoformat(w[-1]["merge_date"])
        span = (d1 - d0).total_seconds() / 86400
        seen, overlap, overlapping = set(), 0, []
        for t in w:
            if seen.intersection(t["sources"]):
                overlap += 1
                overlapping.append(t["sha"][:10])
            seen.update(t["sources"])
        windows.append({"start": i, "span_days": round(span, 2), "overlap_tickets": overlap,
                        "overlap_ratio": round(overlap / WINDOW_SIZE, 3), "overlapping": overlapping,
                        "passes_span": span <= MAX_SPAN_DAYS, "passes_overlap": overlap >= MIN_OVERLAP_TICKETS})
    return windows


def best_non_overlapping(windows: list[dict], require_pass: bool = True) -> list[dict]:
    pool = [w for w in windows if (w["passes_span"] and w["passes_overlap"]) or not require_pass]
    pool.sort(key=lambda w: (-w["overlap_tickets"], w["span_days"], w["start"]))
    chosen = []
    for w in pool:
        if all(abs(w["start"] - c["start"]) >= WINDOW_SIZE for c in chosen):
            chosen.append(w)
    return sorted(chosen, key=lambda w: w["start"])


def repo_profile(repo: Path, ref: str) -> dict:
    tree = git(repo, "ls-tree", "-r", "--name-only", ref).splitlines()
    top = [p for p in tree if "/" not in p or p.startswith(".github/") or p.startswith("docs/")]
    conv = sorted({k for k, rx in CONVENTION_FILES.items() for p in top if rx.match(p)})
    dirs = {p.split("/", 1)[0] for p in tree if "/" in p} | {p.rsplit("/", 1)[0] for p in tree if "/" in p}
    fragments = [d for d in FRAGMENT_DIRS if d in dirs]
    ext = Counter()
    for p in tree:
        if is_source(p) or is_test(p):
            m = SOURCE_EXT.search(p)
            if m:
                ext[{"py": "py", "pyi": "py", "pyx": "py", "go": "go", "rs": "rs"}.get(m.group(0)[1:], "ts/js")] += 1
    lang = ext.most_common(1)[0][0] if ext else "?"
    kind = {"py": "Python library", "ts/js": "TypeScript/JavaScript project", "go": "Go tool", "rs": "Rust tool"}[lang] if lang != "?" else "?"
    pyproject = blob(repo, ref, "pyproject.toml") if "pyproject.toml" in tree else None
    if pyproject:
        for tool in ("ruff", "mypy", "black", "isort", "pyright", "towncrier", "pylint"):
            if re.search(rf"^\[tool\.{tool}[\].]", pyproject, re.MULTILINE):
                conv.append(f"{tool} (pyproject)")
    pkg = blob(repo, ref, "package.json") if "package.json" in tree else None
    scripts = {}
    if pkg:
        try:
            scripts = json.loads(pkg).get("scripts", {}) or {}
        except json.JSONDecodeError:
            pass
    monorepo = bool(pkg and ('"workspaces"' in pkg)) or "pnpm-workspace.yaml" in tree or "lerna.json" in tree \
        or ("go.work" in tree) or bool(re.search(r"^\[workspace\]", blob(repo, ref, "Cargo.toml") or "", re.MULTILINE))
    if lang == "py":
        test_cmd = "tox -e py" if "tox.ini" in tree else ("nox -s tests" if "noxfile.py" in tree else "python -m pytest")
        if "Makefile" in tree and not pyproject:
            test_cmd = "make test"
    elif lang == "go":
        test_cmd = "go test ./..."
    elif lang == "rs":
        test_cmd = "cargo test --workspace"
    else:
        pm = "pnpm" if "pnpm-lock.yaml" in tree else ("yarn" if "yarn.lock" in tree else ("bun" if any(p.startswith("bun.lock") for p in tree) else "npm"))
        test_cmd = f"{pm} run test" + (f"  # {scripts['test'][:80]}" if "test" in scripts else "  # no root test script")
    return {"licence": licence(repo, ref, tree), "language": lang, "kind": kind, "test_command_guess": test_cmd,
            "conventions": sorted(set(conv)), "changelog_fragment_dirs": fragments, "monorepo": monorepo,
            "tracked_files": len(tree)}


def licence(repo: Path, ref: str, tree: list[str]) -> str:
    cand = [p for p in tree if re.match(r"^(?:LICEN[CS]E|COPYING)(?:[-.]\w+)*$", p, re.IGNORECASE)]
    names = []
    for p in sorted(cand):
        text = (blob(repo, ref, p) or "")[:4000]
        if "Apache License" in text:
            names.append("Apache-2.0")
        elif "MIT License" in text or "Permission is hereby granted, free of charge" in text:
            names.append("MIT")
        elif "Mozilla Public License" in text:
            names.append("MPL-2.0")
        elif "GNU AFFERO" in text:
            names.append("AGPL")
        elif "GNU LESSER" in text:
            names.append("LGPL")
        elif "GNU GENERAL PUBLIC" in text:
            names.append("GPL")
        elif "Redistribution and use in source and binary forms" in text:
            names.append("BSD")
        elif "Permission to use, copy, modify, and/or distribute" in text:
            names.append("ISC")
        elif "Unlicense" in text or "unlicense" in text:
            names.append("Unlicense")
        else:
            names.append(f"unknown({p})")
    return "+".join(sorted(set(names))) or "none found"


PERMISSIVE = {"MIT", "BSD", "Apache-2.0", "ISC", "MPL-2.0", "Unlicense"}


def mine(args) -> None:
    linkage = load_linkage()
    out = {"generated_from": "git history only (plus linkage.json when present)", "criteria": {
        "since": SINCE, "window_size": WINDOW_SIZE, "max_span_days": MAX_SPAN_DAYS,
        "min_overlap_ratio": MIN_OVERLAP_RATIO, "min_overlap_tickets": MIN_OVERLAP_TICKETS}, "repos": {}}
    for d in sorted(Path(args.repos_dir).iterdir()):
        if not d.is_dir() or not (d / ".git").exists() and not (d / "HEAD").exists():
            continue
        slug = repo_slug(d)
        try:
            ref = default_ref(d)
            history = read_history(d, ref)
            profile = repo_profile(d, ref)
        except RuntimeError as e:
            out["repos"][slug] = {"error": str(e)}
            continue
        classified = [classify(d, slug, c) for c in history]
        ok = [t for t in classified if not t["reject"]]
        rejects = Counter(r for t in classified for r in t["reject"])
        modes = {"git": [t for t in ok if t["linkage"] == "git"], "provisional": ok}
        verified = None
        if slug in linkage:
            verified = []
            for t in ok:
                vi = verified_issues(slug, t, linkage)
                if vi:
                    verified.append({**t, "issues": vi, "linkage": "verified"})
            modes["verified"] = verified
        repo_out = {**profile, "permissive": all(x in PERMISSIVE for x in profile["licence"].split("+")),
                    "default_ref": ref, "first_parent_commits_since": len(history),
                    "reject_reasons": dict(sorted(rejects.items())),
                    "qualifying_counts": {m: len(ts) for m, ts in modes.items()}, "windows": {}}
        for mode, ts in modes.items():
            windows = scan_windows(ts)
            best = best_non_overlapping(windows)[:MAX_WINDOWS_PER_REPO_REPORTED]
            near = [] if best else sorted(windows, key=lambda w: (-w["overlap_tickets"], w["span_days"]))[:1]
            repo_out["windows"][mode] = {
                "n_windows_scanned": len(windows),
                "n_passing": sum(w["passes_span"] and w["passes_overlap"] for w in windows),
                "n_passing_span_only": sum(w["passes_span"] for w in windows),
                "n_passing_overlap_only": sum(w["passes_overlap"] for w in windows),
                "best": [_window_detail(w, ts) for w in best],
                "nearest_miss": [_window_detail(w, ts) for w in near],
            }
        out["repos"][slug] = repo_out
        print(f"{slug:40s} {profile['licence']:12s} {profile['language']:5s} commits={len(history):4d} "
              f"q={repo_out['qualifying_counts']} pass={ {m: v['n_passing'] for m, v in repo_out['windows'].items()} }",
              file=sys.stderr)
    Path(args.out).write_text(json.dumps(out, indent=1) + "\n")


def _window_detail(w: dict, ts: list[dict]) -> dict:
    tickets = ts[w["start"]:w["start"] + WINDOW_SIZE]
    return {**{k: w[k] for k in ("span_days", "overlap_tickets", "overlap_ratio", "passes_span", "passes_overlap")},
            "first": tickets[0]["merge_date"], "last": tickets[-1]["merge_date"],
            "tickets": [{"sha": t["sha"], "merge_date": t["merge_date"], "subject": t["subject"], "issues": t["issues"],
                         "pr": t["pr"], "linkage": t["linkage"], "overlaps_earlier": t["sha"][:10] in w["overlapping"],
                         "files": t["files"]} for t in tickets]}


def _api_calls_so_far() -> int:
    return len(API_CALLS_FILE.read_text().splitlines()) if API_CALLS_FILE.exists() else 0


def verify(args) -> None:
    """Batch-verify PR->closing-issue linkage and issue state with GitHub GraphQL, 1 call per API_MIN_INTERVAL_S."""
    linkage = load_linkage()
    budget = min(args.max_calls, API_MAX_CALLS_TOTAL - _api_calls_so_far())
    for slug in args.repos.split(","):
        d = Path(args.repos_dir) / slug.replace("/", "__")
        ref = default_ref(d)
        ok = [t for t in (classify(d, slug, c) for c in read_history(d, ref)) if not t["reject"]]
        cache = linkage.setdefault(slug, {"pr_closes": {}, "issues": {}})
        prs = sorted({t["pr"] for t in ok if t["pr"] is not None} - {int(k) for k in cache["pr_closes"]})
        issues = sorted({i for t in ok for i in t["issues"]} - {int(k) for k in cache["issues"]})
        owner, name = slug.split("/")
        jobs = [("pr", n) for n in prs] + [("issue", n) for n in issues]
        for b in range(0, len(jobs), GRAPHQL_BATCH):
            if budget <= 0:
                print("API budget exhausted", file=sys.stderr)
                LINKAGE_FILE.write_text(json.dumps(linkage, indent=1, sort_keys=True) + "\n")
                return
            batch = jobs[b:b + GRAPHQL_BATCH]
            parts = []
            for kind, n in batch:
                if kind == "pr":
                    parts.append(f"p{n}: pullRequest(number: {n}) {{ merged closingIssuesReferences(first: 10) "
                                 f"{{ nodes {{ number state repository {{ nameWithOwner }} }} }} }}")
                else:
                    parts.append(f"i{n}: issueOrPullRequest(number: {n}) {{ __typename ... on Issue {{ state }} }}")
            query = f'query {{ repository(owner: "{owner}", name: "{name}") {{ {" ".join(parts)} }} }}'
            res = subprocess.run(["gh", "api", "graphql", "-f", f"query={query}"], capture_output=True, text=True)
            with API_CALLS_FILE.open("a") as f:
                f.write(f"{dt.datetime.now(dt.timezone.utc).isoformat()} graphql {slug} {len(batch)} rc={res.returncode}\n")
            budget -= 1
            payload = json.loads(res.stdout or "{}")
            repo_data = (payload.get("data") or {}).get("repository")
            if repo_data is None:
                print(f"{slug}: call failed, nothing cached: {res.stderr.strip()[:200]}", file=sys.stderr)
                continue
            # A partial error (rc=1) is normal: a "(#N)" that names an issue or another repo's PR resolves to null.
            for kind, n in batch:
                node = repo_data.get(f"p{n}" if kind == "pr" else f"i{n}")
                if kind == "pr":
                    closes = []
                    if node and node.get("merged"):
                        closes = sorted(x["number"] for x in node["closingIssuesReferences"]["nodes"]
                                        if x["state"] == "CLOSED" and x["repository"]["nameWithOwner"].lower() == slug.lower())
                    cache["pr_closes"][str(n)] = closes
                else:
                    if node is None:
                        cache["issues"][str(n)] = "MISSING"
                    elif node["__typename"] != "Issue":
                        cache["issues"][str(n)] = "PULL_REQUEST"
                    else:
                        cache["issues"][str(n)] = f"{node['state']}_ISSUE"
            time.sleep(API_MIN_INTERVAL_S)
        LINKAGE_FILE.write_text(json.dumps(linkage, indent=1, sort_keys=True) + "\n")
        print(f"verified {slug}: {len(prs)} PRs, {len(issues)} issues; calls so far {_api_calls_so_far()}", file=sys.stderr)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("mine")
    m.add_argument("--repos-dir", default=str(REPOS_DIR))
    m.add_argument("--out", default=str(WORK / "candidates.json"))
    v = sub.add_parser("verify")
    v.add_argument("--repos-dir", default=str(REPOS_DIR))
    v.add_argument("--repos", required=True)
    v.add_argument("--max-calls", type=int, default=50)
    args = ap.parse_args()
    {"mine": mine, "verify": verify}[args.cmd](args)


if __name__ == "__main__":
    main()
