"""Tests for ship.py, with a real git repository and a stand-in for `gh`.

Run: python3 -m pytest tools/test_ship.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().with_name("ship.py")
URL = "https://github.com/example/demo/pull/7"
REQUIRED = [{"type": "deletion"}, {"type": "required_status_checks", "parameters": {
    "required_status_checks": [{"context": "ci-ok", "integration_id": 15368}]}}]

# Answers from the files in $GH_DIR and writes down every call.
FAKE_GH = f"""#!{sys.executable}
import json, os, sys
from pathlib import Path
here, args = Path(os.environ["GH_DIR"]), sys.argv[1:]
with (here / "calls").open("a") as f:
    f.write(json.dumps(args) + "\\n")
if args[:2] == ["pr", "list"]:
    print((here / "prs.json").read_text())
elif args[:2] == ["pr", "create"]:
    body = Path(args[args.index("--body-file") + 1]).read_text()
    (here / "body").write_text(body)
    print("{URL}")
elif args[0] == "api":
    print((here / "rules.json").read_text())
elif args[:2] == ["pr", "merge"]:
    sys.exit((here / "merge-fails").exists())
else:
    sys.exit("unexpected call: " + " ".join(args))
"""


class Repo:
    """A clone with `topic` checked out, one commit ahead of main."""

    def __init__(self, tmp: Path) -> None:
        self.gh = tmp / "gh"
        self.root = tmp / "clone"
        bin_dir = tmp / "bin"
        for folder in (self.gh, bin_dir):
            folder.mkdir()
        (bin_dir / "gh").write_text(FAKE_GH)
        (bin_dir / "gh").chmod(0o755)
        self.prs()
        self.rules(REQUIRED)
        inherited = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env = {**inherited, "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "GH_DIR": str(self.gh),
                    "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.com",
                    "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.com"}
        self.run("git", "init", "-q", "--bare", "-b", "main", str(tmp / "origin"), cwd=tmp)
        self.run("git", "clone", "-q", str(tmp / "origin"), str(self.root), cwd=tmp)
        self.commit("chore: start", "a.txt", "one\n")
        self.git("push", "-q", "origin", "HEAD:main")
        self.git("switch", "-q", "-c", "topic")
        self.commit("feat: add b", "b.txt", "two\n", "Why b is needed.\n\nCo-Authored-By: X <x@example.com>")

    def run(self, *args: str, cwd: Path | None = None) -> str:
        return subprocess.run(args, cwd=cwd or self.root, env=self.env, check=True,
                              capture_output=True, text=True).stdout.strip()

    def git(self, *args: str) -> str:
        return self.run("git", *args)

    def commit(self, subject: str, name: str, text: str, body: str = "") -> None:
        (self.root / name).write_text(text)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", subject, *(["-m", body] if body else []))

    def prs(self, **pr: object) -> None:
        self.pr_list([pr] if pr else [])

    def pr_list(self, prs: list[dict]) -> None:
        known = {"number": 7, "url": URL, "baseRefName": "main", "isDraft": False,
                 "isCrossRepository": False, "autoMergeRequest": None}
        (self.gh / "prs.json").write_text(json.dumps([{**known, **pr} for pr in prs]))

    def rules(self, rules: list) -> None:
        (self.gh / "rules.json").write_text(json.dumps(rules))

    def ship(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run([sys.executable, str(SCRIPT), *args], cwd=self.root, env=self.env,
                              capture_output=True, text=True)

    def calls(self, *prefix: str) -> list[list[str]]:
        log = self.gh / "calls"
        calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
        return [call for call in calls if call[:len(prefix)] == list(prefix)]

    def pushed(self) -> str:
        return self.git("ls-remote", "origin", "refs/heads/topic").split("\t")[0]


@pytest.fixture
def repo(tmp_path: Path) -> Repo:
    return Repo(tmp_path)


def test_it_pushes_opens_a_pull_request_and_turns_on_auto_merge(repo: Repo):
    result = repo.ship()
    assert result.returncode == 0, result.stderr
    head = repo.git("rev-parse", "HEAD")
    assert repo.pushed() == head
    [create] = repo.calls("pr", "create")
    assert create[create.index("--base") + 1] == "main"
    assert create[create.index("--head") + 1] == "topic"
    assert create[create.index("--title") + 1] == "feat: add b"
    assert (repo.gh / "body").read_text().strip() == "Why b is needed."
    assert repo.calls("pr", "merge") == [["pr", "merge", URL, "--auto", "--squash", "--match-head-commit", head]]
    assert URL in result.stdout


def test_an_open_pull_request_is_reused(repo: Repo):
    repo.prs(number=7)
    assert repo.ship().returncode == 0
    assert not repo.calls("pr", "create")
    assert len(repo.calls("pr", "merge")) == 1


def test_title_and_body_can_be_given(repo: Repo, tmp_path: Path):
    body = tmp_path / "body.md"
    body.write_text("## Summary\nText\n")
    assert repo.ship("--title", "feat: better title", "--body-file", str(body)).returncode == 0
    [create] = repo.calls("pr", "create")
    assert create[create.index("--title") + 1] == "feat: better title"
    assert (repo.gh / "body").read_text() == "## Summary\nText\n"


def test_several_commits_need_a_title(repo: Repo):
    repo.commit("fix: c", "c.txt", "three\n")
    result = repo.ship()
    assert result.returncode == 1 and "--title" in result.stderr
    assert not repo.pushed()
    assert repo.ship("--title", "feat: b and c").returncode == 0


def test_no_merge_only_opens_the_pull_request(repo: Repo):
    repo.rules([])
    assert repo.ship("--no-merge").returncode == 0
    assert len(repo.calls("pr", "create")) == 1
    assert not repo.calls("pr", "merge")


def test_no_merge_turns_off_auto_merge_before_pushing(repo: Repo):
    """Otherwise the new commits would merge too, once CI passes."""
    repo.prs(autoMergeRequest={"mergeMethod": "SQUASH"})
    (repo.gh / "merge-fails").touch()
    assert repo.ship("--no-merge").returncode == 1
    assert not repo.pushed()

    (repo.gh / "merge-fails").unlink()
    result = repo.ship("--no-merge")
    assert result.returncode == 0, result.stderr
    assert repo.calls("pr", "merge")[-1] == ["pr", "merge", URL, "--disable-auto"]
    assert repo.pushed()


def test_a_pull_request_from_a_fork_with_the_same_branch_name_is_ignored(repo: Repo):
    fork = {"url": "https://github.com/example/demo/pull/6", "isCrossRepository": True}
    repo.pr_list([fork])
    assert repo.ship().returncode == 0
    assert len(repo.calls("pr", "create")) == 1
    assert [call[2] for call in repo.calls("pr", "merge")] == [URL]


# Without the required check GitHub would merge at once, whatever CI says.
@pytest.mark.parametrize("rules", [
    [], [{"type": "pull_request"}],
    [{"type": "required_status_checks", "parameters": {"required_status_checks": [{"context": "other"}]}}],
])
def test_auto_merge_stays_off_while_main_does_not_require_ci(repo: Repo, rules: list):
    repo.rules(rules)
    result = repo.ship()
    assert result.returncode == 1 and "ci-ok" in result.stderr
    assert not repo.calls("pr", "merge")


def test_a_pull_request_into_another_branch_is_refused(repo: Repo):
    repo.prs(baseRefName="feat/other")
    result = repo.ship()
    assert result.returncode == 1 and "feat/other" in result.stderr
    assert not repo.pushed() and not repo.calls("pr", "merge")


def test_a_draft_is_left_alone(repo: Repo):
    repo.prs(isDraft=True)
    result = repo.ship()
    assert result.returncode == 1 and "draft" in result.stderr
    assert not repo.calls("pr", "merge")


def test_uncommitted_changes_are_refused(repo: Repo):
    (repo.root / "b.txt").write_text("changed\n")
    result = repo.ship()
    assert result.returncode == 1 and "commit" in result.stderr
    assert not repo.pushed()


@pytest.mark.parametrize("switch", [["switch", "-q", "main"], ["switch", "-q", "--detach"]])
def test_main_and_a_detached_head_are_refused(repo: Repo, switch: list[str]):
    repo.git(*switch)
    assert repo.ship().returncode == 1
    assert not repo.calls("pr")


def test_a_branch_without_new_commits_is_refused(repo: Repo):
    repo.git("reset", "-q", "--hard", "origin/main")
    result = repo.ship()
    assert result.returncode == 1 and "nothing" in result.stderr
    assert not repo.pushed()


def test_a_conflict_with_the_latest_main_is_reported_before_pushing(repo: Repo):
    repo.git("switch", "-q", "main")
    repo.commit("feat: other b", "b.txt", "other\n")
    repo.git("push", "-q", "origin", "main")
    repo.git("reset", "-q", "--hard", "HEAD~1")
    repo.git("update-ref", "refs/remotes/origin/main", "HEAD")   # not fetched yet
    repo.git("switch", "-q", "topic")
    result = repo.ship()
    assert result.returncode == 1 and "b.txt" in result.stderr
    assert not repo.pushed()


def test_a_refused_push_stops_everything(repo: Repo):
    hook = repo.root / ".git/hooks/pre-push"
    hook.parent.mkdir(exist_ok=True)
    hook.write_text("#!/bin/sh\necho private information >&2\nexit 1\n")
    hook.chmod(0o755)
    result = repo.ship()
    assert result.returncode == 1 and "private information" in result.stderr
    assert not repo.calls("pr", "create") and not repo.calls("pr", "merge")


def test_a_failed_merge_request_is_reported(repo: Repo):
    (repo.gh / "merge-fails").touch()
    result = repo.ship()
    assert result.returncode == 1 and "gh pr merge" in result.stderr
