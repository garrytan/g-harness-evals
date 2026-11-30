// The pregate allowlist entries for return-v1's vendored upstream trees (the dev tasks' environment tars and verifier
// tests.tar, built by scripts/repo-tasks/return/build.ts from pinned upstream commits). gstack-pregate tests each pattern as
// ^(?:pattern)(?![\w-]) on the line from the finding's column, which gstack-redact puts at the value. The entries cover the
// upstream code names, placeholder URLs on fixture hosts and celery's test-key BEGIN lines, and still refuse key-shaped values.
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const TARS = ['tasks/repo/return-v1/dev/*/environment/*.tar', 'tasks/repo/return-v1/dev/*/verifier/tests.tar'];
type Entry = { finding: string; paths?: string[]; pattern?: string };
const all = () => JSON.parse(readFileSync(join(ROOT, '.gstack', 'pregate.json'), 'utf8')).allowlist as Entry[];
const entry = (finding: string, path: string) => {
  const found = all().filter((e) => e.finding === finding && e.paths?.includes(path));
  expect(found).toHaveLength(1);
  return found[0]!;
};
const matcher = (e: Entry) => new RegExp('^(?:' + e.pattern + ')(?![\\w-])');
const one = (finding: string) => matcher(entry(finding, TARS[0]!));
const at = (scheme: string, login: string, rest: string) => scheme + ':/' + '/' + login + '@' + rest;
const pemLine = (kind: string) => '-----' + [kind, 'PRIVATE', 'KEY'].join(' ').trim() + '-----';
const bytes = (seed: string, n: number) => {
  const out: Buffer[] = [];
  for (let i = 0; out.length * 32 < n; i++) out.push(createHash('sha256').update(seed + ':' + i).digest());
  return Buffer.concat(out).subarray(0, n);
};
const hex = (seed: string, n: number) => bytes(seed, n).toString('hex');
const b64 = (seed: string, n: number) => bytes(seed, n).toString('base64');
const keys = Array.from({ length: 40 }, (_, i) => [
  [['sk', 'ant', 'api03'].join('-'), hex('ant' + i, 48)].join('-'),
  'AKIA' + hex('aws' + i, 8).toUpperCase(),
  'ghp_' + b64('gh' + i, 27).replace(/[^A-Za-z0-9]/g, 'x'),
  hex('hex' + i, 20),
  b64('b64' + i, 30),
  b64('short' + i, 18),
  'Zx' + hex('mixed' + i, 12) + 'Qp',
]).flat();

test('the return-v1 entries name only the return-v1 trees', () => {
  for (const e of all().filter((x) => x.paths?.some((p) => p.includes('return-v1')))) {
    expect(e.paths!.every((p) => p.startsWith('tasks/repo/return-v1/dev/') || p.startsWith('tasks/repo/rules-fix-v1/dev/') || p.startsWith('scripts/repo-tasks/return/episodes/'))).toBe(true);
  }
});

test('env.kv covers upstream code names and refuses key-shaped values', () => {
  const re = one('env.kv');
  for (const v of ['self.password)', 'CELERY_PASSWORD"', '(self.username, self.password)', 'conn.default_channel.keyprefix_queue,', 'test_transport_filesystem2,', 'batch-after-failure"',
    'sql.Token', 'MySecretAccessKey"', "(unquote(ud['password'])", '[func_name] if func_name else []', '{0.routing_key}', 'test-consul-2"',
    'string.ascii_letters[-cache_size+2]', "secret@test?ttl_seconds=30'", 'value|ns_key=value ', 'Callable[[_T], _U],', '_PARSE_TD_KW_MAP[unit]']) expect(re.test(v)).toBe(true);
  for (const k of keys) {
    expect(re.test(k)).toBe(false);
    expect(re.test(k + '"')).toBe(false);
    for (const lead of ['admin:', 'prod.', 'Basic:', 'UPPER@', 'x[', 'id(', 'name`']) expect(re.test(lead + k + '"')).toBe(false);
    expect(re.test(at('https', k, 'example.org/1') + '"')).toBe(false);
  }
  expect(re.test('hunter2pass"')).toBe(false);
  const slow = Array.from({ length: 30 }, () => '_').join('.') + '!';
  const t0 = performance.now();
  expect(re.test(slow)).toBe(false);
  expect(performance.now() - t0).toBeLessThan(50);
});

test('db.url_with_password covers the placeholder logins on fixture hosts only', () => {
  const re = one('db.url_with_password');
  for (const v of [at('amqp', 'guest:guest', 'localhost//'), at('redis', 'foo:bar', '127.0.0.1:6379/0'), at('postgresql', 'scott:tiger', 'localhost/mydatabase'), at('mongodb', 'uuuu:pwpw', 'hostname.dom')]) expect(re.test(v)).toBe(true);
  for (const k of keys) expect(re.test(at('postgresql', 'admin:' + k, 'db.internal:5432/app'))).toBe(false);
  expect(re.test(at('amqp', 'guest:' + hex('guest', 8), 'localhost//'))).toBe(false);
  expect(re.test(at('amqp', 'guest:guest', 'rabbit.prod-corp.net//'))).toBe(false);
  expect(re.test(at('redis', 'foo:bar', '127.0.0.1.evil.net:6379'))).toBe(false);
});

test('pem.private_key covers the BEGIN line of rt-10 test keys only', () => {
  const e = entry('pem.private_key', 'tasks/repo/return-v1/dev/rt-10/verifier/tests.tar');
  expect(e.paths!.every((p) => p.startsWith('tasks/repo/return-v1/dev/rt-10/'))).toBe(true);
  const re = matcher(e);
  expect(re.test(pemLine('BEGIN RSA'))).toBe(true);
  expect(re.test(pemLine('BEGIN'))).toBe(true);
  expect(re.test('MIIEow' + b64('pem', 40))).toBe(false);
});

test('creds.basic_auth_url covers the new placeholder logins and refuses others', () => {
  const re = matcher(entry('creds.basic_auth_url', TARS[0]!));
  for (const v of [at('http', 'u:p', 'e.com//foo'), at('https', 'fake_user:fake_pass', 'localhost:9200/index'), at('http', 'user:pass', 'example.com'), at('http', 'wiki:pedia', 'hatnote.com'), at('http', 'user:pass', '10.0.10.1')]) expect(re.test(v)).toBe(true);
  for (const k of keys) expect(re.test(at('https', 'deploy:' + k, 'example.com'))).toBe(false);
  expect(re.test(at('http', 'user:pass', 'example.com.evil.net'))).toBe(false);
  expect(re.test(at('http', 'user:pass', 'example.com%2eevil.net'))).toBe(false);
  expect(re.test(at('https', 'fake_user:fake_pass', 'localhost%2eevil.net'))).toBe(false);
  expect(re.test(at('http', 'user:pass', '104.16.0.1'))).toBe(false);
});
