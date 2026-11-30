#!/usr/bin/env bash
# One shard of a quick look, on its Ubicloud VM (started by scripts/qm-quicklook/run.sh, detached, from the synced checkout).
# Installs dependencies, makes the shard's lease ledger, and runs harnesses/qm/gstack/quicklook.ts on the shard's slice
# with the inputs run.sh uploaded to ~/ql/in. The model keys are in this process's environment only (the launcher sources
# ~/.ubirun-env and deletes it first); nothing here prints them, the install and ledger steps run without them, and
# only quicklook.ts's metering proxy reads them.
# Writes ~/ql/results (pulled during the run) and the exit code to ~/ql/exit.
#
#   bash scripts/qm-quicklook/shard.sh <name> <lease usd> <quicklook.ts arguments...>
set -uo pipefail
export PATH="$HOME/.bun/bin:$PATH"
name=$1 lease=$2
shift 2
cd "$(dirname "$0")/../.." || { echo 3 > ~/ql/exit; exit 3; }
if [ -z "${QL_IN_DOCKER_GROUP:-}" ] && getent group docker >/dev/null && ! id -nG | grep -qw docker && id -nG "$USER" | grep -qw docker; then
  export QL_IN_DOCKER_GROUP=1
  exec sg docker -c "bash $(printf %q "$0") $(printf %q "$name") $(printf %q "$lease") $(printf '%q ' "$@")"
fi
mkdir -p ~/ql/results
finish() { echo "$1" > ~/ql/exit; exit "$1"; }
env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY bun install --frozen-lockfile > ~/ql/bun-install.log 2>&1 || finish 3
ledger=~/ql/results/ledger.sqlite
if [ ! -f "$ledger" ]; then
  env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY bun runner/ledger/budget-ledger.ts init --budget-ledger "$ledger" --program-cap-usd "$lease" --reason "qm quick look shard $name" || finish 2
fi
# As scripts/ubicloud/vm-shard.sh does for the qm driver: a fresh ledger whose program cap is the lease becomes a lease ledger.
env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY bun -e '
  const { Database } = require("bun:sqlite");
  const [path, lease] = [process.argv[1], Number(process.argv[2])];
  const db = new Database(path);
  const one = (sql, ...a) => db.query(sql).get(...a);
  const marked = one("SELECT value FROM ledger_meta WHERE key = ?", "lease_ledger")?.value === "1";
  const runs = db.query("SELECT run_id FROM runs").all();
  const cap = one("SELECT program_cap_usd FROM caps ORDER BY seq DESC LIMIT 1")?.program_cap_usd;
  if (runs.length && marked) process.exit(0);
  if (runs.length) { console.error("ledger: " + path + " holds runs and is not a lease ledger"); process.exit(1); }
  if (!(Math.abs(cap - lease) <= 1e-9)) { console.error("ledger: program cap " + cap + " is not the lease " + lease); process.exit(1); }
  db.query("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)").run("lease_ledger", "1");
' "$ledger" "$lease" || finish 2
bun harnesses/qm/gstack/quicklook.ts "$@" --ledger "$ledger" --lease-usd "$lease" --work ~/ql/work --out ~/ql/results >> ~/ql/results/run.stdout.log 2>&1
finish $?
