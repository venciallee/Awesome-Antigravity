"""Tests for check-readme.py. Run: python3 -m pytest tools/test_check_readme.py"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().with_name("check-readme.py")
CODE = "plugins/demo/src/app.js"
TOPIC = "refs/heads/topic"
ZERO = "0" * 40


class Repo:
    """A throwaway repository with one commit on main and `topic` checked out."""

    def __init__(self, root: Path) -> None:
        self.root = root
        # GIT_DIR and friends are set when a git hook runs the tests; they must not leak in.
        inherited = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env = {**inherited, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.com",
                    "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.com"}
        self.git("init", "-q", "-b", "main")
        self.commit("chore: start", "README.md", CODE)
        self.git("switch", "-q", "-c", "topic")

    def git(self, *args: str) -> str:
        return subprocess.run(["git", *args], cwd=self.root, env=self.env, check=True,
                              capture_output=True, text=True).stdout.strip()

    def commit(self, message: str, *files: str) -> str:
        for name in files:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a") as f:
                f.write(message + "\n")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def check(self, *args: str, stdin: str = "") -> str:
        done = subprocess.run([sys.executable, str(SCRIPT), *args], cwd=self.root, env=self.env,
                              input=stdin, capture_output=True, text=True, check=False)
        assert done.returncode == 0, done.stderr
        return done.stderr


@pytest.fixture
def repo(tmp_path: Path) -> Repo:
    return Repo(tmp_path)


def test_feature_reminds(repo: Repo) -> None:
    repo.commit("feat(demo): add a tool", CODE)
    assert "feat(demo): add a tool  (new feature)" in repo.check()


def test_breaking_change_reminds(repo: Repo) -> None:
    repo.commit("fix(demo)!: rename a setting", CODE)
    repo.commit("fix(demo): drop a flag\n\nBREAKING CHANGE: the flag is gone", CODE)
    assert repo.check().count("(breaking change)") == 2


@pytest.mark.parametrize("name", ["plugins/demo/README.md", "plugins/demo/plugin.json",
                                  "skills/demo/SKILL.md", "plugins/demo/skills/demo/SKILL.md"])
def test_user_docs_remind_whatever_the_type(repo: Repo, name: str) -> None:
    repo.commit("fix: wording", name)
    assert f"(changes {name})" in repo.check()


def test_internal_changes_are_quiet(repo: Repo) -> None:
    repo.commit("fix(demo): stop a crash", CODE)
    repo.commit("feat(ci): add a job", ".github/workflows/x.yml")
    repo.commit("test: cover it", "plugins/demo/test/README.md")
    assert repo.check() == ""


def test_readme_in_the_same_or_a_later_commit_settles(repo: Repo) -> None:
    repo.commit("feat: one", CODE, "README.md")
    assert repo.check() == ""
    repo.commit("feat: two", CODE)
    repo.commit("docs: describe two", "README.md")
    assert repo.check() == ""


def test_a_guide_settles_but_other_docs_do_not(repo: Repo) -> None:
    repo.commit("feat: one", CODE)
    repo.commit("docs: notes", "docs/other/README.md")
    assert "feat: one" in repo.check()
    repo.commit("docs: describe one", "docs/guides/demo.md")
    assert repo.check() == ""


def test_a_feature_after_the_readme_update_reminds_again(repo: Repo) -> None:
    repo.commit("feat: one", CODE, "README.md")
    repo.commit("feat: two", CODE)
    out = repo.check()
    assert "feat: two" in out
    assert "feat: one" not in out


def test_not_needed_must_give_a_reason(repo: Repo) -> None:
    repo.commit("feat: one\n\nREADME: not needed", CODE)
    assert "feat: one" in repo.check()
    repo.commit("feat: two\n\nREADME: not needed, only maintainers see it", CODE)
    assert repo.check() == ""


def test_not_needed_reason_may_not_come_from_the_next_line(repo: Repo) -> None:
    repo.commit("feat: one\n\nREADME: not needed\nCo-Authored-By: Someone <a@example.com>", CODE)
    assert "feat: one" in repo.check()


def test_not_needed_accepts_a_chinese_reason(repo: Repo) -> None:
    repo.commit("feat: one\n\nREADME: not needed，只影响维护者", CODE)
    assert repo.check() == ""


def test_commits_already_on_main_are_ignored(repo: Repo) -> None:
    repo.git("switch", "-q", "main")
    repo.commit("feat: old", CODE)
    repo.git("switch", "-q", "-c", "next")
    assert repo.check() == ""


def test_pre_push_checks_the_pushed_branch_not_head(repo: Repo) -> None:
    sha = repo.commit("feat: pushed", CODE)
    repo.git("switch", "-q", "main")
    assert "feat: pushed" in repo.check("--pre-push", stdin=f"{TOPIC} {sha} {TOPIC} {ZERO}\n")


@pytest.mark.parametrize("line", ["(delete) {zero} refs/heads/topic {sha}\n",
                                  "refs/tags/v1 {sha} refs/tags/v1 {zero}\n", "\n"])
def test_pre_push_ignores_deletions_tags_and_empty_input(repo: Repo, line: str) -> None:
    sha = repo.commit("feat: pushed", CODE)
    assert repo.check("--pre-push", stdin=line.format(sha=sha, zero=ZERO)) == ""
