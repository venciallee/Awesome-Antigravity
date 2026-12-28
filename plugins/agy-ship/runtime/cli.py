#!/usr/bin/env python3
"""Unified CLI for AGY Ship (review, autofix, approvals, hillclimb, doctor).

Zero third-party dependencies (Python 3.9+ stdlib only).
"""
from __future__ import annotations

import argparse
import importlib
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

RUNTIME_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = RUNTIME_DIR.parent
if str(RUNTIME_DIR) not in sys.path:
    sys.path.insert(0, str(RUNTIME_DIR))

import mcp_server  # noqa: E402

EXPECTED_ENGINES = (
    "cr_engine",
    "autofix_engine",
    "approvals_engine",
    "hillclimb_engine",
    "mcp_server",
)

EXPECTED_FILES = (
    "plugin.json",
    "README.md",
    "assets/logo.svg",
    "runtime/__init__.py",
    "runtime/mcp_server.py",
    "runtime/cli.py",
    "runtime/cr_engine.py",
    "runtime/autofix_engine.py",
    "runtime/approvals_engine.py",
    "runtime/hillclimb_engine.py",
    "skills/code-review/SKILL.md",
    "skills/verify/SKILL.md",
    "skills/bug-hunter/SKILL.md",
    "skills/autofix/SKILL.md",
    "skills/ship/SKILL.md",
    "skills/self-improve/SKILL.md",
    "templates/REVIEW.md",
    "templates/agy-ship.yml",
    "templates/github-workflows/agy-ship.yml",
)

OPTIONAL_CONFIG_FILES = (
    "mcp_config.json",
    "hooks.json",
)


def _print_json(data: Any) -> None:
    print(json.dumps(data, indent=2, ensure_ascii=False))


def cmd_review(args: argparse.Namespace) -> int:
    if args.buffer_list:
        res = mcp_server.handle_cr_buffer_inline_comment(
            {"action": "list", "buffer_path": args.buffer_path}
        )
        _print_json(res)
        return 0

    payload: Dict[str, Any] = {
        "model": args.model,
        "effort": args.effort,
        "diff_lines": args.diff_lines,
        "files_count": args.files_count,
        "mode": args.mode,
        "spent_panels": args.spent_panels,
        "paths": args.paths or [],
    }
    res = mcp_server.handle_cr_route_and_budget(payload)
    _print_json(res)
    return 0


def cmd_autofix(args: argparse.Namespace) -> int:
    if args.sanitize_text is not None:
        res = mcp_server.handle_autofix_sanitize({"text": args.sanitize_text})
        _print_json(res)
        return 0

    res = mcp_server.handle_autofix_elect_and_backoff(
        {
            "closed": args.closed,
            "failure_count": args.failures,
            "send_failure_count": args.send_failures,
            "is_background": args.background,
        }
    )
    _print_json(res)
    return 0


def cmd_approvals(args: argparse.Namespace) -> int:
    if args.check_command or args.check_path or args.check_never_edit:
        guard_args: Dict[str, Any] = {
            "is_sandbox_on": not args.no_sandbox,
        }
        if args.check_command:
            guard_args["command"] = args.check_command
        if args.check_path:
            guard_args["path_env"] = args.check_path
            guard_args["checkout_dir"] = args.checkout_dir or str(Path.cwd())
        if args.check_never_edit:
            guard_args["never_edit_paths"] = args.check_never_edit
            if args.checkout_dir:
                guard_args["checkout_dir"] = args.checkout_dir
        res = mcp_server.handle_approvals_watch_guard(guard_args)
        _print_json(res)
        return 0 if res["allowed"] else 1

    if not args.policy:
        print("ERROR: provide --policy <path> or one of --check-command / --check-path / --check-never-edit", file=sys.stderr)
        return 2

    policy_path = Path(args.policy)
    policy_text = policy_path.read_text(encoding="utf-8")
    if args.pr_json:
        pr_data = json.loads(Path(args.pr_json).read_text(encoding="utf-8"))
    else:
        pr_data = {
            "repo_name": args.repo_name,
            "base_branch": args.base_branch,
            "head_sha": args.head_sha,
            "opener": args.opener,
            "write_access_users": [args.opener],
            "changed_files": [{"path": p, "diff_lines": 10} for p in (args.changed_files or ["src/app.py"])],
        }
    eval_path = args.policy_name or (".agy-ship.yml" if policy_path.name.startswith(".agy-ship") else ".claude/approvals.yml")
    res = mcp_server.handle_approvals_evaluate(
        {"policy": policy_text, "policy_path": eval_path, "pr": pr_data}
    )
    _print_json(res)
    return 0 if res.get("conclusion") in ("GREEN", "NEUTRAL") else 1


def cmd_hillclimb(args: argparse.Namespace) -> int:
    if args.noise_floor:
        res = mcp_server.handle_hillclimb_gate(
            {"action": "noise_floor", "n_cases": args.cases, "reps": args.reps}
        )
        _print_json(res)
        return 0

    if args.build_report:
        if not args.flow_dir:
            print("ERROR: --flow-dir is required for --build-report", file=sys.stderr)
            return 2
        res = mcp_server.handle_hillclimb_build_report(
            {"flow_dir": args.flow_dir, "redact_test_transcripts": not args.include_test_transcripts}
        )
        _print_json(res)
        return 0

    if args.approve_harness or args.verify_harness:
        if not args.flow_dir or not args.repo_root or not args.runner:
            print("ERROR: --flow-dir, --repo-root, and --runner are required", file=sys.stderr)
            return 2
        action = "approve" if args.approve_harness else "verify"
        res = mcp_server.handle_hillclimb_gate(
            {
                "action": action,
                "repo_root": args.repo_root,
                "flow_dir": args.flow_dir,
                "runner_path": args.runner,
            }
        )
        _print_json(res)
        return int(res.get("exit_code", 0 if res.get("ok") else 2))

    print("ERROR: choose one of --verify-harness, --approve-harness, --build-report, or --noise-floor", file=sys.stderr)
    return 2


def run_doctor(*, strict: bool = False) -> Dict[str, Any]:
    py_ok = sys.version_info >= (3, 9)
    plugin_json_path = PLUGIN_ROOT / "plugin.json"
    manifest_ok = False
    manifest_error: Optional[str] = None
    manifest_name: Optional[str] = None
    if plugin_json_path.exists():
        try:
            manifest = json.loads(plugin_json_path.read_text(encoding="utf-8"))
            allowed_keys = {
                "name", "displayName", "version", "description", "logo",
                "suggestedPrompts", "author", "homepage", "repository", "disabled",
            }
            unknown = set(manifest.keys()) - allowed_keys
            if unknown:
                manifest_error = f"Unknown plugin.json keys: {sorted(unknown)}"
            elif not manifest.get("name"):
                manifest_error = "plugin.json missing 'name'"
            else:
                manifest_ok = True
                manifest_name = str(manifest["name"])
        except Exception as exc:
            manifest_error = str(exc)
    else:
        manifest_error = "plugin.json not found"

    engines_status: Dict[str, Dict[str, Any]] = {}
    for mod in EXPECTED_ENGINES:
        try:
            importlib.import_module(mod)
            engines_status[mod] = {"ok": True}
        except Exception as exc:
            engines_status[mod] = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    missing_files = [rel for rel in EXPECTED_FILES if not (PLUGIN_ROOT / rel).exists()]
    config_files_status: Dict[str, Dict[str, Any]] = {}
    for rel in OPTIONAL_CONFIG_FILES:
        p = PLUGIN_ROOT / rel
        if p.exists():
            try:
                json.loads(p.read_text(encoding="utf-8"))
                config_files_status[rel] = {"present": True, "valid_json": True}
            except Exception as exc:
                config_files_status[rel] = {"present": True, "valid_json": False, "error": str(exc)}
        else:
            config_files_status[rel] = {"present": False, "valid_json": False}

    tool_names = [t["name"] for t in mcp_server.TOOL_SPECS]
    all_engines_ok = all(v["ok"] for v in engines_status.values())
    configs_ok = all(v["valid_json"] for v in config_files_status.values()) if strict else all(
        v["valid_json"] for v in config_files_status.values() if v["present"]
    )
    overall_ok = py_ok and manifest_ok and all_engines_ok and (not missing_files if strict else True) and configs_ok

    return {
        "ok": overall_ok,
        "plugin": manifest_name or "agy-ship",
        "plugin_root": str(PLUGIN_ROOT),
        "python_version": ".".join(str(x) for x in sys.version_info[:3]),
        "python_ok": py_ok,
        "manifest": {"ok": manifest_ok, "error": manifest_error},
        "engines": engines_status,
        "mcp_tools": {"count": len(tool_names), "names": tool_names},
        "config_files": config_files_status,
        "missing_files": missing_files,
    }


def cmd_doctor(args: argparse.Namespace) -> int:
    report = run_doctor(strict=args.strict)
    _print_json(report)
    return 0 if report["ok"] else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="agy-ship", description="AGY Ship deterministic CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_rev = sub.add_parser("review", help="Code Review routing, budgets, and inline buffer inspection")
    p_rev.add_argument("--model", default="sonnet")
    p_rev.add_argument("--effort", default="medium", choices=["low", "medium", "high", "xhigh", "max"])
    p_rev.add_argument("--diff-lines", type=int, default=100)
    p_rev.add_argument("--files-count", type=int, default=5)
    p_rev.add_argument("--mode", default="pr", choices=["pr", "branch"])
    p_rev.add_argument("--spent-panels", type=int, default=0)
    p_rev.add_argument("--paths", nargs="*", default=[])
    p_rev.add_argument("--buffer-list", action="store_true")
    p_rev.add_argument("--buffer-path", default="/tmp/inline-comments-buffer.jsonl")
    p_rev.set_defaults(func=cmd_review)

    p_af = sub.add_parser("autofix", help="Autofix text sanitization and polling backoff")
    p_af.add_argument("--sanitize-text", default=None)
    p_af.add_argument("--closed", action="store_true")
    p_af.add_argument("--failures", type=int, default=0)
    p_af.add_argument("--send-failures", type=int, default=0)
    p_af.add_argument("--background", action="store_true")
    p_af.set_defaults(func=cmd_autofix)

    p_ap = sub.add_parser("approvals", help="Evaluate .agy-ship.yml policy or run Watch-Mode safety guards")
    p_ap.add_argument("--policy", default=None)
    p_ap.add_argument("--policy-name", default=None)
    p_ap.add_argument("--pr-json", default=None)
    p_ap.add_argument("--repo-name", default="app")
    p_ap.add_argument("--base-branch", default="main")
    p_ap.add_argument("--head-sha", default="a" * 40)
    p_ap.add_argument("--opener", default="dev")
    p_ap.add_argument("--changed-files", nargs="*", default=None)
    p_ap.add_argument("--check-command", default=None)
    p_ap.add_argument("--check-path", default=None)
    p_ap.add_argument("--check-never-edit", nargs="*", default=None)
    p_ap.add_argument("--checkout-dir", default=None)
    p_ap.add_argument("--no-sandbox", action="store_true")
    p_ap.set_defaults(func=cmd_approvals)

    p_hc = sub.add_parser("hillclimb", help="Harness integrity gate, noise floor, and safe offline report builder")
    p_hc.add_argument("--verify-harness", action="store_true")
    p_hc.add_argument("--approve-harness", action="store_true")
    p_hc.add_argument("--build-report", action="store_true")
    p_hc.add_argument("--noise-floor", action="store_true")
    p_hc.add_argument("--flow-dir", default=None)
    p_hc.add_argument("--repo-root", default=None)
    p_hc.add_argument("--runner", default=None)
    p_hc.add_argument("--cases", type=int, default=20)
    p_hc.add_argument("--reps", type=int, default=3)
    p_hc.add_argument("--include-test-transcripts", action="store_true")
    p_hc.set_defaults(func=cmd_hillclimb)

    p_doc = sub.add_parser("doctor", help="Verify plugin manifest, runtime engines, MCP tools, and files")
    p_doc.add_argument("--strict", action="store_true")
    p_doc.set_defaults(func=cmd_doctor)

    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
