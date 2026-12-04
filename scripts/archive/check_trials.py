#!/usr/bin/env python3
"""Verify an extracted trials/ directory against its sibling trials.manifest.json.

Mirrors validateTrialsManifest / verifyExtractedTrialsDir / assertTrialsDirReady
in scripts/archive/trials.ts without invoking Bun or third-party dependencies.
"""
from __future__ import annotations

from datetime import datetime
import hashlib
import json
import os
import re
import stat
import sys

TRIALS_ARCHIVE_SCHEMA = "harness-evals/trials-archive/1"
TRIALS_MANIFEST_NAME = "trials.manifest.json"
ALLOWED_ARCHIVE_REPOS = frozenset({"garrytan/g-harness-evals", "garrytan/harness-evals"})
SCAN_GZ_MAX = 512 * 1024 * 1024
HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
HEX40 = re.compile(r"^[0-9a-f]{40}\Z")
SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*\Z")
SAFE_TAG = re.compile(r"^trials-[A-Za-z0-9][A-Za-z0-9._-]*\Z")


def _validate_safe_rel_path(rel: str) -> str | None:
    if not rel or not isinstance(rel, str):
        return "path is empty"
    if rel.startswith("/") or rel.endswith("/") or "\\" in rel or "\0" in rel:
        return f"unsafe path: {rel}"
    for ch in rel:
        code = ord(ch)
        if code < 0x20 or code == 0x7F:
            return "control character in path"
    segs = rel.split("/")
    if any(not s or s in (".", "..") for s in segs):
        return f"unsafe path segment in {rel}"
    return None


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_iso_timestamp(value: object) -> bool:
    if not isinstance(value, str) or not value:
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def _release_url_for(repo: str, tag: str, name: str) -> str:
    return f"https://github.com/{repo}/releases/download/{tag}/{name}"


def _validate_asset(asset: object, label: str, repo: str, tag: str, errs: list[str]) -> int:
    if not isinstance(asset, dict):
        errs.append(f"{label} must be an object")
        return 0
    name = asset.get("name")
    url = asset.get("url")
    nbytes = asset.get("bytes")
    digest = asset.get("sha256")
    if not isinstance(name, str) or not SAFE_NAME.match(name):
        errs.append(f"{label}.name must be a safe asset filename")
    if not _is_int(nbytes) or nbytes <= 0:
        errs.append(f"{label}.bytes must be a positive integer")
    if not isinstance(digest, str) or not HEX64.match(digest):
        errs.append(f"{label}.sha256 must be 64 lowercase hex characters")
    if isinstance(name, str) and repo in ALLOWED_ARCHIVE_REPOS and isinstance(tag, str) and SAFE_TAG.match(tag):
        want_url = _release_url_for(repo, tag, name)
        if url != want_url:
            errs.append(f"{label}.url must be {want_url}")
    elif not isinstance(url, str) or not url.startswith("https://github.com/"):
        errs.append(f"{label}.url must be a GitHub release download URL")
    return nbytes if _is_int(nbytes) and nbytes > 0 else 0


def validate_trials_manifest(manifest: object) -> list[str]:
    if not isinstance(manifest, dict):
        return ["manifest must be a JSON object"]
    errs: list[str] = []
    if manifest.get("schema") != TRIALS_ARCHIVE_SCHEMA:
        errs.append(f"schema must be {TRIALS_ARCHIVE_SCHEMA}")
    run = manifest.get("run")
    if not isinstance(run, str) or not SAFE_NAME.match(run):
        errs.append("run must be a safe folder name")
    target = manifest.get("target")
    if not isinstance(target, str):
        errs.append("target must be a string")
    else:
        path_err = _validate_safe_rel_path(target)
        if path_err:
            errs.append(f"target: {path_err}")
        elif target != "trials" and not target.endswith("/trials"):
            errs.append("target must end with /trials")
    archive_id = manifest.get("archive_id")
    if not isinstance(archive_id, str) or not SAFE_NAME.match(archive_id):
        errs.append("archive_id must be a safe identifier")
    repo = manifest.get("repo")
    if not isinstance(repo, str) or repo not in ALLOWED_ARCHIVE_REPOS:
        errs.append("repo must be garrytan/g-harness-evals or garrytan/harness-evals")
    tag = manifest.get("tag")
    if not isinstance(tag, str) or not SAFE_TAG.match(tag):
        errs.append("tag must match trials-<name>")
    if not _is_iso_timestamp(manifest.get("created_at")):
        errs.append("created_at must be an ISO-8601 timestamp")
    if "source_commit" in manifest:
        sc = manifest["source_commit"]
        if not isinstance(sc, str) or not HEX40.match(sc):
            errs.append("source_commit must be a 40-character lowercase hex commit id")
    tree_sha = manifest.get("tree_sha256")
    if not isinstance(tree_sha, str) or not HEX64.match(tree_sha):
        errs.append("tree_sha256 must be 64 lowercase hex characters")
    totals = manifest.get("totals")
    comp_want: int | None = None
    if not isinstance(totals, dict):
        errs.append("totals is required")
    else:
        files_want = totals.get("files")
        bytes_want = totals.get("bytes_raw")
        comp_want = totals.get("bytes_compressed")
        if not _is_int(files_want) or files_want <= 0:
            errs.append("totals.files must be a positive integer")
        if not _is_int(bytes_want) or bytes_want < 0:
            errs.append("totals.bytes_raw must be a non-negative integer")
        if not _is_int(comp_want) or comp_want <= 0:
            errs.append("totals.bytes_compressed must be a positive integer")
            comp_want = None

    repo_str = repo if isinstance(repo, str) else ""
    tag_str = tag if isinstance(tag, str) else ""
    fl_bytes = _validate_asset(manifest.get("files_list"), "files_list", repo_str, tag_str, errs)
    if fl_bytes > SCAN_GZ_MAX:
        errs.append(f"files_list.bytes exceeds maximum {SCAN_GZ_MAX}")
    parts = manifest.get("parts")
    if not isinstance(parts, list) or len(parts) == 0:
        errs.append("parts must be a non-empty array")
    else:
        seen_names: set[str] = set()
        part_sum = 0
        for idx, part in enumerate(parts):
            part_sum += _validate_asset(part, f"parts[{idx}]", repo_str, tag_str, errs)
            if isinstance(part, dict) and isinstance(part.get("name"), str):
                pname = part["name"]
                if pname in seen_names:
                    errs.append(f"duplicate part name {pname}")
                seen_names.add(pname)
        if comp_want is not None and part_sum != comp_want:
            errs.append(f"parts byte sum ({part_sum}) does not match totals.bytes_compressed ({comp_want})")
    return errs


def _walk_regular_files(root_dir: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []

    def visit(directory: str, rel_prefix: str) -> None:
        names = sorted(os.listdir(directory), key=lambda s: s.encode("utf-16-be"))
        for name in names:
            abs_path = os.path.join(directory, name)
            rel_path = f"{rel_prefix}/{name}" if rel_prefix else name
            st = os.lstat(abs_path)
            mode = st.st_mode
            if stat.S_ISLNK(mode):
                raise ValueError(f"refused symbolic link {rel_path}")
            if stat.S_ISDIR(mode):
                visit(abs_path, rel_path)
            elif stat.S_ISREG(mode):
                err = _validate_safe_rel_path(rel_path)
                if err:
                    raise ValueError(err)
                out.append((abs_path, rel_path))
            else:
                raise ValueError(f"refused non-regular file {rel_path}")

    visit(root_dir, "")
    return out


def _sha256_file(path: str) -> tuple[int, str]:
    h = hashlib.sha256()
    total = 0
    with open(path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            total += len(chunk)
            h.update(chunk)
    return total, h.hexdigest()


def verify_extracted_trials_dir(trials_dir: str, manifest: object) -> list[str]:
    schema_errs = validate_trials_manifest(manifest)
    if schema_errs:
        return schema_errs
    assert isinstance(manifest, dict)
    totals = manifest["totals"]
    tree_sha = manifest["tree_sha256"]

    abs_dir = os.path.abspath(trials_dir)
    if not os.path.exists(abs_dir) or not os.path.isdir(abs_dir):
        return [f"directory does not exist: {trials_dir}"]
    try:
        files = _walk_regular_files(os.path.realpath(abs_dir))
    except (OSError, ValueError) as exc:
        return [str(exc)]

    files_want = totals["files"]
    bytes_want = totals["bytes_raw"]
    if len(files) != files_want:
        return [f"extracted file count {len(files)} does not match manifest {files_want}"]

    total_bytes = 0
    lines: list[str] = []
    for abs_path, rel_path in files:
        nbytes, digest = _sha256_file(abs_path)
        total_bytes += nbytes
        lines.append(
            json.dumps(
                {"path": rel_path, "bytes": nbytes, "sha256": digest},
                separators=(",", ":"),
                ensure_ascii=False,
            )
        )
    if total_bytes != bytes_want:
        return [f"extracted raw bytes {total_bytes} does not match manifest {bytes_want}"]

    files_jsonl = "\n".join(lines) + "\n"
    got_sha = hashlib.sha256(files_jsonl.encode("utf-8")).hexdigest()
    if got_sha != tree_sha:
        return [f"extracted tree sha256 {got_sha} does not match manifest {tree_sha}"]
    return []


def assert_trials_dir_ready(
    trials_dir: str,
    repo_root: str | None = None,
    caller: str = "trials",
) -> None:
    abs_dir = os.path.abspath(trials_dir)
    manifest_path = os.path.join(os.path.dirname(abs_dir), TRIALS_MANIFEST_NAME)
    if not os.path.exists(manifest_path):
        return
    if repo_root:
        manifest_rel = os.path.relpath(manifest_path, repo_root)
        trials_rel = os.path.relpath(abs_dir, repo_root)
    else:
        manifest_rel = manifest_path
        trials_rel = trials_dir
    if not os.path.exists(abs_dir):
        print(
            f"{caller}: {trials_rel} is archived ({manifest_rel}); fetch and extract it first with: "
            f"bun scripts/archive/trials.ts fetch --manifest {manifest_rel} --extract {trials_rel}",
            file=sys.stderr,
        )
        sys.exit(2)
    try:
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"{caller}: failed to read {manifest_rel}: {exc}", file=sys.stderr)
        sys.exit(2)
    problems = verify_extracted_trials_dir(abs_dir, manifest)
    if problems:
        print(
            f"{caller}: {trials_rel} does not match {manifest_rel}: {'; '.join(problems)}; "
            f"re-fetch with: bun scripts/archive/trials.ts fetch --manifest {manifest_rel} --extract {trials_rel} --force",
            file=sys.stderr,
        )
        sys.exit(2)
