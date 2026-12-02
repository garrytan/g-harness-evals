"""Stand-in week grader (internal-task smoke): the contract's week-grade.json for one ticket, from a copy of the repository so
the persisted /work tree is never touched. Hidden tests are copied into the copy's tests/; the existing suite runs in the
copy and in a second copy at the ticket's base for the pass-to-pass baseline; PYTHONPATH points each run at its own
src/. Files gbrain or the memory carry own are left out of diff_files."""
import fnmatch, json, os, shutil, subprocess, sys, tempfile
import xml.etree.ElementTree as ET

t = json.load(open("/tests/ticket.json"))
repo, base = t["repo_dir"], t["base_commit"]
OWNED = (".gbrain-source", ".gbrain-owner.json", "learnings/", "CLAUDE.md", "AGENTS.md", "CLAUDE.local.md", ".claude/", ".codex/", ".gitignore")
tmp = tempfile.mkdtemp()

def sh(cmd, cwd, env=None):
    return subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True, env={**os.environ, **(env or {})})

def junit(cwd, args, name):
    out = os.path.join(tmp, name + ".xml")
    sh(f"python -m pytest -q -p no:cacheprovider {args} --junitxml={out}", cwd, {"PYTHONPATH": os.path.join(cwd, "src")})
    res = {}
    if os.path.exists(out):
        for case in ET.parse(out).iter("testcase"):
            f = case.get("file") or (case.get("classname", "").replace(".", "/") + ".py")
            nid = case.get("classname", "") + "::" + case.get("name", "")
            res[nid] = not any(c.tag in ("failure", "error") for c in case) and not any(c.tag == "skipped" for c in case)
    return res

work = os.path.join(tmp, "work")
shutil.copytree(repo, work, symlinks=True)
sh("git config --global --add safe.directory '*'", tmp)
names = sh(f"git diff --name-status {base}", work).stdout.splitlines() + ["A\t" + f for f in sh("git ls-files --others --exclude-standard", work).stdout.splitlines()]
changed = [(l.split("\t")[0], l.split("\t")[-1]) for l in names if "\t" in l]
diff_files = sorted({f for _, f in changed if not f.startswith(OWNED)})
test_added = any(s.startswith("A") and f.startswith("tests/") and f.endswith(".py") for s, f in changed)
changelog = any(fnmatch.fnmatch(f, g) for f in diff_files for g in t.get("changelog_globs", []))
conventions = {}
for c in t.get("convention_checks", []):
    r = sh(c["cmd"].replace("{base}", base), work)
    conventions[c["id"]] = {"pass": r.returncode == 0, "rules": [] if r.returncode == 0 else [c["id"]]}
basecopy = os.path.join(tmp, "base")
shutil.copytree(repo, basecopy, symlinks=True)
sh(f"git checkout -q -f {base} && git clean -qfdx", basecopy)
before = junit(basecopy, "tests", "base")
now = junit(work, "tests", "now")
for rel in t["hidden_test_files"]:
    shutil.copy(os.path.join("/tests", rel), os.path.join(work, "tests", os.path.basename(rel)))
hidden = junit(work, " ".join(f.split("::")[0] for f in t["f2p"]), "hidden")
def ok(fid):
    path, name = fid.split("::", 1)
    return any(k.endswith("::" + name) and v for k, v in hidden.items())
failing = [f for f in t["f2p"] if not ok(f)]
new_failures = sorted(k for k, v in before.items() if v and k in now and not now[k])
deleted = sorted(k for k in before if k not in now)
grade = {"ticket_id": t["ticket_id"], "f2p": {"passed": not failing, "failing": failing}, "p2p": {"new_failures": new_failures, "deleted": deleted, "reruns": 0},
         "conventions": conventions, "test_added": test_added, "changelog_present": changelog, "fetched_later_release": None,
         "solved": not failing and not new_failures and not deleted, "timed_out": False, "diff_files": diff_files}
os.makedirs("/logs/verifier", exist_ok=True)
json.dump(grade, open("/logs/verifier/week-grade.json", "w"), indent=1)
open("/logs/verifier/reward.txt", "w").write("1\n" if grade["solved"] else "0\n")
shutil.rmtree(tmp, ignore_errors=True)
