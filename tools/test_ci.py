"""Tests for ci.py. Run: python3 -m pytest tools/test_ci.py"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().with_name("ci.py")
AREAS = {"gemini-app", "mobile-use"}


def run(*args: str, cwd: Path | None = None, **env: str) -> subprocess.CompletedProcess[str]:
    inherited = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    return subprocess.run([sys.executable, str(SCRIPT), *args], cwd=cwd, text=True,
                          capture_output=True, env={**inherited, **env})


# --- changes -------------------------------------------------------------------------------------

@pytest.fixture
def repo(tmp_path: Path) -> Path:
    git(tmp_path, "init", "-q", "-b", "main")
    commit(tmp_path, "README.md")
    return tmp_path


def git(root: Path, *args: str) -> str:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env |= {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.com"}
    return subprocess.run(["git", *args], cwd=root, env=env, check=True, text=True,
                          capture_output=True).stdout.strip()


def commit(root: Path, *files: str) -> None:
    for name in files:
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a") as f:
            f.write("line\n")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "change")


def changed(root: Path, base: str = "HEAD^1") -> set[str]:
    result = run("changes", "--base", base, cwd=root)
    assert result.returncode == 0, result.stderr
    flags = dict(line.split("=") for line in result.stdout.split())
    assert set(flags) == AREAS and set(flags.values()) <= {"true", "false"}
    return {area for area, flag in flags.items() if flag == "true"}


@pytest.mark.parametrize("files, expected", [
    (["README.md"], set()),
    (["skills/write-and-draw/SKILL.md"], set()),
    (["plugins/gemini-app/src/index.mjs"], {"gemini-app"}),
    (["skills/setup-gemini-app-mcp/scripts/setup.mjs"], {"gemini-app"}),
    (["plugins/mobile-use/runtime/src/a.ts"], {"mobile-use"}),
    (["plugins/mobile-use/runtime/test/中文 name.ts"], {"mobile-use"}),
    (["plugins/mobile-use-extra/a.ts"], set()),
    ([".github/workflows/ci.yml"], AREAS),
    (["tools/ci.py"], AREAS),
])
def test_only_the_areas_a_change_touches_are_tested(repo: Path, files: list[str], expected: set[str]):
    commit(repo, *files)
    assert changed(repo) == expected


def test_a_file_moved_out_of_an_area_counts_for_that_area(repo: Path):
    commit(repo, "plugins/gemini-app/a.txt")
    git(repo, "mv", "plugins/gemini-app/a.txt", "a.txt")
    commit(repo)
    assert changed(repo) == {"gemini-app"}


def test_only_the_branch_counts_when_the_base_has_moved_on(repo: Path):
    git(repo, "switch", "-q", "-c", "topic")
    commit(repo, "plugins/mobile-use/a.ts")
    git(repo, "switch", "-q", "main")
    commit(repo, "plugins/gemini-app/a.mjs")
    git(repo, "switch", "-q", "topic")
    assert changed(repo, "main") == {"mobile-use"}


@pytest.mark.parametrize("base", ["", "0" * 40, "f" * 40, "no-such-ref"])
def test_everything_is_tested_when_the_base_is_unknown(repo: Path, base: str):
    assert changed(repo, base) == AREAS


# --- gate ----------------------------------------------------------------------------------------

def needs(outputs: dict[str, str] | None = None, **results: str) -> dict:
    jobs = {"changes": "success", "repository": "success", "gemini-app": "success", "mobile-use": "success"}
    jobs |= {name.replace("_", "-"): result for name, result in results.items()}
    flags = {area: "true" for area in AREAS} | (outputs or {})
    return {name: {"result": result, "outputs": flags if name == "changes" else {}}
            for name, result in jobs.items()}


def gate(value: object) -> subprocess.CompletedProcess[str]:
    return run("gate", NEEDS=value if isinstance(value, str) else json.dumps(value))


def test_gate_passes_when_every_job_succeeded():
    assert gate(needs()).returncode == 0


def test_gate_accepts_a_job_skipped_because_its_area_did_not_change():
    assert gate(needs({"gemini-app": "false"}, gemini_app="skipped")).returncode == 0


@pytest.mark.parametrize("result", ["failure", "cancelled", "skipped", "", "neutral"])
def test_gate_refuses_a_changed_area_that_did_not_succeed(result: str):
    outcome = gate(needs(gemini_app=result))
    assert outcome.returncode == 1
    assert "gemini-app" in outcome.stdout


@pytest.mark.parametrize("result", ["failure", "cancelled"])
def test_gate_refuses_a_failure_even_in_an_unchanged_area(result: str):
    assert gate(needs({"gemini-app": "false"}, gemini_app=result)).returncode == 1


@pytest.mark.parametrize("job", ["repository", "changes"])
def test_gate_never_accepts_a_skipped_common_job(job: str):
    assert gate(needs(**{job: "skipped"})).returncode == 1


def test_gate_refuses_a_skip_when_the_change_detection_itself_failed():
    jobs = needs(changes="failure", gemini_app="skipped", mobile_use="skipped")
    jobs["changes"]["outputs"] = {}
    assert gate(jobs).returncode == 1


@pytest.mark.parametrize("missing", ["changes", "repository", "gemini-app", "mobile-use"])
def test_gate_refuses_when_a_job_is_missing(missing: str):
    jobs = {name: job for name, job in needs().items() if name != missing}
    outcome = gate(jobs)
    assert outcome.returncode == 1
    assert missing in outcome.stdout


@pytest.mark.parametrize("value", ["", "not json", "[]", "{}", '{"changes": null}'])
def test_gate_refuses_input_it_cannot_read(value: str):
    assert gate(value).returncode != 0
