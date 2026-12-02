"""The D1 context arms (internal-task): how a frontier Harbor cell manages a squeezed context window.

A cell's `context` block is { "arm": "plain" | "fold" | "api", "budget": 32000 | 64000 }. The budget is the most input
tokens one request may carry. Every arm runs the model with a window of budget + OUTPUT_CAP and an output cap of
OUTPUT_CAP, so a harness that keeps its prompt under window minus its output reserve stays under the budget.

- plain: the harness's own context handling and compaction, nothing added (OpenClaw's legacy engine, Claude Code's
  auto-compact, Codex's compaction).
- fold (OpenClaw only): context-arms/he-fold, an OpenClaw context engine that owns compaction and folds the oldest tool
  results into digests with an unfold(id) tool.
- api (OpenClaw only): context-arms/he-ctxapi, an OpenClaw context engine with a context_compact tool for the model, an
  85% budget cue on tool results, and OpenClaw's own compaction when the model never calls it.

Both plugins are eval-only and live in this repository; files are written into the task container at setup and their
sha256 recorded in harness_settings.json. A launch check (openclaw plugins inspect --runtime) must show the engine and
its tool loaded, or the trial stops before the agent starts (HE-CONTEXT-002). agents.py FrontierOpenClaw also requires
the installed openclaw --version to be the job's version (HE-CONTEXT-003).
"""
from __future__ import annotations

import base64
import hashlib
import shlex
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ARMS = ("plain", "fold", "api")
BUDGETS = (32000, 64000)
OUTPUT_CAP = 16000
HOSTS = {"plain": ("openclaw", "claude-code", "codex"), "fold": ("openclaw",), "api": ("openclaw",)}
ROOT = "/opt/he-context"
LOG = "/logs/agent/he-context.jsonl"
FOLD_DIR = "/tmp/he-fold"
PLUGINS = {"fold": ("he-fold", "unfold"), "api": ("he-ctxapi", "context_compact")}
PLUGIN_FILES = ("index.js", "openclaw.plugin.json", "package.json")
FOLD_SETTINGS = {"target": 0.5, "keep": 2, "unfoldCap": 12000}
CUE_AT = 0.85


class ContextRefused(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code} {message}")
        self.code = code


def resolve(harness: str, context: dict[str, Any]) -> dict[str, Any]:
    """A cell's context block, checked: the arm, the budget, the window and output cap every arm runs with."""
    if not isinstance(context, dict) or set(context) != {"arm", "budget"}:
        raise ContextRefused("HE-CONTEXT-001", f"a context block is exactly {{arm, budget}}, not {context!r}")
    arm, budget = context["arm"], context["budget"]
    if arm not in ARMS:
        raise ContextRefused("HE-CONTEXT-001", f"context arm {arm!r} is not one of {', '.join(ARMS)}")
    if budget not in BUDGETS:
        raise ContextRefused("HE-CONTEXT-001", f"context budget {budget!r} is not one of {', '.join(map(str, BUDGETS))}")
    if harness not in HOSTS[arm]:
        raise ContextRefused("HE-CONTEXT-001", f"the {arm} arm runs on {', '.join(HOSTS[arm])}, not {harness}")
    return {"arm": arm, "budget": budget, "window": budget + OUTPUT_CAP, "output_cap": OUTPUT_CAP}


def limits(spec: dict[str, Any], resolved: dict[str, Any] | None) -> dict[str, Any]:
    """A pin.json model row with the arm's window and output cap in place of the model's own limits."""
    if resolved is None:
        return spec
    return {**spec, "context_window": resolved["window"], "max_output_tokens": resolved["output_cap"],
            "source": f"D1 context budget {resolved['budget']} (window {resolved['window']} = budget + output cap {resolved['output_cap']}), in place of {spec.get('source')}"}


def plugin_dir(resolved: dict[str, Any]) -> str:
    return f"{ROOT}/{PLUGINS[resolved['arm']][0]}"


def files(resolved: dict[str, Any]) -> list[dict[str, Any]]:
    """The plugin's files for the task container, each with its sha256 and the shell that writes it."""
    if resolved["arm"] == "plain":
        return []
    name = PLUGINS[resolved["arm"]][0]
    out = []
    for f in PLUGIN_FILES:
        body = (HERE / "context-arms" / name / f).read_bytes()
        path = f"{ROOT}/{name}/{f}"
        q = shlex.quote(path)
        out.append({"path": path, "sha256": hashlib.sha256(body).hexdigest(), "bytes": len(body),
                    "command": f"mkdir -p \"$(dirname {q})\" && printf %s {base64.b64encode(body).decode()} | base64 -d > {q} && chmod 644 {q}"})
    return out


def openclaw_config(resolved: dict[str, Any] | None) -> dict[str, Any]:
    """The openclaw.json overlay of an arm: nothing for plain (the legacy engine), else the plugin loaded from its path,
    selected in the contextEngine slot, with its settings."""
    if resolved is None or resolved["arm"] == "plain":
        return {}
    name = PLUGINS[resolved["arm"]][0]
    config: dict[str, Any] = {"log": LOG, "dir": FOLD_DIR, **FOLD_SETTINGS} if resolved["arm"] == "fold" else {"log": LOG, "budget": resolved["budget"], "cueAt": CUE_AT}
    return {"plugins": {"load": {"paths": [plugin_dir(resolved)]}, "slots": {"contextEngine": name},
                        "entries": {name: {"enabled": True, "config": config}}}}


def launch_check(resolved: dict[str, Any], node_major: int | str) -> dict[str, str] | None:
    """The launch-time check that the engine and its tool are loaded: 'ok' or what is missing."""
    if resolved["arm"] == "plain":
        return None
    name, tool = PLUGINS[resolved["arm"]]
    js = ("const err=()=>{try{return ' stderr: '+require('fs').readFileSync('/tmp/he-inspect.err','utf8').slice(-300)}catch{return ''}};"
          "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{let p;try{p=JSON.parse(s).plugin}catch{console.log('unreadable'+err());return}"
          f"const m=[];if(p.status!=='loaded')m.push('status='+p.status);if(!(p.contextEngineIds||[]).includes('{name}'))m.push('no engine');"
          f"if(!(p.toolNames||[]).includes('{tool}'))m.push('no tool');console.log(m.length?m.join(',')+err():'ok')}})")
    return {"name": f"openclaw plugins inspect {name} --runtime shows the engine and {tool} loaded",
            "command": f". ~/.nvm/nvm.sh >/dev/null && nvm use {node_major} >/dev/null && openclaw plugins inspect {name} --runtime --json 2>/tmp/he-inspect.err | node -e {shlex.quote(js)}",
            "expect": "ok"}


def record(resolved: dict[str, Any] | None) -> dict[str, Any] | None:
    """What harness_settings.json records about the arm."""
    if resolved is None:
        return None
    out: dict[str, Any] = {**resolved}
    if resolved["arm"] != "plain":
        out["plugin"] = PLUGINS[resolved["arm"]][0]
        out["files"] = [{k: f[k] for k in ("path", "sha256", "bytes")} for f in files(resolved)]
        out["config"] = openclaw_config(resolved)["plugins"]["entries"][out["plugin"]]["config"]
    return out
