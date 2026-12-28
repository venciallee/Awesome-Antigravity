#!/usr/bin/env python3
"""AGY Ship Security Patch Workbench — Isolated Scratch-Clone Patch Manager.

Self-contained stdlib-only Python 3.9+ utility providing 10 subcommands:
  1. prepare         Lay out `.agy-security-run/patch-<ts>/` and `findings/F<n>.json`.
  2. open-scratch    Create a shared git clone at `scratch-F<n>` pinned to `refs/agysecurity/base`.
  3. stage           Stage workspace edits (excluding `__pycache__/*.pyc`) and drop stale notes.
  4. clean-scratch   Remove untracked files while preserving staged changes.
  5. show-staged     Print `## recommendation`, `## status`, `## paths`, and plain `## diff`.
  6. keep-notes      Scrub credentials from stdin verifier notes and save as `F<n>.notes`.
  7. write-diff      Validate staged paths, write `F<n>.diff` and `F<n>.paths.<round>`.
  8. reset-scratch   Reset scratch clone back to `refs/agysecurity/base` for another attempt.
  9. remove-scratch  Safely delete one fenced `scratch-F<n>` directory.
 10. render          Run non-mutating `git apply --check`, scrub notes, archive prior `patches/`,
                     write `F<n>.patch`, `F<n>.md`, `PATCHES.md`, `patches.jsonl`, `.gitignore`.

Supports both positional subcommand names (`prepare`, `open-scratch`, ...) and
flag forms (`--prepare`, `--open-scratch`, `--staged`, ...).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RUN_DIR_NAME = ".agy-security-run"
PATCH_DIR_PREFIX = "patch-"
SCRATCH_PREFIX = "scratch-"
FINDINGS_DIR_NAME = "findings"
BASE_REF = "refs/agysecurity/base"

SHA_RE = re.compile(r"^[0-9a-f]{40}$")
FINDING_ID_RE = re.compile(r"^F[1-9][0-9]*$")
PATCH_DIR_RE = re.compile(r"^patch-[0-9][0-9A-Za-z_-]*$")
SCRATCH_NAME_RE = re.compile(r"^scratch-F[1-9][0-9]*$")

NOT_PYTHON_CACHES = ":(exclude,glob)**/__pycache__/*.pyc"
PLAIN_DIFF_FLAGS = (
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--find-renames",
    "--submodule=short",
)

CREDENTIAL_SCRUB_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{36})\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"(?i)\b(?:bearer|token|api[_-]?key|password|secret)\s*[:=]\s*['\"]?[A-Za-z0-9._/+=-]{12,}['\"]?"),
)


class PatchWorkbenchError(Exception):
    """Raised when a safety fence, path rule, or git precondition fails."""


def scrub_credentials(text: str) -> str:
    """Replace high-confidence secrets with a deterministic redaction marker."""
    out = text
    for pat in CREDENTIAL_SCRUB_PATTERNS:
        out = pat.sub("[REDACTED_CREDENTIAL]", out)
    return out


def _git_env() -> dict[str, str]:
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GIT_CONFIG_NOSYSTEM"] = "1"
    env["GIT_CONFIG_GLOBAL"] = os.devnull
    return env


def _run_git(cwd: Path, args: list[str], *, check: bool = True, input_text: str | None = None) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(
        ["git", "-c", f"core.hooksPath={os.devnull}", "-c", "diff.mnemonicPrefix=false", *args],
        cwd=str(cwd),
        env=_git_env(),
        input=input_text,
        text=True,
        capture_output=True,
    )
    if check and proc.returncode != 0:
        msg = (proc.stderr or proc.stdout).strip() or f"git exited {proc.returncode}"
        raise PatchWorkbenchError(f"git {' '.join(args)} failed: {msg}")
    return proc


def _atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp.{os.getpid()}")
    tmp.write_text(content, encoding="utf-8")
    os.replace(tmp, path)


def _validate_sha(sha: str) -> str:
    if not SHA_RE.match(sha):
        raise PatchWorkbenchError(f"invalid 40-hex base commit SHA: {sha!r}")
    return sha


def _validate_repo_root(repo_root: Path) -> Path:
    root = repo_root.resolve()
    if not root.is_dir():
        raise PatchWorkbenchError(f"repo root is not a directory: {repo_root}")
    if root.name == ".git" or (root / "HEAD").is_file() and (root / "objects").is_dir() and not (root / ".git").exists():
        raise PatchWorkbenchError(f"refusing bare repository or .git directory as repo root: {repo_root}")
    if not (root / ".git").exists():
        raise PatchWorkbenchError(f"not a git checkout (missing .git): {repo_root}")
    return root


def _validate_scratch_workspace(workspace: Path) -> tuple[Path, Path, str]:
    """Enforce the strict 3-folder fence: `<report>/.agy-security-run/patch-<ts>/scratch-F<n>`."""
    if workspace.is_symlink():
        raise PatchWorkbenchError(f"refusing symlink workspace: {workspace}")
    abs_ws = Path(os.path.abspath(workspace))
    patch_dir = abs_ws.parent
    run_dir = patch_dir.parent
    if not SCRATCH_NAME_RE.match(abs_ws.name):
        raise PatchWorkbenchError(
            f"workspace name must match 'scratch-F<n>' inside '{RUN_DIR_NAME}/patch-<ts>/': {workspace}"
        )
    if not PATCH_DIR_RE.match(patch_dir.name):
        raise PatchWorkbenchError(
            f"workspace parent must match 'patch-<ts>': {patch_dir}"
        )
    if run_dir.name != RUN_DIR_NAME:
        raise PatchWorkbenchError(
            f"workspace must live under '{RUN_DIR_NAME}': {workspace}"
        )
    finding_id = abs_ws.name[len(SCRATCH_PREFIX) :]
    return abs_ws, patch_dir, finding_id


def _load_report_findings(report_dir: Path) -> list[dict[str, Any]]:
    for name in ("findings.json", "report.json"):
        p = report_dir / name
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return data
            if isinstance(data, dict) and isinstance(data.get("findings"), list):
                return data["findings"]
    raise PatchWorkbenchError(f"no findings.json or report.json found in {report_dir}")


def _select_findings(all_findings: list[dict[str, Any]], selection: str) -> list[dict[str, Any]]:
    sel = selection.strip()
    if sel.lower() == "all":
        return list(all_findings)
    if sel.lower() == "high":
        return [f for f in all_findings if str(f.get("severity", "")).lower() in ("high", "critical")]
    wanted = {part.strip() for part in sel.split(",") if part.strip()}
    for fid in wanted:
        if not FINDING_ID_RE.match(fid):
            raise PatchWorkbenchError(f"invalid finding id in selection: {fid!r}")
    return [f for f in all_findings if str(f.get("id", "")) in wanted]


def cmd_prepare(report_dir: Path, selection: str, repo_root: Path, base: str) -> dict[str, Any]:
    _validate_sha(base)
    root = _validate_repo_root(repo_root)
    if not report_dir.is_dir():
        raise PatchWorkbenchError(f"report dir is not a directory: {report_dir}")
    # Verify base commit exists in repo
    _run_git(root, ["cat-file", "-e", f"{base}^{{commit}}"])

    selected = _select_findings(_load_report_findings(report_dir), selection)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    patch_dir = report_dir / RUN_DIR_NAME / f"{PATCH_DIR_PREFIX}{ts}"
    findings_dir = patch_dir / FINDINGS_DIR_NAME
    patches_dir = report_dir / "patches"

    unit_ids: list[str] = []
    if selected:
        findings_dir.mkdir(parents=True, exist_ok=True)
        patches_dir.mkdir(parents=True, exist_ok=True)
        for idx, item in enumerate(selected, start=1):
            fid = str(item.get("id") or f"F{idx}")
            if not FINDING_ID_RE.match(fid):
                raise PatchWorkbenchError(f"invalid finding id: {fid!r}")
            record = dict(item)
            record["id"] = fid
            _atomic_write(findings_dir / f"{fid}.json", json.dumps(record, indent=2) + "\n")
            unit_ids.append(fid)

    return {
        "patch_dir": str(patch_dir),
        "patches_dir": str(patches_dir),
        "base": base,
        "unit_ids": unit_ids,
    }


def cmd_open_scratch(workspace: Path, repo_root: Path, base: str) -> dict[str, Any]:
    _validate_sha(base)
    root = _validate_repo_root(repo_root)
    abs_ws, _, finding_id = _validate_scratch_workspace(workspace)
    if abs_ws.exists():
        raise PatchWorkbenchError(f"scratch workspace already exists: {abs_ws}")
    abs_ws.parent.mkdir(parents=True, exist_ok=True)
    _run_git(abs_ws.parent, ["clone", "--shared", "--no-checkout", str(root), str(abs_ws)])
    _run_git(abs_ws, ["update-ref", BASE_REF, base])
    _run_git(abs_ws, ["checkout", "--detach", BASE_REF])
    return {"workspace": str(abs_ws), "finding_id": finding_id, "base_ref": BASE_REF, "base": base}


def cmd_stage(workspace: Path) -> dict[str, Any]:
    abs_ws, patch_dir, finding_id = _validate_scratch_workspace(workspace)
    if not abs_ws.is_dir():
        raise PatchWorkbenchError(f"scratch workspace does not exist: {abs_ws}")
    _run_git(abs_ws, ["add", "-A", "--", ".", NOT_PYTHON_CACHES])
    notes_path = patch_dir / f"{finding_id}.notes"
    notes_path.unlink(missing_ok=True)
    paths_out = _run_git(abs_ws, ["diff", "--cached", "--name-status"]).stdout.splitlines()
    return {"finding_id": finding_id, "staged_paths": [ln for ln in paths_out if ln.strip()]}


def cmd_clean_scratch(workspace: Path) -> dict[str, Any]:
    abs_ws, _, finding_id = _validate_scratch_workspace(workspace)
    if not abs_ws.is_dir():
        raise PatchWorkbenchError(f"scratch workspace does not exist: {abs_ws}")
    _run_git(abs_ws, ["clean", "-f", "-d", "-q"])
    return {"finding_id": finding_id, "cleaned": True}


def cmd_show_staged(workspace: Path) -> str:
    abs_ws, patch_dir, finding_id = _validate_scratch_workspace(workspace)
    if not abs_ws.is_dir():
        raise PatchWorkbenchError(f"scratch workspace does not exist: {abs_ws}")
    finding_json = patch_dir / FINDINGS_DIR_NAME / f"{finding_id}.json"
    recommendation = "(none recorded)"
    if finding_json.is_file():
        data = json.loads(finding_json.read_text(encoding="utf-8"))
        recommendation = str(data.get("recommendation") or "(none recorded)")
    status = _run_git(abs_ws, ["status", "--porcelain=v1"]).stdout.rstrip("\n")
    paths = _run_git(abs_ws, ["diff", "--cached", "--name-status"]).stdout.rstrip("\n")
    diff = _run_git(abs_ws, ["diff", "--cached", *PLAIN_DIFF_FLAGS]).stdout.rstrip("\n")
    return (
        f"## recommendation\n{recommendation}\n\n"
        f"## status\n{status}\n\n"
        f"## paths\n{paths}\n\n"
        f"## diff\n{diff}\n"
    )


def cmd_keep_notes(workspace: Path, raw_notes: str) -> dict[str, Any]:
    _, patch_dir, finding_id = _validate_scratch_workspace(workspace)
    scrubbed = scrub_credentials(raw_notes.strip()) + "\n"
    notes_path = patch_dir / f"{finding_id}.notes"
    _atomic_write(notes_path, scrubbed)
    return {"finding_id": finding_id, "notes_path": str(notes_path), "scrubbed": scrubbed != (raw_notes.strip() + "\n")}


def _validate_staged_paths(path_lines: list[str]) -> list[str]:
    clean: list[str] = []
    for ln in path_lines:
        if not ln.strip():
            continue
        parts = ln.split("\t")
        for p in parts[1:]:
            if p.startswith("/") or ".." in Path(p).parts or ".git" in Path(p).parts:
                raise PatchWorkbenchError(f"refusing unsafe staged path: {p!r}")
        clean.append(ln)
    return clean


def cmd_write_diff(workspace: Path) -> dict[str, Any]:
    abs_ws, patch_dir, finding_id = _validate_scratch_workspace(workspace)
    if not abs_ws.is_dir():
        raise PatchWorkbenchError(f"scratch workspace does not exist: {abs_ws}")
    path_lines = _validate_staged_paths(
        _run_git(abs_ws, ["diff", "--cached", "--name-status"]).stdout.splitlines()
    )
    diff_text = _run_git(abs_ws, ["diff", "--cached", *PLAIN_DIFF_FLAGS]).stdout
    if not diff_text.strip():
        raise PatchWorkbenchError(f"no staged diff to write for {finding_id}")

    diff_path = patch_dir / f"{finding_id}.diff"
    _atomic_write(diff_path, diff_text)

    existing_rounds = []
    for p in patch_dir.glob(f"{finding_id}.paths.*"):
        suffix = p.name.rsplit(".", 1)[-1]
        if suffix.isdigit():
            existing_rounds.append(int(suffix))
    next_round = (max(existing_rounds) + 1) if existing_rounds else 1
    paths_file = patch_dir / f"{finding_id}.paths.{next_round}"
    _atomic_write(paths_file, "\n".join(path_lines) + "\n")
    return {
        "finding_id": finding_id,
        "diff_path": str(diff_path),
        "paths_file": str(paths_file),
        "round": next_round,
        "paths": path_lines,
    }


def cmd_reset_scratch(workspace: Path) -> dict[str, Any]:
    abs_ws, _, finding_id = _validate_scratch_workspace(workspace)
    if not abs_ws.is_dir():
        raise PatchWorkbenchError(f"scratch workspace does not exist: {abs_ws}")
    _run_git(abs_ws, ["reset", "--hard", BASE_REF])
    _run_git(abs_ws, ["clean", "-f", "-d", "-q"])
    return {"finding_id": finding_id, "reset_to": BASE_REF}


def cmd_remove_scratch(workspace: Path) -> dict[str, Any]:
    abs_ws, _, finding_id = _validate_scratch_workspace(workspace)
    if abs_ws.exists():
        shutil.rmtree(abs_ws)
    return {"finding_id": finding_id, "removed": str(abs_ws)}


def apply_check(scan_root: Path, diff_text: str) -> tuple[bool, str]:
    """Non-mutating `git apply --check` verifying a patch applies cleanly."""
    proc = _run_git(scan_root, ["apply", "--check", "-"], check=False, input_text=diff_text)
    if proc.returncode == 0:
        return True, ""
    return False, (proc.stderr or proc.stdout).strip()


def cmd_render(patch_dir: Path, patches_dir: Path, scan_root: Path, base: str) -> dict[str, Any]:
    _validate_sha(base)
    root = _validate_repo_root(scan_root)
    if not patch_dir.is_dir():
        raise PatchWorkbenchError(f"patch_dir is not a directory: {patch_dir}")

    patches_dir.mkdir(parents=True, exist_ok=True)
    # Archive existing products if present
    existing_items = [p for p in patches_dir.iterdir() if not p.name.startswith("earlier-")]
    if existing_items:
        ts = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        archive_dir = patches_dir / f"earlier-{ts}"
        archive_dir.mkdir(parents=True, exist_ok=True)
        for item in existing_items:
            shutil.move(str(item), str(archive_dir / item.name))

    # Load finding metadata
    findings_dir = patch_dir / FINDINGS_DIR_NAME
    records_path = patch_dir / "patches.json"
    statuses: dict[str, dict[str, Any]] = {}
    if records_path.is_file():
        loaded = json.loads(records_path.read_text(encoding="utf-8"))
        if isinstance(loaded, list):
            for row in loaded:
                if isinstance(row, dict) and row.get("id"):
                    statuses[str(row["id"])] = row
        elif isinstance(loaded, dict):
            statuses = {str(k): v for k, v in loaded.items() if isinstance(v, dict)}

    unit_ids = sorted(
        {p.stem for p in findings_dir.glob("F*.json")} | set(statuses.keys()),
        key=lambda fid: int(fid[1:]) if FINDING_ID_RE.match(fid) else 0,
    )

    index_rows: list[dict[str, Any]] = []
    md_lines = [f"# Security Patches (Base `{base[:10]}`)", ""]

    for fid in unit_ids:
        meta_path = findings_dir / f"{fid}.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {"id": fid}
        diff_path = patch_dir / f"{fid}.diff"
        notes_path = patch_dir / f"{fid}.notes"
        notes_text = scrub_credentials(notes_path.read_text(encoding="utf-8").strip()) if notes_path.is_file() else "none"
        status_info = statuses.get(fid, {})

        patch_written = False
        apply_ok = False
        apply_err = ""
        if diff_path.is_file():
            raw_diff = diff_path.read_text(encoding="utf-8")
            apply_ok, apply_err = apply_check(root, raw_diff)
            if apply_ok:
                header = (
                    f"# Finding: {fid} — {meta.get('title', 'Security Fix')}\n"
                    f"# Base: {base}\n"
                    f"# Verifier Notes: {notes_text.splitlines()[0] if notes_text else 'none'}\n"
                    "# Apply with: git apply " + f"{fid}.patch\n\n"
                )
                _atomic_write(patches_dir / f"{fid}.patch", header + raw_diff)
                patch_written = True

        status = "patch_written" if patch_written else str(status_info.get("status") or "declined")
        note_md = (
            f"# {fid}: {meta.get('title', 'Security Finding')}\n\n"
            f"- **Status**: `{status}`\n"
            f"- **Base**: `{base}`\n"
            f"- **Apply Check**: `{'PASS' if apply_ok else ('FAIL: ' + apply_err if apply_err else 'N/A')}`\n"
            f"- **Verifier Notes**: {notes_text}\n"
        )
        _atomic_write(patches_dir / f"{fid}.md", note_md)
        row = {
            "id": fid,
            "status": status,
            "base": base,
            "apply_check": apply_ok,
            "patch_file": f"{fid}.patch" if patch_written else None,
            "notes": notes_text,
        }
        index_rows.append(row)
        md_lines.append(f"- **{fid}**: `{status}` (`apply_check={'PASS' if apply_ok else 'FAIL/N/A'}`)")

    _atomic_write(patches_dir / "PATCHES.md", "\n".join(md_lines) + "\n")
    _atomic_write(
        patches_dir / "patches.jsonl",
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in index_rows),
    )
    gitignore = patches_dir.parent / ".gitignore"
    if not gitignore.exists():
        _atomic_write(gitignore, "*\n")

    # Clean up finished patch run directory if properly fenced
    abs_pdir = Path(os.path.abspath(patch_dir))
    if PATCH_DIR_RE.match(abs_pdir.name) and abs_pdir.parent.name == RUN_DIR_NAME:
        shutil.rmtree(abs_pdir, ignore_errors=True)
        try:
            abs_pdir.parent.rmdir()
        except OSError:
            pass

    return {"patches_dir": str(patches_dir), "count": len(index_rows), "items": index_rows}


_FLAG_TO_CMD = {
    "--prepare": "prepare",
    "--open-scratch": "open-scratch",
    "--stage": "stage",
    "--clean-scratch": "clean-scratch",
    "--staged": "show-staged",
    "--show-staged": "show-staged",
    "--keep-notes": "keep-notes",
    "--write-diff": "write-diff",
    "--reset-scratch": "reset-scratch",
    "--remove-scratch": "remove-scratch",
    "--render": "render",
}


def dispatch(argv: list[str]) -> int:
    if not argv:
        raise PatchWorkbenchError("missing subcommand (use --help)")
    norm = list(argv)
    if norm[0] in _FLAG_TO_CMD:
        norm[0] = _FLAG_TO_CMD[norm[0]]

    parser = argparse.ArgumentParser(prog="patch_artifacts.py")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_prep = sub.add_parser("prepare")
    p_prep.add_argument("report_dir")
    p_prep.add_argument("selection")
    p_prep.add_argument("--repo-root", required=True)
    p_prep.add_argument("--base", required=True)

    p_open = sub.add_parser("open-scratch")
    p_open.add_argument("workspace")
    p_open.add_argument("--repo-root", required=True)
    p_open.add_argument("--base", required=True)

    for ws_cmd in ("stage", "clean-scratch", "show-staged", "keep-notes", "write-diff", "reset-scratch", "remove-scratch"):
        p_ws = sub.add_parser(ws_cmd)
        p_ws.add_argument("workspace")

    p_ren = sub.add_parser("render")
    p_ren.add_argument("patch_dir")
    p_ren.add_argument("patches_dir")
    p_ren.add_argument("scan_root")
    p_ren.add_argument("--base", required=True)

    ns = parser.parse_args(norm)
    if ns.cmd == "prepare":
        res = cmd_prepare(Path(ns.report_dir), ns.selection, Path(ns.repo_root), ns.base)
        print(json.dumps(res, ensure_ascii=False))
    elif ns.cmd == "open-scratch":
        res = cmd_open_scratch(Path(ns.workspace), Path(ns.repo_root), ns.base)
        print(json.dumps(res, ensure_ascii=False))
    elif ns.cmd == "stage":
        print(json.dumps(cmd_stage(Path(ns.workspace)), ensure_ascii=False))
    elif ns.cmd == "clean-scratch":
        print(json.dumps(cmd_clean_scratch(Path(ns.workspace)), ensure_ascii=False))
    elif ns.cmd == "show-staged":
        sys.stdout.write(cmd_show_staged(Path(ns.workspace)))
    elif ns.cmd == "keep-notes":
        print(json.dumps(cmd_keep_notes(Path(ns.workspace), sys.stdin.read()), ensure_ascii=False))
    elif ns.cmd == "write-diff":
        print(json.dumps(cmd_write_diff(Path(ns.workspace)), ensure_ascii=False))
    elif ns.cmd == "reset-scratch":
        print(json.dumps(cmd_reset_scratch(Path(ns.workspace)), ensure_ascii=False))
    elif ns.cmd == "remove-scratch":
        print(json.dumps(cmd_remove_scratch(Path(ns.workspace)), ensure_ascii=False))
    elif ns.cmd == "render":
        res = cmd_render(Path(ns.patch_dir), Path(ns.patches_dir), Path(ns.scan_root), ns.base)
        print(json.dumps(res, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    try:
        return dispatch(sys.argv[1:] if argv is None else argv)
    except (PatchWorkbenchError, OSError, ValueError) as exc:
        sys.stderr.write(f"patch_artifacts.py: {exc}\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
