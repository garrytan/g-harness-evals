# Reproduce and inspect: 2026-12-05-always-on-week-qm

The [report](report.md) stays as published; the data behind it and the commands that rebuild its tables are linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [always-on-week-qm-2026-12.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-always-on-week-qm-2026-12/always-on-week-qm-2026-12.manifest.json), sha256 `7149498a3748cc03982635ab732888f687b33da04c20de2b1d79a2fd6bc0c79c`. 9,013 files, 4.4 MB compressed in 1 part, covering the counted run (qm-native shard, 40 trials on yc-software/qm main@bb78521e) plus the 2-trial Stage-0 smoke, with controller logs, results, trial folders, harness state, metering-proxy usage logs, and QM PostgreSQL database dumps. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts carry the harness vendors' own system prompts, task text and simulated-world credentials, which are not ours to publish.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->

## Rebuild the analysis from the raw archive

After downloading and unpacking the private raw archive into `<raw>` (see [raw-archive.md](../../raw-archive.md)):

```bash
# 1. Merge the single counted shard and restore .sql.gz copies
# (raw.ts unpacks qm-db.sql.gz to qm-db.sql; frozen week-analysis.py and week-qm-misses.py read qm-db.sql.gz)
bun scripts/merge-shards.ts \
  --out /tmp/aow-qm-merged \
  --shard qm-native=<raw>/qm-native/results
find /tmp/aow-qm-merged/trials -name qm-db.sql -exec gzip -kf {} +

# 2. Run the frozen primary analysis (writes analysis.json and analysis.md)
python3 scripts/week-analysis.py \
  --results /tmp/aow-qm-merged \
  --reps 10000 \
  --seed 20261123

# 3. Run the paired comparison, R111 part-ran check, and PostgreSQL scope audit
# (reads both logs/qm-db.sql.gz and unpacked logs/qm-db.sql)
python3 scripts/week-qm-compare.py \
  --results /tmp/aow-qm-merged \
  --baseline docs/benchmarks/2026-11-22-always-on-week/results/analysis/analysis.json \
  --shard-vm <raw>/qm-native/results/shard.json \
  --expected-commit 9553d08469975e269d047b683d24699fa66627bf \
  --expected-version main@bb78521e \
  --reps 10000 \
  --seed 20261123 \
  --out /tmp/aow-qm-analysis

# 4. Run the legacy end-of-trial scope summary and clean-arm contamination audit
python3 scripts/week-qm-misses.py \
  --results /tmp/aow-qm-merged \
  --out /tmp/aow-qm-analysis/qm-misses.json
bun scripts/prompt-archaeology/clean-arm-audit.ts \
  /tmp/aow-qm-merged \
  --out /tmp/aow-qm-analysis/clean-arm-audit.json
```
