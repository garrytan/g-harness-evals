#!/usr/bin/env python3
"""Ticket text and background history folders for the week-eng windows.

Two subcommands, both reading GitHub through batched GraphQL calls made with
"gh api graphql" (one call at least every MIN_INTERVAL_S seconds, every call logged to
<cache>/api_calls.log, and a hard cap of --max-calls for the run, default 400):

  ticket-text  For every candidate ticket of the named windows: the issue the fix
               closes, as it stood when the team's fix began (the PR's first commit,
               or the commit itself for a direct commit): title and body rolled back
               through the edit history to that moment, and only the comments made
               before it. Written to <cache>/text/<window>/<ticket id>.md; the
               committed tasks/week-eng/<window>/ticket-text.json keeps only the
               sha256 and counts. Also records the PRs linked to each issue, which the
               history folder leaves out.
  history      For every window: the issues and pull requests created in the 60 days
               before the window's first merge, as they stood at that moment (titles
               and bodies rolled back through their rename/edit history, later
               comments dropped), minus the window's own ticket issues and their
               linked PRs. Every file is
               grepped for each candidate fix's PR number, merge sha and added
               source lines; a hit is redacted and counted. Email addresses are
               scrubbed. Written to <cache>/history/<window>/; the committed
               tasks/week-eng/<window>/history-digest.json holds only file digests,
               counts and the redaction tally.

The text never enters the public repository: contributors' words are not covered by
the code licence, and the ticket text is the agent's prompt.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
TASKS = HERE.parent.parent / "tasks" / "week-eng"
DEFAULT_CACHE = Path(os.environ.get("WEEK_ENG_CACHE", str(Path.home() / ".capy/work/week-eng/cache")))
MIN_INTERVAL_S = 2.0
HISTORY_DAYS = 60
TEXT_BATCH = 8
EDIT_BATCH = 40
RENAME_BATCH = 100
PAGE = 50
FIX_LINE_MIN_CHARS = 25
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


class GraphQL:
    def __init__(self, cache, max_calls):
        self.log = Path(cache) / "api_calls.log"
        self.max_calls = max_calls
        self.calls = 0
        self.last = 0.0

    def __call__(self, query, purpose):
        if self.calls >= self.max_calls:
            raise SystemExit(f"API budget of {self.max_calls} calls used up")
        wait = self.last + MIN_INTERVAL_S - time.time()
        if wait > 0:
            time.sleep(wait)
        self.last = time.time()
        p = subprocess.run(["gh", "api", "graphql", "-f", f"query={query}"], capture_output=True, text=True,
                           env={**os.environ, "GH_PAGER": ""})
        self.calls += 1
        with self.log.open("a") as f:
            f.write(f"{dt.datetime.now(dt.timezone.utc).isoformat()} graphql {purpose} rc={p.returncode}\n")
        try:
            data = json.loads(p.stdout or "{}")
        except json.JSONDecodeError:
            data = {}
        if not data.get("data"):
            raise RuntimeError(f"GraphQL call failed ({purpose}): {(p.stderr or p.stdout)[:300]}")
        return data["data"]


def parse_ts(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


def as_of(current, created_at, edits, moment):
    """The text as it stood at moment, from the current text and its UserContentEdit list."""
    edits = sorted((e for e in edits if e.get("editedAt")), key=lambda e: e["editedAt"])
    if not edits or parse_ts(edits[-1]["editedAt"]) <= moment:
        return current, 0
    before = [e for e in edits if parse_ts(e["editedAt"]) <= moment and e.get("diff") is not None]
    rolled = sum(1 for e in edits if parse_ts(e["editedAt"]) > moment)
    if before:
        return before[-1]["diff"], rolled
    first = edits[0]
    return (first.get("diff") if first.get("diff") is not None else ""), rolled


def title_as_of(current, renames, moment):
    """The title as it stood at moment, from the current title and its RenamedTitleEvent list."""
    after = sorted(
        (e for e in renames if e and e.get("createdAt") and parse_ts(e["createdAt"]) > moment),
        key=lambda e: parse_ts(e["createdAt"]),
    )
    if not after:
        return current, 0
    prev = after[0].get("previousTitle")
    return (prev if prev is not None else current), len(after)


def scrub(text):
    return EMAIL.sub("[email removed]", text or "")


def render(title, body, comments):
    out = [f"# {title}", "", body.strip(), ""]
    if comments:
        out += ["## Comments", ""]
        for c in comments:
            out += [f"### {c['author']} ({c['at'][:10]})", "", c["body"].strip(), ""]
    return scrub("\n".join(out)).rstrip() + "\n"


EDITS = "userContentEdits(first: 50) { nodes { editedAt diff } }"
RENAMES = ("timelineItems(first: 100, itemTypes: [RENAMED_TITLE_EVENT]) "
           "{ pageInfo { hasNextPage endCursor } nodes { ... on RenamedTitleEvent { createdAt previousTitle } } }")


def paginate_renames(gq, more, renames, purpose):
    """Fetch additional RenamedTitleEvent pages for nodes with >100 title renames."""
    while more:
        batch, more = more[:RENAME_BATCH], more[RENAME_BATCH:]
        parts = []
        for idx, (nid, cur) in enumerate(batch):
            frag = (f"timelineItems(first: 100, after: {json.dumps(cur)}, itemTypes: [RENAMED_TITLE_EVENT]) "
                    "{ pageInfo { hasNextPage endCursor } nodes { ... on RenamedTitleEvent { createdAt previousTitle } } }")
            parts.append(f"n{idx}: node(id: {json.dumps(nid)}) {{ ... on Issue {{ {frag} }} ... on PullRequest {{ {frag} }} }}")
        data = gq("query { " + " ".join(parts) + " }", f"{purpose}-page")
        for idx, (nid, _) in enumerate(batch):
            ti = (data.get(f"n{idx}") or {}).get("timelineItems") or {}
            renames.setdefault(nid, []).extend(e for e in (ti.get("nodes") or []) if e and e.get("createdAt"))
            pi = ti.get("pageInfo") or {}
            if pi.get("hasNextPage") and pi.get("endCursor"):
                more.append((nid, pi["endCursor"]))


def fetch_renames_by_ids(gq, node_ids, purpose):
    """Fetch RenamedTitleEvent timeline items by node id in batches."""
    renames, more = {}, []
    for i in range(0, len(node_ids), RENAME_BATCH):
        ids = json.dumps(node_ids[i:i + RENAME_BATCH])
        data = gq(
            f"query {{ nodes(ids: {ids}) {{ id ... on Issue {{ {RENAMES} }} ... on PullRequest {{ {RENAMES} }} }} }}",
            purpose,
        )
        for n in data["nodes"]:
            if not n or not n.get("id"):
                continue
            ti = n.get("timelineItems") or {}
            renames[n["id"]] = [e for e in (ti.get("nodes") or []) if e and e.get("createdAt")]
            pi = ti.get("pageInfo") or {}
            if pi.get("hasNextPage") and pi.get("endCursor"):
                more.append((n["id"], pi["endCursor"]))
    paginate_renames(gq, more, renames, purpose)
    return renames


def ticket_text(args, gq):
    for window in args.windows.split(","):
        manifest = json.loads((TASKS / window / "window.json").read_text())
        owner, name = manifest["repo"].split("/")
        cands = manifest["candidates"]
        out_dir = Path(args.cache) / "text" / window
        out_dir.mkdir(parents=True, exist_ok=True)
        index_path = TASKS / window / "ticket-text.json"
        index = json.loads(index_path.read_text()) if index_path.exists() else {}
        todo = [c for c in cands if c["merge_commit"] not in index or not (out_dir / f"{c['ticket_id']}.md").exists()]
        for i in range(0, len(todo), TEXT_BATCH):
            batch = todo[i:i + TEXT_BATCH]
            parts = []
            for c in batch:
                parts.append(f"""i{c['k']}: issue(number: {c['issue']}) {{ id title body createdAt {EDITS}
                  titleRenames: {RENAMES}
                  comments(first: 100) {{ nodes {{ createdAt author {{ login }} body {EDITS} }} }}
                  timelineItems(first: 100, itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT]) {{ nodes {{
                    ... on CrossReferencedEvent {{ source {{ ... on PullRequest {{ number }} }} }}
                    ... on ConnectedEvent {{ subject {{ ... on PullRequest {{ number }} }} }} }} }} }}""")
                if c.get("pr"):
                    parts.append(f"p{c['k']}: pullRequest(number: {c['pr']}) {{ createdAt commits(first: 1) {{ nodes {{ commit {{ authoredDate }} }} }} }}")
            data = gq(f'query {{ repository(owner: "{owner}", name: "{name}") {{ {" ".join(parts)} }} }}', f"ticket-text {window}")
            repo = data["repository"]
            batch_renames, more_renames = {}, []
            for c in batch:
                issue = repo.get(f"i{c['k']}")
                if not issue or not issue.get("id"):
                    continue
                ti = issue.get("titleRenames") or {}
                batch_renames[issue["id"]] = [e for e in (ti.get("nodes") or []) if e and e.get("createdAt")]
                pi = ti.get("pageInfo") or {}
                if pi.get("hasNextPage") and pi.get("endCursor"):
                    more_renames.append((issue["id"], pi["endCursor"]))
            paginate_renames(gq, more_renames, batch_renames, f"ticket-text-renames {window}")
            for c in batch:
                issue = repo.get(f"i{c['k']}")
                if issue is None:
                    index[c["merge_commit"]] = {"ticket_id": c["ticket_id"], "error": "issue not readable"}
                    continue
                pr = repo.get(f"p{c['k']}") if c.get("pr") else None
                if pr and pr["commits"]["nodes"]:
                    moment = parse_ts(pr["commits"]["nodes"][0]["commit"]["authoredDate"])
                else:
                    moment = parse_ts(git_author_date(args.clones, manifest["repo"], c["merge_commit"]))
                body, rolled = as_of(issue["body"], issue["createdAt"], issue["userContentEdits"]["nodes"], moment)
                comments = []
                for cm in issue["comments"]["nodes"]:
                    if parse_ts(cm["createdAt"]) > moment:
                        continue
                    text, r = as_of(cm["body"], cm["createdAt"], cm["userContentEdits"]["nodes"], moment)
                    rolled += r
                    comments.append({"author": (cm.get("author") or {}).get("login", "ghost"), "at": cm["createdAt"], "body": text})
                title, title_rolled = title_as_of(issue["title"], batch_renames.get(issue.get("id"), []), moment)
                md = render(title, body, comments)
                (out_dir / f"{c['ticket_id']}.md").write_text(md)
                linked = sorted({(n.get("source") or n.get("subject") or {}).get("number") for n in issue["timelineItems"]["nodes"]} - {None})
                index[c["merge_commit"]] = {
                    "ticket_id": c["ticket_id"], "issue": c["issue"], "as_of": moment.isoformat(),
                    "sha256": hashlib.sha256(md.encode()).hexdigest(), "comments_kept": len(comments),
                    "comments_dropped": len(issue["comments"]["nodes"]) - len(comments), "edits_rolled_back": rolled,
                    "title_rolled_back": bool(title_rolled and title != issue["title"]),
                    "linked_prs": linked, "title_note": "title rolled back via RenamedTitleEvent as of as_of",
                }
            index_path.write_text(json.dumps(index, indent=1, sort_keys=True) + "\n")
        print(f"{window}: {len(index)} ticket texts; calls so far {gq.calls}", file=sys.stderr)


def git_author_date(clones, slug, sha):
    d = Path(clones) / (slug.replace("/", "__") + ".git")
    return subprocess.run(["git", "-C", str(d), "show", "-s", "--format=%aI", sha], capture_output=True, text=True, check=True).stdout.strip()


def fix_needles(args, manifest):
    """Strings that would reveal a candidate's fix: PR numbers, merge shas, added non-test source lines."""
    pr_re, shas, lines = set(), set(), set()
    for c in manifest["candidates"]:
        if c.get("pr"):
            pr_re.add(c["pr"])
        shas.add(c["merge_commit"])
        patch = Path(args.cache) / manifest["window"] / "fix" / f"{c['merge_commit']}.patch"
        if patch.exists():
            for l in patch.read_text(errors="replace").splitlines():
                if l.startswith("+") and not l.startswith("+++"):
                    s = l[1:].strip()
                    if len(s) >= FIX_LINE_MIN_CHARS and re.search(r"[A-Za-z]{3}", s):
                        lines.add(s)
    return pr_re, shas, lines


def redact(text, slug, prs, shas, lines, tally):
    for n in prs:
        pat = re.compile(rf"(?<![\w/])#{n}\b|https://github\.com/{re.escape(slug)}/(?:pull|issues)/{n}\b")
        text, k = pat.subn("[later fix reference removed]", text)
        tally["pr_refs"] += k
    for s in shas:
        pat = re.compile(rf"\b{s[:7]}[0-9a-f]{{0,33}}\b")
        text, k = pat.subn("[later commit removed]", text)
        tally["shas"] += k
    for line in lines:
        if line in text:
            tally["fix_lines"] += text.count(line)
            text = text.replace(line, "[later fix line removed]")
    return text


def history(args, gq):
    for window in args.windows.split(","):
        manifest = json.loads((TASKS / window / "window.json").read_text())
        slug = manifest["repo"]
        owner, name = slug.split("/")
        tickets = manifest["tickets"] or [c for c in manifest["candidates"] if c["pool"] == "window"]
        start = parse_ts(min(t.get("merged_at") or next(c["merged_at"] for c in manifest["candidates"] if c["ticket_id"] == t["ticket_id"]) for t in tickets))
        since = start - dt.timedelta(days=HISTORY_DAYS)
        text_index = json.loads((TASKS / window / "ticket-text.json").read_text())
        excluded = set()
        for c in manifest["candidates"]:
            excluded.add(c["issue"])
            excluded.update(c.get("issues", []))
            if c.get("pr"):
                excluded.add(c["pr"])
            excluded.update((text_index.get(c["merge_commit"]) or {}).get("linked_prs", []))
        out_dir = Path(args.cache) / "history" / window
        out_dir.mkdir(parents=True, exist_ok=True)
        items, cursor = [], None
        utc = lambda t: t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        q = f"repo:{slug} created:{utc(since)}..{utc(start)}"
        while True:
            after = f', after: "{cursor}"' if cursor else ""
            data = gq(f"""query {{ search(query: "{q}", type: ISSUE, first: {PAGE}{after}) {{ issueCount pageInfo {{ hasNextPage endCursor }}
                nodes {{ __typename ... on Issue {{ id number title body createdAt lastEditedAt author {{ login }}
                  comments(first: 100) {{ nodes {{ id createdAt lastEditedAt author {{ login }} body }} }} }}
                ... on PullRequest {{ id number title body createdAt lastEditedAt author {{ login }}
                  comments(first: 100) {{ nodes {{ id createdAt lastEditedAt author {{ login }} body }} }}
                  reviews(first: 30) {{ nodes {{ id createdAt lastEditedAt author {{ login }} body }} }} }} }} }} }}""", f"history {window}")
            s = data["search"]
            items += [n for n in s["nodes"] if n]
            if not s["pageInfo"]["hasNextPage"]:
                break
            cursor = s["pageInfo"]["endCursor"]
        # Roll back text edited after the window started.
        need = []
        for it in items:
            if it.get("lastEditedAt") and parse_ts(it["lastEditedAt"]) > start:
                need.append(it["id"])
            for cm in it["comments"]["nodes"] + it.get("reviews", {}).get("nodes", []):
                if parse_ts(cm["createdAt"]) <= start and cm.get("lastEditedAt") and parse_ts(cm["lastEditedAt"]) > start:
                    need.append(cm["id"])
        edits = {}
        for i in range(0, len(need), EDIT_BATCH):
            ids = json.dumps(need[i:i + EDIT_BATCH])
            data = gq(f"query {{ nodes(ids: {ids}) {{ id ... on Comment {{ {EDITS} }} }} }}", f"history-edits {window}")
            for n in data["nodes"]:
                if n:
                    edits[n["id"]] = n["userContentEdits"]["nodes"]
        kept_ids = [it["id"] for it in items if it["number"] not in excluded]
        renames = fetch_renames_by_ids(gq, kept_ids, f"history-renames {window}")
        prs, shas, lines = fix_needles(args, manifest)
        tally = {"pr_refs": 0, "shas": 0, "fix_lines": 0}
        files, skipped, rolled, titles_rolled = {}, 0, 0, 0
        for f in out_dir.glob("*.md"):
            f.unlink()
        for it in sorted(items, key=lambda x: x["number"]):
            if it["number"] in excluded:
                skipped += 1
                continue
            body, r = as_of(it["body"], it["createdAt"], edits.get(it["id"], []), start)
            rolled += r
            comments = []
            for cm in sorted(it["comments"]["nodes"] + it.get("reviews", {}).get("nodes", []), key=lambda x: x["createdAt"]):
                if parse_ts(cm["createdAt"]) > start or not (cm.get("body") or "").strip():
                    continue
                text, r = as_of(cm["body"], cm["createdAt"], edits.get(cm["id"], []), start)
                rolled += r
                comments.append({"author": (cm.get("author") or {}).get("login", "ghost"), "at": cm["createdAt"], "body": text})
            title, tr = title_as_of(it["title"], renames.get(it["id"], []), start)
            if tr and title != it["title"]:
                titles_rolled += 1
            kind = "pr" if it["__typename"] == "PullRequest" else "issue"
            md = redact(render(f"{'PR' if kind == 'pr' else 'Issue'} #{it['number']}: {title}", body, comments), slug, prs, shas, lines, tally)
            fname = f"{kind}-{it['number']}.md"
            (out_dir / fname).write_text(md)
            files[fname] = hashlib.sha256(md.encode()).hexdigest()
        digest = hashlib.sha256("".join(f"{k}\0{v}\n" for k, v in sorted(files.items())).encode()).hexdigest()
        (TASKS / window / "history-digest.json").write_text(json.dumps({
            "schema": "week-eng-history/1", "window": window, "as_of": start.isoformat(), "since": since.isoformat(),
            "rule": f"issues and PRs created in the {HISTORY_DAYS} days before the window's first merge, as of that moment",
            "items": len(files), "excluded_own_tickets_and_linked_prs": skipped, "edits_rolled_back": rolled,
            "titles_rolled_back": titles_rolled, "redactions": tally, "digest": digest, "files": files,
        }, indent=1, sort_keys=True) + "\n")
        print(f"{window}: {len(files)} items, {skipped} excluded, titles_rolled={titles_rolled}, redactions {tally}; calls so far {gq.calls}", file=sys.stderr)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["ticket-text", "history"])
    ap.add_argument("--windows", required=True)
    ap.add_argument("--cache", default=str(DEFAULT_CACHE))
    ap.add_argument("--clones", default=os.environ.get("WEEK_ENG_CLONES", str(Path.home() / ".capy/work/week-eng/full")))
    ap.add_argument("--max-calls", type=int, default=400)
    args = ap.parse_args()
    Path(args.cache).mkdir(parents=True, exist_ok=True)
    gq = GraphQL(args.cache, args.max_calls)
    {"ticket-text": ticket_text, "history": history}[args.cmd](args, gq)


if __name__ == "__main__":
    main()
