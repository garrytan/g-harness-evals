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
import json
import math
import re
from collections import Counter
from pathlib import Path
from typing import Any

GSTACK = re.compile(r"gstack", re.I)
GBRAIN = re.compile(r"gbrain", re.I)
# A gbrain call: an MCP tool named mcp__gbrain__* (Claude Code's tool name, or inside Codex's code-mode exec input) or the CLI.
GBRAIN_CALL = re.compile(r"mcp__gbrain__|\bgbrain\s")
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
_SKILL_TOOLS = frozenset({"Skill", "skill", "skill_view"})
_READ_TOOLS = frozenset({"Read", "read_file", "view_file", "open_file", "files"})
_SHELL_TOOLS = frozenset({"Bash", "bash", "exec", "exec_command", "shell", "shell_command", "local_shell", "run_command", "terminal", "execute"})
_GSTACK_SKILL_DOC_RE = re.compile(
    r"(?:(?:^|[\s'\"/(=])(?:(?:\.codex|\.agents)/skills/(?:gstack(?:/([\w.-]+))?|gstack-([\w.-]+))|\.claude/skills/(?:gstack(?:/([\w.-]+))?|([\w.-]+)))|/opt/gstack-bundle/gstack(?:/([\w.-]+))?)/(?:SKILL\.md|sections/[\w.-]+\.md)(?=$|[\s'\"\\);|&])"
)
_SHELL_SEG_RE = re.compile(r";|&&|\|\||\||\n")
_SHELL_READ_CMD_RE = re.compile(r"^(?:cat|head|tail|sed|awk|nl|less|more|bat|python3?|node|bun|perl|ruby|jq)\b")
_SHELL_WRAPPER_RE = re.compile(r"^(?:env|timeout|stdbuf|nohup|nice|time|sudo|command|exec)\b")
_SHELL_INTERP_RE = re.compile(r"^(?:bash|sh|zsh|dash|bun|node|python3?|ruby|perl)$")
_GSTACK_BIN_RE = re.compile(r"(?:^|/)(?:gstack-(?!code-|gbrain-)([\w.-]+)|(?:skills/gstack|/opt/gstack-bundle/gstack)(?:/[\w.-]+)*/bin/(?!gstack-code-|gstack-gbrain-)([\w.-]+))$")
_EXEC_CMD_LIT_RE = re.compile(r"\bcmd\s*:\s*(\"(?:[^\"\\]|\\.)*\"|\'(?:[^\'\\]|\\.)*\'|\x60(?:[^\x60\\]|\\.)*\x60)")
_CODE_READ_RE = re.compile(r"\b(?:readFileSync|readFile|open|Path)\s*\(")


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


def _skill_doc_activated(text: str) -> bool:
    for m in _GSTACK_SKILL_DOC_RE.finditer(text):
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
        elif isinstance(v, list):
            out.append(" ".join(str(x) for x in v))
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


def _segment_runs_gstack_helper(seg: str) -> bool:
    s = seg.strip().lstrip("(").strip()
    if not s:
        return False
    tokens = re.split(r"\s+", s)
    i = 0
    while i < len(tokens):
        tok = tokens[i].strip("'\"")
        if not tok:
            i += 1
            continue
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", tok):
            i += 1
            continue
        if _SHELL_WRAPPER_RE.match(tok):
            i += 1
            while i < len(tokens) and (tokens[i].startswith("-") or re.fullmatch(r"\d+(?:\.\d+)?[smhd]?", tokens[i])):
                i += 1
            continue
        break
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


def is_gstack_activation(fn_name: str, args: Any) -> bool:
    """True when a tool call genuinely invokes a gstack skill, reads a gstack SKILL.md/section doc, or runs a gstack
    helper binary; False for incidental mentions such as `rg --files /opt/gstack-bundle`, `ls`, or gbrain-only helpers."""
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
        path = str(parsed.get("file_path") or parsed.get("path") or "")
        return _skill_doc_activated(path)
    if fn_name in _SHELL_TOOLS:
        for cmd in _extract_shell_commands(fn_name, parsed):
            if _CODE_READ_RE.search(cmd) and _skill_doc_activated(cmd):
                return True
            for seg in _SHELL_SEG_RE.split(cmd):
                s = seg.strip().lstrip("(").strip()
                if not s:
                    continue
                if _segment_runs_gstack_helper(s):
                    return True
                lead = re.sub(r"^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+", "", s)
                if (_SHELL_READ_CMD_RE.match(lead) or re.search(r"<\s*['\"]?[^\s'\"]*(?:SKILL\.md|sections/[\w.-]+\.md)", s)) and _skill_doc_activated(s):
                    return True
        return False
    return False
# OpenAI's cybersecurity flag inside a 200 stream: Codex ends the turn on it, and the proxy cannot see it as a safety stop.
CYBER_FLAG = re.compile(r'"type":"turn\.failed","error":\{"message":"This content was flagged for possible cybersecurity risk')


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


def read_tool_calls(trial: Path) -> tuple[list[tuple[str, Any]], bool]:
    """Return (calls, captured). captured is False when no valid, complete, verified transcript exists."""
    f = trial / "agent" / "trajectory.json"
    if f.exists():
        try:
            doc = json.loads(f.read_text())
        except (json.JSONDecodeError, OSError):
            return [], False
        steps = doc.get("steps") if isinstance(doc, dict) else None
        if not isinstance(steps, list) or len(steps) == 0:
            return [], False
        return [(str(c.get("function_name") or ""), c.get("arguments")) for s in steps if isinstance(s, dict) for c in (s.get("tool_calls") or []) if isinstance(c, dict)], True
    q = trial / "agent" / "qm-session.json"
    if q.exists():
        try:
            doc = json.loads(q.read_text())
        except (json.JSONDecodeError, OSError):
            return [], False
        if not isinstance(doc, dict) or doc.get("http") != 200 or doc.get("has_more"):
            return [], False
        is_audit = doc.get("schema") == "qm-turn-audit/1"
        if is_audit and doc.get("verified") is not True:
            return [], False
        if not is_audit and doc.get("verified") is False:
            return [], False
        items = doc.get("items")
        if is_audit and (not isinstance(items, list) or len(items) == 0):
            return [], False
        if isinstance(doc.get("tool_calls"), list):
            return [(str(c.get("tool") or ""), c.get("args")) for c in doc["tool_calls"] if isinstance(c, dict)], True
    return [], False


def tool_calls(trial: Path) -> list[tuple[str, Any]]:
    return read_tool_calls(trial)[0]


def request_mentions(trial: Path) -> dict[str, Any]:
    f = trial / "proxy-capture" / "proxy-requests.ndjson"
    n: dict[str, Any] = {"requests": 0, "gstack": 0, "gbrain": 0, "captured": False, "truncated": False}
    if not f.exists():
        return n
    try:
        raw = f.read_text(errors="replace")
    except OSError:
        return n
    saw_request = False
    for line in raw.splitlines():
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            n["truncated"] = True
            n["gstack"] += bool(GSTACK.search(line))
            n["gbrain"] += bool(GBRAIN.search(line))
            continue
        if isinstance(obj, dict) and obj.get("truncated") is True:
            n["truncated"] = True
            continue
        saw_request = True
        n["requests"] += 1
        n["gstack"] += bool(GSTACK.search(line))
        n["gbrain"] += bool(GBRAIN.search(line))
    n["captured"] = saw_request and not n["truncated"]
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
    calls, captured = read_tool_calls(d)
    t["transcript_captured"] = captured
    t["tool_calls"] = len(calls)
    t["gstack_calls"] = sum(1 for f, a in calls if is_gstack_activation(f, a))
    t["skill_calls"] = sum(1 for f, _ in calls if f == "Skill")
    t["gbrain_calls"] = sum(1 for f, a in calls if GBRAIN.search(f) or GBRAIN_CALL.search(json.dumps(a)))
    t["requests_mentioning"] = request_mentions(d)
    wk = d / "agent" / "week"
    t["setup_ok"] = "ok=1" in read(wk / "setup.txt")
    sg = read(wk / "setup-gbrain.txt").split()
    if sg:
        t["gbrain_setup"] = dict(x.split("=", 1) for x in sg if "=" in x)
        t["gbrain_first"] = "first" in sg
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


def cell_evidence(c: dict[str, Any], plan: dict[str, Any], root: Path) -> dict[str, Any]:
    runs = []
    for w in plan["windows"]:
        for n in range(1, (len(w.get("single_tickets") or []) or c.get("runs") or plan["runs_per_window"]) + 1):
            wr = root / c["id"] / w["id"] / f"r{n}"
            f = wr / "records" / "trials.jsonl"
            recs = [json.loads(x) for x in f.read_text().splitlines() if x.strip()] if f.exists() else []
            last = latest(recs)
            tickets = [ticket_evidence(wr, last[k], c["harness"]) for k in sorted(last)]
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
        clean["gstack_tool_calls"] = sum(t.get("gstack_calls", 0) for t in all_t)
        clean["requests_mentioning_gstack"] = sum((t.get("requests_mentioning") or {}).get("gstack", 0) for t in all_t)
    if not wants_gbrain:
        clean["gbrain_tool_calls"] = sum(t.get("gbrain_calls", 0) for t in all_t)
        clean["requests_mentioning_gbrain"] = sum((t.get("requests_mentioning") or {}).get("gbrain", 0) for t in all_t)
    # The verdict counts tool calls into the part an arm lacks. Request text counts too in an arm with neither part; an arm
    # that has one part sees the other's name by design (gstack's skills mention gbrain, and the gbrain arm's gstack install
    # and code source carry gstack's name), so there it is reported beside the verdict but not counted in it.
    missing_captures = sum(1 for t in ran if not t.get("transcript_captured"))
    missing_request_captures = sum(1 for t in ran if not (t.get("requests_mentioning") or {}).get("captured"))
    truncated_request_captures = sum(1 for t in ran if bool((t.get("requests_mentioning") or {}).get("truncated")))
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
    elif len(ran) == 0 or missing_captures > 0 or (need_request_audit and (missing_request_captures > 0 or truncated_request_captures > 0)):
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
