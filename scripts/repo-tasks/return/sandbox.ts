// Runs upstream code (git fetches, lock compiles, installs, tests) in a docker container, never on the host. The docker
// CLI itself gets an explicit allowlist of variables, and the container gets only the variables named in dockerArgs:
// no provider key, token or Capy drive reaches it. Fetch steps run with the network; everything after them runs with
// --network none.
import { spawnSync } from 'node:child_process';

/** The only variables the docker CLI process sees. */
export const DOCKER_ENV: Record<string, string> = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', LANG: 'C.UTF-8' };
/** The only variables a build container sees. */
export const CONTAINER_ENV: Record<string, string> = { HOME: '/tmp', LANG: 'C.UTF-8', TZ: 'UTC', PYTHONDONTWRITEBYTECODE: '1' };
/** Host paths that must never be mounted into a build container. */
export const FORBIDDEN_MOUNTS = [/\.capy\/drive/, /\/etc\/capy/, /\.ssh/, /\.config\/gh/, /\.docker/];

export interface RunOpts { image: string; cmd: string[]; network: boolean; mounts?: [string, string, 'ro' | 'rw'][]; user?: string; workdir?: string; timeoutS?: number }

/** The argument vector of docker run for one sandboxed step. Every -e names a CONTAINER_ENV entry with its value. */
export function dockerArgs(o: RunOpts): string[] {
  const args = ['run', '--rm', '--network', o.network ? 'bridge' : 'none', '--security-opt', 'no-new-privileges'];
  if (o.user) args.push('-u', o.user);
  for (const [k, v] of Object.entries(CONTAINER_ENV)) args.push('-e', k + '=' + v);
  for (const [host, inside, mode] of o.mounts ?? []) {
    if (FORBIDDEN_MOUNTS.some((re) => re.test(host))) throw new Error('refused to mount ' + host + ' into a build container');
    args.push('-v', host + ':' + inside + ':' + mode);
  }
  if (o.workdir) args.push('-w', o.workdir);
  return [...args, o.image, ...o.cmd];
}

export function run(o: RunOpts): { status: number; stdout: string; stderr: string } {
  const r = spawnSync('docker', dockerArgs(o), { env: DOCKER_ENV, timeout: (o.timeoutS ?? 1800) * 1000, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status ?? 124, stdout: r.stdout?.toString('utf8') ?? '', stderr: r.stderr?.toString('utf8') ?? '' };
}

/** docker build with the allowlisted CLI environment; build arguments are never passed. */
export function build(tag: string, context: string, dockerfile?: string, labels: string[] = []): void {
  const labelArgs = labels.flatMap((l) => ['--label', l]);
  const r = spawnSync('docker', ['build', '-q', ...labelArgs, '-t', tag, ...(dockerfile ? ['-f', dockerfile] : []), context], { env: DOCKER_ENV, timeout: 3600 * 1000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('docker build failed for ' + tag + ': ' + (r.stderr?.toString() ?? '').slice(-2000));
}

export const dockerAvailable = () => spawnSync('docker', ['info'], { env: DOCKER_ENV, stdio: 'ignore' }).status === 0;
