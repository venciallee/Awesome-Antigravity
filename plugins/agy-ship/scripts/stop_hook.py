#!/usr/bin/env python3
"""Antigravity Stop Hook for session-isolated Ralph-Loop continuation.

Implements the strict Antigravity Stop hook protojson contract:
  - Reads camelCase JSON payload on stdin (`conversationId`, `transcriptPath`,
    `cwd`, `workspacePaths`, `terminationReason`, `continuationActive`, `executionNum`).
  - Emits ONLY valid protojson keys on stdout:
      {"decision": "continue", "reason": "..."}   to re-enter the loop
      {"decision": "stop"}                        to allow clean termination
  - Respects `terminationReason != "NO_TOOL_CALL"` (never overrides user cancel,
    errors, or invocation/token budget exhaustion).
  - Respects `continuationActive` to prevent single-turn infinite continuation
    unless the state file explicitly opts into `allow_chained_continuations: true`
    (still bounded by `max_iterations` and `max_continuations_per_turn`).
  - Enforces session isolation on `.agy-ship/ralph-loop.local.md` and literal
    `<promise>...</promise>` matching (glob chars `*`, `?`, `[` matched literally).
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

PROMISE_RE = re.compile(r"<promise>(.*?)</promise>", re.DOTALL)
STATE_REL_PATH = Path(".agy-ship") / "ralph-loop.local.md"
DEFAULT_MAX_CONTINUATIONS_PER_TURN = 10


def _parse_frontmatter(lines: list[str]) -> tuple[dict[str, str], str] | None:
    dashes = [i for i, ln in enumerate(lines) if ln == "---"]
    if len(dashes) < 2:
        return None
    fm: dict[str, str] = {}
    for ln in lines[dashes[0] + 1 : dashes[1]]:
        if ":" not in ln:
            continue
        k, v = ln.split(":", 1)
        val = v.strip()
        if len(val) >= 2 and val.startswith('"') and val.endswith('"'):
            val = val[1:-1]
        fm[k.strip()] = val
    body = "\n".join(lines[dashes[1] + 1 :]).strip("\n")
    return fm, body


def _extract_last_assistant_text(transcript_path: Path) -> tuple[bool, str]:
    """Read up to the last 100 assistant JSONL entries and return (ok, last_text)."""
    if not transcript_path.is_file():
        return False, ""
    try:
        raw_lines = transcript_path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return False, ""

    candidate_lines = [ln for ln in raw_lines if ln.strip()]
    assistant_texts: list[str] = []
    # Scan only the last 200 non-empty entries to bound work on long transcripts
    for ln in candidate_lines[-200:]:
        try:
            obj = json.loads(ln)
        except ValueError:
            return False, ""
        if not isinstance(obj, dict):
            continue
        # Support both Anthropic/JSONL {"role":"assistant","message":{"content":[...]}}
        # and generic Antigravity transcript entries {"role":"assistant","text":"..."} / {"type":"assistant",...}
        role = obj.get("role") or obj.get("author") or ""
        msg = obj.get("message") if isinstance(obj.get("message"), dict) else {}
        if not role and isinstance(msg, dict):
            role = msg.get("role") or ""
        if role not in ("assistant", "model"):
            continue
        content = msg.get("content") if isinstance(msg, dict) else None
        if isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    assistant_texts.append(str(block.get("text", "")))
        elif isinstance(obj.get("content"), str):
            assistant_texts.append(obj["content"])
        elif isinstance(obj.get("text"), str):
            assistant_texts.append(obj["text"])

    if not assistant_texts:
        return False, ""
    return True, assistant_texts[-100:][-1]


def _resolve_state_file(payload: dict[str, Any], override: Path | None = None) -> Path:
    if override is not None:
        return override
    env_override = os.environ.get("AGY_SHIP_RALPH_STATE_FILE")
    if env_override:
        return Path(env_override)
    cwd = payload.get("cwd")
    if not cwd:
        workspaces = payload.get("workspacePaths")
        if isinstance(workspaces, list) and workspaces:
            cwd = workspaces[0]
    base = Path(str(cwd)) if cwd else Path.cwd()
    return base / STATE_REL_PATH


def evaluate_stop_hook(
    payload: dict[str, Any],
    state_file: Path | None = None,
) -> dict[str, str]:
    """Evaluate Antigravity Stop hook input and return strict protojson result."""
    # 1. Never override non-normal termination reasons (cancel, error, budget caps)
    term_reason = str(payload.get("terminationReason") or "")
    if term_reason and term_reason != "NO_TOOL_CALL":
        return {"decision": "stop"}

    sf = _resolve_state_file(payload, state_file)
    if not sf.is_file():
        return {"decision": "stop"}

    try:
        raw = sf.read_text(encoding="utf-8")
    except OSError:
        return {"decision": "stop"}

    parsed = _parse_frontmatter(raw.splitlines())
    if parsed is None:
        sf.unlink(missing_ok=True)
        return {"decision": "stop"}
    fm, prompt_body = parsed

    # 2. Session isolation: never block or modify another conversation's state file
    state_session = fm.get("session_id", "")
    hook_session = str(payload.get("conversationId") or payload.get("session_id") or "")
    if state_session and state_session != hook_session:
        return {"decision": "stop"}

    # 3. Respect Antigravity continuationActive guard to avoid runaway single-turn loops
    continuation_active = bool(payload.get("continuationActive", False))
    allow_chained = fm.get("allow_chained_continuations", "false").lower() == "true"
    exec_num = payload.get("executionNum", 0)
    max_per_turn_s = fm.get("max_continuations_per_turn", str(DEFAULT_MAX_CONTINUATIONS_PER_TURN))
    max_per_turn = int(max_per_turn_s) if max_per_turn_s.isdigit() else DEFAULT_MAX_CONTINUATIONS_PER_TURN
    if continuation_active and (not allow_chained or (isinstance(exec_num, int) and exec_num >= max_per_turn)):
        return {"decision": "stop"}

    # 4. Validate numeric counters
    iter_s = fm.get("iteration", "")
    max_iter_s = fm.get("max_iterations", "")
    if not iter_s.isdigit() or not max_iter_s.isdigit():
        sf.unlink(missing_ok=True)
        return {"decision": "stop"}
    iteration = int(iter_s)
    max_iterations = int(max_iter_s)

    if max_iterations > 0 and iteration >= max_iterations:
        sf.unlink(missing_ok=True)
        return {"decision": "stop"}

    # 5. Inspect transcript and check literal <promise> completion tag
    transcript_str = str(payload.get("transcriptPath") or payload.get("transcript_path") or "")
    if not transcript_str:
        sf.unlink(missing_ok=True)
        return {"decision": "stop"}
    ok, last_text = _extract_last_assistant_text(Path(transcript_str))
    if not ok:
        sf.unlink(missing_ok=True)
        return {"decision": "stop"}

    promise = fm.get("completion_promise", "")
    if promise and promise != "null":
        m = PROMISE_RE.search(last_text)
        extracted = " ".join(m.group(1).split()) if m else ""
        if extracted and extracted == promise:
            sf.unlink(missing_ok=True)
            return {"decision": "stop"}

    if not prompt_body.strip():
        sf.unlink(missing_ok=True)
        return {"decision": "stop"}

    # 6. Atomically increment iteration and return strict protojson {"decision": "continue", "reason": ...}
    next_iter = iteration + 1
    updated = re.sub(r"^iteration: .*", f"iteration: {next_iter}", raw, count=1, flags=re.MULTILINE)
    tmp = sf.with_name(f"{sf.name}.tmp.{os.getpid()}")
    tmp.write_text(updated, encoding="utf-8")
    os.replace(tmp, sf)

    if promise and promise != "null":
        header = (
            f"Ralph iteration {next_iter} | To stop: output <promise>{promise}</promise> "
            "(ONLY when the statement is TRUE - do not fabricate completion)."
        )
    else:
        header = f"Ralph iteration {next_iter} | No completion promise set."

    return {
        "decision": "continue",
        "reason": f"{header}\n\n{prompt_body}",
    }


def main() -> int:
    try:
        raw_stdin = sys.stdin.read()
        payload = json.loads(raw_stdin) if raw_stdin.strip() else {}
        if not isinstance(payload, dict):
            payload = {}
        result = evaluate_stop_hook(payload)
    except Exception:
        # Fail-open per Antigravity hooks contract
        result = {"decision": "stop"}
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
