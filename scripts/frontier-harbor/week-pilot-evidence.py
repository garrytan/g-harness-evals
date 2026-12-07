#!/usr/bin/env python3
"""R111 pilot evidence for a week run (internal-task): reads each week-run's records and writes, per cell, whether the part
under test ran, the clean-arm audit, the memory-file carry at the last ticket, the grader on every ticket, the
later-release fetch audit, cost and wall time per ticket and per week-run, terminations and the run-to-run agreement of
cells with two runs.

    python3 scripts/frontier-harbor/week-pilot-evidence.py --plan <week plan json> --root <dir> [--out <prefix>]

<dir> holds the week-runs as the VM lays them out, <cell>/<window>/r<n>/ with records/ inside (a week-run's last
after-t<k>.tgz unpacked there is enough). Writes <prefix>.json and <prefix>.md (default: <dir>/evidence). Counts only:
no ticket text, prompt or model output is copied into either file.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import shlex
from collections import Counter
from pathlib import Path
from typing import Any

GSTACK = re.compile(r"gstack", re.I)
GBRAIN = re.compile(r"gbrain", re.I)
# A gbrain call: an MCP tool named mcp__gbrain__* (Claude Code's tool name, or inside Codex's code-mode exec input) or the CLI.
GBRAIN_CALL = re.compile(r"mcp_{1,2}gbrain_{1,2}|\bgbrain\s")
# gstack activation rules: actual invocations of installed gstack skills, reads of gstack SKILL.md / sections/*.md,
# or execution of a gstack-* helper binary in command position. Matches against the installed gstack skill inventory
# so local non-gstack skills (e.g. local-project-skill), gbrain-arm setup/sync helpers (setup-gbrain, sync-gbrain,
# gstack-gbrain-*, gstack-code-*), and incidental path mentions (rg --files /opt/gstack-bundle, ls, find) never count.
_GBRAIN_ONLY_SKILLS = frozenset({"setup-gbrain", "sync-gbrain", "gstack-setup-gbrain", "gstack-sync-gbrain"})
_GSTACK_SKILLS = frozenset({
    "gstack", "autoplan", "benchmark", "benchmark-models", "browse", "build-check", "canary", "captain", "careful",
    "checkpoint", "ci-audit", "codex", "connect-chrome", "context-restore", "context-save", "cso",
    "design-consultation", "design-html", "design-motion", "design-review", "design-shotgun", "deslop-shared-libs",
    "devex-review", "diagram", "digital-twin", "document-generate", "document-release", "eval-plan", "freeze",
    "gstack-upgrade", "guard", "health", "investigate", "ios-clean", "ios-design-review", "ios-fix", "ios-qa",
    "ios-sync", "land-and-deploy", "landing-report", "learn", "make-pdf", "modernize", "office-hours",
    "open-gstack-browser", "pair-agent", "plan-ceo-review", "plan-design-review", "plan-devex-review",
    "plan-eng-review", "plan-tune", "qa", "qa-only", "retro", "review", "runaway-stopper", "scrape",
    "setup-browser-cookies", "setup-deploy", "ship", "skillify", "spec", "test-audit", "ubicloud", "unfreeze",
    "write-skill",
})
_SKILL_TOOLS = frozenset({"Skill", "skill", "skill_view", "activate_skill"})
_READ_TOOLS = frozenset({"Read", "read_file", "read_many_files", "view_file", "open_file", "files"})
_SEARCH_TOOLS = frozenset({"Grep", "grep", "ripgrep", "search_files", "grep_search"})
_SHELL_TOOLS = frozenset({"Bash", "bash", "exec", "exec_command", "shell", "shell_command", "local_shell", "run_command", "run_shell_command", "terminal", "execute"})
_GSTACK_SKILL_DOC_RE = re.compile(
    r"(?:(?:^|[\s'\"/(=])(?:(?:\.codex|\.agents|\.gemini)/skills/(?:gstack(?:/([\w.-]+))?|gstack-([\w.-]+))|\.claude/skills/(?:gstack(?:/([\w.-]+))?|([\w.-]+)))|/opt/gstack-bundle/gstack(?:/([\w.-]+))?)/(?:SKILL\.md|sections/[\w.-]+\.md)(?=$|[\s'\"\\);|&])"
)
_GSTACK_SKILL_DIR_RE = re.compile(
    r"(?:(?:^|[\s'\"/(=])(?:(?:\.codex|\.agents|\.gemini)/skills/(?:gstack(?:/([\w.-]+))?|gstack-([\w.-]+))|\.claude/skills/(?:gstack(?:/([\w.-]+))?|([\w.-]+)))|/opt/gstack-bundle/gstack(?:/([\w.-]+))?)/?(?=$|[\s'\"\\);|&])"
)
def _split_shell_segments(cmd: str) -> list[str]:
    """Split a shell command on unquoted ;, &&, ||, |, and newlines while preserving quoted scripts."""
    segs: list[str] = []
    buf: list[str] = []
    quote: str | None = None
    i = 0
    n = len(cmd)
    while i < n:
        ch = cmd[i]
        if quote is not None:
            if ch == "\\" and quote == '"' and i + 1 < n:
                buf.append(ch)
                buf.append(cmd[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
            buf.append(ch)
            i += 1
            continue
        if ch == "\\" and i + 1 < n:
            buf.append(ch)
            buf.append(cmd[i + 1])
            i += 2
            continue
        if ch in ("'", '"'):
            quote = ch
            buf.append(ch)
            i += 1
            continue
        if ch in (";", "\n", "|"):
            segs.append("".join(buf))
            buf = []
            if ch == "|" and i + 1 < n and cmd[i + 1] == "|":
                i += 2
            else:
                i += 1
            continue
        if ch == "&" and i + 1 < n and cmd[i + 1] == "&":
            segs.append("".join(buf))
            buf = []
            i += 2
            continue
        buf.append(ch)
        i += 1
    if buf:
        segs.append("".join(buf))
    return segs
_SHELL_READ_CMD_RE = re.compile(r"^(?:cat|head|tail|sed|awk|nl|less|more|bat|jq)\b")
_SHELL_SEARCH_CMD_RE = re.compile(r"^(?:grep|egrep|fgrep|rg|ag)\b")
_RG_FILE_LIST_RE = re.compile(r"(?:^|\s)--files(?=$|\s)")
_SHELL_WRAPPER_RE = re.compile(r"^(?:env|timeout|stdbuf|nohup|nice|time|sudo|command|exec)\b")
_SHELL_BIN_RE = re.compile(r"^(?:bash|sh|zsh|dash)$")
_CODE_INTERP_RE = re.compile(r"^(?:bun|node|python3?|ruby|perl)$")
_SHELL_INTERP_RE = re.compile(r"^(?:bash|sh|zsh|dash|bun|node|python3?|ruby|perl)$")
_GSTACK_BIN_RE = re.compile(r"^(?:[^\s]*/)?(?:gstack-(?!code-|gbrain-|bundle$)([\w.-]+)|(?:skills/gstack|/opt/gstack-bundle/gstack)(?:/[\w.-]+)*/bin/(?!gstack-code-|gstack-gbrain-)([\w.-]+))$")
_EXEC_CMD_LIT_RE = re.compile(r"\bcmd\s*:\s*(\"(?:[^\"\\]|\\.)*\"|\'(?:[^\'\\]|\\.)*\'|\x60(?:[^\x60\\]|\\.)*\x60)")
_CODE_READ_RE = re.compile(r"\b(?:readFileSync|readFile|open)\s*\(|\.(?:read_text|read_bytes|read|readlines)\s*\(|\b(?:File|IO)\.read\s*\(|\bBun\.file\s*\([^)]*\)\.(?:text|bytes|arrayBuffer|stream)\s*\(")


def _is_known_gstack_skill(name: str) -> bool:
    s = name.strip().lstrip("/").lower()
    if not s or s in _GBRAIN_ONLY_SKILLS:
        return False
    if s.startswith("gstack:"):
        s = s.split(":", 1)[1]
    if s in _GBRAIN_ONLY_SKILLS:
        return False
    if s in _GSTACK_SKILLS:
        return True
    if s.startswith("gstack-"):
        tail = s[len("gstack-"):]
        return tail not in _GBRAIN_ONLY_SKILLS and tail in _GSTACK_SKILLS
    return False


def _match_gstack_skill_path(pattern: re.Pattern[str], text: str) -> bool:
    for m in pattern.finditer(text):
        g1, g2, g3, g4, g5 = m.groups()
        if g4 is not None:
            if _is_known_gstack_skill(g4):
                return True
        elif g2 is not None:
            if _is_known_gstack_skill(g2):
                return True
        else:
            sub = g1 or g3 or g5
            if sub is None or _is_known_gstack_skill(sub):
                return True
    return False


def _skill_doc_activated(text: str) -> bool:
    return _match_gstack_skill_path(_GSTACK_SKILL_DOC_RE, text)


def _skill_dir_activated(text: str) -> bool:
    return _match_gstack_skill_path(_GSTACK_SKILL_DIR_RE, text)


def _skip_env_and_wrappers(tokens: list[str]) -> int:
    i = 0
    while i < len(tokens):
        tok = tokens[i].strip("'\"")
        if not tok:
            i += 1
            continue
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", tok):
            i += 1
            continue
        base = tok.rsplit("/", 1)[-1]
        if _SHELL_WRAPPER_RE.match(base):
            i += 1
            while i < len(tokens) and (tokens[i].startswith("-") or re.fullmatch(r"\d+(?:\.\d+)?[smhd]?", tokens[i])):
                i += 1
            continue
        break
    return i


_LOOKUP_VERBS = frozenset({"which", "type", "hash"})
_COMMAND_LOOKUP_FLAG_RE = re.compile(r"-[A-Za-z]*[vV][A-Za-z]*")


def _is_lookup_probe(tokens: list[str]) -> bool:
    """True when a segment only asks where a command is: `command -v x` / `command -V x` (any short-flag group holding
    v or V, e.g. -pv), `which x`, `type x` or `hash x`, behind env assignments and wrappers. It names x and never runs it."""
    i = 0
    while i < len(tokens):
        tok = tokens[i].strip("'\"")
        if not tok or re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", tok):
            i += 1
            continue
        base = tok.rsplit("/", 1)[-1]
        if base in _LOOKUP_VERBS:
            return True
        if _SHELL_WRAPPER_RE.match(base):
            i += 1
            while i < len(tokens) and (tokens[i].startswith("-") or re.fullmatch(r"\d+(?:\.\d+)?[smhd]?", tokens[i])):
                if base == "command" and _COMMAND_LOOKUP_FLAG_RE.fullmatch(tokens[i]):
                    return True
                i += 1
            continue
        return False
    return False


def _extract_shell_c_script(tokens: list[str]) -> str | None:
    """When tokens invoke sh/bash/zsh/dash with -c / -lc / -ec, return the raw script argument."""
    i = _skip_env_and_wrappers(tokens)
    if i >= len(tokens):
        return None
    base = tokens[i].strip("'\"").rsplit("/", 1)[-1]
    if not _SHELL_BIN_RE.match(base):
        return None
    j = i + 1
    while j < len(tokens):
        tok = tokens[j]
        if tok == "--":
            return None
        if tok.startswith("-") and not tok.startswith("--") and "c" in tok[1:]:
            return tokens[j + 1] if j + 1 < len(tokens) else None
        if tok == "-o":
            j += 2
            continue
        if tok.startswith("-"):
            j += 1
            continue
        return None
    return None


def _extract_shell_commands(fn_name: str, args: Any) -> list[str]:
    if isinstance(args, str):
        if not args:
            return []
        if fn_name == "exec":
            args = {"input": args}
        else:
            return [args]
    if not isinstance(args, dict):
        return []
    out: list[str] = []
    for k in ("command", "cmd", "script"):
        v = args.get(k)
        if isinstance(v, str) and v:
            out.append(v)
        elif isinstance(v, list) and v:
            parts = [str(x) for x in v]
            inner = _extract_shell_c_script(parts)
            if inner:
                out.append(inner)
            out.append(shlex.join(parts))
    inp = args.get("input")
    if isinstance(inp, str) and inp:
        if fn_name == "exec":
            for m in _EXEC_CMD_LIT_RE.finditer(inp):
                lit = m.group(1)
                if lit.startswith('"'):
                    try:
                        out.append(json.loads(lit))
                        continue
                    except json.JSONDecodeError:
                        pass
                out.append(re.sub(r"\\(.)", r"\1", lit[1:-1]))
            out.append(inp)
        else:
            out.append(inp)
    return out


def _split_tokens(seg: str) -> list[str]:
    try:
        return shlex.split(seg)
    except ValueError:
        return re.split(r"\s+", seg)


def _segment_runs_gstack_helper(tokens: list[str]) -> bool:
    if _is_lookup_probe(tokens):
        return False
    i = _skip_env_and_wrappers(tokens)
    if i >= len(tokens):
        return False
    cmd = tokens[i].strip("'\"")
    if _GSTACK_BIN_RE.search(cmd):
        return True
    base = cmd.rsplit("/", 1)[-1]
    if _SHELL_INTERP_RE.match(base):
        for tok in tokens[i + 1:]:
            t = tok.strip("'\"")
            if t == "run" or t.startswith("-"):
                continue
            return bool(_GSTACK_BIN_RE.search(t))
    return False


_SEARCH_VALUE_FLAGS = frozenset({
    "-A", "-B", "-C", "-m", "-g", "--glob", "--iglob", "-t", "--type", "-T", "--type-not",
    "--include", "--exclude", "--exclude-dir", "--max-count", "--after-context", "--before-context",
    "--context", "-d", "--directories", "-D", "--devices", "--color", "--colour", "-M", "--max-columns",
    "-j", "--threads",
})


def _search_path_operands(args: list[str]) -> str:
    """Return file/dir operands of grep/rg/ag/ack, skipping the search pattern and option values."""
    paths: list[str] = []
    saw_pattern = False
    after_dd = False
    j = 0
    while j < len(args):
        tok = args[j]
        if not after_dd:
            if tok == "--":
                after_dd = True
                j += 1
                continue
            if tok in ("-e", "--regexp"):
                saw_pattern = True
                j += 2
                continue
            if tok.startswith("--regexp=") or (tok.startswith("-e") and len(tok) > 2):
                saw_pattern = True
                j += 1
                continue
            if tok in ("-f", "--file"):
                saw_pattern = True
                if j + 1 < len(args):
                    paths.append(args[j + 1])
                j += 2
                continue
            if tok.startswith("--file="):
                saw_pattern = True
                paths.append(tok.split("=", 1)[1])
                j += 1
                continue
            if tok in _SEARCH_VALUE_FLAGS:
                j += 2
                continue
            if tok.startswith("-"):
                j += 1
                continue
        if not saw_pattern:
            saw_pattern = True
        else:
            paths.append(tok)
        j += 1
    return " ".join(paths)


def _shell_command_activates(cmd: str, *, depth: int = 0) -> bool:
    if depth > 3 or not cmd:
        return False
    for seg in _split_shell_segments(cmd):
        s = seg.strip().lstrip("(").strip()
        if not s:
            continue
        tokens = _split_tokens(s)
        if not tokens:
            continue
        if _is_lookup_probe(tokens):
            continue
        inner = _extract_shell_c_script(tokens)
        if inner is not None:
            if _shell_command_activates(inner, depth=depth + 1):
                return True
            continue
        if _segment_runs_gstack_helper(tokens):
            return True
        i = _skip_env_and_wrappers(tokens)
        if i >= len(tokens):
            continue
        verb = tokens[i].strip("'\"").rsplit("/", 1)[-1]
        rest = " ".join(tokens[i + 1:])
        if _SHELL_READ_CMD_RE.match(verb) and _skill_doc_activated(rest):
            return True
        if _SHELL_SEARCH_CMD_RE.match(verb):
            if verb == "rg" and _RG_FILE_LIST_RE.search(rest):
                continue
            search_paths = _search_path_operands(tokens[i + 1:])
            if search_paths and (_skill_doc_activated(search_paths) or _skill_dir_activated(search_paths)):
                return True
        if _CODE_INTERP_RE.match(verb) and _CODE_READ_RE.search(s) and _skill_doc_activated(s):
            return True
        if re.search(r"<\s*['\"]?[^\s'\"]*(?:SKILL\.md|sections/[\w.-]+\.md)", s) and _skill_doc_activated(s):
            return True
    return False


def is_gstack_activation(fn_name: str, args: Any) -> bool:
    """True when a tool call genuinely invokes a gstack skill, reads or content-searches a gstack SKILL.md/section doc,
    or runs a gstack helper binary; False for file listings (`rg --files`, `ls`), non-read interpreter commands
    (`python -c "print(...)"`, `os.path.exists(...)`), or gbrain-only helpers."""
    parsed = args
    if isinstance(args, str):
        try:
            parsed = json.loads(args)
        except json.JSONDecodeError:
            parsed = args
    if fn_name in _SKILL_TOOLS and isinstance(parsed, dict):
        skill = str(parsed.get("skill") or parsed.get("name") or "")
        return _is_known_gstack_skill(skill)
    if fn_name in _READ_TOOLS and isinstance(parsed, dict):
        if fn_name == "files" and parsed.get("action") not in (None, "read"):
            return False
        if fn_name == "read_many_files":
            for key in ("paths", "include"):
                vals = parsed.get(key)
                if isinstance(vals, list) and any(_skill_doc_activated(str(p)) for p in vals):
                    return True
                if isinstance(vals, str) and _skill_doc_activated(vals):
                    return True
        path = str(parsed.get("file_path") or parsed.get("path") or "")
        return _skill_doc_activated(path)
    if fn_name in _SEARCH_TOOLS and isinstance(parsed, dict):
        path = str(parsed.get("path") or parsed.get("file_path") or "")
        return _skill_doc_activated(path) or _skill_dir_activated(path)
    if fn_name in _SHELL_TOOLS:
        for cmd in _extract_shell_commands(fn_name, parsed):
            if fn_name == "exec" and _CODE_READ_RE.search(cmd) and _skill_doc_activated(cmd):
                return True
            if _shell_command_activates(cmd):
                return True
        return False
    return False
# OpenAI's cybersecurity flag inside a 200 stream: Codex ends the turn on it, and the proxy cannot see it as a safety stop.
CYBER_FLAG = re.compile(r'"type":"turn\.failed","error":\{"message":"This content was flagged for possible cybersecurity risk')
_SYNC_MEMORY_ROW_RE = re.compile(r"^\s*(?:OK|WARN|ERR)\s+memory\b(.*)$", re.M)
_SYNC_MEMORY_IMPORTED_RE = re.compile(r"\b(\d+)\s+imported\b")


def _parse_sync_memory_imported(sync_log: str) -> int | None:
    """Parse explicit imported-page counts from memory stage summary lines in week/sync.log.
    Returns None when the memory stage did not run (e.g. t1 --code-only) or when the summary line holds no
    explicit '<N> imported' count, so notice-only summary lines are never misreported as 0."""
    matches = _SYNC_MEMORY_ROW_RE.findall(sync_log)
    if not matches:
        return None
    counts = [int(m.group(1)) for tail in matches if (m := _SYNC_MEMORY_IMPORTED_RE.search(tail))]
    return sum(counts) if counts else None


def p90(xs: list[float]) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    return s[min(len(s) - 1, math.ceil(0.9 * len(s)) - 1)]


def mean(xs: list[float]) -> float | None:
    return sum(xs) / len(xs) if xs else None


def latest(records: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
    out: dict[int, dict[str, Any]] = {}
    for r in records:
        if r["k"] not in out or r["attempt"] >= out[r["k"]]["attempt"]:
            out[r["k"]] = r
    return out


QM_AUDIT_REL = ("qm-audit", "qm-session.json")


def _read_atif_calls(f: Path) -> tuple[list[tuple[str, Any]], bool]:
    """A Harbor ATIF trajectory: captured only when steps is a non-empty list of objects whose tool_calls, where given,
    are lists of objects. Anything else ({"steps": [null]}, a tool_calls string) is not a transcript and is not captured."""
    if not f.exists():
        return [], False
    try:
        doc = json.loads(f.read_text())
    except (json.JSONDecodeError, OSError):
        return [], False
    steps = doc.get("steps") if isinstance(doc, dict) else None
    if not isinstance(steps, list) or len(steps) == 0 or not all(isinstance(s, dict) for s in steps):
        return [], False
    for s in steps:
        tc = s.get("tool_calls")
        if tc is not None and not (isinstance(tc, list) and all(isinstance(c, dict) for c in tc)):
            return [], False
    return [(str(c.get("function_name") or ""), c.get("arguments")) for s in steps for c in (s.get("tool_calls") or [])], True


def _read_qm_audit_calls(q: Path) -> tuple[list[tuple[str, Any]], bool]:
    if not q.exists():
        return [], False
    try:
        doc = json.loads(q.read_text())
    except (json.JSONDecodeError, OSError):
        return [], False
    if (
        not isinstance(doc, dict)
        or doc.get("schema") != "qm-turn-audit/1"
        or doc.get("http") != 200
        or doc.get("verified") is not True
        or doc.get("partial") is True
        or doc.get("has_more") is True
        or doc.get("hasMore") is True
    ):
        return [], False
    items = doc.get("items")
    if not isinstance(items, list) or len(items) == 0:
        return [], False
    if isinstance(doc.get("tool_calls"), list):
        return [(str(c.get("tool") or ""), c.get("args")) for c in doc["tool_calls"] if isinstance(c, dict)], True
    return [], False


def read_tool_calls(trial: Path, harness: str | None = None) -> tuple[list[tuple[str, Any]], bool]:
    """Return (calls, captured). captured is False when no valid, complete, verified transcript exists.
    The source follows the harness, never which file happens to be there. A QM ticket is read only from the
    evaluator-owned capture <trial>/qm-audit/qm-session.json (agents.py writes it on the host, outside the agent log
    folder): agent/ is writable from the task container, so neither agent/trajectory.json nor agent/qm-session.json is
    ever read for QM. Any other harness is read from agent/trajectory.json. With no harness given (a direct caller),
    the QM capture is used when it is there, else the trajectory."""
    q = trial.joinpath(*QM_AUDIT_REL)
    if harness == "qm" or (harness is None and q.exists()):
        return _read_qm_audit_calls(q)
    return _read_atif_calls(trial / "agent" / "trajectory.json")


def tool_calls(trial: Path, harness: str | None = None) -> list[tuple[str, Any]]:
    return read_tool_calls(trial, harness)[0]


def _capture_chain_key(line: str) -> str:
    return hashlib.sha256(line.encode("utf-8")).hexdigest()[:16]


def _expected_forwarded_requests(week_run: Path, rec: dict[str, Any], trial_name: str) -> int | None:
    """Count forwarded/failed requests recorded for this trial in proxy-usage.ndjson (the exact lines BodyCapture writes),
    falling back to rec['usage']['requests'] when no usage log is present. Returns -1 (capture cannot be certified
    complete) on an unreadable/corrupt usage log, and when the log holds fewer lines for the trial than the record's
    usage.requests: week.ts reconciles that count from the proxy's meter and the ledger (noting it in metering_error),
    so a log that lost a line is short and its forwarded count would let a missing request body pass as complete."""
    usage = rec.get("usage")
    reqs = usage.get("requests") if isinstance(usage, dict) else None
    rec_requests = reqs if type(reqs) is int and reqs >= 0 else None
    uf = week_run / "records" / "proxy-usage.ndjson"
    if not uf.exists():
        return rec_requests
    try:
        forwarded = 0
        total = 0
        for raw_line in uf.read_text(errors="replace").splitlines():
            if not raw_line.strip():
                continue
            obj = json.loads(raw_line)
            if not isinstance(obj, dict):
                return -1
            if obj.get("key") != trial_name:
                continue
            total += 1
            if obj.get("outcome") in ("forwarded", "failed"):
                forwarded += 1
    except (OSError, json.JSONDecodeError):
        return -1
    if rec_requests is not None and forwarded < rec_requests:
        return -1
    return forwarded


def request_mentions(trial: Path, expected_requests: int | None = None) -> dict[str, Any]:
    """Validate BodyCapture's proxy-requests.ndjson chain (seq starting at 0, 16-hex sha256 prev links, trailing newline,
    and expected forwarded-request coverage) while scanning every line for gstack/gbrain mentions."""
    f = trial / "proxy-capture" / "proxy-requests.ndjson"
    n: dict[str, Any] = {"requests": 0, "gstack": 0, "gbrain": 0, "captured": False, "truncated": False}
    if not f.exists():
        return n
    try:
        raw = f.read_text(errors="replace")
    except OSError:
        return n
    if not raw.strip():
        return n
    if not raw.endswith("\n"):
        n["truncated"] = True
    expected_seq = 0
    expected_prev = ""
    chain_ok = True
    saw_request = False
    for line in raw.split("\n"):
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            chain_ok = False
            n["truncated"] = True
            n["gstack"] += bool(GSTACK.search(line))
            n["gbrain"] += bool(GBRAIN.search(line))
            continue
        if not isinstance(obj, dict):
            chain_ok = False
            n["truncated"] = True
            continue
        seq = obj.get("seq")
        prev = obj.get("prev")
        if type(seq) is not int or seq != expected_seq or prev != expected_prev:
            chain_ok = False
            n["truncated"] = True
        else:
            expected_seq += 1
            expected_prev = _capture_chain_key(line)
        if obj.get("truncated") is True:
            n["truncated"] = True
            continue
        if not isinstance(obj.get("route"), str) or "body" not in obj:
            chain_ok = False
            n["truncated"] = True
        saw_request = True
        n["requests"] += 1
        n["gstack"] += bool(GSTACK.search(line))
        n["gbrain"] += bool(GBRAIN.search(line))
    if expected_requests is not None and (expected_requests < 0 or n["requests"] < expected_requests):
        n["truncated"] = True
    n["captured"] = saw_request and chain_ok and not n["truncated"]
    return n


def trial_dir(week_run: Path, rec: dict[str, Any]) -> Path | None:
    h = rec.get("harbor") or {}
    if not h.get("job") or not h.get("trial"):
        return None
    d = week_run / "records" / "jobs" / h["job"] / h["trial"]
    return d if d.exists() else None


def read(p: Path) -> str:
    return p.read_text(errors="replace") if p.exists() else ""


def ticket_evidence(week_run: Path, rec: dict[str, Any], harness: str) -> dict[str, Any]:
    d = trial_dir(week_run, rec)
    g = rec.get("grade") or {}
    t: dict[str, Any] = {"k": rec["k"], "status": rec["status"], "stop_code": rec.get("stop_code"), "solved": rec.get("solved"),
                         "timed_out": rec.get("timed_out"), "usd": (rec.get("usage") or {}).get("usd") or 0.0,
                         "wall_seconds": rec.get("wall_seconds") or 0.0, "records": d is not None,
                         "graded": bool(g) and (g.get("suite") or {}).get("exit") is not None and "f2p" in g,
                         "fetched_later_release": g.get("fetched_later_release"), "told": rec.get("told")}
    if harness == "qm":
        q = (rec.get("setup") or {}).get("qm") or {}
        facts = re.search(r"memory_facts=(\d+)", q.get("db_after_turn") or "")
        t["qm"] = {"memory_facts": int(facts.group(1)) if facts else None, "turn_status": (q.get("turn") or {}).get("status"),
                   "turn_timed_out": q.get("turn_timed_out")}
    if d is None:
        t["transcript_captured"] = False
        return t
    calls, captured = read_tool_calls(d, harness=harness)
    t["transcript_captured"] = captured
    t["tool_calls"] = len(calls)
    t["gstack_calls"] = sum(1 for f, a in calls if is_gstack_activation(f, a))
    t["skill_calls"] = sum(1 for f, _ in calls if f in _SKILL_TOOLS)
    t["gbrain_calls"] = sum(1 for f, a in calls if GBRAIN.search(f) or GBRAIN_CALL.search(json.dumps(a)))
    t["requests_mentioning"] = request_mentions(d, _expected_forwarded_requests(week_run, rec, d.name))
    wk = d / "agent" / "week"
    t["setup_ok"] = "ok=1" in read(wk / "setup.txt")
    sg = read(wk / "setup-gbrain.txt").split()
    if sg:
        t["gbrain_setup"] = dict(x.split("=", 1) for x in sg if "=" in x)
        t["gbrain_first"] = "first" in sg
    mem_imported = _parse_sync_memory_imported(read(wk / "sync.log"))
    if mem_imported is not None:
        t["memory_imported"] = mem_imported
    return t


def carry_at(week_run: Path, k: int) -> list[dict[str, Any]] | None:
    hits = sorted((week_run / "records" / "carry").glob(f"t{k}-a*/carry.json"))
    if not hits:
        return None
    try:
        data = json.loads(hits[-1].read_text())
    except json.JSONDecodeError:
        return None
    items = data if isinstance(data, list) else data.get("carry") or data.get("files") or []
    return [{x: v for x, v in i.items() if x in ("path", "action", "added_lines")} for i in items if isinstance(i, dict)]


def _is_incomplete_placeholder(rec: dict[str, Any]) -> bool:
    """True for synthetic unexecuted tail placeholders written by week.ts on HE-WEEK-008/HE-WEEK-009 stops."""
    h = rec.get("harbor") or {}
    return rec.get("status") == "incomplete" and not h.get("job") and not h.get("trial") and rec.get("usage") is None


def cell_evidence(c: dict[str, Any], plan: dict[str, Any], root: Path) -> dict[str, Any]:
    runs = []
    all_attempts: list[dict[str, Any]] = []
    for w in plan["windows"]:
        for n in range(1, (len(w.get("single_tickets") or []) or c.get("runs") or plan["runs_per_window"]) + 1):
            wr = root / c["id"] / w["id"] / f"r{n}"
            f = wr / "records" / "trials.jsonl"
            recs = [json.loads(x) for x in f.read_text().splitlines() if x.strip()] if f.exists() else []
            last = latest(recs)
            tickets = [ticket_evidence(wr, last[k], c["harness"]) for k in sorted(last)]
            for x in recs:
                if not _is_incomplete_placeholder(x):
                    all_attempts.append(ticket_evidence(wr, x, c["harness"]))
            kmax = max(last) if last else 0
            flags = [f"r{n} t{x['k']} a{x.get('attempt')}" for x in recs if (d := trial_dir(wr, x)) and CYBER_FLAG.search(read(d / "agent" / "codex.txt"))]
            runs.append({"week_run": f"{c['id']}/{w['id']}/r{n}", "present": f.exists(), "tickets": tickets, "attempts": len(recs), "cyber_flags": flags,
                         "carry_last": carry_at(wr, kmax) if kmax else None, "last_ticket": kmax,
                         "usd": sum((x.get("usage") or {}).get("usd") or 0.0 for x in recs),
                         "wall_seconds": sum(x.get("wall_seconds") or 0.0 for x in recs)})
    all_t = [t for r in runs for t in r["tickets"]]
    arm = c["arm"]
    wants_gstack, wants_gbrain = arm in ("gstack", "both"), arm in ("gbrain", "both")
    ran = [t for t in all_t if t["status"] != "incomplete"]
    usd, wall = [t["usd"] for t in ran], [t["wall_seconds"] for t in ran]
    ev: dict[str, Any] = {"cell": c["id"], "harness": c["harness"], "arm": arm, "week_runs": len(runs),
                          "week_runs_present": sum(r["present"] for r in runs), "tickets": len(all_t),
                          "attempts": sum(r["attempts"] for r in runs),
                          "statuses": dict(Counter(t["status"] for t in all_t)),
                          "stop_codes": dict(Counter(t["stop_code"] for t in all_t if t["stop_code"])),
                          "codex_cyber_flags": [x for r in runs for x in r["cyber_flags"]],
                          "timed_out": sum(bool(t["timed_out"]) for t in all_t),
                          "graded": sum(t["graded"] for t in all_t), "solved": sum(bool(t["solved"]) for t in all_t),
                          "fetched_later_release": sum(1 for t in all_t if t["fetched_later_release"]),
                          "usd_per_ticket": {"mean": mean(usd), "p90": p90(usd)},
                          "usd_per_week_run": [round(r["usd"], 4) for r in runs],
                          "wall_seconds_per_ticket": {"mean": mean(wall), "p90": p90(wall)},
                          "wall_seconds_per_week_run": [round(r["wall_seconds"], 1) for r in runs],
                          "lease_usd": c.get("lease_usd"), "max_cell_usd": c.get("max_cell_usd"),
                          "carry_last": {r["week_run"]: {"ticket": r["last_ticket"], "carry": r["carry_last"]} for r in runs},
                          "per_ticket": [{"week_run": r["week_run"], "k": t["k"], "status": t["status"], "solved": t["solved"], "usd": round(t["usd"], 4),
                                          "gstack_calls": t.get("gstack_calls", 0), "skill_calls": t.get("skill_calls", 0)} for r in runs for t in r["tickets"]]}
    part: dict[str, Any] = {"setup_ok": sum(1 for t in all_t if t.get("setup_ok"))}
    if wants_gstack:
        part["gstack_tickets_used"] = sum(1 for t in all_t if t.get("gstack_calls"))
        part["skill_calls"] = sum(t.get("skill_calls", 0) for t in all_t)
    if wants_gbrain:
        firsts = [t for t in all_t if t.get("gbrain_first")]
        part["gbrain_tickets_used"] = sum(1 for t in all_t if t.get("gbrain_calls"))
        part["gbrain_calls"] = sum(t.get("gbrain_calls", 0) for t in all_t)
        part["history_imported"] = f"{sum(1 for t in firsts if (t.get('gbrain_setup') or {}).get('history') == 'imported')}/{len(firsts)}"
        part["sync_nonzero"] = sum(1 for t in all_t if (t.get("gbrain_setup") or {}).get("sync") not in (None, "0"))
        mem_counts = [t["memory_imported"] for t in all_t if t.get("memory_imported") is not None]
        if mem_counts:
            part["memory_imported"] = sum(mem_counts)
    if c["id"].endswith("-told"):
        part["told_tickets"] = sum(1 for t in all_t if t.get("told"))
    if c["harness"] == "qm":
        facts = [t["qm"]["memory_facts"] for t in all_t if t["qm"]["memory_facts"] is not None]
        part["memory_facts_last"] = facts[-1] if facts else None
        part["turns_ok"] = sum(1 for t in all_t if t["qm"]["turn_status"] == "ok")
        part["turns_timed_out"] = sum(1 for t in all_t if t["qm"]["turn_timed_out"])
    ev["part_ran"] = part
    clean: dict[str, Any] = {}
    if not wants_gstack:
        clean["gstack_tool_calls"] = sum(t.get("gstack_calls", 0) for t in all_attempts)
        clean["requests_mentioning_gstack"] = sum((t.get("requests_mentioning") or {}).get("gstack", 0) for t in all_attempts)
    if not wants_gbrain:
        clean["gbrain_tool_calls"] = sum(t.get("gbrain_calls", 0) for t in all_attempts)
        clean["requests_mentioning_gbrain"] = sum((t.get("requests_mentioning") or {}).get("gbrain", 0) for t in all_attempts)
    # Audit contamination and capture completeness across every attempt that actually executed (excluding synthetic
    # incomplete placeholders, never the failed attempts they follow). Request text counts in an arm with neither part;
    # an arm that has one part sees the other's name by design, so there it is reported beside the verdict only.
    missing_captures = sum(1 for t in all_attempts if not t.get("transcript_captured"))
    missing_request_captures = sum(1 for t in all_attempts if not (t.get("requests_mentioning") or {}).get("captured"))
    truncated_request_captures = sum(1 for t in all_attempts if bool((t.get("requests_mentioning") or {}).get("truncated")))
    ev["missing_captures"] = missing_captures
    ev["missing_request_captures"] = missing_request_captures
    ev["truncated_request_captures"] = truncated_request_captures
    clean["missing_captures"] = missing_captures
    need_request_audit = not wants_gstack and not wants_gbrain
    if need_request_audit:
        clean["missing_request_captures"] = missing_request_captures
        clean["truncated_request_captures"] = truncated_request_captures
    counted = [k for k in clean if k.endswith("_tool_calls") or (k.startswith("requests_mentioning_") and need_request_audit)]
    if any(clean[k] > 0 for k in counted):
        clean["clean"] = False
    elif len(all_attempts) == 0 or missing_captures > 0 or (need_request_audit and (missing_request_captures > 0 or truncated_request_captures > 0)):
        clean["clean"] = None
    else:
        clean["clean"] = True
    ev["clean_audit"] = clean
    if len(runs) == 2 and all(r["tickets"] for r in runs):
        s1, s2 = ({t["k"]: bool(t["solved"]) for t in r["tickets"] if t["status"] in ("scored", "harness_error", "safety_stop")} for r in runs)
        both = sorted(set(s1) & set(s2))
        ev["run_agreement"] = {"tickets": len(both), "agree": sum(s1[k] == s2[k] for k in both),
                               "solved_r1": sum(s1[k] for k in both), "solved_r2": sum(s2[k] for k in both)}
    return ev


def markdown(run_id: str, cells: list[dict[str, Any]]) -> str:
    f = lambda x, d=2: "-" if x is None else f"{x:.{d}f}"
    lines = [f"# Pilot evidence: {run_id}", "",
             "| cell | week-runs | graded | solved | statuses | part ran | clean | USD/ticket mean (p90) | USD per week-run | lease | wall s/ticket mean (p90) | later-release fetches | r1/r2 agree |",
             "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for e in cells:
        ag = e.get("run_agreement")
        clean_val = e["clean_audit"]["clean"]
        clean = "yes" if clean_val is True else ("UNKNOWN " if clean_val is None else "NO ") + ", ".join(f"{k}={v}" for k, v in e["clean_audit"].items() if k != "clean")
        lines.append(f"| {e['cell']} | {e['week_runs_present']}/{e['week_runs']} | {e['graded']}/{e['tickets']} | {e['solved']} | "
                     + ", ".join(f"{k} {v}" for k, v in e["statuses"].items()) + " | "
                     + ", ".join(f"{k}={v}" for k, v in e["part_ran"].items()) + f" | {clean} | "
                     f"{f(e['usd_per_ticket']['mean'])} ({f(e['usd_per_ticket']['p90'])}) | " + ", ".join(f(x) for x in e["usd_per_week_run"])
                     + f" | {e['lease_usd']} | {f(e['wall_seconds_per_ticket']['mean'], 0)} ({f(e['wall_seconds_per_ticket']['p90'], 0)}) | "
                     f"{e['fetched_later_release']} | " + ("-" if not ag else f"{ag['agree']}/{ag['tickets']}") + " |")
    lines += ["", "## Memory-file carry at the last ticket", ""]
    for e in cells:
        for wr, v in e["carry_last"].items():
            items = ", ".join(f"{i.get('path')} {i.get('action')}" + (f" (+{i['added_lines']} lines)" if i.get("added_lines") is not None else "")
                              for i in v["carry"] or [])
            lines.append(f"- {wr} t{v['ticket']}: {items or 'no carry record'}")
    stops = [f"- {e['cell']}: " + ", ".join(f"{k} x{v}" for k, v in e["stop_codes"].items()) for e in cells if e["stop_codes"]]
    stops += [f"- {e['cell']}: OpenAI cybersecurity flag ended the Codex turn at " + ", ".join(e["codex_cyber_flags"]) for e in cells if e["codex_cyber_flags"]]
    lines += ["", "## Terminations", ""] + (stops or ["- none"])
    return "\n".join(lines) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True)
    ap.add_argument("--root", required=True)
    ap.add_argument("--out")
    a = ap.parse_args()
    plan = json.loads(Path(a.plan).read_text())
    root = Path(a.root)
    cells = [cell_evidence(c, plan, root) for c in plan["cells"]]
    prefix = Path(a.out) if a.out else root / "evidence"
    prefix.with_suffix(".json").write_text(json.dumps({"schema": "week-pilot-evidence/1", "run_id": plan["run_id"], "plan": a.plan, "cells": cells}, indent=2) + "\n")
    prefix.with_suffix(".md").write_text(markdown(plan["run_id"], cells))
    print(f"wrote {prefix.with_suffix('.json')} and {prefix.with_suffix('.md')}")


if __name__ == "__main__":
    main()
