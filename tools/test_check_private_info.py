"""Tests for check-private-info.py --pre-push. Run: python3 -m pytest tools/test_check_private_info.py"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "tools" / "check-private-info.py"
TOPIC = "refs/heads/topic"
ZERO = "0" * 40
SAFE = "test@users.noreply.github.com"
PERSONAL = "someone@example.com"   # the check wants a noreply address for every commit


class Repo:
    """A clone whose remote has main, and topic with one commit of its own."""

    def __init__(self, tmp: Path) -> None:
        self.tmp = tmp
        self.root = tmp / "work"
        # GIT_DIR and friends are set when a git hook runs the tests; they must not leak in.
        inherited = {k: v for k, v in os.environ.items()
                     if not k.startswith("GIT_") and k != "PRIVATE_TERMS_FILE"}
        self.env = {**inherited, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        self.root.mkdir()
        self.git("init", "-q", "-b", "main")
        self.add_remote("origin")
        self.commit("chore: start")
        self.git("push", "-q", "origin", "main")
        self.git("switch", "-q", "-c", "topic")
        self.commit("feat: topic")
        self.git("push", "-q", "origin", "topic")

    def add_remote(self, name: str) -> None:
        url = self.tmp / f"{name}.git"
        self.git("init", "-q", "--bare", str(url))
        self.git("remote", "add", name, str(url))

    def git(self, *args: str, email: str = SAFE) -> str:
        who = {f"GIT_{role}_{key}": value for role in ("AUTHOR", "COMMITTER")
               for key, value in (("NAME", "Test"), ("EMAIL", email))}
        return subprocess.run(["git", *args], cwd=self.root, env={**self.env, **who}, check=True,
                              capture_output=True, text=True).stdout.strip()

    def commit(self, message: str, email: str = SAFE) -> str:
        """Commit one new file, and return the short ID that the check prints."""
        (self.root / f"{message.split()[-1]}.txt").write_text(message + "\n")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message, email=email)
        return self.git("rev-parse", "--short", "HEAD")

    def commit_on_main(self, email: str, publish_to: str | None) -> str:
        self.git("switch", "-q", "main")
        sha = self.commit("fix: main", email)
        if publish_to:
            self.git("push", "-q", publish_to, "main")
        self.git("switch", "-q", "topic")
        return sha

    def merge_main(self) -> None:
        self.git("merge", "-q", "--no-ff", "-m", "Merge main", "main")

    def check(self, *, new_branch: bool = False) -> tuple[int, str]:
        """Run the check on a push of topic to origin."""
        old = ZERO if new_branch else self.git("rev-parse", "origin/topic")
        done = subprocess.run([sys.executable, str(SCRIPT), "--pre-push", "origin"], cwd=self.root,
                              env=self.env, input=f"{TOPIC} {self.git('rev-parse', 'HEAD')} {TOPIC} {old}\n",
                              capture_output=True, text=True, check=False)
        return done.returncode, done.stdout + done.stderr


@pytest.fixture
def repo(tmp_path: Path) -> Repo:
    return Repo(tmp_path)


def test_merging_published_commits_does_not_block_an_update(repo: Repo) -> None:
    repo.commit_on_main(PERSONAL, publish_to="origin")
    repo.merge_main()
    assert repo.check()[0] == 0


@pytest.mark.parametrize("new_branch", [False, True])
def test_own_commit_is_checked(repo: Repo, new_branch: bool) -> None:
    published = repo.commit_on_main(PERSONAL, publish_to="origin")
    repo.merge_main()
    own = repo.commit("fix: own", PERSONAL)
    code, out = repo.check(new_branch=new_branch)
    assert code == 1
    assert own in out
    assert published not in out


@pytest.mark.parametrize("new_branch", [False, True])
def test_merged_commit_that_is_not_published_is_checked(repo: Repo, new_branch: bool) -> None:
    sha = repo.commit_on_main(PERSONAL, publish_to=None)
    repo.merge_main()
    code, out = repo.check(new_branch=new_branch)
    assert code == 1
    assert sha in out


def test_update_checks_a_commit_that_only_another_remote_has(repo: Repo) -> None:
    repo.add_remote("private")
    sha = repo.commit_on_main(PERSONAL, publish_to="private")
    repo.merge_main()
    code, out = repo.check()
    assert code == 1
    assert sha in out


def test_the_hook_checks_against_the_remote_it_pushes_to(repo: Repo) -> None:
    repo.add_remote("private")
    repo.commit_on_main(PERSONAL, publish_to="private")
    repo.merge_main()
    (repo.root / "tools").mkdir()
    for name in ("check-private-info.py", "check-readme.py"):
        shutil.copy(ROOT / "tools" / name, repo.root / "tools" / name)
    repo.git("config", "core.hooksPath", str(ROOT / ".githooks"))
    with pytest.raises(subprocess.CalledProcessError) as refused:
        repo.git("push", "-q", "origin", "topic")
    assert "not a noreply address" in refused.value.stderr
    repo.git("push", "-q", "private", "topic")
