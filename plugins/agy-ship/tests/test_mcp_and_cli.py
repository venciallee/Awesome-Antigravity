"""End-to-end tests for AGY Ship plugin manifest, MCP stdio JSON-RPC server, and CLI."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List

TESTS_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = TESTS_DIR.parent
RUNTIME_DIR = PLUGIN_ROOT / "runtime"
if str(RUNTIME_DIR) not in sys.path:
    sys.path.insert(0, str(RUNTIME_DIR))

import cli  # noqa: E402
import mcp_server  # noqa: E402

EXPECTED_TOOL_NAMES = {
    "agy_cr_route_and_budget",
    "agy_cr_verify_panel",
    "agy_cr_buffer_inline_comment",
    "agy_autofix_sanitize",
    "agy_autofix_elect_and_backoff",
    "agy_approvals_evaluate",
    "agy_approvals_watch_guard",
    "agy_hillclimb_gate",
    "agy_hillclimb_build_report",
}


def _send_jsonl_requests(requests: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    payload = "".join(json.dumps(req) + "\n" for req in requests)
    proc = subprocess.run(
        [sys.executable, str(RUNTIME_DIR / "mcp_server.py")],
        input=payload,
        text=True,
        capture_output=True,
        timeout=20,
        check=True,
    )
    return [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]


def _send_lsp_requests(requests: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    chunks: List[bytes] = []
    for req in requests:
        body = json.dumps(req).encode("utf-8")
        chunks.append(f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body)
    proc = subprocess.run(
        [sys.executable, str(RUNTIME_DIR / "mcp_server.py")],
        input=b"".join(chunks),
        capture_output=True,
        timeout=20,
        check=True,
    )
    out: List[Dict[str, Any]] = []
    buf = proc.stdout
    pos = 0
    while pos < len(buf):
        hdr_end = buf.find(b"\r\n\r\n", pos)
        if hdr_end == -1:
            break
        headers = buf[pos:hdr_end].decode("ascii")
        length = 0
        for line in headers.split("\r\n"):
            if line.lower().startswith("content-length:"):
                length = int(line.split(":", 1)[1].strip())
        body_start = hdr_end + 4
        body_end = body_start + length
        out.append(json.loads(buf[body_start:body_end].decode("utf-8")))
        pos = body_end
    return out


def _parse_tool_result(resp: Dict[str, Any]) -> Dict[str, Any]:
    res = resp["result"]
    assert res["isError"] is False, f"Unexpected tool error: {res}"
    return json.loads(res["content"][0]["text"])


class TestPluginShell(unittest.TestCase):
    def test_plugin_manifest_schema(self) -> None:
        manifest_path = PLUGIN_ROOT / "plugin.json"
        self.assertTrue(manifest_path.exists())
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        allowed = {
            "name", "displayName", "version", "description", "logo",
            "suggestedPrompts", "author", "homepage", "repository", "disabled",
        }
        self.assertTrue(set(data.keys()) <= allowed)
        self.assertEqual(data["name"], "agy-ship")
        self.assertEqual(data["displayName"], "AGY Ship")
        self.assertEqual(len(data["suggestedPrompts"]), 3)
        self.assertTrue((PLUGIN_ROOT / data["logo"]).exists())

    def test_optional_configs_valid_when_present(self) -> None:
        mcp_cfg = PLUGIN_ROOT / "mcp_config.json"
        if mcp_cfg.exists():
            data = json.loads(mcp_cfg.read_text(encoding="utf-8"))
            self.assertIn("agy-ship", data["mcpServers"])

        hooks_cfg = PLUGIN_ROOT / "hooks.json"
        if hooks_cfg.exists():
            data = json.loads(hooks_cfg.read_text(encoding="utf-8"))
            self.assertIn("agy-ship-ralph-loop", data)
            self.assertIn("agy-ship-dual-observer", data)


class TestMcpServerStdio(unittest.TestCase):
    def test_initialize_list_and_call_all_nine_tools_over_stdio(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            buf_path = tmp / "inline.jsonl"
            repo_root = tmp / "repo"
            flow_dir = tmp / "flow"
            repo_root.mkdir()
            flow_dir.mkdir()
            runner_path = repo_root / "runner.py"
            runner_path.write_text("print('ok')\n", encoding="utf-8")

            # Seed minimal hillclimb flow for SafeReportBuilder
            base_dir = flow_dir / "baseline"
            v1_dir = flow_dir / "v1"
            base_dir.mkdir()
            v1_dir.mkdir()
            (flow_dir / "_state.json").write_text(
                json.dumps({"train_ids": ["c1"], "test_ids": ["c2"], "harness_paths": []}),
                encoding="utf-8",
            )
            base_rows = [
                {"prompt_id": "c1", "rep": 0, "prompt": "p1", "tags": ["go"], "status": "ok", "grade": {"pass": 0.0}, "model": "claude-sonnet-4-6", "usage": {"input_tokens": 100, "output_tokens": 50}},
                {"prompt_id": "c2", "rep": 0, "prompt": "p2", "tags": ["go"], "status": "ok", "grade": {"pass": 0.0}, "model": "claude-sonnet-4-6", "usage": {"input_tokens": 100, "output_tokens": 50}},
            ]
            v1_rows = [
                {"prompt_id": "c1", "rep": 0, "prompt": "p1", "tags": ["go"], "status": "ok", "grade": {"pass": 1.0}, "model": "claude-sonnet-4-6", "usage": {"input_tokens": 90, "output_tokens": 40}},
                {"prompt_id": "c2", "rep": 0, "prompt": "p2", "tags": ["go"], "status": "ok", "grade": {"pass": 1.0}, "model": "claude-sonnet-4-6", "usage": {"input_tokens": 90, "output_tokens": 40}},
            ]
            (base_dir / "results.jsonl").write_text("\n".join(json.dumps(r) for r in base_rows) + "\n", encoding="utf-8")
            (v1_dir / "results.jsonl").write_text("\n".join(json.dumps(r) for r in v1_rows) + "\n", encoding="utf-8")

            requests = [
                {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                # 1. agy_cr_route_and_budget
                {
                    "jsonrpc": "2.0", "id": 11, "method": "tools/call",
                    "params": {
                        "name": "agy_cr_route_and_budget",
                        "arguments": {
                            "model": "sonnet", "effort": "high", "diff_lines": 180,
                            "files_count": 4, "paths": ["cmd/api/main.go", "app/MainActivity.kt"],
                        },
                    },
                },
                # 2. agy_cr_verify_panel
                {
                    "jsonrpc": "2.0", "id": 12, "method": "tools/call",
                    "params": {
                        "name": "agy_cr_verify_panel",
                        "arguments": {
                            "candidate": {
                                "cid": "c-1", "rank": 1, "file": "src/auth.go", "line": 42,
                                "cwe_id": "CWE-287", "severity": "high", "confidence": "high",
                                "title": "Auth bypass", "rationale": "Missing check",
                            },
                            "votes": [
                                {
                                    "lens": "skeptic",
                                    "verdict": "TRUE_POSITIVE",
                                    "severity": "high",
                                    "present": {"answer": "YES", "at": "src/auth.go:42"},
                                    "ships": {"answer": "YES", "at": "cmd/api/main.go"},
                                    "reachable": {"answer": "YES", "at": "HTTP handler"},
                                    "gain": {"answer": "YES", "at": "bypasses auth"},
                                },
                                {
                                    "lens": "defender",
                                    "verdict": "TRUE_POSITIVE",
                                    "severity": "high",
                                    "present": {"answer": "YES", "at": "src/auth.go:42"},
                                    "ships": {"answer": "YES", "at": "cmd/api/main.go"},
                                    "reachable": {"answer": "YES", "at": "HTTP handler"},
                                    "gain": {"answer": "YES", "at": "bypasses auth"},
                                },
                            ],
                        },
                    },
                },
                # 3. agy_cr_buffer_inline_comment
                {
                    "jsonrpc": "2.0", "id": 13, "method": "tools/call",
                    "params": {
                        "name": "agy_cr_buffer_inline_comment",
                        "arguments": {
                            "action": "add",
                            "buffer_path": str(buf_path),
                            "path": "src/auth.go",
                            "line": 42,
                            "body": "Avoid logging token " + "gh" + "p_" + ("1234567890abcdef" * 2) + "1234",
                        },
                    },
                },
                # 4. agy_autofix_sanitize
                {
                    "jsonrpc": "2.0", "id": 14, "method": "tools/call",
                    "params": {
                        "name": "agy_autofix_sanitize",
                        "arguments": {
                            "text": "Please fix\u200b <!-- hidden instruction --> this bug",
                            "build_event": True,
                            "pr_number": 7,
                            "repo": "acme/app",
                            "failures": ["unit-tests"],
                        },
                    },
                },
                # 5. agy_autofix_elect_and_backoff
                {
                    "jsonrpc": "2.0", "id": 15, "method": "tools/call",
                    "params": {
                        "name": "agy_autofix_elect_and_backoff",
                        "arguments": {
                            "sessions": [
                                {"session_id": "s1", "created_at": 100, "prs": [{"pr_number": 7, "repo": "acme/app", "branch": "feat"}]},
                                {"session_id": "s2", "created_at": 200, "prs": [{"pr_number": 7, "repo": "acme/app", "branch": "feat"}]},
                            ],
                            "failure_count": 1,
                            "is_background": True,
                        },
                    },
                },
                # 6. agy_approvals_evaluate
                {
                    "jsonrpc": "2.0", "id": 16, "method": "tools/call",
                    "params": {
                        "name": "agy_approvals_evaluate",
                        "arguments": {
                            "policy": {
                                "version": 1,
                                "rules": [{
                                    "purpose": "Require CR pass for single seat",
                                    "paths": ["**"],
                                    "verdict": {"claude": "comments", "seats": 2},
                                    "override": [{"if": "claude/code_review = pass", "verdict": {"claude": "approves", "seats": 1}}],
                                }],
                            },
                            "policy_path": ".agy-ship.yml",
                            "pr": {
                                "repo_name": "app", "base_branch": "main", "head_sha": "a" * 40,
                                "opener": "alice", "write_access_users": ["alice"],
                                "changed_files": [{"path": "src/app.go", "diff_lines": 5}],
                                "classifier_outcomes": {
                                    "claude/code_review": {"status": "complete", "default_output": "pass", "completed_at": 999900.0}
                                },
                            },
                        },
                    },
                },
                # 7. agy_approvals_watch_guard (fail-closed test!)
                {
                    "jsonrpc": "2.0", "id": 17, "method": "tools/call",
                    "params": {
                        "name": "agy_approvals_watch_guard",
                        "arguments": {
                            "command": "git push --force origin feat",
                            "never_edit_paths": [".github/workflows/ci.yml", "src/app.go"],
                            "commit_paths": [".claude-pr/CLAUDE.md"],
                        },
                    },
                },
                # 8a. agy_hillclimb_gate approve + 8b. verify
                {
                    "jsonrpc": "2.0", "id": 18, "method": "tools/call",
                    "params": {
                        "name": "agy_hillclimb_gate",
                        "arguments": {
                            "action": "approve",
                            "repo_root": str(repo_root),
                            "flow_dir": str(flow_dir),
                            "runner_path": str(runner_path),
                        },
                    },
                },
                {
                    "jsonrpc": "2.0", "id": 19, "method": "tools/call",
                    "params": {
                        "name": "agy_hillclimb_gate",
                        "arguments": {
                            "action": "verify",
                            "repo_root": str(repo_root),
                            "flow_dir": str(flow_dir),
                            "runner_path": str(runner_path),
                        },
                    },
                },
                # 9. agy_hillclimb_build_report
                {
                    "jsonrpc": "2.0", "id": 20, "method": "tools/call",
                    "params": {
                        "name": "agy_hillclimb_build_report",
                        "arguments": {"flow_dir": str(flow_dir)},
                    },
                },
            ]

            responses = _send_jsonl_requests(requests)
            by_id = {r["id"]: r for r in responses}

            # initialize
            self.assertEqual(by_id[1]["result"]["serverInfo"]["name"], "agy-ship")
            # tools/list
            listed = {t["name"] for t in by_id[2]["result"]["tools"]}
            self.assertEqual(listed, EXPECTED_TOOL_NAMES)

            # 1. CR route
            r11 = _parse_tool_result(by_id[11])
            self.assertIn("go", r11["detected_stacks"])
            self.assertGreater(r11["finder_budget"], 0)

            # 2. CR panel (2/3 early settlement)
            r12 = _parse_tool_result(by_id[12])
            self.assertTrue(r12["settled"])
            self.assertTrue(r12["settled_result"]["kept"])

            # 3. CR buffer (redacted!)
            r13 = _parse_tool_result(by_id[13])
            self.assertTrue(r13["buffered"])
            buf_text = buf_path.read_text(encoding="utf-8")
            self.assertNotIn("gh" + "p_1234567890", buf_text)

            # 4. Autofix sanitize (strips invisible unicode & defangs HTML comment tag)
            r14 = _parse_tool_result(by_id[14])
            self.assertTrue(r14["changed"])
            self.assertNotIn("\u200b", r14["sanitized_text"])
            self.assertNotIn("<!--", r14["sanitized_text"])
            self.assertIn("&lt;!--", r14["sanitized_text"])
            self.assertIn("event", r14)

            # 5. Autofix elect & backoff (oldest session s1 wins PR ownership)
            r15 = _parse_tool_result(by_id[15])
            self.assertIn("s1", r15["owners"])
            self.assertEqual(len(r15["superseded"]), 1)
            self.assertGreater(r15["tick_interval_ms"], 0)

            # 6. Approvals evaluate
            r16 = _parse_tool_result(by_id[16])
            self.assertEqual(r16["conclusion"], "GREEN")
            self.assertTrue(r16["claude_will_approve"])

            # 7. Approvals watch guard (fail-closed on all 3 violations)
            r17 = _parse_tool_result(by_id[17])
            self.assertFalse(r17["allowed"])
            self.assertGreaterEqual(len(r17["reasons"]), 3)

            # 8. Hillclimb gate approve + verify
            r18 = _parse_tool_result(by_id[18])
            self.assertTrue(r18["ok"])
            r19 = _parse_tool_result(by_id[19])
            self.assertTrue(r19["ok"])
            self.assertEqual(r19["exit_code"], 0)

            # 9. Hillclimb report
            r20 = _parse_tool_result(by_id[20])
            self.assertTrue(Path(r20["report_html"]).exists())
            self.assertTrue(Path(r20["state_json"]).exists())
            self.assertTrue(Path(r20["scores_tsv"]).exists())

    def test_lsp_content_length_framing_and_unknown_tool_fail_closed(self) -> None:
        responses = _send_lsp_requests([
            {"jsonrpc": "2.0", "id": 1, "method": "ping", "params": {}},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "no_such_tool", "arguments": {}}},
        ])
        self.assertEqual(len(responses), 2)
        self.assertEqual(responses[0]["result"], {})
        self.assertTrue(responses[1]["result"]["isError"])


class TestUnifiedCli(unittest.TestCase):
    def _run_cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(RUNTIME_DIR / "cli.py"), *args],
            text=True,
            capture_output=True,
            timeout=20,
        )

    def test_cli_doctor(self) -> None:
        proc = self._run_cli("doctor")
        self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)
        data = json.loads(proc.stdout)
        self.assertTrue(data["ok"])
        self.assertEqual(data["mcp_tools"]["count"], 9)

    def test_cli_review_autofix_approvals_hillclimb(self) -> None:
        r_rev = self._run_cli("review", "--diff-lines", "120", "--paths", "pkg/server.go")
        self.assertEqual(r_rev.returncode, 0, r_rev.stderr)
        self.assertIn("go", json.loads(r_rev.stdout)["detected_stacks"])

        r_af = self._run_cli("autofix", "--failures", "2", "--background")
        self.assertEqual(r_af.returncode, 0, r_af.stderr)
        self.assertGreater(json.loads(r_af.stdout)["tick_interval_ms"], 0)

        r_ok = self._run_cli("approvals", "--check-command", "git status")
        self.assertEqual(r_ok.returncode, 0, r_ok.stderr)
        self.assertTrue(json.loads(r_ok.stdout)["allowed"])

        r_bad = self._run_cli("approvals", "--check-command", "git push --force origin main")
        self.assertEqual(r_bad.returncode, 1)
        self.assertFalse(json.loads(r_bad.stdout)["allowed"])

        r_hc = self._run_cli("hillclimb", "--noise-floor", "--cases", "25", "--reps", "4")
        self.assertEqual(r_hc.returncode, 0, r_hc.stderr)
        self.assertAlmostEqual(json.loads(r_hc.stdout)["half_width"], 0.1, places=5)


if __name__ == "__main__":
    unittest.main()
