# /// script
# dependencies = ["pyarrow"]
# ///
"""Lists every repository in the SWE-bench family of benchmarks, for review-proven-bugs' repository exclusion.

    uv run scripts/review-proven-bugs/swe-family.py > scripts/review-proven-bugs/excluded-repos.json

Reads each dataset's public files from Hugging Face (no key) and prints owner/repo names, lowercased, per source.
"""
import csv, io, json, re, sys, urllib.request
import pyarrow.parquet as pq

HF = "https://huggingface.co"
PARQUET = {
    "SWE-bench": "princeton-nlp/SWE-bench",
    "SWE-bench Lite": "princeton-nlp/SWE-bench_Lite",
    "SWE-bench Verified": "princeton-nlp/SWE-bench_Verified",
    "SWE-bench Multimodal": "SWE-bench/SWE-bench_Multimodal",
    "SWE-Gym": "SWE-Gym/SWE-Gym",
    "SWE-smith": "SWE-bench/SWE-smith",
}


def get(url):
    with urllib.request.urlopen(url, timeout=600) as r:
        return r.read()


def tree(ds):
    return json.loads(get(f"{HF}/api/datasets/{ds}/tree/main?recursive=true"))


def norm(name):
    name = name.strip().lower()
    m = re.match(r"^(?:swesmith/)?([\w.-]+)__([\w.-]+?)(?:\.[0-9a-f]{7,40})?$", name)
    return f"{m.group(1)}/{m.group(2)}" if m and "/" not in name.replace("swesmith/", "", 1) else name


out = {}
for label, ds in PARQUET.items():
    repos = set()
    for f in tree(ds):
        if f["type"] == "file" and f["path"].endswith(".parquet"):
            t = pq.read_table(io.BytesIO(get(f"{HF}/datasets/{ds}/resolve/main/{f['path']}")), columns=["repo"])
            repos.update(norm(r) for r in t.column("repo").to_pylist())
    out[label] = {"dataset": ds, "repos": sorted(repos)}
    print(label, len(repos), file=sys.stderr)

ms = "ByteDance-Seed/Multi-SWE-bench"
out["Multi-SWE-bench"] = {"dataset": ms, "repos": sorted({norm(f["path"].split("/")[-1].removesuffix("_dataset.jsonl")) for f in tree(ms) if f["path"].endswith("_dataset.jsonl")})}
pb = "AmazonScience/SWE-PolyBench"
csv.field_size_limit(1 << 30)
rows = csv.DictReader(io.StringIO(get(f"{HF}/datasets/{pb}/resolve/main/test.csv").decode("utf-8")))
out["SWE-PolyBench"] = {"dataset": pb, "repos": sorted({r["repo"].strip().lower() for r in rows})}
for k in ("Multi-SWE-bench", "SWE-PolyBench"):
    print(k, len(out[k]["repos"]), file=sys.stderr)
json.dump(out, sys.stdout, indent=1)
print()
