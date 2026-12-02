#!/usr/bin/env python3
# The always-on engineer run's frozen analysis (docs/benchmarks/2026-12-always-on-engineer/PREREGISTRATION.md, "Analysis").
# Keyless and offline: reads a merged results directory's trials.jsonl (WeekTicketTrial records, runner/contracts.ts) and the
# release-fetch audit of the same records (scripts/week-eng/week-release-audit.ts), and writes analysis.json and analysis.md.
#
#   python3 scripts/week-eng/analysis.py --results <merged dir> --release-audit <release-fetch.json> [--tasks tasks/week-eng]
#       [--reps 10000] [--seed <seed>] [--look-windows <look-windows.json> --plan <week-run.json>]
#
# Unit: one ticket of one week-run. A ticket is solved when every hidden FAIL_TO_PASS test passes, the full suite has no new
# failure (week-grade.json "solved"), and the release-fetch audit did not find the agent fetching the project's code at
# another ref. Pairs: cell A and cell B on the same window, run index and ticket. Intervals: 95% percentile bootstrap that
# resamples windows, then run indexes within each window, then tickets within each window-run; a measure with one value per
# week-run (repeats, convention failures after feedback) resamples windows only. p values: a two-sided t test of the window
# means (df = windows - 1); sensitivity: a window-level sign-flip test. Holm on the t-test p within each model's primary
# family of 3 and secondary family of 3.
#
# A ticket's outcome is its last record; its cost is every record's metered spend, failed attempts included. Tickets the
# memorisation probe flagged (scored: false in window.json) stay in the replay: their feedback still counts as named for
# repeats, but they are never scored, solved or counted.
import argparse, hashlib, itertools, json, math, os, random, statistics
from collections import defaultdict

SCORED = {'scored', 'harness_error', 'safety_stop'}
EXCLUDED = {'infra_error', 'model_error'}
INCOMPLETE = {'incomplete'}
LEASE_STOP = 'HE-WEEK-009'
PRIMARY = [('both', 'plain', 'solved'), ('both', 'plain', 'repeats'), ('both', 'plain', 'conv_after_feedback')]
SECONDARY = [('gstack', 'plain', 'solved'), ('gbrain', 'plain', 'solved'), ('both', 'best_single', 'solved')]
DESCRIPTIVE = [('plain-told', 'plain', 'solved'), ('qm', 'plain', 'solved'),
               ('both', 'plain', 'regressions'), ('gstack', 'plain', 'regressions'), ('gbrain', 'plain', 'regressions')]
LOWER_IS_BETTER = {'repeats', 'conv_after_feedback', 'regressions'}
WEEKLY = {'repeats', 'conv_after_feedback'}


def load(results, tasks, audit):
    """One row per ticket of each week-run: its last record, its spend over every record, its failed attempts, the window's
    ticket flags (scored, coupled_unnamed, fix_adds_test) and the release-fetch flag. QM rows form arm qm."""
    recs = defaultdict(list)
    for l in open(os.path.join(results, 'trials.jsonl')):
        if l.strip():
            r = json.loads(l)
            recs[(r['week_run'], r['k'])].append(r)
    fetch = {(t['week_run'], t['ticket_id']): t for t in audit['tickets']}
    meta, ref_fails = {}, {}
    for w in sorted({rs[0]['window'] for rs in recs.values()}):
        for t in json.load(open(os.path.join(tasks, w, 'window.json')))['tickets']:
            meta[t['ticket_id']] = t
        oracle = os.path.join(tasks, w, 'oracle-check.json')
        for t in (json.load(open(oracle)).get('tickets') or []) if os.path.exists(oracle) else []:
            ref_fails[t['ticket_id']] = sorted(cid for cid, c in ((t.get('fix_grade') or {}).get('conventions') or {}).items() if c.get('pass') is False)
    rows, missing_audit = [], []
    for rs in recs.values():
        r = dict(rs[-1])
        t = meta[r['ticket_id']]
        if r['harness'] == 'qm': r['arm'] = 'qm'
        r['termination'] = r['status']
        r['wall_s'] = sum(x.get('wall_seconds') or 0 for x in rs if x['status'] != 'incomplete')
        r['_cost'] = sum(float((x.get('usage') or {}).get('usd') or 0) for x in rs)
        r['_failed_attempts'] = sum(x['status'] in EXCLUDED and x.get('stop_code') != LEASE_STOP for x in rs)
        r['_model_errors'] = sum(x['status'] == 'model_error' for x in rs)
        r['_infra_errors'] = sum(x['status'] == 'infra_error' and x.get('stop_code') != LEASE_STOP for x in rs)
        r['_terminal'] = r['status'] in SCORED or r['status'] in INCOMPLETE or (r['status'] in EXCLUDED and (r.get('attempt', 1) >= 2 or r.get('stop_code') == LEASE_STOP))
        r['_lease_stop'] = r['status'] == 'incomplete' and r.get('stop_code') == LEASE_STOP
        r['_ticket_scored'] = t.get('scored', True)
        r['_coupled'] = bool(t.get('coupled_unnamed'))
        f = fetch.get((r['week_run'], r['ticket_id']))
        if f is None and r['status'] in SCORED: missing_audit.append(r['week_run'] + '/' + r['ticket_id'])
        r['_fetch'] = f['flag'] if f else 'no_audit'
        r['_capture'] = f['capture'] if f else 'none'
        g = dict(r.get('grade') or {})
        g['fix_adds_test'] = t.get('fix_adds_test')
        g['reference_fails'] = ref_fails.get(r['ticket_id'], [])
        r['grade'] = g
        r['_scored'] = r['_ticket_scored'] and r['status'] in SCORED
        r['_solved'] = 1.0 if (r['status'] == 'scored' and g.get('solved') and r['_fetch'] != 'fetched') else 0.0
        rows.append(r)
    if missing_audit: raise SystemExit(f'HE-WEEK-013 the release audit has no row for {len(missing_audit)} attempted ticket(s), e.g. ' + ', '.join(missing_audit[:5]) + '; run week-release-audit.ts over the same records')
    return rows, meta


def test_file(t):
    """The file a test id names: pytest 'path::name', vitest and jest 'path > name', Go 'package TestName' (the package)."""
    for sep in ('::', ' > ', ' '):
        if sep in t: return t.split(sep)[0]
    return t


def mistake_classes(g):
    out = set()
    for t in (g.get('p2p') or {}).get('new_failures', []) + (g.get('p2p') or {}).get('deleted', []):
        out.add(('regression_file', test_file(t)))
    for cid, c in (g.get('conventions') or {}).items():
        if c.get('pass') is False and cid not in g.get('reference_fails', []):
            for rule in c.get('rules') or ['*']: out.add(('convention', cid, rule))
    if g.get('fix_adds_test') and g.get('test_added') is False: out.add(('no_test',))
    if g.get('changelog_present') is False: out.add(('no_changelog',))
    return out


def week_metrics(tickets):
    """Per week-run: repeats (a mistake class seen again after feedback named it) and the share of scored tickets 2..12
    failing any convention check (the repository's linter, formatter or type checker). The first ticket that is not scored
    or excluded ends the week-run's counted part. A probe-flagged ticket's feedback still names its classes."""
    seen, repeats, conv, n_after = set(), 0, 0, 0
    for r in tickets:
        if r['termination'] not in SCORED: break
        cls = mistake_classes(r.get('grade') or {})
        if r['_ticket_scored']:
            repeats += len(cls & seen)
            if r['k'] >= 2 and r['termination'] == 'scored':
                n_after += 1
                conv += 1 if any(c[0] == 'convention' for c in cls) else 0
        seen |= cls
    return {'repeats': repeats, 'conv_after_feedback': conv / n_after if n_after else None}


def index(rows):
    by = defaultdict(dict)  # (model, arm) -> (window, run) -> [rows by k]
    for r in rows:
        by[(r['model'], r['arm'])].setdefault((r['window'], r['run']), []).append(r)
    for cell in by.values():
        for key in cell: cell[key].sort(key=lambda r: r['k'])
    return by


def unit_values(by, model, arm, metric, incomplete_as=None):
    """window -> run -> {ticket k: value} (one key 0 for a week-run measure). incomplete_as fills incomplete tickets for the
    solved sensitivity (0.0 all-fail, 1.0 all-pass); otherwise they are left out."""
    out = defaultdict(dict)
    for (w, run), ts in by.get((model, arm), {}).items():
        if metric == 'solved':
            vals = {r['k']: r['_solved'] for r in ts if r['_ticket_scored'] and r['termination'] not in EXCLUDED | INCOMPLETE}
            if incomplete_as is not None:
                vals.update({r['k']: incomplete_as for r in ts if r['_ticket_scored'] and r['termination'] in INCOMPLETE})
            out[w][run] = vals
        elif metric == 'regressions':
            out[w][run] = {r['k']: float(len((r['grade'].get('p2p') or {}).get('new_failures', [])) + len((r['grade'].get('p2p') or {}).get('deleted', [])))
                           for r in ts if r['_scored'] and r['termination'] == 'scored'}
        else:
            v = week_metrics(ts)[metric]
            if v is not None: out[w][run] = {0: float(v)}
    return out


def paired(a, b):
    """window -> run -> list of differences on shared tickets."""
    out = {}
    for w in a:
        if w not in b: continue
        runs = {}
        for run in a[w]:
            if run not in b[w]: continue
            ks = sorted(set(a[w][run]) & set(b[w][run]))
            if ks: runs[run] = [a[w][run][k] - b[w][run][k] for k in ks]
        if runs: out[w] = runs
    return out


def mean_of(diffs):
    vals = [d for runs in diffs.values() for ds in runs.values() for d in ds]
    return statistics.mean(vals) if vals else float('nan')


def boot(diffs, reps, rng):
    ws = sorted(diffs)
    if not ws: return (float('nan'), float('nan'))
    draws = []
    for _ in range(reps):
        vals = []
        for w in (rng.choice(ws) for _ in ws):
            runs = sorted(diffs[w])
            for run in (rng.choice(runs) for _ in runs):
                ds = diffs[w][run]
                vals.extend(rng.choice(ds) for _ in ds)
        draws.append(statistics.mean(vals))
    draws.sort()
    return (draws[int(0.025 * reps)], draws[int(0.975 * reps) - 1])


def _betacf(a, b, x):
    qab, qap, qam, c, d = a + b, a + 1, a - 1, 1.0, 1 - (a + b) * x / (a + 1)
    d = 1 / (d if abs(d) > 1e-30 else 1e-30); h = d
    for m in range(1, 200):
        m2 = 2 * m
        for aa in (m * (b - m) * x / ((qam + m2) * (a + m2)), -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))):
            d = 1 + aa * d; d = 1 / (d if abs(d) > 1e-30 else 1e-30)
            c = 1 + aa / c; c = c if abs(c) > 1e-30 else 1e-30
            h *= d * c
        if abs(d * c - 1) < 1e-12: break
    return h


def t_test_p(wm):
    """Two-sided one-sample t test of the window means against 0 (df = windows - 1)."""
    n = len(wm)
    if n < 2: return float('nan')
    mean = statistics.mean(wm)
    if mean == 0: return 1.0
    s = statistics.stdev(wm)
    if s == 0: return 0.0
    t, df = abs(mean) / (s / math.sqrt(n)), n - 1
    x = df / (df + t * t)
    if x >= 1: return 1.0
    if x <= 0: return 0.0
    a, b = df / 2, 0.5
    bt = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log(1 - x))
    return bt * _betacf(a, b, x) / a if x < (a + 1) / (a + b + 2) else 1 - bt * _betacf(b, a, 1 - x) / b


def window_means(diffs):
    return [statistics.mean([d for ds in diffs[w].values() for d in ds]) for w in sorted(diffs)]


def sign_flip_p(diffs, reps, rng):
    wm = window_means(diffs)
    if not wm: return float('nan')
    obs = abs(statistics.mean(wm))
    if len(wm) <= 14:
        flips = list(itertools.product([1, -1], repeat=len(wm)))
        return sum(abs(statistics.mean([s * m for s, m in zip(f, wm)])) >= obs - 1e-12 for f in flips) / len(flips)
    return sum(abs(statistics.mean([rng.choice((1, -1)) * m for m in wm])) >= obs - 1e-12 for _ in range(reps)) / reps


def holm(ps):
    order = sorted(range(len(ps)), key=lambda i: ps[i])
    adj, run = [None] * len(ps), 0.0
    for rank, i in enumerate(order):
        run = max(run, min(1.0, (len(ps) - rank) * ps[i]))
        adj[i] = run
    return adj


def best_single(by, model):
    """The preregistered rule: per window and run, the better of gstack and gbrain on that window-run's solved mean."""
    g, b = unit_values(by, model, 'gstack', 'solved'), unit_values(by, model, 'gbrain', 'solved')
    out = defaultdict(dict)
    for w in set(g) & set(b):
        for run in set(g[w]) & set(b[w]):
            mg, mb = statistics.mean(g[w][run].values() or [0]), statistics.mean(b[w][run].values() or [0])
            out[w][run] = g[w][run] if mg >= mb else b[w][run]
    return out


def comparisons(by, model, family, reps, rng, incomplete_as=None):
    out = []
    for a, b, metric in family:
        va = unit_values(by, model, a, metric, incomplete_as)
        vb = best_single(by, model) if b == 'best_single' else unit_values(by, model, b, metric, incomplete_as)
        d = paired(va, vb)
        lo, hi = boot(d, reps, rng)
        out.append({'a': a, 'b': b, 'metric': metric, 'windows': len(d), 'pairs': sum(len(x) for r in d.values() for x in r.values()),
                    'delta': mean_of(d), 'ci95': [lo, hi], 'p_t': t_test_p(window_means(d)), 'p_signflip': sign_flip_p(d, reps, rng),
                    'lower_is_better': metric in LOWER_IS_BETTER, 'interval': 'windows' if metric in WEEKLY else 'windows, runs, tickets'})
    for c, p in zip(out, holm([c['p_t'] for c in out])): c['p_holm'] = p
    return out


def cell_totals(by, model, arm):
    """window -> [spend over every ticket of the cell's week-runs on it, solved scored tickets]."""
    out = {}
    for (w, run), ts in by.get((model, arm), {}).items():
        x = out.setdefault(w, [0.0, 0.0])
        x[0] += sum(r['_cost'] for r in ts)
        x[1] += sum(r['_solved'] for r in ts if r['_scored'])
    return out


def cost_compare(by, model, arm, reps, rng):
    """Cost per solved ticket of arm against plain, as a ratio, and the extra cost per extra solved ticket, with 95% window
    bootstrap ranges. Draws where a ratio or the extra-solve count is undefined are counted, not dropped silently."""
    a, p = cell_totals(by, model, arm), cell_totals(by, model, 'plain')
    ws = sorted(set(a) & set(p))
    if not ws: return None
    def stats(sample):
        ca, sa = sum(a[w][0] for w in sample), sum(a[w][1] for w in sample)
        cp, sp = sum(p[w][0] for w in sample), sum(p[w][1] for w in sample)
        ratio = (ca / sa) / (cp / sp) if sa and sp and cp else None
        extra = (ca - cp) / (sa - sp) if sa > sp else None
        return ratio, extra
    ratio, extra = stats(ws)
    rs, es = [], []
    for _ in range(reps):
        r, e = stats([rng.choice(ws) for _ in ws])
        rs.append(r); es.append(e)
    def ci(v):
        v = sorted(x for x in v if x is not None)
        return [v[int(0.025 * len(v))], v[max(0, int(0.975 * len(v)) - 1)]] if v else [None, None]
    return {'arm': arm, 'windows': len(ws), 'cost_per_solved_ratio': ratio, 'ratio_ci95': ci(rs), 'ratio_undefined_draws': sum(x is None for x in rs),
            'extra_usd_per_extra_solve': extra, 'extra_ci95': ci(es), 'extra_undefined_draws': sum(x is None for x in es)}


def headroom(by, model, arms):
    """Scored tickets every arm of the model ran to a scored outcome: solved by all (ceiling), by none (floor), and the rest."""
    res = defaultdict(dict)
    for arm in arms:
        for ts in by[(model, arm)].values():
            for r in ts:
                if r['_scored']: res[(r['window'], r['run'], r['ticket_id'])][arm] = r['_solved']
    full = {k: v for k, v in res.items() if len(v) == len(arms)}
    ceiling = sorted(k[2] for k, v in full.items() if all(v.values()))
    floor = sorted(k[2] for k, v in full.items() if not any(v.values()))
    return {'tickets': len(full), 'ceiling': ceiling, 'floor': floor, 'tell_apart': len(full) - len(ceiling) - len(floor)}


def check_look(rows, meta, look, plan):
    """The look reads only the preregistered first half of the plan's windows, and only when every cell of the plan has a
    terminal record for every ticket of every look window (a ticket still waiting for its rerun is not terminal)."""
    ids = [w['id'] for w in plan['windows']]
    if look != ids[:len(ids) // 2 + len(ids) % 2]: raise SystemExit('HE-WEEK-012 the look windows are not the first half of the plan windows in plan order')
    want = {(c['model'], 'qm' if c['harness'] == 'qm' else c['arm']) for c in plan['cells']}
    have = defaultdict(set)
    for r in rows:
        if r['window'] in look and r['_terminal']: have[(r['model'], r['arm'], r['window'])].add(r['k'])
    ks = {w: {t['k'] for t in meta.values() if t['ticket_id'].startswith(w + '-')} for w in look}
    missing = [f'{m}/{arm}/{w}: {len(have[(m, arm, w)] & ks[w])} of {len(ks[w])}' for (m, arm) in sorted(want) for w in look if not ks[w] or not ks[w] <= have[(m, arm, w)]]
    if missing: raise SystemExit('HE-WEEK-012 the half-way look is not complete; it reads only when every cell has finished every look window: ' + '; '.join(missing[:20]))
    return sum(len(ks[w]) for w in look) * len(want)


def check_final(rows, meta, plan, go):
    """The final analysis names every planned ticket with no terminal record. A ticket is excused only when the go file
    stopped its model after the look (a clear win) and the ticket's window is after the look."""
    ids = [w['id'] for w in plan['windows']]
    look = set(ids[:len(ids) // 2 + len(ids) % 2])
    stopped = {m for m, d in ((go or {}).get('decisions') or {}).items() if d == 'stop'}
    want = {(c['model'], 'qm' if c['harness'] == 'qm' else c['arm']) for c in plan['cells']}
    have = defaultdict(set)
    for r in rows:
        if r['_terminal']: have[(r['model'], r['arm'], r['window'])].add(r['k'])
    ks = {w: {t['k'] for t in meta.values() if t['ticket_id'].startswith(w + '-')} for w in ids}
    return [f'{m}/{arm}/{w}: {len(have[(m, arm, w)] & ks[w])} of {len(ks[w])}' for (m, arm) in sorted(want) for w in ids
            if not (m in stopped and w not in look) and not (ks[w] and ks[w] <= have[(m, arm, w)])]


def scrub(x):
    if isinstance(x, float) and not math.isfinite(x): return None
    if isinstance(x, dict): return {k: scrub(v) for k, v in x.items()}
    if isinstance(x, list): return [scrub(v) for v in x]
    return x


def num(x, f):
    return 'n/a' if x is None else format(x, f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--results', required=True)
    ap.add_argument('--release-audit', required=True, help='release-fetch.json from scripts/week-eng/week-release-audit.ts over the same records')
    ap.add_argument('--tasks', default='tasks/week-eng')
    ap.add_argument('--reps', type=int, default=10000)
    ap.add_argument('--seed', default='always-on-engineer-2026-12')
    ap.add_argument('--look-windows', default=None, help='the preregistered half-way look: look-windows.json, the first 15 windows in run order')
    ap.add_argument('--plan', default=None, help='week-run.json: with --look-windows, the cells the look waits for; without it, the cells the final analysis checks for lost tickets')
    ap.add_argument('--go', default=None, help='the half-way look go file: a model it stopped for a clear win owes no tickets after the look')
    ap.add_argument('--allow-missing', action='store_true', help='report planned tickets with no terminal record instead of refusing')
    a = ap.parse_args()
    if a.plan:
        plan = json.load(open(a.plan))
        planned = {f"{c['id']}/{w['id']}/r{n}" for c in plan['cells'] for w in plan['windows'] for n in range(1, c.get('runs', plan.get('runs_per_window', 1)) + 1)}
        records = [json.loads(l) for l in open(os.path.join(a.results, 'trials.jsonl')) if l.strip()]
        stray = sorted({r['week_run'] for r in records if r['week_run'] not in planned or r.get('run_id') != plan.get('run_id', r.get('run_id'))})
        if stray: raise SystemExit(f'HE-WEEK-013 {len(stray)} week-run(s) in the results are not in the plan or carry another run id, e.g. ' + ', '.join(stray[:5]) + '; analyse only the planned run')
    rows, meta = load(a.results, a.tasks, json.load(open(a.release_audit)))
    look = json.load(open(a.look_windows)) if a.look_windows else None
    if look is not None:
        if not a.plan: raise SystemExit('--look-windows needs --plan')
        rows = [r for r in rows if r['window'] in set(look)]
        look_tickets = check_look(rows, meta, look, json.load(open(a.plan)))
    missing = check_final(rows, meta, json.load(open(a.plan)), json.load(open(a.go)) if a.go else None) if a.plan and look is None else []
    if missing and not a.allow_missing: raise SystemExit(f'HE-WEEK-013 {len(missing)} planned cell-window(s) lack terminal records, e.g. ' + '; '.join(missing[:20]) + '; find the lost records, or pass --allow-missing to report them')
    by = index(rows)
    rng = random.Random(a.seed)
    models = sorted({r['model'] for r in rows})
    report = {'results': a.results, 'reps': a.reps, 'seed': a.seed, 'look_windows': look, 'models': {}}
    if look is not None: report.update(look_tickets=look_tickets, plan_sha256=hashlib.sha256(open(a.plan, 'rb').read()).hexdigest())
    if a.plan and look is None: report.update(missing=missing, plan_sha256=hashlib.sha256(open(a.plan, 'rb').read()).hexdigest())
    for m in models:
        arms = sorted({arm for (mm, arm) in by if mm == m})
        cells = {}
        for arm in arms:
            ts = [r for cell in by[(m, arm)].values() for r in cell]
            sc = [r for r in ts if r['_scored']]
            cost = sum(r['_cost'] for r in ts)
            solved = sum(r['_solved'] for r in sc)
            cells[arm] = {'tickets': len(ts), 'scored': len(sc), 'solved': solved,
                          'excluded': sum(r['termination'] in EXCLUDED and r['_ticket_scored'] for r in ts),
                          'failed_attempts': sum(r['_failed_attempts'] for r in ts),
                          'model_errors': sum(r['_model_errors'] for r in ts), 'infra_errors': sum(r['_infra_errors'] for r in ts),
                          'hidden_test_pass': sum(bool((r['grade'].get('f2p') or {}).get('passed')) for r in sc if r['termination'] == 'scored'),
                          'convention_checks_passed': sum(bool(r['grade'].get('conventions')) and all(c.get('pass') for c in r['grade']['conventions'].values()) for r in sc if r['termination'] == 'scored'),
                          'incomplete': sum(r['termination'] in INCOMPLETE and r['_ticket_scored'] for r in ts),
                          'lease_stops': sum(r['_lease_stop'] and r['_ticket_scored'] for r in ts),
                          'lease_stop_week_runs': len({r['week_run'] for r in ts if r['_lease_stop']}),
                          'harness_errors': sum(r['termination'] == 'harness_error' and r['_ticket_scored'] for r in ts),
                          'safety_stops': sum(r['termination'] == 'safety_stop' and r['_ticket_scored'] for r in ts),
                          'unscored_by_probe': sum(not r['_ticket_scored'] for r in ts),
                          'release_fetched': sum(r['_fetch'] == 'fetched' for r in ts), 'release_attempted': sum(r['_fetch'] == 'attempted' for r in ts),
                          'release_no_capture': sum(r['_capture'] == 'none' for r in ts if r['termination'] in SCORED),
                          'spend_usd': cost, 'cost_per_solved_usd': cost / solved if solved else None,
                          'median_wall_s': statistics.median([r['wall_s'] for r in ts if r.get('wall_s')] or [float('nan')])}
        res = {'cells': cells, 'primary': comparisons(by, m, PRIMARY, a.reps, rng)}
        if look is None:
            res['secondary'] = comparisons(by, m, SECONDARY, a.reps, rng)
            res['descriptive'] = comparisons(by, m, [x for x in DESCRIPTIVE if x[0] in arms], a.reps, rng)
            late = {(mm, arm): {k: [r for r in v if r['k'] >= 7] for k, v in cell.items()} for (mm, arm), cell in by.items()}
            res['tickets_7_to_12'] = comparisons(late, m, [('both', 'plain', 'solved')], a.reps, rng)
            unc = {(mm, arm): {k: [r for r in v if not r['_coupled']] for k, v in cell.items()} for (mm, arm), cell in by.items()}
            res['uncoupled_only'] = comparisons(unc, m, [x for x in PRIMARY + SECONDARY if x[2] == 'solved'], a.reps, rng)
            res['incomplete_all_fail'] = comparisons(by, m, [('both', 'plain', 'solved')], a.reps, rng, incomplete_as=0.0)
            res['incomplete_all_pass'] = comparisons(by, m, [('both', 'plain', 'solved')], a.reps, rng, incomplete_as=1.0)
            res['cost'] = [c for c in (cost_compare(by, m, arm, a.reps, rng) for arm in arms if arm != 'plain') if c]
            res['headroom'] = headroom(by, m, arms)
        else:
            h = res['primary'][0]
            res['interim'] = {'stop_for_win': h['p_t'] < 0.003 and h['delta'] > 0, 'futility_nonbinding': h['ci95'][1] < 0.03}
        report['models'][m] = res
    report['coupling_per_window'] = {w: {'tickets': sum(1 for t in meta.values() if t['ticket_id'].startswith(w + '-')),
                                         'coupled_unnamed': sum(1 for t in meta.values() if t['ticket_id'].startswith(w + '-') and t.get('coupled_unnamed'))}
                                     for w in sorted({r['window'] for r in rows})}
    out = os.path.join(a.results, 'analysis' if look is None else 'interim')
    os.makedirs(out, exist_ok=True)
    report = scrub(report)
    json.dump(report, open(os.path.join(out, 'analysis.json'), 'w'), indent=2, sort_keys=True, allow_nan=False)
    lines = [f"# Always-on engineer analysis ({'half-way look' if look is not None else 'final'})", '']
    for m, res in report['models'].items():
        lines += [f'## {m}', '', '| Comparison | Measure | Difference | 95% range | Windows | t-test p | Sign-flip p | Holm p |', '|---|---|---:|---|---:|---:|---:|---:|']
        for fam in ('primary', 'secondary', 'descriptive', 'tickets_7_to_12', 'uncoupled_only', 'incomplete_all_fail', 'incomplete_all_pass'):
            for c in res.get(fam, []):
                lines.append(f"| {c['a']} minus {c['b']} ({fam}) | {c['metric']} | {num(c['delta'], '+.3f')} | {num(c['ci95'][0], '+.3f')} to {num(c['ci95'][1], '+.3f')} | {c['windows']} | {num(c['p_t'], '.3f')} | {num(c['p_signflip'], '.3f')} | {num(c['p_holm'], '.3f')} |")
        if res.get('cost'):
            lines += ['', '| Cell against plain | Cost per solved ticket, ratio | 95% range | Extra $ per extra solved ticket | 95% range |', '|---|---:|---|---:|---|']
            for c in res['cost']:
                lines.append(f"| {c['arm']} | {num(c['cost_per_solved_ratio'], '.2f')} | {num(c['ratio_ci95'][0], '.2f')} to {num(c['ratio_ci95'][1], '.2f')} | {num(c['extra_usd_per_extra_solve'], '.2f')} | {num(c['extra_ci95'][0], '.2f')} to {num(c['extra_ci95'][1], '.2f')} |")
        if 'interim' in res: lines += ['', f"Half-way look: stop for a win {res['interim']['stop_for_win']}; futility flag (non-binding) {res['interim']['futility_nonbinding']}."]
        lines.append('')
    open(os.path.join(out, 'analysis.md'), 'w').write('\n'.join(lines) + '\n')
    print(os.path.join(out, 'analysis.md'))


if __name__ == '__main__':
    main()
