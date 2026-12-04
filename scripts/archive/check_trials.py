#!/usr/bin/env python3
"""Verify an extracted trials/ directory against its sibling trials.manifest.json.

Mirrors verifyExtractedTrialsDir / assertTrialsDirReady in scripts/archive/trials.ts
without invoking Bun or relying on anything outside Python's standard library.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import sys

TRIALS_ARCHIVE_SCHEMA = "harness-evals/trials-archive/1"
TRIALS_MANIFEST_NAME = "trials.manifest.json"
HEX64 = re.compile(r"^[0-9a-f]{64}$")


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
    if not isinstance(manifest, dict):
        return ["manifest must be a JSON object"]
    errs: list[str] = []
    if manifest.get("schema") != TRIALS_ARCHIVE_SCHEMA:
        errs.append(f"schema must be {TRIALS_ARCHIVE_SCHEMA}")
    tree_sha = manifest.get("tree_sha256")
    if not isinstance(tree_sha, str) or not HEX64.match(tree_sha):
        errs.append("tree_sha256 must be 64 lowercase hex characters")
    totals = manifest.get("totals")
    if not isinstance(totals, dict):
        errs.append("totals is required")
    else:
        files_want = totals.get("files")
        bytes_want = totals.get("bytes_raw")
        if not _is_int(files_want) or files_want <= 0:
            errs.append("totals.files must be a positive integer")
        if not _is_int(bytes_want) or bytes_want < 0:
            errs.append("totals.bytes_raw must be a non-negative integer")
    if errs:
        return errs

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
