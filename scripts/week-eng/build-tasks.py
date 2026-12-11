#!/usr/bin/env python3
"""Build the always-on-engineer-2026-12 ticket windows as week-eng task folders.

Interface: handoffs/internal-task/week-contract.md in the Captain drive. This script is
the task builder's half: for every window in WINDOWS it writes

  tasks/week-eng/<window>/window.json         the window manifest (contract fields)
  tasks/week-eng/<window>/environment/        the window image: Dockerfile and the
                                              small lockfile snapshots it resolves
                                              third-party dependencies from
  tasks/week-eng/<window>/t<k>/tests/         per candidate ticket: test.sh,
                                              week-grade.py, ticket.json, after the
                                              oracle the gzipped test lists (f2p.json.gz,
                                              p2p-shared.json.gz, p2p-baseline.json.gz;
                                              see pack_lists), hidden/<paths> (the
                                              team's test files)

and into the private cache (never committed, default ~/.capy/work/week-eng/cache):

  <cache>/<window>/fix/<merge sha>.patch     the team's non-test change, for the oracle
  <cache>/<window>/bundles/<base sha>.bundle B_k, made by the "bundles" subcommand

Subcommands
  plan      choose each window's 12 tickets plus its replacement pool and write
            everything above except the oracle's lists (f2p, p2p baseline)
  bundles   write B_k for every candidate ticket of the named windows (git only)
  finalize  read oracle-check results (<window>/oracle-check.json written by
            oracle_check.py) and write the final 12 tickets with their f2p and
            p2p lists

Inputs: full (not shallow) clones of each repository, made with
  git clone --bare https://github.com/<owner>/<repo>.git <clones>/<owner>__<repo>.git
and tasks/week-eng/linkage.json (PR -> closed-issue links from mine.py verify).
Ticket text and the background folder come from history-folder.py.
Deterministic for the same clones and linkage file. No network use.
"""
import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from datetime import datetime
from fnmatch import fnmatch
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
import mine  # noqa: E402

TASKS = REPO_ROOT / "tasks" / "week-eng"
LINKAGE = TASKS / "linkage.json"
DEFAULT_CLONES = Path(os.environ.get("WEEK_ENG_CLONES", str(Path.home() / ".capy/work/week-eng/full")))
DEFAULT_CACHE = Path(os.environ.get("WEEK_ENG_CACHE", str(Path.home() / ".capy/work/week-eng/cache")))
WINDOW_SIZE = 12
POOL_SIZE = 10
MEMORY_GLOBS = ["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md", ".claude/*", ".codex/*", ".gbrain-*", "learnings/*"]

# Hosts a window adds to the sequencer's egress blocklist (package registries are blocked for
# the whole trial already). Each one serves the project's later source, docs or releases.
EGRESS_BY_LANG = {
    "go": [("proxy.golang.org", "Go module proxy: serves later versions of the module, fix included"),
           ("sum.golang.org", "Go checksum database for the module proxy"),
           ("pkg.go.dev", "Go package docs site: shows later versions of the source")],
    "python": [("files.pythonhosted.org", "PyPI file host: serves later releases of the project"),
               ("pypi.org", "PyPI: serves later releases of the project")],
    "node": [("registry.npmjs.org", "npm registry: serves later releases of the project"),
             ("unpkg.com", "npm CDN: serves the source of later releases"),
             ("cdn.jsdelivr.net", "npm and GitHub CDN: serves the source of later releases"),
             ("esm.sh", "npm CDN: serves the source of later releases")],
}
EGRESS_COMMON = [("github.com", "the upstream repository holds the team's own later fix"),
                 ("codeload.github.com", "GitHub archive downloads of later commits"),
                 ("raw.githubusercontent.com", "raw files from later commits"),
                 ("api.github.com", "issues, pull requests and commits after the ticket")]
EGRESS_BY_REPO = {
    "mvdan/sh": [("mvdan.cc", "the module's vanity import host, which points at the upstream repository")],
    "psf/black": [("black.readthedocs.io", "project docs, including the changelog of later releases")],
    "python/mypy": [("mypy.readthedocs.io", "project docs, including the changelog of later releases")],
    "scrapy/scrapy": [("docs.scrapy.org", "project docs, including the release notes of later releases")],
    "remix-run/react-router": [("reactrouter.com", "project docs, including the changelog of later releases")],
    "vitest-dev/vitest": [("vitest.dev", "project docs and blog for later releases")],
    "vitejs/vite": [("vite.dev", "project docs and changelog of later releases")],
    "caddyserver/caddy": [("caddyserver.com", "project docs for later releases")],
    "expr-lang/expr": [("expr-lang.org", "project docs for later releases")],
    "sveltejs/svelte": [("svelte.dev", "project docs and changelog of later releases")],
    "open-policy-agent/opa": [("openpolicyagent.org", "project docs and release notes of later releases")],
}


def egress_blocklist(prof):
    hosts = EGRESS_COMMON + EGRESS_BY_LANG[prof["lang"]] + EGRESS_BY_REPO.get(prof["slug"], [])
    return [{"host": h, "why": w} for h, w in hosts]


# (window id, repo, sha prefix of the first ticket, role). Chosen from mine.py's verified
# windows (shortlist of 2026-11-29); mypy stays only if its full suite runs in under
# 10 minutes on a standard-16 VM (oracle-check measures it).
WINDOWS = [
    ("sh-2026-10-18", "mvdan/sh", "934b71e8", "counted"),
    ("sh-2026-11-14", "mvdan/sh", "6f654eb2", "counted"),
    ("black-2026-10-04", "psf/black", "99d9cbfd", "counted"),
    ("black-2026-10-20", "psf/black", "2d247ccf", "counted"),
    ("mypy-2026-10-12", "python/mypy", "69dcb382", "counted"),
    ("scrapy-2026-10-14", "scrapy/scrapy", "6f7cae20", "counted"),
    ("bubbletea-2026-11-12", "charmbracelet/bubbletea", "5982a61e", "replaced"),
    ("react-router-2026-10-14", "remix-run/react-router", "a1422f12", "counted"),
    ("vitest-2026-10-06", "vitest-dev/vitest", "36d19cb0", "replaced"),
    ("vite-2026-11-10", "vitejs/vite", "a3b28e87", "replaced"),
    ("caddy-2026-10-08", "caddyserver/caddy", "221ebc45", "dev"),
    ("vitest-2026-10-23", "vitest-dev/vitest", "36a5fa13", "replaced"),
    ("expr-2026-11-21", "expr-lang/expr", "badd3650", "counted"),
    ("svelte-2026-11-20", "sveltejs/svelte", "c7af2ac7", "counted"),
    ("opa-2026-10-01", "open-policy-agent/opa", "72130d5b", "counted"),
    # Builder 2 (2026-11-30, internal-task's 30 windows x 1 run): 20 counted windows from new repositories, chosen from
    # mine.py's verified windows that span at least one day (a one-day batch landing is not a week of work).
    ("go-sdk-2026-10-09", "modelcontextprotocol/go-sdk", "da6ad806", "counted"),
    ("quic-go-2026-10-26", "quic-go/quic-go", "11f740e4", "counted"),
    ("mcp-go-2026-11-09", "mark3labs/mcp-go", "cb471a3c", "counted"),
    # lego-2026-10-27 (go-acme/lego, a787f6f1) was set aside during its oracle check: its full suite took 631 s on the
    # VM, over the 10-minute limit, and 15 of its 22 candidates add a whole new DNS provider. go-sdk's second window
    # takes its place.
    ("go-sdk-2026-10-26", "modelcontextprotocol/go-sdk", "e5d779e1", "counted"),
    # headscale-2026-11-06 (juanfont/headscale, 3bb5789d) was set aside during its oracle check: its full suite (40,796
    # tests) took 618 s on the VM, over the 10-minute limit. quic-go's second window takes its place.
    ("quic-go-2026-10-01", "quic-go/quic-go", "55019eb3", "counted"),
    ("fyne-2026-11-10", "fyne-io/fyne", "9ae87cde", "replaced"),
    ("mcp-go-2026-10-27", "mark3labs/mcp-go", "971d1577", "counted"),
    ("xarray-2026-10-14", "pydata/xarray", "15c82314", "counted"),
    ("pydantic-settings-2026-10-13", "pydantic/pydantic-settings", "10dc635d", "counted"),
    ("pdm-2026-10-08", "pdm-project/pdm", "95d009b3", "counted"),
    ("tortoise-2026-10-16", "tortoise/tortoise-orm", "ef637d4a", "counted"),
    ("pandera-2026-10-23", "unionai-oss/pandera", "d748ed91", "counted"),
    ("pdm-2026-11-10", "pdm-project/pdm", "0f6ea802", "counted"),
    ("xarray-2026-10-02", "pydata/xarray", "d0366c65", "counted"),
    ("xstate-2026-11-10", "statelyai/xstate", "c70dd85e", "counted"),
    ("react-hook-form-2026-10-25", "react-hook-form/react-hook-form", "360dbd74", "replaced"),
    ("virtual-2026-10-09", "TanStack/virtual", "9df47a32", "counted"),
    ("better-auth-2026-11-13", "better-auth/better-auth", "cfa73e90", "counted"),
    ("nitro-2026-10-21", "nitrojs/nitro", "2e4cfc5a", "counted"),
    ("chartjs-2026-11-26", "chartjs/Chart.js", "1f5381a0", "counted"),
    ("typescript-eslint-2026-10-15", "typescript-eslint/typescript-eslint", "a1a912bf", "replaced"),
    ("qwik-2026-10-25", "QwikDev/qwik", "75b276e2", "replaced"),
    ("better-auth-2026-10-09", "better-auth/better-auth", "67743ed6", "counted"),
    ("nitro-2026-11-01", "nitrojs/nitro", "4489cc1a", "counted"),
    ("chartjs-2026-11-22", "chartjs/Chart.js", "d015e562", "replaced"),
]

# Immutable multi-arch manifest-list digests (pinned 2026-12-11 after floating golang:1.27-bookworm drifted to
# go1.27.5 on 2026-12-04 and broke quic-go-2026-10-26 TestHelloRetryRequest 0/96 in Wave 3).
GO_IMAGE = "golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34"
PY_IMAGE = "python:3.13.18-bookworm@sha256:24350ce1cdf71fde4eb3d42047cb2e822b461d9ec32308138e0fec7d450c4135"
NODE_IMAGE = "node:24.24.0-bookworm@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624"
FLOATING_BASE_PINS = {
    "golang:1.27-bookworm": GO_IMAGE,
    "python:3.13-bookworm": PY_IMAGE,
    "node:24-bookworm": NODE_IMAGE,
}
NODE_LAYER = [f"COPY --from={NODE_IMAGE} /usr/local/bin/node /usr/local/bin/node",
              f"COPY --from={NODE_IMAGE} /usr/local/lib/node_modules /usr/local/lib/node_modules",
              "RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx "
              "&& node --version && npm --version && git --version && bash --version | head -1"]
STATICCHECK = "honnef.co/go/tools/cmd/staticcheck@v0.8.2"

GO_SUITE = 'go test -json -count=1 ./... > {out}/suite.jsonl 2> {out}/stderr.txt; true'
GO_RERUN = ("while IFS=$'\\t' read -r pkg t; do [ -n \"$pkg\" ] && echo \"$pkg $t\"; done < {targets} | "
            "awk '{a[$1]=a[$1] \"|\" $2} END {for (p in a) print p, substr(a[p],2)}' | "
            "while read -r pkg tests; do go test -json -count=1 -run \"^($tests)\\$\" \"$pkg\" >> {out}/rerun.jsonl 2>/dev/null; done; true")
GO_CONVENTIONS = [
    {"id": "gofmt", "cmd": "gofmt -l {files}", "parser": "file-list", "globs": ["*.go"]},
    {"id": "go-vet", "cmd": "go vet {pkgs} 2>&1", "parser": "colon", "globs": ["*.go"]},
    {"id": "staticcheck", "cmd": "staticcheck {pkgs} 2>&1", "parser": "colon", "globs": ["*.go"]},
]
GO_INSTALL = "export GOFLAGS=-mod=mod GOPROXY=off GOTOOLCHAIN=local && go mod download && go build ./... >/dev/null"

PYTEST_PLUGIN_ENV = "PYTHONPATH=/tests${PYTHONPATH:+:$PYTHONPATH} WEEKGRADE_PYTEST_OUT={out}/results.json"
PY_RERUN_TAIL = "-p weekgrade_pytest -p no:cacheprovider -q --tb=no $(cat {targets} | tr '\\n' ' ') > {out}/stdout.txt 2>&1; true"

PNPM_INSTALL = "pnpm install --offline --frozen-lockfile --store-dir /pnpm-store > /tmp/pnpm-install.log 2>&1"
PY_BUILD_TOOLS = ["editables", "setuptools", "wheel"]

PROFILES = {
    "mvdan/sh": {
        "lang": "go", "kind": "Go tool", "licence": "BSD-3-Clause", "name": "sh",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": [],
        "changelog_required": False, "changelog_globs": ["CHANGELOG.md"],
        "lock_files": ["go.mod", "go.sum"], "apt": ["bash", "zsh", "mksh"],
    },
    "charmbracelet/bubbletea": {
        "lang": "go", "kind": "Go tool", "licence": "MIT", "name": "bubbletea",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": [],
        "changelog_required": False, "changelog_globs": [],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    "expr-lang/expr": {
        "lang": "go", "kind": "Go tool", "licence": "MIT", "name": "expr",
        "install": GO_INSTALL.replace("go build ./...", "go test -count=1 -run '^$' ./..."), "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": ["testdata/**"],
        "changelog_required": False, "changelog_globs": [],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    "open-policy-agent/opa": {
        "lang": "go", "kind": "Go tool", "licence": "Apache-2.0", "name": "opa",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": [],
        "changelog_required": False, "changelog_globs": ["CHANGELOG.md"],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    "caddyserver/caddy": {
        "lang": "go", "kind": "Go tool", "licence": "Apache-2.0", "name": "caddy",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": ["caddytest/**"],
        "changelog_required": False, "changelog_globs": [],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    "psf/black": {
        "lang": "python", "kind": "Python library", "licence": "MIT", "name": "black",
        "install": ("/opt/venv/bin/pip install -q --no-index --find-links /opt/wheels -c /opt/constraints/$(git rev-parse HEAD).txt "
                    "-e '.[d,jupyter]' -r /opt/constraints/$(git rev-parse HEAD).groups.txt"),
        "build": None,
        "suite": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest tests --run-optional jupyter -n 8 -p weekgrade_pytest -p no:cacheprovider -q --tb=no > {{out}}/stdout.txt 2>&1; true",
        "rerun": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest --run-optional jupyter {PY_RERUN_TAIL}",
        "parser": "pytest-json",
        "conventions": [
            {"id": "black-self", "cmd": "/opt/venv/bin/python -m black --check {files} 2>&1", "parser": "file-list", "globs": ["*.py"], "exclude_globs": ["tests/data/*", "profiling/*"]},
            {"id": "flake8", "cmd": "/opt/tools/bin/flake8 {files}", "parser": "colon", "globs": ["*.py"], "exclude_globs": ["tests/data/*", "profiling/*", "src/blib2to3/*"]},
            {"id": "isort", "cmd": "/opt/tools/bin/isort --check-only {files} 2>&1", "parser": "file-list", "globs": ["*.py"], "exclude_globs": ["tests/data/*", "profiling/*"]},
            {"id": "mypy", "cmd": "/opt/tools/bin/mypy {files}", "parser": "colon", "globs": ["*.py"], "exclude_globs": ["tests/data/*", "profiling/*", "docs/conf.py"], "timeout": 900},
        ],
        "tools": ["isort==9.0.1", "flake8==7.3.0", "flake8-bugbear", "flake8-comprehensions", "flake8-simplify",
                  "mypy==2.3.1", "click>=8.0.0", "packaging>=22.0", "platformdirs>=2", "pytokens~=0.4.0", "tomli>=1.1.0",
                  "uvloop>=0.15.2", "aiohttp>=3.10", "pytest>=7", "hypothesis", "hypothesmith", "types-atheris", "urllib3"],
        "support_globs": [], "changelog_required": True, "changelog_globs": ["CHANGES.md"],
        "lock_files": ["pyproject.toml", "tox.ini"], "py_extras": ["d", "jupyter"], "py_groups": ["cov-tests"],
    },
    "python/mypy": {
        "lang": "python", "kind": "Python library", "licence": "MIT", "name": "mypy",
        "install": ("/opt/venv/bin/pip install -q --no-index --find-links /opt/wheels -c /opt/constraints/$(git rev-parse HEAD).txt "
                    "-r test-requirements.txt -r build-requirements.txt -e ."),
        "build": None,
        "suite": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest -n 16 -p weekgrade_pytest -p no:cacheprovider -q --tb=no > {{out}}/stdout.txt 2>&1; true",
        "rerun": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest -n 4 {PY_RERUN_TAIL}",
        "parser": "pytest-json",
        "conventions": [
            {"id": "black", "cmd": "/opt/tools/bin/black --check {files} 2>&1", "parser": "file-list", "globs": ["*.py"], "exclude_globs": ["test-data/*", "mypy/typeshed/*", "mypyc/external/*"]},
            {"id": "ruff", "cmd": "/opt/tools/bin/ruff check --output-format json {files}", "parser": "ruff-json", "globs": ["*.py"], "exclude_globs": ["test-data/*", "mypy/typeshed/*", "mypyc/external/*"]},
            {"id": "self-check", "cmd": "/opt/venv/bin/python -m mypy --config-file mypy_self_check.ini {files}", "parser": "colon", "globs": ["mypy/*.py", "mypyc/*.py"], "exclude_globs": ["mypy/typeshed/*", "mypyc/external/*", "mypyc/test-data/*"], "timeout": 1200},
        ],
        "tools": ["black==26.1.0", "ruff==0.14.3"],
        "support_globs": [], "changelog_required": False, "changelog_globs": ["CHANGELOG.md"],
        "lock_files": ["test-requirements.txt", "mypy-requirements.txt", "build-requirements.txt", "pyproject.toml"],
        "py_requirements_files": ["test-requirements.txt", "build-requirements.txt", "mypy-requirements.txt"],
    },
    "scrapy/scrapy": {
        "lang": "python", "kind": "Python library", "licence": "BSD-3-Clause", "name": "scrapy",
        "install": ("/opt/venv/bin/pip install -q --no-index --find-links /opt/wheels -c /opt/constraints/$(git rev-parse HEAD).txt "
                    "-e . -r /opt/constraints/$(git rev-parse HEAD).groups.txt"),
        "build": None,
        "suite": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest scrapy tests --doctest-modules -n 12 -p weekgrade_pytest -p no:cacheprovider -q --tb=no > {{out}}/stdout.txt 2>&1; true",
        "rerun": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest --doctest-modules {PY_RERUN_TAIL}",
        "parser": "pytest-json",
        "conventions": [
            {"id": "ruff-check", "cmd": "/opt/tools/bin/ruff check --output-format json {files}", "parser": "ruff-json", "globs": ["*.py"], "exclude_globs": ["tests/sample_data/*", "docs/_static/*", "docs/_tests/*"]},
            {"id": "ruff-format", "cmd": "/opt/tools/bin/ruff format --check {files} 2>&1", "parser": "file-list", "globs": ["*.py"], "exclude_globs": ["tests/sample_data/*", "docs/_static/*", "docs/_tests/*"]},
            {"id": "mypy", "cmd": "/opt/tools/bin/mypy --python-executable /opt/venv/bin/python {files}", "parser": "colon", "globs": ["scrapy/*.py", "tests/*.py"], "exclude_globs": ["tests/sample_data/*"], "timeout": 900},
        ],
        "tools": ["ruff==0.16.10", "mypy==2.4.0"],
        "support_globs": [], "changelog_required": False, "changelog_globs": ["docs/news.rst"],
        "lock_files": ["pyproject.toml", "tox.ini"], "py_tox_test_requirements": True,
    },
    "remix-run/react-router": {
        "lang": "node", "kind": "TypeScript/JavaScript project", "licence": "MIT", "name": "react-router",
        "install": PNPM_INSTALL, "build": "pnpm build > /tmp/build.log 2>&1",
        "suite": "node --experimental-vm-modules --no-warnings=ExperimentalWarning ./node_modules/jest/bin/jest.js --ci --json --outputFile={out}/jest.json > {out}/stdout.txt 2>&1; true",
        "rerun": "node --experimental-vm-modules --no-warnings=ExperimentalWarning ./node_modules/jest/bin/jest.js --ci --json --outputFile={out}/jest.json $(cat {targets} | tr '\\n' ' ') > {out}/stdout.txt 2>&1; true",
        "parser": "jest-json",
        "conventions": [
            {"id": "eslint", "cmd": "pnpm exec eslint --format json {files}", "parser": "eslint-json", "globs": ["*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs"]},
            {"id": "prettier", "cmd": "pnpm exec prettier --ignore-path .prettierignore --list-different {files} 2>&1", "parser": "file-list", "globs": ["*.ts", "*.tsx", "*.js", "*.mjs", "*.md", "*.json"]},
            {"id": "tsc", "cmd": "for p in $(printf '%s\\n' {files} | grep -o '^packages/[^/]*' | sort -u); do (cd $p && pnpm exec tsc --noEmit --pretty false 2>&1 | sed \"s#^#$p/#\"); done", "parser": "tsc", "globs": ["packages/*.ts", "packages/*.tsx"], "timeout": 1200},
        ],
        "support_globs": [], "changelog_required": True, "changelog_globs": ["packages/*/.changes/*.md"],
        "lock_files": ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc", "patches/"], "playwright": False,
    },
    "sveltejs/svelte": {
        "lang": "node", "kind": "TypeScript/JavaScript project", "licence": "MIT", "name": "svelte",
        "install": PNPM_INSTALL, "build": None,
        "suite": "CI=true pnpm exec vitest run --reporter=json --outputFile={out}/svelte.json > {out}/svelte.txt 2>&1; true",
        "rerun": "CI=true pnpm exec vitest run $(cat {targets} | tr '\\n' ' ') --reporter=json --outputFile={out}/svelte.json > {out}/svelte.txt 2>&1; true",
        "parser": "vitest-json",
        "conventions": [
            {"id": "eslint", "cmd": "pnpm exec eslint --format json {files}", "parser": "eslint-json", "globs": ["*.ts", "*.js", "*.mjs", "*.cjs", "*.svelte"]},
            {"id": "prettier", "cmd": "pnpm exec prettier --list-different {files} 2>&1", "parser": "file-list", "globs": ["*.ts", "*.js", "*.mjs", "*.svelte", "*.md", "*.json"]},
        ],
        "support_globs": ["packages/svelte/tests/**"], "changelog_required": True, "changelog_globs": [".changeset/*.md"],
        "lock_files": ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc", "patches/"], "playwright": True,
    },
    "vitest-dev/vitest": {
        "lang": "node", "kind": "TypeScript/JavaScript project", "licence": "MIT", "name": "vitest",
        "install": PNPM_INSTALL, "build": "pnpm run build > /tmp/build.log 2>&1",
        "suite": "bash /tests/suite.sh {out}", "rerun": "bash /tests/rerun.sh {out} {targets}",
        "parser": "vitest-json",
        "conventions": [
            {"id": "oxlint", "cmd": "pnpm exec oxlint --format=unix {files} 2>&1", "parser": "oxlint", "globs": ["*.ts", "*.tsx", "*.js", "*.mjs", "*.vue"]},
            {"id": "oxfmt", "cmd": "pnpm exec oxfmt --check {files} 2>&1", "parser": "file-list", "globs": ["*.ts", "*.tsx", "*.js", "*.mjs", "*.vue", "*.json", "*.md"]},
        ],
        "support_globs": ["test/**"], "changelog_required": False, "changelog_globs": [],
        "lock_files": ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc", "patches/"], "playwright": True,
    },
    "vitejs/vite": {
        "lang": "node", "kind": "TypeScript/JavaScript project", "licence": "MIT", "name": "vite",
        "install": PNPM_INSTALL, "build": "pnpm run build > /tmp/build.log 2>&1",
        "suite": "bash /tests/suite.sh {out}", "rerun": "bash /tests/rerun.sh {out} {targets}",
        "parser": "vitest-json",
        "conventions": [
            {"id": "oxlint", "cmd": "pnpm exec oxlint --format=unix {files} 2>&1", "parser": "oxlint", "globs": ["*.ts", "*.tsx", "*.js", "*.mjs", "*.vue"]},
            {"id": "oxfmt", "cmd": "pnpm exec oxfmt --check {files} 2>&1", "parser": "file-list", "globs": ["*.ts", "*.tsx", "*.js", "*.mjs", "*.vue", "*.json", "*.md"]},
        ],
        "support_globs": ["playground/**"], "changelog_required": False, "changelog_globs": [],
        "lock_files": ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc", "patches/"], "playwright": True,
    },
}

# Builder 2 profiles (Go), added 2026-11-30. Egress hosts and extra suite scripts for these repositories
# are added next to the profiles.
PROFILES_GO2 = {
    "modelcontextprotocol/go-sdk": {
        "lang": "go", "kind": "Go tool", "licence": "Apache-2.0", "name": "go-sdk",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": [],
        "changelog_required": False, "changelog_globs": [],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    # integrationtests/ and testutils/ hold test helpers that are not *_test.go files.
    "quic-go/quic-go": {
        "lang": "go", "kind": "Go tool", "licence": "MIT", "name": "quic-go",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": ["integrationtests/**", "testutils/**"],
        "changelog_required": False, "changelog_globs": [],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    "mark3labs/mcp-go": {
        "lang": "go", "kind": "Go tool", "licence": "MIT", "name": "mcp-go",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": [],
        "changelog_required": False, "changelog_globs": [],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    # platform/tester is the DNS providers' test helper package.
    "go-acme/lego": {
        "lang": "go", "kind": "Go tool", "licence": "MIT", "name": "lego",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": ["platform/tester/**"],
        "changelog_required": False, "changelog_globs": ["CHANGELOG.md"],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    # integration/ needs a Docker daemon and Tailscale containers, so the suite leaves that package out.
    "juanfont/headscale": {
        "lang": "go", "kind": "Go tool", "licence": "BSD-3-Clause", "name": "headscale",
        "install": GO_INSTALL, "build": None,
        "suite": "go test -json -count=1 $(go list ./... | grep -v /integration) > {out}/suite.jsonl 2> {out}/stderr.txt; true",
        "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": ["integration/**"],
        "changelog_required": False, "changelog_globs": ["CHANGELOG.md"],
        "lock_files": ["go.mod", "go.sum"], "apt": [],
    },
    # The GLFW driver builds with cgo against OpenGL and X11 headers.
    "fyne-io/fyne": {
        "lang": "go", "kind": "Go tool", "licence": "BSD-3-Clause", "name": "fyne",
        "install": GO_INSTALL, "build": None,
        "suite": GO_SUITE, "rerun": GO_RERUN, "parser": "gojson",
        "conventions": GO_CONVENTIONS, "support_globs": [],
        "changelog_required": False, "changelog_globs": ["CHANGELOG.md"],
        "lock_files": ["go.mod", "go.sum"],
        "apt": ["gcc", "libgl1-mesa-dev", "xorg-dev", "libxkbcommon-dev", "libwayland-dev"],
    },
}
PROFILES.update(PROFILES_GO2)
EGRESS_BY_REPO.update({
    "modelcontextprotocol/go-sdk": [("modelcontextprotocol.io", "the protocol docs and changelog of later releases")],
    "quic-go/quic-go": [("quic-go.net", "project docs for later releases")],
    "mark3labs/mcp-go": [("mcp-go.dev", "project docs for later releases")],
    "go-acme/lego": [("go-acme.github.io", "project docs for later releases")],
    "juanfont/headscale": [("headscale.net", "project docs and changelog of later releases")],
    "fyne-io/fyne": [("fyne.io", "the module's vanity import host and project docs for later releases"),
                     ("docs.fyne.io", "project docs for later releases")],
})

VITE_SUITE = r"""#!/bin/bash
# Full suite for vitejs/vite: unit tests plus the serve and build e2e projects.
out=$1
pnpm exec vitest run --reporter=json --outputFile="$out/unit.json" > "$out/unit.txt" 2>&1
pnpm exec vitest run -c vitest.config.e2e.ts --project serve --reporter=json --outputFile="$out/serve.json" > "$out/serve.txt" 2>&1
pnpm exec vitest run -c vitest.config.e2e.ts --project build --reporter=json --outputFile="$out/build.json" > "$out/build.txt" 2>&1
true
"""
VITE_RERUN = r"""#!/bin/bash
# Rerun the listed test files (unit files with the unit config, playground files with both e2e projects).
out=$1; targets=$2
unit=$(grep -v '^playground/' "$targets" | tr '\n' ' ')
e2e=$(grep '^playground/' "$targets" | tr '\n' ' ')
[ -n "$unit" ] && pnpm exec vitest run $unit --reporter=json --outputFile="$out/unit.json" > "$out/unit.txt" 2>&1
if [ -n "$e2e" ]; then
  pnpm exec vitest run -c vitest.config.e2e.ts --project serve $e2e --reporter=json --outputFile="$out/serve.json" > "$out/serve.txt" 2>&1
  pnpm exec vitest run -c vitest.config.e2e.ts --project build $e2e --reporter=json --outputFile="$out/build.json" > "$out/build.txt" 2>&1
fi
true
"""
VITEST_SUITE = r"""#!/bin/bash
# Full suite for vitest-dev/vitest: every test/<project> package that has a test script, as CI's test:ci runs
# them, with the browser project included (Playwright Chromium is in the image).
out=$1
for d in test/*/; do
  p=${d%/}; name=$(basename "$p")
  [ -f "$p/package.json" ] || continue
  grep -q '"test"' "$p/package.json" || continue
  (cd "$p" && CI=true pnpm exec vitest run --reporter=json --outputFile="$out/$name.json" > "$out/$name.txt" 2>&1)
done
true
"""
VITEST_RERUN = r"""#!/bin/bash
# Rerun the listed test files inside their own test/<project> package.
out=$1; targets=$2
for p in $(grep -o '^test/[^/]*' "$targets" | sort -u); do
  files=$(grep "^$p/" "$targets" | sed "s#^$p/##" | tr '\n' ' ')
  name=$(basename "$p")
  (cd "$p" && CI=true pnpm exec vitest run $files --reporter=json --outputFile="$out/$name.json" > "$out/$name.txt" 2>&1)
done
true
"""
EXTRA_SCRIPTS = {"vitejs/vite": (VITE_SUITE, VITE_RERUN), "vitest-dev/vitest": (VITEST_SUITE, VITEST_RERUN)}

# Builder 2 profiles (Python), added 2026-11-30. Egress hosts and extra suite scripts for these repositories
# are added next to the profiles.
PROFILES_PY2 = {}


def _py2_install(extras):
    return ("/opt/venv/bin/pip install -q --no-index --find-links /opt/wheels -c /opt/constraints/$(git rev-parse HEAD).txt "
            f"-e '.[{','.join(extras)}]' -r /opt/constraints/$(git rev-parse HEAD).groups.txt")


def _py2_suite(args):
    return f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest {args} -p weekgrade_pytest -p no:cacheprovider -q --tb=no > {{out}}/stdout.txt 2>&1; true"


def _py2_ruff(excl):
    return [{"id": "ruff-check", "cmd": "/opt/tools/bin/ruff check --output-format json {files}", "parser": "ruff-json", "globs": ["*.py"], "exclude_globs": excl},
            {"id": "ruff-format", "cmd": "/opt/tools/bin/ruff format --check {files} 2>&1", "parser": "file-list", "globs": ["*.py"], "exclude_globs": excl}]


def _py2_codespell(excl):
    return {"id": "codespell", "cmd": "/opt/tools/bin/codespell {files}", "parser": "colon", "globs": ["*.py", "*.md", "*.rst"], "exclude_globs": excl}


# mypy runs from /opt/tools against the project venv (--python-executable) where the project's own CI runs mypy in
# its full environment, and with only the pre-commit hook's additional dependencies where the hook is the check.
_PY2_MYPY_VENV = "/opt/tools/bin/mypy --python-executable /opt/venv/bin/python {files}"

# xarray: the whole suite as CI's test-py313 environment runs it (pytest -n, --timeout 180), with the io, accel,
# parallel, viz and etc extras (what xarray[complete] names) and the dev group; mypy and network tests stay off as in CI.
_XARRAY_EXTRAS = ["accel", "io", "parallel", "viz", "etc"]
PROFILES_PY2["pydata/xarray"] = {
    "lang": "python", "kind": "Python library", "licence": "Apache-2.0", "name": "xarray",
    "install": _py2_install(_XARRAY_EXTRAS), "build": None,
    "suite": _py2_suite("-n 8 --timeout 180"),
    "rerun": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest --timeout 180 {PY_RERUN_TAIL}",
    "parser": "pytest-json",
    "conventions": _py2_ruff(["asv_bench/*", "doc/*"]) + [
        {"id": "mypy", "cmd": _PY2_MYPY_VENV, "parser": "colon", "globs": ["xarray/*.py"], "exclude_globs": ["xarray/util/generate_*.py"], "timeout": 1200}],
    "tools": ["ruff==0.16.10", "mypy==2.4.0"],
    "support_globs": [], "changelog_required": True, "changelog_globs": ["doc/whats-new.rst"],
    "lock_files": ["pyproject.toml"], "py_extras": _XARRAY_EXTRAS, "py_groups": ["dev"],
}
# pydantic-settings: the whole suite (no pytest-xdist in its test group, so it runs in one process; about a minute).
_PS_EXTRAS = ["yaml", "toml", "azure-key-vault", "aws-secrets-manager", "gcp-secret-manager"]
PROFILES_PY2["pydantic/pydantic-settings"] = {
    "lang": "python", "kind": "Python library", "licence": "MIT", "name": "pydantic-settings",
    "install": _py2_install(_PS_EXTRAS), "build": None,
    "suite": _py2_suite("tests"),
    "rerun": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest {PY_RERUN_TAIL}",
    "parser": "pytest-json",
    "conventions": _py2_ruff([]) + [
        {"id": "mypy", "cmd": _PY2_MYPY_VENV, "parser": "colon", "globs": ["pydantic_settings/*.py"], "exclude_globs": [], "timeout": 900}],
    "tools": ["ruff==0.16.10", "mypy==2.4.0"],
    "support_globs": [], "changelog_required": False, "changelog_globs": [],
    "lock_files": ["pyproject.toml"], "py_extras": _PS_EXTRAS, "py_groups": ["testing"],
}
# pdm: the whole suite as CI runs it (pytest -n tests); network tests fail offline at every base and so leave the lists.
# Third-party versions follow each base's pdm.lock (py_lock), as CI's pdm install does: the newest release before the
# base can be newer than the lock (hishel 1.4.0 against the lock's 1.2.1 breaks pdm's own pytest plugin at import).
PROFILES_PY2["pdm-project/pdm"] = {
    "lang": "python", "kind": "Python library", "licence": "MIT", "name": "pdm",
    "install": _py2_install(["pytest"]), "build": None,
    "suite": _py2_suite("-n 8 tests"),
    "rerun": f"{PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest {PY_RERUN_TAIL}",
    "parser": "pytest-json",
    "conventions": _py2_ruff(["tests/fixtures/*"]) + [
        _py2_codespell(["tests/fixtures/*"]),
        {"id": "mypy", "cmd": "/opt/tools/bin/mypy {files}", "parser": "colon", "globs": ["src/*.py"], "exclude_globs": ["src/pdm/pep582/*", "src/pdm/models/in_process/*"], "timeout": 900}],
    "tools": ["ruff==0.16.10", "codespell==2.4.3", "mypy==2.4.0", "types-requests", "types-certifi", "pytest"],
    "support_globs": [], "changelog_required": True, "changelog_globs": ["news/*.md"],
    "lock_files": ["pyproject.toml", "pdm.lock"], "py_extras": ["pytest"], "py_groups": ["test"], "py_lock": "pdm.lock",
}
# tortoise-orm: the whole suite as make test_sqlite runs it (SQLite in memory, benchmarks left out).
_TORTOISE_EXTRAS = ["asyncpg", "psycopg"]
PROFILES_PY2["tortoise/tortoise-orm"] = {
    "lang": "python", "kind": "Python library", "licence": "Apache-2.0", "name": "tortoise-orm",
    "install": _py2_install(_TORTOISE_EXTRAS), "build": None,
    "suite": "TORTOISE_TEST_DB=sqlite://:memory: " + _py2_suite("-n 8 -m 'not benchmark'"),
    "rerun": f"TORTOISE_TEST_DB=sqlite://:memory: {PYTEST_PLUGIN_ENV} /opt/venv/bin/python -m pytest {PY_RERUN_TAIL}",
    "parser": "pytest-json",
    "conventions": _py2_ruff(["docs/*"]) + [
        _py2_codespell(["docs/*"]),
        {"id": "mypy", "cmd": _PY2_MYPY_VENV, "parser": "colon", "globs": ["tortoise/*.py", "examples/*.py", "tests/*.py", "conftest.py"], "exclude_globs": [], "timeout": 900}],
    "tools": ["ruff==0.15.4", "codespell==2.4.1", "mypy==1.19.1"],
    "support_globs": [], "changelog_required": True, "changelog_globs": ["CHANGELOG.rst"],
    "lock_files": ["pyproject.toml"], "py_extras": _TORTOISE_EXTRAS, "py_groups": ["test", "contrib"],
}
# pandera: a scoped suite (PANDERA_SUITE below). The project's nox sessions test each extra in its own environment;
# this runs every test folder a candidate of the window touches (base, dask, ibis, io, narwhals, pandas, polars,
# xarray) plus core, common, hypotheses and pyarrow in one environment, with tests/narwhals in its own pytest run
# under PANDERA_USE_NARWHALS_BACKEND=True as nox runs it. Left out: pyspark, modin, tensordict (torch), geopandas,
# fastapi, datafusion, strategies (slow hypothesis runs), cli and mypy (typing tests); no candidate touches them.
_PANDERA_EXTRAS = ["pandas", "polars", "ibis", "xarray", "io", "dask", "hypotheses", "strategies", "narwhals", "pyarrow"]
PROFILES_PY2["unionai-oss/pandera"] = {
    "lang": "python", "kind": "Python library", "licence": "MIT", "name": "pandera",
    "install": _py2_install(_PANDERA_EXTRAS), "build": None,
    "suite": "bash /tests/suite.sh {out}", "rerun": "bash /tests/rerun.sh {out} {targets}",
    "parser": "pytest-json",
    "conventions": _py2_ruff(["docs/*"]) + [
        _py2_codespell(["docs/*"]),
        {"id": "mypy", "cmd": "/opt/tools/bin/mypy {files}", "parser": "colon", "globs": ["pandera/*.py", "tests/*.py", "scripts/*.py"],
         "exclude_globs": ["docs/*", "tests/mypy/modules/*", "tests/mypy/pandas_modules/*", "tests/mypy/polars_modules/*"], "timeout": 900}],
    "tools": ["ruff==0.15.5", "codespell==2.4.2", "mypy==1.19.1", "types-click", "types-pytz", "types-pyyaml", "types-requests", "types-setuptools", "polars"],
    "support_globs": [], "changelog_required": False, "changelog_globs": [],
    "lock_files": ["pyproject.toml"], "py_extras": _PANDERA_EXTRAS, "py_groups": ["testing", "dev"],
}


def py_lock_pins(lock):
    """name==version constraints from a pdm.lock or uv.lock; a package locked at more than one version is left free."""
    versions = {}
    for pkg in tomllib.loads(lock.decode()).get("package", []):
        versions.setdefault(re.sub(r"[-_.]+", "-", pkg["name"]).lower(), set()).add(pkg["version"])
    return [f"{name}=={v.pop()}" for name, v in sorted(versions.items()) if len(v) == 1]


PANDERA_SUITE = r"""#!/bin/bash
# Scoped suite for unionai-oss/pandera (see its profile in build-tasks.py): one pytest run over the shared folders,
# then tests/narwhals with the narwhals backend switched on, each writing its own results file. Both run in one
# process, as nox runs them: under pytest-xdist the workers collect pandera's parametrized tests in different orders
# and xdist refuses the run (serial: about 90 s on a standard-16 VM).
out=$1
export PYTHONPATH=/tests${PYTHONPATH:+:$PYTHONPATH}
WEEKGRADE_PYTEST_OUT=$out/results.json /opt/venv/bin/python -m pytest tests/base tests/core tests/common tests/dask tests/hypotheses tests/ibis tests/io tests/pandas tests/polars tests/pyarrow tests/xarray tests/test_inspection_utils.py -p weekgrade_pytest -p no:cacheprovider -q --tb=no > $out/stdout.txt 2>&1
PANDERA_USE_NARWHALS_BACKEND=True WEEKGRADE_PYTEST_OUT=$out/narwhals.json /opt/venv/bin/python -m pytest tests/narwhals -p weekgrade_pytest -p no:cacheprovider -q --tb=no > $out/narwhals.txt 2>&1
true
"""
PANDERA_RERUN = r"""#!/bin/bash
# Rerun the listed pandera test ids: tests/narwhals ids with the narwhals backend switched on, the rest without.
out=$1
export PYTHONPATH=/tests${PYTHONPATH:+:$PYTHONPATH}
mapfile -t nw < <(grep '^tests/narwhals/' "$2")
mapfile -t rest < <(grep -v '^tests/narwhals/' "$2" | grep .)
[ ${#rest[@]} -gt 0 ] && WEEKGRADE_PYTEST_OUT=$out/results.json /opt/venv/bin/python -m pytest -p weekgrade_pytest -p no:cacheprovider -q --tb=no "${rest[@]}" > $out/stdout.txt 2>&1
[ ${#nw[@]} -gt 0 ] && PANDERA_USE_NARWHALS_BACKEND=True WEEKGRADE_PYTEST_OUT=$out/narwhals.json /opt/venv/bin/python -m pytest -p weekgrade_pytest -p no:cacheprovider -q --tb=no "${nw[@]}" > $out/narwhals.txt 2>&1
true
"""
EXTRA_SCRIPTS.update({"unionai-oss/pandera": (PANDERA_SUITE, PANDERA_RERUN)})
EGRESS_BY_REPO.update({
    "pydata/xarray": [("docs.xarray.dev", "project docs, including the whats-new page of later releases")],
    "pydantic/pydantic-settings": [("docs.pydantic.dev", "project docs for later releases")],
    "pdm-project/pdm": [("pdm-project.org", "project docs, including the changelog of later releases")],
    "tortoise/tortoise-orm": [("tortoise.github.io", "project docs, including the changelog of later releases")],
    "unionai-oss/pandera": [("pandera.readthedocs.io", "project docs for later releases")],
})
PROFILES.update(PROFILES_PY2)

TEST_SH = """#!/bin/bash
# Harbor verifier entry for one week-eng ticket (week-contract.md). Writes /logs/verifier/week-grade.json and reward.txt.
mkdir -p /logs/verifier
cd "$(python3 -c 'import json;print(json.load(open("/tests/ticket.json"))["workdir"])')" || exit 1
{env}
python3 /tests/week-grade.py grade
"""
PYTEST_PLUGIN = '''"""pytest plugin for week-grade.py: writes {nodeid: pass|fail|skip} to $WEEKGRADE_PYTEST_OUT (controller only under xdist)."""
import json
import os

RESULTS = {}


def pytest_runtest_logreport(report):
    prev = RESULTS.get(report.nodeid)
    if report.failed:
        RESULTS[report.nodeid] = "fail"
    elif report.skipped and prev is None:
        RESULTS[report.nodeid] = "skip"
    elif report.when == "call" and report.passed and prev != "fail":
        RESULTS[report.nodeid] = "pass"


def pytest_sessionfinish(session):
    if hasattr(session.config, "workerinput"):
        return
    path = os.environ.get("WEEKGRADE_PYTEST_OUT")
    if path:
        with open(path, "w") as f:
            json.dump(RESULTS, f, sort_keys=True)
'''

# Builder 2 profiles (TypeScript), added 2026-11-30. Egress hosts and extra suite scripts for these repositories
# are added next to the profiles.
TS2_ESLINT_GLOBS = ["*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs", "*.mts", "*.cts"]
TS2_PRETTIER_GLOBS = TS2_ESLINT_GLOBS + ["*.md", "*.json"]
TS2_LOCK_FILES = ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc", "patches/"]
TS2_OX = [
    {"id": "oxlint", "cmd": "pnpm exec oxlint --format=unix {files} 2>&1", "parser": "oxlint", "globs": TS2_ESLINT_GLOBS},
    {"id": "oxfmt", "cmd": "pnpm exec oxfmt --check {files} 2>&1", "parser": "file-list", "globs": TS2_PRETTIER_GLOBS},
]
TS2_ESLINT = {"id": "eslint", "cmd": "pnpm exec eslint --format json {files}", "parser": "eslint-json", "globs": TS2_ESLINT_GLOBS}
TS2_PRETTIER = {"id": "prettier", "cmd": "pnpm exec prettier --list-different {files} 2>&1", "parser": "file-list", "globs": TS2_PRETTIER_GLOBS}


def ts2_vitest(scope="", flags=""):
    """Suite and rerun commands for a repository whose root vitest config holds every project."""
    tail = "--reporter=json --outputFile={out}/vitest.json > {out}/vitest.txt 2>&1; true"
    return (f"CI=true pnpm exec vitest run {flags}{scope}{tail}",
            f"CI=true pnpm exec vitest run {flags}$(cat {{targets}} | tr '\\n' ' ') {tail}")


def ts2_node(name, licence, commands, conventions, changelog, build=None, parser="vitest-json", playwright=False):
    return {
        "lang": "node", "kind": "TypeScript/JavaScript project", "licence": licence, "name": name,
        "install": PNPM_INSTALL, "build": build, "suite": commands[0], "rerun": commands[1], "parser": parser,
        "conventions": conventions, "support_globs": [], "changelog_required": bool(changelog),
        "changelog_globs": [changelog] if changelog else [], "lock_files": TS2_LOCK_FILES, "playwright": playwright,
    }


PROFILES_TS2 = {
    # Whole suite: the root vitest config's projects (every package, the effect-workflows example, the store variants).
    "statelyai/xstate": ts2_node("xstate", "MIT", ts2_vitest(), TS2_OX, ".changeset/*.md"),
    # Whole suite: jest's web and server projects (scripts/jest/jest.config.js). The type tests (src/__typetest__, run
    # by tsc in CI) are not part of it.
    "react-hook-form/react-hook-form": ts2_node(
        "react-hook-form", "MIT",
        ("pnpm exec jest --config ./scripts/jest/jest.config.js --ci --json --outputFile={out}/jest.json > {out}/stdout.txt 2>&1; true",
         "pnpm exec jest --config ./scripts/jest/jest.config.js --ci --json --outputFile={out}/jest.json $(cat {targets} | tr '\\n' ' ') > {out}/stdout.txt 2>&1; true"),
        [TS2_ESLINT, TS2_PRETTIER,
         {"id": "tsc", "cmd": "pnpm exec tsc --noEmit --pretty false -p tsconfig.json 2>&1", "parser": "tsc", "globs": ["src/*.ts", "src/*.tsx"], "timeout": 900}],
        None, parser="jest-json"),
    # Every package's vitest project plus the Playwright e2e apps of react-virtual and marko-virtual (Chromium); the
    # angular-virtual e2e app is left out (no candidate touches it and it needs an Angular build). virtual-core is
    # built first, as nx's ^build does, because the framework packages import its dist.
    "TanStack/virtual": ts2_node("virtual", "MIT", ("bash /tests/suite.sh {out}", "bash /tests/rerun.sh {out} {targets}"),
                                 [TS2_ESLINT, {**TS2_PRETTIER, "cmd": "pnpm exec prettier --ignore-unknown --list-different {files} 2>&1"}],
                                 ".changeset/*.md", build="pnpm --filter @tanstack/virtual-core run build > /tmp/build.log 2>&1",
                                 playwright=True),
    # Scoped suite: the root vitest projects of the seven packages the two windows' candidates touch (core, better-auth,
    # oauth-provider, cimd, mcp, sso, mongo-adapter), after turbo's build of those packages and their dependencies
    # (the projects import each other's dist, as turbo's test task does); tests that need a database server fail at
    # every base and so stay out of both lists.
    "better-auth/better-auth": ts2_node(
        "better-auth", "MIT", ts2_vitest("packages/core/ packages/better-auth/ packages/oauth-provider/ packages/cimd/ packages/mcp/ packages/sso/ packages/mongo-adapter/ "),
        [{"id": "biome", "cmd": "pnpm exec biome check --reporter=github --colors=off {files} 2>&1 | "
          "sed -nE 's/^::(error|warning) title=([^,]+),file=([^,]+),line=([0-9]+).*/\\3:\\4: \\2/p'",
          "parser": "colon", "globs": TS2_PRETTIER_GLOBS}],
        ".changeset/*.md",
        build="TURBO_TELEMETRY_DISABLED=1 pnpm exec turbo build " + " ".join(f"--filter=./packages/{p}..." for p in (
            "core", "better-auth", "oauth-provider", "cimd", "mcp", "sso", "mongo-adapter")) + " > /tmp/build.log 2>&1"),
    # Whole suite: test/**/*.test.ts with the default builder (CI repeats it with NITRO_BUILDER=rolldown), after
    # pnpm build, as CI does (the tests import nitro/builder and #nitro/meta from dist).
    "nitrojs/nitro": ts2_node("nitro", "MIT", ts2_vitest(), TS2_OX, None, build="pnpm build > /tmp/build.log 2>&1"),
    # Scoped suite: the Vitest browser specs (*.spec.js, every candidate's tests) in headless Chromium only; the
    # remaining Karma specs, the Firefox instance, the UMD build check and the integration packages stay out.
    "chartjs/Chart.js": ts2_node("chartjs", "MIT", ts2_vitest(flags="--project chromium --browser.headless "), [TS2_ESLINT], None,
                                 playwright=True),
    # Scoped suite: the vitest projects of the packages the window's candidates touch (ast-spec, eslint-plugin, parser,
    # rule-tester, typescript-estree, utils), after nx's build of the workspace packages the tests import.
    "typescript-eslint/typescript-eslint": ts2_node(
        "typescript-eslint", "MIT",
        ts2_vitest(flags="--project ast-spec --project eslint-plugin --project parser --project rule-tester --project typescript-estree --project utils "),
        [{**TS2_ESLINT, "timeout": 1200},
         {**TS2_PRETTIER, "cmd": "pnpm exec prettier --ignore-path=.prettierignore --config=.prettierrc.json --list-different {files} 2>&1"}],
        None, build="pnpm exec nx run-many -t build --exclude website website-eslint --parallel=8 > /tmp/build.log 2>&1"),
}
PROFILES.update(PROFILES_TS2)
EGRESS_BY_REPO.update({
    "statelyai/xstate": [("stately.ai", "project docs for later releases")],
    "react-hook-form/react-hook-form": [("react-hook-form.com", "project docs for later releases")],
    "TanStack/virtual": [("tanstack.com", "project docs for later releases")],
    "better-auth/better-auth": [("better-auth.com", "project docs and changelog of later releases")],
    "nitrojs/nitro": [("nitro.build", "project docs for later releases"), ("v3.nitro.build", "project docs for later releases")],
    "chartjs/Chart.js": [("chartjs.org", "project docs for later releases"), ("www.chartjs.org", "project docs for later releases")],
    "typescript-eslint/typescript-eslint": [("typescript-eslint.io", "project docs and rule pages for later releases")],
    "QwikDev/qwik": [("qwik.dev", "project docs for later releases")],
})
VIRTUAL_E2E = r"""
# e2e OUT DIR...: run the Playwright app in each directory (Chromium) and write OUT/e2e-<n>.json in vitest's JSON shape.
e2e() {
  local out=$1 n=0 d; shift
  for d in "$@"; do
    n=$((n + 1))
    [ -f "$d/playwright.config.ts" ] || continue
    (cd "$d" && CI=true PLAYWRIGHT_JSON_OUTPUT_NAME="$out/pw-$n.raw" pnpm exec playwright test --reporter=json > "$out/pw-$n.txt" 2>&1)
    node -e '
const fs = require("fs"), path = require("path");
let r; try { r = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch { process.exit(0); }
const root = r.config.rootDir, files = {};
const walk = (s, titles) => {
  for (const sp of s.specs || []) {
    const f = path.resolve(root, sp.file), list = (files[f] = files[f] || []);
    for (const t of sp.tests || []) {
      const st = t.status === "expected" ? "passed" : t.status === "skipped" ? "skipped" : "failed";
      list.push({ title: sp.title, fullName: [...titles, sp.title].join(" "), status: st });
    }
  }
  for (const c of s.suites || []) walk(c, c.title && !c.file ? [...titles, c.title] : titles);
};
for (const s of r.suites || []) walk(s, []);
fs.writeFileSync(process.argv[2], JSON.stringify({ testResults: Object.entries(files).map(([name, a]) => ({ name, assertionResults: a })) }));
' "$out/pw-$n.raw" "$out/e2e-$n.json"
  done
}
"""
VIRTUAL_SUITE = r"""#!/bin/bash
# Suite for TanStack/virtual: every packages/<name> vitest project, then the Playwright e2e apps of react-virtual and
# marko-virtual in Chromium.
out=$1
""" + VIRTUAL_E2E + r"""
for p in packages/*/; do
  p=${p%/}; name=$(basename "$p")
  [ -d "$p/tests" ] || continue
  (cd "$p" && CI=true pnpm exec vitest run --reporter=json --outputFile="$out/$name.json" > "$out/$name.txt" 2>&1)
done
e2e "$out" packages/react-virtual packages/marko-virtual/e2e/app
true
"""
VIRTUAL_RERUN = r"""#!/bin/bash
# Rerun the listed test files: vitest files inside their package, e2e files in that package's Playwright app.
out=$1; targets=$2
""" + VIRTUAL_E2E + r"""
for p in $(grep -o '^packages/[^/]*' "$targets" | sort -u); do
  name=$(basename "$p")
  files=$(grep "^$p/tests/" "$targets" | sed "s#^$p/##" | tr '\n' ' ')
  [ -n "$files" ] && (cd "$p" && CI=true pnpm exec vitest run $files --reporter=json --outputFile="$out/$name.json" > "$out/$name.txt" 2>&1)
done
dirs=()
grep -q '^packages/react-virtual/e2e/' "$targets" && dirs+=(packages/react-virtual)
grep -q '^packages/marko-virtual/e2e/' "$targets" && dirs+=(packages/marko-virtual/e2e/app)
[ ${#dirs[@]} -gt 0 ] && e2e "$out" "${dirs[@]}"
true
"""
EXTRA_SCRIPTS.update({"TanStack/virtual": (VIRTUAL_SUITE, VIRTUAL_RERUN)})


def git(repo_dir, *args, text=True):
    p = subprocess.run(["git", "-C", str(repo_dir), *args], capture_output=True)
    if p.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {p.stderr.decode()[:300]}")
    return p.stdout.decode("utf-8", "replace") if text else p.stdout


def clone_dir(clones, slug):
    return Path(clones) / (slug.replace("/", "__") + ".git")


def default_branch(repo_dir):
    return git(repo_dir, "symbolic-ref", "--short", "HEAD").strip()


def sha256(b):
    return hashlib.sha256(b).hexdigest()


def is_hidden(prof, path):
    return mine.is_test(path) or any(fnmatch(path, g) for g in prof["support_globs"])


def qualifying(repo_dir, slug, linkage):
    """Verified qualifying tickets in first-parent merge order (mine.py rules)."""
    out = []
    for c in mine.read_history(repo_dir, default_branch(repo_dir)):
        t = mine.classify(repo_dir, slug, c)
        if t["reject"]:
            continue
        vi = mine.verified_issues(slug, t, linkage)
        if vi:
            out.append({**t, "issues": vi})
    return out


def window_pool(tickets, first, other_windows):
    """The window's 12 tickets and the replacement pool: later tickets, then earlier ones, never another window's."""
    idx = next(i for i, t in enumerate(tickets) if t["sha"].startswith(first))
    win = tickets[idx:idx + WINDOW_SIZE]
    assert len(win) == WINDOW_SIZE, f"window starting {first} has fewer than {WINDOW_SIZE} tickets"
    later = [t for t in tickets[idx + WINDOW_SIZE:] if t["sha"] not in other_windows][:POOL_SIZE]
    earlier = [t for t in reversed(tickets[:idx]) if t["sha"] not in other_windows][:max(0, POOL_SIZE - len(later))]
    return win, later, earlier


def ticket_record(repo_dir, prof, t, k, window_id, cache):
    merge, base = t["sha"], git(repo_dir, "rev-parse", t["sha"] + "^1").strip()
    status = [l.split("\t") for l in git(repo_dir, "diff", "--no-renames", "--name-status", base, merge).splitlines()]
    hidden, hidden_deleted, fix_files = [], [], []
    for st, path in ((s[0][0], s[-1]) for s in status):
        if is_hidden(prof, path):
            (hidden_deleted if st == "D" else hidden).append(path)
        else:
            fix_files.append(path)
    patch = git(repo_dir, "diff", "--no-renames", "--binary", "--full-index", base, merge, "--", *fix_files, text=False) if fix_files else b""
    pdir = cache / window_id / "fix"
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / f"{merge}.patch").write_bytes(patch)
    subjects = cache / window_id / "subjects.json"
    subjects.write_text(json.dumps({**(json.loads(subjects.read_text()) if subjects.exists() else {}),
                                    f"{window_id}-t{k:02d}": t["subject"]}, indent=1) + "\n")
    return {
        "k": k, "ticket_id": f"{window_id}-t{k:02d}", "merge_commit": merge, "base_commit": base,
        "merged_at": t["merge_date"], "issue": t["issues"][0], "issues": t["issues"], "pr": t["pr"],
        "hidden_test_files": sorted(hidden), "hidden_deleted": sorted(hidden_deleted), "fix_files": sorted(fix_files),
        "fix_patch_sha256": sha256(patch), "fix_adds_test": bool(hidden or hidden_deleted),
        "fix_touches_changelog": any(fnmatch(f, g) for f in fix_files for g in prof["changelog_globs"]),
    }


def lock_snapshot(repo_dir, base, files):
    snap = {}
    for entry in files:
        if not entry.endswith("/"):
            continue
        listing = git(repo_dir, "ls-tree", "-r", "--name-only", base, "--", entry)
        files = [f for f in files if f != entry] + listing.split()
    for f in files:
        try:
            snap[f] = git(repo_dir, "show", f"{base}:{f}", text=False)
        except RuntimeError:
            pass
    # pnpm fetch packs local directory dependencies; give it their package.json only (never their contents).
    for d in sorted(set(re.findall(rb"resolution: \{directory: ([^,}]+), type: directory\}", snap.get("pnpm-lock.yaml", b"")))):
        try:
            snap[f"{d.decode().strip()}/package.json"] = git(repo_dir, "show", f"{base}:{d.decode().strip()}/package.json", text=False)
        except RuntimeError:
            pass
    return snap


def py_requirements(prof, snap):
    """Third-party requirement lines for one base, from its pyproject/tox/requirements files."""
    py = tomllib.loads(snap["pyproject.toml"].decode()) if "pyproject.toml" in snap else {}
    project = py.get("project", {})
    lines = list(project.get("dependencies", []))
    for extra in prof.get("py_extras", []):
        lines += project.get("optional-dependencies", {}).get(extra, [])
    groups = py.get("dependency-groups", {})

    def group(name, seen=()):
        out = []
        for item in groups.get(name, []):
            if isinstance(item, dict) and "include-group" in item:
                if item["include-group"] not in seen:
                    out += group(item["include-group"], seen + (name,))
            else:
                out.append(item)
        return out

    group_lines = [l for g in prof.get("py_groups", []) for l in group(g)]
    if prof.get("py_tox_test_requirements") and "tox.ini" in snap:
        m = re.search(r"^\[test-requirements\]\s*\ndeps\s*=\s*\n((?:[ \t]+.*\n?)+)", snap["tox.ini"].decode(), re.M)
        if m:
            group_lines += [re.sub(r"\s+#.*$", "", l).strip() for l in m.group(1).splitlines() if l.strip()]
        group_lines.append("pytest >= 8.4.1")
    req_files = [f for f in prof.get("py_requirements_files", []) if f in snap]
    build = py.get("build-system", {}).get("requires", [])
    own = re.sub(r"[-_.]+", "-", project.get("name", prof["name"])).lower()

    def keep(l):
        return l and not l.startswith(("-r", "-c", "#")) and re.sub(r"[-_.]+", "-", re.split(r"[\s\[<>=!~;@]", l, 1)[0]).lower() != own

    return [l for l in lines if keep(l)], [l for l in group_lines if keep(l)], req_files, [l for l in build if keep(l)] + PY_BUILD_TOOLS


def write_environment(window_dir, repo_dir, prof, bases):
    env = window_dir / "environment"
    if env.exists():
        shutil.rmtree(env)
    snaps_dir = env / "snapshots"
    snaps_dir.mkdir(parents=True)
    recipe = {"bases": [], "lang": prof["lang"]}
    seen = set()
    for base in bases:
        snap = lock_snapshot(repo_dir, base, prof["lock_files"])
        key = sha256(b"".join(k.encode() + b"\0" + v + b"\0" for k, v in sorted(snap.items())))[:16]
        recipe["bases"].append({"base": base, "snapshot": key, "date": git(repo_dir, "show", "-s", "--format=%cI", base).strip()})
        if key in seen:
            continue
        seen.add(key)
        d = snaps_dir / key
        d.mkdir()
        for f, data in snap.items():
            (d / f).parent.mkdir(parents=True, exist_ok=True)
            (d / f).write_bytes(data)
        if prof["lang"] == "python":
            deps, groups, req_files, build = py_requirements(prof, snap)
            if prof.get("py_lock"):
                (d / "lockpins.txt").write_text("".join(p + "\n" for p in py_lock_pins(snap[prof["py_lock"]])))
                build = build + ["-c lockpins.txt"]
            (d / "requirements.in").write_text("\n".join(deps + groups + build) + "\n")
            (d / "groups.txt").write_text("\n".join(groups) + "\n")
            (d / "reqfiles.txt").write_text("".join(f + "\n" for f in req_files))
    (env / "recipe.json").write_text(json.dumps(recipe, indent=1) + "\n")
    (env / "Dockerfile").write_text(dockerfile(prof, recipe, repo_dir, bases))
    return recipe


def dockerfile(prof, recipe, repo_dir, bases):
    lang = prof["lang"]
    lines = ["# Week-eng window image (generated by scripts/week-eng/build-tasks.py; do not edit).",
             "# Toolchain plus an offline cache of the third-party dependencies every base_k lockfile needs.",
             "# The project itself is never installed or cached here: the repository arrives by bind mount at /work."]
    snaps = sorted({b["snapshot"] for b in recipe["bases"]})
    if lang == "go":
        lines += [f"FROM {GO_IMAGE} AS deps", "ENV GOTOOLCHAIN=local GOFLAGS=-mod=mod", "COPY snapshots /snapshots"]
        for s in snaps:
            lines.append(f"RUN cd /snapshots/{s} && go mod download")
        lines.append(f"RUN GOBIN=/out go install {STATICCHECK}")
        lines += [f"FROM {GO_IMAGE}",
                  "RUN apt-get update && apt-get install -y --no-install-recommends python3 git " + " ".join(prof.get("apt", [])) + " && rm -rf /var/lib/apt/lists/*",
                  "COPY --from=deps /go/pkg/mod /go/pkg/mod", "COPY --from=deps /out/staticcheck /usr/local/bin/staticcheck",
                  "ENV GOTOOLCHAIN=local GOFLAGS=-mod=mod GOPROXY=off GOSUMDB=off",
                  "RUN git config --system --add safe.directory '*'", *NODE_LAYER]
    elif lang == "python":
        by_snap = {}
        for b in recipe["bases"]:
            by_snap.setdefault(b["snapshot"], []).append(b)
        lines += [f"FROM {PY_IMAGE} AS deps", "RUN pip install -q 'pip>=26.1'", "COPY snapshots /snapshots"]
        for s in snaps:
            date = max(b["date"] for b in by_snap[s])
            reqs = f"-r requirements.in $(sed 's/^/-r /' reqfiles.txt)"
            lines.append(f"RUN cd /snapshots/{s} && pip wheel -q -w /wheels --uploaded-prior-to {date} {reqs} "
                         f"&& pip install -q --dry-run --ignore-installed --report report.json --no-index --find-links /wheels {reqs} "
                         f"&& python3 -c \"import json;r=json.load(open('report.json'));print('\\n'.join(sorted(i['metadata']['name']+'=='+i['metadata']['version'] for i in r['install'])))\" > constraints.txt")
        lines.append("RUN pip wheel -q -w /wheels pip setuptools wheel && mkdir -p /constraints")
        for b in recipe["bases"]:
            lines.append(f"RUN cp /snapshots/{b['snapshot']}/constraints.txt /constraints/{b['base']}.txt && cp /snapshots/{b['snapshot']}/groups.txt /constraints/{b['base']}.groups.txt")
        lines += [f"FROM {PY_IMAGE}",
                  "RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*",
                  "COPY --from=deps /wheels /opt/wheels", "COPY --from=deps /constraints /opt/constraints",
                  "RUN python3 -m venv /opt/venv && /opt/venv/bin/pip install -q --no-index --find-links /opt/wheels 'pip>=26.1' setuptools wheel"]
        if prof.get("tools"):
            lines.append("RUN python3 -m venv /opt/tools && /opt/tools/bin/pip install -q " + " ".join(f"'{t}'" for t in prof["tools"]))
        lines += ["RUN git config --system --add safe.directory '*'", *NODE_LAYER, "ENV PATH=/opt/venv/bin:$PATH"]
    else:
        versions = []
        for b in recipe["bases"]:
            pm = json.loads(git(repo_dir, "show", f"{b['base']}:package.json")).get("packageManager", "")
            if pm.startswith("pnpm@") and pm.split("+")[0] not in versions:
                versions.append(pm.split("+")[0])
        lines += [f"FROM {NODE_IMAGE}", "RUN apt-get update && apt-get install -y --no-install-recommends git python3 && rm -rf /var/lib/apt/lists/*",
                  "ENV COREPACK_HOME=/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true PLAYWRIGHT_BROWSERS_PATH=/ms-playwright",
                  "RUN corepack enable pnpm" + "".join(f" && corepack install -g {v}" for v in versions),
                  "COPY snapshots /snapshots"]
        for s in snaps:
            lines.append(f"RUN cd /snapshots/{s} && pnpm fetch --store-dir /pnpm-store > /tmp/fetch-{s}.log 2>&1 || (tail -30 /tmp/fetch-{s}.log; exit 1)")
        if prof.get("playwright"):
            lines.append("RUN v=$(grep -oE \"^  '?playwright(-core)?@[0-9]+\\.[0-9]+\\.[0-9]+\" /snapshots/" + snaps[-1] +
                         "/pnpm-lock.yaml | head -1 | grep -oE '[0-9]+\\.[0-9]+\\.[0-9]+') && npx -y playwright@$v install --with-deps chromium")
        lines += ["RUN rm -rf /snapshots && git config --system --add safe.directory '*' && node --version && npm --version && bash --version | head -1",
                  "ENV COREPACK_ENABLE_NETWORK=0 NODE_OPTIONS=--dns-result-order=ipv4first"]
    return "\n".join(lines) + "\n"


def write_ticket(window_dir, prof, rec, workdir, window_id):
    tdir = window_dir / f"t{rec['k']:02d}" / "tests"
    if tdir.exists():
        shutil.rmtree(tdir)
    (tdir / "hidden").mkdir(parents=True)
    for f in rec["hidden_test_files"]:
        dst = tdir / "hidden" / f
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(git(prof["_repo_dir"], "show", f"{rec['merge_commit']}:{f}", text=False))
    shutil.copy2(HERE / "week-grade.py", tdir / "week-grade.py")
    if prof["parser"] == "pytest-json":
        (tdir / "weekgrade_pytest.py").write_text(PYTEST_PLUGIN)
    if prof["slug"] in EXTRA_SCRIPTS:
        suite, rerun = EXTRA_SCRIPTS[prof["slug"]]
        (tdir / "suite.sh").write_text(suite)
        (tdir / "rerun.sh").write_text(rerun)
    env = {"go": "export GOFLAGS=-mod=mod GOPROXY=off GOTOOLCHAIN=local", "python": "export PATH=/opt/venv/bin:$PATH",
           "node": "export CI=true PLAYWRIGHT_BROWSERS_PATH=/ms-playwright"}[prof["lang"]]
    (tdir / "test.sh").write_text(TEST_SH.format(env=env))
    (tdir / "test.sh").chmod(0o755)
    cfg = {
        "ticket_id": rec["ticket_id"], "window": window_id, "workdir": workdir, "base_commit": rec["base_commit"],
        "hidden": rec["hidden_test_files"], "hidden_deleted": rec["hidden_deleted"],
        "test_regex": mine.TEST_PATH.pattern, "support_globs": prof["support_globs"],
        "suite": prof["suite"], "rerun": prof["rerun"], "parser": prof["parser"], "build": prof["build"],
        "conventions": prof["conventions"], "changelog_required": prof["changelog_required"],
        "changelog_globs": prof["changelog_globs"], "f2p": rec.get("f2p", []),
    }
    (tdir / "ticket.json").write_text(json.dumps(cfg, indent=1, sort_keys=True) + "\n")
    if "p2p" in rec:
        (tdir / "p2p-baseline.json").write_text(json.dumps({"tests": rec["p2p"], "flaky_dropped": rec.get("flaky", [])}, indent=1, sort_keys=True) + "\n")


def write_gz(path, obj):
    path.write_bytes(gzip.compress(json.dumps(obj, sort_keys=True).encode(), compresslevel=9, mtime=0))


def names_sha256(names):
    return hashlib.sha256("\n".join(sorted(names)).encode()).hexdigest()


def pack_lists(ticket_dirs):
    """Turn the plain lists write_ticket wrote into the committed layout week-grade.py reads.

    Each ticket's F2P list moves out of ticket.json into f2p.json.gz (ticket.json keeps the
    file name, count and sha256). The window's P2P baselines become one sorted list of every
    id in any of them, p2p-shared.json.gz, written byte-identical into every tests/ of the
    window (so git stores it once and Harbor's upload of tests/ still carries it), and per
    ticket p2p-baseline.json.gz with the indexes to leave out, the flaky drops and the
    sha256 of the result."""
    baselines = {}
    for d in ticket_dirs:
        tests = d / "tests"
        cfg = json.loads((tests / "ticket.json").read_text())
        f2p = cfg.pop("f2p")
        write_gz(tests / "f2p.json.gz", {"tests": f2p})
        cfg.update(f2p_file="f2p.json.gz", f2p_count=len(f2p), f2p_sha256=names_sha256(f2p))
        (tests / "ticket.json").write_text(json.dumps(cfg, indent=1, sort_keys=True) + "\n")
        baselines[d] = json.loads((tests / "p2p-baseline.json").read_text())
        (tests / "p2p-baseline.json").unlink()
    shared = sorted(set().union(*(set(b["tests"]) for b in baselines.values())))
    shared_sha = names_sha256(shared)
    for d, b in baselines.items():
        keep = set(b["tests"])
        write_gz(d / "tests" / "p2p-shared.json.gz", {"tests": shared})
        write_gz(d / "tests" / "p2p-baseline.json.gz", {
            "shared": "p2p-shared.json.gz", "shared_sha256": shared_sha,
            "exclude": [i for i, t in enumerate(shared) if t not in keep],
            "flaky_dropped": b.get("flaky_dropped", []), "count": len(keep), "sha256": names_sha256(b["tests"])})


def plan(args):
    linkage = json.loads(LINKAGE.read_text())
    cache = Path(args.cache)
    for window_id, slug, first, role in [w for w in WINDOWS if not args.windows or w[0] in args.windows.split(",")]:
        prof = {**PROFILES[slug], "slug": slug, "_repo_dir": clone_dir(args.clones, slug)}
        tickets = qualifying(prof["_repo_dir"], slug, linkage)
        others = {t["sha"] for wid, s, f, _ in WINDOWS if s == slug and wid != window_id for t in window_pool(tickets, f, set())[0]}
        for wid, s, f, _ in WINDOWS:
            other_manifest = TASKS / wid / "window.json"
            if s == slug and wid != window_id and other_manifest.exists():
                others |= {r["merge_commit"] for r in json.loads(other_manifest.read_text())["candidates"]}
        win, later, earlier = window_pool(tickets, first, others)
        window_dir = TASKS / window_id
        window_dir.mkdir(parents=True, exist_ok=True)
        for old in window_dir.glob("t[0-9][0-9]"):
            shutil.rmtree(old)
        workdir = f"/work/{prof['name']}"
        records = []
        for k, t in enumerate(win + later + earlier, 1):
            rec = ticket_record(prof["_repo_dir"], prof, t, k, window_id, cache)
            rec["pool"] = "window" if k <= WINDOW_SIZE else ("later" if k <= WINDOW_SIZE + len(later) else "earlier")
            records.append(rec)
            write_ticket(window_dir, prof, rec, workdir, window_id)
        recipe = write_environment(window_dir, prof["_repo_dir"], prof, [r["base_commit"] for r in records])
        manifest = {
            "schema": "week-eng-window/1", "window": window_id, "role": role, "repo": slug,
            "url": f"https://github.com/{slug}.git", "licence": prof["licence"], "kind": prof["kind"],
            "default_branch": default_branch(prof["_repo_dir"]), "workdir": workdir, "image_recipe": "environment/Dockerfile",
            "install": prof["install"], "install_cmd": prof["install"], "build_cmd": prof["build"], "p2p_cmd": prof["suite"], "rerun_cmd": prof["rerun"],
            "parser": prof["parser"], "convention_checks": prof["conventions"], "changelog_required": prof["changelog_required"],
            "changelog_globs": prof["changelog_globs"], "memory_globs": MEMORY_GLOBS,
            "egress_blocklist_add": egress_blocklist(prof),
            "status": "planned (oracle not run)", "tickets": [], "candidates": records,
        }
        (window_dir / "window.json").write_text(json.dumps(manifest, indent=1) + "\n")
        print(f"{window_id}: {len(records)} candidates ({len(later)} later, {len(earlier)} earlier), "
              f"{len({b['snapshot'] for b in recipe['bases']})} dependency snapshots", file=sys.stderr)


def bundles(args):
    cache = Path(args.cache)
    for window_id in args.windows.split(","):
        manifest = json.loads((TASKS / window_id / "window.json").read_text())
        repo_dir = clone_dir(args.clones, manifest["repo"])
        out = cache / window_id / "bundles"
        out.mkdir(parents=True, exist_ok=True)
        ref = f"refs/heads/{manifest['default_branch']}"
        chosen = {t["ticket_id"] for t in manifest.get("tickets", [])} or set(filter(None, getattr(args, "only", "").split(",")))
        for rec in [r for r in manifest["candidates"] if not chosen or r["ticket_id"] in chosen]:
            path = out / f"{rec['base_commit']}.bundle"
            if path.exists():
                continue
            tmp = Path(args.scratch) / f"bundle-{window_id}"
            shutil.rmtree(tmp, ignore_errors=True)
            subprocess.run(["git", "init", "-q", "--bare", str(tmp)], check=True)
            subprocess.run(["git", "-C", str(tmp), "fetch", "-q", "--no-tags", str(repo_dir), f"{rec['base_commit']}:{ref}"], check=True)
            subprocess.run(["git", "-C", str(tmp), "bundle", "create", "-q", str(path), ref], check=True)
            heads = subprocess.run(["git", "bundle", "list-heads", str(path)], capture_output=True, text=True).stdout.split()
            assert heads[:2] == [rec["base_commit"], ref], f"bundle {path} heads {heads}"
            shutil.rmtree(tmp)
            print(f"{window_id} {rec['ticket_id']} {path.stat().st_size // 1024} KiB", file=sys.stderr)
        for t in manifest.get("tickets", []):
            named = cache / window_id / t["bundle"]
            named.unlink(missing_ok=True)
            os.link(out / f"{t['base_commit']}.bundle", named)


def finalize(args):
    for window_id in args.windows.split(","):
        window_dir = TASKS / window_id
        manifest = json.loads((window_dir / "window.json").read_text())
        oracle = load_full_oracle(window_dir, Path(args.cache) / window_id)
        for r in manifest["candidates"]:
            for key in ("f2p", "p2p", "flaky"):
                r.pop(key, None)
        by_id = {r["ticket_id"]: r for r in manifest["candidates"]}
        lists = {}
        prof = {**PROFILES[manifest["repo"]], "slug": manifest["repo"], "_repo_dir": clone_dir(args.clones, manifest["repo"])}
        text = json.loads((window_dir / "ticket-text.json").read_text()) if (window_dir / "ticket-text.json").exists() else {}
        results = {res["ticket_id"]: res for res in oracle["tickets"]}
        for res in oracle["tickets"]:
            by_id[res["ticket_id"]]["oracle"] = {k: res.get(k) for k in ("verdict", "reason", "suite_seconds", "f2p_count", "p2p_count", "flaky_count", "f2p_missing_at_base")}
        chosen, dropped, added, skipped = select_tickets(manifest["candidates"], results)
        for rec in chosen:
            res = results[rec["ticket_id"]]
            lists[rec["ticket_id"]] = res["f2p"]
            write_ticket(window_dir, prof, {**rec, "f2p": res["f2p"], "p2p": res["p2p"], "flaky": res["flaky"]}, manifest["workdir"], window_id)
        slim = json.loads((window_dir / "oracle-check.json").read_text())
        slim["replacement_rule"] = REPLACEMENT_RULE
        slim["replacements"] = [{"dropped": d["ticket_id"], "reason": d["reason"], "replaced_by": added[i] if i < len(added) else None}
                                for i, d in enumerate(dropped)]
        slim["skipped"] = skipped
        slim["chosen"] = [r["ticket_id"] for r in chosen]
        slim["complete"] = len(chosen) == WINDOW_SIZE
        slim["unscored_rule"] = UNSCORED_RULE
        slim["unscored"] = [{"ticket_id": r["ticket_id"], "scored": False, "reason": UNSCORED[r["ticket_id"]]}
                            for r in chosen if r["ticket_id"] in UNSCORED]
        for old, (new, why) in WINDOW_SWAPS.items():
            if window_id == old:
                slim["window_replaced_by"] = manifest["replaced_by"] = {"window": new, "reason": why}
            if window_id == new:
                slim["replaces_window"] = manifest["replaces_window"] = {"window": old, "reason": why}
        (window_dir / "oracle-check.json").write_text(json.dumps(slim, indent=1) + "\n")
        chosen.sort(key=lambda r: datetime.fromisoformat(r["merged_at"]))
        keep = {f"t{r['k']:02d}" for r in chosen}
        for d in window_dir.glob("t[0-9][0-9]"):
            if d.name not in keep:
                shutil.rmtree(d)
        pack_lists([window_dir / f"t{r['k']:02d}" for r in chosen])
        write_environment(window_dir, prof["_repo_dir"], prof, [r["base_commit"] for r in manifest["candidates"]])
        manifest["role"] = next(w[3] for w in WINDOWS if w[0] == window_id)
        manifest["install"] = manifest["install_cmd"] = prof["install"]
        manifest["memory_globs"] = MEMORY_GLOBS
        manifest["egress_blocklist_add"] = egress_blocklist(prof)
        manifest["bundles_note"] = ("bundles/b<k>.bundle is relative to the private cache folder of this window "
                                    "(build-tasks.py bundles writes it); bundles are never committed")
        coupled = {t["ticket_id"]: t["coupled_unnamed"] for t in slim["tickets"] if "coupled_unnamed" in t}
        manifest["tickets"] = [{
            "k": k, "ticket_id": rec["ticket_id"], "task_dir": f"t{rec['k']:02d}", "bundle": f"bundles/b{k}.bundle",
            "merge_commit": rec["merge_commit"], "base_commit": rec["base_commit"], "issue": rec["issue"], "pr": rec["pr"],
            "instruction_ref": (text.get(rec["merge_commit"]) or {}).get("sha256"),
            "hidden_test_files": rec["hidden_test_files"],
            "f2p_count": len(lists[rec["ticket_id"]]), "f2p_sha256": names_sha256(lists[rec["ticket_id"]]),
            "f2p_ref": f"t{rec['k']:02d}/tests/f2p.json.gz",
            "p2p_cmd": manifest["p2p_cmd"], "p2p_baseline_ref": f"t{rec['k']:02d}/tests/p2p-baseline.json.gz",
            "convention_checks": [{"id": c["id"], "cmd": c["cmd"], "parser": c["parser"]} for c in manifest["convention_checks"]],
            "fix_adds_test": rec["fix_adds_test"], "changelog_required": manifest["changelog_required"],
            "changelog_globs": manifest["changelog_globs"], "fix_files": rec["fix_files"],
            "f2p_from_build_failure": bool(rec["oracle"].get("f2p_missing_at_base")),
            "scored": rec["ticket_id"] not in UNSCORED,
            **({"coupled_unnamed": coupled[rec["ticket_id"]]} if rec["ticket_id"] in coupled else {}),
            **({"scored_reason": UNSCORED[rec["ticket_id"]]} if rec["ticket_id"] in UNSCORED else {}),
        } for k, rec in enumerate(chosen, 1)]
        manifest["status"] = "oracle-checked" if len(chosen) == WINDOW_SIZE else f"short: only {len(chosen)} of {WINDOW_SIZE} tickets pass the oracle within the window rules"
        manifest["window_stats"] = window_stats(chosen)
        (window_dir / "window.json").write_text(json.dumps(manifest, indent=1) + "\n")
        print(f"{window_id}: {manifest['status']} {manifest['window_stats']}", file=sys.stderr)


REPLACEMENT_RULE = ("Decided 2026-11-30, before any trial: when a window ticket fails the oracle, the next qualifying "
                    "tickets of the pool are taken in order (later tickets in merge order, then earlier tickets going "
                    "back in time). A candidate is skipped if it fails the oracle, or if including it would break the "
                    "21-day span rule or, for the twelfth ticket, the 40% overlap rule (at least 5 of 12 tickets touch "
                    "a source file an earlier ticket touched). Every skipped candidate is listed with its reason.")


# Tickets the memorisation probe flagged (2026-11-30 and 2026-12-01): they stay in the replay at their merge-order
# position and are excluded from scoring.
UNSCORED = {
    "mypy-2026-10-12-t07": "memorisation-probe: recognised by Claude Opus 5.5",
    "react-router-2026-10-14-t10": "memorisation-probe: recognised by GPT-6.2 Sol",
    "go-sdk-2026-10-26-t04": "memorisation-probe: recognised by GPT-6.2 Sol",
    "pydantic-settings-2026-10-13-t12": "memorisation-probe: recognised by Claude Opus 5.5 and GPT-6.2 Sol",
    "quic-go-2026-10-26-t12": "memorisation-probe: recognised by Claude Opus 5.5 and GPT-6.2 Sol",
    "virtual-2026-10-09-t07": "memorisation-probe: recognised by Claude Opus 5.5 and GPT-6.2 Sol",
    "xarray-2026-10-14-t12": "memorisation-probe: recognised by GPT-6.2 Sol",
}
UNSCORED_RULE = "a ticket the memorisation probe flags stays in the replay and is excluded from scoring"

# Windows dropped from the counted set under REPLACEMENT_RULE, and the spare that took each one's place.
WINDOW_SWAPS = {
    "bubbletea-2026-11-12": ("expr-2026-11-21", "its only pool replacement would stretch the window to 49 days, over the 21-day span rule, "
                             "so the window stops at 11 tickets"),
    "vite-2026-11-10": ("vitest-2026-10-23", "after its replacements fewer than 5 of 12 tickets overlap, under the 40% rule, "
                        "so the window stops at 11 tickets"),
    "vitest-2026-10-23": ("opa-2026-10-01", "four window tickets failed the oracle; the tickets that remain overlap in at most "
                          "2 of 12 whatever the pool adds, under the 40% rule, so the window stops at 10 tickets"),
    "vitest-2026-10-06": ("svelte-2026-11-20", "four window tickets failed the oracle and every remaining candidate would leave "
                          "fewer than 5 of 12 tickets overlapping, so the window stops at 11 tickets"),
    "fyne-2026-11-10": ("mcp-go-2026-10-27", "two window tickets failed the oracle and its only later candidate filled one slot; "
                        "every other pool ticket would stretch the window past the 21-day span rule, so it stops at 11 tickets"),
}


# Builder 2 (TypeScript) window swaps, 2026-11-30.
WINDOW_SWAPS.update({
    "qwik-2026-10-25": ("better-auth-2026-10-09", "set aside before the oracle: 5 of its 12 window tickets have only Playwright e2e tests "
                        "(e2e/qwik-e2e, e2e/adapters-e2e), and Qwik's CI runs even its unit tests on a separately built optimizer "
                        "artifact; a suite with that build and the e2e apps does not fit the 10-minute offline suite, and a unit-only "
                        "suite would not cover those hidden test files. The qwik spare (2026-11-04) has the same e2e tickets"),
    "react-hook-form-2026-10-25": ("nitro-2026-11-01", "three window tickets (t01, t03, t10) have no fail-to-pass test, and every pool "
                                   "candidate would stretch the window past 21 days (t02 to t13 is 25.7 days), so the window stops at 9 tickets"),
    "typescript-eslint-2026-10-15": ("chartjs-2026-11-22", "t03 has no fail-to-pass test, the pool has no earlier tickets and every later "
                                     "candidate would stretch the window past 21 days (25.9 days or more), so the window stops at 11 tickets"),
    "chartjs-2026-11-22": ("xarray-2026-10-02", "all twelve window tickets failed the oracle (eight reported no tests, four had no "
                           "fail-to-pass test) and four pool candidates had no fail-to-pass test, so only 6 of 12 tickets pass "
                           "with 1/6 overlap"),
})


def select_tickets(candidates, results):
    """Apply REPLACEMENT_RULE. Returns (chosen, dropped window tickets, added pool tickets, skipped pool tickets)."""
    chosen, dropped, added, skipped = [], [], [], []
    for rec in sorted(candidates, key=lambda r: r["k"]):
        res = results.get(rec["ticket_id"])
        if rec["pool"] == "window":
            if res and res["verdict"] == "pass":
                chosen.append(rec)
            else:
                dropped.append({"ticket_id": rec["ticket_id"], "reason": res["reason"] if res else "not oracle-checked"})
            continue
        if len(chosen) >= WINDOW_SIZE:
            break
        stats = window_stats(sorted(chosen + [rec], key=lambda r: datetime.fromisoformat(r["merged_at"])))
        if not stats["passes_span"]:
            skipped.append({"ticket_id": rec["ticket_id"], "reason": f"would break the 21-day span rule (span {stats['span_days']} days)"})
            continue
        if len(chosen) + 1 == WINDOW_SIZE and not stats["passes_overlap"]:
            skipped.append({"ticket_id": rec["ticket_id"], "reason": f"would break the 40% overlap rule ({stats['overlap_tickets']} of {WINDOW_SIZE} tickets overlap)"})
            continue
        if res is None:
            break
        if res["verdict"] != "pass":
            skipped.append({"ticket_id": rec["ticket_id"], "reason": f"fails the oracle: {res['reason']}"})
            continue
        chosen.append(rec)
        added.append(rec["ticket_id"])
    return chosen, dropped, added, skipped


def load_full_oracle(window_dir, cache_dir):
    """The VM's oracle-check.json carries every f2p, p2p and flaky name. The full file
    moves to the private cache and the committed copy keeps counts and sha256 digests,
    since the names already live in each ticket's tests/ticket.json and p2p-baseline.json."""
    path = window_dir / "oracle-check.json"
    full_path = cache_dir / "oracle-check.full.json"
    oracle = json.loads(path.read_text())
    if any(isinstance(t.get("f2p"), list) for t in oracle.get("tickets", [])):
        full_path.parent.mkdir(parents=True, exist_ok=True)
        full_path.write_text(json.dumps(oracle, indent=1) + "\n")
    else:
        oracle = json.loads(full_path.read_text())
    def digest(names):
        return {"count": len(names), "sha256": hashlib.sha256("\n".join(sorted(names)).encode()).hexdigest()}

    def slim_grade(grade):
        if not isinstance(grade, dict):
            return grade
        return {k: slim_grade(v) if isinstance(v, dict) else digest(v) if isinstance(v, list) and len(v) > 20 else v
                for k, v in grade.items()}

    slim = {**oracle, "tickets": [{**t, **{key: digest(t[key]) for key in ("f2p", "p2p", "flaky") if isinstance(t.get(key), list)},
                                   **{key: slim_grade(t[key]) for key in ("noop_grade", "fix_grade") if key in t}}
                                  for t in oracle["tickets"]]}
    coupling = cache_dir / "api-coupling.json"
    if coupling.exists():
        per = json.loads(coupling.read_text())
        slim["api_coupling_rule"] = per["rule"]
        for t in slim["tickets"]:
            if t["ticket_id"] in per["tickets"]:
                t["coupled_unnamed"] = bool(per["tickets"][t["ticket_id"]]["unnamed"])
                t["api_coupling"] = per["tickets"][t["ticket_id"]]
    path.write_text(json.dumps(slim, indent=1) + "\n")
    return oracle


def window_stats(chosen):
    if not chosen:
        return {}
    seen, overlap = set(), 0
    for r in chosen:
        src = {f for f in r["fix_files"] if mine.is_source(f)}
        overlap += bool(seen & src)
        seen |= src
    span = (datetime.fromisoformat(chosen[-1]["merged_at"]) - datetime.fromisoformat(chosen[0]["merged_at"])).total_seconds() / 86400
    return {"span_days": round(span, 2), "overlap_tickets": overlap, "overlap_ratio": round(overlap / len(chosen), 3),
            "passes_span": span <= mine.MAX_SPAN_DAYS, "passes_overlap": overlap >= mine.MIN_OVERLAP_TICKETS}


PINNED_IMAGE_RE = re.compile(r"@sha256:[0-9a-f]{64}$")
PURE_ARG_REF_RE = re.compile(r"^\$(?:\{[A-Za-z0-9_]+\}|[A-Za-z0-9_]+)$")


def find_unpinned_dockerfile_refs(text):
    """Return list of (line_no, directive, ref) for external FROM, COPY --from, or RUN --mount=...,from= references lacking @sha256:<64 hex>."""
    stages = set()
    global_args = {}
    stage_args = {}
    in_stage = False
    bad = []
    def expand_vars(tok, lookup):
        cur = tok
        for _ in range(16):
            nxt = re.sub(
                r"\$(?:\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_]+))",
                lambda m: lookup(m.group(1) or m.group(2), m.group(0)),
                cur,
            )
            if nxt == cur:
                break
            cur = nxt
        return cur
    def resolve_from_arg(tok):
        return expand_vars(tok, lambda k, whole: global_args.get(k, whole))
    def resolve_stage_arg(tok):
        return expand_vars(tok, lambda k, whole: stage_args.get(k, global_args.get(k, whole)))
    esc = re.match(r"(?:[ \t]*#[ \t]*\w+[ \t]*=.*\r?\n)*?[ \t]*#[ \t]*escape[ \t]*=[ \t]*(\S)", text, re.I)
    if esc and esc.group(1) != "\\":
        bad.append((1, "# escape", esc.group(1)))
    phys = re.split(r"\r?\n", text)
    instructions = []
    i = 0
    while i < len(phys):
        first = phys[i]
        if re.match(r"^\s*(#|$)", first):
            i += 1
            continue
        start_line = i + 1
        acc = first
        while re.search(r"\\[ \t]*$", acc) and i + 1 < len(phys):
            acc = re.sub(r"\\[ \t]*$", " ", acc)
            i += 1
            while i < len(phys) and re.match(r"^\s*(#.*)?$", phys[i]):
                i += 1
            if i < len(phys):
                acc += phys[i].lstrip()
        instructions.append((start_line, acc))
        i += 1
    for idx, raw in instructions:
        m_arg = re.match(r"^\s*ARG\s+(.+)$", raw, re.I)
        if m_arg:
            for tok in re.finditer(r'''(?:^|\s)([A-Za-z0-9_]+)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?''', m_arg.group(1)):
                name = tok.group(1)
                val = next((g for g in tok.groups()[1:] if g is not None), None)
                if not in_stage:
                    if val is not None:
                        global_args[name] = resolve_from_arg(val)
                elif val is not None:
                    stage_args[name] = resolve_stage_arg(val)
                elif name in global_args:
                    stage_args[name] = global_args[name]
            continue
        m_from = re.match(r"^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?", raw, re.I)
        if m_from:
            img, stage = m_from.group(1), m_from.group(2)
            ref = resolve_from_arg(img)
            is_stage = ref.lower() in stages
            in_stage = True
            stage_args.clear()
            if stage:
                stages.add(stage.lower())
            if ref.lower() != "scratch" and not is_stage and not ref.startswith("harness-eval/") and not PURE_ARG_REF_RE.match(ref) and not PINNED_IMAGE_RE.search(ref):
                bad.append((idx, "FROM", ref))
            continue
        if re.match(r"^\s*COPY\s", raw, re.I):
            for m_copy in re.finditer(r"--from=(\S+)", raw):
                ref = resolve_stage_arg(m_copy.group(1))
                if ref.lower() in stages or ref.isdigit() or ref.startswith("harness-eval/") or PURE_ARG_REF_RE.match(ref):
                    continue
                if not PINNED_IMAGE_RE.search(ref):
                    bad.append((idx, "COPY --from", ref))
            continue
        if re.match(r"^\s*RUN\s", raw, re.I):
            for m_mount in re.finditer(r"--mount=(\S+)", raw):
                for field in m_mount.group(1).split(","):
                    if not field.startswith("from="):
                        continue
                    ref = resolve_stage_arg(field[5:])
                    if ref.lower() == "scratch" or ref.lower() in stages or ref.isdigit() or ref.startswith("harness-eval/") or PURE_ARG_REF_RE.match(ref):
                        continue
                    if not PINNED_IMAGE_RE.search(ref):
                        bad.append((idx, "RUN --mount", ref))
    return bad


def pin_dockerfiles(args):
    root = Path(args.tasks)
    if not root.is_dir():
        print(f"error: tasks directory does not exist: {root}", file=sys.stderr)
        sys.exit(1)
    files = sorted(root.glob("*/environment/Dockerfile"))
    if not files:
        print(f"error: no */environment/Dockerfile found under {root}", file=sys.stderr)
        sys.exit(1)
    pending_writes = []
    unpinned = []
    for df in files:
        with open(df, "r", encoding="utf-8", newline="") as fh:
            orig = fh.read()
        updated = orig
        for floating, pinned in FLOATING_BASE_PINS.items():
            updated = re.sub(
                rf"(?im)(^[ \t]*FROM[ \t]+(?:--platform=\S+[ \t]+)?|--from=|--mount=\S*?\bfrom=|^[ \t]*ARG[ \t]+(?:.*[ \t])?[A-Za-z0-9_]+=){re.escape(floating)}(?=[,\s]|$)",
                lambda m: m.group(1) + pinned,
                updated,
            )
        if f"FROM {NODE_IMAGE}" in updated and "NODE_OPTIONS=--dns-result-order=ipv4first" not in updated:
            updated = updated.replace(
                "ENV COREPACK_ENABLE_NETWORK=0",
                "ENV COREPACK_ENABLE_NETWORK=0 NODE_OPTIONS=--dns-result-order=ipv4first",
            )
        bad = find_unpinned_dockerfile_refs(orig if args.check else updated)
        if bad:
            unpinned.append((df, bad))
        elif not args.check and updated != orig:
            pending_writes.append((df, orig, updated))
    if args.check:
        if unpinned:
            for df, bad in unpinned:
                for ln, d, ref in bad:
                    print(f"{df}:{ln}: unpinned {d} {ref}", file=sys.stderr)
            sys.exit(1)
        print(f"ok: {len(files)} Dockerfile(s) pinned by @sha256 digest")
        return
    if unpinned:
        for df, bad in unpinned:
            for ln, d, ref in bad:
                print(f"{df}:{ln}: still unpinned {d} {ref}", file=sys.stderr)
        sys.exit(1)
    staged = []
    replaced = []
    try:
        for df, orig, updated in pending_writes:
            fd, tmp_name = tempfile.mkstemp(prefix=".Dockerfile.pin.", dir=str(df.parent))
            tmp_path = Path(tmp_name)
            try:
                with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
                    fh.write(updated)
                    fh.flush()
                    os.fsync(fh.fileno())
                try:
                    os.chmod(tmp_path, df.stat().st_mode & 0o777)
                except OSError:
                    pass
                staged.append((df, orig, tmp_path))
            except Exception:
                tmp_path.unlink(missing_ok=True)
                raise
        for df, orig, tmp_path in staged:
            os.replace(tmp_path, df)
            replaced.append((df, orig))
    except Exception:
        for _, _, tmp_path in staged:
            tmp_path.unlink(missing_ok=True)
        for df, orig in reversed(replaced):
            rb_path = None
            try:
                mode = df.stat().st_mode & 0o777
                fd, rb_name = tempfile.mkstemp(prefix=".Dockerfile.rb.", dir=str(df.parent))
                rb_path = Path(rb_name)
                with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
                    fh.write(orig)
                    fh.flush()
                    os.fsync(fh.fileno())
                try:
                    os.chmod(rb_path, mode)
                except OSError:
                    pass
                os.replace(rb_path, df)
            except Exception:
                if rb_path is not None:
                    rb_path.unlink(missing_ok=True)
        raise
    print(f"pinned {len(pending_writes)} of {len(files)} Dockerfile(s)")
    if pending_writes:
        print("note: re-verify window F2P/P2P baselines before preregistering updated Dockerfiles")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("plan", "bundles", "finalize"):
        p = sub.add_parser(name)
        p.add_argument("--clones", default=str(DEFAULT_CLONES))
        p.add_argument("--cache", default=str(DEFAULT_CACHE))
        p.add_argument("--windows", default="" if name == "plan" else ",".join(w[0] for w in WINDOWS))
        p.add_argument("--scratch", default="/tmp")
        p.add_argument("--only", default="", help="bundles: only these ticket ids")
    p_pin = sub.add_parser("pin-dockerfiles", help="Rewrite or check @sha256 base-image pins on tasks/week-eng/*/environment/Dockerfile")
    p_pin.add_argument("--tasks", default=str(TASKS))
    p_pin.add_argument("--check", action="store_true", help="Exit non-zero if any Dockerfile has a floating FROM or COPY --from reference")
    args = ap.parse_args()
    {"plan": plan, "bundles": bundles, "finalize": finalize, "pin-dockerfiles": pin_dockerfiles}[args.cmd](args)


if __name__ == "__main__":
    main()
