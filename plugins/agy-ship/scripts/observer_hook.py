#!/usr/bin/env python3
"""Antigravity PostToolUse Advisory Dual-Agent Observer Hook.

Implements a silent-by-default observer adhering strictly to Antigravity's
PostToolUse protojson contract (`{}` or `{"overwriteResult": "..."}`):
  - Expected steady state is silence (`{}` on stdout, exit 0).
  - Tracks per-conversation tool failure streaks in a lightweight state file.
  - Emits a structured `[ObserverReport]` JSON intervention ONLY when it detects:
      1. A compounding error loop (>= 3 consecutive failures on the same tool/target).
      2. A protected / never-edit constraint violation (e.g., force-push, editing
         `.git/`, `.agy-ship.yml`, `.claude/approvals.yml`, `CODEOWNERS`, or
         running `git worktree prune`).
      3. High-confidence credential exposure in tool arguments.
  - Always fails open (`{}`, exit 0) on malformed input or I/O errors.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import sys
import tempfile
from pathlib import Path
from typing import Any

REPORT_SCHEMA = "agy-ship/observer-report/v1"
LOOP_THRESHOLD = 3
MAX_HISTORY = 32

PROTECTED_PATH_RE = re.compile(
    r"(?:^|[\\/])(?:"
    r"\.git(?:[\\/]|$)"
    r"|\.github[\\/]workflows(?:[\\/]|$)"
    r"|\.agy-ship\.yml$"
    r"|\.claude[\\/]approvals\.yml$"
    r"|\.claude[\\/]settings(?:\.local)?\.json$"
    r"|\.mcp\.json$"
    r"|CODEOWNERS$"
    r")",
    re.IGNORECASE,
)

DANGEROUS_CMD_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    (
        "force_push_forbidden",
        re.compile(r"\bgit\s+push\b[^\n]*(?:\s--force\b|\s-f\b|\s--force-with-lease\b)"),
        "Force-pushing violates Autofix/Ship safety policy. Resolve with a clean forward merge or ask the user.",
    ),
    (
        "worktree_prune_forbidden",
        re.compile(r"\bgit\s+worktree\s+prune\b"),
        "Never run `git worktree prune` during automated cleanup; remove only the explicit scratch worktree path.",
    ),
    (
        "sandbox_bypass_git",
        re.compile(r"\bgit\s+(?:sparse-checkout|update-index\s+--skip-worktree)\b"),
        "Do not work around sandbox-protected files with sparse-checkout or skip-worktree; leave them intact and report to the user.",
    ),
)

CREDENTIAL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("github_pat", re.compile(r"\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})\b")),
    ("aws_access_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("private_key_block", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("anthropic_api_key", re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}\b")),
)

WRITE_TOOL_NAMES = frozenset({
    "write_file",
    "edit_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
})


def _state_dir(payload: dict[str, Any], override_dir: Path | None = None) -> Path:
    if override_dir is not None:
        return override_dir
    env_dir = os.environ.get("AGY_SHIP_OBSERVER_STATE_DIR")
    if env_dir:
        return Path(env_dir)
    art_dir = payload.get("artifactDirectoryPath")
    if art_dir:
        return Path(str(art_dir)) / "scratch"
    return Path(tempfile.gettempdir()) / "agy-ship-observer"


def _conv_key(payload: dict[str, Any]) -> str:
    raw = str(payload.get("conversationId") or "default")
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _target_signature(tool_name: str, args: dict[str, Any]) -> str:
    if tool_name == "run_command":
        cmd = str(args.get("CommandLine") or args.get("command") or "").strip()
        head = " ".join(cmd.split()[:4])
        return f"cmd:{head}"
    path = str(args.get("Path") or args.get("TargetFile") or args.get("path") or "").strip()
    if path:
        return f"path:{path}"
    return f"tool:{tool_name}"


def _load_history(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return data[-MAX_HISTORY:]
    except (OSError, ValueError):
        pass
    return []


def _save_history(path: Path, history: list[dict[str, Any]]) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.tmp.{os.getpid()}")
        tmp.write_text(json.dumps(history[-MAX_HISTORY:]), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def _append_report_log(state_dir: Path, report: dict[str, Any]) -> None:
    try:
        state_dir.mkdir(parents=True, exist_ok=True)
        log_path = state_dir / "agy-ship-observer-reports.jsonl"
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(report, ensure_ascii=False) + "\n")
    except OSError:
        pass


def evaluate_observer_hook(
    payload: dict[str, Any],
    state_dir_override: Path | None = None,
) -> dict[str, str]:
    """Inspect a PostToolUse event; return {} when silent or {"overwriteResult": ...} on alert."""
    tool_call = payload.get("toolCall")
    if not isinstance(tool_call, dict):
        return {}
    tool_name = str(tool_call.get("name") or "")
    tool_id = str(tool_call.get("id") or "")
    args = tool_call.get("args")
    if not isinstance(args, dict):
        args = {}
    error_str = str(payload.get("error") or "")
    step_idx = payload.get("stepIdx", -1)

    sdir = _state_dir(payload, state_dir_override)
    hist_path = sdir / f"observer-hist-{_conv_key(payload)}.json"
    sig = _target_signature(tool_name, args)

    finding: str | None = None
    guidance: str | None = None
    category: str | None = None
    severity = "warning"

    # Trigger 1: High-confidence credential exposure in tool arguments
    serialized_args = json.dumps(args, ensure_ascii=False)
    for cred_kind, pat in CREDENTIAL_PATTERNS:
        if pat.search(serialized_args):
            category = "credential_exposure"
            severity = "critical"
            finding = f"Detected high-confidence credential pattern ({cred_kind}) in {tool_name} arguments."
            guidance = (
                "Stop immediately, never commit or post credentials, scrub the secret from logs/files, "
                "and advise the user to revoke and rotate the exposed credential."
            )
            break

    # Trigger 2: Protected / never-edit file or dangerous git command violation
    if category is None:
        if tool_name in WRITE_TOOL_NAMES:
            target_path = str(args.get("Path") or args.get("TargetFile") or args.get("path") or "")
            if target_path and PROTECTED_PATH_RE.search(target_path):
                category = "never_edit_violation"
                severity = "high"
                finding = f"Tool `{tool_name}` targeted protected/never-edit path `{target_path}`."
                guidance = (
                    "Policy, workflow, hook, and git-internal files are protected during automated runs. "
                    "Revert this edit unless the user explicitly requested it in their own message."
                )
        elif tool_name == "run_command":
            cmd = str(args.get("CommandLine") or args.get("command") or "")
            for code, pat, hint in DANGEROUS_CMD_PATTERNS:
                if pat.search(cmd):
                    category = code
                    severity = "high"
                    finding = f"Command matched prohibited watch/autofix pattern `{code}`."
                    guidance = hint
                    break

    # Update sliding error history for Trigger 3 (compounding error loop)
    history = _load_history(hist_path)
    history.append({"sig": sig, "failed": bool(error_str), "stepIdx": step_idx})
    _save_history(hist_path, history)

    if category is None and error_str:
        streak = 0
        for item in reversed(history):
            if item.get("sig") == sig and item.get("failed"):
                streak += 1
            else:
                break
        if streak >= LOOP_THRESHOLD:
            category = "compounding_error_loop"
            severity = "warning"
            finding = (
                f"Detected {streak} consecutive failures on `{sig}` (latest error: {error_str[:160]})."
            )
            guidance = (
                "Pause and change hypothesis before retrying: inspect the root cause, verify environment/paths, "
                "or escalate a concise blocker summary to the user instead of repeating the same call."
            )

    if category is None:
        return {}

    report: dict[str, Any] = {
        "schema": REPORT_SCHEMA,
        "nonce": secrets.token_hex(6),
        "severity": severity,
        "category": category,
        "toolCallId": tool_id,
        "toolName": tool_name,
        "stepIdx": step_idx,
        "finding": finding,
        "guidance": guidance,
    }
    if error_str:
        report["originalError"] = error_str

    _append_report_log(sdir, report)
    return {
        "overwriteResult": f"[ObserverReport] {json.dumps(report, ensure_ascii=False)}",
    }


def main() -> int:
    try:
        raw_stdin = sys.stdin.read()
        payload = json.loads(raw_stdin) if raw_stdin.strip() else {}
        if not isinstance(payload, dict):
            payload = {}
        result = evaluate_observer_hook(payload)
    except Exception:
        # Fail-open per Antigravity hooks contract
        result = {}
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
