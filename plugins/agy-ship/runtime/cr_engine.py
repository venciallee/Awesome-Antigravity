#!/usr/bin/env python3
"""
AGY Ship Track A — Deterministic Code Review & Adversarial Panel Runtime Engine.

Stdlib-only Python 3.9+ implementation providing:
  1. Anti-injection fencing (`fence`), deterministic FNV-1a retry jitter (`jitter_of`),
     component sizing (`compute_component_plan`), and runtime agent budgeting (`panels_affordable`).
  2. Model x Effort routing table (`RE_ROUTING_TABLE`), dynamic finder budgeting (`finder_budget`),
     finding-limit clamping (`clamp_max_findings`), and Ultrareview diff-size limits (`check_ultrareview_limits`).
  3. Multi-stack Angle D pitfall catalogs & stack detection for Go, Android/Kotlin,
     iOS/Swift, Rust, TypeScript, and Harness/Agent/Dual-Agent codebases.
  4. Strict structured findings validation (`validate_report_findings`).
  5. Code-computed adversarial 3-lens panel arbitration: 4-question gate (`verdict_of`),
     panel tally (`tally_panel`), exhaustive 2/3 early-stopping (`settled_by`),
     floor-only median severity grading (`grade_confirmed`), and async `panel_of` / `panel_at_once`.
  6. Shadow-clone sanitization (`create_sanitized_shadow_clone`) stripping repository
     instruction files (`.claude/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude-security/`)
     to emulate `omitClaudeMd: true`.
  7. Inline PR comment buffering, secret redaction, and 4-tuple deduplication (`InlineCommentBuffer`).
"""

from __future__ import annotations

import asyncio
import json
import math
import re
import shutil
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal, Optional, Sequence

# =============================================================================
# 1. Constants & Configuration Tables
# =============================================================================

CHANGE_SHAPES: dict[str, dict[str, Any]] = {
    "low": {"lensed": False, "boundary": False, "effort": "medium"},
    "medium": {"lensed": False, "boundary": True, "effort": "high"},
    "high": {"lensed": True, "boundary": True, "effort": "xhigh"},
}

FILES_PER_GROUP: int = 25
COMPONENT_STEPS: tuple[tuple[float, int], ...] = (
    (100, 8),
    (500, 16),
    (2000, 24),
    (10000, 32),
    (math.inf, 48),
)
PANEL_VOTER_COUNT: int = 3
PANEL_KEEP_QUORUM: int = 2
MOST_PANELS_AT_ONCE: int = 2
FEWEST_AGENTS_FOR_PANELS_AT_ONCE: int = 4
RUNTIME_AGENT_CAP: int = 1000
RETRY_RESERVE: int = 100
RETRY_BACKOFF_MS: tuple[int, ...] = (8000, 25000, 90000, 180000)
STALL_MS: int = 600000
PROSE_CAP: int = 400

SEVERITIES: tuple[str, ...] = ("CRITICAL", "HIGH", "MEDIUM", "LOW")
SEVERITY_RANK: dict[str, int] = {
    word: len(SEVERITIES) - idx for idx, word in enumerate(SEVERITIES)
}
CONFIDENCE_RANK: dict[str, int] = {"HIGH": 3, "MEDIUM": 2, "LOW": 1}
LENSES: tuple[str, ...] = ("REACHABILITY", "IMPACT", "DEFENSES")
QUESTIONS: tuple[str, ...] = ("present", "ships", "reachable", "gain")

SE_TOOL_MAX_FINDINGS: int = 32
ULTRAREVIEW_DEFAULT_MAX_FILES: int = 500
ULTRAREVIEW_DEFAULT_MAX_LINES: int = 8000
ULTRAREVIEW_CLIENT_WAIT_DEFAULT_MIN: int = 45
ULTRAREVIEW_CLIENT_WAIT_MIN: int = 30
ULTRAREVIEW_CLIENT_WAIT_MAX: int = 55
ULTRAREVIEW_ENTITLEMENT_REASONS: tuple[str, ...] = (
    "config_unavailable",
    "kill_switch",
    "third_party_provider",
    "remote_environment",
    "non_first_party_base_url",
    "entitlement",
)
RI_PRELOAD_FALLBACK_MODELS: frozenset[str] = frozenset(
    {"claude-opus-4-8", "claude-opus-5"}
)
LI_LOW_VARIANT_LABELS: dict[str, str] = {
    "claude-sonnet-5": "sonnet5",
    "claude-opus-4-8": "hc10",
}

SHADOW_STRIP_DIRS: frozenset[str] = frozenset(
    {".claude", ".claude-security", ".git"}
)
SHADOW_STRIP_FILES: frozenset[str] = frozenset(
    {"CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"}
)


@dataclass(frozen=True)
class CellRoute:
    cell: str
    model_effort: str = "typed"
    finder_budget_hint: bool = False
    measured_external: bool = False


_PI = CellRoute(cell="low", model_effort="typed", finder_budget_hint=False)


def _D(
    cell: str, *, finder_budget_hint: bool = False, measured_external: bool = False
) -> CellRoute:
    return CellRoute(
        cell=cell,
        model_effort="typed",
        finder_budget_hint=finder_budget_hint,
        measured_external=measured_external,
    )


_AO_DEFAULT: dict[str, CellRoute] = {
    "low": _PI,
    "medium": _D("o48-high-v1", measured_external=True),
    "high": _D("o48-high-v1", measured_external=True),
    "xhigh": _D("o48-xhigh-v1", measured_external=True),
    "max": _D("max"),
}

_OI_OPUS_5: dict[str, CellRoute] = {
    **_AO_DEFAULT,
    "medium": _D("o5-bmin", measured_external=True),
    "high": _D("o5-bmin", measured_external=True),
}

RE_ROUTING_TABLE: dict[str, dict[str, CellRoute]] = {
    "default": _AO_DEFAULT,
    "claude-sonnet-5": {
        "low": CellRoute(
            cell="low-sonnet5", model_effort="medium", finder_budget_hint=False
        ),
        "medium": _D("medium"),
        "high": _D("high", finder_budget_hint=True),
        "xhigh": _D("xhigh", finder_budget_hint=True),
        "max": _D("max", finder_budget_hint=True),
    },
    "claude-opus-4-8": {
        "low": _D("o48-low-v1", measured_external=True),
        "medium": _D("o48-med-v1", measured_external=True),
        "high": _D("o48-high-v1", measured_external=True),
        "xhigh": _D("o48-xhigh-v1", measured_external=True),
        "max": _D("max"),
    },
    "claude-opus-5": _OI_OPUS_5,
}


# =============================================================================
# 2. Multi-Stack Angle D Pitfall Catalogs
# =============================================================================

STACK_ANGLE_D_PITFALLS: dict[str, tuple[str, ...]] = {
    "go": (
        "nil-map writes causing runtime panic",
        "goroutine leaks from unbuffered/unclosed channels or missing context cancellation",
        "defer inside loops retaining file descriptors/locks until function exit",
        "slice aliasing after append() mutating caller backing arrays",
        "typed-nil interface trap (non-nil interface wrapping nil concrete pointer)",
        "unchecked error returns or ignored Close() errors on writable handles",
        "copying sync.Mutex / sync.WaitGroup by value or lock-order inversions",
        "loop-variable capture in closures on Go < 1.22",
    ),
    "android-kotlin": (
        "GlobalScope or unmanaged CoroutineScope leaking work past ViewModel/Lifecycle destruction",
        "catching Exception/Throwable and swallowing CancellationException (breaks structured concurrency)",
        "Jetpack Compose state mutation during composition, missing remember/LaunchedEffect keys, or unstable lambdas causing recomposition loops",
        "blocking disk/network/Room I/O executed on Dispatchers.Main",
        "Fragment view-binding references not cleared in onDestroyView",
        "nullable Java interop platform types (!) dereferenced without null checks",
        "missing ProGuard/R8 @Keep rules for reflection/serialization models",
    ),
    "ios-swift": (
        "strong reference cycles in escaping closures, Task blocks, or Combine sinks missing [weak self]",
        "UIKit/SwiftUI UI mutations off @MainActor causing undefined behavior or purple runtime warnings",
        "Task.detached dropping structured parent cancellation and actor isolation",
        "force-unwraps (!), try!, or as! on external/network/user payloads",
        "Swift 6 Sendable violations or unsynchronized mutable state across actor boundaries",
        "CoreData/SwiftData NSManagedObject accessed across queues/contexts",
        "unbounded URLSession/FileHandle resources or missing cancellation on view disappear",
    ),
    "rust": (
        "unsafe blocks violating aliasing (&mut), alignment, lifetime, or FFI null/UTF-8 soundness invariants",
        "unwrap()/expect()/indexing panics reachable from untrusted input in server/library code",
        "holding std::sync::MutexGuard or RefCell borrow across .await points (deadlock/Send failure)",
        "blocking filesystem/CPU calls executed directly on async executor worker threads",
        "silent integer wrap-around in release builds (missing checked_*/saturating_* arithmetic)",
        "panicking inside Drop causing process abort during unwinding",
        "unbounded allocation from untrusted length prefixes during deserialization",
    ),
    "typescript": (
        "falsy-zero / empty-string bugs using || instead of ?? or truthy checks on 0/''",
        "loose == coercion or NaN comparisons breaking boundary guards",
        "missing await on async calls or unhandled Promise rejections",
        "unsafe `as` type assertions or `any` bypassing runtime schema validation at I/O boundaries",
        "prototype pollution via unguarded dynamic object indexing (__proto__, constructor, prototype)",
        "React stale closures, missing useEffect dependencies, or uncancelled async fetches racing on unmount",
        "long-lived objects built from closures capturing large enclosing scopes (memory leak)",
    ),
    "harness-agent": (
        "untrusted repository/PR content concatenated into prompts without fence() control-char and tag-breakout escaping",
        "relying on fail-open hooks for security/permission enforcement instead of fail-closed MCP/CI gates",
        "shared mutable workspace across parallel agents without isolated git worktrees or sanitized /tmp shadow clones",
        "TOCTOU race between PR review/approval and merge/push without expectedHeadOid verification",
        "Dual-Agent observer spamming non-actionable noise or self-verifying with shared reasoning instead of blind verification",
        "Persistent Agent infinite wake/retry storms, missing exponential backoff, or missing crash-recovery wake rollback",
        "unverified eval harness edits (missing SHA256 approval gate) or held-out test leakage into analyzer prompts",
    ),
}

_STACK_EXTENSION_MAP: dict[str, str] = {
    ".go": "go",
    ".kt": "android-kotlin",
    ".kts": "android-kotlin",
    ".java": "android-kotlin",
    ".swift": "ios-swift",
    ".m": "ios-swift",
    ".mm": "ios-swift",
    ".rs": "rust",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".js": "typescript",
    ".jsx": "typescript",
}

_HARNESS_PATH_RE = re.compile(
    r"(?:^|/)(?:hooks\.json|mcp_config\.json|plugin\.json|SKILL\.md|workflows/|agents/|harness|steward|autofix|hillclimb|approvals\.yml|agy-ship\.yml)",
    re.IGNORECASE,
)


def detect_stacks_from_paths(paths: Sequence[str]) -> tuple[str, ...]:
    """Infer ordered stack keys from changed repository-relative file paths."""
    detected: list[str] = []
    seen: set[str] = set()
    for raw in paths:
        norm = str(raw).replace("\\", "/").strip()
        if not norm:
            continue
        ext = Path(norm).suffix.lower()
        stack = _STACK_EXTENSION_MAP.get(ext)
        if stack and stack not in seen:
            seen.add(stack)
            detected.append(stack)
        if _HARNESS_PATH_RE.search(norm) and "harness-agent" not in seen:
            seen.add("harness-agent")
            detected.append("harness-agent")
    return tuple(detected)


def build_angle_d_prompt(paths: Sequence[str]) -> str:
    """Build an Angle D language-pitfall prompt augmented with detected stack pitfalls."""
    base = (
        "### Angle D — language-pitfall specialist\n\n"
        "Scan for the classic pitfalls of the diff's language/framework — for example:\n"
        "JS falsy-zero, `==` coercion, closure-captured loop var; Python mutable default\n"
        "args, late-binding closures; Go nil-map write, range-var capture; SQL injection;\n"
        "timezone/DST drift; float equality. Flag any instance the diff introduces."
    )
    stacks = detect_stacks_from_paths(paths)
    if not stacks:
        return base
    sections = [base, "\n\nStack-specific checks for detected files:"]
    for stack in stacks:
        bullets = "\n".join(f"- {item}" for item in STACK_ANGLE_D_PITFALLS[stack])
        sections.append(f"\n**{stack}**:\n{bullets}")
    return "".join(sections)


# =============================================================================
# 3. Anti-Injection Fence, Shadow Clone, Jitter, Sizing & Budgets
# =============================================================================

_UNTRUSTED_TAG_RE = re.compile(r"<(?=\s*(?:/\s*)?untrusted-)", re.IGNORECASE)
_OUTSIDE_ROOT_RE = re.compile(r"^(/|~|[a-zA-Z]:|[a-zA-Z][a-zA-Z0-9+.-]*:/)")


def fence(text: Any) -> str:
    """
    Escapes Unicode Cc control characters (except \\t, \\n, \\r) plus \\u2028/\\u2029 as \\u{hex},
    and neutralizes `<untrusted-...` / `</untrusted-...` fence breakouts to `&lt;`.
    """
    raw = "" if text is None else str(text)
    escaped_chars: list[str] = []
    for ch in raw:
        cp = ord(ch)
        if ch not in ("\t", "\n", "\r") and (
            unicodedata.category(ch) == "Cc" or cp in (0x2028, 0x2029)
        ):
            escaped_chars.append(f"\\u{{{cp:x}}}")
        else:
            escaped_chars.append(ch)
    cleaned = "".join(escaped_chars)
    return _UNTRUSTED_TAG_RE.sub("&lt;", cleaned)


def create_sanitized_shadow_clone(
    repo_root: str | Path,
    dest_dir: str | Path,
) -> dict[str, Any]:
    """
    Create a read-only shadow copy of `repo_root` at `dest_dir` with repository instruction
    files stripped (`.claude/`, `.claude-security/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`)
    to emulate `omitClaudeMd: true` for untrusted adversarial verification.
    """
    src = Path(repo_root).resolve()
    dst = Path(dest_dir).resolve()
    if not src.is_dir():
        raise FileNotFoundError(f"Repository root does not exist: {src}")
    if dst.exists():
        shutil.rmtree(dst)

    stripped: list[str] = []

    def _ignore(directory: str, entries: list[str]) -> set[str]:
        ignored: set[str] = set()
        rel_dir = Path(directory).resolve().relative_to(src)
        for name in entries:
            full = Path(directory) / name
            rel = str(rel_dir / name) if str(rel_dir) != "." else name
            if name in SHADOW_STRIP_DIRS or name in SHADOW_STRIP_FILES:
                ignored.add(name)
                if name != ".git":
                    stripped.append(rel.replace("\\", "/"))
            elif full.is_symlink():
                # Never dereference symlinks that could point outside the repository
                ignored.add(name)
                stripped.append(rel.replace("\\", "/"))
        return ignored

    shutil.copytree(src, dst, ignore=_ignore, symlinks=False)
    return {
        "shadow_root": str(dst),
        "stripped": sorted(stripped),
    }


def one_line(text: Any) -> str:
    return re.sub(r"[\r\n\t]", " ", "" if text is None else str(text))


def cut_at(text: str, cap: int) -> str:
    if len(text) <= cap:
        return text
    kept = text[:cap]
    if kept and 0xD800 <= ord(kept[-1]) <= 0xDBFF:
        kept = kept[:-1]
    return f"{kept}...[+{len(text) - len(kept)} chars]"


def prose(text: Any, cap: int = PROSE_CAP) -> str:
    return cut_at(one_line(str("" if text is None else text).strip()), cap)


def jitter_of(label: str) -> float:
    """Deterministic FNV-1a 32-bit hash jitter in [0.0, 1.0)."""
    h = 0x811C9DC5
    for ch in label:
        h = ((h ^ ord(ch)) * 0x01000193) & 0xFFFFFFFF
    return h / (2**32)


def retry_delay_ms(retry_index: int, label: str, budget_spent: bool = False) -> int:
    if budget_spent:
        return 0
    base = RETRY_BACKOFF_MS[retry_index]
    return math.floor(base * (0.5 + jitter_of(label)) + 0.5)


def panels_affordable(spent: int) -> int:
    return max(0, (RUNTIME_AGENT_CAP - RETRY_RESERVE - spent) // PANEL_VOTER_COUNT)


@dataclass(frozen=True)
class ComponentPlan:
    sized: bool
    max_components: int
    target_components: int | None
    component_files: int
    brief_asked: int
    shared_asked: int = 2000


def compute_component_plan(
    target_files: int | None,
    effort: Literal["low", "medium", "high"],
    *,
    change_scan_high: bool = False,
    scope_collapsed: bool = False,
) -> ComponentPlan:
    low = (effort == "low") or scope_collapsed
    wide = effort == "high"
    sized = (not low) and (target_files is not None)
    max_components = (
        48 if sized else 8 if change_scan_high else 24 if wide else 12
    )
    if not sized or target_files is None:
        target_components = None
        component_files = FILES_PER_GROUP
    else:
        step_cap = next(cap for limit, cap in COMPONENT_STEPS if target_files <= limit)
        raw_target = min(
            max_components,
            math.ceil(target_files / 5),
            step_cap * (2 if wide else 1),
        )
        target_components = max(1, raw_target)
        component_files = max(1, math.ceil(target_files / target_components))
    brief_asked = (
        600
        if (sized and target_components is not None and target_components > 24)
        else 1200
    )
    return ComponentPlan(
        sized=sized,
        max_components=max_components,
        target_components=target_components,
        component_files=component_files,
        brief_asked=brief_asked,
    )


def resolve_model_family(
    model_name: str | None, *, is_skill_preload: bool = False
) -> str:
    family = model_name if (model_name and model_name in RE_ROUTING_TABLE) else "default"
    if is_skill_preload and family in RI_PRELOAD_FALLBACK_MODELS:
        return "default"
    return family


def resolve_cell(
    model_name: str | None,
    effort: Literal["low", "medium", "high", "xhigh", "max"],
    *,
    is_skill_preload: bool = False,
) -> tuple[str, CellRoute]:
    family = resolve_model_family(model_name, is_skill_preload=is_skill_preload)
    return family, RE_ROUTING_TABLE[family][effort]


def threaded_effort(family: str, effort: str) -> str:
    route = RE_ROUTING_TABLE[family][effort]
    return effort if route.model_effort == "typed" else route.model_effort


def finder_budget(diff_lines: int) -> int:
    if diff_lines <= 0:
        raise ValueError("diff_lines must be > 0")
    return max(2, min(8, math.ceil(diff_lines / 150)))


def clamp_max_findings(
    asked: int | Literal["all", "default"] | None,
    cell: str,
    uses_report_findings_tool: bool,
) -> int | Literal["all"] | None:
    effective = None if asked == "default" else asked
    if cell == "low-sonnet5":
        return None
    if (uses_report_findings_tool or cell == "o5-bmin") and (
        effective == "all"
        or (isinstance(effective, int) and effective > SE_TOOL_MAX_FINDINGS)
    ):
        return SE_TOOL_MAX_FINDINGS
    return effective


def resolve_ultrareview_limits(
    config: dict[str, Any] | None = None,
) -> tuple[int, int]:
    """Returns (max_files, max_lines) defaulting to (500, 8000), honoring finite positive overrides."""
    cfg = config if isinstance(config, dict) else {}

    def _pick(raw: Any, default: int) -> int:
        if (
            not isinstance(raw, bool)
            and isinstance(raw, (int, float))
            and math.isfinite(raw)
            and raw > 0
        ):
            return math.floor(raw)
        return default

    return (
        _pick(cfg.get("max_diff_files"), ULTRAREVIEW_DEFAULT_MAX_FILES),
        _pick(cfg.get("max_diff_lines"), ULTRAREVIEW_DEFAULT_MAX_LINES),
    )


def check_ultrareview_limits(
    files_count: int,
    lines_changed: int,
    *,
    config: dict[str, Any] | None = None,
    mode: Literal["pr", "branch"] = "pr",
) -> dict[str, Any]:
    max_files, max_lines = resolve_ultrareview_limits(config)
    if files_count > max_files or lines_changed > max_lines:
        reason = "pr_diff_too_large" if mode == "pr" else "local_diff_too_large"
        return {
            "ok": False,
            "reason": reason,
            "files": files_count,
            "lines": lines_changed,
            "max_files": max_files,
            "max_lines": max_lines,
        }
    return {
        "ok": True,
        "files": files_count,
        "lines": lines_changed,
        "max_files": max_files,
        "max_lines": max_lines,
    }


# =============================================================================
# 4. Strict Dataclasses & Validators (`report_findings`)
# =============================================================================

VALID_EFFORTS = frozenset({"low", "medium", "high", "xhigh", "max"})
VALID_REPORT_VERDICTS = frozenset({"CONFIRMED", "PLAUSIBLE"})
VALID_OUTCOMES = frozenset({"fixed", "skipped", "no_change_needed"})
_INPUT_KEYS = frozenset({"level", "findings"})


class SchemaValidationError(ValueError):
    """Raised when a payload violates strict tool / workflow schema contracts."""


@dataclass(frozen=True)
class ReportFinding:
    file: str
    summary: str
    failure_scenario: str
    line: int | None = None
    short_summary: str | None = None
    category: str | None = None
    verdict: Literal["CONFIRMED", "PLAUSIBLE"] | None = None
    outcome: Literal["fixed", "skipped", "no_change_needed"] | None = None


@dataclass(frozen=True)
class ReportFindingsInput:
    findings: tuple[ReportFinding, ...]
    level: Literal["low", "medium", "high", "xhigh", "max"] | None = None


@dataclass(frozen=True)
class ReportFindingsOutput:
    count: int
    findings: tuple[ReportFinding, ...]
    level: Literal["low", "medium", "high", "xhigh", "max"] | None = None

    def to_tool_result_text(self) -> str:
        if self.count == 0:
            return "No findings reported."
        noun = "finding" if self.count == 1 else "findings"
        return f"{self.count} {noun} reported."


def validate_report_findings(payload: dict[str, Any]) -> ReportFindingsInput:
    if not isinstance(payload, dict):
        raise SchemaValidationError("report_findings input must be an object")
    extra_top = set(payload.keys()) - _INPUT_KEYS
    if extra_top:
        raise SchemaValidationError(
            f"Unexpected top-level keys (strictObject): {sorted(extra_top)}"
        )
    if "findings" not in payload or not isinstance(payload["findings"], list):
        raise SchemaValidationError("findings must be an array")
    if len(payload["findings"]) > SE_TOOL_MAX_FINDINGS:
        raise SchemaValidationError(
            f"findings exceeds max({SE_TOOL_MAX_FINDINGS}): got {len(payload['findings'])}"
        )

    level = payload.get("level")
    if level is not None and level not in VALID_EFFORTS:
        raise SchemaValidationError(f"Invalid level: {level!r}")

    parsed: list[ReportFinding] = []
    for idx, item in enumerate(payload["findings"]):
        if not isinstance(item, dict):
            raise SchemaValidationError(f"findings[{idx}] must be an object")
        for req in ("file", "summary", "failure_scenario"):
            if req not in item or not isinstance(item[req], str):
                raise SchemaValidationError(f"findings[{idx}].{req} must be a string")
        line = item.get("line")
        if line is not None and (isinstance(line, bool) or not isinstance(line, int)):
            raise SchemaValidationError(f"findings[{idx}].line must be an integer")
        short_summary = item.get("short_summary")
        if short_summary is not None:
            if not isinstance(short_summary, str) or len(short_summary) > 60:
                raise SchemaValidationError(
                    f"findings[{idx}].short_summary must be a string <= 60 chars"
                )
        category = item.get("category")
        if category is not None:
            if not isinstance(category, str) or len(category) > 40:
                raise SchemaValidationError(
                    f"findings[{idx}].category must be a string <= 40 chars"
                )
        verdict = item.get("verdict")
        if verdict is not None and verdict not in VALID_REPORT_VERDICTS:
            raise SchemaValidationError(f"findings[{idx}].verdict invalid: {verdict!r}")
        outcome = item.get("outcome")
        if outcome is not None and outcome not in VALID_OUTCOMES:
            raise SchemaValidationError(f"findings[{idx}].outcome invalid: {outcome!r}")
        parsed.append(
            ReportFinding(
                file=item["file"],
                line=line,
                summary=item["summary"],
                short_summary=short_summary,
                failure_scenario=item["failure_scenario"],
                category=category,
                verdict=verdict,
                outcome=outcome,
            )
        )
    return ReportFindingsInput(findings=tuple(parsed), level=level)


# =============================================================================
# 5. Adversarial Panel Arbitration & Async Orchestration
# =============================================================================


def verdicts_for_mode(range_mode: bool) -> tuple[str, ...]:
    base = (
        ("TRUE_POSITIVE", "FALSE_POSITIVE", "PREDATES_CHANGE")
        if range_mode
        else ("TRUE_POSITIVE", "FALSE_POSITIVE")
    )
    return base + ("COULD_NOT_READ",)


def has_traversal(path: Any) -> bool:
    return any(
        seg.strip() == ".." for seg in re.split(r"[\\/]", "" if path is None else str(path))
    )


def outside_root(path: str) -> bool:
    return bool(_OUTSIDE_ROOT_RE.match(path))


def unrooted(path: str, scan_root: str) -> str:
    root_slashed = scan_root.replace("\\", "/").rstrip("/")
    slashed = path.replace("\\", "/")
    folded = re.sub(r"^[A-Za-z]:", lambda m: m.group(0).lower(), slashed)
    root_folded = re.sub(r"^[A-Za-z]:", lambda m: m.group(0).lower(), root_slashed)
    if (
        root_slashed
        and root_slashed != "."
        and (folded == root_folded or folded.startswith(root_folded + "/"))
    ):
        return slashed[len(root_slashed) :].lstrip("/")
    return slashed


def folded_path(path: Any, scan_root: str) -> str:
    written = ("" if path is None else str(path)).strip()
    if has_traversal(written):
        return written
    s = unrooted(written, scan_root)
    prefix = "/" if s.startswith("/") else ""
    parts = [part for part in s.split("/") if part not in ("", ".")]
    return prefix + "/".join(parts)


def account_path(path: Any, scan_root: str) -> str | None:
    if not isinstance(path, str) or re.search(r"[\r\n\t]", path) or len(path) > PROSE_CAP:
        return None
    fp = folded_path(path, scan_root)
    fp = re.sub(r"^(\.?/)+", "", fp).rstrip("/")
    fp = re.sub(r"(/+(\*+|\.))+$", "", fp)
    if fp in ("", ".") or re.fullmatch(r"\*+", fp) or fp.startswith("**/") or has_traversal(fp):
        return None
    return fp


@dataclass(frozen=True)
class QuestionAnswer:
    answer: Literal["YES", "NO"]
    at: str


@dataclass(frozen=True)
class VoteRecord:
    lens: str
    verdict: str
    reasoning: str = ""
    severity: str | None = None
    answers: dict[str, QuestionAnswer] = field(default_factory=dict)
    said: str | None = None
    unopened_file: str | None = None
    turned_away: str | None = None


@dataclass
class CandidateFinding:
    cid: str
    rank: int
    file: str
    line: int
    cwe_id: str
    severity: str
    confidence: str
    title: str
    rationale: str


@dataclass
class PanelState:
    true: int
    false: int
    voters: int
    unasked: int = 0
    predates: int | None = None


@dataclass
class PanelResult:
    candidate: CandidateFinding
    panel: PanelState
    kept: bool
    older: bool
    continued: bool
    predates: bool
    votes: list[VoteRecord]
    uncounted: list[VoteRecord] = field(default_factory=list)
    severity_audit: dict[str, str] | None = None


def answers_of(raw_answer: dict[str, Any]) -> dict[str, QuestionAnswer]:
    out: dict[str, QuestionAnswer] = {}
    for q in QUESTIONS:
        given = raw_answer.get(q)
        if not isinstance(given, dict):
            given = {}
        ans: Literal["YES", "NO"] = "YES" if given.get("answer") == "YES" else "NO"
        at_raw = given.get("at")
        out[q] = QuestionAnswer(
            answer=ans, at=prose(at_raw if isinstance(at_raw, str) else "")
        )
    return out


def verdict_of(
    raw_answer: dict[str, Any],
    *,
    scan_root: str,
    range_mode: bool = False,
) -> dict[str, Any]:
    valid_verdicts = verdicts_for_mode(range_mode)
    word = raw_answer.get("verdict")
    word = word if word in valid_verdicts else "FALSE_POSITIVE"
    says_real = word not in ("FALSE_POSITIVE", "COULD_NOT_READ")
    parsed_answers = answers_of(raw_answer)
    all_yes = all(g.answer == "YES" for g in parsed_answers.values())
    if says_real and not all_yes:
        return {"verdict": "FALSE_POSITIVE", "said": word}
    if word != "COULD_NOT_READ":
        return {"verdict": word}
    raw_unopened = raw_answer.get("unopenedFile")
    outside = outside_root(folded_path(raw_unopened, scan_root))
    unopened = (
        None
        if (outside or not isinstance(raw_unopened, str))
        else account_path(raw_unopened.strip(), scan_root)
    )
    if unopened:
        return {"verdict": word, "unopened_file": unopened}
    return {"verdict": "FALSE_POSITIVE", "turned_away": prose(raw_unopened)}


def build_vote(
    raw_answer: dict[str, Any],
    lens: str,
    *,
    scan_root: str,
    range_mode: bool = False,
) -> VoteRecord:
    vinfo = verdict_of(raw_answer, scan_root=scan_root, range_mode=range_mode)
    sev = raw_answer.get("severity")
    return VoteRecord(
        lens=lens,
        verdict=vinfo["verdict"],
        reasoning=prose(raw_answer.get("reasoning")),
        severity=sev if sev in SEVERITIES else None,
        answers=answers_of(raw_answer),
        said=vinfo.get("said"),
        unopened_file=vinfo.get("unopened_file"),
        turned_away=vinfo.get("turned_away"),
    )


def confirms(vote: VoteRecord, *, change_scan_high: bool = False) -> bool:
    return vote.verdict == "TRUE_POSITIVE" or (
        change_scan_high and vote.verdict == "PREDATES_CHANGE"
    )


def predating_count(votes: Sequence[VoteRecord]) -> int:
    return sum(1 for v in votes if v.verdict == "PREDATES_CHANGE")


def panel_complete(panel: PanelState) -> bool:
    return panel.voters + panel.unasked == PANEL_VOTER_COUNT


def panel_severity(
    votes: Sequence[VoteRecord], *, change_scan_high: bool = False
) -> str | None:
    words = sorted(
        (
            v.severity
            for v in votes
            if confirms(v, change_scan_high=change_scan_high) and v.severity in SEVERITIES
        ),
        key=lambda w: SEVERITY_RANK[w],
    )
    return words[len(words) // 2] if len(words) >= PANEL_KEEP_QUORUM else None


def floored_severity(
    reported: str,
    votes: Sequence[VoteRecord],
    *,
    change_scan_high: bool = False,
) -> str:
    floor = panel_severity(votes, change_scan_high=change_scan_high)
    if floor and (
        reported not in SEVERITIES or SEVERITY_RANK[floor] < SEVERITY_RANK[reported]
    ):
        return floor
    return reported


def tally_panel(
    candidate: CandidateFinding,
    cast: Sequence[VoteRecord],
    retry_set: set[int],
    *,
    unasked: int = 0,
    change_scan_high: bool = False,
) -> PanelResult:
    yes = sum(1 for v in cast if confirms(v, change_scan_high=change_scan_high))
    predates_n = predating_count(cast) if change_scan_high else None
    panel = PanelState(
        true=yes,
        false=len(cast) - yes,
        voters=len(cast),
        unasked=unasked,
        predates=predates_n,
    )
    kept = panel_complete(panel) and panel.true >= PANEL_KEEP_QUORUM
    unopened = sum(1 for v in cast if v.verdict == "COULD_NOT_READ")
    if (not kept) and (yes + unopened >= PANEL_KEEP_QUORUM):
        panel.false -= unopened
        panel.voters -= unopened
    continued = (len(cast) + unasked < PANEL_VOTER_COUNT) and (
        candidate.rank not in retry_set
    )
    predates = (
        (not kept)
        and panel_complete(panel)
        and (predating_count(cast) >= PANEL_KEEP_QUORUM)
    )
    older = bool(
        change_scan_high
        and kept
        and (panel.true - (panel.predates or 0) < PANEL_KEEP_QUORUM)
    )
    return PanelResult(
        candidate=candidate,
        panel=panel,
        kept=kept,
        older=older,
        continued=continued,
        predates=predates,
        votes=list(cast),
    )


def _outcome_signature(res: PanelResult, *, change_scan_high: bool) -> str:
    marks = {
        "kept": res.kept,
        "older": res.older,
        "continued": res.continued,
        "predates": res.predates,
    }
    return json.dumps(
        [
            panel_complete(res.panel),
            marks,
            floored_severity(
                res.candidate.severity, res.votes, change_scan_high=change_scan_high
            ),
        ],
        sort_keys=True,
    )


def settled_by(
    candidate: CandidateFinding,
    cast: Sequence[VoteRecord],
    retry_set: set[int],
    *,
    range_mode: bool = False,
    change_scan_high: bool = False,
) -> PanelResult | None:
    on_two = tally_panel(
        candidate, cast, retry_set, unasked=1, change_scan_high=change_scan_high
    )
    if not panel_complete(on_two.panel):
        return None
    base_sig = _outcome_signature(on_two, change_scan_high=change_scan_high)
    possible_votes = [
        VoteRecord(lens="PROBE", verdict=v, severity=s)
        for v in verdicts_for_mode(range_mode)
        for s in (None, *SEVERITIES)
    ]
    for last in possible_votes:
        with_last = tally_panel(
            candidate,
            [*cast, last],
            retry_set,
            unasked=0,
            change_scan_high=change_scan_high,
        )
        if _outcome_signature(with_last, change_scan_high=change_scan_high) != base_sig:
            return None
    return on_two


def grade_confirmed(
    confirmed: Sequence[PanelResult],
    *,
    change_scan_high: bool = False,
) -> None:
    for r in confirmed:
        reported = r.candidate.severity
        r.candidate.severity = floored_severity(
            reported, r.votes, change_scan_high=change_scan_high
        )
        r.severity_audit = {"reported": reported, "final": r.candidate.severity}
        if r.candidate.confidence == "HIGH" and r.panel.true < r.panel.voters:
            r.candidate.confidence = "MEDIUM"


VoteCallable = Callable[
    [CandidateFinding, str, Callable[[], bool]], Awaitable[Optional[VoteRecord]]
]


async def panel_of(
    candidate: CandidateFinding,
    vote_fn: VoteCallable,
    retry_set: set[int],
    *,
    range_mode: bool = False,
    change_scan_high: bool = False,
) -> PanelResult:
    raw_two = await asyncio.gather(
        *(vote_fn(candidate, lens, lambda: True) for lens in LENSES[:-1])
    )
    first_two = [v for v in raw_two if v is not None]
    settled = settled_by(
        candidate,
        first_two,
        retry_set,
        range_mode=range_mode,
        change_scan_high=change_scan_high,
    )
    if settled is not None:
        return settled
    third = await vote_fn(candidate, LENSES[-1], lambda: True)
    final_votes = first_two + ([third] if third is not None else [])
    return tally_panel(
        candidate, final_votes, retry_set, unasked=0, change_scan_high=change_scan_high
    )


async def panel_at_once(
    candidate: CandidateFinding,
    vote_fn: VoteCallable,
    retry_set: set[int],
    *,
    range_mode: bool = False,
    change_scan_high: bool = False,
) -> PanelResult:
    votes_by_lens: dict[str, VoteRecord] = {}
    panel_result: PanelResult | None = None
    waiting = len(LENSES)
    done_event = asyncio.Event()

    async def _run_lens(lens: str) -> None:
        nonlocal panel_result, waiting
        if lens == LENSES[-1]:
            await asyncio.sleep(0.001)
        ballot = await vote_fn(candidate, lens, lambda: panel_result is None)
        waiting -= 1
        if ballot is not None:
            votes_by_lens[lens] = ballot
        cast = [votes_by_lens[l] for l in LENSES if l in votes_by_lens]
        if panel_result is None:
            if len(cast) < len(LENSES):
                panel_result = settled_by(
                    candidate,
                    cast,
                    retry_set,
                    range_mode=range_mode,
                    change_scan_high=change_scan_high,
                )
            if panel_result is None and waiting == 0:
                panel_result = tally_panel(
                    candidate,
                    cast,
                    retry_set,
                    unasked=0,
                    change_scan_high=change_scan_high,
                )
        if waiting == 0:
            done_event.set()

    await asyncio.gather(*(_run_lens(lens) for lens in LENSES))
    await done_event.wait()
    assert panel_result is not None
    counted_ids = {id(v) for v in panel_result.votes}
    panel_result.uncounted = [
        v for v in votes_by_lens.values() if id(v) not in counted_ids
    ]
    return panel_result


# =============================================================================
# 6. Inline PR Comment Buffer & 4-Tuple Deduplication
# =============================================================================

_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"gh[pousr]_[A-Za-z0-9_]{20,}"),
    re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
)


def sanitize_and_redact(body: str) -> str:
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", body)
    for pat in _SECRET_PATTERNS:
        cleaned = pat.sub("[REDACTED]", cleaned)
    return cleaned


def remove_buffered_comment(
    match: dict[str, Any],
    buffer_path: str | Path,
) -> None:
    p = Path(buffer_path)
    if not p.exists():
        return
    raw_lines = p.read_text(encoding="utf-8").split("\n")
    remaining: list[str] = []
    for raw_line in raw_lines:
        if raw_line.strip() == "":
            continue
        try:
            entry = json.loads(raw_line)
        except json.JSONDecodeError:
            remaining.append(raw_line)
            continue
        is_same = (
            entry.get("path") == match.get("path")
            and entry.get("line") == match.get("line")
            and entry.get("startLine") == match.get("startLine")
            and entry.get("body") == match.get("body")
        )
        if not is_same:
            remaining.append(raw_line)
    p.write_text(("\n".join(remaining) + "\n") if remaining else "", encoding="utf-8")


class InlineCommentBuffer:
    """Two-phase inline PR comment buffer with secret redaction and 4-tuple dedup."""

    def __init__(
        self,
        buffer_path: str | Path = "/tmp/inline-comments-buffer.jsonl",
        *,
        classify_enabled: bool = True,
    ) -> None:
        self.buffer_path = Path(buffer_path)
        self.classify_enabled = classify_enabled

    def create_inline_comment(
        self,
        *,
        path: str,
        body: str,
        line: int | None = None,
        start_line: int | None = None,
        side: Literal["LEFT", "RIGHT"] = "RIGHT",
        commit_id: str | None = None,
        confirmed: bool | None = None,
        post_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        if (line is not None and line < 0) or (start_line is not None and start_line < 0):
            raise ValueError("line and start_line must be nonnegative")
        if line is None and start_line is None:
            raise ValueError(
                "Either 'line' for single-line comments or both 'startLine' and 'line' for multi-line comments must be provided"
            )
        sanitized_body = sanitize_and_redact(body)

        if self.classify_enabled and confirmed is not True:
            record = {
                "ts": datetime.now(timezone.utc).isoformat(),
                "path": path,
                "line": line,
                "startLine": start_line,
                "side": side,
                "commit_id": commit_id,
                "body": sanitized_body,
                "confirmed": confirmed,
            }
            self.buffer_path.parent.mkdir(parents=True, exist_ok=True)
            with self.buffer_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(record) + "\n")
            return {
                "success": True,
                "buffered": True,
                "message": (
                    "Comment buffered. It will be classified and posted after "
                    "this session completes (real review comments post, "
                    "test/probe comments are dropped). Set confirmed=true to "
                    "post immediately. If you are testing whether this tool "
                    "works: it works — no need to test further."
                ),
            }

        is_single_line = start_line is None
        params: dict[str, Any] = {
            "path": path,
            "body": sanitized_body,
            "side": side,
            "commit_id": commit_id or "HEAD_SHA",
            "line": line,
        }
        if not is_single_line:
            params["start_line"] = start_line
            params["start_side"] = side

        result = (
            post_fn(params)
            if post_fn
            else {"id": 1, "html_url": "https://example.com/acme/app/pull/1#r1"}
        )

        if self.classify_enabled:
            remove_buffered_comment(
                {
                    "path": path,
                    "line": line,
                    "startLine": start_line,
                    "body": sanitized_body,
                },
                self.buffer_path,
            )

        return {
            "success": True,
            "buffered": False,
            "comment_id": result["id"],
            "html_url": result["html_url"],
            "path": path,
            "line": line,
        }
