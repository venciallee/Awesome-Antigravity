#!/usr/bin/env bash
# AGY Ship 0-Token PR Steward Gate for Antigravity Scheduled Automations.
#
# Checks a GitHub PR with `gh` using zero LLM tokens. Outputs `NO_ACTION` (exit 0)
# when no new CI failures, merge conflicts, or review comments appeared since the
# previous fingerprint. Outputs a JSON `ACTION_REQUIRED` payload only when an agent
# wake is genuinely needed.
#
# Usage:
#   pr-steward-gate.sh --repo acme/app --pr 42 [--host github.com] [--state-dir DIR]

set -euo pipefail

REPO=""
PR_NUMBER=""
HOST="github.com"
STATE_DIR="${AGY_SHIP_STATE_DIR:-${XDG_CACHE_HOME:-${HOME}/.cache}/agy-ship}"
CHECKOUT_ROOT=""

usage() {
  cat <<'EOF' >&2
Usage: pr-steward-gate.sh --repo OWNER/REPO --pr NUMBER [--host HOST] [--state-dir DIR] [--checkout DIR]
EOF
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo)
      [[ $# -ge 2 ]] || usage
      REPO="$2"
      shift 2
      ;;
    --pr)
      [[ $# -ge 2 ]] || usage
      PR_NUMBER="$2"
      shift 2
      ;;
    --host)
      [[ $# -ge 2 ]] || usage
      HOST="$2"
      shift 2
      ;;
    --state-dir)
      [[ $# -ge 2 ]] || usage
      STATE_DIR="$2"
      shift 2
      ;;
    --checkout)
      [[ $# -ge 2 ]] || usage
      CHECKOUT_ROOT="$2"
      shift 2
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      ;;
  esac
done

if [[ -z "$REPO" || -z "$PR_NUMBER" ]]; then
  usage
fi

if ! [[ "$PR_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid PR number: $PR_NUMBER" >&2
  exit 2
fi

if ! [[ "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
  echo "Invalid repository slug: $REPO" >&2
  exit 2
fi

# Resolve checkout root if inside a git repository
if [[ -z "$CHECKOUT_ROOT" ]]; then
  CHECKOUT_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
fi

# Security Guard: validate GH_CONFIG_DIR if set (refuse symlink or config inside checkout)
if [[ -n "${GH_CONFIG_DIR:-}" ]]; then
  if [[ -L "$GH_CONFIG_DIR" ]]; then
    echo "Refusing GH_CONFIG_DIR symlink: $GH_CONFIG_DIR" >&2
    exit 1
  fi
  RESOLVED_GH="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$GH_CONFIG_DIR")"
  RESOLVED_REPO="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$CHECKOUT_ROOT")"
  case "$RESOLVED_GH" in
    "$RESOLVED_REPO"|"$RESOLVED_REPO"/*)
      echo "Refusing GH_CONFIG_DIR inside repository checkout: $GH_CONFIG_DIR" >&2
      exit 1
      ;;
  esac
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "gh CLI not found in PATH" >&2
  exit 1
fi

HOST_ARGS=()
if [[ "$HOST" != "github.com" ]]; then
  HOST_ARGS=(--hostname "$HOST")
fi

# Verify gh authentication without prompting
if ! gh auth status "${HOST_ARGS[@]}" >/dev/null 2>&1; then
  echo "gh CLI is not authenticated for host $HOST" >&2
  exit 1
fi

# Query PR summary via gh (read-only)
PR_JSON="$(gh pr view "$PR_NUMBER" --repo "${HOST}/${REPO}" \
  --json state,headRefOid,baseRefName,mergeable,mergeStateStatus,statusCheckRollup,labels \
  2>/dev/null || gh pr view "$PR_NUMBER" --repo "$REPO" \
  --json state,headRefOid,baseRefName,mergeable,mergeStateStatus,statusCheckRollup,labels)"

# Query review comments count & latest updated_at (read-only)
COMMENTS_JSON="$(gh api "${HOST_ARGS[@]}" "repos/${REPO}/pulls/${PR_NUMBER}/comments?per_page=100" 2>/dev/null || echo '[]')"

mkdir -p "$STATE_DIR"
SAFE_KEY="$(python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest()[:16])' "${HOST}:${REPO}#${PR_NUMBER}")"
CACHE_FILE="${STATE_DIR}/steward-${SAFE_KEY}.json"

# Compute deterministic fingerprint and decide whether LLM wake is warranted
python3 - "$PR_JSON" "$COMMENTS_JSON" "$CACHE_FILE" "$REPO" "$PR_NUMBER" "$HOST" <<'PY'
import hashlib
import json
import os
import sys
from pathlib import Path

pr_data = json.loads(sys.argv[1])
comments = json.loads(sys.argv[2])
cache_path = Path(sys.argv[3])
repo = sys.argv[4]
pr_number = int(sys.argv[5])
host = sys.argv[6]

state = str(pr_data.get("state") or "").upper()
if state in ("MERGED", "CLOSED"):
    print("NO_ACTION")
    sys.exit(0)

labels = {str(lbl.get("name") or "") for lbl in (pr_data.get("labels") or []) if isinstance(lbl, dict)}
if "claude-pr-steward-is-working" in labels or "agy-ship-paused" in labels:
    print("NO_ACTION")
    sys.exit(0)

head_sha = str(pr_data.get("headRefOid") or "")
base_ref = str(pr_data.get("baseRefName") or "")
mergeable = str(pr_data.get("mergeable") or "").upper()
has_conflict = mergeable == "CONFLICTING"

failing_checks = []
for item in pr_data.get("statusCheckRollup") or []:
    if not isinstance(item, dict):
        continue
    conclusion = str(item.get("conclusion") or item.get("state") or "").upper()
    name = str(item.get("name") or item.get("context") or "")
    if conclusion in ("FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ERROR") and name:
        failing_checks.append(name)
failing_checks = sorted(set(failing_checks))

trusted_assoc = {"OWNER", "MEMBER", "COLLABORATOR"}
comment_ids = []
for c in comments if isinstance(comments, list) else []:
    if not isinstance(c, dict):
        continue
    assoc = str(c.get("author_association") or "").upper()
    cid = c.get("id")
    if assoc in trusted_assoc and cid is not None:
        comment_ids.append(int(cid))
comment_ids = sorted(set(comment_ids))

has_work = bool(failing_checks or has_conflict or comment_ids)
snapshot = {
    "head_sha": head_sha,
    "base_ref": base_ref,
    "has_conflict": has_conflict,
    "failing_checks": failing_checks,
    "comment_ids": comment_ids,
}
fp = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode("utf-8")).hexdigest()

prev_fp = ""
if cache_path.is_file():
    try:
        prev_fp = str(json.loads(cache_path.read_text(encoding="utf-8")).get("fingerprint") or "")
    except Exception:
        prev_fp = ""

if not has_work or fp == prev_fp:
    print("NO_ACTION")
    sys.exit(0)

tmp = cache_path.with_name(f"{cache_path.name}.tmp.{os.getpid()}")
tmp.write_text(json.dumps({"fingerprint": fp, "snapshot": snapshot}, indent=2) + "\n", encoding="utf-8")
os.replace(tmp, cache_path)

payload = {
    "status": "ACTION_REQUIRED",
    "host": host,
    "repo": repo,
    "pr_number": pr_number,
    "fingerprint": fp,
    "summary": {
        "head_sha": head_sha[:10],
        "base_ref": base_ref,
        "has_conflict": has_conflict,
        "failing_check_count": len(failing_checks),
        "trusted_comment_count": len(comment_ids),
    },
}
print(json.dumps(payload, ensure_ascii=False))
PY
