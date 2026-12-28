#!/usr/bin/env python3
"""AGY Ship MCP stdio JSON-RPC 2.0 server (zero third-party dependencies).

Exposes 9 fail-closed deterministic tools backed by:
  - cr_engine.py
  - autofix_engine.py
  - approvals_engine.py
  - hillclimb_engine.py

Supports both newline-delimited JSON-RPC 2.0 (MCP stdio standard) and
Content-Length framed JSON-RPC 2.0 automatically.
"""
from __future__ import annotations

import dataclasses
import json
import os
import sys
from pathlib import Path
from typing import Any, BinaryIO, Callable, Dict, List, Optional, Tuple

RUNTIME_DIR = Path(__file__).resolve().parent
if str(RUNTIME_DIR) not in sys.path:
    sys.path.insert(0, str(RUNTIME_DIR))

import approvals_engine  # noqa: E402
import autofix_engine  # noqa: E402
import cr_engine  # noqa: E402
import hillclimb_engine  # noqa: E402

SERVER_NAME = "agy-ship"
SERVER_VERSION = "0.1.0"
DEFAULT_PROTOCOL_VERSION = "2025-03-26"


def _to_jsonable(value: Any) -> Any:
    """Convert dataclasses, sets, Paths, and nested structures into JSON-safe objects."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Path):
        return str(value)
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return _to_jsonable(dataclasses.asdict(value))
    if isinstance(value, dict):
        return {str(k): _to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_to_jsonable(v) for v in value]
    if isinstance(value, (set, frozenset)):
        return sorted(_to_jsonable(v) for v in value)
    return str(value)


# ---------------------------------------------------------------------------
# Tool 1: agy_cr_route_and_budget
# ---------------------------------------------------------------------------

def handle_cr_route_and_budget(args: Dict[str, Any]) -> Dict[str, Any]:
    model = args.get("model")
    effort = str(args.get("effort", "medium"))
    if effort not in ("low", "medium", "high", "xhigh", "max"):
        raise ValueError(f"Unsupported effort: {effort!r}")
    is_skill_preload = bool(args.get("is_skill_preload", False))
    diff_lines = int(args.get("diff_lines", 0))
    files_count = int(args.get("files_count", 0))
    mode = str(args.get("mode", "pr"))
    if mode not in ("pr", "branch"):
        raise ValueError(f"Unsupported mode: {mode!r}")
    spent_panels = int(args.get("spent_panels", 0))
    asked_max = args.get("max_findings", "default")
    uses_report_findings_tool = bool(args.get("uses_report_findings_tool", True))
    change_scan_high = bool(args.get("change_scan_high", False))
    scope_collapsed = bool(args.get("scope_collapsed", False))
    target_files = args.get("target_files")
    if target_files is not None:
        target_files = int(target_files)
    config = args.get("config")
    paths = args.get("paths") or []

    cell, route = cr_engine.resolve_cell(model, effort, is_skill_preload=is_skill_preload)
    family = cr_engine.resolve_model_family(model, is_skill_preload=is_skill_preload)
    t_effort = cr_engine.threaded_effort(family, effort)
    budget = cr_engine.finder_budget(diff_lines)
    clamped = cr_engine.clamp_max_findings(asked_max, cell, uses_report_findings_tool)
    limits_check = cr_engine.check_ultrareview_limits(
        files_count, diff_lines, config=config, mode=mode
    )
    plan_effort = effort if effort in ("low", "medium", "high") else "high"
    comp_plan = cr_engine.compute_component_plan(
        target_files if target_files is not None else (files_count or None),
        plan_effort,
        change_scan_high=change_scan_high,
        scope_collapsed=scope_collapsed,
    )
    stacks = list(cr_engine.detect_stacks_from_paths(paths)) if paths else []

    return {
        "cell": cell,
        "model_family": family,
        "route": _to_jsonable(route),
        "threaded_effort": t_effort,
        "finder_budget": budget,
        "clamped_max_findings": clamped,
        "ultrareview_limits": limits_check,
        "component_plan": _to_jsonable(comp_plan),
        "panels_affordable": cr_engine.panels_affordable(spent_panels),
        "detected_stacks": stacks,
    }


# ---------------------------------------------------------------------------
# Tool 2: agy_cr_verify_panel
# ---------------------------------------------------------------------------

def handle_cr_verify_panel(args: Dict[str, Any]) -> Dict[str, Any]:
    raw_cand = args.get("candidate")
    if not isinstance(raw_cand, dict):
        raise ValueError("candidate object is required")
    candidate = cr_engine.CandidateFinding(
        cid=str(raw_cand.get("cid", "c-1")),
        rank=int(raw_cand.get("rank", 1)),
        file=str(raw_cand.get("file", "")),
        line=int(raw_cand.get("line", 1)),
        cwe_id=str(raw_cand.get("cwe_id", "")),
        severity=str(raw_cand.get("severity", "medium")),
        confidence=str(raw_cand.get("confidence", "medium")),
        title=str(raw_cand.get("title", "")),
        rationale=str(raw_cand.get("rationale", "")),
    )

    scan_root = str(args.get("scan_root", "."))
    range_mode = bool(args.get("range_mode", False))
    change_scan_high = bool(args.get("change_scan_high", False))
    unasked = int(args.get("unasked", 0))
    retry_set = {int(x) for x in args.get("retry_set", [])}

    raw_votes = args.get("votes")
    if not isinstance(raw_votes, list):
        raise ValueError("votes list is required")

    cast: List[cr_engine.VoteRecord] = []
    for idx, item in enumerate(raw_votes):
        if not isinstance(item, dict):
            raise ValueError(f"vote #{idx} must be an object")
        lens = str(item.get("lens", f"lens-{idx}"))
        raw_answer = item.get("raw_answer")
        if raw_answer is None:
            raw_answer = {k: v for k, v in item.items() if k != "lens"}
        cast.append(
            cr_engine.build_vote(
                raw_answer, lens, scan_root=scan_root, range_mode=range_mode
            )
        )

    settled = cr_engine.settled_by(
        candidate,
        cast,
        retry_set,
        range_mode=range_mode,
        change_scan_high=change_scan_high,
    )
    tallied = cr_engine.tally_panel(
        candidate,
        cast,
        retry_set,
        unasked=unasked,
        change_scan_high=change_scan_high,
    )
    eff_severity = cr_engine.floored_severity(
        candidate.severity, cast, change_scan_high=change_scan_high
    )
    if tallied.kept:
        cr_engine.grade_confirmed([tallied], change_scan_high=change_scan_high)

    return {
        "settled": settled is not None,
        "settled_result": _to_jsonable(settled) if settled is not None else None,
        "tallied_result": _to_jsonable(tallied),
        "floored_severity": eff_severity,
        "predating_count": cr_engine.predating_count(cast),
        "votes": _to_jsonable(cast),
    }


# ---------------------------------------------------------------------------
# Tool 3: agy_cr_buffer_inline_comment
# ---------------------------------------------------------------------------

def handle_cr_buffer_inline_comment(args: Dict[str, Any]) -> Dict[str, Any]:
    action = str(args.get("action", "add"))
    buffer_path = Path(str(args.get("buffer_path", "/tmp/inline-comments-buffer.jsonl")))
    classify_enabled = bool(args.get("classify_enabled", True))

    if action == "sanitize":
        body = str(args.get("body", ""))
        return {"sanitized_body": cr_engine.sanitize_and_redact(body)}

    if action == "list":
        records: List[Dict[str, Any]] = []
        if buffer_path.exists():
            for line in buffer_path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line:
                    records.append(json.loads(line))
        return {"buffer_path": str(buffer_path), "count": len(records), "records": records}

    if action == "remove":
        match = {
            "path": str(args.get("path", "")),
            "line": args.get("line"),
            "startLine": args.get("start_line", args.get("startLine")),
            "body": cr_engine.sanitize_and_redact(str(args.get("body", ""))),
        }
        cr_engine.remove_buffered_comment(match, buffer_path)
        return {"success": True, "removed": match, "buffer_path": str(buffer_path)}

    if action == "add":
        path = str(args.get("path", ""))
        if not path:
            raise ValueError("path is required for action='add'")
        body = str(args.get("body", ""))
        if not body:
            raise ValueError("body is required for action='add'")
        line = args.get("line")
        start_line = args.get("start_line", args.get("startLine"))
        side = str(args.get("side", "RIGHT"))
        if side not in ("LEFT", "RIGHT"):
            raise ValueError(f"side must be 'LEFT' or 'RIGHT', got {side!r}")
        commit_id = args.get("commit_id")
        confirmed = args.get("confirmed")
        buf = cr_engine.InlineCommentBuffer(buffer_path, classify_enabled=classify_enabled)
        return buf.create_inline_comment(
            path=path,
            body=body,
            line=int(line) if line is not None else None,
            start_line=int(start_line) if start_line is not None else None,
            side=side,
            commit_id=str(commit_id) if commit_id is not None else None,
            confirmed=bool(confirmed) if confirmed is not None else None,
        )

    raise ValueError(f"Unknown action: {action!r} (expected add|remove|list|sanitize)")


# ---------------------------------------------------------------------------
# Tool 4: agy_autofix_sanitize
# ---------------------------------------------------------------------------

def handle_autofix_sanitize(args: Dict[str, Any]) -> Dict[str, Any]:
    text = args.get("text")
    result: Dict[str, Any] = {}
    if text is not None:
        sanitized = autofix_engine.sanitize_github_text(str(text))
        result["sanitized_text"] = sanitized
        result["changed"] = sanitized != str(text)

    if args.get("build_event"):
        pr_number = int(args.get("pr_number", 1))
        repo = args.get("repo")
        host = args.get("host")
        failures = [str(x) for x in args.get("failures", [])]
        raw_comments = args.get("comments", [])
        comments: List[autofix_engine.PrComment] = []
        for idx, c in enumerate(raw_comments):
            if not isinstance(c, dict):
                raise ValueError(f"comment #{idx} must be an object")
            comments.append(
                autofix_engine.PrComment(
                    comment_id=str(c.get("comment_id", f"c-{idx}")),
                    author=str(c.get("author", "reviewer")),
                    body=str(c.get("body", "")),
                    kind=str(c.get("kind", "issue")),
                    path=c.get("path"),
                    line=c.get("line"),
                )
            )
        conflict_arg = args.get("conflict")
        conflict = None
        if isinstance(conflict_arg, dict):
            conflict = autofix_engine.ConflictNotice(
                reason=str(conflict_arg.get("reason", "first_detected")),
                base_ref=conflict_arg.get("base_ref"),
            )
        event = autofix_engine.build_ci_monitor_event(
            failures=failures,
            conflict=conflict,
            comments=comments,
            pr_number=pr_number,
            repo=str(repo) if repo is not None else None,
            host=str(host) if host is not None else None,
            base_ref=args.get("base_ref"),
            head_sha=args.get("head_sha"),
            counts_only=bool(args.get("counts_only", False)),
            withheld_count=int(args.get("withheld_count", 0)),
        )
        result["event"] = _to_jsonable(event)

    if not result:
        raise ValueError("Provide 'text' and/or 'build_event': true")
    return result


# ---------------------------------------------------------------------------
# Tool 5: agy_autofix_elect_and_backoff
# ---------------------------------------------------------------------------

def handle_autofix_elect_and_backoff(args: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}

    if "sessions" in args:
        sessions: List[autofix_engine.SessionRecord] = []
        for idx, s in enumerate(args["sessions"]):
            if not isinstance(s, dict):
                raise ValueError(f"session #{idx} must be an object")
            prs: List[autofix_engine.PrBinding] = []
            for p in s.get("prs", []):
                prs.append(
                    autofix_engine.PrBinding(
                        pr_number=int(p["pr_number"]),
                        repo=str(p["repo"]),
                        branch=str(p.get("branch", "")),
                        host=p.get("host"),
                        base_ref=p.get("base_ref"),
                        auto_fix_base=p.get("auto_fix_base"),
                        renamed_from=p.get("renamed_from"),
                        auto_fix=bool(p.get("auto_fix", True)),
                        state=str(p.get("state", "OPEN")),
                    )
                )
            sessions.append(
                autofix_engine.SessionRecord(
                    session_id=str(s["session_id"]),
                    created_at=int(s.get("created_at", 0)),
                    branch=s.get("branch"),
                    cwd=str(s.get("cwd", "")),
                    origin_cwd=s.get("origin_cwd"),
                    is_running=bool(s.get("is_running", False)),
                    is_archived=bool(s.get("is_archived", False)),
                    in_place=bool(s.get("in_place", True)),
                    may_be_windows=bool(s.get("may_be_windows", False)),
                    prs=prs,
                )
            )
        owned, superseded = autofix_engine.elect_pr_owners(sessions)
        out["owners"] = {sid: _to_jsonable(plist) for sid, plist in owned.items()}
        out["superseded"] = _to_jsonable(superseded)

    if any(k in args for k in ("closed", "failure_count", "send_failure_count", "is_background")):
        interval_ms = autofix_engine.compute_tick_interval(
            closed=bool(args.get("closed", False)),
            failure_count=int(args.get("failure_count", 0)),
            send_failure_count=int(args.get("send_failure_count", 0)),
            is_background=bool(args.get("is_background", False)),
        )
        out["tick_interval_ms"] = interval_ms
        out["tick_interval_human"] = autofix_engine.format_duration_ms(interval_ms)

    if "host_failure" in args:
        hf = args["host_failure"]
        hf_state = None
        if isinstance(hf, dict):
            hf_state = autofix_engine.HostFailureState(
                count=int(hf.get("count", 0)),
                last_at=int(hf.get("last_at", 0)),
                backoff_until=int(hf.get("backoff_until", 0)),
            )
        out["host_failure_blocked"] = autofix_engine.is_host_failure_blocked(
            hf_state,
            int(args.get("now_ms", 0)),
            bool(args.get("has_live_query", False)),
        )

    if not out:
        raise ValueError("Provide at least one of: sessions, failure_count/closed/is_background, host_failure")
    return out


# ---------------------------------------------------------------------------
# Tool 6: agy_approvals_evaluate
# ---------------------------------------------------------------------------

def _load_policy_entries(args: Dict[str, Any]) -> List[approvals_engine.PolicyFile]:
    raw_policies = args.get("policies")
    if raw_policies is None:
        if "policy" not in args:
            raise ValueError("policy or policies is required")
        raw_policies = [
            {
                "content": args["policy"],
                "policy_path": args.get("policy_path", ".agy-ship.yml"),
                "is_org_policy": bool(args.get("is_org_policy", False)),
            }
        ]

    loaded: List[approvals_engine.PolicyFile] = []
    parent_locals: List[Dict[str, Any]] = []
    for idx, entry in enumerate(raw_policies):
        if not isinstance(entry, dict):
            raise ValueError(f"policy entry #{idx} must be an object")
        content = entry.get("content")
        if content is None:
            raise ValueError(f"policy entry #{idx} missing 'content'")
        policy_path = str(entry.get("policy_path", ".agy-ship.yml"))
        is_org = bool(entry.get("is_org_policy", False))
        pf = approvals_engine.PolicyLoader(parent_locals).load(
            content, policy_path=policy_path, is_org_policy=is_org
        )
        loaded.append(pf)
        parent_locals = [pf.locals_map] + parent_locals
    return loaded


def _build_pr_context(raw: Dict[str, Any]) -> approvals_engine.PullRequestContext:
    changed_files: List[approvals_engine.ChangedFile] = []
    for item in raw.get("changed_files", []):
        if isinstance(item, str):
            changed_files.append(approvals_engine.ChangedFile(path=item))
        else:
            changed_files.append(
                approvals_engine.ChangedFile(
                    path=str(item["path"]),
                    previous_path=item.get("previous_path"),
                    status=str(item.get("status", "modified")),
                    diff_lines=int(item.get("diff_lines", 0)),
                    is_binary=bool(item.get("is_binary", False)),
                    mode_changed=bool(item.get("mode_changed", False)),
                    is_symlink=bool(item.get("is_symlink", False)),
                    is_submodule=bool(item.get("is_submodule", False)),
                )
            )

    reviews: List[approvals_engine.ReviewRecord] = []
    for item in raw.get("reviews", []):
        reviews.append(
            approvals_engine.ReviewRecord(
                reviewer=str(item["reviewer"]),
                state=str(item["state"]),
                commit_sha=str(item["commit_sha"]),
                submitted_at=float(item.get("submitted_at", 0.0)),
                is_bot=bool(item.get("is_bot", False)),
                is_claude_app=bool(item.get("is_claude_app", False)),
                dismissed_by_github_on_push=bool(item.get("dismissed_by_github_on_push", False)),
                dismissed_by_human=item.get("dismissed_by_human"),
                approved_diff_files=set(item.get("approved_diff_files", [])),
                via_comment_approve=bool(item.get("via_comment_approve", False)),
                comment_edited_or_hidden=bool(item.get("comment_edited_or_hidden", False)),
                comment_had_full_sha=bool(item.get("comment_had_full_sha", False)),
                push_timestamp=float(item.get("push_timestamp", 0.0)),
            )
        )

    classifier_outcomes: Dict[str, approvals_engine.ClassifierOutcome] = {}
    for cname, cobj in (raw.get("classifier_outcomes") or {}).items():
        classifier_outcomes[str(cname)] = approvals_engine.ClassifierOutcome(
            status=str(cobj.get("status", "complete")),
            outputs=dict(cobj.get("outputs", {})),
            default_output=cobj.get("default_output"),
            completed_at=float(cobj.get("completed_at", 0.0)),
            review_level=cobj.get("review_level"),
            pushes_since_run=int(cobj.get("pushes_since_run", 0)),
            changed_protected_since_run=bool(cobj.get("changed_protected_since_run", False)),
            file_left_pr_since_run=bool(cobj.get("file_left_pr_since_run", False)),
            added_reviewers=list(cobj.get("added_reviewers", [])),
        )

    threads: List[approvals_engine.FindingThread] = []
    for th in raw.get("threads", []):
        threads.append(
            approvals_engine.FindingThread(
                finding_id=str(th["finding_id"]),
                classifier=str(th["classifier"]),
                severity=str(th.get("severity", "high")),
                file_path=str(th["file_path"]),
                is_resolved=bool(th.get("is_resolved", False)),
                resolved_by=th.get("resolved_by"),
                resolved_by_bot=bool(th.get("resolved_by_bot", False)),
                first_comment_edited_or_deleted=bool(th.get("first_comment_edited_or_deleted", False)),
                is_in_file_diff=bool(th.get("is_in_file_diff", True)),
            )
        )

    opener = str(raw.get("opener", "dev"))
    head_sha = str(raw.get("head_sha", "a" * 40))
    return approvals_engine.PullRequestContext(
        repo_name=str(raw.get("repo_name", "app")),
        base_branch=str(raw.get("base_branch", "main")),
        head_sha=head_sha,
        opener=opener,
        opener_is_bot=bool(raw.get("opener_is_bot", False)),
        opener_is_claude_app=bool(raw.get("opener_is_claude_app", False)),
        is_fork=bool(raw.get("is_fork", False)),
        is_draft=bool(raw.get("is_draft", False)),
        repo_visibility=str(raw.get("repo_visibility", "private")),
        host=str(raw.get("host", "github.com")),
        now=float(raw.get("now", 1_000_000.0)),
        first_evaluated_at=float(raw.get("first_evaluated_at", 999_000.0)),
        latest_commit_author=str(raw.get("latest_commit_author", opener)),
        latest_commit_pusher=str(raw.get("latest_commit_pusher", opener)),
        latest_commit_pushed_at=float(raw.get("latest_commit_pushed_at", 999_500.0)),
        latest_commit_is_first_commit=bool(raw.get("latest_commit_is_first_commit", True)),
        latest_commit_claude_hosted_verified=bool(raw.get("latest_commit_claude_hosted_verified", False)),
        all_authors=set(raw.get("all_authors", [opener])),
        authors_indeterminate=bool(raw.get("authors_indeterminate", False)),
        third_party_pushed=bool(raw.get("third_party_pushed", False)),
        past_author_seat_holders=set(raw.get("past_author_seat_holders", [])),
        write_access_users=set(raw.get("write_access_users", [])),
        write_access_bots=set(raw.get("write_access_bots", [])),
        teams={str(k): set(v) for k, v in (raw.get("teams") or {}).items()},
        changed_files=changed_files,
        files_changed_since_last_push=set(raw.get("files_changed_since_last_push", [])),
        push_has_new_ci_or_build_file=bool(raw.get("push_has_new_ci_or_build_file", False)),
        push_has_unratable_diff=bool(raw.get("push_has_unratable_diff", False)),
        diff_rating_vs_last_eval=raw.get("diff_rating_vs_last_eval"),
        diff_rating_by_approval_sha=dict(raw.get("diff_rating_by_approval_sha", {})),
        reviews=reviews,
        classifier_outcomes=classifier_outcomes,
        cross_pr_cr_failed_same_commit=bool(raw.get("cross_pr_cr_failed_same_commit", False)),
        threads=threads,
        claude_approved_head=bool(raw.get("claude_approved_head", False)),
        policy_tree_files_count=int(raw.get("policy_tree_files_count", 1)),
        policy_tree_bytes=int(raw.get("policy_tree_bytes", 1024)),
    )


def handle_approvals_evaluate(args: Dict[str, Any]) -> Dict[str, Any]:
    policies = _load_policy_entries(args)
    raw_pr = args.get("pr")
    if not isinstance(raw_pr, dict):
        raise ValueError("pr context object is required")
    pr_ctx = _build_pr_context(raw_pr)
    res = approvals_engine.evaluate_pr(pr_ctx, policies)
    return _to_jsonable(res)


# ---------------------------------------------------------------------------
# Tool 7: agy_approvals_watch_guard
# ---------------------------------------------------------------------------

def handle_approvals_watch_guard(args: Dict[str, Any]) -> Dict[str, Any]:
    checks: Dict[str, Any] = {}
    reasons: List[str] = []
    allowed = True

    if "command" in args:
        ok, reason = approvals_engine.check_watch_shell_hygiene(
            str(args["command"]),
            env=args.get("env"),
            is_powershell=bool(args.get("is_powershell", False)),
            is_sandbox_on=bool(args.get("is_sandbox_on", True)),
            enforce_skill_flag_refusals=bool(args.get("enforce_skill_flag_refusals", True)),
        )
        checks["shell_hygiene"] = {"allowed": ok, "reason": reason}
        if not ok:
            allowed = False
            if reason:
                reasons.append(reason)

    if "path_env" in args:
        checkout_dir = args.get("checkout_dir")
        if not checkout_dir:
            raise ValueError("checkout_dir is required when path_env is provided")
        ok, reason = approvals_engine.check_path_symlink_into_checkout(
            str(args["path_env"]),
            str(checkout_dir),
            temp_dir=args.get("temp_dir"),
            path_sep=args.get("path_sep"),
            watch_programs=args.get("watch_programs"),
        )
        checks["path_symlink"] = {"allowed": ok, "reason": reason}
        if not ok:
            allowed = False
            if reason:
                reasons.append(reason)

    if "never_edit_paths" in args:
        path_results: List[Dict[str, Any]] = []
        for p in args["never_edit_paths"]:
            ok, reason = approvals_engine.check_never_edit_path(
                str(p),
                checkout_dir=args.get("checkout_dir"),
                extra_hook_paths=args.get("extra_hook_paths"),
            )
            path_results.append({"path": str(p), "allowed": ok, "reason": reason})
            if not ok:
                allowed = False
                if reason:
                    reasons.append(reason)
        checks["never_edit_paths"] = path_results

    if "commit_paths" in args:
        try:
            approvals_engine.check_commit_paths(
                [str(p) for p in args["commit_paths"]],
                restored_pathspecs=args.get("restored_pathspecs", ()),
                git_filters=args.get("git_filters"),
                is_delete=bool(args.get("is_delete", False)),
            )
            checks["commit_paths"] = {"allowed": True, "reason": None}
        except ValueError as exc:
            allowed = False
            reasons.append(str(exc))
            checks["commit_paths"] = {"allowed": False, "reason": str(exc)}

    if not checks:
        raise ValueError(
            "Provide at least one of: command, path_env (+ checkout_dir), never_edit_paths, commit_paths"
        )

    return {"allowed": allowed, "reasons": reasons, "checks": checks}


# ---------------------------------------------------------------------------
# Tool 8: agy_hillclimb_gate
# ---------------------------------------------------------------------------

def handle_hillclimb_gate(args: Dict[str, Any]) -> Dict[str, Any]:
    action = str(args.get("action", "verify"))

    if action in ("verify", "approve", "compute_sha"):
        repo_root = args.get("repo_root")
        flow_dir = args.get("flow_dir")
        runner_path = args.get("runner_path")
        if not repo_root or not flow_dir or not runner_path:
            raise ValueError("repo_root, flow_dir, and runner_path are required")
        gate = hillclimb_engine.HarnessIntegrityGate(
            Path(str(repo_root)), Path(str(flow_dir)), Path(str(runner_path))
        )
        if action == "compute_sha":
            digest, covered = gate.compute_sha()
            return {"action": action, "ok": True, "harness_sha": digest, "covered": covered}
        if action == "approve":
            digest, covered = gate.approve()
            return {"action": action, "ok": True, "harness_sha": digest, "covered": covered}
        try:
            digest = gate.verify()
            return {"action": action, "ok": True, "exit_code": 0, "harness_sha": digest}
        except hillclimb_engine.HarnessTamperedError as exc:
            return {"action": action, "ok": False, "exit_code": 2, "error": str(exc)}

    if action == "paired_delta":
        variant_means = {str(k): float(v) for k, v in (args.get("variant_means") or {}).items()}
        ref_means = {str(k): float(v) for k, v in (args.get("ref_means") or {}).items()}
        pd = hillclimb_engine.StatsEngine.paired_delta(variant_means, ref_means)
        return {"action": action, "paired_delta": pd.to_dict() if pd is not None else None}

    if action == "noise_floor":
        n_cases = int(args["n_cases"])
        reps = int(args["reps"])
        return {
            "action": action,
            "half_width": round(hillclimb_engine.StatsEngine.noise_floor_half_width(n_cases, reps), 6),
        }

    if action == "build_variance":
        scores = [float(x) for x in args["scores"]]
        effect = float(args["expected_one_edit_effect"])
        return {
            "action": action,
            "result": hillclimb_engine.StatsEngine.check_build_variance(scores, effect),
        }

    if action == "cost_gates":
        return {
            "action": action,
            "result": hillclimb_engine.StatsEngine.evaluate_cost_adoption_gates(
                candidate_score=float(args["candidate_score"]),
                incumbent_score=float(args["incumbent_score"]),
                quality_band=float(args["quality_band"]),
                candidate_cost=float(args["candidate_cost"]),
                incumbent_cost=float(args["incumbent_cost"]),
                cost_margin_fraction=float(args["cost_margin_fraction"]),
                predicted_mechanism_observed=bool(args["predicted_mechanism_observed"]),
            ),
        }

    if action == "review_md_verdict":
        s = args.get("compare_stats")
        if not isinstance(s, dict):
            raise ValueError("compare_stats object is required")
        stats = hillclimb_engine.ReviewCompareStats(
            caught_delta=float(s["caught_delta"]),
            caught_more_than_chance=bool(s["caught_more_than_chance"]),
            raised_delta=float(s["raised_delta"]),
            raised_more_than_chance=bool(s["raised_more_than_chance"]),
            noise_delta=float(s["noise_delta"]),
            noise_more_than_chance=bool(s["noise_more_than_chance"]),
            important_delta=float(s["important_delta"]),
            important_more_than_chance=bool(s["important_more_than_chance"]),
            after_labels_delta=float(s["after_labels_delta"]) if s.get("after_labels_delta") is not None else None,
            after_labels_more_than_chance=s.get("after_labels_more_than_chance"),
            unreliable=bool(s.get("unreliable", False)),
            other_diff_besides_review_md=bool(s.get("other_diff_besides_review_md", False)),
        )
        return {
            "action": action,
            "result": hillclimb_engine.StatsEngine.decide_review_md_verdict(
                stats,
                float(args["test_delta"]) if args.get("test_delta") is not None else None,
                int(args["bug_pr_count"]),
                demoted_real=bool(args.get("demoted_real", False)),
                new_comments_by_design=bool(args.get("new_comments_by_design", False)),
                caught_too_few_to_show_harm=bool(args.get("caught_too_few_to_show_harm", False)),
            ),
        }

    if action == "split":
        cases = list(args.get("cases", []))
        test_fraction = float(args.get("test_fraction", 1.0 / 3.0))
        seed = int(args.get("seed", 42))
        train_ids, test_ids = hillclimb_engine.StratifiedSplitter.split(
            cases, test_fraction=test_fraction, seed=seed
        )
        return {"action": action, "train_ids": train_ids, "test_ids": test_ids}

    raise ValueError(
        f"Unknown action: {action!r} (expected verify|approve|compute_sha|paired_delta|noise_floor|build_variance|cost_gates|review_md_verdict|split)"
    )


# ---------------------------------------------------------------------------
# Tool 9: agy_hillclimb_build_report
# ---------------------------------------------------------------------------

def handle_hillclimb_build_report(args: Dict[str, Any]) -> Dict[str, Any]:
    flow_dir = args.get("flow_dir")
    if not flow_dir:
        raise ValueError("flow_dir is required")
    redact_test = bool(args.get("redact_test_transcripts", True))
    builder = hillclimb_engine.SafeReportBuilder(
        Path(str(flow_dir)), redact_test_transcripts=redact_test
    )
    res = builder.build()
    return _to_jsonable(res)


# ---------------------------------------------------------------------------
# Tool Registry (9 Tools)
# ---------------------------------------------------------------------------

TOOL_SPECS: List[Dict[str, Any]] = [
    {
        "name": "agy_cr_route_and_budget",
        "description": "Compute deterministic Code Review routing cell, threaded effort, finder budget, clamped max findings, ultrareview limits, component plan, remaining panels, and detected language stacks.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "model": {"type": "string", "description": "Model name or alias (e.g. sonnet, opus, gemini)."},
                "effort": {"type": "string", "enum": ["low", "medium", "high", "xhigh", "max"], "default": "medium"},
                "diff_lines": {"type": "integer", "minimum": 0, "default": 0},
                "files_count": {"type": "integer", "minimum": 0, "default": 0},
                "target_files": {"type": "integer", "minimum": 0},
                "mode": {"type": "string", "enum": ["pr", "branch"], "default": "pr"},
                "spent_panels": {"type": "integer", "minimum": 0, "default": 0},
                "max_findings": {"description": "Integer cap, 'all', or 'default'."},
                "uses_report_findings_tool": {"type": "boolean", "default": True},
                "is_skill_preload": {"type": "boolean", "default": False},
                "change_scan_high": {"type": "boolean", "default": False},
                "scope_collapsed": {"type": "boolean", "default": False},
                "config": {"type": "object"},
                "paths": {"type": "array", "items": {"type": "string"}},
            },
        },
    },
    {
        "name": "agy_cr_verify_panel",
        "description": "Score and tally a multi-lens verification panel for a candidate finding with strict path/verdict validation, early settlement, predating count, and severity floor.",
        "inputSchema": {
            "type": "object",
            "required": ["candidate", "votes"],
            "properties": {
                "candidate": {"type": "object"},
                "votes": {"type": "array", "items": {"type": "object"}},
                "scan_root": {"type": "string", "default": "."},
                "range_mode": {"type": "boolean", "default": False},
                "change_scan_high": {"type": "boolean", "default": False},
                "unasked": {"type": "integer", "minimum": 0, "default": 0},
                "retry_set": {"type": "array", "items": {"type": "integer"}},
            },
        },
    },
    {
        "name": "agy_cr_buffer_inline_comment",
        "description": "Two-phase inline PR comment buffer with secret redaction, 4-tuple dedup removal, listing, and sanitization.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["add", "remove", "list", "sanitize"], "default": "add"},
                "buffer_path": {"type": "string", "default": "/tmp/inline-comments-buffer.jsonl"},
                "classify_enabled": {"type": "boolean", "default": True},
                "path": {"type": "string"},
                "body": {"type": "string"},
                "line": {"type": "integer", "minimum": 0},
                "start_line": {"type": "integer", "minimum": 0},
                "side": {"type": "string", "enum": ["LEFT", "RIGHT"], "default": "RIGHT"},
                "commit_id": {"type": "string"},
                "confirmed": {"type": "boolean"},
            },
        },
    },
    {
        "name": "agy_autofix_sanitize",
        "description": "Sanitize untrusted GitHub PR/comment text against prompt injection and optionally build a structured CI monitor autofix event.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string"},
                "build_event": {"type": "boolean", "default": False},
                "pr_number": {"type": "integer"},
                "repo": {"type": "string"},
                "host": {"type": "string"},
                "base_ref": {"type": "string"},
                "head_sha": {"type": "string"},
                "failures": {"type": "array", "items": {"type": "string"}},
                "comments": {"type": "array", "items": {"type": "object"}},
                "conflict": {"type": "object"},
                "counts_only": {"type": "boolean", "default": False},
                "withheld_count": {"type": "integer", "minimum": 0, "default": 0},
            },
        },
    },
    {
        "name": "agy_autofix_elect_and_backoff",
        "description": "Run deterministic PR owner election across concurrent sessions, compute polling backoff intervals, and check host failure circuit-breakers.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessions": {"type": "array", "items": {"type": "object"}},
                "closed": {"type": "boolean", "default": False},
                "failure_count": {"type": "integer", "minimum": 0, "default": 0},
                "send_failure_count": {"type": "integer", "minimum": 0, "default": 0},
                "is_background": {"type": "boolean", "default": False},
                "host_failure": {"type": "object"},
                "now_ms": {"type": "integer", "default": 0},
                "has_live_query": {"type": "boolean", "default": False},
            },
        },
    },
    {
        "name": "agy_approvals_evaluate",
        "description": "Load and strictly validate .agy-ship.yml / .claude/approvals.yml v1 policies and evaluate a Pull Request deterministically (fail-closed).",
        "inputSchema": {
            "type": "object",
            "required": ["pr"],
            "properties": {
                "policy": {"description": "Policy dict, JSON string, or YAML string."},
                "policy_path": {"type": "string", "default": ".agy-ship.yml"},
                "is_org_policy": {"type": "boolean", "default": False},
                "policies": {
                    "type": "array",
                    "description": "Ordered policy chain (org -> root -> subdirs), each {content, policy_path, is_org_policy}.",
                    "items": {"type": "object"},
                },
                "pr": {"type": "object", "description": "PullRequestContext fields."},
            },
        },
    },
    {
        "name": "agy_approvals_watch_guard",
        "description": "Enforce fail-closed Watch-Mode safety guards: shell hygiene, env vars, PATH checkout-symlink check, never-edit files, and API commit-path guards.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "command": {"type": "string"},
                "env": {"type": "object"},
                "is_powershell": {"type": "boolean", "default": False},
                "is_sandbox_on": {"type": "boolean", "default": True},
                "enforce_skill_flag_refusals": {"type": "boolean", "default": True},
                "path_env": {"type": "string"},
                "checkout_dir": {"type": "string"},
                "temp_dir": {"type": "string"},
                "path_sep": {"type": "string"},
                "watch_programs": {"type": "array", "items": {"type": "string"}},
                "never_edit_paths": {"type": "array", "items": {"type": "string"}},
                "extra_hook_paths": {"type": "array", "items": {"type": "string"}},
                "commit_paths": {"type": "array", "items": {"type": "string"}},
                "restored_pathspecs": {"type": "array", "items": {"type": "string"}},
                "git_filters": {"type": "object"},
                "is_delete": {"type": "boolean", "default": False},
            },
        },
    },
    {
        "name": "agy_hillclimb_gate",
        "description": "Enforce Hillclimb v2 SHA256 HarnessIntegrityGate (verify/approve/compute_sha) and statistical decision primitives (paired_delta, noise_floor, build_variance, cost_gates, review_md_verdict, split).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "verify",
                        "approve",
                        "compute_sha",
                        "paired_delta",
                        "noise_floor",
                        "build_variance",
                        "cost_gates",
                        "review_md_verdict",
                        "split",
                    ],
                    "default": "verify",
                },
                "repo_root": {"type": "string"},
                "flow_dir": {"type": "string"},
                "runner_path": {"type": "string"},
                "variant_means": {"type": "object"},
                "ref_means": {"type": "object"},
                "n_cases": {"type": "integer"},
                "reps": {"type": "integer"},
                "scores": {"type": "array", "items": {"type": "number"}},
                "expected_one_edit_effect": {"type": "number"},
                "candidate_score": {"type": "number"},
                "incumbent_score": {"type": "number"},
                "quality_band": {"type": "number"},
                "candidate_cost": {"type": "number"},
                "incumbent_cost": {"type": "number"},
                "cost_margin_fraction": {"type": "number"},
                "predicted_mechanism_observed": {"type": "boolean"},
                "compare_stats": {"type": "object"},
                "test_delta": {"type": "number"},
                "bug_pr_count": {"type": "integer"},
                "demoted_real": {"type": "boolean"},
                "new_comments_by_design": {"type": "boolean"},
                "caught_too_few_to_show_harm": {"type": "boolean"},
                "cases": {"type": "array", "items": {"type": "object"}},
                "test_fraction": {"type": "number"},
                "seed": {"type": "integer"},
            },
        },
    },
    {
        "name": "agy_hillclimb_build_report",
        "description": "Build trajectory/scores.tsv, state.json (hillclimb/v2), and CSP-locked offline report.html with strtab dedup, >24KB clipping, and held-out test redaction.",
        "inputSchema": {
            "type": "object",
            "required": ["flow_dir"],
            "properties": {
                "flow_dir": {"type": "string"},
                "redact_test_transcripts": {"type": "boolean", "default": True},
            },
        },
    },
]

TOOL_HANDLERS: Dict[str, Callable[[Dict[str, Any]], Dict[str, Any]]] = {
    "agy_cr_route_and_budget": handle_cr_route_and_budget,
    "agy_cr_verify_panel": handle_cr_verify_panel,
    "agy_cr_buffer_inline_comment": handle_cr_buffer_inline_comment,
    "agy_autofix_sanitize": handle_autofix_sanitize,
    "agy_autofix_elect_and_backoff": handle_autofix_elect_and_backoff,
    "agy_approvals_evaluate": handle_approvals_evaluate,
    "agy_approvals_watch_guard": handle_approvals_watch_guard,
    "agy_hillclimb_gate": handle_hillclimb_gate,
    "agy_hillclimb_build_report": handle_hillclimb_build_report,
}


# ---------------------------------------------------------------------------
# JSON-RPC 2.0 Dispatcher & Dual Framing Loop
# ---------------------------------------------------------------------------

def handle_jsonrpc_message(msg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Process one JSON-RPC 2.0 request/notification; return response dict or None."""
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params") or {}

    if not isinstance(method, str):
        if msg_id is None:
            return None
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "error": {"code": -32600, "message": "Invalid Request: missing method"},
        }

    # Notifications (no id) never return a response
    if msg_id is None:
        return None

    if method == "initialize":
        client_proto = params.get("protocolVersion") if isinstance(params, dict) else None
        proto = str(client_proto) if client_proto else DEFAULT_PROTOCOL_VERSION
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": proto,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        }

    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOL_SPECS}}

    if method == "tools/call":
        if not isinstance(params, dict):
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32602, "message": "tools/call params must be an object"},
            }
        tool_name = params.get("name")
        tool_args = params.get("arguments") or {}
        if not isinstance(tool_name, str) or tool_name not in TOOL_HANDLERS:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": True,
                    "content": [{"type": "text", "text": json.dumps({"error": f"Unknown tool: {tool_name!r}"})}],
                },
            }
        if not isinstance(tool_args, dict):
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": True,
                    "content": [{"type": "text", "text": json.dumps({"error": "Tool arguments must be an object"})}],
                },
            }
        try:
            payload = TOOL_HANDLERS[tool_name](tool_args)
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": False,
                    "content": [{"type": "text", "text": json.dumps(_to_jsonable(payload), ensure_ascii=False)}],
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": True,
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(
                                {"error": str(exc), "error_type": type(exc).__name__},
                                ensure_ascii=False,
                            ),
                        }
                    ],
                },
            }

    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def _read_framed_message(stream: BinaryIO) -> Tuple[Optional[Dict[str, Any]], str]:
    """Read next JSON-RPC message. Returns (msg_or_None, framing) where framing is 'jsonl' or 'lsp'."""
    while True:
        raw_line = stream.readline()
        if not raw_line:
            return None, "jsonl"
        stripped = raw_line.strip()
        if not stripped:
            continue

        lower = stripped.lower()
        if lower.startswith(b"content-length:"):
            length = int(stripped.split(b":", 1)[1].strip())
            # Consume remaining headers until blank line
            while True:
                hdr = stream.readline()
                if not hdr or hdr in (b"\r\n", b"\n"):
                    break
            body = stream.read(length)
            if not body:
                return None, "lsp"
            return json.loads(body.decode("utf-8")), "lsp"

        return json.loads(stripped.decode("utf-8")), "jsonl"


def _write_framed_message(stream: BinaryIO, payload: Dict[str, Any], framing: str) -> None:
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if framing == "lsp":
        header = f"Content-Length: {len(encoded)}\r\n\r\n".encode("ascii")
        stream.write(header + encoded)
    else:
        stream.write(encoded + b"\n")
    stream.flush()


def serve_stdio(stdin: Optional[BinaryIO] = None, stdout: Optional[BinaryIO] = None) -> int:
    in_stream = stdin or sys.stdin.buffer
    out_stream = stdout or sys.stdout.buffer
    while True:
        try:
            msg, framing = _read_framed_message(in_stream)
        except json.JSONDecodeError as exc:
            err = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": f"Parse error: {exc}"},
            }
            _write_framed_message(out_stream, err, "jsonl")
            continue
        if msg is None:
            return 0
        if not isinstance(msg, dict):
            err = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32600, "message": "Invalid Request: payload must be an object"},
            }
            _write_framed_message(out_stream, err, framing)
            continue
        response = handle_jsonrpc_message(msg)
        if response is not None:
            _write_framed_message(out_stream, response, framing)


def main() -> int:
    return serve_stdio()


if __name__ == "__main__":
    raise SystemExit(main())
