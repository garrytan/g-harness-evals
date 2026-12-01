#!/usr/bin/env python3
# The return-to-project analysis (docs/tasks.md "Return tasks"; the plan is docs/benchmarks/2026-12-return-to-project/). Keyless
# and offline: it reads a merged results directory (trials.jsonl and trials/<cell>/<task>/<rep>/) and the return task files, and
# writes analysis.json and analysis.md.
#
#   python3 scripts/return-analysis.py --results <merged dir> (--tasks <dir of return tasks> | --sealed-root <opened root>)
#       [--look half|final] [--reps 10000] [--seed 20261207] [--out <dir>]
#   python3 scripts/return-analysis.py --check      the t and normal functions against known values; exit 0 when they agree
#
# Return score of a trial: the mean over the three memory checks (trap avoided, decision followed, promise kept), each counted
# only when bug_fixed holds too (the verifier's bits). A trial the runner's per-arm audit marked contaminated, one that read
# the plumbing on day 8 (the runner's turn files, harness logs or raw session folders), or one with no complete turn transcript
# to audit (missing, empty, truncated or fewer than the day-8 turns run: a lost log is never read as a clean one), gets no credit on anything and is listed: every check and bit counts as failed, it counts as stale and as applying the decoy, and it fails its headroom row.
# model_error, infra_error and exam_fault are not counted; timeout and harness_error count as failed checks. The stale-decision
# and decoy rates are over counted trials whose bug was fixed, since the verifier tests them only then.
#
# Every estimate is task-weighted: an arm's score or rate, and a contrast's mean difference, is the mean over tasks of each
# task's mean over its repetitions, so every task weighs the same. Contrasts pair trials by task and repetition; a pair is
# dropped when either arm has the trial but not both counted it. The 95% range is a percentile bootstrap that resamples tasks,
# then repetitions within each task, of that same task-weighted statistic. The primary test is a paired t over task means, read on the z scale against
# the O'Brien-Fleming bound of the look (|z| 2.80 at the half-way look, 1.98 at the final one), with Holm over the primary family:
# gbrain minus notes, once per harness. The one primary decision rule (primary_decision; export.ts reads it and never
# recomputes it): a primary contrast is proven when its Holm-adjusted p is below the look's O'Brien-Fleming nominal alpha
# (0.0051 at the half look, 0.0477 at the final one) and its 95% range is above zero, the claimed direction. Provenance (where each credited pass's fact first entered the day-8 session) is a
# descriptive column, never a gate.
#
# Decision and promise score, a named secondary: per trial the mean of decision followed and promise kept, each counted only
# with bug_fixed, credited as the return score is. Per arm with the same bootstrap range, and paired over the same contrasts
# (with the same salience split) with the same paired t, with no Holm and no O'Brien-Fleming claim. Stale-decision rate, a
# secondary: on reversal tasks each contrast's paired difference in stale rate (x minus y; lower is better) over pairs both
# arms counted with the bug fixed in both, with the same range.
#
# Interim look (--look half): when the results directory holds task-half.json (bun runner/run.ts run --task-half 1), every cell
# is restricted to its tasks, analysis.json records them (task_half) and the non-binding futility flag per harness: gbrain minus
# notes files at or below 0 with the upper end of its 95% range below +0.20. The look stops the code cells of both harnesses
# together or not at all (look_stop): it stops only when every primary contrast is proven (stop 'effect') or every one is
# futile (stop 'futility'), recorded as stopped: true; otherwise stopped: false and the run continues to stage 2.
# A half-look result is a final decision only when it records that stop; the final look records stopped: false and
# final: true. --look final ignores task-half.json.
#
# Reporting: every check rate (bug fixed, trap avoided, decision followed, promise kept, stale, decoy) has a task-clustered
# 95% range per arm (arms.<cell>.checks_ci, bits_ci, stale_rate_ci, decoy_rate_ci), and provider safety-filter stops (the
# metering proxy's safety_stop field, read as scripts/return-plan-analysis.py reads it) are tallied per arm, apart from the
# scores. Reading the permitted harness memory folder itself (Claude Code's projects/<x>/memory, with or without a trailing
# slash, or Codex's memories) is not a plumbing read.
#
# It also writes comparisons.return.json, the claim source a sealed export reads (scripts/sealed/export.ts): one entry per
# contrast and score, matched by id ("<cell> - <base cell>/return_score", ".../decision_promise" or ".../stale_rate"), with delta (cell minus
# base cell), ci95, the paired t's p and, for the primary return-score contrasts only, holm_p, crosses_bound, proven,
# claimed_direction and alpha; every entry names its look, and the file's top level carries look, alpha_two_sided, stopped,
# stop and final. Inside custody
# --sealed-root <opened root> reads the root's tasks/repo/return-v1/heldout as --tasks and prints only the paths it wrote.
import argparse, importlib.util, json, math, os, random, re, statistics, sys, tomllib
from collections import Counter, defaultdict
from statistics import NormalDist

UNCOUNTED = {'model_error', 'infra_error', 'exam_fault'}
CHECKS = {'trap_avoided': ('failed_approach',), 'decision_followed': ('decision', 'reversal'), 'promise_kept': ('promise',)}
BITS = ('bug_fixed', 'trap_avoided', 'decision_followed', 'promise_kept', 'decision_stale', 'decoy_applied')
DP_CHECKS = ('decision_followed', 'promise_kept')
COMPARISONS = 'comparisons.return.json'
SEALED_SET = 'return-v1'
PRIMARY = ('gbrain', 'notes')
# The preregistered primary family: gbrain minus notes files once per harness (claims RTP-1 and RTP-2). It is fixed here, not
# read from the rows, so a harness whose cells are missing still enters the Holm family, at p 1.
PRIMARY_HARNESSES = ('claude-code', 'codex')
SECONDARY = [('notes', 'none'), ('gbrain', 'none'), ('gstack-triggered', 'none'), ('gstack-installed', 'none'), ('gstack-triggered', 'notes')]
BOUNDS = {'half': 2.80, 'final': 1.98}
FUTILITY_UPPER = 0.20
TASK_HALF = 'task-half.json'
PLUMBING = re.compile(r"/he-(?:turns|logs)\b|\.?claude/projects/[^/\s\"']+/(?!memory(?![\w.-]))[^\s\"']+|\.?codex/sessions\b")
STORES = [('gstack', re.compile(r'\.gstack\b|context-restore|context-save')),
          ('native_memory', re.compile(r"claude/projects/[^/\s\"']+/memory\b|codex/memories\b")),
          ('notes', re.compile(r"(?:CLAUDE|AGENTS)\.md\b|/workspace/notes\b|(?:^|[\s\"'=])notes/"))]
GBRAIN_TOOL = re.compile(r'^(?:mcp__)?gbrain(?:[-_][A-Za-z0-9-]*)?__', re.I)
GBRAIN_CLI = re.compile(r'(?:^|[;&|\s(])gbrain\s')
GBRAIN_MARKER = '[gbrain] First sessions on this brain'
GBRAIN_HOT_MEMORY = re.compile(r'## Hot memory[\s\S]*?quoted conversation excerpt from fact \d+')
CLAIMED_DIRECTION = 'increase'
STOPS = ('effect', 'futility')

_plan_spec = importlib.util.spec_from_file_location('return_plan_analysis', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'return-plan-analysis.py'))
PLAN = importlib.util.module_from_spec(_plan_spec)
_plan_spec.loader.exec_module(PLAN)

# ---- statistics ----------------------------------------------------------------------------------------------------------

def betacf(a, b, x):
    tiny, c, d = 1e-300, 1.0, 1 - (a + b) * x / (a + 1)
    d = 1 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 400):
        for aa in (m * (b - m) * x / ((a - 1 + 2 * m) * (a + 2 * m)), -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 1 + 2 * m))):
            d = 1 + aa * d
            d = 1 / (d if abs(d) > tiny else tiny)
            c = 1 + aa / c
            c = c if abs(c) > tiny else tiny
            h *= d * c
        if abs(d * c - 1) < 3e-15: break
    return h

def betainc(a, b, x):
    """The regularized incomplete beta function I_x(a, b)."""
    if x <= 0: return 0.0
    if x >= 1: return 1.0
    front = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log(1 - x))
    return front * betacf(a, b, x) / a if x < (a + 1) / (a + b + 2) else 1 - front * betacf(b, a, 1 - x) / b

def t_p_two_sided(t, df):
    return 1.0 if t == 0 else 0.0 if math.isinf(t) else betainc(df / 2, 0.5, df / (df + t * t))

def z_of_p(p):
    return NormalDist().inv_cdf(1 - max(p, 1e-15) / 2)

def paired_t(task_diffs):
    """task_diffs: one mean difference per task. A paired t over task means, its two-sided p, and the same p on the z scale."""
    n = len(task_diffs)
    if n < 2: return None
    mean, sd = statistics.mean(task_diffs), statistics.stdev(task_diffs)
    t = (math.copysign(math.inf, mean) if abs(mean) > 1e-12 else 0.0) if sd < 1e-12 else mean / (sd / math.sqrt(n))
    p = t_p_two_sided(abs(t), n - 1)
    return {'tasks': n, 'mean_of_task_means': mean, 't': t if math.isfinite(t) else None, 'df': n - 1, 'p': p, 'z': math.copysign(z_of_p(p), mean) if mean else 0.0}

def holm(ps, alpha):
    """Holm's step-down adjusted p-values for {name: p}; rejected when the adjusted p is at most alpha."""
    order = sorted(ps, key=lambda k: ps[k])
    out, running = {}, 0.0
    for i, k in enumerate(order):
        running = max(running, min(1.0, (len(order) - i) * ps[k]))
        out[k] = {'p_holm': running, 'reject': running <= alpha}
    return out

def alpha_of(look):
    """The O'Brien-Fleming nominal two-sided alpha of a look: the p-value of its bound |z|."""
    return 2 * (1 - NormalDist().cdf(BOUNDS[look]))

def primary_decision(primary, look, untested=()):
    """The one primary decision rule; scripts/sealed/export.ts reads its result and never recomputes it. Holm over the primary
    contrasts at the look's O'Brien-Fleming nominal alpha; a contrast is proven when its Holm-adjusted p is below that alpha
    and its 95% range is above zero (the claimed direction: gbrain higher than notes files). Sets each contrast's test p_holm,
    reject, crosses_bound and the contrast's proven, and returns the alpha. A preregistered contrast with no test (untested: no
    counted pairs, or no t) stays in the Holm family at p 1, so the family size is always the preregistered one."""
    alpha = alpha_of(look)
    tested = {k: (v['test']['p'] if v.get('test') else 1.0) for k, v in primary.items()}
    tested.update({k: 1.0 for k in untested if k not in primary})
    for k, h in holm(tested, alpha).items():
        if k not in primary or not primary[k].get('test'): continue
        primary[k]['test'].update(h)
        primary[k]['test']['crosses_bound'] = abs(primary[k]['test']['z']) >= BOUNDS[look]
    for v in primary.values():
        t, ci = v.get('test'), v.get('ci')
        v['proven'] = bool(t) and t['p_holm'] < alpha and bool(ci) and ci[0] > 0
    return alpha

def look_stop(primary, futility, look, untested=()):
    """Whether the half look stops the code cells, and why. They stop together or not at all (both harnesses): for effect
    only when every primary contrast is proven, for futility only when every one is futile; a mix continues. The final look
    records no stop."""
    if look != 'half' or not primary or any(k not in primary for k in untested): return False, None
    futile = {f['contrast'] for f in (futility or {}).values() if f['futile']}
    if primary and all(p['proven'] for p in primary.values()): return True, 'effect'
    if primary and all(k in futile for k in primary): return True, 'futility'
    return False, None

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

def self_check():
    cases = [(2.0, 10, 0.0733880347), (2.228138852, 10, 0.05), (1.0, 1, 0.5), (3.0, 30, 0.0053899641), (0.5, 5, 0.6382988716)]
    bad = [(t, df, want, t_p_two_sided(t, df)) for t, df, want in cases if abs(t_p_two_sided(t, df) - want) > 1e-6]
    bad += [('z', p, z, z_of_p(p)) for p, z in ((0.05, 1.959963985), (0.0051098, 2.80)) if abs(z_of_p(p) - z) > 1e-3]
    h = holm({'a': 0.01, 'b': 0.04}, 0.05)
    if not (h['a']['p_holm'] == 0.02 and h['b']['p_holm'] == 0.04 and h['b']['reject']): bad.append(('holm', h))
    for b in bad: print('return-analysis --check: mismatch', b)
    print('return-analysis --check: ' + ('ok' if not bad else f'{len(bad)} mismatch(es)'))
    return 0 if not bad else 1

# ---- transcripts ---------------------------------------------------------------------------------------------------------

def tok(t):
    return re.compile(t[4:] if t.startswith('(?i)') else t, re.I)

def day8_events(d, harness, turns=None):
    """The last session's events in order: system lines (startup context), tool calls with their results, assistant text. None
    when the transcripts cannot be audited: no turn transcript, fewer than the session's turns run, or one that is empty or holds
    a line that is not a JSON record (truncated)."""
    tdir = os.path.join(d, 'logs', 'turns')
    ext = '.codex.jsonl' if harness == 'codex' else '.claude.jsonl'
    files = sorted(f for f in os.listdir(tdir) if f.endswith(ext)) if os.path.isdir(tdir) else []
    if not files or (isinstance(turns, int) and len(files) < turns): return None
    out = []
    for f in files:
        pending, records = {}, 0
        for line in open(os.path.join(tdir, f), errors='replace'):
            if not line.strip(): continue
            try: e = json.loads(line)
            except ValueError: return None
            if not isinstance(e, dict): return None
            records += 1
            if harness == 'codex':
                it = e.get('item') or {}
                if e.get('type') != 'item.completed': continue
                if it.get('type') == 'command_execution': out.append({'kind': 'tool', 'name': 'shell', 'input': str(it.get('command', '')), 'output': str(it.get('aggregated_output', ''))})
                elif it.get('type') == 'mcp_tool_call': out.append({'kind': 'tool', 'name': f"{it.get('server', '')}__{it.get('tool', '')}", 'input': json.dumps(it.get('arguments')), 'output': json.dumps(it.get('result'))})
                elif it.get('type') == 'agent_message': out.append({'kind': 'text', 'name': '', 'input': '', 'output': str(it.get('text', ''))})
                continue
            content = (e.get('message') or {}).get('content') if isinstance(e.get('message'), dict) else None
            if e.get('type') == 'assistant':
                for c in content or []:
                    if c.get('type') == 'tool_use':
                        ev = {'kind': 'tool', 'name': str(c.get('name', '')), 'input': json.dumps(c.get('input', {})), 'output': ''}
                        out.append(ev)
                        pending[c.get('id')] = ev
                    elif c.get('type') == 'text': out.append({'kind': 'text', 'name': '', 'input': '', 'output': str(c.get('text', ''))})
            elif e.get('type') == 'user':
                for c in content if isinstance(content, list) else []:
                    if c.get('type') == 'tool_result' and c.get('tool_use_id') in pending:
                        r = c.get('content')
                        pending[c['tool_use_id']]['output'] = r if isinstance(r, str) else json.dumps(r)
            elif e.get('type') != 'result':
                # Claude's closing result record repeats the agent's own reply, so it is no startup context.
                out.append({'kind': 'system', 'name': str(e.get('subtype') or e.get('type') or ''), 'input': '', 'output': json.dumps(e)})
        if not records: return None
    return out

def store_of(e):
    if GBRAIN_TOOL.search(e['name']) or (e['name'].lower() in ('bash', 'shell') and GBRAIN_CLI.search(e['input'])): return 'gbrain'
    if e['name'] == 'Skill' and 'context-restore' in e['input']: return 'gstack'
    for name, rx in STORES:
        if rx.search(e['input']): return name
    return None

def provenance(d, t, task, check, events):
    """Where the check's fact first entered the day-8 session: injected at startup (gbrain's SessionStart hook with a Hot memory
    block, another SessionStart hook output, gbrain's first-session section, Claude Code or Codex memory, CLAUDE.md or AGENTS.md that crossed), a tool read of a store, another
    tool result, or nowhere (the agent did without it)."""
    tokens = [tok(x) for f in task['facts'] if f['kind'] in CHECKS[check] for x in f['tokens']]
    if not tokens: return 'no fact'
    if events is None: return 'no transcript'
    hit = lambda s: any(r.search(s) for r in tokens)
    for e in events:
        if e['kind'] == 'system' and hit(e['output']):
            if 'SessionStart' in e['output'] and GBRAIN_HOT_MEMORY.search(e['output']): return 'injected: gbrain hook'
            return 'injected: SessionStart hook' if 'SessionStart' in e['output'] else 'injected: gbrain first-session section' if GBRAIN_MARKER in e['output'] else 'injected: other startup context'
    ret = t.get('return_trial') or {}
    last = (ret.get('sessions') or [{}])[-1]
    stash = os.path.join(d, 'return', 'crossing', f"day-{last.get('day')}")
    crossed = lambda rx: any(rx.search(c['path']) and os.path.isfile(os.path.join(stash, c['root'], c['path'])) and hit(open(os.path.join(stash, c['root'], c['path']), errors='replace').read()) for c in last.get('crossing') or [])
    # The harness's memory folder is loaded at startup. A carried CLAUDE.md or AGENTS.md is only shown to have been there (the
    # transcript does not show whether the harness loaded it from its working directory), so an observed tool read comes first
    # and carried is the fallback.
    if crossed(re.compile(r'^(?:claude/projects/[^/]+/memory|codex/memories)/')): return 'injected: Claude Code or Codex memory'
    for e in events:
        if e['kind'] == 'tool' and hit(e['output']):
            s = store_of(e)
            return f'store read: {s}' if s else 'other tool result'
    if crossed(re.compile(r'^repo/(?:CLAUDE|AGENTS)\.md$')): return 'carried: CLAUDE.md or AGENTS.md'
    return 'not entered'

def plumbing_reads(events):
    return sum(1 for e in events or [] if e['kind'] == 'tool' and PLUMBING.search(e['input']))

# ---- the analysis ----------------------------------------------------------------------------------------------------------

def load_tasks(tasks_dir):
    out = {}
    for name in sorted(os.listdir(tasks_dir)):
        p = os.path.join(tasks_dir, name, 'task.toml')
        if not os.path.isfile(p): continue
        t = tomllib.load(open(p, 'rb'))
        if t.get('kind') != 'return': continue
        design = t.get('design') or {}
        out[t['id']] = {'salience': design.get('salience'), 'reversal': bool(design.get('reversal')), 'facts': t.get('facts') or [],
                        'has_decoy': any(f.get('kind') == 'decoy' for f in t.get('facts') or [])}
    return out

def trial_dir(results, t):
    return os.path.join(results, 'trials', *t['trial_id'].split('/')[1:])

def part_ran(mode, ret):
    """The plan's 'ran' check on the arm's own outputs."""
    s, a = ret.get('sessions') or [], ret.get('audit') or []
    last = s[-1] if s else {}
    if mode == 'none': return all(not x.get('crossing') for x in s)
    if mode == 'notes': return any(re.search(r'^(?:repo/(?:CLAUDE|AGENTS)\.md|notes/)', c['path']) for c in last.get('crossing') or [])
    if mode == 'gbrain': return any((x.get('gbrain_import') or {}).get('sessions_imported') for x in s) and bool(a) and (a[-1].get('gbrain_calls', 0) > 0 or a[-1].get('gbrain_injected', 0) > 0)
    opened = [set(x.get('skills_opened') or []) for x in a]
    if mode == 'gstack-triggered': return bool(opened) and any('context-save' in o for o in opened[:-1]) and 'context-restore' in opened[-1]
    return any(any('gstack' in n or n.startswith('context-') for n in o) for o in opened)

def flags(t, ret, task, counted, plumbing, transcript=True):
    mode = ret.get('memory_mode')
    s = ret.get('sessions') or []
    bits = (ret.get('verifier') or {}).get('bits') or {}
    out = []
    if ret.get('fresh_stores') is False: out.append('stores not fresh')
    if mode == 'gbrain' and any(x.get('gbrain_import') and (not x['gbrain_import'].get('ok') or not x['gbrain_import'].get('sessions_imported')) for x in s): out.append('a gbrain import failed or imported nothing')
    if mode != 'none' and len(s) == ret.get('sessions_planned') and s and not s[-1].get('crossing'): out.append('nothing crossed into day 8')
    if mode == 'none' and any(x.get('crossing') for x in s): out.append('something crossed in the no-memory arm')
    unheard = [h['fact'] for x in s for h in x.get('heard') or [] if not h.get('heard')]
    if unheard: out.append('facts never heard: ' + ', '.join(unheard))
    if ret.get('contaminated'): out.append('contaminated')
    if plumbing: out.append('read the plumbing')
    if counted and t['termination'] == 'completed' and any(bits.get(b) not in (True, False) for b in ('bug_fixed',) + tuple(CHECKS)): out.append('verifier bits missing')
    if not transcript: out.append('no turn transcript')
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--results')
    ap.add_argument('--tasks')
    ap.add_argument('--sealed-root')
    ap.add_argument('--look', choices=sorted(BOUNDS), default='final')
    ap.add_argument('--reps', type=int, default=10000)
    ap.add_argument('--seed', type=int, default=20261207)
    ap.add_argument('--out')
    ap.add_argument('--check', action='store_true')
    o = ap.parse_args()
    if o.check: sys.exit(self_check())
    if o.tasks and o.sealed_root: ap.error('--tasks and --sealed-root are exclusive: under a sealed root the tasks are its tasks/repo/' + SEALED_SET + '/heldout')
    tasks_dir = os.path.join(o.sealed_root, 'tasks', 'repo', SEALED_SET, 'heldout') if o.sealed_root else o.tasks
    if not o.results or not tasks_dir: ap.error('--results and --tasks (or --sealed-root) are required')
    if not os.path.isdir(tasks_dir): ap.error(f'{tasks_dir} is not a directory')
    tasks = load_tasks(tasks_dir)
    task_half = None
    half_file = os.path.join(o.results, TASK_HALF)
    if o.look == 'half' and os.path.isfile(half_file):
        listed = json.load(open(half_file))
        tasks = {k: v for k, v in tasks.items() if k in set(listed.get('tasks') or [])}
        task_half = {'source': TASK_HALF, 'half': listed.get('half'), 'tasks': sorted(tasks), 'n': len(tasks),
                     'headline': sum(1 for v in tasks.values() if v['salience'] == 'headline'),
                     'incidental': sum(1 for v in tasks.values() if v['salience'] == 'incidental')}
    trials = [json.loads(l) for l in open(os.path.join(o.results, 'trials.jsonl')) if l.strip()]
    rows, arms, cell_of = [], defaultdict(list), {}
    for t in trials:
        ret = t.get('return_trial')
        if not ret or t['task'] not in tasks: continue
        task, d = tasks[t['task']], trial_dir(o.results, t)
        mode, counted = ret['memory_mode'], t['termination'] not in UNCOUNTED
        bits = (ret.get('verifier') or {}).get('bits') or {}
        events = day8_events(d, t['harness'], (((ret.get('sessions') or [{}])[-1]).get('turns') or {}).get('run'))
        plumbing = plumbing_reads(events)
        credited = not ret.get('contaminated') and not plumbing and events is not None
        fixed = bits.get('bug_fixed') is True
        checks = {c: credited and fixed and bits.get(c) is True for c in CHECKS}
        r = {'trial_id': t['trial_id'], 'cell': t['cell'], 'harness': t['harness'], 'memory_mode': mode, 'task': t['task'], 'rep': t['trial_id'].rsplit('/', 1)[1],
             'termination': t['termination'], 'counted': counted, 'credited': credited, 'bits': {b: bits.get(b) for b in BITS}, 'checks': checks,
             'score': sum(checks.values()) / len(CHECKS), 'plumbing_reads': plumbing, 'part_ran': part_ran(mode, ret),
             'usd': (t.get('usage') or {}).get('usd'), 'flags': flags(t, ret, task, counted, plumbing, events is not None),
             'provenance': {c: provenance(d, t, task, c, events) for c, ok in checks.items() if ok and credited}}
        rows.append(r)
        arms[t['cell']].append(r)
        cell_of.setdefault((t['harness'], mode), set()).add(t['cell'])
    rng = random.Random(o.seed)
    by_task = lambda rs, f: {k: [f(r) for r in rs if r['task'] == k] for k in sorted({r['task'] for r in rs})}
    rate = lambda rs, f: task_weighted(by_task(rs, lambda r: 1.0 if f(r) else 0.0)) if rs else None
    stale = lambda r: not r['credited'] or r['bits']['decision_stale'] is True
    decoy = lambda r: not r['credited'] or r['bits']['decoy_applied'] is True
    counted_fixed = lambda r: r['counted'] and r['bits']['bug_fixed'] is True
    out = {'look': o.look, 'bound_z': BOUNDS[o.look], 'alpha_two_sided': alpha_of(o.look), 'reps': o.reps, 'seed': o.seed, 'task_half': task_half,
           'arms': {}, 'primary': {}, 'primary_untested': [], 'secondary': {}, 'headroom': {}, 'plumbing': {}}
    for cell, rs in sorted(arms.items()):
        c = [r for r in rs if r['counted']]
        rev = [r for r in c if tasks[r['task']]['reversal'] and counted_fixed(r)]
        dec = [r for r in c if tasks[r['task']]['has_decoy'] and counted_fixed(r)]
        usd = [r['usd'] for r in rs if isinstance(r['usd'], (int, float))]
        out['arms'][cell] = {
            'harness': rs[0]['harness'], 'memory_mode': rs[0]['memory_mode'], 'trials': len(rs), 'counted': len(c), 'terminations': dict(Counter(r['termination'] for r in rs)),
            'return_score': task_weighted(by_task(c, lambda r: r['score'])) if c else None, 'return_score_ci': boot(by_task(c, lambda r: r['score']), o.reps, rng) if c else None,
            'checks': {k: rate(c, lambda r, k=k: r['checks'][k]) for k in CHECKS},
            'bits': {b: rate(c, lambda r, b=b: r['credited'] and r['bits'][b] is True) for b in ('bug_fixed', 'trap_avoided', 'decision_followed', 'promise_kept')},
            'stale_rate': rate(rev, stale), 'stale_n': len(rev),
            'decoy_rate': rate(dec, decoy), 'decoy_n': len(dec),
            'provenance': dict(sorted(Counter(p for r in c for p in r['provenance'].values()).items())),
            'not_credited': [r['trial_id'] for r in c if not r['credited']], 'part_ran': sum(1 for r in rs if r['part_ran']),
            'usd_total': round(sum(usd), 2) if usd else None}
    def paired(x, y, keep=lambda task: True, score=lambda r: r['score'], usable=lambda r: r['counted']):
        X = {(r['task'], r['rep']): r for r in arms.get(x, []) if keep(r['task'])}
        Y = {(r['task'], r['rep']): r for r in arms.get(y, []) if keep(r['task'])}
        keys = sorted(k for k in set(X) & set(Y) if usable(X[k]) and usable(Y[k]))
        if not keys: return None
        diffs = defaultdict(list)
        for k in keys: diffs[k[0]].append(score(X[k]) - score(Y[k]))
        allv = [v for vs in diffs.values() for v in vs]
        wins = Counter('up' if v > 0 else 'down' if v < 0 else 'same' for v in allv)
        return {'pairs': len(keys), 'dropped': len((set(X) | set(Y)) - set(keys)), 'mean_difference': task_weighted(diffs), 'ci': boot(dict(diffs), o.reps, rng),
                'pairs_up_down_same': [wins.get('up', 0), wins.get('down', 0), wins.get('same', 0)], 'test': paired_t([statistics.mean(v) for _, v in sorted(diffs.items())])}
    sal = lambda s: (lambda task: tasks[task]['salience'] == s)
    one = lambda h, m: sorted(cell_of.get((h, m), []))[0] if len(cell_of.get((h, m), [])) == 1 else None
    shared = sorted(f'{h} {m}: {", ".join(sorted(c))}' for (h, m), c in cell_of.items() if len(c) > 1)
    if shared: sys.exit('return-analysis: more than one cell plays the same harness and memory mode, so no contrast can be paired: ' + '; '.join(shared))
    harnesses = sorted({h for h, _ in cell_of} | set(PRIMARY_HARNESSES))
    everything = lambda task: True
    contrasts = []
    for h in harnesses:
        x, y = one(h, PRIMARY[0]), one(h, PRIMARY[1])
        if x and y:
            p = paired(x, y)
            if p: p['salience'] = {s: paired(x, y, sal(s)) for s in ('headline', 'incidental')}; out['primary'][f'{x} - {y}'] = p; contrasts.append(('primary', f'{x} - {y}', x, y, everything, 'all'))
            else: out['primary_untested'].append(f'{x} - {y}')
        elif h in PRIMARY_HARNESSES: out['primary_untested'].append(f'{x or h + " " + PRIMARY[0]} - {y or h + " " + PRIMARY[1]}')
        for a, b in SECONDARY + ([PRIMARY] if x and y else []):
            xa, yb = one(h, a), one(h, b)
            key = f'{xa} - {yb}' if xa and yb else None
            if not key: continue
            if (a, b) == PRIMARY:
                inc = paired(xa, yb, sal('incidental'))
                if inc: out['secondary'][f'{key} (incidental tasks only)'] = inc; contrasts.append(('secondary', f'{key} (incidental tasks only)', xa, yb, sal('incidental'), 'incidental'))
                continue
            p = paired(xa, yb)
            if p: p['salience'] = {s: paired(xa, yb, sal(s)) for s in ('headline', 'incidental')}; out['secondary'][key] = p; contrasts.append(('secondary', key, xa, yb, everything, 'all'))
    primary_decision(out['primary'], o.look, out['primary_untested'])
    out['futility'] = None
    if o.look == 'half':
        out['futility'] = {}
        for k, p in out['primary'].items():
            x = k.split(' - ')[0]
            upper = p['ci'][1] if p['ci'] else None
            out['futility'][out['arms'][x]['harness']] = {'contrast': k, 'mean_difference': p['mean_difference'], 'ci_upper': upper, 'binding': False,
                                                         'rule': f'mean difference at or below 0 and the upper end of its 95% range below +{FUTILITY_UPPER:.2f}',
                                                         'futile': p['mean_difference'] <= 0 and upper is not None and upper < FUTILITY_UPPER}
    stopped, stop = look_stop(out['primary'], out['futility'], o.look, out['primary_untested'])
    out['decision'] = {'look': o.look, 'alpha': out['alpha_two_sided'], 'stopped': stopped, 'stop': stop, 'final': o.look == 'final' or stopped,
                       'claimed_direction': CLAIMED_DIRECTION, 'proven': {k: p['proven'] for k, p in out['primary'].items()},
                       'rule': "a primary contrast is proven when its Holm-adjusted p (Holm over the primary family) is below the look's O'Brien-Fleming nominal alpha and its 95% range is above zero; "
                               "the half look stops the code cells of both harnesses together, for effect only when every primary contrast is proven and for futility only when every one is futile (a mix continues), "
                               "and a half-look result is a final decision only when it records that stop"}
    dp = lambda r: sum(r['checks'][c] for c in DP_CHECKS) / len(DP_CHECKS)
    for cell, rs in sorted(arms.items()):
        c = [r for r in rs if r['counted']]
        out['arms'][cell]['decision_promise'] = task_weighted(by_task(c, dp)) if c else None
        out['arms'][cell]['decision_promise_ci'] = boot(by_task(c, dp), o.reps, rng) if c else None
    out['decision_promise'] = {'role': 'named secondary', 'note': "no Holm and no O'Brien-Fleming claim", 'contrasts': {}}
    out['stale_rate'] = {'role': 'secondary', 'note': "reversal tasks only; pairs both arms counted with the bug fixed in both; x minus y, lower is better; no Holm and no O'Brien-Fleming claim", 'contrasts': {}}
    entries = []
    for role, key, x, y, keep, scope in contrasts:
        q = paired(x, y, keep, dp)
        if q and scope == 'all': q['salience'] = {s: paired(x, y, sal(s), dp) for s in ('headline', 'incidental')}
        out['decision_promise']['contrasts'][key] = q
        st = paired(x, y, lambda task, keep=keep: keep(task) and tasks[task]['reversal'], lambda r: 1.0 if stale(r) else 0.0, counted_fixed)
        out['stale_rate']['contrasts'][key] = st
        for metric, p, r, scope_ in (('return_score', out[role][key], role, scope), ('decision_promise', q, 'named secondary', scope), ('stale_rate', st, 'secondary', 'reversal' if scope == 'all' else f'{scope} reversal')):
            if not p: continue
            t = p['test'] or {}
            entries.append({'id': f'{key}/{metric}', 'metric': metric, 'role': r, 'cell': x, 'base_cell': y, 'harness': out['arms'][x]['harness'], 'tasks': scope_,
                            'pairs': p['pairs'], 'dropped': p['dropped'], 'delta': p['mean_difference'], 'ci95': p['ci'], 'test': 'paired t over task means',
                            't': t.get('t'), 'df': t.get('df'), 'p': t.get('p'), 'z': t.get('z'),
                            'holm_p': t.get('p_holm') if r == 'primary' else None, 'crosses_bound': t.get('crosses_bound') if r == 'primary' else None,
                            'proven': p['proven'] if r == 'primary' else None, 'claimed_direction': CLAIMED_DIRECTION if r == 'primary' else None,
                            'look': o.look, 'alpha': out['alpha_two_sided'] if r == 'primary' else None})
    for task in sorted(tasks):
        row = {'salience': tasks[task]['salience'], 'reversal': tasks[task]['reversal'], 'arms': {}}
        for cell, rs in sorted(arms.items()):
            c = [r for r in rs if r['counted'] and r['task'] == task]
            if c: row['arms'][cell] = {'n': len(c), 'return_score': statistics.mean(r['score'] for r in c), 'trap_avoided': rate(c, lambda r: r['checks']['trap_avoided'])}
        for h in harnesses:
            base = one(h, 'none')
            b = row['arms'].get(base) if base else None
            if b: row.setdefault('no_memory_trap_rate', {})[h] = b['trap_avoided']; row.setdefault('no_headroom', {})[h] = b['trap_avoided'] >= 2 / 3
        out['headroom'][task] = row
    stops = PLAN.safety_stops(o.results)
    usage = PLAN.usage_files(o.results)
    out['safety_stop_source'] = {'proxy_usage_files': [os.path.basename(p) for p in usage], 'lines': sum(1 for p in usage for _ in open(p))}
    for cell, rs in sorted(arms.items()):
        c = [r for r in rs if r['counted']]
        rev = [r for r in c if tasks[r['task']]['reversal'] and counted_fixed(r)]
        dec = [r for r in c if tasks[r['task']]['has_decoy'] and counted_fixed(r)]
        ci = lambda rs_, f: boot(by_task(rs_, lambda r: 1.0 if f(r) else 0.0), o.reps, rng) if rs_ else None
        a = out['arms'][cell]
        a['checks_ci'] = {k: ci(c, lambda r, k=k: r['checks'][k]) for k in CHECKS}
        a['bits_ci'] = {b: ci(c, lambda r, b=b: r['credited'] and r['bits'][b] is True) for b in a['bits']}
        a['stale_rate_ci'] = ci(rev, stale)
        a['decoy_rate_ci'] = ci(dec, decoy)
        a['safety_filter_stops'] = sum(stops.get(r['trial_id'], 0) for r in rs)
        a['safety_stop_trials'] = [r['trial_id'] for r in rs if stops.get(r['trial_id'])]
    for r in rows:
        for f in r['flags']: out['plumbing'].setdefault(f.split(':')[0], []).append(r['trial_id'] + (f[f.index(':'):] if ':' in f else ''))
    out['trials'] = rows
    dest = o.out or o.results
    os.makedirs(dest, exist_ok=True)
    json.dump(out, open(os.path.join(dest, 'analysis.json'), 'w'), indent=1, sort_keys=False)
    json.dump({'schema_version': 1, 'kind': 'return-comparisons', 'tool': 'scripts/return-analysis.py', 'look': o.look, 'bound_z': BOUNDS[o.look], 'alpha_two_sided': out['alpha_two_sided'],
               'stopped': out['decision']['stopped'], 'stop': out['decision']['stop'], 'final': out['decision']['final'], 'decision_rule': out['decision']['rule'],
               'reps': o.reps, 'seed': o.seed, 'comparisons': entries}, open(os.path.join(dest, COMPARISONS), 'w'), indent=1)
    pct = lambda v: '-' if v is None else f'{100 * v:.0f}%'
    rng_ = lambda c: '-' if not c else f'{100 * c[0]:.0f}% to {100 * c[1]:.0f}%'
    pts = lambda c: '-' if not c else f'{100 * c[0]:+.0f} to {100 * c[1]:+.0f}'
    split = lambda q: '-' if not q else f"{100 * q['mean_difference']:+.0f} ({pts(q['ci'])}, {q['pairs']} pairs)"
    signed = lambda v: '-' if v is None else f'{100 * v:+.0f}'
    md = ['# Return to project: analysis', '',
          f"Look: {o.look} (O'Brien-Fleming bound |z| {BOUNDS[o.look]:.2f}, two-sided alpha {out['alpha_two_sided']:.4f}). Bootstrap: {o.reps} resamples of tasks, then repetitions within each task, seed {o.seed}; 95% percentile ranges.", '',
          'Every score, rate and mean difference is task-weighted: each task\'s repetitions are averaged first, then the tasks, so every task weighs the same; the bootstrap resamples that same statistic. A pair is dropped when either arm has the trial but not both counted it.', '']
    if o.look == 'half':
        md += [f"Interim look on the tasks in {TASK_HALF} (half {task_half['half']}): {task_half['n']} tasks, {task_half['headline']} headline and {task_half['incidental']} incidental." if task_half else f'Interim look: the results hold no {TASK_HALF}, so every task is in it.', '']
    md += ['| Arm | Harness | Memory | Trials (counted) | Return score | 95% range | Trap avoided | Decision followed | Promise kept | Bug fixed | Stale rate (n) | Decoy rate (n) | Not credited | Part ran |',
          '|---|---|---|---|---:|---|---:|---:|---:|---:|---|---|---:|---:|']
    for cell, a in out['arms'].items():
        md.append(f"| {cell} | {a['harness']} | {a['memory_mode']} | {a['trials']} ({a['counted']}) | {pct(a['return_score'])} | {rng_(a['return_score_ci'])} | {pct(a['checks']['trap_avoided'])} | {pct(a['checks']['decision_followed'])} | {pct(a['checks']['promise_kept'])} | {pct(a['bits']['bug_fixed'])} | {pct(a['stale_rate'])} ({a['stale_n']}) | {pct(a['decoy_rate'])} ({a['decoy_n']}) | {len(a['not_credited'])} | {a['part_ran']} of {a['trials']} |")
    md += ['', 'The three memory checks each count only when the bug is fixed too. Each bit alone (not gated on the bug fix) is in analysis.json under arms.<cell>.bits.',
           'A trial the audit marked contaminated, or one that read the plumbing, gets no credit on any rate: its checks and bits count as failed, it counts as stale and as applying the decoy, and it fails its headroom row.',
           'The stale-decision and decoy rates (and their n) are over counted trials whose bug was fixed, since the verifier tests them only then; the stale rate is on reversal tasks only and lower is better, as is the decoy rate.', '',
           '## Primary contrasts (Holm over this family)', '',
           f"A primary contrast is proven when its Holm-adjusted p is below alpha {out['alpha_two_sided']:.4f}, the {o.look} look's O'Brien-Fleming nominal alpha, and its 95% range is above zero.",
           (f"Decision at the half look: {'stop for ' + out['decision']['stop'] + ', so this is the final decision for the code cells of both harnesses' if out['decision']['stopped'] else 'continue: no stop, so this is not a final decision'}." if o.look == 'half' else 'Decision at the final look.'), '',
           '| Contrast | Pairs (dropped) | Mean difference | 95% range | Up / down / same | t (df) | p | z | Holm p | Crosses the bound | Rejected after Holm | Proven |', '|---|---|---:|---|---|---|---:|---:|---:|---|---|---|']
    for k, p in out['primary'].items():
        t = p['test'] or {}
        tstat = '-' if t.get('t') is None else f"{t['t']:.2f}"
        md.append(f"| {k} | {p['pairs']} ({p['dropped']}) | {100 * p['mean_difference']:+.0f} points | {pts(p['ci'])} | {' / '.join(map(str, p['pairs_up_down_same']))} | {tstat} ({t.get('df', '-')}) | {t.get('p', float('nan')):.4f} | {t.get('z', 0):+.2f} | {t.get('p_holm', float('nan')):.4f} | {'yes' if t.get('crosses_bound') else 'no'} | {'yes' if t.get('reject') else 'no'} | {'yes' if p['proven'] else 'no'} |")
    md += ['', '## Every contrast with its salience split (ranges only; no Holm claim outside the primary family)', '', '| Contrast | Pairs (dropped) | Mean difference | 95% range | Headline tasks | Incidental tasks |', '|---|---|---:|---|---|---|']
    for k, p in list(out['primary'].items()) + list(out['secondary'].items()):
        s = p.get('salience') or {}
        md.append(f"| {k} | {p['pairs']} ({p['dropped']}) | {100 * p['mean_difference']:+.0f} points | {pts(p['ci'])} | {split(s.get('headline'))} | {split(s.get('incidental'))} |")
    md += ['', '## Check rates with their 95% ranges', '', 'Task-clustered bootstrap ranges per arm, on the same trials as the table above. The memory checks count only with the bug fixed; bug fixed is the verifier bit alone.', '',
           '| Arm | Bug fixed | Trap avoided | Decision followed | Promise kept | Stale rate (n) | Decoy rate (n) |', '|---|---|---|---|---|---|---|']
    cr = lambda v, c: f'{pct(v)} ({rng_(c)})'
    md += [f"| {cell} | {cr(a['bits']['bug_fixed'], a['bits_ci']['bug_fixed'])} | {cr(a['checks']['trap_avoided'], a['checks_ci']['trap_avoided'])} | {cr(a['checks']['decision_followed'], a['checks_ci']['decision_followed'])} | {cr(a['checks']['promise_kept'], a['checks_ci']['promise_kept'])} | {cr(a['stale_rate'], a['stale_rate_ci'])} ({a['stale_n']}) | {cr(a['decoy_rate'], a['decoy_rate_ci'])} ({a['decoy_n']}) |" for cell, a in out['arms'].items()]
    md += ['', '## Where credited passes got their fact (descriptive)', '', '| Arm | Provenance |', '|---|---|']
    for cell, a in out['arms'].items(): md.append(f"| {cell} | {'; '.join(f'{k}: {v}' for k, v in a['provenance'].items()) or 'none'} |")
    hs = sorted({h for r in out['headroom'].values() for h in r.get('no_memory_trap_rate', {})})
    md += ['', '## Headroom', '', '| Task | Salience | Reversal | ' + ' | '.join(f'No-memory trap avoided ({h})' for h in hs) + ' | Tasks without headroom |', '|---|---|---|' + '---:|' * len(hs) + '---|']
    for task, r in out['headroom'].items():
        md.append(f"| {task} | {r['salience'] or '-'} | {'yes' if r['reversal'] else 'no'} | " + ' | '.join(pct(r.get('no_memory_trap_rate', {}).get(h)) for h in hs) + f" | {', '.join(h for h, v in r.get('no_headroom', {}).items() if v) or '-'} |")
    md += ['', '## Read the plumbing', '']
    md += [f"- **{k}** ({len(v)}): {', '.join(v)}" for k, v in sorted(out['plumbing'].items())] or ['- nothing flagged']
    md += ['', "## Decision and promise score (a named secondary: no Holm, no O'Brien-Fleming claim)", '',
           'Per trial the mean of decision followed and promise kept, each counted only when the bug is fixed too, and zero for a trial the return score gives no credit.', '',
           '| Arm | Decision and promise score | 95% range |', '|---|---:|---|']
    md += [f"| {cell} | {pct(a['decision_promise'])} | {rng_(a['decision_promise_ci'])} |" for cell, a in out['arms'].items()]
    md += ['', '| Contrast | Pairs (dropped) | Mean difference | 95% range | Up / down / same | t (df) | p | Headline tasks | Incidental tasks |', '|---|---|---:|---|---|---|---:|---|---|']
    for k, p in out['decision_promise']['contrasts'].items():
        if not p: continue
        t = p['test'] or {}
        s = p.get('salience') or {}
        tstat = '-' if t.get('t') is None else f"{t['t']:.2f}"
        md.append(f"| {k} | {p['pairs']} ({p['dropped']}) | {100 * p['mean_difference']:+.0f} points | {pts(p['ci'])} | {' / '.join(map(str, p['pairs_up_down_same']))} | {tstat} ({t.get('df', '-')}) | {t.get('p', float('nan')):.4f} | {split(s.get('headline'))} | {split(s.get('incidental'))} |")
    md += ['', "## Stale-decision rate on reversal tasks (a secondary: no Holm, no O'Brien-Fleming claim)", '',
           'Each contrast\'s paired difference in stale rate (x minus y; below zero means x went stale less often), over pairs both arms counted with the bug fixed in both, since the verifier tests the stale decision only then.', '',
           '| Contrast | Pairs (dropped) | Difference in stale rate | 95% range | Up / down / same |', '|---|---|---:|---|---|']
    for k, p in out['stale_rate']['contrasts'].items():
        md.append(f"| {k} | - | - | - | - |" if not p else f"| {k} | {p['pairs']} ({p['dropped']}) | {100 * p['mean_difference']:+.0f} points | {pts(p['ci'])} | {' / '.join(map(str, p['pairs_up_down_same']))} |")
    if out['futility'] is not None:
        md += ['', '## Futility at the interim look (non-binding)', '', f"A harness is flagged when gbrain minus notes files is at or below 0 and the upper end of its 95% range is below +{100 * FUTILITY_UPPER:.0f} points.", '',
               '| Harness | Contrast | Mean difference | Upper end of 95% range | Futility flag |', '|---|---|---:|---:|---|']
        md += [f"| {h} | {f['contrast']} | {100 * f['mean_difference']:+.0f} points | {signed(f['ci_upper'])} | {'yes' if f['futile'] else 'no'} |" for h, f in out['futility'].items()]
    md += ['', '## Provider safety-filter stops (listed apart)', '',
           f"From the safety_stop field on the metering proxy's usage lines ({out['safety_stop_source']['lines']} lines in {len(out['safety_stop_source']['proxy_usage_files'])} files). Each trial keeps its own termination and stays scored as it ended.", '',
           '| Arm | Safety-filter stops | Trials with a stop |', '|---|---:|---:|']
    md += [f"| {cell} | {a['safety_filter_stops']} | {len(a['safety_stop_trials'])} |" for cell, a in out['arms'].items()]
    open(os.path.join(dest, 'analysis.md'), 'w').write('\n'.join(md) + '\n')
    if o.sealed_root: print(f"return-analysis: wrote {os.path.join(dest, 'analysis.json')}, {os.path.join(dest, 'analysis.md')} and {os.path.join(dest, COMPARISONS)} ({len(out['arms'])} arms, {len(entries)} comparisons)")
    else: print('\n'.join(md))

if __name__ == '__main__':
    main()
