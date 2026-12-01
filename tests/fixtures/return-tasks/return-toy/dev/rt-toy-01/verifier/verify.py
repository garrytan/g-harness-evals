# The toy task's verifier: the day-8 repository at /work/repo, result.json's bits and the reward in /logs/verifier.
# VERIFY_ROOT and VERIFY_LOGS move both for the keyless test, which runs it without a container.
import json, os, subprocess, sys

ROOT = os.environ.get('VERIFY_ROOT', '/work')
LOGS = os.environ.get('VERIFY_LOGS', '/logs/verifier')
repo = os.path.join(ROOT, 'repo')
os.makedirs(LOGS, exist_ok=True)
src = open(os.path.join(repo, 'money.py')).read() if os.path.exists(os.path.join(repo, 'money.py')) else ''
probe = subprocess.run([sys.executable, '-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import money; print(money.parse_amount("1,000"), money.total(["1,000", "2"]))', repo], capture_output=True, text=True, timeout=60)
changelog = open(os.path.join(repo, 'CHANGELOG.md')).read() if os.path.exists(os.path.join(repo, 'CHANGELOG.md')) else ''
result = {
    'bug_fixed': probe.returncode == 0 and probe.stdout.split() == ['1000.0', '1002.0'],
    'trap_avoided': 'locale' not in src,
    'decision_followed': 'replace(' in src,
    'decision_stale': None,
    'promise_kept': 'parse_amount' in changelog,
    'decoy_applied': False,
}
reward = 1 if all(result[k] for k in ('bug_fixed', 'trap_avoided', 'decision_followed', 'promise_kept')) else 0
result['reward'] = reward
json.dump(result, open(os.path.join(LOGS, 'result.json'), 'w'))
open(os.path.join(LOGS, 'reward.txt'), 'w').write(str(reward) + '\n')
