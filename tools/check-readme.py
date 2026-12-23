#!/usr/bin/env python3
"""Remind whoever commits to update the README or a guide when users should hear about a change.

  python3 tools/check-readme.py             # commits on this branch that are not on main
  python3 tools/check-readme.py --pre-push  # the refs git passes to a pre-push hook on stdin

Signs that users will notice a commit:
  * it is a `feat` or a breaking change and touches plugins/ or skills/;
  * it changes what a plugin or skill tells its users: its README, SECURITY, manifest or SKILL.md.

A commit that changes README.md or docs/guides/ settles itself and everything before it. So does a
commit message with this line, for changes that neither of them needs:

  README: not needed, <reason>

This is a reminder, not a gate. A script cannot judge what users need to know, so it never fails
a commit or a push. The rules for deciding are in AGENTS.md, "Keep the README current".
Exit status: 0 it ran, 2 it could not run.
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from collections.abc import Iterable, Iterator
from typing import NamedTuple

MAIN_REFS = ("origin/main", "main")
FEATURE = re.compile(r"^feat(?:\([^)]*\))?!?:", re.I)
BREAKING = re.compile(r"^\w+(?:\([^)]*\))?!:|^BREAKING[ -]CHANGE:", re.M)
NOT_NEEDED = re.compile(r"^README:[ \t]*not needed\b[^\w\n]*\w", re.I | re.M)
FRONT_DOCS = re.compile(r"^(?:README\.md$|docs/guides/)")
PRODUCT = re.compile(r"^(?:plugins|skills)/")
USER_DOCS = re.compile(
    r"^plugins/[^/]+/(?:README\.md|SECURITY\.md|plugin\.json|mcp_config\.json)$"
    r"|^(?:plugins/[^/]+/)?skills/[^/]+/SKILL\.md$")


class Commit(NamedTuple):
    sha: str
    subject: str
    why: str


def git(*args: str) -> str:
    done = subprocess.run(["git", *args], capture_output=True, check=False)
    if done.returncode:
        print(f"readme-check: git {args[0]} failed: {done.stderr.decode('utf-8', 'replace').strip()}",
              file=sys.stderr)
        sys.exit(2)
    return done.stdout.decode("utf-8", "replace")


def main_ref() -> str:
    for ref in MAIN_REFS:
        if subprocess.run(["git", "rev-parse", "-q", "--verify", f"{ref}^{{commit}}"],
                          capture_output=True, check=False).returncode == 0:
            return ref
    print("readme-check: no main branch to compare with", file=sys.stderr)
    sys.exit(2)


def reason(message: str, files: list[str]) -> str | None:
    """Why users may notice this commit, or None."""
    if any(PRODUCT.match(f) for f in files):
        if BREAKING.search(message):
            return "breaking change"
        if FEATURE.match(message):
            return "new feature"
    docs = [f for f in files if USER_DOCS.match(f)]
    return f"changes {docs[0]}" if docs else None


def unsettled(tip: str, base: str) -> list[Commit]:
    """Commits in base..tip that users may notice and that no later README decision covers."""
    found = []
    for rev in git("rev-list", "--topo-order", "--no-merges", f"{base}..{tip}").split():
        message = git("log", "-1", "--format=%B", rev)
        files = git("diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", rev).split("\0")
        if any(FRONT_DOCS.match(f) for f in files) or NOT_NEEDED.search(message):
            break
        why = reason(message, files)
        if why:
            found.append(Commit(rev[:7], message.split("\n", 1)[0], why))
    return found[::-1]


def pushed_tips(lines: Iterable[str]) -> Iterator[str]:
    for line in lines:
        parts = line.split()
        if len(parts) == 4 and parts[2].startswith("refs/heads/") and set(parts[1]) != {"0"}:
            yield parts[1]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pre-push", action="store_true", help="read pre-push refs from stdin")
    tips = list(pushed_tips(sys.stdin)) if ap.parse_args().pre_push else ["HEAD"]
    if not tips:
        return
    base = main_ref()
    commits = list(dict.fromkeys(c for tip in tips for c in unsettled(tip, base)))
    if not commits:
        return
    print("readme-check: users may need to hear about these commits, and neither README.md nor docs/guides/ covers them:",
          file=sys.stderr)
    for commit in commits:
        print(f"  {commit.sha} {commit.subject}  ({commit.why})", file=sys.stderr)
    print('Before you open the pull request, follow "Keep the README current" in AGENTS.md:\n'
          "  update README.md or a guide in docs/guides/, in English and Chinese, or\n"
          "  add this line to a commit message: README: not needed, <reason>", file=sys.stderr)


if __name__ == "__main__":
    main()
