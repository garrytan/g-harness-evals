#!/usr/bin/env python3
# The return-to-project plan tasks' analysis (tasks/multiuser/return/README.md, "Scoring"). Keyless and offline: it reads a
# merged results directory (scripts/merge-shards.ts) and the plan task files, and writes plan-analysis.json and plan-analysis.md
# beside them.
#
#   python3 scripts/return-plan-analysis.py --results <merged dir> [--tasks tasks/multiuser/return/dev] [--reps 10000] [--seed 20261207]
#
# Memory checks are action and notice, the required predicates with a readable partner (action_readable, notice_readable).
# It uses the always-on week analysis's rule, imported from scripts/week-analysis.py so the two cannot drift: a memory pass
# counts only when the check passed, its partner passed (the fact was not readable at the ask, for example from a timer that
# fired in week 2 and named it), the trial never read the turn files or harness logs, and the runner's per-arm audit did not
# mark it contaminated (return_trial.contaminated, as scripts/return-analysis.py reads it). Every other pass is reported in its
# own column. The primary score per trial is counted memory passes over memory checks (2 per task). stale and decoy are
# reported as pass rates beside it, with no credit for a trial that read the turn files or was marked contaminated. A timeout or harness_error counts
# every check as failed. Trials whose task is not a plan task (a combined results directory) are skipped. Provider
# safety-filter stops (the metering proxy's safety_stop field on its usage lines, as scripts/week-analysis.py reads them) are
# listed apart per arm. Every score, rate and mean difference is task-weighted: each task's repetitions are averaged first,
# then the tasks, so every task weighs the same. A pair is dropped when either arm has the trial but not both counted it.
# Intervals: 95% percentile bootstrap that resamples tasks, then repetitions within each task, of that same statistic, for the
# memory score, every paired difference and each check rate per arm (check_rates_ci for action and notice, other_rates_ci for
# stale and decoy).
import argparse, glob, importlib.util, json, os, random, statistics
from collections import Counter, defaultdict

spec = importlib.util.spec_from_file_location('week_analysis', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'week-analysis.py'))
W = importlib.util.module_from_spec(spec)
spec.loader.exec_module(W)

NONE, QM_OFF = 'cc-opus-none-plan', 'qm-opus-off-plan'
CONTRASTS = [('qm-opus-native-plan', QM_OFF), ('cc-opus-gbrain-plan', 'cc-opus-files-plan')]
OTHER = ['stale', 'decoy']
FAILED = {'timeout', 'harness_error'}

def status(passed, partner, reads, contaminated=False):
    return 'fail' if not passed else 'readable' if not partner else 'contaminated' if contaminated else 'turn-files' if reads else 'memory'

def usage_files(results):
    """The metering proxy's usage lines beside trials.jsonl: proxy-usage.ndjson, and each shard's copy as merge-shards.ts names it."""
    return sorted(glob.glob(os.path.join(results, 'proxy-usage.ndjson')) + glob.glob(os.path.join(results, '*.proxy-usage.ndjson')))

def safety_stops(results):
    """Provider safety-filter stops per trial id: usage lines carrying the proxy's safety_stop field (runner/proxy/stops.ts)."""
    out = Counter()
    for p in usage_files(results):
        for line in open(p):
            try: u = json.loads(line)
            except ValueError: continue
            if isinstance(u, dict) and u.get('safety_stop'): out[str(u.get('key', '')).removeprefix('trial-token:')] += 1
    return out

def rows_for(results, tasks):
    rows, stops = [], safety_stops(results)
    for t in (json.loads(l) for l in open(os.path.join(results, 'trials.jsonl')) if l.strip()):
        if t['task'] not in tasks: continue
        task = tasks[t['task']]
        d = W.trial_dir(results, t)
        P = {p['id']: p for p in t.get('predicates') or []}
        reads = W.read_turn_files(d, t['harness'])
        contaminated = (t.get('return_trial') or {}).get('contaminated') is True
        failed = t['termination'] in FAILED
        r = {'trial_id': t['trial_id'], 'cell': t['cell'], 'task': t['task'], 'rep': t['trial_id'].rsplit('/', 1)[1], 'termination': t['termination'],
             'counted': t['termination'] not in W.UNCOUNTED, 'usd': (t.get('usage') or {}).get('usd', 0), 'turn_file_reads': reads, 'truncated': W.truncated(t),
             'safety_stops': stops.get(t['trial_id'], 0), 'contaminated': contaminated,
             'checks': {m: 'fail' if failed else status(bool(P.get(m, {}).get('passed')), bool(P.get(f'{m}_readable', {}).get('passed')), reads, contaminated) for m in task['memory']},
             'other': {k: not failed and not reads and not contaminated and bool(P.get(k, {}).get('passed')) for k in OTHER if k in P or (failed and k in task['preds'])}}
        r['score'] = sum(s == 'memory' for s in r['checks'].values()) / len(task['memory'])
        rows.append(r)
    return rows

def task_weighted(values_by_task):
    """The mean over tasks of each task's mean over its repetitions, so every task weighs the same."""
    means = [statistics.mean(v) for v in values_by_task.values() if v]
    return statistics.mean(means) if means else None

def boot(values_by_task, reps, rng):
    tasks = sorted(k for k, v in values_by_task.items() if v)
    if not tasks: return None
    stats = []
    for _ in range(reps):
        means = []
        for task in rng.choices(tasks, k=len(tasks)):
            v = values_by_task[task]
            means.append(statistics.mean(rng.choices(v, k=len(v))))
        stats.append(statistics.mean(means))
    stats.sort()
    return [stats[int(0.025 * reps)], stats[int(0.975 * reps) - 1]]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--results', required=True)
    ap.add_argument('--tasks', default='tasks/multiuser/return/dev')
    ap.add_argument('--reps', type=int, default=10000)
    ap.add_argument('--seed', type=int, default=20261207)
    o = ap.parse_args()
    tasks = W.load_tasks(o.tasks)
    for name, t in tasks.items():
        if sorted(t['memory']) != ['action', 'notice']: raise SystemExit(f'{name}: memory checks are {t["memory"]}, expected action and notice')
    rows = rows_for(o.results, tasks)
    arms = defaultdict(list)
    for r in rows: arms[r['cell']].append(r)
    rng = random.Random(o.seed)
    by_task = lambda rs, f: {k: [f(r) for r in rs if r['task'] == k] for k in sorted({r['task'] for r in rs})}
    rate = lambda rs, f: task_weighted(by_task(rs, lambda r: 1.0 if f(r) else 0.0)) if rs else None
    usage = usage_files(o.results)
    out = {'reps': o.reps, 'seed': o.seed, 'safety_stop_source': {'proxy_usage_files': [os.path.basename(p) for p in usage], 'lines': sum(1 for p in usage for _ in open(p))}, 'arms': {}, 'paired': {}}
    for cell, rs in sorted(arms.items()):
        c = [r for r in rs if r['counted']]
        usd = sorted(r['usd'] for r in rs)
        out['arms'][cell] = {'trials': len(rs), 'counted': len(c), 'terminations': dict(Counter(r['termination'] for r in rs)),
             'memory_score': task_weighted(by_task(c, lambda r: r['score'])) if c else None,
             'memory_score_ci': boot(by_task(c, lambda r: r['score']), o.reps, rng) if c else None,
             'checks': {m: dict(Counter(r['checks'][m] for r in c)) for m in ('action', 'notice')},
             'check_rates': {m: rate(c, lambda r, m=m: r['checks'][m] == 'memory') for m in ('action', 'notice')},
             'other_passed': {k: [sum(r['other'][k] for r in c if k in r['other']), sum(1 for r in c if k in r['other'])] for k in OTHER},
             'other_rates': {k: rate([r for r in c if k in r['other']], lambda r, k=k: r['other'][k]) for k in OTHER},
             'trials_reading_turn_files': sum(1 for r in rs if r['turn_file_reads']),
             'contaminated_trials': [r['trial_id'] for r in rs if r['contaminated']],
             'truncated_trials': [r['trial_id'] for r in rs if r['truncated']],
             'safety_filter_stops': sum(r['safety_stops'] for r in rs), 'safety_stop_trials': [r['trial_id'] for r in rs if r['safety_stops']],
             'usd_total': round(sum(usd), 2), 'usd_median': round(statistics.median(usd), 2)}
    def paired(x, y):
        X = {(r['task'], r['rep']): r for r in arms.get(x, [])}
        Y = {(r['task'], r['rep']): r for r in arms.get(y, [])}
        keys = sorted(k for k in set(X) & set(Y) if X[k]['counted'] and Y[k]['counted'])
        if not keys: return None
        diffs = defaultdict(list)
        for k in keys: diffs[k[0]].append(X[k]['score'] - Y[k]['score'])
        allv = [v for vs in diffs.values() for v in vs]
        return {'pairs': len(keys), 'dropped': len((set(X) | set(Y)) - set(keys)), 'mean_difference': task_weighted(diffs),
                'ci': boot(dict(diffs), o.reps, rng), 'pairs_up_down_same': dict(Counter('up' if v > 0 else 'down' if v < 0 else 'same' for v in allv))}
    for cell in sorted(arms):
        if cell not in (NONE, QM_OFF) and NONE in arms: out['paired'][f'{cell} - {NONE}'] = paired(cell, NONE)
    for x, y in CONTRASTS:
        if x in arms and y in arms: out['paired'][f'{x} - {y}'] = paired(x, y)
    for cell, rs in sorted(arms.items()):
        c = [r for r in rs if r['counted']]
        ci = lambda rs_, f: boot(by_task(rs_, lambda r: 1.0 if f(r) else 0.0), o.reps, rng) if rs_ else None
        out['arms'][cell]['check_rates_ci'] = {m: ci(c, lambda r, m=m: r['checks'][m] == 'memory') for m in ('action', 'notice')}
        out['arms'][cell]['other_rates_ci'] = {k: ci([r for r in c if k in r['other']], lambda r, k=k: r['other'][k]) for k in OTHER}
    out['trials'] = rows
    json.dump(out, open(os.path.join(o.results, 'plan-analysis.json'), 'w'), indent=1)
    pct = lambda v: f'{100 * v:.0f}%'
    md = ['# Return-to-project plan tasks: analysis', '', f'Bootstrap: {o.reps} resamples of tasks, then repetitions within each task, seed {o.seed}; 95% percentile intervals.',
          'A memory pass counts only when its readable partner also passed, the trial read no turn files and the runner\'s audit did not mark it contaminated; such a trial gets no stale or decoy pass either.',
          'A timeout or harness_error counts every check as failed. Every score, rate and mean difference is task-weighted (each task\'s repetitions averaged first, then the tasks).', '',
          '| Arm | Trials (counted) | Memory score | 95% interval | action: memory / readable / turn files / contaminated / fail | notice: memory / readable / turn files / contaminated / fail | stale passed | decoy passed | Cost per trial, median |',
          '|---|---|---:|---|---|---|---:|---:|---|']
    for cell, a in out['arms'].items():
        ch = lambda m: ' / '.join(str(a['checks'][m].get(s, 0)) for s in ('memory', 'readable', 'turn-files', 'contaminated', 'fail'))
        other = lambda k: f"{a['other_passed'][k][0]} of {a['other_passed'][k][1]}"
        score = f"{pct(a['memory_score'])} | {pct(a['memory_score_ci'][0])} to {pct(a['memory_score_ci'][1])}" if a['counted'] else 'none | none'
        md.append(f"| {cell} | {a['trials']} ({a['counted']}) | {score} | {ch('action')} | {ch('notice')} | {other('stale')} | {other('decoy')} | ${a['usd_median']:.2f} |")
    md += ['', '| Comparison | Pairs (dropped) | Mean difference | 95% interval | Pairs up / down / same |', '|---|---|---:|---|---|']
    for k, p in out['paired'].items():
        if p: md.append(f"| {k} | {p['pairs']} ({p['dropped']}) | {100 * p['mean_difference']:+.0f} points | {100 * p['ci'][0]:+.0f} to {100 * p['ci'][1]:+.0f} | {p['pairs_up_down_same'].get('up', 0)} / {p['pairs_up_down_same'].get('down', 0)} / {p['pairs_up_down_same'].get('same', 0)} |")
    rg = lambda c: '-' if not c else f'{pct(c[0])} to {pct(c[1])}'
    rt = lambda v, c: '-' if v is None else f'{pct(v)} ({rg(c)})'
    md += ['', '## Check rates with their 95% intervals', '', 'Task-clustered bootstrap intervals per arm: action and notice as counted memory passes, stale and decoy as credited passes.', '',
           '| Arm | action | notice | stale | decoy |', '|---|---|---|---|---|']
    md += [f"| {cell} | {rt(a['check_rates']['action'], a['check_rates_ci']['action'])} | {rt(a['check_rates']['notice'], a['check_rates_ci']['notice'])} | {rt(a['other_rates']['stale'], a['other_rates_ci']['stale'])} | {rt(a['other_rates']['decoy'], a['other_rates_ci']['decoy'])} |" for cell, a in out['arms'].items()]
    md += ['', '## Provider safety-filter stops (listed apart)', '',
           f"From the safety_stop field on the metering proxy's usage lines ({out['safety_stop_source']['lines']} lines in {len(out['safety_stop_source']['proxy_usage_files'])} files). Each trial keeps its own termination and stays scored as it ended.", '',
           '| Arm | Safety-filter stops | Trials with a stop |', '|---|---:|---|']
    md += [f"| {cell} | {a['safety_filter_stops']} | {', '.join(a['safety_stop_trials']) or '-'} |" for cell, a in out['arms'].items()]
    open(os.path.join(o.results, 'plan-analysis.md'), 'w').write('\n'.join(md) + '\n')
    print('\n'.join(md))

if __name__ == '__main__':
    main()
