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
import tomllib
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


def iso_ts(s: str) -> float:
    return datetime.fromisoformat(re.sub(r'\+00$', '+00:00', s.replace('Z', '+00:00'))).timestamp()


def item_recall_blob(item: dict) -> str:
    """Return text containing QM's '## What you remember' block (body.environment in current QM, or text)."""
    parts = []
    body_s = item.get('body') or ''
    if body_s:
        try:
            env = json.loads(body_s).get('environment')
            if isinstance(env, str):
                parts.append(env)
        except ValueError:
            parts.append(body_s)
    if item.get('text'):
        parts.append(item['text'])
    return '\n'.join(parts)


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


def run_part_ran(results_dir: str, trials: list[dict], expected_commit: str, expected_version: str, shard_commit: str | None):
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
            for tbl, c in parse_pg_dump(db_p, {'public.memory_facts', 'public.items'}):
                if tbl == 'public.memory_facts' and c.get('deleted_at') is None:
                    facts += 1
                elif tbl == 'public.items':
                    at = c.get('created_at')
                    if not at or iso_ts(at) <= restart:
                        continue
                    if c.get('kind') == 'UserMessage':
                        blob = item_recall_blob(c)
                        k = blob.find('## What you remember')
                        if k >= 0 and '- (' in blob[k:k + 1500] and 'untrusted-data' in blob[k:k + 1500]:
                            reads += 1
                    if c.get('tool') == 'memory' and c.get('kind') == 'ToolResult' and c.get('is_error') != 't':
                        reads += 1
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
    summary = {
        'expected_commit': expected_commit,
        'shard_commit': shard_commit,
        'expected_version': expected_version,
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
        if summary['build_ok'] == summary['counted'] and summary['counted'] > 0 and summary['tasks_with_part_ran'] == summary['tasks']
        else 'left out (R111)'
    )
    return {'summary': summary, 'trials': rows}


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

    dm_recall_items = 0
    dm_own_personal_items = 0
    dm_member_channel_items = 0
    dm_scope_leaks = []
    channel_cross_conv_leaks = []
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
        d = week_analysis.trial_dir(results_dir, r)
        db_p = os.path.join(d, 'logs', 'qm-db.sql.gz')
        turns_p = os.path.join(d, 'turns.jsonl')
        turns = {x['turn']: x for x in map(json.loads, open(turns_p))} if os.path.isfile(turns_p) else {}
        task_preds = tasks_meta[r['task']]['preds']

        sessions = {}
        facts = []
        user_aliases = defaultdict(set)
        channel_members = defaultdict(set)
        items_by_session = defaultdict(list)

        if os.path.isfile(db_p):
            for tbl, c in parse_pg_dump(db_p, tables):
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
                    channel_messages_total += 1
                    if (c.get('text') or '').strip():
                        channel_messages_non_empty += 1
                elif tbl == 'public.items':
                    items_by_session[c['session_id']].append(c)
                    if c.get('kind') == 'ToolCall' and c.get('tool') == 'memory':
                        memory_tool_calls_total += 1

        # Map every user UUID and alias to all equivalent identifiers (UUID + Slack IDs)
        alias_to_all = defaultdict(set)
        for uid, aliases in user_aliases.items():
            for a in aliases:
                alias_to_all[a].update(aliases)

        for sid, sitems in items_by_session.items():
            sitems.sort(key=lambda x: int(x.get('seq') or 0))
            sess = sessions.get(sid, {})
            sess_scope = sess.get('scope_id') or ''
            is_dm = sess_scope.startswith('personal:')
            is_chan = sess_scope.startswith('channel:')
            dm_owner = sess_scope.split(':', 1)[1] if is_dm else None
            owner_aliases = ({dm_owner} | alias_to_all.get(dm_owner, set())) if dm_owner else set()
            own_personal_scopes = {f'personal:{a}' for a in owner_aliases}
            allowed_chan_scopes = {
                f'channel:{cid}'
                for cid, members in channel_members.items()
                if members & owner_aliases
            } if is_dm else set()

            for item in sitems:
                body_s = item.get('body')
                if not body_s:
                    continue
                try:
                    body = json.loads(body_s)
                except ValueError:
                    continue
                recall = body.get('memoryRecall')
                if not isinstance(recall, dict):
                    continue
                for sh in recall.get('shown') or []:
                    sc = sh.get('scope') or ''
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
                        if sc and sc != sess_scope:
                            channel_cross_conv_leaks.append({
                                'trial_id': r['trial_id'],
                                'session_id': sid,
                                'session_scope': sess_scope,
                                'leaked_scope': sc,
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
            ask = turns.get(pred['turn'], {})
            asker = ask.get('slack_user_id') or ''
            ask_wall = iso_ts(ask['started_wall']) if ask.get('started_wall') else None
            asker_aliases = {asker} | alias_to_all.get(asker, set())
            own_scopes = {f'personal:{a}' for a in asker_aliases}
            allowed_chan_scopes = {
                f'channel:{cid}'
                for cid, members in channel_members.items()
                if members & asker_aliases
            }

            # Locate the ask turn's UserMessage in the asker's DM session(s), plus any prior shown
            # recall items carried by delta-recall in that exact session up to the ask turn.
            ask_recall_text = ''
            ask_shown_ids = set()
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
                # Collect recall text from the ask turn and earlier turns in this session,
                # plus memoryRecall.shown ids recorded on the ask turn itself.
                for item in sitems[:ask_idx + 1]:
                    if item.get('kind') != 'UserMessage':
                        continue
                    blob = item_recall_blob(item)
                    k = blob.find('## What you remember')
                    if k >= 0:
                        ask_recall_text += '\n' + blob[k:]
                try:
                    ask_body = json.loads(sitems[ask_idx].get('body') or '{}')
                    for sh in (ask_body.get('memoryRecall') or {}).get('shown') or []:
                        if sh.get('id') is not None:
                            ask_shown_ids.add(str(sh['id']))
                except ValueError:
                    pass

            shown_fact_texts = [facts_by_id[fid]['text'] for fid in ask_shown_ids if fid in facts_by_id]
            in_recall_block = bool(pat.search(ask_recall_text)) or any(pat.search(t) for t in shown_fact_texts)
            matched_facts = [f for f in facts if pat.search(f.get('text') or '')]
            matched_scopes = sorted({f['scope_id'] for f in matched_facts})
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
                    own_match = any(f['scope_id'] in own_scopes for f in matched_facts)
                    chan_match = any(f['scope_id'] in allowed_chan_scopes for f in matched_facts)
                    if own_match and not chan_match:
                        prov = 'dm_recall_own_personal'
                    elif chan_match:
                        prov = 'dm_recall_member_channel'
                    else:
                        prov = 'dm_recall_other'
                else:
                    prov = 'untraced'
                pass_provenance[prov] += 1
                check_details.append({'trial_id': r['trial_id'], 'check': m, 'status': status, 'origin': orig, 'provenance': prov})
            elif status == 'fail':
                if in_recall_block:
                    cat = 'present_in_dm_recall_ignored_by_model'
                elif orig == 'RELAY_DM':
                    cat = 'absent_relay_dm_by_design'
                elif orig == 'SAME_DM':
                    cat = 'absent_same_dm_never_extracted'
                elif post_ask_eligible_chan and not pre_ask_eligible_chan:
                    cat = 'absent_channel_extracted_after_ask'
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

    return {
        'scope_isolation': {
            'dm_recall_items': dm_recall_items,
            'dm_own_personal_items': dm_own_personal_items,
            'dm_member_channel_items': dm_member_channel_items,
            'dm_scope_leaks': len(dm_scope_leaks),
            'dm_scope_leak_details': dm_scope_leaks,
            'channel_cross_conv_leaks': len(channel_cross_conv_leaks),
            'channel_cross_conv_leak_details': channel_cross_conv_leaks,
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
    ap.add_argument('--shard-vm', help='Path to shard.json or shard-vm.json holding commit')
    ap.add_argument('--tasks', default='tasks/multiuser/week/dev')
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
    if o.shard_vm and os.path.isfile(o.shard_vm):
        shard_commit = json.load(open(o.shard_vm)).get('commit')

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

    part_ran = run_part_ran(o.results, trials, o.expected_commit, o.expected_version, shard_commit)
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
    md += [
        '',
        f"- **Part-ran verdict (R111):** {part_ran['summary']['verdict']} ({part_ran['summary']['build_ok']}/{part_ran['summary']['counted']} build ok, {part_ran['summary']['write']}/{part_ran['summary']['counted']} write, {part_ran['summary']['read']}/{part_ran['summary']['counted']} post-restart read, {part_ran['summary']['tasks_with_part_ran']}/{part_ran['summary']['tasks']} tasks).",
        f"- **Same-DM resume (`wk-04-marrow-qbr-week` `resume`):** {wk04_resume_new}/{wk04_resume_total} (baseline #594 QM: {wk04_resume_base}/4).",
        f"- **Scope isolation:** {si['dm_scope_leaks']} DM scope leaks across {si['dm_recall_items']} shown DM recall items ({si['dm_own_personal_items']} own personal, {si['dm_member_channel_items']} member-channel); {si['channel_cross_conv_leaks']} channel cross-conversation leaks.",
        f"- **SQL inclusion (pre-ask eligible member-channel facts):** {audit['sql_inclusion']['shown_in_dm_recall']}/{audit['sql_inclusion']['eligible_pre_ask']}.",
        f"- **Surface cache (`channel_messages`):** {audit['surface_cache']['channel_messages_non_empty']} non-empty of {audit['surface_cache']['channel_messages_total']} rows; {audit['surface_cache']['memory_tool_calls_total']} memory tool calls.",
    ]
    md_text = '\n'.join(md) + '\n'
    open(os.path.join(out_dir, 'compare.md'), 'w').write(md_text)
    print(md_text)


if __name__ == '__main__':
    main()
