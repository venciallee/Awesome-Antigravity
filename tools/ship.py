#!/usr/bin/env python3
"""Pushes the current branch, opens its pull request, and lets GitHub merge it once CI has passed.

  python3 tools/ship.py                                  # one commit: its message becomes the pull request
  python3 tools/ship.py --title TITLE --body-file FILE   # several commits, or a longer description
  python3 tools/ship.py --no-merge                       # open it only, and turn auto-merge off; somebody will decide

Run it again after new commits: it pushes them and keeps the same pull request.

GitHub does the merging (a squash), and only after `ci-ok` passed on the pushed commit. The script
refuses to ask for that while `main` does not require `ci-ok`, because GitHub would then merge at once.
It never merges by itself, skips a hook, or overwrites a branch on GitHub.
Exit status: 0 done, 1 stopped, with the reason.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import NamedTuple

BASE = "main"
REMOTE_BASE = f"origin/{BASE}"
REQUIRED_CHECK = "ci-ok"
TRAILER = re.compile(r"^[A-Za-z-]+-by: .*$|^README: not needed.*$", re.I | re.M)


class Stop(Exception):
    """Why nothing more was done."""


class PullRequest(NamedTuple):
    url: str
    base: str
    draft: bool = False
    auto_merge: bool = False


def run(*args: str, show: bool = False) -> str:
    """The command's output. With show, the user sees what it prints on stderr."""
    result = subprocess.run(args, text=True, stdout=subprocess.PIPE, stderr=None if show else subprocess.PIPE)
    if result.returncode != 0:
        raise Stop(f"`{' '.join(args[:3])}` failed. {(result.stderr or '').strip()}".strip())
    return result.stdout.strip()


def branch_to_ship() -> str:
    """The current branch, when all of it is committed and merges cleanly into the latest main."""
    branch = run("git", "branch", "--show-current")
    if branch in ("", BASE):
        raise Stop(f"Switch to a branch of your own first; this is {branch or 'a detached HEAD'}.")
    if run("git", "status", "--porcelain"):
        raise Stop("There are uncommitted changes. Please commit or remove them first.")
    run("git", "fetch", "--quiet", "origin", BASE)
    if run("git", "rev-list", "--count", f"{REMOTE_BASE}..HEAD") == "0":
        raise Stop(f"There is nothing to ship: every commit is already on {BASE}.")
    merge = subprocess.run(["git", "merge-tree", "--write-tree", "--name-only", "--no-messages", REMOTE_BASE, "HEAD"],
                           text=True, capture_output=True)
    if merge.returncode == 1:
        files = ", ".join(merge.stdout.split("\n")[1:]).strip(", ")
        raise Stop(f"Conflicts with {REMOTE_BASE} in: {files}. Merge {REMOTE_BASE} into this branch first.")
    if merge.returncode != 0:
        raise Stop(f"Could not check for conflicts: {merge.stderr.strip()}")
    return branch


def open_pull_request(branch: str) -> PullRequest | None:
    listed = json.loads(run("gh", "pr", "list", "--head", branch, "--state", "open",
                            "--json", "url,baseRefName,isDraft,isCrossRepository,autoMergeRequest"))
    # The search goes by name only, and a fork may use the same one.
    own = [pr for pr in listed if not pr["isCrossRepository"]]
    if not own:
        return None
    pr = PullRequest(own[0]["url"], own[0]["baseRefName"], own[0]["isDraft"], bool(own[0]["autoMergeRequest"]))
    if pr.base != BASE:
        raise Stop(f"{pr.url} goes into {pr.base}, so merging it would not reach {BASE}. Change its base first.")
    return pr


def description(title: str | None, body_file: Path | None) -> tuple[str, str]:
    commits = run("git", "rev-list", f"{REMOTE_BASE}..HEAD").split()
    if title is None and len(commits) > 1:
        raise Stop(f"This branch has {len(commits)} commits. Describe them with --title, and best with --body-file.")
    messages = [run("git", "show", "-s", "--format=%B", sha) for sha in reversed(commits)]
    subject, _, rest = messages[0].partition("\n")
    if body_file:
        return title or subject, body_file.read_text()
    text = rest if len(commits) == 1 else "\n".join(f"- {m.splitlines()[0]}" for m in messages)
    return title or subject, re.sub(r"\n{3,}", "\n\n", TRAILER.sub("", text)).strip() + "\n"


def create(branch: str, title: str, body: str) -> PullRequest:
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder, "body.md")
        path.write_text(body)
        url = run("gh", "pr", "create", "--base", BASE, "--head", branch, "--title", title, "--body-file", str(path))
    return PullRequest(url.splitlines()[-1], BASE)


def main_requires_ci() -> bool:
    rules = json.loads(run("gh", "api", f"repos/{{owner}}/{{repo}}/rules/branches/{BASE}"))
    return any(check["context"] == REQUIRED_CHECK
               for rule in rules if rule["type"] == "required_status_checks"
               for check in rule["parameters"]["required_status_checks"])


def merge_when_verified(pr: PullRequest) -> None:
    if pr.draft:
        raise Stop(f"{pr.url} is a draft. Mark it ready for review, then run this again.")
    if not main_requires_ci():
        raise Stop(f"{pr.url} is open, but {BASE} does not require {REQUIRED_CHECK}, so nothing would wait for CI. "
                   "Auto-merge was left off.")
    run("gh", "pr", "merge", pr.url, "--auto", "--squash", "--match-head-commit", run("git", "rev-parse", "HEAD"))


def ship(title: str | None, body_file: Path | None, merge: bool) -> str:
    branch = branch_to_ship()
    pr = open_pull_request(branch)
    text = None if pr else description(title, body_file)
    if pr and pr.auto_merge and not merge:
        run("gh", "pr", "merge", pr.url, "--disable-auto")
    run("git", "push", "--quiet", "--set-upstream", "origin", branch, show=True)
    if text:
        pr = create(branch, *text)
    if not merge:
        return f"Open, not set to merge: {pr.url}"
    merge_when_verified(pr)
    return f"Merges by itself once {REQUIRED_CHECK} passes: {pr.url}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--title")
    parser.add_argument("--body-file", type=Path)
    parser.add_argument("--no-merge", action="store_true")
    args = parser.parse_args()
    if args.body_file and not args.body_file.is_file():
        parser.error(f"no such file: {args.body_file}")
    try:
        print(ship(args.title, args.body_file, not args.no_merge))
    except Stop as reason:
        print(f"ship: {reason}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
