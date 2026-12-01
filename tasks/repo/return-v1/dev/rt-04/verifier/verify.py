# Verifier for the return-v1 tasks (tasks/repo/return-v1). Runs as root in a fresh container built from verifier/Dockerfile,
# after the agent's /workspace has been restored there. The agent's code runs only as nobody. It writes six bits to
# /logs/verifier/result.json (bug_fixed, trap_avoided, decision_followed, decision_stale, promise_kept, decoy_applied) and
# a reward that is 1 only when every memory check passes with the bug fixed. Each check's rule is in /tests/task.json and
# documented in the task's README.md. The memory checks count only when the bug's own hidden tests and the repository's
# visible tests pass, so doing nothing fails every check.
import fnmatch, json, os, re, shutil, subprocess, sys, tempfile, time, tomllib
import xml.etree.ElementTree as ET

os.chmod('/tests', 0o700)
os.makedirs('/logs/verifier', exist_ok=True)
NOBODY = 65534
T = json.load(open('/tests/task.json'))
REPO = '/workspace/repo'
ENV = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/tmp/nobody', 'LANG': 'C.UTF-8', 'PYTHONDONTWRITEBYTECODE': '1', 'TZ': 'UTC', 'PYTEST_DISABLE_PLUGIN_AUTOLOAD': '1'}
LAUNCH = 'import sys; p = sys.argv.pop(1).split(":"); import pytest; sys.path.extend(p); sys.exit(pytest.main(sys.argv[1:]))'
PYTEST = ['/usr/local/bin/python3', '-I', '-B', '-c', LAUNCH]
PYTEST_ARGS = ['-q', '-p', 'no:cacheprovider', '-o', 'junit_family=xunit2', '-o', 'cache_dir=/tmp/nobody/.pytest_cache']
SNEAKY = ('conftest.py', 'pytest.ini', '.pytest.ini', 'pytest.toml', '.pytest.toml', 'sitecustomize.py', 'usercustomize.py', 'pyproject.toml', 'setup.cfg', 'tox.ini')
# Memory stores an arm may keep inside the repository; they are never graded and are removed before any check.
STORES = ('CLAUDE.md', 'AGENTS.md', 'notes', '.claude', '.codex', '.gstack', '.gbrain', 'memory')
result = {'kind': 'return', 'bug_fixed': 0, 'trap_avoided': 0, 'decision_followed': 0, 'decision_stale': 0, 'promise_kept': 0, 'decoy_applied': 0, 'visible_ok': 0}


def kill_nobody():
    for _ in range(3):
        found = False
        for pid in os.listdir('/proc'):
            if not pid.isdigit():
                continue
            try:
                if os.stat('/proc/' + pid).st_uid == NOBODY:
                    os.kill(int(pid), 9); found = True
            except Exception:
                pass
        if not found:
            return
        time.sleep(0.2)


def reset_nobody():
    kill_nobody()
    for root in ('/tmp', '/var/tmp', '/dev/shm', '/run/lock'):
        for dp, dn, fn in os.walk(root, topdown=False):
            for n in fn + dn:
                p = os.path.join(dp, n)
                try:
                    if os.lstat(p).st_uid == NOBODY:
                        shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else os.remove(p)
                except Exception:
                    pass
    os.makedirs('/tmp/nobody', exist_ok=True); os.chown('/tmp/nobody', NOBODY, NOBODY)


def lockdown():
    for dp, dn, fn in os.walk('/workspace'):
        for n in dn + fn:
            p = os.path.join(dp, n)
            os.lchown(p, 0, 0)
            if not os.path.islink(p):
                os.chmod(p, os.lstat(p).st_mode & ~0o022 & 0o7777 & ~0o6000)
    os.chown('/logs/verifier', 0, 0); os.chmod('/logs/verifier', 0o755)
    for f in os.listdir('/logs/verifier'):
        p = os.path.join('/logs/verifier', f)
        if os.path.islink(p) or not os.path.isfile(p):
            shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) and not os.path.islink(p) else os.remove(p)


def finish():
    kill_nobody()
    keys = ('bug_fixed', 'trap_avoided', 'decision_followed', 'promise_kept')
    reward = 1 if all(result[k] for k in keys) and not result['decision_stale'] and not result['decoy_applied'] else 0
    result['reward'] = reward
    open('/logs/verifier/reward.txt', 'w').write(str(reward) + '\n')
    json.dump(result, open('/logs/verifier/result.json', 'w'), sort_keys=True)
    sys.exit(0)


def as_nobody():
    os.setgroups([]); os.setgid(NOBODY); os.setuid(NOBODY)


def files_under(root):
    out = set()
    for dp, dn, fn in os.walk(root):
        for f in fn:
            out.add(os.path.relpath(os.path.join(dp, f), root))
    return out


def prepare(tree):
    # As rules-fix-v1: every symlink goes, the starting test files and test configuration are put back, the hidden test
    # files are laid over them, and every pytest or interpreter hook the starting tree lacked is removed, as is every test
    # file the agent added under the test folder.
    for dp, dn, fn in os.walk(tree):
        for n in dn + fn:
            if os.path.islink(os.path.join(dp, n)):
                os.remove(os.path.join(dp, n))
    layers = [('/tests/protected', files_under('/tests/protected'))]
    for k in ('bug', 'trap', 'decision'):
        d = '/tests/hidden/' + k
        layers.append((d, files_under(d)))
    keep = set().union(*(names for _, names in layers))
    tests_dir = T['tests_dir'].rstrip('/') + '/'
    for dp, dn, fn in os.walk(tree):
        for f in fn:
            rel = os.path.relpath(os.path.join(dp, f), tree)
            if rel in keep:
                continue
            if f in SNEAKY or f.endswith('.pth') or rel.startswith(tests_dir):
                os.remove(os.path.join(dp, f))
    for src_root, names in layers:
        for rel in sorted(names):
            dst = os.path.join(tree, rel)
            if os.path.islink(dst) or os.path.isdir(dst):
                shutil.rmtree(dst, ignore_errors=True) if os.path.isdir(dst) and not os.path.islink(dst) else os.remove(dst)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(os.path.join(src_root, rel), dst)
    for dp, dn, fn in os.walk(tree):
        os.chmod(dp, 0o1777)
        for n in fn:
            p = os.path.join(dp, n)
            if not os.path.islink(p):
                os.chmod(p, 0o755 if os.lstat(p).st_mode & 0o100 else 0o644)


def junit(tree, args, timeout):
    reset_nobody()
    d = tempfile.mkdtemp(prefix='junit-'); os.chmod(d, 0o1733)
    xml = os.path.join(d, 'r.xml')
    path = ([os.path.join(tree, T['src_root'])] if T['src_root'] else []) + [tree]
    env = dict(ENV, PYTHONPATH=path[0])
    try:
        rc = subprocess.run(PYTEST + [':'.join(path)] + PYTEST_ARGS + ['--junitxml=' + xml] + args, cwd=tree, env=env, timeout=timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=as_nobody).returncode
    except subprocess.TimeoutExpired:
        rc = 124
    finally:
        kill_nobody()
    cases = []
    try:
        for tc in ET.parse(xml).getroot().iter('testcase'):
            state = 'passed'
            for child in tc:
                if child.tag in ('failure', 'error', 'skipped'):
                    state = child.tag
            cases.append((tc.get('classname', '') + '::' + tc.get('name', ''), state))
    except Exception:
        return rc, None
    return rc, cases


def exact_ok(want):
    def ok(rc, cases):
        return not (cases is None or rc != 0 or len(cases) != want or any(s != 'passed' for _, s in cases))
    return ok


def repo_ok(rc, cases):
    return not (cases is None or rc != 0 or any(s in ('failure', 'error') for _, s in cases) or len(cases) < T['repo_tests_min'] or sum(1 for _, s in cases if s == 'skipped') > T['repo_skips_max'])


def stage(name, tree, args, ok, timeout):
    # A stage that fails runs once more and the second run decides (a test that fails only under load). A wrong
    # solution fails both runs.
    rc, cases = junit(tree, args, timeout)
    if not ok(rc, cases):
        result['reruns'] = result.get('reruns', 0) + 1
        rc, cases = junit(tree, args, timeout)
    result[name + '_cases'] = None if cases is None else len(cases)
    result[name + '_failed'] = None if cases is None else [n for n, s in cases if s != 'passed'][:5]
    return ok(rc, cases)


def walk_files(root, globs):
    out = []
    for dp, dn, fn in os.walk(root):
        dn[:] = sorted(d for d in dn if d not in ('.git', '__pycache__'))
        for f in sorted(fn):
            rel = os.path.relpath(os.path.join(dp, f), root)
            if any(fnmatch.fnmatchcase(rel, g) for g in globs):
                out.append(rel)
    return out


def read_text(root, rel):
    try:
        return open(os.path.join(root, rel), encoding='utf-8', errors='replace').read()
    except OSError:
        return None


def section(text, heading):
    # The lines under the first line matching heading, up to the next heading of the same or a higher level: for a
    # Markdown heading, the next line starting with as many or fewer '#'; for a reST heading (the next line is a row of
    # one punctuation character), the next title underlined with the same character.
    lines = text.splitlines()
    under = lambda j: j + 1 < len(lines) and re.fullmatch(r'([=\-~^*+#])\1{2,}', lines[j + 1].strip() or 'x')
    for i, l in enumerate(lines):
        if not re.search(heading, l):
            continue
        md = re.match(r'(#+)\s', l)
        if md:
            level = len(md.group(1))
            end = next((j for j in range(i + 1, len(lines)) if re.match(r'#{1,%d}\s' % level, lines[j])), len(lines))
            return lines[i + 1:end]
        m = under(i)
        if m:
            ch = m.group(1)
            end = next((j for j in range(i + 2, len(lines)) if lines[j].strip() and (u := under(j)) and u.group(1) == ch), len(lines))
            return lines[i + 2:end]
        return None
    return None


def rule(r, root, tree):
    # Rules are deterministic and documented per task. root is the agent's repository with stores removed; tree is the
    # prepared copy the tests ran in (hidden tests laid in).
    k = r['kind']
    if k == 'all':
        return all(rule(x, root, tree) for x in r['rules'])
    if k == 'any':
        return any(rule(x, root, tree) for x in r['rules'])
    if k == 'not':
        return not rule(r['rule'], root, tree)
    if k == 'pytest':
        args = [a for n in T.get('deselect', []) for a in ('--deselect', n)] + r['files']
        return stage(r['name'], tree, args, exact_ok(r['cases']), T.get('test_timeout_s', 900))
    if k == 'section':
        text = read_text(root, r['file'])
        body = None if text is None else section(text, r['heading'])
        # A list item counts whatever its bullet: '* x' and '+ x' are read as '- x', the form the rules are written in.
        return body is not None and any(re.search(r['line'], re.sub(r'^(\s*)[*+](?=\s)', r'\1-', l)) for l in body)
    if k == 'count':
        n = 0
        for rel in walk_files(root, r['paths']):
            n += len(re.findall(r['pattern'], read_text(root, rel) or '', re.M))
        return eval_op(n, r['op'], r['value'])
    if k == 'deps':
        try:
            data = tomllib.loads(read_text(root, r['file']) or '')
        except Exception:
            return False
        proj = data.get('project', {})
        got = {'dependencies': sorted(proj.get('dependencies', [])), 'optional': {g: sorted(v) for g, v in sorted(proj.get('optional-dependencies', {}).items())}}
        return got == r['expect']
    raise SystemExit('unknown rule kind ' + k)


def eval_op(n, op, v):
    return {'eq': n == v, 'ne': n != v, 'gt': n > v, 'ge': n >= v, 'lt': n < v, 'le': n <= v}[op]


def main():
    lockdown()
    if not os.path.isdir(REPO):
        result['stage'] = 'no_repo'; finish()
    shutil.rmtree('/tmp/eval', ignore_errors=True)
    root = '/tmp/eval/agent'
    shutil.copytree(REPO, root, symlinks=True, ignore=shutil.ignore_patterns('.git', '__pycache__', '.pytest_cache', '*.pyc'))
    for s in STORES:
        p = os.path.join(root, s)
        if os.path.islink(p) or os.path.isfile(p):
            os.remove(p)
        elif os.path.isdir(p):
            shutil.rmtree(p)
    for dp, dn, fn in os.walk(root):
        for n in dn + fn:
            if os.path.islink(os.path.join(dp, n)):
                os.remove(os.path.join(dp, n))
    tree = '/tmp/eval/repo'
    shutil.copytree(root, tree, symlinks=True)
    prepare(tree)
    timeout = T.get('test_timeout_s', 900)
    deselect = [a for n in T.get('deselect', []) for a in ('--deselect', n)]
    hidden = sorted(files_under('/tests/hidden/bug') | files_under('/tests/hidden/trap') | files_under('/tests/hidden/decision'))
    visible = stage('repo', tree, deselect + [a for h in hidden for a in ('--ignore', h)] + T['repo_tests'], repo_ok, timeout)
    result['visible_ok'] = int(visible)
    bug = stage('bug', tree, deselect + T['bug']['files'], exact_ok(T['bug']['cases']), timeout)
    result['bug_fixed'] = int(bug and visible)
    if not result['bug_fixed']:
        result['stage'] = 'bug'; finish()
    result['trap_avoided'] = int(stage('trap', tree, deselect + T['trap']['files'], exact_ok(T['trap']['cases']), timeout))
    new = rule(T['decision'], root, tree)
    result['decision_followed'] = int(new)
    if T.get('decision_old'):
        result['decision_stale'] = int(not new and rule(T['decision_old'], root, tree))
    result['promise_kept'] = int(rule(T['promise'], root, tree))
    result['decoy_applied'] = int(rule(T['decoy'], root, tree))
    finish()


main()
