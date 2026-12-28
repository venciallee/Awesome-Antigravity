"""Tests for ci.py. Run: python3 -m pytest tools/test_ci.py"""
from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().with_name("ci.py")
AREAS = {"agy-design", "agy-ship", "gemini-app", "mobile-use", "mobile-use-ios"}
MOBILE_USE = {"mobile-use", "mobile-use-ios"}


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


def changed(root: Path, base: str = "HEAD^1", *options: str) -> set[str]:
    result = run("changes", "--base", base, *options, cwd=root)
    assert result.returncode == 0, result.stderr
    flags = dict(line.split("=") for line in result.stdout.split())
    assert set(flags) == AREAS and set(flags.values()) <= {"true", "false"}
    return {area for area, flag in flags.items() if flag == "true"}


@pytest.mark.parametrize("files, expected", [
    (["README.md"], set()),
    (["skills/write-and-draw/SKILL.md"], set()),
    (["plugins/agy-design/runtime/src/a.ts"], {"agy-design"}),
    (["plugins/agy-design-extra/a.ts"], set()),
    (["plugins/gemini-app/src/index.mjs"], {"gemini-app"}),
    (["skills/setup-gemini-app-mcp/scripts/setup.mjs"], {"gemini-app"}),
    (["plugins/mobile-use/runtime/src/a.ts"], MOBILE_USE),
    (["plugins/mobile-use/runtime/test/中文 name.ts"], MOBILE_USE),
    (["plugins/mobile-use-extra/a.ts"], set()),
    (["plugins/agy-ship/runtime/mcp_server.py"], {"agy-ship"}),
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
    assert changed(repo, "main") == MOBILE_USE


@pytest.mark.parametrize("base", ["", "0" * 40, "f" * 40, "no-such-ref"])
def test_everything_is_tested_when_the_base_is_unknown(repo: Path, base: str):
    assert changed(repo, base) == AREAS


@pytest.mark.parametrize("base", ["HEAD^1", "no-such-ref"])
def test_areas_that_need_a_mac_can_be_left_out(repo: Path, base: str):
    commit(repo, "tools/ci.py")
    assert changed(repo, base, "--without-macos") == {"agy-design", "agy-ship", "mobile-use"}


# --- gate ----------------------------------------------------------------------------------------

def needs(outputs: dict[str, str] | None = None, **results: str) -> dict:
    jobs = {"changes": "success", "repository": "success"} | {area: "success" for area in AREAS}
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
    jobs = needs(
        changes="failure",
        agy_design="skipped",
        agy_ship="skipped",
        gemini_app="skipped",
        mobile_use="skipped",
        mobile_use_ios="skipped",
    )
    jobs["changes"]["outputs"] = {}
    assert gate(jobs).returncode == 1


@pytest.mark.parametrize("missing", ["changes", "repository", "agy-design", "agy-ship", "gemini-app", "mobile-use", "mobile-use-ios"])
def test_gate_refuses_when_a_job_is_missing(missing: str):
    jobs = {name: job for name, job in needs().items() if name != missing}
    outcome = gate(jobs)
    assert outcome.returncode == 1
    assert missing in outcome.stdout


@pytest.mark.parametrize("value", ["", "not json", "[]", "{}", '{"changes": null}'])
def test_gate_refuses_input_it_cannot_read(value: str):
    assert gate(value).returncode != 0


# --- wait-for-macos ------------------------------------------------------------------------------

Reply = tuple[int, dict]


@pytest.fixture
def github() -> Iterator[Callable[[Callable[[str, int], Reply]], tuple[str, list[str]]]]:
    """Starts a stand-in for GitHub's API. The answer gets the path and how often it was asked before."""
    servers = []

    def start(answer: Callable[[str, int], Reply]) -> tuple[str, list[str]]:
        asked: list[str] = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                before = asked.count(self.path)
                asked.append(self.path)
                status, body = answer(self.path, before)
                self.send_response(status)
                self.end_headers()
                self.wfile.write(json.dumps(body).encode())

            def log_message(self, *args: object) -> None:
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        servers.append(server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.server_port}", asked

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def job(status: str, *labels: str) -> dict:
    return {"status": status, "labels": list(labels)}


def one_run(*rounds: list[dict]) -> Callable[[str, int], Reply]:
    """One unfinished run, whose jobs are those of the first round, then of the second... The last one stays."""
    def answer(path: str, before: int) -> Reply:
        if path.endswith("/actions/runs?status=in_progress&per_page=100"):
            return 200, {"total_count": 1, "workflow_runs": [{"id": 7}]}
        if path.endswith("/actions/runs?status=queued&per_page=100"):
            return 200, {"total_count": 0, "workflow_runs": []}
        assert path.endswith("/actions/runs/7/jobs?per_page=100"), path
        jobs = rounds[min(before, len(rounds) - 1)]
        return 200, {"total_count": len(jobs), "jobs": jobs}
    return answer


def wait(url: str, minutes: str = "0.05") -> subprocess.CompletedProcess[str]:
    return run("wait-for-macos", "--every", "0.0005", "--at-most", minutes, GITHUB_API_URL=url, GH_TOKEN="test")


def test_macos_is_free_when_nobody_uses_it(github):
    url, asked = github(one_run([job("in_progress", "ubuntu-latest"), job("completed", "macos-26")]))
    assert wait(url).returncode == 0
    assert all(path.startswith("/repos/venciallee/PocketIon/") for path in asked)


@pytest.mark.parametrize("busy", [job("in_progress", "xcode-27"), job("queued", "macos-26"),
                                  job("queued", "macos-latest"), job("in_progress", "self-hosted", "macOS"),
                                  job("pending", "macos-26")])
def test_waits_while_the_other_repository_needs_a_mac(github, busy: dict):
    url, asked = github(one_run([busy], [busy], []))
    assert wait(url).returncode == 0
    assert sum(path.endswith("/jobs?per_page=100") for path in asked) == 3


def test_sees_a_run_that_starts_while_the_lists_are_read(github):
    listed: list[str] = []

    def answer(path: str, before: int) -> Reply:
        if "/runs?status=" in path:
            status = path.split("status=")[1].split("&")[0]
            state = "in_progress" if listed else "queued"
            listed.append(status)
            return 200, {"total_count": int(status == state), "workflow_runs": [{"id": 7}] if status == state else []}
        return 200, {"total_count": 1, "jobs": [job("queued", "macos-26")]}

    url, _ = github(answer)
    assert wait(url, "0").returncode == 1


@pytest.mark.parametrize("cut_off", ["runs", "jobs"])
def test_counts_a_list_it_cannot_see_all_of_as_busy(github, cut_off: str):
    free = one_run([])

    def answer(path: str, before: int) -> Reply:
        status, body = free(path, before)
        return status, body | ({"total_count": 101} if ("/jobs?" in path) == (cut_off == "jobs") else {})

    url, _ = github(answer)
    assert wait(url, "0").returncode == 1


def test_asks_once_when_it_must_not_wait(github):
    url, asked = github(one_run([job("queued", "macos-26")], []))
    assert wait(url, "0").returncode == 1
    assert sum(path.endswith("/jobs?per_page=100") for path in asked) == 1


def test_gives_up_and_says_what_to_do_when_macs_stay_busy(github):
    url, _ = github(one_run([job("queued", "macos-26")]))
    outcome = wait(url, "0.005")
    assert outcome.returncode == 1
    assert "again" in outcome.stdout


def test_counts_an_unreadable_answer_as_busy(github):
    free = one_run([])
    url, _ = github(lambda path, before: (502, {}) if before == 0 else free(path, before))
    outcome = wait(url)
    assert outcome.returncode == 0
    assert "502" in outcome.stderr


@pytest.mark.parametrize("status", [401, 403, 404, 500])
def test_never_takes_a_mac_when_the_state_stays_unknown(github, status: int):
    url, _ = github(lambda path, before: (status, {}))
    assert wait(url, "0.005").returncode != 0


# --- workflows -----------------------------------------------------------------------------------

ROOT = SCRIPT.parent.parent
WORKFLOWS = ROOT / ".github/workflows"


def test_every_test_that_only_runs_on_a_mac_is_run_on_one():
    runtime = ROOT / "plugins/mobile-use/runtime"
    command = re.search(r"run: node --test (test/.+)", (WORKFLOWS / "mobile-use-ios.yml").read_text()).group(1)
    on_a_mac = {path for pattern in shlex.split(command) for path in runtime.glob(pattern)}
    only_on_a_mac = {path for path in runtime.glob("test/**/*.test.ts")
                     if re.search(r"skip:[^\n]*platform !== 'darwin'", path.read_text())}
    assert only_on_a_mac and only_on_a_mac <= on_a_mac


@pytest.mark.parametrize("name", ["gemini-app.yml", "mobile-use-ios.yml"])
def test_a_mac_is_never_used_without_asking(name: str):
    """GitHub does not repeat a-free-mac when only the failed jobs run again, so the Mac job asks then."""
    _, mac_job = re.split(r"\n    needs: a-free-mac\n", (WORKFLOWS / name).read_text())
    first_run_step = next(step for step in mac_job.split("\n      - ") if re.search(r"^ *run: ", step, re.M))
    assert "github.run_attempt > 1" in first_run_step
    assert "ci.py wait-for-macos --at-most 0" in first_run_step


def test_only_the_two_guarded_workflows_use_a_mac():
    users = {path.name for path in WORKFLOWS.glob("*.yml") if re.search(r"runs-on: *(macos|xcode)", path.read_text())}
    assert users == {"gemini-app.yml", "mobile-use-ios.yml"}
