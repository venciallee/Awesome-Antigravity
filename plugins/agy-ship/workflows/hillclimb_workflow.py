"""
workflows/hillclimb_workflow.py — Production Antigravity `run_workflow` script
implementing the isolated Dual-Loop Hillclimb v2 cycle:

  1. Verify Harness Integrity (--verify-harness; exit 2 hard stop, never auto-approves)
  2. Build Train-Only Handoff Manifest (zero held-out test_ids leakage!)
  3. Analyze via fresh stateless `hillclimb-analyzer` subagent (or Step 4.5 5-bucket triage on stall)
  4. De-fluff Pass + Noise-Floor Ceiling Gate + Off-Limits / Harness-Path Protection
  5. Apply single root-cause unified diff in an isolated `workspace="branch"` agent
  6. Run eval runner with `--verify-harness` + verify N*R rows on disk
  7. Build CSP-locked `report.html` + evaluate PairedDelta & 4-quadrant Train/Test verdict

Invoke via Antigravity `run_workflow`:
  run_workflow(
      ScriptPath="<plugin_root>/workflows/hillclimb_workflow.py",
      Description="Run isolated hillclimb v2 iteration",
      Args={
          "repo_root": ".",
          "flow_dir": ".claude/hillclimb/agent-harness",
          "artifact_path": "prompts/system.md",
          "runner_cmd": "python3 eval/run_eval.py",
          "max_rounds": 3,
          "plateau_k": 3,
          "max_seconds": 1800,
          "max_tokens": 600000,
      },
  )
"""

import json
import os
import subprocess
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Configuration from `args` (injected by run_workflow)
# ---------------------------------------------------------------------------

REPO_ROOT = Path(os.path.realpath(args.get("repo_root", WORKSPACES[0] if WORKSPACES else ".")))
FLOW_DIR = Path(os.path.realpath(REPO_ROOT / args.get("flow_dir", ".claude/hillclimb/default")))
ARTIFACT_PATH = str(args.get("artifact_path", "REVIEW.md"))
RUNNER_CMD = str(args.get("runner_cmd", "python3 eval/run_eval.py"))
MAX_ROUNDS = int(args.get("max_rounds", 3))
PLATEAU_K = int(args.get("plateau_k", 3))
MAX_SECONDS = int(args.get("max_seconds", 1800))
MAX_TOKENS = int(args.get("max_tokens", 600_000))
OFF_LIMITS = list(args.get("off_limits", []))

# Locate sibling runtime/hillclimb_engine.py relative to this workflow file
PLUGIN_ROOT = Path(os.path.realpath(__file__)).parent.parent
ENGINE_SCRIPT = PLUGIN_ROOT / "runtime" / "hillclimb_engine.py"
if str(PLUGIN_ROOT / "runtime") not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT / "runtime"))

import hillclimb_engine as hc  # noqa: E402

# ---------------------------------------------------------------------------
# Structured Schemas for Workflow Agents
# ---------------------------------------------------------------------------

PROPOSAL_SCHEMA = {
    "type": "object",
    "required": [
        "status",
        "behavior_name",
        "affected_train_cases",
        "estimated_max_gain",
        "rationale_md",
        "unified_diff",
        "expected_regressions",
        "cited_traces",
    ],
    "properties": {
        "status": {"type": "string", "enum": ["propose", "below_noise_floor", "stall_categorize"]},
        "behavior_name": {"type": "string"},
        "affected_train_cases": {"type": "integer"},
        "estimated_max_gain": {"type": "number"},
        "rationale_md": {"type": "string"},
        "unified_diff": {"type": "string"},
        "expected_regressions": {"type": "array", "items": {"type": "string"}},
        "cited_traces": {"type": "array", "items": {"type": "string"}},
    },
}

DEFLUFF_SCHEMA = {
    "type": "object",
    "required": ["approved", "cleaned_diff", "removed_fluff", "reason"],
    "properties": {
        "approved": {"type": "boolean"},
        "cleaned_diff": {"type": "string"},
        "removed_fluff": {"type": "array", "items": {"type": "string"}},
        "reason": {"type": "string"},
    },
}

BUCKET_SCHEMA = {
    "type": "object",
    "required": ["artifact_gap", "grader_disagreement", "harness_infra", "structural", "variance", "recommend_breadth_pass", "summary_md"],
    "properties": {
        "artifact_gap": {"type": "integer"},
        "grader_disagreement": {"type": "integer"},
        "harness_infra": {"type": "integer"},
        "structural": {"type": "integer"},
        "variance": {"type": "integer"},
        "recommend_breadth_pass": {"type": "boolean"},
        "summary_md": {"type": "string"},
    },
}

APPLY_SCHEMA = {
    "type": "object",
    "required": ["applied", "touched_files", "snapshot_text", "error"],
    "properties": {
        "applied": {"type": "boolean"},
        "touched_files": {"type": "array", "items": {"type": "string"}},
        "snapshot_text": {"type": "string"},
        "error": {"type": "string"},
    },
}


def _verify_harness_gate() -> None:
    """Hard fail-closed SHA256 verification. NEVER passes --approve-harness automatically."""
    proc = subprocess.run(
        [
            sys.executable,
            str(ENGINE_SCRIPT),
            "--verify-harness",
            "--flow-dir",
            str(FLOW_DIR),
            "--repo-root",
            str(REPO_ROOT),
        ],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"HarnessIntegrityGate blocked run (exit {proc.returncode}). "
            f"Human must review diff and run --approve-harness:\n{proc.stderr.strip()}"
        )
    log("Harness integrity gate verified:", proc.stdout.strip())


def _extract_split_mean(state_doc: dict, variant_id: str, metric_id: str, split_name: str):
    vals = []
    for ex in state_doc.get("examples", []):
        if ex.get("split") != split_name:
            continue
        ok = [
            r["scores"][metric_id]
            for r in ex.get("results", {}).get(variant_id, [])
            if r.get("status", "ok") == "ok" and metric_id in r.get("scores", {})
        ]
        if ok:
            vals.append(sum(ok) / len(ok))
    return (sum(vals) / len(vals)) if vals else None


async def run_hillclimb_loop(scope):
    phase("Verify Harness & Baseline State")
    _verify_harness_gate()

    state_path = FLOW_DIR / "_state.json"
    state_cfg = json.loads(state_path.read_text(encoding="utf-8"))
    reps = int(state_cfg.get("reps", 2))
    test_ids = list(state_cfg.get("test_ids", []))
    train_ids = list(state_cfg.get("train_ids", []))
    harness_paths = set(state_cfg.get("harness_paths", []))
    goal = state_cfg.get("goal", {"target": "pass", "direction": "higher", "hold": ["cost_usd"]})

    noise_floor = hc.StatsEngine.noise_floor_half_width(max(1, len(test_ids)), reps)
    log(
        f"Flow={FLOW_DIR.name} | train={len(train_ids)} test={len(test_ids)} reps={reps} "
        f"| noise_floor=±{noise_floor:.3f} | goal={goal}"
    )

    stall_streak = 0
    current_round = int(state_cfg.get("current_round", 0))
    prev_variant = "baseline" if current_round == 0 else f"v{current_round}"
    history = []

    for step_idx in range(MAX_ROUNDS):
        next_round = current_round + 1
        next_variant = f"v{next_round}"
        phase(f"Round {next_round}: Train-Only Analysis")

        # Strict physical isolation: ONLY train_ids rows and explicit trace paths leave disk
        train_manifest = hc.build_train_only_manifest(FLOW_DIR, prev_variant)
        artifact_abs = hc.validate_safe_relpath(
            REPO_ROOT, ARTIFACT_PATH, require_regular_file=True, forbid_hardlinks=False
        )
        artifact_text = artifact_abs.read_text(encoding="utf-8")

        # Step 4.5 Stall Categorization when 2+ consecutive rounds fail to clear noise
        if stall_streak >= 2:
            phase(f"Round {next_round}: Step 4.5 Stall 5-Bucket Categorization")
            triage_prompt = (
                f"Categorize ALL remaining train-split failures for variant `{prev_variant}` into the 5 buckets "
                "(artifact_gap, grader_disagreement, harness_infra, structural, variance).\n"
                f"Target metric: {goal['target']} ({goal.get('direction', 'higher')} is better).\n"
                "HARD ISOLATION: Read ONLY the explicit train trace paths listed below. NEVER read any other file under traces/.\n"
                f"Explicit train trace paths:\n{json.dumps(train_manifest['train_trace_paths'], indent=2)}\n"
                f"Train rows:\n{json.dumps(train_manifest['train_rows'][:40], indent=2)}\n"
            )
            buckets = await agent(
                triage_prompt,
                schema=BUCKET_SCHEMA,
                type_name="hillclimb-analyzer",
                role=f"Step 4.5 Triage (v{next_round})",
                workspace="inherit",
            )
            v_dir = FLOW_DIR / next_variant
            v_dir.mkdir(parents=True, exist_ok=True)
            (v_dir / "change.md").write_text(buckets["summary_md"], encoding="utf-8")
            log("Step 4.5 buckets:", json.dumps(buckets))
            history.append({"round": next_round, "action": "stall_triage", "buckets": buckets})
            break

        # Fresh stateless Analyzer subagent (train-only!)
        analyze_prompt = (
            f"Analyze train-split failures for `{prev_variant}` and propose ONE root-cause unified diff to `{ARTIFACT_PATH}`.\n"
            f"Goal: target=`{goal['target']}` ({goal.get('direction', 'higher')} is better); guardrails={goal.get('hold', [])}.\n"
            f"Noise floor on target: ±{noise_floor:.4f}. If estimated max gain <= noise floor, return status='below_noise_floor'.\n"
            f"Off-limits (DO NOT TOUCH): {OFF_LIMITS + sorted(harness_paths)}\n"
            "HARD ISOLATION RULE: Read ONLY the explicit train trace paths listed below. NEVER touch test_ids or scan traces/.\n"
            f"Current `{ARTIFACT_PATH}`:\n```text\n{artifact_text}\n```\n"
            f"Train scores.tsv:\n{train_manifest['train_scores_tsv']}\n"
            f"Explicit train trace paths:\n{json.dumps(train_manifest['train_trace_paths'], indent=2)}\n"
        )
        proposal = await agent(
            analyze_prompt,
            schema=PROPOSAL_SCHEMA,
            type_name="hillclimb-analyzer",
            role=f"Train Analyzer (v{next_round})",
            workspace="inherit",
        )
        if proposal["status"] != "propose" or proposal["estimated_max_gain"] <= noise_floor:
            log(
                f"Round {next_round} halted before apply: status={proposal['status']}, "
                f"est_gain={proposal['estimated_max_gain']:.4f} <= noise_floor={noise_floor:.4f}"
            )
            stall_streak += 1
            history.append({"round": next_round, "action": "skipped_below_noise", "proposal": proposal})
            continue

        # De-fluff pass
        phase(f"Round {next_round}: De-fluff Pass")
        defluff_prompt = (
            "Perform a strict De-fluff Pass on the proposed unified diff.\n"
            "Cut any platitudes, restatements of default model behavior, or non-operational advice "
            "('be careful', 'think step by step', 'double-check everything').\n"
            f"Ensure ZERO edits touch off-limits or harness paths: {OFF_LIMITS + sorted(harness_paths)}.\n"
            f"Proposed diff:\n```diff\n{proposal['unified_diff']}\n```\n"
        )
        cleaned = await agent(
            defluff_prompt,
            schema=DEFLUFF_SCHEMA,
            role=f"De-fluff Gate (v{next_round})",
            model="flash",
            workspace="inherit",
        )
        if not cleaned["approved"] or not cleaned["cleaned_diff"].strip():
            log(f"Round {next_round} rejected by De-fluff gate: {cleaned['reason']}")
            stall_streak += 1
            continue

        # Isolated branch application check (ephemeral clone verifies diff applies cleanly)
        phase(f"Round {next_round}: Isolated Apply & Patch Verification")
        apply_prompt = (
            f"Apply the cleaned unified diff to `{ARTIFACT_PATH}` in this isolated branch workspace, "
            "verify it applies cleanly, and return the resulting full file text in `snapshot_text`.\n"
            f"Diff:\n```diff\n{cleaned['cleaned_diff']}\n```\n"
        )
        applied = await agent(
            apply_prompt,
            schema=APPLY_SCHEMA,
            role=f"Isolated Apply (v{next_round})",
            workspace="branch",
        )
        if not applied["applied"]:
            log(f"Round {next_round} patch failed to apply in isolated branch: {applied['error']}")
            stall_streak += 1
            continue

        # Guard against touching any harness_paths or off-limits paths
        forbidden = set(OFF_LIMITS) | harness_paths
        if any(p in forbidden for p in applied["touched_files"]):
            raise RuntimeError(f"Refused patch touching forbidden/harness path: {applied['touched_files']}")

        # Persist vN/change.md, vN/change.patch, before/after snapshots, and update artifact
        v_dir = FLOW_DIR / next_variant
        v_dir.mkdir(parents=True, exist_ok=True)
        (v_dir / "change.md").write_text(proposal["rationale_md"], encoding="utf-8")
        (v_dir / "change.patch").write_text(cleaned["cleaned_diff"], encoding="utf-8")
        snap_base = Path(ARTIFACT_PATH).stem
        snap_ext = Path(ARTIFACT_PATH).suffix or ".txt"
        (v_dir / f"{snap_base}.before{snap_ext}").write_text(artifact_text, encoding="utf-8")
        (v_dir / f"{snap_base}{snap_ext}").write_text(applied["snapshot_text"], encoding="utf-8")
        artifact_abs.write_text(applied["snapshot_text"], encoding="utf-8")

        # Re-verify harness integrity BEFORE running eval
        phase(f"Round {next_round}: Run Eval & PairedDelta Gate")
        _verify_harness_gate()

        run_proc = subprocess.run(
            f"{RUNNER_CMD} --variant {next_variant}",
            cwd=str(REPO_ROOT),
            shell=True,
            capture_output=True,
            text=True,
        )
        if run_proc.returncode != 0:
            # Revert artifact immediately on failed run
            artifact_abs.write_text(artifact_text, encoding="utf-8")
            raise RuntimeError(f"Eval runner failed (exit {run_proc.returncode}): {run_proc.stderr}")

        # Build CSP-locked report & compute PairedDelta
        report_info = hc.SafeReportBuilder(FLOW_DIR, redact_test_transcripts=True).build()
        built_state = json.loads(Path(report_info["state_json"]).read_text(encoding="utf-8"))
        headline = built_state["summary"]["headline_metric"]
        v_doc = next(v for v in built_state["variants"] if v["id"] == next_variant)
        paired_test = v_doc.get("paired", {}).get("test", {}).get(headline)

        prev_train = _extract_split_mean(built_state, prev_variant, headline, "train")
        curr_train = _extract_split_mean(built_state, next_variant, headline, "train")
        prev_test = _extract_split_mean(built_state, prev_variant, headline, "test")
        curr_test = _extract_split_mean(built_state, next_variant, headline, "test")

        # 4-quadrant Train/Test keep vs revert decision
        train_up = (curr_train is not None and prev_train is not None and curr_train > prev_train)
        test_sig_up = bool(paired_test and paired_test["significant"] and paired_test["mean"] > 0)
        if test_sig_up:
            verdict = "keep"
            stall_streak = 0
            current_round = next_round
            prev_variant = next_variant
            state_cfg["current_round"] = current_round
            state_cfg["best"] = {"round": current_round, "test_score": curr_test}
            state_path.write_text(json.dumps(state_cfg, indent=2) + "\n", encoding="utf-8")
        else:
            verdict = "revert_overfit" if train_up else "revert_no_gain"
            stall_streak += 1
            # Revert real artifact back to previous version
            artifact_abs.write_text(artifact_text, encoding="utf-8")

        log(
            f"Round {next_round} [{verdict}] | train: {prev_train}->{curr_train} "
            f"| test: {prev_test}->{curr_test} | paired_test={paired_test} "
            f"| report={report_info['report_html']}"
        )
        history.append({
            "round": next_round,
            "verdict": verdict,
            "paired_test": paired_test,
            "report_html": str(report_info["report_html"]),
        })
        if stall_streak >= PLATEAU_K:
            log(f"Plateau reached ({stall_streak} consecutive rounds without clearing noise).")
            break

    log("Total workflow tokens:", tokens_used(scope)["total_tokens"])
    return history


try:
    results = await with_budget(
        run_hillclimb_loop,
        max_tokens=MAX_TOKENS,
        max_agents=max(4, MAX_ROUNDS * 4),
        max_seconds=MAX_SECONDS,
    )
    print(json.dumps({"ok": True, "rounds": results}, indent=2))
except BudgetExceeded as exc:
    log("Hillclimb workflow stopped by budget:", exc)
    print(json.dumps({"ok": False, "reason": "budget_exceeded", "detail": str(exc)}, indent=2))
