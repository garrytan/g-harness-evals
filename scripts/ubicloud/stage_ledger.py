"""The stage ledger for --workload qm-driver: every lease launched for one (run id, stage), whatever its dest.

<replicate-to>/stage-ledger.jsonl is append-only and lives in the run's replica folder, which outlives the controller
(CREW R16). Each line names the run id (the preregistration's run_id at the launch commit), the stage (the workload's
--stage), the shard's dest (its real path, so a relative or symlinked dest names the same shard) and the lease. fanout.sh appends one reservation per shard before its first launch, and
run-shard.sh appends one per launch, plus its own reservation first when no fan-out reserved one. The stage cap is the
preregistration's caps_usd entry for that stage, and it is checked against the sum of that (run id, stage)'s lines, so a
split dest or a one-off run-shard.sh relaunch counts against the same cap. A reservation and the launch that used it count
once, and a --resume line continues its shard's lease and adds nothing. A shard that never launched gets a released line
from fanout.sh at the end of its fan-out, and its reservation then counts nothing; a released line only lowers the sum, so
it is appended without the lock. A launch that ended before any record gets a settled line from run-shard.sh once its VM is
destroyed, and its reservation then counts only what the proxy metered under its lease (at most the lease); a later
--resume line for that dest reopens the lease, so it counts in full again, and launch refuses that --resume when the
reopened lease would pass the cap. A kept_vm line names a VM run-shard.sh kept at teardown (its results or its ledger did not
come back whole), with the reason and when its TTL ends; it counts nothing. Writers of reservations hold
<replicate-to>/.stage-ledger.lock. Each row goes in as one
append; a row that lands after a torn line (a write that never finished) first ends that line and adds a torn_before row, and
a reader leaves out, with a warning, a torn line that is last or is followed by a torn_before row.

fanout.sh imports it; run-shard.sh runs it:
  stage_ledger.py launch <repo root> <commit> <prereg> <replicate-to> <dest> <lease> <resume 0|1> <reservation or ""> [workload args]
      checks before any VM call and prints the reservation the launch carries (nothing for a --resume, which is refused
      only when it reopens a settled lease past the cap)
  stage_ledger.py record <repo root> <commit> <prereg> <replicate-to> <dest> <lease> <resume 0|1> <reservation or ""> <launched_at> <vm> [workload args]
  stage_ledger.py settle <replicate-to> <dest> <reservation> <settled usd> <reason>
      appends the settled line for that dest's reservation, under the run id and stage of its own lines
  stage_ledger.py kept <replicate-to> <dest> <vm> <reason> <ttl end or "">
      appends the kept_vm line for a VM teardown kept, under the run id and stage of that dest's latest line
"""
import fcntl, json, os, subprocess, sys, time

LEDGER, LOCK, TORN = 'stage-ledger.jsonl', '.stage-ledger.lock', 'torn_before'


def num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0


def prereg(root, commit, path, who):
    """The preregistration at the commit, or a scratch file when the path is not in the repository there."""
    r = subprocess.run(['git', '-C', root, 'show', commit + ':' + path], capture_output=True, text=True)
    try:
        if r.returncode == 0: return json.loads(r.stdout)
        if os.path.isfile(path): return json.load(open(path))
    except ValueError:
        sys.exit('%s: the preregistration %s is not readable JSON, so the stage cap cannot be read' % (who, path))
    sys.exit('%s: %s is neither a path in the repository at %s nor a readable file, so the stage cap cannot be read' % (who, path, commit))


def stage_of(args):
    """The value after --stage in a workload's arguments, or None."""
    return args[args.index('--stage') + 1] if '--stage' in args[:-1] else None


def stage_cap(design, stage, path, who):
    cap = (design.get('caps_usd') or {}).get(stage)
    if not num(cap): sys.exit('%s: the preregistration %s has no caps_usd entry for --stage %s, so there is no stage cap to check' % (who, path, stage))
    return cap


def lock(rep, who, when):
    f = open(os.path.join(rep, LOCK), 'a')
    wait = float(os.environ.get('UBI_STAGE_LOCK_SECONDS') or 300)
    t0 = time.time()
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f
        except BlockingIOError:
            if time.time() - t0 >= wait: sys.exit('%s: refused %s: another launch holds the stage ledger lock %s after %gs' % (who, when, os.path.join(rep, LOCK), wait))
            time.sleep(0.5)


def units(rep, run_id, stage, who, when, reopen=None, launched=None):
    """{shard dest: {reservation: lease}} for the run id and stage, in ledger order; --resume lines add nothing, a
    reservation fanout.sh released (its shard never launched) is dropped, and a settled one counts its settled dollars
    until a later --resume line for its dest reopens it. reopen names a dest whose --resume is about to be written, so its
    latest reservation counts in full as that line will make it. launched, a dict the caller passes, is filled with
    {dest: the reservation of its last launch}: the one a --resume continues, which a later reservation that never
    launched is not."""
    p = os.path.join(rep, LEDGER)
    out, released, settled, last = {}, set(), {}, {}
    if not os.path.isfile(p): return out
    text = open(p).read()
    lines = text.split('\n')
    for i, line in enumerate(lines, 1):
        if not line.strip(): continue
        try:
            e = json.loads(line)
            if e.get(TORN) is True or e.get('kept_vm'): continue
            lease = float(e['lease_usd'])
        except (ValueError, TypeError, KeyError, AttributeError):
            later = [l for l in lines[i:] if l.strip()]
            if (i == len(lines) and not text.endswith('\n')) or (later and torn_mark(later[0])):
                print('%s: WARNING: %s line %d is unreadable and was cut short (a write that never finished, which no launch used: its writer prints the reservation only after the line is written), so it is left out' % (who, p, i), file=sys.stderr)
                continue
            sys.exit('%s: refused %s: %s line %d is unreadable, so its lease cannot be counted against the stage cap' % (who, when, p, i))
        if e.get('run_id') != run_id or e.get('stage') != stage: continue
        dest = e.get('dest') or '?'
        if e.get('resume'):
            k = last.get(dest)
            settled.pop((dest, k), None)
            if e.get('launched_at') and k is not None and k in out.get(dest, {}): out[dest][k] = max(out[dest][k], lease)
            continue
        k = e.get('reservation') or 'line %d' % i
        if e.get('released'): released.add((dest, k)); continue
        if e.get('settled'):
            if isinstance(e.get('settled_usd'), (int, float)) and not isinstance(e.get('settled_usd'), bool) and e['settled_usd'] >= 0: settled[(dest, k)] = float(e['settled_usd'])
            continue
        d = out.setdefault(dest, {})
        d[k] = max(d.get(k, 0.0), lease)
        if e.get('launched_at'): last[dest] = k
    if reopen:
        settled.pop((reopen, last.get(reopen)), None)
    if launched is not None: launched.update(last)
    for d, k in released: out.get(d, {}).pop(k, None)
    for (d, k), usd in settled.items():
        if k in out.get(d, {}): out[d][k] = min(out[d][k], usd)
    return out


def reservations(rep):
    """{reservation: its reserving row} from the ledger, so a release names the run id, stage and dest the reservation was
    made for, whatever the manifest says by then. An unreadable ledger raises OSError, so nothing is released from it; an
    unreadable line is skipped."""
    out = {}
    for line in open(os.path.join(rep, LEDGER)).read().split('\n'):
        try: e = json.loads(line)
        except ValueError: continue
        if isinstance(e, dict) and e.get('reservation') and e.get('reserved_at') and not e.get('released'): out.setdefault(e['reservation'], e)
    return out


def torn_mark(line):
    try: return json.loads(line).get(TORN) is True
    except (ValueError, AttributeError): return False


def append(rep, row):
    """One row in a single append. After a torn last line (no newline) the write first ends that line and adds a torn_before
    row, so the row never lands on the end of the fragment and readers know the fragment was a write that never finished."""
    p = os.path.join(rep, LEDGER)
    fd = os.open(p, os.O_RDWR | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        size = os.fstat(fd).st_size
        torn = size > 0 and os.pread(fd, 1, size - 1) != b'\n'
        if torn: print('stage ledger: WARNING: %s ends in a line that was cut short; ending it and marking it before this row' % p, file=sys.stderr)
        data = (('\n' + json.dumps({TORN: True}) + '\n' if torn else '') + json.dumps(row) + '\n').encode()
        wrote = os.write(fd, data)
        if wrote != len(data): raise OSError('only %d of %d bytes of the row reached %s (a short write, as on a full disk), so it is not counted as written; the next row ends and marks the cut line' % (wrote, len(data), p))
    finally:
        os.close(fd)


def over(who, when, run_id, stage, rep, total, u, cap):
    """Exit 2 with the refusal when total plus every earlier lease of the stage passes its cap."""
    spent = sum(sum(d.values()) for d in u.values())
    if total + spent <= cap + 1e-9: return
    prior = ' plus $%g launched earlier (%s)' % (spent, ', '.join(k for k, d in u.items() if d)) if spent else ''
    sys.exit('%s: refused %s: the leases sum to $%g%s for run %s stage %s in %s, above the preregistered stage cap of $%g (caps_usd.%s)' % (who, when, total, prior, run_id, stage, os.path.join(rep, LEDGER), cap, stage))


def settle(rep, dest, rid, usd, reason):
    """The settled line for dest's reservation rid, under the run id and stage of that reservation's own lines; nothing is
    written when the ledger has no line for it."""
    dest = os.path.realpath(dest)
    mine = []
    for line in open(os.path.join(rep, LEDGER)).read().split('\n'):
        try: e = json.loads(line)
        except ValueError: continue
        if isinstance(e, dict) and e.get('reservation') == rid and e.get('dest') == dest and not e.get('released') and not e.get('settled'): mine.append(e)
    if not mine: sys.exit('stage ledger: %s has no line for reservation %s of %s, so it is not settled there' % (os.path.join(rep, LEDGER), rid, dest))
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    append(rep, {'run_id': mine[0].get('run_id'), 'stage': mine[0].get('stage'), 'dest': dest, 'lease_usd': mine[0].get('lease_usd'), 'resume': False, 'reservation': rid,
                 'settled': True, 'settled_usd': float(usd), 'settled_at': stamp, 'reason': reason, 'by': 'run-shard.sh'})


def kept(rep, dest, vm, reason, ttl):
    """The kept_vm line for a VM teardown kept, so the stage ledger names it until an --attach destroys it."""
    dest, run_id, stage = os.path.realpath(dest), None, None
    p = os.path.join(rep, LEDGER)
    for line in open(p).read().split('\n') if os.path.isfile(p) else []:
        try: e = json.loads(line)
        except ValueError: continue
        if isinstance(e, dict) and e.get('dest') == dest and e.get('run_id'): run_id, stage = e['run_id'], e.get('stage')
    append(rep, {'run_id': run_id, 'stage': stage, 'dest': dest, 'kept_vm': vm, 'kept_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                 'reason': reason, 'ttl_ends_at': ttl or None, 'by': 'run-shard.sh'})


def main(argv):
    if argv[:1] == ['settle']:
        settle(*argv[1:6])
        return
    if argv[:1] == ['kept']:
        kept(*argv[1:6])
        return
    who, when = 'run-shard (ubicloud)', 'before any VM call'
    mode, root, commit, path, rep, dest, lease, resume, rid = argv[:9]
    dest, rest = os.path.realpath(dest), argv[9:]
    launched_at = vm = None
    if mode == 'record': launched_at, vm, rest = rest[0], rest[1], rest[2:]
    design = prereg(root, commit, path, who)
    stage = stage_of(rest)
    if stage is None: sys.exit('%s: a qm-driver shard needs --stage among its workload arguments (after --), so its stage cap can be checked' % who)
    cap, run_id, lease, resume = stage_cap(design, stage, path, who), design['run_id'], float(lease), resume == '1'
    row = {'run_id': run_id, 'stage': stage, 'dest': dest, 'lease_usd': lease, 'resume': resume}
    if mode == 'record':
        append(rep, dict(row, launched_at=launched_at, vm=vm, by='run-shard.sh', **({'reservation': rid} if rid else {})))
        return
    held = lock(rep, who, when)
    u = units(rep, run_id, stage, who, when)
    if resume:
        last = {}
        u_reopen = units(rep, run_id, stage, who, when, reopen=dest, launched=last)
        dest_units = u_reopen.get(dest, {})
        if last.get(dest) in dest_units:
            prior = dest_units[last[dest]]
            if lease > prior + 1e-9:
                sys.exit('%s: refused %s: qm-driver --resume cannot raise the lease of %s from $%g to $%g (s1e-probe.ts does not support growing a lease on --resume)' % (who, when, dest, prior, lease))
            if lease < prior - 1e-9:
                sys.exit('%s: refused %s: qm-driver --resume cannot shrink the lease of %s from $%g to $%g' % (who, when, dest, prior, lease))
        added = sum(dest_units.values()) - sum(u.get(dest, {}).values())
        if added > 1e-9:
            over(who, when + ' (this --resume reopens a settled lease of %s)' % dest, run_id, stage, rep, added, u, cap)
            append(rep, dict(row, reopened_at=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), by='run-shard.sh'))
        return
    if rid:
        if u.get(dest, {}).get(rid, 0.0) + 1e-9 < lease:
            sys.exit('%s: refused %s: UBI_LEASE_RESERVATION %s is not a reservation of $%g or more for %s in %s (run %s stage %s)' % (who, when, rid, lease, dest, os.path.join(rep, LEDGER), run_id, stage))
        print(rid)
        return
    over(who, when, run_id, stage, rep, lease, u, cap)
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    rid = '%s-%d-%s' % (stamp, os.getpid(), os.path.basename(dest))
    append(rep, dict(row, reservation=rid, reserved_at=stamp, by='run-shard.sh'))
    held.close()
    print(rid)


if __name__ == '__main__':
    main(sys.argv[1:])
