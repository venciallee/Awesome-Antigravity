#!/usr/bin/env python3
"""
tests/test_hillclimb_engine.py — Complete unittest suite for AGY Ship Track D:
  - runtime/hillclimb_engine.py (all 6 core suites + build_train_only_manifest)
  - workflows/hillclimb_workflow.py (top-level await compile & primitive checks)
  - skills/self-improve/SKILL.md & agents/hillclimb-analyzer.md (frontmatter & contracts)
  - templates/hillclimb/harness-audit-preset.json & skill-eval-preset/*
"""

from __future__ import annotations

import ast
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
RUNTIME_DIR = PLUGIN_ROOT / "runtime"
if str(RUNTIME_DIR) not in sys.path:
    sys.path.insert(0, str(RUNTIME_DIR))

import hillclimb_engine as hc  # noqa: E402


def _parse_frontmatter(path: Path) -> dict[str, str]:
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        raise AssertionError(f"{path} missing opening '---' YAML frontmatter")
    end_idx = None
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            end_idx = i
            break
    if end_idx is None:
        raise AssertionError(f"{path} missing closing '---' YAML frontmatter")
    fm: dict[str, str] = {}
    current_key = None
    for ln in lines[1:end_idx]:
        if re.match(r"^[A-Za-z0-9_-]+:", ln):
            k, _, v = ln.partition(":")
            current_key = k.strip()
            fm[current_key] = v.strip()
        elif current_key and ln.startswith("  "):
            fm[current_key] = (fm[current_key] + " " + ln.strip()).strip()
    return fm


class TestHillclimbEngine(unittest.TestCase):
    def test_1_stratified_splitter_and_balance(self) -> None:
        cases = []
        for i in range(18):
            tag = ["auth", "billing", "cache"][i % 3]
            cases.append({
                "prompt_id": f"case_{i:02d}",
                "prompt": f"Diagnose {tag} issue #{i}",
                "tags": [tag, "p1" if i % 2 == 0 else "p2"],
            })
        train_ids, test_ids = hc.StratifiedSplitter.split(cases, test_fraction=1.0 / 3.0, seed=7)
        self.assertEqual(len(train_ids), 12)
        self.assertEqual(len(test_ids), 6)
        self.assertTrue(set(train_ids).isdisjoint(set(test_ids)))
        bal = hc.StratifiedSplitter.check_baseline_balance([0.5] * 12, [0.5] * 6, reps=2)
        self.assertTrue(bal["balanced"])

    def test_2_harness_integrity_gate_cli_exit_2_on_tamper(self) -> None:
        engine_path = RUNTIME_DIR / "hillclimb_engine.py"
        with tempfile.TemporaryDirectory(prefix="agy_hc_gate_") as tmp:
            root = Path(tmp)
            eval_dir = root / "eval"
            eval_dir.mkdir(parents=True)
            flow_dir = root / ".claude" / "hillclimb" / "gate-flow"
            flow_dir.mkdir(parents=True)

            runner_stub = eval_dir / "run_eval.py"
            grader_stub = eval_dir / "grade.py"
            lockfile = root / "package-lock.json"
            runner_stub.write_text("# runner v1\n", encoding="utf-8")
            grader_stub.write_text("# grader v1\n", encoding="utf-8")
            lockfile.write_text('{"lockfileVersion":3}\n', encoding="utf-8")
            (flow_dir / "_state.json").write_text(
                json.dumps({"harness_paths": ["eval/run_eval.py", "eval/grade.py"]}),
                encoding="utf-8",
            )

            # Unapproved -> exit 2
            r_unapproved = subprocess.run(
                [
                    sys.executable, str(engine_path), "--verify-harness",
                    "--flow-dir", str(flow_dir), "--repo-root", str(root),
                    "--runner-path", str(runner_stub),
                ],
                capture_output=True, text=True,
            )
            self.assertEqual(r_unapproved.returncode, 2)

            # Approve -> exit 0
            r_approve = subprocess.run(
                [
                    sys.executable, str(engine_path), "--approve-harness",
                    "--flow-dir", str(flow_dir), "--repo-root", str(root),
                    "--runner-path", str(runner_stub),
                ],
                capture_output=True, text=True,
            )
            self.assertEqual(r_approve.returncode, 0, r_approve.stderr)

            # Verify -> exit 0
            r_ok = subprocess.run(
                [
                    sys.executable, str(engine_path), "--verify-harness",
                    "--flow-dir", str(flow_dir), "--repo-root", str(root),
                    "--runner-path", str(runner_stub),
                ],
                capture_output=True, text=True,
            )
            self.assertEqual(r_ok.returncode, 0, r_ok.stderr)

            # Tamper -> exit 2
            grader_stub.write_text("# tampered!\n", encoding="utf-8")
            r_tamper = subprocess.run(
                [
                    sys.executable, str(engine_path), "--verify-harness",
                    "--flow-dir", str(flow_dir), "--repo-root", str(root),
                    "--runner-path", str(runner_stub),
                ],
                capture_output=True, text=True,
            )
            self.assertEqual(r_tamper.returncode, 2)

    def test_3_stats_engine_all_formulas_and_decision_trees(self) -> None:
        self.assertAlmostEqual(hc.StatsEngine.noise_floor_half_width(25, 2), 0.141421356, places=6)
        self.assertAlmostEqual(hc.StatsEngine.noise_floor_half_width(50, 2), 0.10, places=6)
        self.assertAlmostEqual(hc.StatsEngine.noise_floor_half_width(100, 2), 0.070710678, places=6)

        bv = hc.StatsEngine.check_build_variance([0.61, 0.68, 0.64], expected_one_edit_effect=0.05)
        self.assertTrue(bv["blocks_single_build_comparison"])
        self.assertAlmostEqual(bv["spread"], 0.07, places=6)

        cost = hc.StatsEngine.derive_cost_usd(
            "claude-sonnet-4-6-20260514",
            {"input_tokens": 1000, "output_tokens": 300, "cache_creation_input_tokens": 200, "cache_read_input_tokens": 4000},
            judge_model="claude-haiku-4-5",
            judge_usage={"input_tokens": 600, "output_tokens": 80},
        )
        self.assertAlmostEqual(cost["app_cost_usd"], 0.00945, places=6)

        self.assertEqual(hc.StatsEngine.round_max_cost_usd(42.0), 100)
        self.assertEqual(hc.StatsEngine.round_max_cost_usd(40.0), 50)
        self.assertEqual(hc.StatsEngine.round_max_cost_usd(42.0, last_user_limit=75.0), 75)

        s_loss = hc.ReviewCompareStats(-0.1, True, 0.0, False, 0.0, False, 0.0, False)
        self.assertEqual(hc.StatsEngine.decide_review_md_verdict(s_loss, 0.0, 25)["verdict"], "Take back")

        s_gain = hc.ReviewCompareStats(0.15, True, 0.1, True, 0.0, False, 0.0, False)
        self.assertEqual(hc.StatsEngine.decide_review_md_verdict(s_gain, -0.02, 25)["verdict"], "Not yet")
        self.assertEqual(hc.StatsEngine.decide_review_md_verdict(s_gain, 0.10, 25)["verdict"], "Keep")
        self.assertEqual(
            hc.StatsEngine.decide_review_md_verdict(s_gain, 0.10, 25, demoted_real=True)["verdict"],
            "Not yet",
        )

        s_noise_only = hc.ReviewCompareStats(0.0, False, 0.0, False, -0.2, True, 0.0, False)
        self.assertEqual(hc.StatsEngine.decide_review_md_verdict(s_noise_only, 0.0, 15)["verdict"], "Not yet")
        self.assertEqual(hc.StatsEngine.decide_review_md_verdict(s_noise_only, 0.0, 25)["verdict"], "Keep")

        s_within = hc.ReviewCompareStats(0.05, False, 0.0, False, 0.0, False, 0.0, False)
        self.assertEqual(hc.StatsEngine.decide_review_md_verdict(s_within, 0.0, 25)["verdict"], "Not yet")

        s_flat = hc.ReviewCompareStats(0.0, False, 0.0, False, 0.0, False, 0.0, False)
        self.assertEqual(hc.StatsEngine.decide_review_md_verdict(s_flat, 0.0, 25)["verdict"], "Take back")

        s_design = hc.ReviewCompareStats(0.2, True, 0.2, True, 0.3, True, 0.2, True)
        self.assertEqual(
            hc.StatsEngine.decide_review_md_verdict(s_design, 0.1, 25, new_comments_by_design=True)["verdict"],
            "Keep",
        )

        gate_res = hc.StatsEngine.evaluate_cost_adoption_gates(
            candidate_score=0.90, incumbent_score=0.90, quality_band=0.02,
            candidate_cost=0.50, incumbent_cost=1.00, cost_margin_fraction=0.10,
            predicted_mechanism_observed=False,
        )
        self.assertFalse(gate_res["adopted"])

    def test_4_security_guards_symlink_hardlink_traversal_csv(self) -> None:
        with tempfile.TemporaryDirectory(prefix="agy_hc_sec_") as tmp:
            root = Path(tmp)
            flow_dir = root / "flow"
            flow_dir.mkdir()
            outside = root / "outside.txt"
            outside.write_text("SECRET", encoding="utf-8")

            sym = flow_dir / "sym.json"
            sym.symlink_to(outside)

            real = flow_dir / "real.txt"
            real.write_text("ok", encoding="utf-8")
            hard = flow_dir / "hard.txt"
            os.link(real, hard)

            for bad in ("../outside.txt", "/etc/passwd", "https://example.com/a", "sym.json", "hard.txt"):
                with self.assertRaises(hc.SecurityPathError, msg=f"Should reject {bad}"):
                    hc.validate_safe_relpath(flow_dir, bad)

            self.assertTrue(hc.sanitize_spreadsheet_cell("=SUM(A1:A2)").startswith("'"))
            self.assertTrue(hc.sanitize_spreadsheet_cell("+cmd|' /C calc'!A0").startswith("'"))
            self.assertEqual(hc.sanitize_spreadsheet_cell("-0.25"), "-0.25")

    def test_5_end_to_end_runner_report_and_train_manifest(self) -> None:
        with tempfile.TemporaryDirectory(prefix="agy_hc_e2e_") as tmp:
            root = Path(tmp)
            eval_dir = root / "eval"
            eval_dir.mkdir(parents=True)
            flow_dir = root / ".claude" / "hillclimb" / "e2e"
            flow_dir.mkdir(parents=True)

            runner_stub = eval_dir / "run_eval.py"
            runner_stub.write_text("# runner\n", encoding="utf-8")

            cases = []
            for i in range(18):
                tag = ["auth", "billing", "cache"][i % 3]
                cases.append({
                    "prompt_id": "=CMD|' /C calc'!A0" if i == 0 else f"case_{i:02d}",
                    "prompt": f"Diagnose {tag} #{i} </script><img src=x onerror=alert(1)>",
                    "tags": [tag, "p1"],
                })
            train_ids, test_ids = hc.StratifiedSplitter.split(cases, test_fraction=1.0 / 3.0, seed=11)
            (flow_dir / "_state.json").write_text(
                json.dumps({
                    "current_round": 1,
                    "reps": 2,
                    "best": {"round": 1},
                    "train_ids": train_ids,
                    "test_ids": test_ids,
                    "harness_paths": ["eval/run_eval.py"],
                    "metrics": [
                        {"id": "pass", "kind": "binary", "label": "Pass"},
                        {"id": "quality", "kind": "judge", "label": "Quality"},
                    ],
                }, indent=2),
                encoding="utf-8",
            )
            gate = hc.HarnessIntegrityGate(root, flow_dir, runner_stub)
            gate.approve()

            repeated_sys = "POLICY: " + ("X" * 1300)
            huge_tool = "LINE " * 6000
            transient = {"fired": False}

            def make_run(v_name: str):
                def _run(case: dict, rep: int) -> hc.CaseExecutionOutput:
                    cid = case["prompt_id"]
                    if v_name == "baseline" and cid == "case_01" and rep == 0 and not transient["fired"]:
                        transient["fired"] = True
                        raise hc.TransientAPIError("429")
                    if v_name == "baseline" and cid == "case_02" and rep == 1:
                        return hc.CaseExecutionOutput(
                            model="claude-haiku-4-5-20251001", stop_reason="end_turn",
                            usage={"input_tokens": 100, "output_tokens": 20}, transcript=[], output_text="bad",
                        )
                    if v_name == "baseline" and cid == "case_03" and rep == 1:
                        return hc.CaseExecutionOutput(
                            model="claude-sonnet-4-6-20260514", stop_reason="max_tokens",
                            usage={"input_tokens": 200, "output_tokens": 4096},
                            transcript=[{"role": "system", "content": repeated_sys}, {"role": "assistant", "content": "cut"}],
                            output_text="cut",
                        )
                    return hc.CaseExecutionOutput(
                        model="claude-sonnet-4-6-20260514", stop_reason="end_turn",
                        usage={"input_tokens": 1000, "output_tokens": 300, "cache_creation_input_tokens": 100, "cache_read_input_tokens": 2000},
                        transcript=[
                            {"role": "system", "content": repeated_sys},
                            {"role": "user", "content": case["prompt"]},
                            {"role": "tool_result", "name": "logs", "content": huge_tool},
                            {"role": "assistant", "content": f"Resolved {cid}"},
                        ],
                        output_text=f"Resolved {cid}",
                        tool_calls=1,
                    )
                return _run

            def make_grade(v_name: str):
                def _grade(case: dict, out: hc.CaseExecutionOutput) -> hc.GradeOutput:
                    idx = cases.index(case)
                    passed = (1.0 if idx % 3 == 0 else 0.0) if v_name == "baseline" else (1.0 if idx % 3 != 2 else 0.0)
                    return hc.GradeOutput(
                        grade={"pass": passed, "quality": 8.0 if passed else 4.0},
                        explanation={"quality": "checked"},
                        judge_model="claude-haiku-4-5",
                        judge_usage={"input_tokens": 400, "output_tokens": 50},
                    )
                return _grade

            rb = hc.HillclimbRunner(flow_dir, "baseline", "claude-sonnet-4-6", reps=2, base_backoff_s=0.005, integrity_gate=gate)
            c_base = rb.run(cases, make_run("baseline"), make_grade("baseline"), description="Baseline")
            self.assertEqual(c_base["error"], 1)
            self.assertEqual(c_base["truncated"], 1)
            c_res = rb.run(cases, make_run("baseline"), make_grade("baseline"), description="Baseline")
            self.assertEqual(c_res["skipped_resumed"], 35)

            (flow_dir / "v1").mkdir(exist_ok=True)
            (flow_dir / "v1" / "change.md").write_text("# v1\nAdd root cause check\n", encoding="utf-8")
            rv1 = hc.HillclimbRunner(flow_dir, "v1", "claude-sonnet-4-6", reps=2, base_backoff_s=0.005, integrity_gate=gate)
            c_v1 = rv1.run(cases, make_run("v1"), make_grade("v1"), target="system_prompt")
            self.assertEqual(c_v1["ok"], 36)

            artifacts = hc.SafeReportBuilder(flow_dir, redact_test_transcripts=True).build()
            state_disk = json.loads(artifacts["state_json"].read_text(encoding="utf-8"))
            self.assertEqual(state_disk["schema"], "hillclimb/v2")
            self.assertNotIn("strtab", state_disk)
            self.assertNotIn("warnings", state_disk)
            self.assertTrue(state_disk["variants"][1]["paired"]["all"]["pass"]["significant"])

            tsv = artifacts["scores_tsv"].read_text(encoding="utf-8")
            self.assertIn("'=CMD|' /C calc'!A0", tsv)

            html_text = artifacts["report_html"].read_text(encoding="utf-8")
            self.assertIn(f'content="{hc.CSP_POLICY}"', html_text)
            self.assertNotIn("</script><img", html_text)
            self.assertIn("\\u003c/script>", html_text)
            self.assertNotIn("innerHTML", html_text)
            self.assertGreaterEqual(artifacts["strtab_entries"], 1)
            self.assertIn("\\u0001S:s0", html_text)
            self.assertIn("clipped at 24 KB", html_text)

            # Verify held-out test transcripts redacted from HTML
            m = re.search(r'<script id="hc-state" type="application/json">(.*?)</script>', html_text)
            self.assertIsNotNone(m)
            embedded = json.loads(m.group(1))
            for ex in embedded["examples"]:
                if ex.get("split") == "test":
                    for reps in ex["results"].values():
                        for r in reps:
                            self.assertNotIn("transcript", r)
                            self.assertNotIn("explanation", r)

            # Verify train-only manifest excludes ALL test_ids
            manifest = hc.build_train_only_manifest(flow_dir, "v1")
            manifest_ids = {r["prompt_id"] for r in manifest["train_rows"]}
            self.assertTrue(manifest_ids.isdisjoint(set(test_ids)))
            self.assertEqual(manifest["train_count"], len(train_ids))


class TestTrackDArtifacts(unittest.TestCase):
    def test_workflow_top_level_await_syntax_and_primitives(self) -> None:
        wf_path = PLUGIN_ROOT / "workflows" / "hillclimb_workflow.py"
        self.assertTrue(wf_path.is_file())
        src = wf_path.read_text(encoding="utf-8")
        compile(src, str(wf_path), "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
        for token in ("phase(", "agent(", "with_budget(", "tokens_used(", "hillclimb-analyzer", "--verify-harness", "SafeReportBuilder"):
            self.assertIn(token, src, f"Missing expected primitive/token {token!r} in hillclimb_workflow.py")

    def test_skill_and_agent_frontmatter(self) -> None:
        skill_path = PLUGIN_ROOT / "skills" / "self-improve" / "SKILL.md"
        agent_path = PLUGIN_ROOT / "agents" / "hillclimb-analyzer.md"
        sfm = _parse_frontmatter(skill_path)
        afm = _parse_frontmatter(agent_path)
        self.assertEqual(sfm.get("name"), "self-improve")
        self.assertTrue(len(sfm.get("description", "")) > 20)
        self.assertEqual(afm.get("name"), "hillclimb-analyzer")
        self.assertTrue(len(afm.get("description", "")) > 20)

    def test_harness_audit_preset_json(self) -> None:
        preset_path = PLUGIN_ROOT / "templates" / "hillclimb" / "harness-audit-preset.json"
        data = json.loads(preset_path.read_text(encoding="utf-8"))
        for key in ("reps", "goal", "train_ids", "test_ids", "harness_paths", "metrics", "perf_fields", "prices"):
            self.assertIn(key, data)
        metric_ids = {m["id"] for m in data["metrics"]}
        self.assertIn("pass", metric_ids)
        self.assertIn("observer_precision", metric_ids)

    def test_skill_eval_preset_files(self) -> None:
        base = PLUGIN_ROOT / "templates" / "hillclimb" / "skill-eval-preset"
        prompt_fm = _parse_frontmatter(base / "prompt.md")
        self.assertEqual(prompt_fm.get("name"), "pr-review-skill-routing")

        case_yaml = (base / "case.yaml").read_text(encoding="utf-8")
        self.assertIn('schema_version: "1.1"', case_yaml)
        self.assertIn("EVAL_FIXTURE_REPO:", case_yaml)
        self.assertIn("disallowed_tools:", case_yaml)

        grader_fm = _parse_frontmatter(base / "graders" / "skill_fired.md")
        self.assertEqual(grader_fm.get("type"), "tool_used")
        self.assertEqual(grader_fm.get("tool"), "Skill")

        mock_text = (base / "mocks" / "github" / "get_pr.md").read_text(encoding="utf-8")
        self.assertIn("expect:", mock_text)
        self.assertIn("{{input.pr_number}}", mock_text)


if __name__ == "__main__":
    unittest.main()
