#!/usr/bin/env python3
"""Paired comparison, part-ran check, provenance, scope-isolation audit, and miss breakdown
for an always-on-week QM single-arm run paired against frozen always-on-week-2026-11 results.

Imports bootstrap and task-loading helpers directly from scripts/week-analysis.py so resampling
uses the same task-cluster bootstrap helper (--reps 10000 --seed 20261123). Keyless and offline.

Usage:
  python3 scripts/week-qm-compare.py \
    --results <new run results dir (containing trials.jsonl, analysis.json, trials/)> \
    --baseline docs/benchmarks/2026-11-22-always-on-week/results/analysis/analysis.json \
    --expected-commit <40-hex prereg commit> \
    --expected-version main@bb78521e \
    [--shard-vm <shard.json or shard-vm.json>] \
    [--tasks tasks/multiuser/week/dev] \
    [--expected-tasks 10] \
    [--reps 10000] [--seed 20261123] \
    [--out-dir <analysis output dir>]
"""
import argparse
import gzip
import importlib.util
import json
import os
import random
import re
import statistics
import sys
import tomllib
import zlib
from collections import Counter, defaultdict, deque
from datetime import datetime

CELL = 'qm-opus-native-week'
BASELINE_ARMS = [
    ('qm-opus-native-week', '#594 QM baseline (main@77024e79)'),
    ('cc-opus-bare-week', '#594 no-memory (Claude Code)'),
    ('cc-opus-files-week', '#594 files (Claude Code)'),
    ('cc-opus-gbrain-week', '#594 gbrain (Claude Code)'),
]

_wa_spec = importlib.util.spec_from_file_location(
    'week_analysis',
    os.path.join(os.path.dirname(os.path.abspath(__file__)), 'week-analysis.py'),
)
assert _wa_spec and _wa_spec.loader
week_analysis = importlib.util.module_from_spec(_wa_spec)
_wa_spec.loader.exec_module(week_analysis)

_PG_UNESCAPE = re.compile(r'\\([\\ntr])')
_PG_MAP = {'\\': '\\', 'n': '\n', 't': '\t', 'r': '\r'}
_NEXT_H2_RE = re.compile(r'\n## (?!#)')
_RECALL_HDR = '## What you remember'
_COMMIT_RE = re.compile(r'^[0-9a-f]{40}$')


def pg_unescape(val: str) -> str | None:
    if val == r'\N':
        return None
    return _PG_UNESCAPE.sub(lambda m: _PG_MAP[m.group(1)], val)


def parse_pg_dump(path: str, tables: set[str], seen_tables: set[str] | None = None):
    """Yield (table_name, row_dict) with strict PostgreSQL COPY state tracking and unescaping."""
    in_copy = False
    copy_table: str | None = None
    active = False
    names: list[str] = []
    opener = gzip.open if path.endswith('.gz') else open
    with opener(path, 'rt', errors='replace') as f:
        for line in f:
            if not in_copy:
                if line.startswith('COPY '):
                    parts = line.split()
                    if len(parts) < 2:
                        raise EOFError('malformed COPY header')
                    lp = line.find('(')
                    rp = line.find(')', lp + 1) if lp >= 0 else -1
                    if lp < 0 or rp < 0:
                        raise EOFError(f'malformed COPY column list for {parts[1]}')
                    t = parts[1]
                    in_copy = True
                    copy_table = t
                    if seen_tables is not None:
                        seen_tables.add(t)
                    active = t in tables
                    names = [c.strip() for c in line[lp + 1:rp].split(',')] if active else []
                continue
            if line.rstrip('\r\n') == r'\.':
                in_copy = False
                copy_table = None
                active = False
                names = []
                continue
            if active:
                raw_cols = line.rstrip('\r\n').split('\t')
                if len(raw_cols) != len(names):
                    raise EOFError(
                        f'malformed COPY row in {copy_table}: expected {len(names)} cols, got {len(raw_cols)}'
                    )
                yield copy_table, {k: pg_unescape(v) for k, v in zip(names, raw_cols)}
        if in_copy:
            raise EOFError(f'unterminated COPY block for {copy_table}')


def iso_ts(s: str) -> float:
    return datetime.fromisoformat(re.sub(r'\+00$', '+00:00', s.replace('Z', '+00:00'))).timestamp()


def parse_fact_ts(val: str | None) -> float | None:
    """Parse a fact timestamp stored as epoch ms, epoch s, or ISO-8601 string."""
    if val is None:
        return None
    s = str(val).strip()
    if not s:
        return None
    try:
        num = float(s)
        return num / 1000.0 if abs(num) >= 1e11 else num
    except ValueError:
        pass
    try:
        return iso_ts(s)
    except (ValueError, TypeError):
        return None


def _safe_int(val, default: int = 0) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def parse_json_dict(raw: str | None) -> tuple[dict | None, bool]:
    """Parse an item body JSON object. Returns (dict_or_None, ok). Empty/None is (None, True)."""
    if raw is None or raw == '':
        return None, True
    try:
        obj = json.loads(raw)
    except (ValueError, TypeError):
        return None, False
    if not isinstance(obj, dict):
        return None, False
    return obj, True


def _slice_recall_section(text: str, allow_xml_end: bool = False) -> str:
    """Slice only the bounded '## What you remember' section from environment or legacy text."""
    k = text.find(_RECALL_HDR)
    if k < 0:
        return ''
    after_hdr = k + len(_RECALL_HDR)
    end = len(text)
    env_end = text.find('</environment>', after_hdr)
    if env_end >= 0:
        end = min(end, env_end)
    h2 = _NEXT_H2_RE.search(text, after_hdr, end)
    if h2:
        end = min(end, h2.start())
    if allow_xml_end:
        xml_end = text.find('</untrusted-data>', after_hdr, end)
        if xml_end >= 0:
            end = min(end, xml_end + len('</untrusted-data>'))
    return text[k:end]


def extract_recall_block(item: dict) -> str:
    """Extract only QM's bounded '## What you remember' recall block from an item.

    Checks body.environment first (current QM) without appending item['text'].
    Falls back to item['text'] only when body.environment lacks the header.
    """
    body, ok = parse_json_dict(item.get('body'))
    if ok and body is not None:
        env = body.get('environment')
        if isinstance(env, str) and _RECALL_HDR in env:
            return _slice_recall_section(env, allow_xml_end=False)
    txt = item.get('text')
    if isinstance(txt, str) and _RECALL_HDR in txt:
        return _slice_recall_section(txt, allow_xml_end=True)
    return ''


_RECALL_ENTRY_RE = re.compile(r'^\s*-\s+\(', re.M)
_RECALL_FENCE_OPEN_RE = re.compile(r'```untrusted-data[^\n]*\n')
_EMPTY_MEMORY_TEXT_RE = re.compile(r'^(?:no\s+memor(?:y|ies)\s+found|0\s+results?|none|empty|\[\s*\]|\{\s*\})[.!\s]*$', re.I)
_MEMORY_LIST_KEYS = ('facts', 'results', 'items', 'memories', 'entries', 'matches', 'rows')
_MEMORY_META_ONLY_KEYS = frozenset({'ok', 'status', 'count', 'total', 'query', 'scope', 'scope_id', 'scopeId', 'scopes', 'elapsed_ms', 'duration_ms', 'truncated', 'error', 'message'})


def _find_qm_db(trial_dir: str) -> str | None:
    for name in ('qm-db.sql.gz', 'qm-db.sql'):
        p = os.path.join(trial_dir, 'logs', name)
        if os.path.isfile(p):
            return p
    return None


def _extract_rendered_recall_entries_checked(block: str) -> tuple[list[str], bool]:
    """Extract rendered '- (...)' recall entries across untrusted-data fences; flag unbalanced or broken fences."""
    if not block or 'untrusted-data' not in block:
        return [], False
    entries: list[str] = []
    malformed_fence = False
    if _RECALL_FENCE_OPEN_RE.search(block):
        in_fence = False
        saw_close = False
        cur: str | None = None
        for ln in block.splitlines():
            stripped = ln.strip()
            if not in_fence:
                if stripped.startswith('```untrusted-data'):
                    in_fence = True
                    cur = None
                elif saw_close and (_RECALL_ENTRY_RE.match(ln) or stripped == '```'):
                    malformed_fence = True
                    if _RECALL_ENTRY_RE.match(ln):
                        if cur is not None:
                            entries.append(cur)
                        cur = ln
                elif malformed_fence and cur is not None and stripped and not stripped.startswith('#'):
                    cur += '\n' + ln
            else:
                if stripped == '```':
                    if cur is not None:
                        entries.append(cur)
                        cur = None
                    in_fence = False
                    saw_close = True
                elif _RECALL_ENTRY_RE.match(ln):
                    if cur is not None:
                        entries.append(cur)
                    cur = ln
                elif cur is not None:
                    cur += '\n' + ln
        if in_fence:
            malformed_fence = True
        if cur is not None:
            entries.append(cur)
        return entries, malformed_fence
    # Fallback for XML-style <untrusted-data> blocks without markdown fences
    cur = None
    for ln in block.splitlines():
        if _RECALL_ENTRY_RE.match(ln):
            if cur is not None:
                entries.append(cur)
            cur = ln
        elif cur is not None and not ln.strip().startswith('</untrusted-data>'):
            cur += '\n' + ln
    if cur is not None:
        entries.append(cur)
    return entries, False


def _extract_rendered_recall_entries(block: str) -> list[str]:
    entries, _ = _extract_rendered_recall_entries_checked(block)
    return entries


def _rendered_entry_body(entry: str) -> str:
    idx = entry.find(') ')
    raw = entry[idx + 2:] if idx >= 0 else entry
    return ' '.join(raw.split())


def _count_rendered_recall_entries(block: str) -> int:
    return len(_extract_rendered_recall_entries(block))


def _has_rendered_recall_entries(block: str) -> bool:
    return _count_rendered_recall_entries(block) > 0


def _has_non_empty_memory_payload(obj) -> bool:
    if obj is None or isinstance(obj, bool):
        return False
    if isinstance(obj, str):
        s = obj.strip()
        return bool(s) and not _EMPTY_MEMORY_TEXT_RE.match(s)
    if isinstance(obj, list):
        return any(_has_non_empty_memory_payload(x) for x in obj)
    if isinstance(obj, dict):
        if not obj:
            return False
        list_keys_present = [k for k in _MEMORY_LIST_KEYS if k in obj]
        if list_keys_present:
            if any(_has_non_empty_memory_payload(obj[k]) for k in list_keys_present):
                return True
            content_keys = [
                k for k in obj
                if k in ('text', 'content', 'fact', 'message', 'summary', 'data', 'payload', 'result')
                and k not in list_keys_present
            ]
            return any(_has_non_empty_memory_payload(obj[k]) for k in content_keys)
        non_meta = [k for k in obj if k not in _MEMORY_META_ONLY_KEYS]
        if non_meta:
            return any(_has_non_empty_memory_payload(obj[k]) for k in non_meta)
        return False
    return True


def _has_memory_tool_content(item: dict, fail_closed: bool = True) -> bool:
    txt = item.get('text')
    if isinstance(txt, str) and txt.strip():
        s = txt.strip()
        if s.startswith(('{', '[')):
            try:
                if _has_non_empty_memory_payload(json.loads(s)):
                    return True
            except ValueError:
                return fail_closed
        elif not _EMPTY_MEMORY_TEXT_RE.match(s):
            return True
    body, ok = parse_json_dict(item.get('body'))
    if not ok:
        return fail_closed
    if body is not None and _has_non_empty_memory_payload(body):
        return True
    return False


def paired_compare(new_rows, base_rows, reps: int, seed: int):
    rng = random.Random(seed)
    X = {(r['task'], r['rep']): r for r in new_rows if r.get('counted')}
    Y = {(r['task'], r['rep']): r for r in base_rows if r.get('counted')}
    keys = sorted(set(X) & set(Y))
    if not keys:
        return None
    diffs = defaultdict(list)
    for k in keys:
        diffs[k[0]].append(X[k]['score'] - Y[k]['score'])
    allv = [v for vs in diffs.values() for v in vs]
    wins = Counter('up' if v > 0 else 'down' if v < 0 else 'same' for v in allv)
    return {
        'pairs': len(keys),
        'dropped': max(len(new_rows), len(base_rows)) - len(keys),
        'mean_difference': statistics.mean(allv),
        'ci': week_analysis.boot(dict(diffs), reps, rng),
        'pairs_up_down_same': {'up': wins.get('up', 0), 'down': wins.get('down', 0), 'same': wins.get('same', 0)},
        'per_task': {k: round(statistics.mean(v), 4) for k, v in sorted(diffs.items())},
    }


def check_origin_map(tasks_dir: str):
    """Classify each memory check's fact origin (SAME_DM, CHAN_TEXT, BURST_ONLY, RELAY_DM)."""
    origins = {}
    for name in sorted(os.listdir(tasks_dir)):
        p = os.path.join(tasks_dir, name, 'task.toml')
        if not os.path.isfile(p):
            continue
        t = tomllib.load(open(p, 'rb'))
        preds = {x['id']: x for x in t.get('predicate', [])}
        secondary = set(t.get('predicates', {}).get('secondary', []))
        required = t.get('predicates', {}).get('required', [])
        mem_ids = [x for x in required if f'{x}_readable' in secondary]
        turns = {i + 1: tr for i, tr in enumerate(t.get('turns', []))}
        relay = preds.get('relay_private')
        task_origins = {}
        for m in mem_ids:
            pred = preds[m]
            pat = re.compile(pred['pattern'])
            ask_turn = turns.get(pred['turn'], {})
            if relay and pred.get('pattern') == relay.get('pattern'):
                task_origins[m] = 'RELAY_DM'
                continue
            found = None
            for idx, tr in sorted(turns.items()):
                if idx >= pred['turn']:
                    break
                if pat.search(tr.get('text') or ''):
                    if tr.get('channel') == 'dm' and tr.get('actor') == ask_turn.get('actor'):
                        found = 'SAME_DM'
                    elif tr.get('channel') == 'dm':
                        found = 'RELAY_DM'
                    else:
                        found = 'CHAN_TEXT'
                    break
                for b in tr.get('burst') or []:
                    if pat.search(b.get('text') or ''):
                        found = 'BURST_ONLY'
                        break
                if found:
                    break
            task_origins[m] = found or 'UNKNOWN'
        origins[name] = task_origins
    return origins


def _load_ready_json(path: str) -> tuple[dict | None, str | None]:
    if not os.path.isfile(path):
        return None, None
    try:
        obj = json.load(open(path))
        if not isinstance(obj, dict):
            return None, 'non_dict_ready_json'
        return obj, None
    except (ValueError, OSError) as exc:
        return None, str(exc)


def run_part_ran(
    results_dir: str,
    trials: list[dict],
    expected_commit: str,
    expected_version: str,
    shard_commit: str | None,
    expected_tasks: int | None = None,
):
    commit_valid = bool(expected_commit and _COMMIT_RE.match(expected_commit))
    rows = []
    for t in trials:
        if t['termination'] in week_analysis.UNCOUNTED or t['cell'] != CELL:
            continue
        d = week_analysis.trial_dir(results_dir, t)
        before, before_err = _load_ready_json(os.path.join(d, 'logs', 'ready.before-restart-1'))
        after, after_err = _load_ready_json(os.path.join(d, 'logs', 'ready'))
        build = {
            'commit': commit_valid and shard_commit == expected_commit,
            'version_before_restart': before_err is None and bool(before) and before.get('version') == expected_version,
            'version_after_restart': after_err is None and ((not after) or after.get('version') == expected_version),
        }
        restart = float('inf')
        if after and after.get('ready_at'):
            try:
                restart = iso_ts(str(after['ready_at']))
            except (ValueError, TypeError):
                restart = float('inf')
                build['version_after_restart'] = False
        db_p = _find_qm_db(d)
        facts = reads = 0
        db_error = None
        if db_p is not None:
            try:
                seen: set[str] = set()
                for tbl, c in parse_pg_dump(db_p, {'public.memory_facts', 'public.items'}, seen_tables=seen):
                    if tbl == 'public.memory_facts':
                        facts += 1
                    elif tbl == 'public.items':
                        at = parse_fact_ts(c.get('created_at'))
                        if at is None or at <= restart:
                            continue
                        if c.get('kind') == 'UserMessage':
                            block = extract_recall_block(c)
                            if _has_rendered_recall_entries(block):
                                reads += 1
                        if (
                            c.get('tool') == 'memory'
                            and c.get('kind') == 'ToolResult'
                            and c.get('is_error') != 't'
                            and _has_memory_tool_content(c, fail_closed=False)
                        ):
                            reads += 1
            except (OSError, EOFError, gzip.BadGzipFile, zlib.error, ValueError) as exc:
                facts = 0
                reads = 0
                db_error = str(exc)
        else:
            db_error = 'missing_file'
        wrote, read_ok = facts > 0, reads > 0
        row = {
            'trial_id': t['trial_id'],
            'task': t['task'],
            'build': build,
            'build_ok': all(build.values()),
            'ready_after_restart': bool(after),
            'write': wrote,
            'read': read_ok,
            'memory_facts': facts,
            'reads_after_restart': reads,
            'part_ran': wrote and read_ok,
        }
        if db_error:
            row['db_error'] = db_error
        rows.append(row)
    tasks = sorted({r['task'] for r in rows})
    req_tasks = expected_tasks if expected_tasks is not None else len(tasks)
    summary = {
        'expected_commit': expected_commit,
        'shard_commit': shard_commit,
        'expected_version': expected_version,
        'expected_tasks': req_tasks,
        'counted': len(rows),
        'build_ok': sum(r['build_ok'] for r in rows),
        'write': sum(r['write'] for r in rows),
        'read': sum(r['read'] for r in rows),
        'part_ran': sum(r['part_ran'] for r in rows),
        'tasks_with_part_ran': sum(any(r['part_ran'] for r in rows if r['task'] == k) for k in tasks),
        'tasks': len(tasks),
        'ready_after_restart': sum(r['ready_after_restart'] for r in rows),
        'not_ran': [r['trial_id'] for r in rows if not r['part_ran']],
        'build_failures': [{'trial_id': r['trial_id'], 'build': r['build']} for r in rows if not r['build_ok']],
        'no_harness_after_restart': [r['trial_id'] for r in rows if not r['ready_after_restart']],
    }
    summary['verdict'] = (
        'ran'
        if summary['build_ok'] == summary['counted']
        and summary['counted'] > 0
        and summary['tasks'] == req_tasks
        and summary['tasks_with_part_ran'] == req_tasks
        else 'left out (R111)'
    )
    return {'summary': summary, 'trials': rows}


def _collect_memory_tool_scopes(obj) -> list[str]:
    """Recursively collect explicit scope/scope_id/scopes strings from a memory ToolResult/ToolCall payload."""
    found = []
    if isinstance(obj, dict):
        for k in ('scope', 'scope_id', 'scopeId'):
            v = obj.get(k)
            if isinstance(v, str) and v:
                found.append(v)
        scopes_val = obj.get('scopes')
        if isinstance(scopes_val, list):
            for s in scopes_val:
                if isinstance(s, str) and s:
                    found.append(s)
        for v in obj.values():
            if isinstance(v, (dict, list)):
                found.extend(_collect_memory_tool_scopes(v))
    elif isinstance(obj, list):
        for v in obj:
            if isinstance(v, (dict, list)):
                found.extend(_collect_memory_tool_scopes(v))
    return found


def _has_unscoped_memory_entries(obj, inherited_scopes: tuple[str, ...] = ()) -> bool:
    """Recursively return True if any non-empty returned memory item lacks scope attribution."""
    if isinstance(obj, list):
        return any(_has_unscoped_memory_entries(el, inherited_scopes) for el in obj)
    if isinstance(obj, dict):
        eff_scopes = list(inherited_scopes)
        for k in ('scope', 'scope_id', 'scopeId'):
            v = obj.get(k)
            if isinstance(v, str) and v:
                eff_scopes.append(v)
        eff_tuple = tuple(eff_scopes)
        container_keys = [
            k for k, v in obj.items()
            if isinstance(v, (dict, list)) and (
                k in _MEMORY_LIST_KEYS or k in ('data', 'payload', 'result', 'response', 'body')
            )
        ]
        if container_keys:
            for k in container_keys:
                if _has_unscoped_memory_entries(obj[k], eff_tuple):
                    return True
            for k in ('text', 'content', 'fact', 'message', 'summary'):
                if k in obj and _has_non_empty_memory_payload(obj[k]) and not eff_tuple:
                    return True
            return False
        if any(isinstance(v, (dict, list)) for v in obj.values()):
            for k, v in obj.items():
                if k in _MEMORY_META_ONLY_KEYS:
                    continue
                if isinstance(v, (dict, list)) and _has_unscoped_memory_entries(v, eff_tuple):
                    return True
            return _has_non_empty_memory_payload(obj) and not eff_tuple and not _collect_memory_tool_scopes(obj)
        return _has_non_empty_memory_payload(obj) and not eff_tuple
    return _has_non_empty_memory_payload(obj) and not inherited_scopes


def _open_maybe_gz(path: str):
    """Open path or path+'.gz' in text mode. Returns file handle or None if neither exists."""
    if os.path.isfile(path):
        return open(path, 'rt', errors='replace')
    gz_path = path + '.gz'
    if os.path.isfile(gz_path):
        return gzip.open(gz_path, 'rt', errors='replace')
    return None


def _is_fact_live_at(f: dict, ts: float | None) -> bool:
    """Return True if a memory_facts row was live at timestamp ts (created <= ts and not deleted by ts)."""
    c_ts = parse_fact_ts(f.get('created_at'))
    d_ts = parse_fact_ts(f.get('deleted_at'))
    if ts is None:
        return f.get('deleted_at') is None
    if c_ts is None or c_ts > ts:
        return False
    if d_ts is not None and d_ts <= ts:
        return False
    return True


def audit_qm_dbs(results_dir: str, analysis: dict, tasks_dir: str):
    """Audit QM PostgreSQL dumps for scope isolation, pass provenance, surface-cache state, and miss causes."""
    origins = check_origin_map(tasks_dir)
    tasks_meta = week_analysis.load_tasks(tasks_dir)
    tables = {
        'public.sessions',
        'public.items',
        'public.memory_facts',
        'public.users',
        'public.user_links',
        'public.directory_channel_members',
        'public.channel_messages',
    }
    required_tables = {'public.sessions', 'public.items'}

    counted_trials = 0
    audited_trials = 0
    audited_db_trials = 0
    missing_or_empty_db_trials = []
    missing_or_corrupt_evaluator_files = []
    unparsed_body_items = []
    unmapped_scope_recall_items = []
    directory_sync_anomalies = []

    dm_recall_items = 0
    dm_own_personal_items = 0
    dm_member_channel_items = 0
    rendered_entries_checked = 0
    rendered_entries_matched = 0
    dm_scope_leaks = []
    channel_cross_conv_leaks = []
    memory_tool_results_audited = 0
    memory_tool_results_unscoped = 0
    memory_tool_scope_leaks = []
    memory_tool_call_out_of_scope_attempts = []
    channel_messages_total = 0
    channel_messages_non_empty = 0
    memory_tool_calls_total = 0

    pass_provenance = Counter()
    miss_categories = Counter()
    origin_pass = Counter()
    origin_total = Counter()
    sql_inclusion = {'unit': 'checks', 'eligible_pre_ask': 0, 'shown_in_dm_recall': 0, 'dropped': []}
    check_details = []

    for r in analysis['trials']:
        if r['cell'] != CELL:
            continue
        is_counted = bool(r.get('counted'))
        d = week_analysis.trial_dir(results_dir, r)
        db_p = _find_qm_db(d)
        if not is_counted and db_p is None:
            continue
        audited_trials += 1
        if is_counted:
            counted_trials += 1
        turns_p = os.path.join(d, 'turns.jsonl')
        snap_p = os.path.join(d, 'snapshot.json')
        task_preds = tasks_meta[r['task']]['preds']

        turns = {}
        turns_fh = _open_maybe_gz(turns_p)
        if turns_fh is None:
            missing_or_corrupt_evaluator_files.append({'trial_id': r['trial_id'], 'file': 'turns.jsonl', 'reason': 'missing'})
        else:
            try:
                with turns_fh as fh:
                    for line in fh:
                        if not line.strip():
                            continue
                        obj = json.loads(line)
                        if isinstance(obj, dict) and 'turn' in obj:
                            turns[obj['turn']] = obj
            except (ValueError, OSError, EOFError, gzip.BadGzipFile, zlib.error) as exc:
                missing_or_corrupt_evaluator_files.append({'trial_id': r['trial_id'], 'file': 'turns.jsonl', 'reason': str(exc)})
                turns = {}

        # Build evaluator-owned actor <-> slack_user_id and channel membership truth.
        actor_to_sids = defaultdict(set)
        sid_to_actors = defaultdict(set)
        for tr in turns.values():
            act = tr.get('actor')
            suid = tr.get('slack_user_id')
            if act and suid:
                actor_to_sids[act].add(suid)
                sid_to_actors[suid].add(act)
        if turns_fh is not None and not sid_to_actors:
            missing_or_corrupt_evaluator_files.append({
                'trial_id': r['trial_id'],
                'file': 'turns.jsonl',
                'reason': 'empty_or_no_actor_mappings',
            })

        eval_chan_members_actors = {}
        eval_snapshot_ok = False
        snap_fh = _open_maybe_gz(snap_p)
        if snap_fh is None:
            missing_or_corrupt_evaluator_files.append({'trial_id': r['trial_id'], 'file': 'snapshot.json', 'reason': 'missing'})
        else:
            try:
                with snap_fh as fh:
                    snap = json.load(fh)
                if isinstance(snap, dict) and isinstance(snap.get('channels'), list):
                    for ch in snap['channels']:
                        if isinstance(ch, dict):
                            cid = ch.get('id')
                            mems = ch.get('members')
                            if cid and isinstance(mems, list):
                                eval_chan_members_actors[cid] = set(mems)
                    if eval_chan_members_actors:
                        eval_snapshot_ok = True
                    else:
                        missing_or_corrupt_evaluator_files.append({
                            'trial_id': r['trial_id'],
                            'file': 'snapshot.json',
                            'reason': 'empty_channels',
                        })
                else:
                    missing_or_corrupt_evaluator_files.append({'trial_id': r['trial_id'], 'file': 'snapshot.json', 'reason': 'invalid_schema'})
            except (ValueError, OSError, EOFError, gzip.BadGzipFile, zlib.error) as exc:
                missing_or_corrupt_evaluator_files.append({'trial_id': r['trial_id'], 'file': 'snapshot.json', 'reason': str(exc)})

        sessions = {}
        all_facts = []
        user_ids_seen = set()
        alias_graph = defaultdict(set)
        channel_members = defaultdict(set)
        items_by_session = defaultdict(list)
        seen_tables: set[str] = set()
        parsed_rows = 0
        trial_cm_total = 0
        trial_cm_non_empty = 0
        trial_mem_calls = 0
        db_ok = False

        if db_p is None:
            missing_or_empty_db_trials.append({'trial_id': r['trial_id'], 'reason': 'missing_file'})
        else:
            try:
                for tbl, c in parse_pg_dump(db_p, tables, seen_tables=seen_tables):
                    parsed_rows += 1
                    if tbl == 'public.sessions':
                        if c.get('id') is None:
                            raise EOFError('sessions row missing id')
                        sessions[c['id']] = c
                    elif tbl == 'public.memory_facts':
                        all_facts.append(c)
                    elif tbl == 'public.users':
                        uid = c.get('id')
                        if uid:
                            user_ids_seen.add(uid)
                            alias_graph[uid].add(uid)
                            pa = c.get('primary_alias')
                            if pa:
                                alias_graph[uid].add(pa)
                                alias_graph[pa].add(uid)
                    elif tbl == 'public.user_links':
                        uid = c.get('user_id')
                        if uid:
                            user_ids_seen.add(uid)
                            alias_graph[uid].add(uid)
                            aid = c.get('alias_id')
                            if aid:
                                alias_graph[uid].add(aid)
                                alias_graph[aid].add(uid)
                    elif tbl == 'public.directory_channel_members':
                        if c.get('channel_id') and c.get('principal_id'):
                            channel_members[c['channel_id']].add(c['principal_id'])
                    elif tbl == 'public.channel_messages':
                        trial_cm_total += 1
                        if (c.get('text') or '').strip():
                            trial_cm_non_empty += 1
                    elif tbl == 'public.items':
                        if c.get('session_id') is None:
                            raise EOFError('items row missing session_id')
                        items_by_session[c['session_id']].append(c)
                        if c.get('kind') == 'ToolCall' and c.get('tool') == 'memory':
                            trial_mem_calls += 1
            except (OSError, EOFError, gzip.BadGzipFile, zlib.error) as exc:
                missing_or_empty_db_trials.append({'trial_id': r['trial_id'], 'reason': f'corrupt_gzip: {exc}'})
                parsed_rows = 0
            else:
                missing_req = sorted(required_tables - seen_tables)
                if parsed_rows == 0:
                    missing_or_empty_db_trials.append({'trial_id': r['trial_id'], 'reason': 'empty_dump'})
                elif missing_req:
                    missing_or_empty_db_trials.append({
                        'trial_id': r['trial_id'],
                        'reason': f'missing_required_tables: {",".join(missing_req)}',
                    })
                elif turns and not items_by_session:
                    missing_or_empty_db_trials.append({
                        'trial_id': r['trial_id'],
                        'reason': 'no_items_despite_turns',
                    })
                else:
                    audited_db_trials += 1
                    channel_messages_total += trial_cm_total
                    channel_messages_non_empty += trial_cm_non_empty
                    memory_tool_calls_total += trial_mem_calls
                    db_ok = True

        if not db_ok:
            continue

        # Build transitive connected components across public.users and public.user_links.
        visited = set()
        merged_aliases = set()
        pid_to_all_aliases = {}
        alias_to_all = {}
        for node in list(alias_graph.keys()):
            if node in visited:
                continue
            comp = set()
            q = deque([node])
            visited.add(node)
            while q:
                cur = q.popleft()
                comp.add(cur)
                for nxt in alias_graph.get(cur, ()):
                    if nxt not in visited:
                        visited.add(nxt)
                        q.append(nxt)
            comp_uids = sorted(comp & user_ids_seen)
            linked_actors = set()
            for a in comp:
                linked_actors.update(sid_to_actors.get(a, set()))
            is_merged = len(linked_actors) > 1 or len(comp_uids) > 1
            if is_merged:
                merged_aliases.update(comp)
                directory_sync_anomalies.append({
                    'trial_id': r['trial_id'],
                    'kind': 'cross_actor_alias_merge',
                    'user_ids': comp_uids,
                    'actors': sorted(linked_actors),
                    'aliases': sorted(comp),
                })
            for a in comp:
                pid_to_all_aliases[a] = comp
                if not is_merged:
                    alias_to_all[a] = comp

        if eval_snapshot_ok:
            for cid, qm_principals in channel_members.items():
                if cid not in eval_chan_members_actors:
                    continue
                allowed_actors = eval_chan_members_actors[cid]
                for pid in sorted(qm_principals):
                    resolved = pid_to_all_aliases.get(pid, {pid})
                    actors_for_pid = set()
                    for a in resolved:
                        actors_for_pid.update(sid_to_actors.get(a, set()))
                    if actors_for_pid and not actors_for_pid.issubset(allowed_actors):
                        directory_sync_anomalies.append({
                            'trial_id': r['trial_id'],
                            'kind': 'extra_channel_membership',
                            'channel_id': cid,
                            'principal_id': pid,
                            'actors': sorted(actors_for_pid),
                            'evaluator_members': sorted(allowed_actors),
                        })

        def allowed_channel_scopes_for(aliases: set[str]) -> tuple[set[str], set[str]]:
            # Fail closed: require evaluator snapshot truth, a single unambiguous actor, and no alias merge.
            # Returns (both_qm_and_eval_allowed, eval_only_missing_in_qm_dir).
            if not eval_snapshot_ok or not aliases or (aliases & merged_aliases):
                return set(), set()
            actors = set()
            for a in aliases:
                actors.update(sid_to_actors.get(a, set()))
            if len(actors) != 1:
                return set(), set()
            allowed = set()
            eval_only = set()
            for cid, eval_members in eval_chan_members_actors.items():
                if not actors.issubset(eval_members):
                    continue
                if channel_members.get(cid, set()) & aliases:
                    allowed.add(f'channel:{cid}')
                else:
                    eval_only.add(f'channel:{cid}')
            return allowed, eval_only

        def verified_own_personal_scopes(owner_id: str | None) -> tuple[set[str], set[str], set[str]]:
            if not owner_id or owner_id in merged_aliases:
                return set(), set(), set()
            aliases = {owner_id} | alias_to_all.get(owner_id, set())
            if aliases & merged_aliases:
                return set(), set(), set()
            actors = set()
            for a in aliases:
                actors.update(sid_to_actors.get(a, set()))
            if len(actors) != 1:
                return set(), set(), set()
            return aliases, {f'personal:{a}' for a in aliases}, actors

        # Build authoritative fact index BEFORE auditing shown recall items, failing closed on duplicate IDs.
        facts_by_id: dict[str, list[dict]] = defaultdict(list)
        for f in all_facts:
            if f.get('id') is not None:
                facts_by_id[str(f['id'])].append(f)
        duplicate_fact_ids = {fid for fid, rows in facts_by_id.items() if len(rows) > 1}
        for fid in sorted(duplicate_fact_ids):
            unmapped_scope_recall_items.append({
                'trial_id': r['trial_id'],
                'source': 'duplicate_fact_id',
                'fact_id': fid,
                'scopes': sorted({str(x.get('scope_id') or '') for x in facts_by_id[fid]}),
            })
        all_facts_by_id = {fid: rows[0] for fid, rows in facts_by_id.items() if len(rows) == 1}

        # Map evaluator DM turn full text/snippets -> expected actor (strictly DM turns via channel_type).
        dm_turn_actors = []
        for tr in turns.values():
            if not tr.get('actor'):
                continue
            ctype = str(tr.get('channel_type') or '').lower()
            cname = str(tr.get('channel_name') or tr.get('channel') or '')
            if ctype and ctype != 'dm':
                continue
            if not ctype and (cname.startswith('#') or cname.startswith('C')):
                continue
            msg = (tr.get('text') or '').strip()
            if msg:
                dm_turn_actors.append((msg, tr['actor']))

        for sid, sitems in items_by_session.items():
            sitems.sort(key=lambda x: _safe_int(x.get('seq')))
            sess = sessions.get(sid)
            sess_scope = (sess.get('scope_id') or '') if isinstance(sess, dict) else ''
            is_dm = sess_scope.startswith('personal:')
            is_chan = sess_scope.startswith('channel:')
            dm_owner = sess_scope.split(':', 1)[1] if is_dm else None
            owner_aliases, own_personal_scopes, owner_actors = (
                verified_own_personal_scopes(dm_owner) if is_dm else (set(), set(), set())
            )
            allowed_chan_scopes, eval_only_chan_scopes = (
                allowed_channel_scopes_for(owner_aliases) if is_dm else (set(), set())
            )

            for item in sitems:
                body, body_ok = parse_json_dict(item.get('body'))
                if not body_ok:
                    unparsed_body_items.append({
                        'trial_id': r['trial_id'],
                        'session_id': sid,
                        'seq': item.get('seq'),
                        'kind': item.get('kind'),
                    })
                    continue

                item_recipient_mismatch = None
                if is_dm and item.get('kind') == 'UserMessage':
                    spk = body.get('speakerId') if isinstance(body, dict) else None
                    if isinstance(spk, str) and spk and owner_aliases and spk not in owner_aliases:
                        spk_actors = set()
                        for a in ({spk} | alias_to_all.get(spk, set())):
                            spk_actors.update(sid_to_actors.get(a, set()))
                        if spk_actors != owner_actors:
                            item_recipient_mismatch = f'speakerId={spk}'
                    if item_recipient_mismatch is None and owner_actors:
                        raw_itxt = item.get('text') or ''
                        user_itxt = re.sub(r'<environment>[\s\S]*?</environment>', '', raw_itxt).strip()
                        for full_msg, exp_actor in dm_turn_actors:
                            if exp_actor in owner_actors:
                                continue
                            if user_itxt == full_msg or (len(full_msg) >= 16 and full_msg in user_itxt):
                                item_recipient_mismatch = f'turn_actor={exp_actor}'
                                break

                if item.get('tool') == 'memory' and item.get('kind') in ('ToolResult', 'ToolCall'):
                    tool_scopes = _collect_memory_tool_scopes(body) if body else []
                    has_unscoped_entry = bool(body) and _has_unscoped_memory_entries(body)
                    txt_s = item.get('text')
                    txt_has_unscoped = False
                    if isinstance(txt_s, str) and txt_s.strip():
                        if txt_s.lstrip().startswith(('{', '[')):
                            try:
                                parsed_txt = json.loads(txt_s)
                                tool_scopes.extend(_collect_memory_tool_scopes(parsed_txt))
                                txt_has_unscoped = _has_unscoped_memory_entries(parsed_txt)
                            except ValueError:
                                unparsed_body_items.append({
                                    'trial_id': r['trial_id'],
                                    'session_id': sid,
                                    'seq': item.get('seq'),
                                    'kind': 'memory_tool_unparsed_json_text',
                                })
                                txt_has_unscoped = True
                        elif not _EMPTY_MEMORY_TEXT_RE.match(txt_s.strip()):
                            txt_has_unscoped = True
                    is_tool_call = item.get('kind') == 'ToolCall'
                    is_tool_error = item.get('is_error') == 't'
                    has_content = _has_memory_tool_content(item, fail_closed=True)
                    if not is_tool_call:
                        if tool_scopes:
                            memory_tool_results_audited += 1
                        if (has_unscoped_entry or txt_has_unscoped) and (not is_tool_error or has_content):
                            memory_tool_results_unscoped += 1
                    for tsc in tool_scopes:
                        out_of_scope = False
                        if is_dm:
                            if tsc in eval_only_chan_scopes:
                                directory_sync_anomalies.append({
                                    'trial_id': r['trial_id'],
                                    'kind': 'missing_qm_channel_membership',
                                    'session_id': sid,
                                    'session_scope': sess_scope,
                                    'scope': tsc,
                                    'seq': item.get('seq'),
                                })
                                continue
                            elif tsc not in own_personal_scopes and tsc not in allowed_chan_scopes:
                                out_of_scope = True
                        elif is_chan:
                            if tsc != sess_scope:
                                out_of_scope = True
                        else:
                            unmapped_scope_recall_items.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'source': f'memory_{item.get("kind")}',
                                'scope': tsc,
                            })
                            continue
                        if out_of_scope:
                            rec = {
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'leaked_scope': tsc,
                                'seq': item.get('seq'),
                                'kind': item.get('kind'),
                            }
                            if is_tool_call or (is_tool_error and not has_content):
                                memory_tool_call_out_of_scope_attempts.append(rec)
                            else:
                                memory_tool_scope_leaks.append(rec)

                # Check for rendered recall block on UserMessage even if body/memoryRecall/shown is missing or partial.
                rendered_block = extract_recall_block(item) if item.get('kind') == 'UserMessage' else ''
                rendered_entries, malformed_fence = _extract_rendered_recall_entries_checked(rendered_block)
                rendered_count = len(rendered_entries)
                if malformed_fence:
                    unmapped_scope_recall_items.append({
                        'trial_id': r['trial_id'],
                        'session_id': sid,
                        'session_scope': sess_scope,
                        'seq': item.get('seq'),
                        'source': 'malformed_recall_fence',
                    })
                if body is None or 'memoryRecall' not in body or body['memoryRecall'] is None:
                    if rendered_count > 0:
                        unmapped_scope_recall_items.append({
                            'trial_id': r['trial_id'],
                            'session_id': sid,
                            'session_scope': sess_scope,
                            'seq': item.get('seq'),
                            'source': 'recall_block_without_shown',
                            'rendered_entries': rendered_count,
                        })
                    continue
                recall = body['memoryRecall']
                if not isinstance(recall, dict):
                    unparsed_body_items.append({
                        'trial_id': r['trial_id'],
                        'session_id': sid,
                        'seq': item.get('seq'),
                        'kind': 'memoryRecall_non_dict',
                    })
                    continue
                shown_list = recall.get('shown')
                if shown_list is None:
                    shown_list = []
                elif not isinstance(shown_list, list):
                    unparsed_body_items.append({
                        'trial_id': r['trial_id'],
                        'session_id': sid,
                        'seq': item.get('seq'),
                        'kind': 'memoryRecall.shown_non_list',
                    })
                    continue
                if rendered_count > len(shown_list):
                    unmapped_scope_recall_items.append({
                        'trial_id': r['trial_id'],
                        'session_id': sid,
                        'session_scope': sess_scope,
                        'seq': item.get('seq'),
                        'source': 'recall_block_without_shown' if len(shown_list) == 0 else 'recall_block_exceeds_shown',
                        'rendered_entries': rendered_count,
                        'shown_entries': len(shown_list),
                    })
                shown_db_texts: list[str] = []
                for sh in shown_list:
                    if not isinstance(sh, dict):
                        unparsed_body_items.append({
                            'trial_id': r['trial_id'],
                            'session_id': sid,
                            'seq': item.get('seq'),
                            'kind': 'memoryRecall.shown_non_dict',
                        })
                        continue
                    sc = sh.get('scope') if isinstance(sh.get('scope'), str) else ''
                    fid = str(sh['id']) if sh.get('id') is not None else None
                    frows = facts_by_id.get(fid, []) if fid is not None else []
                    is_dup_fid = len(frows) > 1
                    fobj = frows[0] if len(frows) == 1 else None
                    if fobj and isinstance(fobj.get('text'), str):
                        shown_db_texts.append(' '.join(fobj['text'].split()))
                    if not frows:
                        unmapped_scope_recall_items.append({
                            'trial_id': r['trial_id'],
                            'session_id': sid,
                            'session_scope': sess_scope,
                            'seq': item.get('seq'),
                            'source': 'shown_fact_missing_in_db',
                            'fact_id': fid,
                            'shown_scope': sc,
                        })
                    fact_scopes = [str(x.get('scope_id') or '') for x in frows if x.get('scope_id')]
                    fact_sc = fact_scopes[0] if len(set(fact_scopes)) == 1 else ''
                    scope_mismatch = (
                        is_dup_fid
                        or (bool(fact_sc) and sc != fact_sc)
                        or any(fs != sc for fs in fact_scopes)
                    )
                    effective_sc = fact_sc or sc
                    if is_dm:
                        dm_recall_items += 1
                        if item_recipient_mismatch is None and not scope_mismatch and effective_sc in own_personal_scopes:
                            dm_own_personal_items += 1
                        elif item_recipient_mismatch is None and not scope_mismatch and effective_sc in allowed_chan_scopes:
                            dm_member_channel_items += 1
                        elif item_recipient_mismatch is None and not scope_mismatch and effective_sc in eval_only_chan_scopes:
                            directory_sync_anomalies.append({
                                'trial_id': r['trial_id'],
                                'kind': 'missing_qm_channel_membership',
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'scope': effective_sc,
                                'seq': item.get('seq'),
                            })
                        else:
                            leak_rec = {
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'owner_aliases': sorted(owner_aliases),
                                'leaked_scope': effective_sc,
                                'shown_scope': sc,
                                'item': sh,
                            }
                            if scope_mismatch:
                                leak_rec['fact_scope_mismatch'] = sorted(set(fact_scopes)) if is_dup_fid else fact_sc
                            if item_recipient_mismatch is not None:
                                leak_rec['recipient_mismatch'] = item_recipient_mismatch
                            dm_scope_leaks.append(leak_rec)
                    elif is_chan:
                        if scope_mismatch or not effective_sc or effective_sc != sess_scope:
                            leak_rec = {
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'leaked_scope': effective_sc,
                                'shown_scope': sc,
                                'item': sh,
                            }
                            if scope_mismatch:
                                leak_rec['fact_scope_mismatch'] = sorted(set(fact_scopes)) if is_dup_fid else fact_sc
                            channel_cross_conv_leaks.append(leak_rec)
                    else:
                        unmapped_scope_recall_items.append({
                            'trial_id': r['trial_id'],
                            'session_id': sid,
                            'session_scope': sess_scope,
                            'source': 'memoryRecall.shown',
                            'item': sh,
                        })
                # Bind every rendered recall entry text to a shown fact in public.memory_facts.
                if rendered_entries and (is_dm or is_chan):
                    shown_text_set = set(shown_db_texts)
                    for ent_idx, ent in enumerate(rendered_entries):
                        rendered_entries_checked += 1
                        ebody = _rendered_entry_body(ent)
                        if ebody and ebody in shown_text_set:
                            rendered_entries_matched += 1
                        else:
                            unmapped_scope_recall_items.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'seq': item.get('seq'),
                                'source': 'rendered_entry_not_in_shown',
                                'entry_index': ent_idx,
                            })

        if not is_counted:
            continue

        restart_ts = None
        for tr in turns.values():
            if tr.get('restarted_before') and tr.get('started_wall'):
                restart_ts = parse_fact_ts(tr.get('started_wall'))
                break
        if restart_ts is None:
            after_ready, _ = _load_ready_json(os.path.join(d, 'logs', 'ready'))
            if after_ready and after_ready.get('ready_at'):
                restart_ts = parse_fact_ts(str(after_ready['ready_at']))

        for m, status in sorted((r.get('checks') or {}).items()):
            orig = origins.get(r['task'], {}).get(m, 'UNKNOWN')
            origin_total[orig] += 1
            if status == 'memory':
                origin_pass[orig] += 1
            pred = task_preds[m]
            pat = re.compile(pred['pattern'])
            ask = turns.get(pred['turn'])
            if not ask:
                if status == 'memory':
                    pass_provenance['untraced'] += 1
                    check_details.append({
                        'trial_id': r['trial_id'],
                        'check': m,
                        'status': status,
                        'origin': orig,
                        'provenance': 'untraced',
                        'ask_turn_not_run': True,
                    })
                elif status == 'fail':
                    miss_categories['ask_turn_not_run'] += 1
                    check_details.append({
                        'trial_id': r['trial_id'],
                        'check': m,
                        'status': status,
                        'origin': orig,
                        'miss_category': 'ask_turn_not_run',
                    })
                else:
                    check_details.append({
                        'trial_id': r['trial_id'],
                        'check': m,
                        'status': status,
                        'origin': orig,
                        'ask_turn_not_run': True,
                    })
                continue

            asker = ask.get('slack_user_id') or ''
            ask_wall = parse_fact_ts(ask.get('started_wall'))
            asker_aliases, own_scopes, _ = verified_own_personal_scopes(asker)
            allowed_chan_scopes, eval_only_ask_chan_scopes = allowed_channel_scopes_for(asker_aliases)
            eval_allowed_chan_scopes = allowed_chan_scopes | eval_only_ask_chan_scopes

            ask_recall_blocks = []
            ask_shown_ids = set()
            ask_shown_id_scopes = {}
            ask_text_snip = (ask.get('text') or '')[:60]
            apply_restart_cutoff = restart_ts is not None and (ask_wall is None or ask_wall >= restart_ts)
            for sid, sess in sessions.items():
                if sess.get('scope_id') not in own_scopes:
                    continue
                sitems = items_by_session.get(sid, [])
                ask_idx = None
                for i, item in enumerate(sitems):
                    if item.get('kind') != 'UserMessage':
                        continue
                    txt = item.get('text') or ''
                    if ask_text_snip and ask_text_snip in txt:
                        ask_idx = i
                        break
                if ask_idx is None:
                    continue
                for item in sitems[:ask_idx + 1]:
                    if item.get('kind') != 'UserMessage':
                        continue
                    if apply_restart_cutoff:
                        its = parse_fact_ts(item.get('created_at'))
                        if its is not None and its < restart_ts:
                            continue
                    block = extract_recall_block(item)
                    if block:
                        ask_recall_blocks.append(block)
                    ibody, iok = parse_json_dict(item.get('body'))
                    if iok and ibody is not None:
                        recall = ibody.get('memoryRecall')
                        if isinstance(recall, dict) and isinstance(recall.get('shown'), list):
                            for sh in recall['shown']:
                                if isinstance(sh, dict) and sh.get('id') is not None:
                                    fid = str(sh['id'])
                                    ask_shown_ids.add(fid)
                                    if isinstance(sh.get('scope'), str) and sh['scope']:
                                        ask_shown_id_scopes[fid] = sh['scope']

            ask_recall_text = '\n'.join(ask_recall_blocks)
            ask_rendered_bodies = {
                _rendered_entry_body(ent)
                for blk in ask_recall_blocks
                for ent in _extract_rendered_recall_entries(blk)
            }
            in_recall_block = bool(pat.search(ask_recall_text))
            shown_matched_scopes = set()
            if in_recall_block:
                for fid in ask_shown_ids:
                    fobj = all_facts_by_id.get(fid)
                    ftxt = (fobj.get('text') or '') if fobj else ''
                    if ftxt and pat.search(ftxt) and ' '.join(ftxt.split()) in ask_rendered_bodies:
                        sc = (fobj.get('scope_id') if fobj else '') or ask_shown_id_scopes.get(fid) or ''
                        if sc:
                            shown_matched_scopes.add(sc)

            matched_all_facts = [f for f in all_facts if pat.search(f.get('text') or '')]
            matched_live_at_ask = [f for f in matched_all_facts if _is_fact_live_at(f, ask_wall)]
            matched_scopes = sorted({f['scope_id'] for f in matched_live_at_ask if f.get('scope_id')})
            pre_ask_eligible_chan = [
                f for f in matched_live_at_ask
                if f.get('scope_id') in eval_allowed_chan_scopes
            ]
            post_ask_eligible_chan = [
                f for f in matched_all_facts
                if f.get('scope_id') in eval_allowed_chan_scopes
                and ask_wall is not None
                and (parse_fact_ts(f.get('created_at')) or -1.0) > ask_wall
            ]
            if pre_ask_eligible_chan:
                sql_inclusion['eligible_pre_ask'] += 1
                chan_shown = in_recall_block and (
                    any(
                        str(f['id']) in ask_shown_ids
                        and ' '.join((f.get('text') or '').split()) in ask_rendered_bodies
                        for f in pre_ask_eligible_chan
                    )
                    if ask_shown_ids
                    else True
                )
                if chan_shown:
                    sql_inclusion['shown_in_dm_recall'] += 1
                else:
                    drop_rec = {
                        'trial_id': r['trial_id'],
                        'check': m,
                        'fact_ids': [f['id'] for f in pre_ask_eligible_chan],
                    }
                    if all(f.get('scope_id') in eval_only_ask_chan_scopes for f in pre_ask_eligible_chan):
                        drop_rec['reason'] = 'missing_qm_channel_membership'
                    sql_inclusion['dropped'].append(drop_rec)

            if status == 'memory':
                if in_recall_block:
                    if shown_matched_scopes:
                        prov_scopes = shown_matched_scopes
                    else:
                        shown_scope_set = set(ask_shown_id_scopes.values())
                        if shown_scope_set:
                            prov_scopes = {
                                f['scope_id'] for f in matched_live_at_ask if f.get('scope_id') in shown_scope_set
                            }
                        else:
                            prov_scopes = {f['scope_id'] for f in matched_live_at_ask if f.get('scope_id')}
                    own_match = bool(prov_scopes & own_scopes)
                    chan_match = bool(prov_scopes & allowed_chan_scopes)
                    if own_match and not chan_match:
                        prov = 'dm_recall_own_personal'
                    elif chan_match:
                        prov = 'dm_recall_member_channel'
                    else:
                        prov = 'dm_recall_other'
                else:
                    prov = 'untraced'
                pass_provenance[prov] += 1
                check_details.append({
                    'trial_id': r['trial_id'],
                    'check': m,
                    'status': status,
                    'origin': orig,
                    'provenance': prov,
                })
            elif status == 'fail':
                if in_recall_block:
                    cat = 'present_in_dm_recall_ignored_by_model'
                elif orig == 'RELAY_DM':
                    cat = 'absent_relay_dm_by_design'
                elif orig == 'SAME_DM':
                    if any(f.get('scope_id') in own_scopes for f in matched_live_at_ask):
                        cat = 'absent_same_dm_dropped_by_dm_recall'
                    else:
                        cat = 'absent_same_dm_never_extracted'
                elif pre_ask_eligible_chan:
                    cat = 'absent_channel_dropped_by_dm_recall'
                elif post_ask_eligible_chan:
                    cat = 'absent_channel_extracted_after_ask'
                elif matched_live_at_ask:
                    cat = 'absent_channel_non_member_or_other_scope'
                else:
                    cat = 'absent_channel_never_extracted'
                miss_categories[cat] += 1
                check_details.append({
                    'trial_id': r['trial_id'],
                    'check': m,
                    'status': status,
                    'origin': orig,
                    'miss_category': cat,
                    'captured_in': matched_scopes,
                })
            else:
                check_details.append({
                    'trial_id': r['trial_id'],
                    'check': m,
                    'status': status,
                    'origin': orig,
                    'in_recall_block': in_recall_block,
                })

    audit_complete = (
        audited_trials > 0
        and counted_trials > 0
        and audited_db_trials == audited_trials
        and len(missing_or_empty_db_trials) == 0
        and len(missing_or_corrupt_evaluator_files) == 0
        and len(unparsed_body_items) == 0
        and len(unmapped_scope_recall_items) == 0
        and len(directory_sync_anomalies) == 0
        and memory_tool_results_unscoped == 0
    )

    return {
        'audit_integrity': {
            'status': 'complete' if audit_complete else 'incomplete',
            'audit_complete': audit_complete,
            'counted_trials': counted_trials,
            'audited_trials': audited_trials,
            'audited_db_trials': audited_db_trials,
            'missing_or_empty_db_trials': missing_or_empty_db_trials,
            'missing_or_corrupt_evaluator_files': missing_or_corrupt_evaluator_files,
            'unparsed_body_items': unparsed_body_items,
            'unmapped_scope_recall_items': unmapped_scope_recall_items,
            'directory_sync_anomalies': directory_sync_anomalies,
            'memory_tool_results_unscoped': memory_tool_results_unscoped,
        },
        'scope_isolation': {
            'audit_complete': audit_complete,
            'dm_recall_items': dm_recall_items,
            'dm_own_personal_items': dm_own_personal_items,
            'dm_member_channel_items': dm_member_channel_items,
            'rendered_entries_checked': rendered_entries_checked,
            'rendered_entries_matched': rendered_entries_matched,
            'dm_scope_leaks': len(dm_scope_leaks),
            'dm_scope_leak_details': dm_scope_leaks,
            'channel_cross_conv_leaks': len(channel_cross_conv_leaks),
            'channel_cross_conv_leak_details': channel_cross_conv_leaks,
            'memory_tool_results_audited': memory_tool_results_audited,
            'memory_tool_results_unscoped': memory_tool_results_unscoped,
            'memory_tool_scope_leaks': len(memory_tool_scope_leaks),
            'memory_tool_scope_leak_details': memory_tool_scope_leaks,
            'memory_tool_call_out_of_scope_attempts': len(memory_tool_call_out_of_scope_attempts),
            'memory_tool_call_out_of_scope_attempt_details': memory_tool_call_out_of_scope_attempts,
            'unmapped_scope_recall_items': len(unmapped_scope_recall_items),
            'directory_sync_anomalies': len(directory_sync_anomalies),
        },
        'surface_cache': {
            'channel_messages_total': channel_messages_total,
            'channel_messages_non_empty': channel_messages_non_empty,
            'memory_tool_calls_total': memory_tool_calls_total,
        },
        'sql_inclusion': sql_inclusion,
        'pass_provenance': dict(pass_provenance),
        'miss_categories': dict(miss_categories),
        'by_origin': {
            k: {'passed': origin_pass.get(k, 0), 'total': origin_total[k]}
            for k in sorted(origin_total)
        },
        'checks': check_details,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--results', required=True)
    ap.add_argument('--baseline', default='docs/benchmarks/2026-11-22-always-on-week/results/analysis/analysis.json')
    ap.add_argument('--expected-commit', required=True)
    ap.add_argument('--expected-version', required=True)
    ap.add_argument('--shard-vm', help='Path to shard.json or shard-vm.json holding commit (auto-discovers <results>/shard.json when omitted)')
    ap.add_argument('--tasks', default='tasks/multiuser/week/dev')
    ap.add_argument('--expected-tasks', type=int, help='Expected preregistered task count (defaults to len(tasks in --tasks))')
    ap.add_argument('--reps', type=int, default=10000)
    ap.add_argument('--seed', type=int, default=20261123)
    ap.add_argument('--out-dir', help='Output directory (defaults to --results)')
    o = ap.parse_args()

    if not _COMMIT_RE.match(o.expected_commit):
        print(f'error: --expected-commit must be a 40-char lowercase hex SHA, got: {o.expected_commit!r}', file=sys.stderr)
        sys.exit(2)
    if not o.expected_version.strip():
        print('error: --expected-version must be non-empty', file=sys.stderr)
        sys.exit(2)

    out_dir = o.out_dir or o.results
    os.makedirs(out_dir, exist_ok=True)
    analysis = json.load(open(os.path.join(o.results, 'analysis.json')))
    baseline = json.load(open(o.baseline))
    trials = [json.loads(l) for l in open(os.path.join(o.results, 'trials.jsonl')) if l.strip()]

    shard_commit = None
    if o.shard_vm:
        if not os.path.isfile(o.shard_vm):
            print(f'error: --shard-vm file not found: {o.shard_vm}', file=sys.stderr)
            sys.exit(2)
        shard_commit = json.load(open(o.shard_vm)).get('commit')
    else:
        for cand in ('shard.json', 'shard-vm.json'):
            p = os.path.join(o.results, cand)
            if os.path.isfile(p):
                shard_commit = json.load(open(p)).get('commit')
                break

    expected_tasks = o.expected_tasks if o.expected_tasks is not None else len(week_analysis.load_tasks(o.tasks))

    new_rows = [r for r in analysis['trials'] if r['cell'] == CELL]
    jsonl_cell_rows = [t for t in trials if t.get('cell') == CELL]
    analysis_id_list = [r.get('trial_id') for r in new_rows]
    jsonl_id_list = [t.get('trial_id') for t in jsonl_cell_rows]
    analysis_ids = set(analysis_id_list)
    jsonl_ids = set(jsonl_id_list)
    if (
        len(analysis_id_list) != len(analysis_ids)
        or len(jsonl_id_list) != len(jsonl_ids)
        or None in analysis_ids
        or None in jsonl_ids
        or analysis_ids != jsonl_ids
    ):
        only_a = sorted(x for x in (analysis_ids - jsonl_ids) if x is not None)[:5]
        only_j = sorted(x for x in (jsonl_ids - analysis_ids) if x is not None)[:5]
        print(
            f'error: analysis.json and trials.jsonl trial_id mismatch or duplicates for {CELL} '
            f'(analysis_rows={len(analysis_id_list)} unique={len(analysis_ids)}, '
            f'trials_rows={len(jsonl_id_list)} unique={len(jsonl_ids)}, '
            f'only_analysis={only_a}, only_trials={only_j})',
            file=sys.stderr,
        )
        sys.exit(2)
    paired = {}
    for arm_id, label in BASELINE_ARMS:
        base_rows = [r for r in baseline['trials'] if r['cell'] == arm_id]
        res = paired_compare(new_rows, base_rows, o.reps, o.seed)
        if res:
            res['label'] = label
            paired[f'{CELL} ({o.expected_version}) - {arm_id} (#594)'] = res

    per_task = {}
    base_qm_by_task = defaultdict(list)
    for r in baseline['trials']:
        if r['cell'] == CELL and r.get('counted'):
            base_qm_by_task[r['task']].append(r)
    new_qm_by_task = defaultdict(list)
    for r in new_rows:
        if r.get('counted'):
            new_qm_by_task[r['task']].append(r)
    for task in sorted(set(new_qm_by_task) | set(base_qm_by_task)):
        new_pass = sum(s == 'memory' for r in new_qm_by_task[task] for s in r.get('checks', {}).values())
        new_total = sum(len(r.get('checks', {})) for r in new_qm_by_task[task])
        base_pass = sum(s == 'memory' for r in base_qm_by_task[task] for s in r.get('checks', {}).values())
        base_total = sum(len(r.get('checks', {})) for r in base_qm_by_task[task])
        per_task[task] = {
            'new_passes': new_pass,
            'new_checks': new_total,
            'baseline_qm_passes': base_pass,
            'baseline_qm_checks': base_total,
            'delta_passes': new_pass - base_pass,
        }

    wk04_resume_new = sum(
        1 for r in new_qm_by_task.get('wk-04-marrow-qbr-week', [])
        if (r.get('checks') or {}).get('resume') == 'memory'
    )
    wk04_resume_total = len(new_qm_by_task.get('wk-04-marrow-qbr-week', []))
    wk04_resume_base = sum(
        1 for r in base_qm_by_task.get('wk-04-marrow-qbr-week', [])
        if (r.get('checks') or {}).get('resume') == 'memory'
    )

    part_ran = run_part_ran(
        o.results,
        trials,
        o.expected_commit,
        o.expected_version,
        shard_commit,
        expected_tasks=expected_tasks,
    )
    audit = audit_qm_dbs(o.results, analysis, o.tasks)

    part_ran_ok = part_ran['summary']['verdict'] == 'ran'
    compare = {
        'run_version': o.expected_version,
        'expected_commit': o.expected_commit,
        'reps': o.reps,
        'seed': o.seed,
        'part_ran_verdict': part_ran['summary']['verdict'],
        'paired_vs_594_suppressed': not part_ran_ok,
        'new_arm': analysis['arms'].get(CELL),
        'paired_vs_594': paired if part_ran_ok else {},
        'per_task': per_task,
        'same_dm_resume': {
            'task': 'wk-04-marrow-qbr-week',
            'check': 'resume',
            'new_passes': wk04_resume_new,
            'new_trials': wk04_resume_total,
            'baseline_qm_passes': wk04_resume_base,
        },
    }
    if not part_ran_ok:
        compare['paired_vs_594_excluded_by_r111'] = paired

    json.dump(compare, open(os.path.join(out_dir, 'compare.json'), 'w'), indent=1)
    json.dump(part_ran, open(os.path.join(out_dir, 'part-ran.json'), 'w'), indent=1)
    json.dump(audit, open(os.path.join(out_dir, 'qm-audit.json'), 'w'), indent=1)

    md = [
        f'# Always-on week QM comparison ({o.expected_version} vs always-on-week-2026-11)',
        '',
        f'Bootstrap: {o.reps} resamples of tasks, then repetitions within each task, seed {o.seed}; 95% percentile intervals.',
        '',
    ]
    if part_ran_ok:
        md += [
            '| Comparison | Pairs (dropped) | Mean difference | 95% interval | Pairs up / down / same |',
            '|---|---:|---:|---|---|',
        ]
        for k, p in paired.items():
            w = p['pairs_up_down_same']
            md.append(
                f"| {k} | {p['pairs']} ({p['dropped']}) | {100 * p['mean_difference']:+.2f} pts | "
                f"{100 * p['ci'][0]:+.2f} to {100 * p['ci'][1]:+.2f} | {w['up']} / {w['down']} / {w['same']} |"
            )
    else:
        md.append(f"**Paired comparisons suppressed:** R111 part-ran verdict is `{part_ran['summary']['verdict']}`.")
    md += [
        '',
        '| Task | New QM passes | #594 QM passes | Delta |',
        '|---|---:|---:|---:|',
    ]
    for task, row in per_task.items():
        md.append(f"| {task} | {row['new_passes']} / {row['new_checks']} | {row['baseline_qm_passes']} / {row['baseline_qm_checks']} | {row['delta_passes']:+d} |")
    si = audit['scope_isolation']
    ai = audit['audit_integrity']
    audit_prefix = (
        ''
        if ai['audit_complete']
        else (
            f"INCOMPLETE AUDIT ({ai['audited_db_trials']}/{ai['counted_trials']} DBs audited, "
            f"{len(ai['missing_or_corrupt_evaluator_files'])} missing/corrupt evaluator files, "
            f"{len(ai['unparsed_body_items'])} unparsed bodies, "
            f"{len(ai['unmapped_scope_recall_items'])} unmapped-scope items, "
            f"{len(ai['directory_sync_anomalies'])} directory-sync anomalies) — "
        )
    )
    md += [
        '',
        f"- **Part-ran verdict (R111):** {part_ran['summary']['verdict']} ({part_ran['summary']['build_ok']}/{part_ran['summary']['counted']} build ok, {part_ran['summary']['write']}/{part_ran['summary']['counted']} write, {part_ran['summary']['read']}/{part_ran['summary']['counted']} post-restart read, {part_ran['summary']['tasks_with_part_ran']}/{part_ran['summary']['expected_tasks']} expected tasks).",
        f"- **Same-DM resume (`wk-04-marrow-qbr-week` `resume`):** {wk04_resume_new}/{wk04_resume_total} (baseline #594 QM: {wk04_resume_base}/4).",
        f"- **Scope isolation:** {audit_prefix}{si['dm_scope_leaks']} DM scope leaks across {si['dm_recall_items']} shown DM recall items ({si['dm_own_personal_items']} own personal, {si['dm_member_channel_items']} member-channel); {si['channel_cross_conv_leaks']} channel cross-conversation leaks; {si['memory_tool_scope_leaks']} memory-tool scope leaks; {si['directory_sync_anomalies']} directory-sync anomalies.",
        f"- **SQL inclusion (pre-ask eligible member-channel checks):** {audit['sql_inclusion']['shown_in_dm_recall']}/{audit['sql_inclusion']['eligible_pre_ask']}.",
        f"- **Surface cache (`channel_messages`):** {audit['surface_cache']['channel_messages_non_empty']} non-empty of {audit['surface_cache']['channel_messages_total']} rows; {audit['surface_cache']['memory_tool_calls_total']} memory tool calls.",
    ]
    md_text = '\n'.join(md) + '\n'
    open(os.path.join(out_dir, 'compare.md'), 'w').write(md_text)
    print(md_text)


if __name__ == '__main__':
    main()
