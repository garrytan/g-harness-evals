"""Receipts for the gstack-cheap-model report lines that analyze.ts does not print directly.

  python3 docs/benchmarks/2026-11-26-gstack-cheap-model/receipts.py            # writes results/lease-stops.json and results/pass-counts.json
  python3 docs/benchmarks/2026-11-26-gstack-cheap-model/receipts.py --bounds   # also rebuilds the two imputation analyses

lease-stops.json: every first-run trial the runner classed infra_class lease_refused, by cell (one, p1-openclaw-installed's
financial-document-processor, was an unpriced-model refusal; report.md counts it apart): how many,
how many amendment 1 reran (zero requests forwarded, listed in results/rerun-a1/rerun-list.json), how many stayed infra
stops (refused mid-trial), and the first such trial's start time.

--bounds: the told-arm analysis with the mid-trial lease stops that remain in results/merged scored as fails, then as
passes, written to results/sensitivity-lease-stops-as-fail-told and results/sensitivity-lease-stops-as-pass-told. These
show how far scoring the missing trials one way moves the told-arm lifts; they are imputations, not bounds, and neither is a preregistered view.
"""
import json, os, subprocess, sys, tempfile, shutil, collections

HERE = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(HERE, 'results')
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))


def lease_stops():
    rerun = set(json.load(open(os.path.join(RES, 'rerun-a1', 'rerun-list.json')))['trial_ids'])
    out = {}
    for cell in sorted(os.listdir(os.path.join(RES, 'main'))):
        for line in open(os.path.join(RES, 'main', cell, 'trials.jsonl')):
            r = json.loads(line)
            if (r.get('frontier') or {}).get('infra_class') != 'lease_refused':
                continue
            c = out.setdefault(r['cell'], {'lease_stopped': 0, 'rerun_by_amendment_1': 0, 'stopped_mid_trial': 0, 'first_stop_started_at': None})
            c['lease_stopped'] += 1
            c['rerun_by_amendment_1' if r['trial_id'] in rerun else 'stopped_mid_trial'] += 1
            if c['first_stop_started_at'] is None or r['started_at'] < c['first_stop_started_at']:
                c['first_stop_started_at'] = r['started_at']
    total = collections.Counter()
    for c in out.values():
        for k in ('lease_stopped', 'rerun_by_amendment_1', 'stopped_mid_trial'):
            total[k] += c[k]
    return {'cells': out, 'total': dict(total)}


def pass_counts():
    lookup = set(json.load(open(os.path.join(RES, 'lookup-fails.json')))['trial_ids'])
    per = collections.defaultdict(lambda: [0, 0])
    for line in open(os.path.join(RES, 'merged', 'trials.jsonl')):
        r = json.loads(line)
        if r['termination'] not in ('completed', 'timeout', 'harness_error'):
            continue
        model, _, arm = r['cell'].split('-')
        k = (model, arm, r['task'])
        per[k][1] += 1
        per[k][0] += r['termination'] == 'completed' and r['grade'] == 'pass' and r['trial_id'] not in lookup
    out = {'rule': 'scored: completed, timeout or harness_error; pass: completed with grade pass and not a confirmed lookup', 'pooled': {}, 'headroom': {}}
    for model in ('p1', 'opus', 'sol'):
        for arm in ('none', 'installed', 'told'):
            cells = [v for k, v in per.items() if k[:2] == (model, arm)]
            out['pooled'][f'{model}-{arm}'] = {'passes': sum(v[0] for v in cells), 'scored': sum(v[1] for v in cells)}
        for arm in ('installed', 'told'):
            h = {'both_pass_every_trial': 0, 'both_fail_every_trial': 0, 'can_tell_apart': 0}
            for task in sorted({k[2] for k in per if k[0] == model}):
                a, b = per.get((model, 'none', task)), per.get((model, arm, task))
                if not a or not b:
                    continue
                ra, rb = a[0] / a[1], b[0] / b[1]
                h['both_pass_every_trial' if ra == rb == 1 else 'both_fail_every_trial' if ra == rb == 0 else 'can_tell_apart'] += 1
            out['headroom'][f'{model}-{arm}'] = h
    return out


def bounds():
    for grade in ('fail', 'pass'):
        tmp = tempfile.mkdtemp()
        try:
            for f in ('manifest.json', 'merge.json'):
                shutil.copy(os.path.join(RES, 'merged', f), tmp)
            n = 0
            with open(os.path.join(tmp, 'trials.jsonl'), 'w') as w:
                for line in open(os.path.join(RES, 'merged', 'trials.jsonl')):
                    r = json.loads(line)
                    fr = r.get('frontier') or {}
                    if fr.get('infra_class') == 'lease_refused':
                        r['termination'] = 'completed'
                        r['grade'] = grade
                        fr['infra_class'] = None
                        fr['reward'] = 1.0 if grade == 'pass' else 0.0
                        n += 1
                    w.write(json.dumps(r) + '\n')
            print(f'{n} lease-stopped trials scored as {grade}')
            subprocess.run(['bun', 'scripts/frontier-harbor/analyze.ts', '--results', tmp, '--spec', os.path.join(HERE, 'analysis-spec-told.json'),
                            '--lookup-fails', os.path.join(RES, 'lookup-fails.json'), '--out', os.path.join(RES, f'sensitivity-lease-stops-as-{grade}-told')],
                           cwd=ROOT, check=True)
        finally:
            shutil.rmtree(tmp)


if __name__ == '__main__':
    receipts = {'lease-stops.json': lease_stops(), 'pass-counts.json': pass_counts()}
    for name, data in receipts.items():
        path = os.path.join(RES, name)
        with open(path + '.tmp', 'w') as w:
            json.dump(data, w, indent=1)
            w.write('\n')
        os.replace(path + '.tmp', path)
    if '--bounds' in sys.argv:
        bounds()
