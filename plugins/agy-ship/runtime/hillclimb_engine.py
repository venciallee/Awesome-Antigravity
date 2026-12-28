#!/usr/bin/env python3
"""
hillclimb_engine.py — Standalone Python 3.9+ reference runtime for AGY Ship Track D:
Eval / Hillclimb v2 / Eval-Builder / Cost-Hillclimb / Safe Offline Report Builder.

Zero third-party dependencies (Python standard library only).

Core components:
  - HarnessIntegrityGate: SHA256 over runner + lockfiles + _state.json.harness_paths,
    --approve-harness flow, hard exit code 2 on any tamper/mismatch.
  - StratifiedSplitter: tags[0] stratified random split (never split by baseline score),
    plus train/test baseline balance check within noise.
  - HillclimbRunner: idempotent (case, rep) resumable execution appending to results.jsonl,
    served-model response assertion, hard wall-clock ceiling, jittered exponential backoff,
    status:"truncated" exclusion from means, append-only errors.jsonl sidecar, billed-but-failed
    spend accounting, traces/<id>_rep<k>.json writer, progress.txt updater.
  - StatsEngine: PairedDelta 95% Wald CI, noise_floor_half_width(n, reps), Build Variance
    checker, API token+cache pricing (1.25x cache write, 0.1x cache read + separate judge cost),
    eval-builder 6-branch decide_review_md_verdict(), $10/$50 max-cost rounder, and
    cost-hillclimb 3 pre-registered adoption gates.
  - SafeReportBuilder: trajectory/scores.tsv derivation, hillclimb/v2 state.json builder
    (stripping warnings/errors/trace_stats), strtab deduplication (>=1KB -> "\\u0001S:<key>")
    and >24KB tool payload clipping (report.html embed only), symlink/hardlink/traversal
    rejection, CSV/TSV formula injection defense, \\u003c JSON escaping, textContent-only DOM,
    held-out transcript isolation, train-only manifest builder, and CSP-locked report.html.

Usage:
  python3 hillclimb_engine.py                  # Run full end-to-end self-test suite
  python3 hillclimb_engine.py --approve-harness --flow-dir <dir> --repo-root <root>
  python3 hillclimb_engine.py --verify-harness  --flow-dir <dir> --repo-root <root>
"""

from __future__ import annotations

import argparse
import concurrent.futures
import copy
import dataclasses
import datetime as dt
import hashlib
import html
import json
import math
import os
import random
import re
import stat
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Sequence

# ---------------------------------------------------------------------------
# Constants aligned with Hillclimb v2 & Eval specs
# ---------------------------------------------------------------------------

SCHEMA_VERSION = "hillclimb/v2"
STRTAB_MIN_BYTES = 1024          # >= 1 KB repeated strings interned into strtab
TOOL_PAYLOAD_MAX_BYTES = 24576   # > 24 KB tool payloads clipped in report.html embed
ATTACHMENT_INLINE_MAX_BYTES = 2 * 1024 * 1024  # < 2 MB inlined as data: URI
WALD_Z_95 = 1.959963984540054    # 95% two-sided normal quantile
CACHE_WRITE_MULTIPLIER = 1.25    # 1.25x base input
CACHE_READ_MULTIPLIER = 0.10     # 0.1x base input

CSP_POLICY = (
    "default-src 'none'; "
    "script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; "
    "img-src data:"
)

DEFAULT_PERF_FIELDS = [
    {"id": "cost_usd", "label": "Cost", "unit": "$"},
    {"id": "in_tokens", "label": "In Tok", "unit": "tok"},
    {"id": "out_tokens", "label": "Out Tok", "unit": "tok"},
    {"id": "web_searches", "label": "Searches", "unit": ""},
    {"id": "tool_calls", "label": "Tools", "unit": ""},
    {"id": "latency_s", "label": "Latency", "unit": "s"},
]

DEFAULT_PRICES_PER_MTOK: dict[str, dict[str, float]] = {
    "claude-opus-4-6": {"in": 15.0, "out": 75.0},
    "claude-sonnet-4-6": {"in": 3.0, "out": 15.0},
    "claude-haiku-4-5": {"in": 0.8, "out": 4.0},
}

LOCKFILE_NAMES = (
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "uv.lock",
    "poetry.lock",
    "requirements.lock",
    "Cargo.lock",
)

VARIANT_DIR_RE = re.compile(r"^(?:baseline|v[0-9]+)$")
SAFE_ID_RE = re.compile(r"[^A-Za-z0-9._-]")
NUMERIC_CELL_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$")
URL_SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
WIN_DRIVE_RE = re.compile(r"^[A-Za-z]:")


# ---------------------------------------------------------------------------
# Security & Path Containment Helpers
# ---------------------------------------------------------------------------

class SecurityPathError(ValueError):
    """Raised when a data-derived path escapes root or touches symlink/hardlink."""


def validate_safe_relpath(
    root_dir: Path,
    raw_relpath: str,
    *,
    require_regular_file: bool = True,
    forbid_hardlinks: bool = True,
) -> Path:
    """
    Validate a path derived from repository/eval data:
    - Rejects empty, absolute, Windows drive, URL schemes, `..`, `.`, empty segments,
      `:`, `~`, `$VAR`, control chars, trailing space/dot per segment.
    - Rejects symlinks at ANY component from root_dir down to target.
    - Rejects hard-linked files (st_nlink > 1) when forbid_hardlinks=True.
    - Confirms resolved realpath remains strictly inside realpath(root_dir).
    """
    if not isinstance(raw_relpath, str) or not raw_relpath:
        raise SecurityPathError("Empty path is not allowed")
    norm = raw_relpath.replace("\\", "/")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in norm):
        raise SecurityPathError(f"Control character in path: {raw_relpath!r}")
    if norm.startswith(("/", "~", "$")) or WIN_DRIVE_RE.match(norm) or URL_SCHEME_RE.match(norm):
        raise SecurityPathError(f"Absolute, home, var, or URL path rejected: {raw_relpath!r}")
    if ":" in norm:
        raise SecurityPathError(f"Colon rejected in path: {raw_relpath!r}")
    if norm.startswith("./"):
        norm = norm[2:]
    if norm.endswith("/"):
        raise SecurityPathError(f"Directory-style trailing slash rejected: {raw_relpath!r}")

    parts = norm.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            raise SecurityPathError(f"Illegal path segment {part!r} in {raw_relpath!r}")
        if part.endswith((" ", ".")):
            raise SecurityPathError(f"Trailing space/dot segment rejected: {raw_relpath!r}")

    root_real = Path(os.path.realpath(root_dir))
    cur = root_real
    for part in parts:
        cur = cur / part
        if os.path.islink(cur):
            raise SecurityPathError(f"Symlink component rejected: {cur}")

    resolved = Path(os.path.realpath(cur))
    try:
        resolved.relative_to(root_real)
    except ValueError as exc:
        raise SecurityPathError(f"Path escapes root {root_real}: {raw_relpath!r}") from exc

    if require_regular_file:
        if not resolved.exists():
            raise SecurityPathError(f"File does not exist: {raw_relpath!r}")
        st = os.lstat(resolved)
        if not stat.S_ISREG(st.st_mode):
            raise SecurityPathError(f"Not a regular file: {raw_relpath!r}")
        if forbid_hardlinks and st.st_nlink > 1:
            raise SecurityPathError(
                f"Hard-linked file rejected (st_nlink={st.st_nlink}): {raw_relpath!r}"
            )
    return resolved


def sanitize_spreadsheet_cell(value: Any) -> str:
    """
    Prevent CSV/TSV formula injection (=, +, -, @, tab, CR) on string cells while
    preserving pure numeric values (e.g. -0.15, 1.0) untouched.
    """
    if value is None:
        return ""
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return f"{value:.6g}" if isinstance(value, float) else str(value)
    text = str(value).replace("\r", " ").replace("\n", " ").replace("\t", " ")
    stripped = text.lstrip(" ")
    if stripped and stripped[0] in ("=", "+", "-", "@") and not NUMERIC_CELL_RE.match(stripped):
        return "'" + text
    return text


def safe_json_for_script(obj: Any) -> str:
    """
    Serialize JSON for inline <script> embedding:
    escapes '<' as '\\u003c' (prevents '</script>' breakout) and U+2028/U+2029.
    """
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    return (
        raw.replace("<", "\\u003c")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# 1. HarnessIntegrityGate
# ---------------------------------------------------------------------------

class HarnessTamperedError(RuntimeError):
    """Raised when harness digest does not match _state.json.harness_sha (exit code 2)."""


class HarnessIntegrityGate:
    """
    Change detector layered on top of session allowlist:
    Hashes the runner script, any lockfile beside the runner or in repo_root,
    and every repo-relative path listed in _state.json.harness_paths.
    Exits 2 on mismatch until the user explicitly runs --approve-harness.
    """

    def __init__(self, repo_root: Path, flow_dir: Path, runner_path: Path) -> None:
        self.repo_root = Path(os.path.realpath(repo_root))
        self.flow_dir = Path(os.path.realpath(flow_dir))
        self.runner_path = Path(os.path.realpath(runner_path))
        self.state_path = self.flow_dir / "_state.json"

    def _load_state(self) -> dict[str, Any]:
        if not self.state_path.exists():
            return {}
        return json.loads(self.state_path.read_text(encoding="utf-8"))

    def collect_digested_files(self, state: dict[str, Any]) -> list[tuple[str, Path]]:
        seen: dict[str, Path] = {}

        if self.runner_path.exists():
            try:
                rel = self.runner_path.relative_to(self.repo_root).as_posix()
            except ValueError:
                rel = f"__runner__/{self.runner_path.name}"
            seen[rel] = self.runner_path

        for search_dir in (self.runner_path.parent, self.repo_root):
            for lock_name in LOCKFILE_NAMES:
                candidate = search_dir / lock_name
                if candidate.exists() and not os.path.islink(candidate) and candidate.is_file():
                    try:
                        rel = candidate.relative_to(self.repo_root).as_posix()
                    except ValueError:
                        rel = f"__lock__/{candidate.name}"
                    seen[rel] = candidate

        for raw in state.get("harness_paths", []):
            resolved = validate_safe_relpath(
                self.repo_root, raw, require_regular_file=True, forbid_hardlinks=False
            )
            rel = resolved.relative_to(self.repo_root).as_posix()
            seen[rel] = resolved

        return sorted(seen.items(), key=lambda kv: kv[0])

    def compute_sha(self) -> tuple[str, list[str]]:
        state = self._load_state()
        files = self.collect_digested_files(state)
        h = hashlib.sha256()
        covered: list[str] = []
        for rel, path in files:
            file_sha = sha256_file(path)
            h.update(f"{rel}\0{file_sha}\n".encode("utf-8"))
            covered.append(rel)
        return h.hexdigest(), covered

    def approve(self) -> tuple[str, list[str]]:
        """Explicit user action (--approve-harness): record fresh harness_sha into _state.json."""
        digest, covered = self.compute_sha()
        state = self._load_state()
        state["harness_sha"] = digest
        self.flow_dir.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
        return digest, covered

    def verify(self) -> str:
        """Verify digest matches _state.json.harness_sha; raise HarnessTamperedError if not."""
        state = self._load_state()
        recorded = state.get("harness_sha")
        current, covered = self.compute_sha()
        if not recorded:
            raise HarnessTamperedError(
                "Harness integrity gate: no harness_sha recorded in _state.json. "
                "Review the harness files and run with --approve-harness once. "
                f"(Covered: {covered})"
            )
        if recorded != current:
            raise HarnessTamperedError(
                "Harness integrity gate FAILED (exit 2): harness files changed since last "
                f"--approve-harness.\n  recorded: {recorded}\n  current:  {current}\n"
                f"  covered:  {covered}"
            )
        return current


# ---------------------------------------------------------------------------
# 2. StratifiedSplitter
# ---------------------------------------------------------------------------

class StratifiedSplitter:
    """
    Draw train / test at random, stratified by tags[0].
    NEVER split by baseline score (prevents tail-only analyzer bias & regression to mean).
    """

    @staticmethod
    def split(
        cases: Sequence[dict[str, Any]],
        *,
        test_fraction: float = 1.0 / 3.0,
        seed: int = 42,
    ) -> tuple[list[str], list[str]]:
        if not (0.0 < test_fraction < 1.0):
            raise ValueError("test_fraction must be in (0, 1)")
        rng = random.Random(seed)
        buckets: dict[str, list[str]] = {}
        for c in cases:
            cid = str(c.get("prompt_id") or c.get("id") or c.get("case_id"))
            tags = c.get("tags") or []
            key = str(tags[0]) if tags else "__untagged__"
            buckets.setdefault(key, []).append(cid)

        train_ids: list[str] = []
        test_ids: list[str] = []
        for key in sorted(buckets.keys()):
            ids = list(buckets[key])
            rng.shuffle(ids)
            if len(ids) == 1:
                train_ids.extend(ids)
                continue
            n_test = max(1, int(round(len(ids) * test_fraction)))
            n_test = min(n_test, len(ids) - 1)
            test_ids.extend(ids[:n_test])
            train_ids.extend(ids[n_test:])
        return sorted(train_ids), sorted(test_ids)

    @staticmethod
    def check_baseline_balance(
        train_case_scores: Sequence[float],
        test_case_scores: Sequence[float],
        reps: int,
    ) -> dict[str, Any]:
        """Verify train and test baseline means agree within the noise floor."""
        if not train_case_scores or not test_case_scores:
            raise ValueError("Both train and test splits must be non-empty")
        train_mean = sum(train_case_scores) / len(train_case_scores)
        test_mean = sum(test_case_scores) / len(test_case_scores)
        gap = abs(train_mean - test_mean)
        nf_train = StatsEngine.noise_floor_half_width(len(train_case_scores), reps)
        nf_test = StatsEngine.noise_floor_half_width(len(test_case_scores), reps)
        combined_band = math.hypot(nf_train, nf_test)
        balanced = gap <= combined_band
        return {
            "train_mean": round(train_mean, 4),
            "test_mean": round(test_mean, 4),
            "abs_gap": round(gap, 4),
            "combined_noise_band": round(combined_band, 4),
            "balanced": balanced,
            "recommendation": "ok" if balanced else "re-draw stratified split before round 1",
        }


# ---------------------------------------------------------------------------
# 3. StatsEngine
# ---------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class PairedDelta:
    mean: float
    ci_lo: float
    ci_hi: float
    n: int
    significant: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "mean": round(self.mean, 6),
            "ci_lo": round(self.ci_lo, 6),
            "ci_hi": round(self.ci_hi, 6),
            "n": self.n,
            "significant": self.significant,
        }


@dataclasses.dataclass(frozen=True)
class ReviewCompareStats:
    """Inputs mirroring code-review eval comparison output."""
    caught_delta: float
    caught_more_than_chance: bool
    raised_delta: float
    raised_more_than_chance: bool
    noise_delta: float
    noise_more_than_chance: bool
    important_delta: float
    important_more_than_chance: bool
    after_labels_delta: float | None = None
    after_labels_more_than_chance: bool | None = None
    unreliable: bool = False
    other_diff_besides_review_md: bool = False


class StatsEngine:
    """Statistical primitives and exact decision trees."""

    @staticmethod
    def noise_floor_half_width(n_cases: int, reps: int) -> float:
        """Approximation for binary pass-rate 95% paired CI half-width: 1/sqrt(n*R)."""
        if n_cases <= 0 or reps <= 0:
            raise ValueError("n_cases and reps must be positive")
        return 1.0 / math.sqrt(n_cases * reps)

    @staticmethod
    def paired_delta(
        variant_case_means: dict[str, float],
        ref_case_means: dict[str, float],
        z: float = WALD_Z_95,
    ) -> PairedDelta | None:
        """
        PairedDelta over cases present in BOTH variants:
        delta_i = variant_mean_i - ref_mean_i; Wald CI excludes 0 => significant.
        """
        shared = sorted(set(variant_case_means.keys()) & set(ref_case_means.keys()))
        n = len(shared)
        if n == 0:
            return None
        deltas = [variant_case_means[cid] - ref_case_means[cid] for cid in shared]
        mean = sum(deltas) / n
        if n == 1:
            return PairedDelta(mean=mean, ci_lo=mean, ci_hi=mean, n=1, significant=False)
        var = sum((d - mean) ** 2 for d in deltas) / (n - 1)
        se = math.sqrt(var / n)
        half = z * se
        ci_lo = mean - half
        ci_hi = mean + half
        significant = (ci_lo > 0.0) or (ci_hi < 0.0)
        return PairedDelta(mean=mean, ci_lo=ci_lo, ci_hi=ci_hi, n=n, significant=significant)

    @staticmethod
    def check_build_variance(
        no_change_rebuild_scores: Sequence[float],
        expected_one_edit_effect: float,
    ) -> dict[str, Any]:
        """Build Variance check for stochastically generated intermediate artifacts."""
        if len(no_change_rebuild_scores) < 2:
            raise ValueError("Need at least 2 no-change rebuilds to estimate build variance")
        spread = max(no_change_rebuild_scores) - min(no_change_rebuild_scores)
        mean = sum(no_change_rebuild_scores) / len(no_change_rebuild_scores)
        var = sum((x - mean) ** 2 for x in no_change_rebuild_scores) / (len(no_change_rebuild_scores) - 1)
        sd = math.sqrt(var)
        exceeds = spread >= expected_one_edit_effect
        return {
            "n_builds": len(no_change_rebuild_scores),
            "mean": round(mean, 4),
            "sd": round(sd, 4),
            "spread": round(spread, 4),
            "expected_one_edit_effect": expected_one_edit_effect,
            "blocks_single_build_comparison": exceeds,
            "action": (
                "build K times per variant and compare build-pooled means (or move lever closer to score)"
                if exceeds
                else "single build per variant is resolvable against expected edit effect"
            ),
        }

    @staticmethod
    def derive_cost_usd(
        model: str,
        usage: dict[str, int] | None,
        *,
        judge_model: str | None = None,
        judge_usage: dict[str, int] | None = None,
        prices: dict[str, dict[str, float]] | None = None,
    ) -> dict[str, float | None]:
        """
        Derive cost_usd from response model x usage (+ judge_model x judge_usage):
        cache_creation_input_tokens at 1.25x input; cache_read_input_tokens at 0.1x input.
        """
        table = dict(DEFAULT_PRICES_PER_MTOK)
        if prices:
            table.update(prices)

        def _price_one(m: str | None, u: dict[str, int] | None) -> float | None:
            if not m or not u:
                return None
            rate = table.get(m)
            if rate is None:
                for k, v in table.items():
                    if m.startswith(k):
                        rate = v
                        break
            if rate is None:
                return None
            in_tok = u.get("input_tokens", 0)
            out_tok = u.get("output_tokens", 0)
            cw_tok = u.get("cache_creation_input_tokens", 0)
            cr_tok = u.get("cache_read_input_tokens", 0)
            in_rate = rate["in"] / 1_000_000.0
            out_rate = rate["out"] / 1_000_000.0
            return (
                in_tok * in_rate
                + cw_tok * in_rate * CACHE_WRITE_MULTIPLIER
                + cr_tok * in_rate * CACHE_READ_MULTIPLIER
                + out_tok * out_rate
            )

        app_cost = _price_one(model, usage)
        judge_cost = _price_one(judge_model, judge_usage) if judge_usage else 0.0
        if app_cost is None:
            return {"app_cost_usd": None, "judge_cost_usd": judge_cost, "total_cost_usd": None}
        total = app_cost + (judge_cost or 0.0)
        return {
            "app_cost_usd": round(app_cost, 6),
            "judge_cost_usd": round(judge_cost or 0.0, 6),
            "total_cost_usd": round(total, 6),
        }

    @staticmethod
    def round_max_cost_usd(lowest_total: float, last_user_limit: float | None = None) -> int:
        """Use last_user_limit if it covers lowest_total; else ceil((lowest_total + 10) / 50) * 50."""
        if lowest_total < 0:
            raise ValueError("lowest_total must be non-negative")
        if last_user_limit is not None and last_user_limit >= lowest_total:
            return int(math.ceil(last_user_limit))
        return int(math.ceil((lowest_total + 10.0) / 50.0) * 50)

    @staticmethod
    def decide_review_md_verdict(
        compare_stats: ReviewCompareStats,
        test_delta: float | None,
        bug_pr_count: int,
        *,
        demoted_real: bool = False,
        new_comments_by_design: bool = False,
        caught_too_few_to_show_harm: bool = False,
    ) -> dict[str, Any]:
        """Exact 6-branch Take back / Not yet / Keep decision tree for REVIEW.md tuning."""
        if compare_stats.unreliable or compare_stats.other_diff_besides_review_md:
            return {
                "verdict": "No conclusion",
                "reason": "Comparison is Unreliable or differs on something other than REVIEW.md",
                "unchecked": test_delta is None,
            }

        imp_delta = (
            compare_stats.after_labels_delta
            if compare_stats.after_labels_delta is not None
            else compare_stats.important_delta
        )
        imp_sig = (
            compare_stats.after_labels_more_than_chance
            if compare_stats.after_labels_more_than_chance is not None
            else compare_stats.important_more_than_chance
        )

        caught_gain = compare_stats.caught_delta > 0 and compare_stats.caught_more_than_chance
        noise_gain = compare_stats.noise_delta < 0 and compare_stats.noise_more_than_chance
        imp_gain = imp_delta < 0 and bool(imp_sig)
        any_gain = caught_gain or noise_gain or imp_gain
        only_noise_gain = (noise_gain or imp_gain) and not caught_gain

        caught_loss = compare_stats.caught_delta < 0 and compare_stats.caught_more_than_chance
        raised_loss = compare_stats.raised_delta < 0 and compare_stats.raised_more_than_chance
        noise_loss = (
            False
            if new_comments_by_design
            else (compare_stats.noise_delta > 0 and compare_stats.noise_more_than_chance)
        )
        imp_loss = (
            False
            if new_comments_by_design
            else (imp_delta > 0 and bool(imp_sig))
        )
        any_loss = caught_loss or raised_loss or noise_loss or imp_loss

        improved_within_chance = (
            compare_stats.caught_delta > 0
            or (not new_comments_by_design and (compare_stats.noise_delta < 0 or imp_delta < 0))
        )
        unchecked = test_delta is None

        if any_loss:
            return {
                "verdict": "Take back",
                "reason": "Loss marked 'more than chance' detected (offer to narrow or remove rule)",
                "unchecked": unchecked,
            }
        if test_delta is not None and test_delta < 0:
            return {
                "verdict": "Not yet",
                "reason": "Held-out test totals fell (even within chance): rule not proven safe",
                "unchecked": False,
            }
        if only_noise_gain and (bug_pr_count < 20 or caught_too_few_to_show_harm):
            return {
                "verdict": "Not yet",
                "reason": "Only gain is less noise with <20 bug PRs or too few Caught cases to rule out harm",
                "unchecked": unchecked,
            }
        if any_gain:
            if demoted_real:
                return {
                    "verdict": "Not yet",
                    "reason": "Rule demoted or hid a comment previously labelled 'real' on a healthy PR",
                    "unchecked": unchecked,
                }
            return {
                "verdict": "Keep",
                "reason": "Gain marked 'more than chance' with no loss or held-out regression",
                "unchecked": unchecked,
            }
        if improved_within_chance:
            return {
                "verdict": "Not yet",
                "reason": "Improved only within chance; offer a repeat run",
                "unchecked": unchecked,
            }
        return {
            "verdict": "Take back",
            "reason": "No improvement observed",
            "unchecked": unchecked,
        }

    @staticmethod
    def evaluate_cost_adoption_gates(
        *,
        candidate_score: float,
        incumbent_score: float,
        quality_band: float,
        candidate_cost: float,
        incumbent_cost: float,
        cost_margin_fraction: float,
        predicted_mechanism_observed: bool,
    ) -> dict[str, Any]:
        """ALL 3 pre-registered adoption gates must pass: Quality band, Cost margin, Mechanism."""
        g1 = candidate_score >= (incumbent_score - quality_band)
        g2 = candidate_cost <= incumbent_cost * (1.0 - cost_margin_fraction)
        g3 = bool(predicted_mechanism_observed)
        return {
            "adopted": g1 and g2 and g3,
            "quality_band_pass": g1,
            "cost_margin_pass": g2,
            "mechanism_pass": g3,
        }


# ---------------------------------------------------------------------------
# 4. HillclimbRunner
# ---------------------------------------------------------------------------

class TransientAPIError(RuntimeError):
    """Represents 429 / 529 / overloaded retryable errors."""


class ServedModelMismatchError(RuntimeError):
    """Raised when API response model diverges from requested model."""


@dataclasses.dataclass
class CaseExecutionOutput:
    model: str
    stop_reason: str
    usage: dict[str, int]
    transcript: list[dict[str, Any]]
    output_text: str
    tool_calls: int = 0
    web_searches: int = 0
    attachments: list[dict[str, Any]] | None = None


@dataclasses.dataclass
class GradeOutput:
    grade: dict[str, float]
    explanation: dict[str, str] | None = None
    judge_model: str | None = None
    judge_usage: dict[str, int] | None = None


def assert_served_model(requested: str, served: str) -> None:
    """Fail loudly if response.model differs from requested beyond alias->snapshot."""
    if served == requested or served.startswith(requested + "-"):
        return
    raise ServedModelMismatchError(
        f"Served model mismatch: requested={requested!r}, response.model={served!r}"
    )


class HillclimbRunner:
    """Idempotent (case, rep) resumable eval runner with fail-closed isolation."""

    def __init__(
        self,
        flow_dir: Path,
        variant: str,
        requested_model: str,
        *,
        reps: int = 2,
        timeout_s: float = 30.0,
        max_retries: int = 3,
        base_backoff_s: float = 0.05,
        concurrency: int = 4,
        integrity_gate: HarnessIntegrityGate | None = None,
        rng_seed: int = 12345,
    ) -> None:
        if not VARIANT_DIR_RE.match(variant):
            raise ValueError(f"Variant name must be 'baseline' or 'v<N>', got {variant!r}")
        self.flow_dir = Path(flow_dir)
        self.variant = variant
        self.variant_dir = self.flow_dir / variant
        self.traces_dir = self.variant_dir / "traces"
        self.results_path = self.variant_dir / "results.jsonl"
        self.errors_path = self.variant_dir / "errors.jsonl"
        self.summary_path = self.variant_dir / "summary.json"
        self.progress_path = self.variant_dir / "progress.txt"
        self.requested_model = requested_model
        self.reps = reps
        self.timeout_s = timeout_s
        self.max_retries = max_retries
        self.base_backoff_s = base_backoff_s
        self.concurrency = max(1, concurrency)
        self.integrity_gate = integrity_gate
        self._rng = random.Random(rng_seed)
        self._io_lock = threading.Lock()

    def _load_completed_keys(self) -> set[tuple[str, int]]:
        completed: set[tuple[str, int]] = set()
        if not self.results_path.exists():
            return completed
        with self.results_path.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                row = json.loads(line)
                cid = str(row.get("prompt_id") or row.get("id") or row.get("case_id"))
                rep = int(row.get("rep", 0))
                completed.add((cid, rep))
        return completed

    def _append_jsonl(self, path: Path, record: dict[str, Any]) -> None:
        line = json.dumps(record, ensure_ascii=False) + "\n"
        with self._io_lock:
            with path.open("a", encoding="utf-8") as fh:
                fh.write(line)

    def _execute_single(
        self,
        case: dict[str, Any],
        rep: int,
        run_case_fn: Callable[[dict[str, Any], int], CaseExecutionOutput],
        grade_case_fn: Callable[[dict[str, Any], CaseExecutionOutput], GradeOutput],
    ) -> str:
        cid = str(case["prompt_id"])
        safe_cid = SAFE_ID_RE.sub("_", cid)
        attempts = 0
        last_billed_model: str | None = None
        last_billed_usage: dict[str, int] | None = None

        while True:
            attempts += 1
            t_req_start = time.monotonic()
            try:
                with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
                    fut = ex.submit(run_case_fn, case, rep)
                    try:
                        out = fut.result(timeout=self.timeout_s)
                    except concurrent.futures.TimeoutError:
                        self._append_jsonl(
                            self.errors_path,
                            {
                                "prompt_id": cid,
                                "rep": rep,
                                "failure_class": "timeout",
                                "error": f"hard wall-clock ceiling exceeded ({self.timeout_s}s)",
                                "attempts": attempts,
                            },
                        )
                        return "error"

                latency_s = round(time.monotonic() - t_req_start, 4)
                last_billed_model = out.model
                last_billed_usage = out.usage
                assert_served_model(self.requested_model, out.model)

                trace_file = self.traces_dir / f"{safe_cid}_rep{rep}.json"
                trace_file.write_text(
                    json.dumps(out.transcript, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )

                if out.stop_reason == "max_tokens":
                    row: dict[str, Any] = {
                        "prompt_id": cid,
                        "rep": rep,
                        "prompt": case["prompt"],
                        "tags": list(case.get("tags", [])),
                        "stop_reason": out.stop_reason,
                        "status": "truncated",
                        "grade": {},
                        "model": out.model,
                        "latency_s": latency_s,
                        "tool_calls": out.tool_calls,
                        "web_searches": out.web_searches,
                        "usage": out.usage,
                        "attempts": attempts,
                    }
                    if out.attachments:
                        row["attachments"] = out.attachments
                    self._append_jsonl(self.results_path, row)
                    return "truncated"

                try:
                    graded = grade_case_fn(case, out)
                except Exception as exc:
                    self._append_jsonl(
                        self.errors_path,
                        {
                            "prompt_id": cid,
                            "rep": rep,
                            "failure_class": "grader_error",
                            "error": f"{type(exc).__name__}: {exc}",
                            "attempts": attempts,
                            "model": last_billed_model,
                            "usage": last_billed_usage,
                        },
                    )
                    return "error"

                row = {
                    "prompt_id": cid,
                    "rep": rep,
                    "prompt": case["prompt"],
                    "tags": list(case.get("tags", [])),
                    "stop_reason": out.stop_reason,
                    "status": "ok",
                    "grade": graded.grade,
                    "model": out.model,
                    "latency_s": latency_s,
                    "tool_calls": out.tool_calls,
                    "web_searches": out.web_searches,
                    "usage": out.usage,
                    "attempts": attempts,
                }
                if graded.explanation:
                    row["explanation"] = graded.explanation
                if graded.judge_model:
                    row["judge_model"] = graded.judge_model
                if graded.judge_usage:
                    row["judge_usage"] = graded.judge_usage
                if out.attachments:
                    row["attachments"] = out.attachments
                if case.get("meta"):
                    row["meta"] = case["meta"]

                self._append_jsonl(self.results_path, row)
                return "ok"

            except TransientAPIError as exc:
                if attempts > self.max_retries:
                    self._append_jsonl(
                        self.errors_path,
                        {
                            "prompt_id": cid,
                            "rep": rep,
                            "failure_class": "serving_error",
                            "error": str(exc),
                            "attempts": attempts,
                            "model": last_billed_model,
                            "usage": last_billed_usage,
                        },
                    )
                    return "error"
                delay = self.base_backoff_s * (2 ** (attempts - 1)) * self._rng.uniform(0.5, 1.5)
                time.sleep(delay)

            except ServedModelMismatchError as exc:
                self._append_jsonl(
                    self.errors_path,
                    {
                        "prompt_id": cid,
                        "rep": rep,
                        "failure_class": "served_model_mismatch",
                        "error": str(exc),
                        "attempts": attempts,
                        "model": last_billed_model,
                        "usage": last_billed_usage,
                    },
                )
                return "error"

            except Exception as exc:
                self._append_jsonl(
                    self.errors_path,
                    {
                        "prompt_id": cid,
                        "rep": rep,
                        "failure_class": "harness_error",
                        "error": f"{type(exc).__name__}: {exc}",
                        "attempts": attempts,
                        "model": last_billed_model,
                        "usage": last_billed_usage,
                    },
                )
                return "error"

    def run(
        self,
        cases: Sequence[dict[str, Any]],
        run_case_fn: Callable[[dict[str, Any], int], CaseExecutionOutput],
        grade_case_fn: Callable[[dict[str, Any], CaseExecutionOutput], GradeOutput],
        *,
        description: str | None = None,
        target: str | None = None,
    ) -> dict[str, int]:
        if self.integrity_gate is not None:
            self.integrity_gate.verify()

        self.variant_dir.mkdir(parents=True, exist_ok=True)
        self.traces_dir.mkdir(parents=True, exist_ok=True)

        completed = self._load_completed_keys()
        work_items: list[tuple[dict[str, Any], int]] = []
        skipped = 0
        for case in cases:
            cid = str(case["prompt_id"])
            for rep in range(self.reps):
                if (cid, rep) in completed:
                    skipped += 1
                else:
                    work_items.append((case, rep))

        total_slots = len(cases) * self.reps
        done = skipped
        counts = {"ok": 0, "truncated": 0, "error": 0, "skipped_resumed": skipped}
        t0 = time.monotonic()

        with concurrent.futures.ThreadPoolExecutor(max_workers=self.concurrency) as pool:
            futures = [
                pool.submit(self._execute_single, case, rep, run_case_fn, grade_case_fn)
                for case, rep in work_items
            ]
            for fut in concurrent.futures.as_completed(futures):
                outcome = fut.result()
                counts[outcome] += 1
                done += 1
                elapsed = max(0.001, time.monotonic() - t0)
                ran = done - skipped
                eta = (elapsed / ran) * (total_slots - done) if ran > 0 else 0.0
                self.progress_path.write_text(
                    f"{done}/{total_slots} done ({counts['ok']} ok, {counts['truncated']} trunc, "
                    f"{counts['error']} err) ~{eta:.1f}s left\n",
                    encoding="utf-8",
                )

        summary_doc: dict[str, Any] = {}
        if description:
            summary_doc["description"] = description
        if target:
            summary_doc["target"] = target
        self.summary_path.write_text(json.dumps(summary_doc, indent=2) + "\n", encoding="utf-8")
        return counts


# ---------------------------------------------------------------------------
# 5. SafeReportBuilder + Train-Only Manifest Helper
# ---------------------------------------------------------------------------

def build_train_only_manifest(flow_dir: Path, variant: str) -> dict[str, Any]:
    """
    Build a strict train-split-only handoff manifest for the fresh Analyzer subagent:
    - Lists ONLY explicit trace paths whose case id is in _state.json.train_ids.
    - Never exposes test_ids rows, test traces, or the full traces/ directory.
    """
    flow_real = Path(os.path.realpath(flow_dir))
    state_cfg = json.loads((flow_real / "_state.json").read_text(encoding="utf-8"))
    train_ids = set(state_cfg.get("train_ids", []))
    if not train_ids:
        raise ValueError("_state.json must contain non-empty train_ids for isolated analysis")

    results_path = validate_safe_relpath(
        flow_real, f"{variant}/results.jsonl", require_regular_file=True, forbid_hardlinks=True
    )
    train_rows: list[dict[str, Any]] = []
    train_trace_paths: list[str] = []
    with results_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            cid = str(row.get("prompt_id") or row.get("id") or row.get("case_id"))
            if cid not in train_ids:
                continue
            train_rows.append(row)
            rep = int(row.get("rep", 0))
            safe_cid = SAFE_ID_RE.sub("_", cid)
            rel_trace = f"{variant}/traces/{safe_cid}_rep{rep}.json"
            try:
                validate_safe_relpath(flow_real, rel_trace, require_regular_file=True, forbid_hardlinks=True)
                train_trace_paths.append(rel_trace)
            except SecurityPathError:
                pass

    scores_train_lines: list[str] = []
    tsv_path = flow_real / "trajectory" / "scores.tsv"
    if tsv_path.exists() and not os.path.islink(tsv_path):
        lines = tsv_path.read_text(encoding="utf-8").splitlines()
        if lines:
            scores_train_lines.append(lines[0])
            for ln in lines[1:]:
                cols = ln.split("\t")
                if len(cols) >= 2 and cols[1] == "train":
                    scores_train_lines.append(ln)

    return {
        "variant": variant,
        "train_count": len(train_ids),
        "train_rows": train_rows,
        "train_trace_paths": sorted(set(train_trace_paths)),
        "train_scores_tsv": "\n".join(scores_train_lines),
    }


class SafeReportBuilder:
    """
    Reads .claude/hillclimb/<flow>/ and produces:
      - trajectory/scores.tsv
      - state.json (schema: 'hillclimb/v2', strips warnings/errors/trace_stats)
      - report.html (self-contained, CSP-locked, strtab-deduped, >24KB tool payload clipped,
        \\u003c escaped JSON, textContent-only DOM, held-out test transcripts never embedded)
    """

    def __init__(self, flow_dir: Path, *, redact_test_transcripts: bool = True) -> None:
        self.flow_dir = Path(os.path.realpath(flow_dir))
        self.redact_test_transcripts = redact_test_transcripts

    def _discover_variants(self) -> list[str]:
        found: list[str] = []
        for entry in self.flow_dir.iterdir():
            if not entry.is_dir() or os.path.islink(entry):
                continue
            if VARIANT_DIR_RE.match(entry.name) and (entry / "results.jsonl").exists():
                found.append(entry.name)
        def _sort_key(name: str) -> tuple[int, int]:
            return (0, 0) if name == "baseline" else (1, int(name[1:]))
        return sorted(found, key=_sort_key)

    def _compute_source_provenance(self, variants: Sequence[str]) -> dict[str, Any]:
        pairs: list[tuple[str, str]] = []
        for v in variants:
            for fname in ("results.jsonl", "errors.jsonl", "summary.json", "change.md", "change.patch"):
                rel = f"{v}/{fname}"
                p = self.flow_dir / rel
                if p.exists() and not os.path.islink(p) and p.is_file():
                    pairs.append((rel, sha256_file(p)))
        for fname in ("_state.json", "metrics.md", "narrative.md"):
            p = self.flow_dir / fname
            if p.exists() and not os.path.islink(p) and p.is_file():
                pairs.append((fname, sha256_file(p)))
        pairs.sort(key=lambda kv: kv[0])
        h = hashlib.sha256()
        for rel, fsha in pairs:
            h.update(f"{rel}\0{fsha}\n".encode("utf-8"))
        return {
            "path": self.flow_dir.name,
            "n_files": len(pairs),
            "content_sha": h.hexdigest(),
            "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        }

    def _infer_metrics(
        self, state_cfg: dict[str, Any], all_rows: Sequence[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        if state_cfg.get("metrics"):
            return list(state_cfg["metrics"])
        keys: list[str] = []
        seen: set[str] = set()
        for row in all_rows:
            g = row.get("grade")
            if isinstance(g, dict):
                for k in g.keys():
                    if k not in seen:
                        seen.add(k)
                        keys.append(k)
            elif g is not None and "score" not in seen:
                seen.add("score")
                keys.append("score")
        return [{"id": k, "label": k[:14], "kind": "binary"} for k in keys] or [
            {"id": "pass", "label": "Pass", "kind": "binary"}
        ]

    @staticmethod
    def _pick_headline_metric(metrics: Sequence[dict[str, Any]]) -> str:
        for m in metrics:
            if m.get("kind") == "binary":
                return str(m["id"])
        return str(metrics[0]["id"])

    @staticmethod
    def _normalize_grade(raw_grade: Any, metrics: Sequence[dict[str, Any]]) -> dict[str, float]:
        if isinstance(raw_grade, dict):
            return {str(k): float(v) for k, v in raw_grade.items() if isinstance(v, (int, float, bool))}
        if isinstance(raw_grade, bool):
            return {str(metrics[0]["id"]): 1.0 if raw_grade else 0.0}
        if isinstance(raw_grade, (int, float)):
            return {str(metrics[0]["id"]): float(raw_grade)}
        return {}

    def _load_safe_trace(self, rel_trace: str) -> tuple[list[dict[str, Any]] | None, str | None]:
        try:
            resolved = validate_safe_relpath(
                self.flow_dir, rel_trace, require_regular_file=True, forbid_hardlinks=True
            )
        except SecurityPathError as exc:
            return None, f"Rejected unsafe trace path {rel_trace!r}: {exc}"
        try:
            data = json.loads(resolved.read_text(encoding="utf-8"))
        except Exception as exc:
            return None, f"Failed to parse trace {rel_trace!r}: {exc}"
        if not isinstance(data, list):
            return None, f"Trace {rel_trace!r} is not a Turn[] list"
        return data, None

    def load(self) -> dict[str, Any]:
        """Adapter contract: load(flow_dir) -> HillclimbStateV2 dict."""
        warnings: list[str] = []
        errors: list[str] = []
        trace_stats: list[dict[str, Any]] = []

        cfg_path = self.flow_dir / "_state.json"
        state_cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
        train_ids = set(state_cfg.get("train_ids", []))
        val_ids = set(state_cfg.get("val_ids", []))
        test_ids = set(state_cfg.get("test_ids", []))
        custom_prices = state_cfg.get("prices")

        variant_names = self._discover_variants()
        if not variant_names:
            raise RuntimeError(f"No valid variant directories (baseline / v<N>) under {self.flow_dir}")

        raw_by_variant: dict[str, list[dict[str, Any]]] = {}
        all_rows: list[dict[str, Any]] = []
        for v in variant_names:
            rows: list[dict[str, Any]] = []
            with (self.flow_dir / v / "results.jsonl").open("r", encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if line:
                        rows.append(json.loads(line))
            raw_by_variant[v] = rows
            all_rows.extend(rows)

        metrics = self._infer_metrics(state_cfg, all_rows)
        headline_id = self._pick_headline_metric(metrics)
        perf_fields = state_cfg.get("perf_fields") or DEFAULT_PERF_FIELDS

        examples_map: dict[str, dict[str, Any]] = {}
        variant_docs: list[dict[str, Any]] = []

        for v in variant_names:
            v_dir = self.flow_dir / v
            sum_path = v_dir / "summary.json"
            sum_cfg = json.loads(sum_path.read_text(encoding="utf-8")) if sum_path.exists() else {}

            change_md_path = v_dir / "change.md"
            change_rationale = None
            first_desc = sum_cfg.get("description")
            if change_md_path.exists() and not os.path.islink(change_md_path):
                change_rationale = change_md_path.read_text(encoding="utf-8")
                if not first_desc:
                    for ln in change_rationale.splitlines():
                        s = ln.strip()
                        if s and not s.startswith("#"):
                            first_desc = s
                            break

            err_by_class: dict[str, int] = {}
            err_total = 0
            err_path = v_dir / "errors.jsonl"
            if err_path.exists() and not os.path.islink(err_path):
                with err_path.open("r", encoding="utf-8") as fh:
                    for line in fh:
                        line = line.strip()
                        if not line:
                            continue
                        er = json.loads(line)
                        cls = str(er.get("failure_class", "unknown"))
                        err_by_class[cls] = err_by_class.get(cls, 0) + 1
                        err_total += 1

            truncated_count = 0
            models_seen: list[str] = []

            for row in raw_by_variant[v]:
                cid = str(row.get("prompt_id") or row.get("id") or row.get("case_id"))
                rep = int(row.get("rep", 0))
                status = str(row.get("status", "ok"))
                if status == "truncated":
                    truncated_count += 1

                if cid not in examples_map:
                    split_val = None
                    if cid in train_ids:
                        split_val = "train"
                    elif cid in val_ids:
                        split_val = "val"
                    elif cid in test_ids:
                        split_val = "test"
                    ex_entry: dict[str, Any] = {
                        "id": cid,
                        "prompt": str(row.get("prompt", "")),
                        "tags": list(row.get("tags", [])),
                        "results": {vn: [] for vn in variant_names},
                    }
                    if split_val:
                        ex_entry["split"] = split_val
                    if row.get("meta"):
                        ex_entry["meta"] = row["meta"]
                    if row.get("attachments"):
                        safe_atts = []
                        for att in row["attachments"]:
                            ref = att.get("ref", "")
                            try:
                                validate_safe_relpath(
                                    self.flow_dir, ref, require_regular_file=True, forbid_hardlinks=True
                                )
                                safe_atts.append(att)
                            except SecurityPathError as exc:
                                warnings.append(f"Skipped unsafe attachment {ref!r} on {cid}: {exc}")
                        if safe_atts:
                            ex_entry["attachments"] = safe_atts
                    examples_map[cid] = ex_entry

                model_id = row.get("model")
                if model_id and model_id not in models_seen:
                    models_seen.append(str(model_id))

                scores = {} if status != "ok" else self._normalize_grade(row.get("grade"), metrics)
                cost_info = StatsEngine.derive_cost_usd(
                    str(model_id or ""),
                    row.get("usage"),
                    judge_model=row.get("judge_model"),
                    judge_usage=row.get("judge_usage"),
                    prices=custom_prices,
                )
                perf: dict[str, float] = {}
                if cost_info["total_cost_usd"] is not None:
                    perf["cost_usd"] = float(cost_info["total_cost_usd"])
                usage = row.get("usage") or {}
                if "input_tokens" in usage:
                    perf["in_tokens"] = float(usage["input_tokens"])
                if "output_tokens" in usage:
                    perf["out_tokens"] = float(usage["output_tokens"])
                for pkey in ("latency_s", "tool_calls", "web_searches"):
                    if pkey in row and row[pkey] is not None:
                        perf[pkey] = float(row[pkey])

                rep_res: dict[str, Any] = {
                    "rep": rep,
                    "scores": scores,
                    "perf": perf,
                }
                if status != "ok":
                    rep_res["status"] = status
                if model_id:
                    rep_res["model"] = str(model_id)
                if row.get("explanation"):
                    rep_res["explanation"] = row["explanation"]

                safe_cid = SAFE_ID_RE.sub("_", cid)
                rel_trace = f"{v}/traces/{safe_cid}_rep{rep}.json"
                if (self.flow_dir / rel_trace).exists() or os.path.islink(self.flow_dir / rel_trace):
                    turns, warn = self._load_safe_trace(rel_trace)
                    if warn:
                        warnings.append(warn)
                    elif turns is not None:
                        rep_res["trace_ref"] = rel_trace
                        rep_res["transcript"] = turns
                        trace_stats.append({"variant": v, "case_id": cid, "rep": rep, "turns": len(turns)})

                examples_map[cid]["results"][v].append(rep_res)

            v_doc: dict[str, Any] = {"id": v}
            if sum_cfg.get("label"):
                v_doc["label"] = sum_cfg["label"]
            if first_desc:
                v_doc["description"] = first_desc
            if sum_cfg.get("target"):
                v_doc["target"] = sum_cfg["target"]
            if change_rationale:
                v_doc["change_rationale"] = change_rationale
            if len(models_seen) == 1:
                v_doc["model"] = models_seen[0]
            elif len(models_seen) > 1:
                v_doc["model"] = models_seen
            if sum_cfg.get("suspicious"):
                note = (
                    sum_cfg["suspicious"]["note"]
                    if isinstance(sum_cfg["suspicious"], dict)
                    else str(sum_cfg["suspicious"])
                )
                v_doc["suspicious"] = {"note": note}
            if err_total > 0 or truncated_count > 0:
                v_doc["errors"] = {
                    "total": err_total,
                    "by_class": err_by_class,
                    "truncated": truncated_count,
                }
            patch_path = v_dir / "change.patch"
            if patch_path.exists() and not os.path.islink(patch_path):
                v_doc["diffs"] = {
                    "incremental": [
                        {"rel_path": f"{v}/change.patch", "unified_diff": patch_path.read_text(encoding="utf-8")}
                    ],
                    "cumulative": [],
                }
            variant_docs.append(v_doc)

        examples_list = [examples_map[k] for k in sorted(examples_map.keys())]

        base_id = variant_docs[0]["id"]
        splits_present = sorted({ex.get("split", "all") for ex in examples_list})
        if "all" not in splits_present:
            splits_present.append("all")

        def _case_means(v_id: str, m_id: str, split_filter: str) -> dict[str, float]:
            out: dict[str, float] = {}
            for ex in examples_list:
                if split_filter != "all" and ex.get("split") != split_filter:
                    continue
                ok_vals = [
                    r["scores"][m_id]
                    for r in ex["results"].get(v_id, [])
                    if r.get("status", "ok") == "ok" and m_id in r.get("scores", {})
                ]
                if ok_vals:
                    out[ex["id"]] = sum(ok_vals) / len(ok_vals)
            return out

        for v_doc in variant_docs[1:]:
            v_id = v_doc["id"]
            paired_map: dict[str, dict[str, Any]] = {}
            for sp in splits_present:
                sp_map: dict[str, Any] = {}
                for m in metrics:
                    m_id = m["id"]
                    pd = StatsEngine.paired_delta(
                        _case_means(v_id, m_id, sp), _case_means(base_id, m_id, sp)
                    )
                    if pd is not None:
                        sp_map[m_id] = pd.to_dict()
                if sp_map:
                    paired_map[sp] = sp_map
            if paired_map:
                v_doc["paired"] = paired_map

        summary: dict[str, Any] = {"headline_metric": headline_id}
        best_cfg = state_cfg.get("best") or {}
        if "round" in best_cfg:
            r = int(best_cfg["round"])
            summary["best_variant"] = "baseline" if r == 0 else f"v{r}"
        else:
            summary["best_variant"] = variant_docs[-1]["id"]
        narr_path = self.flow_dir / "narrative.md"
        if narr_path.exists() and not os.path.islink(narr_path):
            summary["narrative"] = narr_path.read_text(encoding="utf-8")

        best_id = summary["best_variant"]
        for sp in ("test", "val", "train"):
            cm = _case_means(best_id, headline_id, sp)
            if cm:
                score = sum(cm.values()) / len(cm)
                n = len(cm)
                pd = (
                    StatsEngine.paired_delta(cm, _case_means(base_id, headline_id, sp))
                    if best_id != base_id
                    else None
                )
                split_obj: dict[str, Any] = {"score": round(score, 6), "n": n}
                if pd is not None:
                    split_obj["significant"] = pd.significant
                summary[sp] = split_obj

        metrics_md_path = self.flow_dir / "metrics.md"
        state_doc: dict[str, Any] = {
            "schema": SCHEMA_VERSION,
            "source": self._compute_source_provenance(variant_names),
            "metrics": metrics,
            "perf_fields": perf_fields,
            "variants": variant_docs,
            "examples": examples_list,
            "summary": summary,
            "warnings": warnings,
            "errors": errors,
            "trace_stats": trace_stats,
        }
        if metrics_md_path.exists() and not os.path.islink(metrics_md_path):
            state_doc["metrics_md"] = metrics_md_path.read_text(encoding="utf-8")
        return state_doc

    @staticmethod
    def _strip_internal_diagnostics(state: dict[str, Any]) -> dict[str, Any]:
        cleaned = copy.deepcopy(state)
        for key in ("warnings", "errors", "trace_stats"):
            cleaned.pop(key, None)
        return cleaned

    def _prepare_embed_state(self, state: dict[str, Any]) -> dict[str, Any]:
        embed = self._strip_internal_diagnostics(state)

        for ex in embed.get("examples", []):
            is_test = ex.get("split") == "test"
            for v_id, reps in ex.get("results", {}).items():
                for rep in reps:
                    trace_ref = rep.get("trace_ref", f"{v_id}/traces/{ex['id']}_rep{rep.get('rep', 0)}.json")
                    if self.redact_test_transcripts and is_test:
                        rep.pop("transcript", None)
                        rep.pop("explanation", None)
                        continue
                    turns = rep.get("transcript")
                    if not turns:
                        continue
                    for turn in turns:
                        if turn.get("role") in ("tool_call", "tool_result"):
                            content = str(turn.get("content", ""))
                            raw_bytes = content.encode("utf-8")
                            if len(raw_bytes) > TOOL_PAYLOAD_MAX_BYTES:
                                prefix = raw_bytes[:TOOL_PAYLOAD_MAX_BYTES].decode("utf-8", errors="ignore")
                                turn["content"] = (
                                    f"{prefix}\n... [clipped at 24 KB of {len(raw_bytes)} bytes; "
                                    f"see trace file: {trace_ref}]"
                                )

        freq: dict[str, int] = {}
        for ex in embed.get("examples", []):
            for reps in ex.get("results", {}).values():
                for rep in reps:
                    for turn in rep.get("transcript", []) or []:
                        for field in ("content", "thinking"):
                            val = turn.get(field)
                            if isinstance(val, str) and len(val.encode("utf-8")) >= STRTAB_MIN_BYTES:
                                freq[val] = freq.get(val, 0) + 1

        strtab: dict[str, str] = {}
        val_to_ref: dict[str, str] = {}
        idx = 0
        for val, count in freq.items():
            if count >= 2:
                key = f"s{idx}"
                idx += 1
                strtab[key] = val
                val_to_ref[val] = f"\u0001S:{key}"

        if strtab:
            for ex in embed.get("examples", []):
                for reps in ex.get("results", {}).values():
                    for rep in reps:
                        for turn in rep.get("transcript", []) or []:
                            for field in ("content", "thinking"):
                                val = turn.get(field)
                                if isinstance(val, str) and val in val_to_ref:
                                    turn[field] = val_to_ref[val]
            embed["strtab"] = strtab

        return embed

    def write_scores_tsv(self, state: dict[str, Any]) -> Path:
        """Write trajectory/scores.tsv with CSV/TSV formula-injection protection."""
        traj_dir = self.flow_dir / "trajectory"
        traj_dir.mkdir(parents=True, exist_ok=True)
        out_path = traj_dir / "scores.tsv"

        headline_id = state["summary"]["headline_metric"]
        variant_ids = [v["id"] for v in state["variants"]]

        lines = ["\t".join(["case_id", "split", "tag0", *variant_ids])]
        for ex in state["examples"]:
            tag0 = ex["tags"][0] if ex.get("tags") else ""
            row_cells = [
                sanitize_spreadsheet_cell(ex["id"]),
                sanitize_spreadsheet_cell(ex.get("split", "")),
                sanitize_spreadsheet_cell(tag0),
            ]
            for v_id in variant_ids:
                ok_vals = [
                    r["scores"][headline_id]
                    for r in ex["results"].get(v_id, [])
                    if r.get("status", "ok") == "ok" and headline_id in r.get("scores", {})
                ]
                cell = f"{(sum(ok_vals) / len(ok_vals)):.4f}" if ok_vals else ""
                row_cells.append(sanitize_spreadsheet_cell(cell))
            lines.append("\t".join(row_cells))

        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return out_path

    def build(self) -> dict[str, Any]:
        """Build trajectory/scores.tsv, state.json, and CSP-locked report.html."""
        full_state = self.load()
        diagnostics = {
            "warnings": list(full_state.get("warnings", [])),
            "errors": list(full_state.get("errors", [])),
            "trace_stats": list(full_state.get("trace_stats", [])),
        }

        scores_tsv_path = self.write_scores_tsv(full_state)

        clean_state = self._strip_internal_diagnostics(full_state)
        state_json_path = self.flow_dir / "state.json"
        state_json_path.write_text(
            json.dumps(clean_state, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

        embed_state = self._prepare_embed_state(full_state)
        report_html_path = self.flow_dir / "report.html"
        report_html_path.write_text(self._render_html(embed_state), encoding="utf-8")

        return {
            "scores_tsv": scores_tsv_path,
            "state_json": state_json_path,
            "report_html": report_html_path,
            "diagnostics": diagnostics,
            "strtab_entries": len(embed_state.get("strtab", {})),
        }

    @staticmethod
    def _render_html(embed_state: dict[str, Any]) -> str:
        title = html.escape(f"Hillclimb Report — {embed_state['source']['path']}", quote=True)
        payload = safe_json_for_script(embed_state)
        return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{CSP_POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #FAF9F5; color: #141413; margin: 24px; line-height: 1.45; }}
  h1, h2 {{ margin: 0 0 12px 0; }}
  .meta {{ color: #555; font-size: 13px; margin-bottom: 16px; }}
  table {{ border-collapse: collapse; width: 100%; margin: 12px 0 24px 0; background: #fff; }}
  th, td {{ border: 1px solid #ddd; padding: 6px 10px; text-align: left; font-size: 13px; vertical-align: top; }}
  th {{ background: #f2f0e8; }}
  .sig-pos {{ background: #e3f5e8; font-weight: 600; }}
  .sig-neg {{ background: #fde8e8; font-weight: 600; }}
  .within-noise {{ color: #777; }}
  .warn {{ background: #fff3cd; color: #856404; }}
</style>
</head>
<body>
  <h1 id="hdr-title"></h1>
  <div id="hdr-meta" class="meta"></div>
  <h2>Variants Summary</h2>
  <table id="tbl-variants"><thead><tr><th>Variant</th><th>Description</th><th>Headline Mean</th><th>Paired Delta (vs baseline)</th><th>Errors / Truncated</th></tr></thead><tbody></tbody></table>
  <h2>Per-Case Scores</h2>
  <table id="tbl-cases"><thead><tr id="cases-head"></tr></thead><tbody></tbody></table>
  <script id="hc-state" type="application/json">{payload}</script>
  <script>
  (function () {{
    "use strict";
    function resolveStrtab(node, strtab) {{
      if (!strtab) return node;
      if (typeof node === "string") {{
        if (node.indexOf("\\u0001S:") === 0) {{
          var key = node.slice(3);
          return Object.prototype.hasOwnProperty.call(strtab, key) ? strtab[key] : node;
        }}
        return node;
      }}
      if (Array.isArray(node)) {{
        for (var i = 0; i < node.length; i++) node[i] = resolveStrtab(node[i], strtab);
        return node;
      }}
      if (node && typeof node === "object") {{
        var ks = Object.keys(node);
        for (var j = 0; j < ks.length; j++) {{
          var k = ks[j];
          if (k !== "strtab") node[k] = resolveStrtab(node[k], strtab);
        }}
      }}
      return node;
    }}

    function el(tag, text, cls) {{
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }}

    var state = JSON.parse(document.getElementById("hc-state").textContent);
    resolveStrtab(state, state.strtab);
    var headline = (state.summary && state.summary.headline_metric) || state.metrics[0].id;

    document.getElementById("hdr-title").textContent = "Hillclimb v2 Report: " + state.source.path;
    document.getElementById("hdr-meta").textContent =
      "Schema: " + state.schema + " | Headline: " + headline +
      " | Variants: " + state.variants.length + " | Cases: " + state.examples.length +
      " | Generated: " + state.source.generated_at;

    // Render variants summary via textContent only
    var vBody = document.querySelector("#tbl-variants tbody");
    state.variants.forEach(function (v) {{
      var tr = document.createElement("tr");
      var vals = [];
      state.examples.forEach(function (ex) {{
        var ok = (ex.results[v.id] || []).filter(function (r) {{ return (r.status || "ok") === "ok" && headline in (r.scores || {{}}); }});
        if (ok.length) {{
          var m = ok.reduce(function (a, b) {{ return a + b.scores[headline]; }}, 0) / ok.length;
          vals.push(m);
        }}
      }});
      var meanTxt = vals.length ? (vals.reduce(function (a, b) {{ return a + b; }}, 0) / vals.length).toFixed(4) : "not measured";
      var label = v.id + (state.summary && state.summary.best_variant === v.id ? " [BEST]" : "");
      tr.appendChild(el("td", label));
      tr.appendChild(el("td", v.description || ""));
      tr.appendChild(el("td", meanTxt));

      var pdCell = el("td", "—");
      var pd = v.paired && (v.paired.test || v.paired.all) && (v.paired.test || v.paired.all)[headline];
      if (pd) {{
        var txt = (pd.mean >= 0 ? "+" : "") + pd.mean.toFixed(4) + " [" + pd.ci_lo.toFixed(4) + ", " + pd.ci_hi.toFixed(4) + "] (n=" + pd.n + ")";
        pdCell.textContent = pd.significant ? txt : txt + " (within noise)";
        pdCell.className = pd.significant ? (pd.mean > 0 ? "sig-pos" : "sig-neg") : "within-noise";
      }}
      tr.appendChild(pdCell);

      var errTxt = v.errors ? ("err=" + v.errors.total + ", trunc=" + v.errors.truncated) : "0";
      tr.appendChild(el("td", errTxt, v.errors ? "warn" : ""));
      vBody.appendChild(tr);
    }});

    // Render per-case table via textContent only
    var cHead = document.getElementById("cases-head");
    ["Case", "Split", "Tags", "Prompt"].concat(state.variants.map(function (v) {{ return v.id; }})).forEach(function (h) {{
      cHead.appendChild(el("th", h));
    }});
    var cBody = document.querySelector("#tbl-cases tbody");
    state.examples.forEach(function (ex) {{
      var tr = document.createElement("tr");
      tr.appendChild(el("td", ex.id));
      tr.appendChild(el("td", ex.split || ""));
      tr.appendChild(el("td", (ex.tags || []).join(", ")));
      tr.appendChild(el("td", ex.prompt));
      state.variants.forEach(function (v) {{
        var reps = ex.results[v.id] || [];
        var ok = reps.filter(function (r) {{ return (r.status || "ok") === "ok" && headline in (r.scores || {{}}); }});
        var cellTxt = ok.length ? (ok.reduce(function (a, b) {{ return a + b.scores[headline]; }}, 0) / ok.length).toFixed(2) + " (" + ok.length + "/" + reps.length + ")" : "—";
        tr.appendChild(el("td", cellTxt));
      }});
      cBody.appendChild(tr);
    }});
  }})();
  </script>
</body>
</html>
"""


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------

def _cli_main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(description="AGY Ship Hillclimb v2 Runtime")
    parser.add_argument("--approve-harness", action="store_true", help="Record fresh harness SHA256")
    parser.add_argument("--verify-harness", action="store_true", help="Verify harness SHA256 (exits 2 on mismatch)")
    parser.add_argument("--build-report", action="store_true", help="Build scores.tsv, state.json, and report.html")
    parser.add_argument("--flow-dir", type=Path, help="Flow directory (.claude/hillclimb/<flow>)")
    parser.add_argument("--repo-root", type=Path, help="Repository root directory")
    parser.add_argument("--runner-path", type=Path, default=Path(__file__), help="Runner script path")
    args = parser.parse_args(argv)

    if args.approve_harness or args.verify_harness:
        if not args.flow_dir or not args.repo_root:
            print("ERROR: --flow-dir and --repo-root are required", file=sys.stderr)
            return 1
        gate = HarnessIntegrityGate(args.repo_root, args.flow_dir, args.runner_path)
        if args.approve_harness:
            digest, covered = gate.approve()
            print(f"Approved harness_sha={digest} ({len(covered)} files)")
            return 0
        try:
            digest = gate.verify()
            print(f"Verified harness_sha={digest}")
            return 0
        except HarnessTamperedError as exc:
            print(str(exc), file=sys.stderr)
            return 2

    if args.build_report:
        if not args.flow_dir:
            print("ERROR: --flow-dir is required for --build-report", file=sys.stderr)
            return 1
        out = SafeReportBuilder(args.flow_dir).build()
        print(json.dumps({k: str(v) if isinstance(v, Path) else v for k, v in out.items()}, indent=2))
        return 0

    return run_self_tests()


def run_self_tests() -> int:
    """Built-in smoke suite exercised by CLI or unittest."""
    with tempfile.TemporaryDirectory(prefix="agy_hc_smoke_") as tmp:
        root = Path(tmp)
        eval_dir = root / "eval"
        eval_dir.mkdir(parents=True)
        flow_dir = root / ".claude" / "hillclimb" / "smoke"
        flow_dir.mkdir(parents=True)
        runner_stub = eval_dir / "run-eval.py"
        runner_stub.write_text("# runner\n", encoding="utf-8")
        (flow_dir / "_state.json").write_text(
            json.dumps({"harness_paths": ["eval/run-eval.py"]}), encoding="utf-8"
        )
        gate = HarnessIntegrityGate(root, flow_dir, runner_stub)
        digest, _ = gate.approve()
        assert gate.verify() == digest
    print("hillclimb_engine smoke OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli_main(sys.argv[1:]))
