#!/usr/bin/env python3
"""Unit test suite for AGY Ship Track C (Approvals Engine, Templates & Skill)."""
from __future__ import annotations

import os
import sys
import unittest

PLUGIN_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
RUNTIME_DIR = os.path.join(PLUGIN_ROOT, "runtime")
if RUNTIME_DIR not in sys.path:
    sys.path.insert(0, RUNTIME_DIR)

import approvals_engine as ae  # noqa: E402


def _read_plugin_file(*rel_parts: str) -> str:
    path = os.path.join(PLUGIN_ROOT, *rel_parts)
    with open(path, "r", encoding="utf-8") as fh:
        return fh.read()


class TestApprovalsEngineCore(unittest.TestCase):
    """Run all 10 built-in Track C policy, classifier, TOCTOU, commit & watch-guard suites."""

    def test_all_ten_engine_self_tests(self) -> None:
        ae.run_self_tests()

    def test_stdlib_strict_yaml_parser_and_duplicate_keys(self) -> None:
        sample = """
        # Comment line
        version: 1
        mode: enforce
        locals:
          reviewers: [humans, "!pr/authors"]
        rules:
          - purpose: "Test rule # with hash"
            paths:
              - "**"
            verdict: {agy: approves, seats: 1}
        """
        parsed = ae._parse_strict_yaml_stdlib(sample)
        self.assertEqual(parsed["version"], 1)
        self.assertEqual(parsed["mode"], "enforce")
        self.assertEqual(parsed["locals"]["reviewers"], ["humans", "!pr/authors"])
        self.assertEqual(parsed["rules"][0]["verdict"], {"agy": "approves", "seats": 1})

        dup_yaml = "version: 1\nversion: 1\nrules: []\n"
        with self.assertRaises(ae.PolicyError):
            ae._parse_strict_yaml_stdlib(dup_yaml)

        # Verify agy: alias loads cleanly through PolicyLoader
        pf = ae.PolicyLoader().load(parsed, policy_path=".agy-ship.yml")
        self.assertEqual(pf.rules[0].verdict.claude, "approves")
        self.assertEqual(pf.directory, "")

    def test_agy_ship_yml_protected_and_never_edit(self) -> None:
        self.assertTrue(ae.is_protected_path(".agy-ship.yml"))
        self.assertTrue(ae.is_protected_path("services/pay/.agy-ship.yml"))
        self.assertTrue(ae.is_protected_path(".agy-ship/classifiers/change_risk/def.yml"))
        ok, _ = ae.check_never_edit_path(".agy-ship.yml")
        self.assertFalse(ok)
        ok_sub, _ = ae.check_never_edit_path(".agy-ship/classifiers/change_risk/def.yml")
        self.assertFalse(ok_sub)


class TestTemplatesAndSkill(unittest.TestCase):
    """Validate templates/agy-ship.yml, classifiers/change_risk/def.yml, workflow & SKILL.md."""

    def test_agy_ship_policy_template_loads_and_evaluates(self) -> None:
        raw_text = _read_plugin_file("templates", "agy-ship.yml")
        # Must parse with BOTH stdlib fallback and load_strict_json_or_yaml
        stdlib_parsed = ae._parse_strict_yaml_stdlib(raw_text)
        self.assertEqual(stdlib_parsed["version"], 1)

        loader = ae.PolicyLoader()
        pf = loader.load(raw_text, policy_path=".agy-ship.yml")
        self.assertEqual(pf.mode, "enforce")
        self.assertGreaterEqual(len(pf.rules), 6)

        sha_a = "a" * 40
        sha_b = "b" * 40
        base_teams = {
            "acme/backend": {"bob", "carol"},
            "acme/mobile": {"dave", "erin"},
            "acme/agent-platform": {"frank", "grace"},
            "acme/security": {"heidi"},
        }
        all_writers = {"alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi"}

        # 1. Generic README change with agy/code_review = pass -> GREEN (author seat suffices)
        pr_docs = ae.PullRequestContext(
            repo_name="app",
            base_branch="main",
            head_sha=sha_a,
            opener="alice",
            latest_commit_author="alice",
            latest_commit_pusher="alice",
            all_authors={"alice"},
            write_access_users=all_writers,
            teams=base_teams,
            changed_files=[ae.ChangedFile("docs/intro.md", diff_lines=15)],
            classifier_outcomes={
                "agy/code_review": ae.ClassifierOutcome(
                    status="complete", default_output="pass", completed_at=999_900.0
                )
            },
        )
        res_docs = ae.evaluate_pr(pr_docs, [pf])
        self.assertEqual(res_docs.conclusion, "GREEN")
        self.assertTrue(res_docs.claude_will_approve)

        # 2. Multi-stack lockfiles require non-author human review (author alone is RED)
        for lf in (
            "go.mod",
            "go.sum",
            "gradle.lockfile",
            "gradle/libs.versions.toml",
            "Package.resolved",
            "Podfile.lock",
            "Cargo.toml",
            "Cargo.lock",
            "package-lock.json",
            "pnpm-lock.yaml",
            "bun.lockb",
        ):
            pr_lock = ae.PullRequestContext(
                repo_name="app",
                base_branch="main",
                head_sha=sha_a,
                opener="alice",
                latest_commit_author="alice",
                latest_commit_pusher="alice",
                all_authors={"alice"},
                write_access_users=all_writers,
                teams=base_teams,
                changed_files=[ae.ChangedFile(lf, diff_lines=40)],
                classifier_outcomes={
                    "agy/code_review": ae.ClassifierOutcome(
                        status="complete", default_output="pass", completed_at=999_900.0
                    )
                },
            )
            res_lock = ae.evaluate_pr(pr_lock, [pf])
            self.assertEqual(res_lock.conclusion, "RED", f"Lockfile {lf} should require non-author human")

            # Once bob (non-author human) approves -> GREEN
            pr_lock.reviews.append(
                ae.ReviewRecord(reviewer="bob", state="APPROVED", commit_sha=sha_a, submitted_at=999_950.0)
            )
            res_lock_ok = ae.evaluate_pr(pr_lock, [pf])
            self.assertEqual(res_lock_ok.conclusion, "GREEN", f"Lockfile {lf} should pass with bob approval")

        # 3. Backend Go change with deep CR pass + medium change_risk + bob approval -> GREEN
        pr_go = ae.PullRequestContext(
            repo_name="app",
            base_branch="main",
            head_sha=sha_a,
            opener="alice",
            latest_commit_author="alice",
            latest_commit_pusher="alice",
            all_authors={"alice"},
            write_access_users=all_writers,
            teams=base_teams,
            changed_files=[ae.ChangedFile("internal/server/handler.go", diff_lines=80)],
            classifier_outcomes={
                "agy/code_review": ae.ClassifierOutcome(
                    status="complete",
                    default_output="pass",
                    review_level="deep",
                    completed_at=999_900.0,
                ),
                "repo/change_risk(rigor=standard)": ae.ClassifierOutcome(
                    status="complete",
                    default_output="medium",
                    outputs={"__ordinal_scale__": ["low", "medium", "high"]},
                    completed_at=999_910.0,
                ),
            },
            reviews=[
                ae.ReviewRecord(reviewer="bob", state="APPROVED", commit_sha=sha_a, submitted_at=999_950.0)
            ],
        )
        res_go = ae.evaluate_pr(pr_go, [pf])
        self.assertEqual(res_go.conclusion, "GREEN")

        # 4. Protected file (.agy-ship.yml): requires 2 non-author humans & never auto-approves
        pr_prot = ae.PullRequestContext(
            repo_name="app",
            base_branch="main",
            head_sha=sha_a,
            opener="alice",
            latest_commit_author="alice",
            latest_commit_pusher="alice",
            all_authors={"alice"},
            write_access_users=all_writers,
            teams=base_teams,
            changed_files=[ae.ChangedFile(".agy-ship.yml", diff_lines=5)],
            classifier_outcomes={
                "agy/code_review": ae.ClassifierOutcome(
                    status="complete", default_output="pass", completed_at=999_900.0
                )
            },
            reviews=[
                ae.ReviewRecord(reviewer="bob", state="APPROVED", commit_sha=sha_a, submitted_at=999_950.0)
            ],
        )
        res_prot_1 = ae.evaluate_pr(pr_prot, [pf])
        self.assertEqual(res_prot_1.conclusion, "RED")
        self.assertEqual(res_prot_1.claude_action, "comments")

        pr_prot.reviews.append(
            ae.ReviewRecord(reviewer="carol", state="APPROVED", commit_sha=sha_a, submitted_at=999_960.0)
        )
        res_prot_2 = ae.evaluate_pr(pr_prot, [pf])
        self.assertEqual(res_prot_2.conclusion, "GREEN")
        self.assertFalse(res_prot_2.claude_will_approve)

        # 5. Reuse with agy/diff <= same_intent carries approval across follow-up push sha_b
        pr_reuse = ae.PullRequestContext(
            repo_name="app",
            base_branch="main",
            head_sha=sha_b,
            opener="alice",
            latest_commit_author="alice",
            latest_commit_pusher="alice",
            all_authors={"alice"},
            write_access_users=all_writers,
            teams=base_teams,
            changed_files=[ae.ChangedFile("docs/intro.md", diff_lines=16)],
            diff_rating_vs_last_eval="same_intent",
            diff_rating_by_approval_sha={sha_a: "same_intent"},
            reviews=[
                ae.ReviewRecord(
                    reviewer="bob",
                    state="APPROVED",
                    commit_sha=sha_a,
                    submitted_at=999_500.0,
                    approved_diff_files={"docs/intro.md"},
                )
            ],
            classifier_outcomes={
                "agy/code_review": ae.ClassifierOutcome(
                    status="error", completed_at=999_900.0
                )
            },
        )
        # Base rule requires 2 seats (alice author + bob reused from sha_a via same_intent) -> GREEN!
        res_reuse = ae.evaluate_pr(pr_reuse, [pf])
        self.assertEqual(res_reuse.conclusion, "GREEN")

    def test_change_risk_classifier_def_template(self) -> None:
        raw_text = _read_plugin_file("templates", "classifiers", "change_risk", "def.yml")
        data = ae._parse_strict_yaml_stdlib(raw_text)
        self.assertEqual(data["version"], 1)
        self.assertIn("rigor", data["inputs"])
        self.assertEqual(data["inputs"]["rigor"]["merge"], "right")
        self.assertEqual(data["outputs"]["risk"]["type"], "ordinal")
        self.assertEqual(data["outputs"]["risk"]["values"], ["low", "medium", "high"])
        self.assertEqual(data["tools"], ["findings", "code"])
        self.assertIn("Mobile", data["prompt"])
        self.assertIn("Backend", data["prompt"])
        self.assertIn("Harness", data["prompt"])

        # Construct ClassifierDef and verify ClassifierCallMerger with merge: right
        cdef = ae.ClassifierDef(
            name="repo/change_risk",
            inputs={
                "rigor": ae.InputDef(
                    name="rigor",
                    default="standard",
                    merge="right",
                    values=["standard", "high"],
                ),
                "focus": ae.InputDef(
                    name="focus",
                    default=["mobile", "backend", "harness"],
                    merge="list",
                ),
            },
            tools=set(data["tools"]),
        )
        merger = ae.ClassifierCallMerger()
        merged = merger.merge_calls(cdef, [
            {"rigor": "standard", "focus": ["mobile"]},
            {"rigor": "high", "focus": ["harness"]},
        ])
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["rigor"], "high")
        self.assertEqual(merged[0]["focus"], ["mobile", "harness"])

    def test_github_workflow_template(self) -> None:
        raw_text = _read_plugin_file("templates", "github-workflows", "agy-ship.yml")
        data = ae._parse_strict_yaml_stdlib(raw_text)
        self.assertEqual(data["name"], "AGY Ship Approvals Gate")
        self.assertIn("pull_request_target", data["on"])
        self.assertIn("AGY_UNTRUSTED_PR_DISALLOWED_TOOLS", data["env"])
        self.assertIn("AGY_RESTORE_CONFIG_PATHS", data["env"])
        self.assertIn("default_branch", raw_text)
        self.assertIn("approvals_engine", raw_text)
        self.assertIn(".agy-ship.yml", raw_text)
        for sensitive in (".claude", ".claude-plugin", ".mcp.json", ".gitmodules", ".gitattributes", "CLAUDE.md", "package.json", "pyproject.toml"):
            self.assertIn(sensitive, raw_text)

    def test_ship_skill_frontmatter_and_sections(self) -> None:
        raw_text = _read_plugin_file("skills", "ship", "SKILL.md")
        self.assertTrue(raw_text.startswith("---\n"))
        parts = raw_text.split("---\n", 2)
        self.assertEqual(len(parts), 3)
        fm = ae._parse_strict_yaml_stdlib(parts[1])
        self.assertEqual(fm["name"], "ship")
        self.assertTrue(isinstance(fm["description"], str) and len(fm["description"]) > 20)
        body = parts[2]
        for expected in (
            "expectedHeadOid",
            ".agy-ship.yml",
            "never-edit",
            "Leave every merge to the user",
            "GH_CONFIG_DIR",
            "GitLab",
            "Azure DevOps",
            "Bitbucket",
        ):
            self.assertIn(expected, body)


if __name__ == "__main__":
    unittest.main()
