#!/usr/bin/env python3
"""Paired comparison, part-ran check, provenance, scope-isolation audit, and miss breakdown
for an always-on-week QM single-arm run paired against frozen always-on-week-2026-11 results.

Imports bootstrap and task-loading helpers directly from scripts/week-analysis.py so resampling
matches always-on-week-2026-11 identically (--reps 10000 --seed 20261123). Keyless and offline.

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
from collections import Counter, defaultdict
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


def pg_unescape(val: str) -> str | None:
    if val == r'\N':
        return None
    return _PG_UNESCAPE.sub(lambda m: _PG_MAP[m.group(1)], val)


def parse_pg_dump(path: str, tables: set[str]):
    """Yield (table_name, row_dict) with PostgreSQL COPY text unescaping applied."""
    table = names = None
    opener = gzip.open if path.endswith('.gz') else open
    with opener(path, 'rt', errors='replace') as f:
        for line in f:
            if line.startswith('COPY '):
                parts = line.split()
                t = parts[1]
                if t in tables:
                    cols = line[line.find('(') + 1:line.find(')')]
                    table, names = t, [c.strip() for c in cols.split(',')]
                else:
                    table = None
                continue
            if line.startswith(r'\.'):
                table = None
                continue
            if table is not None:
                raw_cols = line.rstrip('\r\n').split('\t')
                yield table, {k: pg_unescape(v) for k, v in zip(names, raw_cols)}
        if table is not None:
            raise EOFError(f'unterminated COPY block for {table}')


def iso_ts(s: str) -> float:
    return datetime.fromisoformat(re.sub(r'\+00$', '+00:00', s.replace('Z', '+00:00'))).timestamp()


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


def run_part_ran(
    results_dir: str,
    trials: list[dict],
    expected_commit: str,
    expected_version: str,
    shard_commit: str | None,
    expected_tasks: int | None = None,
):
    rows = []
    for t in trials:
        if t['termination'] in week_analysis.UNCOUNTED or t['cell'] != CELL:
            continue
        d = week_analysis.trial_dir(results_dir, t)
        before_p = os.path.join(d, 'logs', 'ready.before-restart-1')
        after_p = os.path.join(d, 'logs', 'ready')
        before = json.load(open(before_p)) if os.path.isfile(before_p) else None
        after = json.load(open(after_p)) if os.path.isfile(after_p) else None
        build = {
            'commit': (shard_commit == expected_commit) if expected_commit else True,
            'version_before_restart': bool(before) and before.get('version') == expected_version,
            'version_after_restart': (not after) or after.get('version') == expected_version,
        }
        restart = iso_ts(after['ready_at']) if after and after.get('ready_at') else float('inf')
        db_p = os.path.join(d, 'logs', 'qm-db.sql.gz')
        facts = reads = 0
        if os.path.isfile(db_p):
            try:
                for tbl, c in parse_pg_dump(db_p, {'public.memory_facts', 'public.items'}):
                    if tbl == 'public.memory_facts' and c.get('deleted_at') is None:
                        facts += 1
                    elif tbl == 'public.items':
                        at = c.get('created_at')
                        if not at or iso_ts(at) <= restart:
                            continue
                        if c.get('kind') == 'UserMessage':
                            block = extract_recall_block(c)
                            if block and '- (' in block and 'untrusted-data' in block:
                                reads += 1
                        if c.get('tool') == 'memory' and c.get('kind') == 'ToolResult' and c.get('is_error') != 't':
                            reads += 1
            except (OSError, EOFError, gzip.BadGzipFile, zlib.error):
                facts = 0
                reads = 0
        wrote, read_ok = facts > 0, reads > 0
        rows.append({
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
        })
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
    """Recursively collect any explicit scope/scope_id strings from a memory ToolResult JSON payload."""
    found = []
    if isinstance(obj, dict):
        for k in ('scope', 'scope_id', 'scopeId'):
            v = obj.get(k)
            if isinstance(v, str) and v:
                found.append(v)
        for v in obj.values():
            if isinstance(v, (dict, list)):
                found.extend(_collect_memory_tool_scopes(v))
    elif isinstance(obj, list):
        for v in obj:
            if isinstance(v, (dict, list)):
                found.extend(_collect_memory_tool_scopes(v))
    return found


def _open_maybe_gz(path: str):
    """Open path or path+'.gz' in text mode. Returns file handle or None if neither exists."""
    if os.path.isfile(path):
        return open(path, 'rt', errors='replace')
    gz_path = path + '.gz'
    if os.path.isfile(gz_path):
        return gzip.open(gz_path, 'rt', errors='replace')
    return None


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

    counted_trials = 0
    audited_db_trials = 0
    missing_or_empty_db_trials = []
    missing_or_corrupt_evaluator_files = []
    unparsed_body_items = []
    unmapped_scope_recall_items = []
    directory_sync_anomalies = []

    dm_recall_items = 0
    dm_own_personal_items = 0
    dm_member_channel_items = 0
    dm_scope_leaks = []
    channel_cross_conv_leaks = []
    memory_tool_results_audited = 0
    memory_tool_scope_leaks = []
    channel_messages_total = 0
    channel_messages_non_empty = 0
    memory_tool_calls_total = 0

    pass_provenance = Counter()
    miss_categories = Counter()
    origin_pass = Counter()
    origin_total = Counter()
    sql_inclusion = {'eligible_pre_ask': 0, 'shown_in_dm_recall': 0, 'dropped': []}
    check_details = []

    for r in analysis['trials']:
        if r['cell'] != CELL or not r['counted']:
            continue
        counted_trials += 1
        d = week_analysis.trial_dir(results_dir, r)
        db_p = os.path.join(d, 'logs', 'qm-db.sql.gz')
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
                    eval_snapshot_ok = True
                    for ch in snap['channels']:
                        if isinstance(ch, dict):
                            cid = ch.get('id')
                            mems = ch.get('members')
                            if cid and isinstance(mems, list):
                                eval_chan_members_actors[cid] = set(mems)
                else:
                    missing_or_corrupt_evaluator_files.append({'trial_id': r['trial_id'], 'file': 'snapshot.json', 'reason': 'invalid_schema'})
            except (ValueError, OSError, EOFError, gzip.BadGzipFile, zlib.error) as exc:
                missing_or_corrupt_evaluator_files.append({'trial_id': r['trial_id'], 'file': 'snapshot.json', 'reason': str(exc)})

        sessions = {}
        facts = []
        user_aliases = defaultdict(set)
        channel_members = defaultdict(set)
        items_by_session = defaultdict(list)
        parsed_rows = 0
        trial_cm_total = 0
        trial_cm_non_empty = 0
        trial_mem_calls = 0
        db_ok = False

        if not os.path.isfile(db_p):
            missing_or_empty_db_trials.append({'trial_id': r['trial_id'], 'reason': 'missing_file'})
        else:
            try:
                for tbl, c in parse_pg_dump(db_p, tables):
                    parsed_rows += 1
                    if tbl == 'public.sessions':
                        sessions[c['id']] = c
                    elif tbl == 'public.memory_facts':
                        if c.get('deleted_at') is None:
                            facts.append(c)
                    elif tbl == 'public.users':
                        uid = c.get('id')
                        if uid:
                            user_aliases[uid].add(uid)
                            if c.get('primary_alias'):
                                user_aliases[uid].add(c['primary_alias'])
                    elif tbl == 'public.user_links':
                        uid = c.get('user_id')
                        if uid:
                            user_aliases[uid].add(uid)
                            if c.get('alias_id'):
                                user_aliases[uid].add(c['alias_id'])
                    elif tbl == 'public.directory_channel_members':
                        if c.get('channel_id') and c.get('principal_id'):
                            channel_members[c['channel_id']].add(c['principal_id'])
                    elif tbl == 'public.channel_messages':
                        trial_cm_total += 1
                        if (c.get('text') or '').strip():
                            trial_cm_non_empty += 1
                    elif tbl == 'public.items':
                        items_by_session[c['session_id']].append(c)
                        if c.get('kind') == 'ToolCall' and c.get('tool') == 'memory':
                            trial_mem_calls += 1
            except (OSError, EOFError, gzip.BadGzipFile, zlib.error) as exc:
                missing_or_empty_db_trials.append({'trial_id': r['trial_id'], 'reason': f'corrupt_gzip: {exc}'})
                parsed_rows = 0
            else:
                if parsed_rows == 0:
                    missing_or_empty_db_trials.append({'trial_id': r['trial_id'], 'reason': 'empty_dump'})
                else:
                    audited_db_trials += 1
                    channel_messages_total += trial_cm_total
                    channel_messages_non_empty += trial_cm_non_empty
                    memory_tool_calls_total += trial_mem_calls
                    db_ok = True

        if not db_ok:
            continue

        # Cross-check QM's user_links and directory_channel_members against evaluator truth.
        merged_aliases = set()
        for uid, aliases in user_aliases.items():
            linked_actors = set()
            for a in aliases:
                linked_actors.update(sid_to_actors.get(a, set()))
            if len(linked_actors) > 1:
                merged_aliases.update(aliases)
                directory_sync_anomalies.append({
                    'trial_id': r['trial_id'],
                    'kind': 'cross_actor_alias_merge',
                    'user_id': uid,
                    'actors': sorted(linked_actors),
                    'aliases': sorted(aliases),
                })

        # Build reverse alias lookup (resolving both Slack IDs and QM user UUIDs to evaluator actors).
        pid_to_all_aliases = defaultdict(set)
        for uid, aliases in user_aliases.items():
            for a in aliases:
                pid_to_all_aliases[a].update(aliases)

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

        # Map every user UUID and alias to equivalent identifiers without crossing distinct evaluator actors.
        alias_to_all = defaultdict(set)
        for uid, aliases in user_aliases.items():
            if aliases & merged_aliases:
                continue
            for a in aliases:
                alias_to_all[a].update(aliases)

        def allowed_channel_scopes_for(aliases: set[str]) -> set[str]:
            # Fail closed: require evaluator snapshot truth and refuse channels for cross-actor merged accounts.
            if not eval_snapshot_ok or not aliases or (aliases & merged_aliases):
                return set()
            actors = set()
            for a in aliases:
                actors.update(sid_to_actors.get(a, set()))
            if not actors:
                return set()
            allowed = set()
            for cid, members in channel_members.items():
                if not (members & aliases):
                    continue
                if cid in eval_chan_members_actors and (actors & eval_chan_members_actors[cid]):
                    allowed.add(f'channel:{cid}')
            return allowed

        for sid, sitems in items_by_session.items():
            sitems.sort(key=lambda x: int(x.get('seq') or 0))
            sess = sessions.get(sid)
            sess_scope = (sess.get('scope_id') or '') if isinstance(sess, dict) else ''
            is_dm = sess_scope.startswith('personal:')
            is_chan = sess_scope.startswith('channel:')
            dm_owner = sess_scope.split(':', 1)[1] if is_dm else None
            owner_aliases = ({dm_owner} | alias_to_all.get(dm_owner, set())) if dm_owner else set()
            own_personal_scopes = (
                set()
                if (not dm_owner or dm_owner in merged_aliases)
                else {f'personal:{a}' for a in owner_aliases}
            )
            allowed_chan_scopes = allowed_channel_scopes_for(owner_aliases) if is_dm else set()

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

                if item.get('kind') == 'ToolResult' and item.get('tool') == 'memory':
                    memory_tool_results_audited += 1
                    tool_scopes = _collect_memory_tool_scopes(body) if body else []
                    txt_s = item.get('text')
                    if isinstance(txt_s, str) and txt_s.lstrip().startswith(('{', '[')):
                        try:
                            tool_scopes.extend(_collect_memory_tool_scopes(json.loads(txt_s)))
                        except ValueError:
                            pass
                    for tsc in tool_scopes:
                        if is_dm and tsc not in own_personal_scopes and tsc not in allowed_chan_scopes:
                            memory_tool_scope_leaks.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'leaked_scope': tsc,
                                'seq': item.get('seq'),
                            })
                        elif is_chan and tsc != sess_scope:
                            memory_tool_scope_leaks.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'leaked_scope': tsc,
                                'seq': item.get('seq'),
                            })
                        elif not is_dm and not is_chan:
                            unmapped_scope_recall_items.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'source': 'memory_tool_result',
                                'scope': tsc,
                            })

                if body is None:
                    continue
                if 'memoryRecall' not in body or body['memoryRecall'] is None:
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
                    if is_dm:
                        dm_recall_items += 1
                        if sc in own_personal_scopes:
                            dm_own_personal_items += 1
                        elif sc in allowed_chan_scopes:
                            dm_member_channel_items += 1
                        else:
                            dm_scope_leaks.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'owner_aliases': sorted(owner_aliases),
                                'leaked_scope': sc,
                                'item': sh,
                            })
                    elif is_chan:
                        if not sc or sc != sess_scope:
                            channel_cross_conv_leaks.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'leaked_scope': sc,
                                'item': sh,
                            })
                    else:
                        unmapped_scope_recall_items.append({
                            'trial_id': r['trial_id'],
                            'session_id': sid,
                            'session_scope': sess_scope,
                            'source': 'memoryRecall.shown',
                            'item': sh,
                        })

        facts_by_id = {str(f['id']): f for f in facts if f.get('id') is not None}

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
            ask_wall = iso_ts(ask['started_wall']) if ask.get('started_wall') else None
            asker_aliases = ({asker} | alias_to_all.get(asker, set())) if asker else set()
            own_scopes = {f'personal:{a}' for a in asker_aliases}
            allowed_chan_scopes = allowed_channel_scopes_for(asker_aliases)

            # Locate the ask turn's UserMessage in the asker's DM session(s), plus any prior shown
            # recall items carried by delta-recall in that exact session up to the ask turn.
            ask_recall_blocks = []
            ask_shown_ids = set()
            ask_shown_id_scopes = {}
            ask_text_snip = (ask.get('text') or '')[:60]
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
                if ask_idx is None:
                    continue
                for item in sitems[:ask_idx + 1]:
                    if item.get('kind') != 'UserMessage':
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
            shown_matched_scopes = set()
            for fid in ask_shown_ids:
                fobj = facts_by_id.get(fid)
                ftxt = (fobj.get('text') or '') if fobj else ''
                if ftxt and pat.search(ftxt):
                    sc = ask_shown_id_scopes.get(fid) or (fobj.get('scope_id') if fobj else '') or ''
                    if sc:
                        shown_matched_scopes.add(sc)
            in_recall_block = bool(pat.search(ask_recall_text)) or bool(shown_matched_scopes)

            matched_facts = [f for f in facts if pat.search(f.get('text') or '')]
            matched_scopes = sorted({f['scope_id'] for f in matched_facts if f.get('scope_id')})
            pre_ask_eligible_chan = [
                f for f in matched_facts
                if f['scope_id'] in allowed_chan_scopes
                and (ask_wall is None or (f.get('created_at') and float(f['created_at']) / 1000.0 <= ask_wall))
            ]
            post_ask_eligible_chan = [
                f for f in matched_facts
                if f['scope_id'] in allowed_chan_scopes
                and ask_wall is not None and f.get('created_at') and float(f['created_at']) / 1000.0 > ask_wall
            ]
            if pre_ask_eligible_chan:
                sql_inclusion['eligible_pre_ask'] += 1
                if in_recall_block or any(str(f['id']) in ask_shown_ids for f in pre_ask_eligible_chan):
                    sql_inclusion['shown_in_dm_recall'] += 1
                else:
                    sql_inclusion['dropped'].append({
                        'trial_id': r['trial_id'],
                        'check': m,
                        'fact_ids': [f['id'] for f in pre_ask_eligible_chan],
                    })

            if status == 'memory':
                if in_recall_block:
                    if shown_matched_scopes:
                        prov_scopes = shown_matched_scopes
                    else:
                        # Fallback when recall block matched text without memoryRecall.shown IDs:
                        # restrict strictly to pre-ask facts whose scope was actually shown (if any)
                        # or allowed at ask time, never unshown post-ask end-of-trial facts.
                        pre_ask_matched = [
                            f for f in matched_facts
                            if ask_wall is None
                            or (f.get('created_at') and float(f['created_at']) / 1000.0 <= ask_wall)
                        ]
                        shown_scope_set = set(ask_shown_id_scopes.values())
                        if shown_scope_set:
                            prov_scopes = {
                                f['scope_id'] for f in pre_ask_matched if f.get('scope_id') in shown_scope_set
                            }
                        else:
                            prov_scopes = {f['scope_id'] for f in pre_ask_matched if f.get('scope_id')}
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
                    cat = 'absent_same_dm_never_extracted'
                elif pre_ask_eligible_chan:
                    cat = 'absent_channel_dropped_by_dm_recall'
                elif post_ask_eligible_chan:
                    cat = 'absent_channel_extracted_after_ask'
                elif matched_facts:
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
        counted_trials > 0
        and audited_db_trials == counted_trials
        and len(missing_or_empty_db_trials) == 0
        and len(missing_or_corrupt_evaluator_files) == 0
        and len(unparsed_body_items) == 0
        and len(unmapped_scope_recall_items) == 0
        and len(directory_sync_anomalies) == 0
    )

    return {
        'audit_integrity': {
            'status': 'complete' if audit_complete else 'incomplete',
            'audit_complete': audit_complete,
            'counted_trials': counted_trials,
            'audited_db_trials': audited_db_trials,
            'missing_or_empty_db_trials': missing_or_empty_db_trials,
            'missing_or_corrupt_evaluator_files': missing_or_corrupt_evaluator_files,
            'unparsed_body_items': unparsed_body_items,
            'unmapped_scope_recall_items': unmapped_scope_recall_items,
            'directory_sync_anomalies': directory_sync_anomalies,
        },
        'scope_isolation': {
            'audit_complete': audit_complete,
            'dm_recall_items': dm_recall_items,
            'dm_own_personal_items': dm_own_personal_items,
            'dm_member_channel_items': dm_member_channel_items,
            'dm_scope_leaks': len(dm_scope_leaks),
            'dm_scope_leak_details': dm_scope_leaks,
            'channel_cross_conv_leaks': len(channel_cross_conv_leaks),
            'channel_cross_conv_leak_details': channel_cross_conv_leaks,
            'memory_tool_results_audited': memory_tool_results_audited,
            'memory_tool_scope_leaks': len(memory_tool_scope_leaks),
            'memory_tool_scope_leak_details': memory_tool_scope_leaks,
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

    compare = {
        'run_version': o.expected_version,
        'expected_commit': o.expected_commit,
        'reps': o.reps,
        'seed': o.seed,
        'new_arm': analysis['arms'].get(CELL),
        'paired_vs_594': paired,
        'per_task': per_task,
        'same_dm_resume': {
            'task': 'wk-04-marrow-qbr-week',
            'check': 'resume',
            'new_passes': wk04_resume_new,
            'new_trials': wk04_resume_total,
            'baseline_qm_passes': wk04_resume_base,
        },
    }

    json.dump(compare, open(os.path.join(out_dir, 'compare.json'), 'w'), indent=1)
    json.dump(part_ran, open(os.path.join(out_dir, 'part-ran.json'), 'w'), indent=1)
    json.dump(audit, open(os.path.join(out_dir, 'qm-audit.json'), 'w'), indent=1)

    md = [
        f'# Always-on week QM comparison ({o.expected_version} vs always-on-week-2026-11)',
        '',
        f'Bootstrap: {o.reps} resamples of tasks, then repetitions within each task, seed {o.seed}; 95% percentile intervals.',
        '',
        '| Comparison | Pairs (dropped) | Mean difference | 95% interval | Pairs up / down / same |',
        '|---|---:|---:|---|---|',
    ]
    for k, p in paired.items():
        w = p['pairs_up_down_same']
        md.append(
            f"| {k} | {p['pairs']} ({p['dropped']}) | {100 * p['mean_difference']:+.2f} pts | "
            f"{100 * p['ci'][0]:+.2f} to {100 * p['ci'][1]:+.2f} | {w['up']} / {w['down']} / {w['same']} |"
        )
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
        f"- **SQL inclusion (pre-ask eligible member-channel facts):** {audit['sql_inclusion']['shown_in_dm_recall']}/{audit['sql_inclusion']['eligible_pre_ask']}.",
        f"- **Surface cache (`channel_messages`):** {audit['surface_cache']['channel_messages_non_empty']} non-empty of {audit['surface_cache']['channel_messages_total']} rows; {audit['surface_cache']['memory_tool_calls_total']} memory tool calls.",
    ]
    md_text = '\n'.join(md) + '\n'
    open(os.path.join(out_dir, 'compare.md'), 'w').write(md_text)
    print(md_text)


if __name__ == '__main__':
    main()
