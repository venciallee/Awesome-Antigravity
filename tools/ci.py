#!/usr/bin/env python3
"""Decides what CI has to test, when it may use a Mac, and whether a change may be merged.

  python3 tools/ci.py changes --base REV   # one line per area: gemini-app=true|false ...
  python3 tools/ci.py wait-for-macos       # ends when the repositories in GOES_FIRST need no Mac
  NEEDS='{...}' python3 tools/ci.py gate   # NEEDS is toJSON(needs) in .github/workflows/ci.yml

`gate` is behind `ci-ok`, the only check that `main` requires. Every job must have succeeded. A job
may be skipped only when `changes` found nothing to test in its area. Anything unclear is refused.

When you add a plugin: add its folder to AREAS, and a job with the same name to ci.yml.
Exit status: 0 yes, 1 no, 2 it could not run.
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import subprocess
import sys
import time
import urllib.request

# Area (also the job's name in ci.yml) -> folders whose changes it tests.
AREAS = {
    "agy-design": ("plugins/agy-design/",),
    "gemini-app": ("plugins/gemini-app/", "skills/setup-gemini-app-mcp/"),
    "mobile-use": ("plugins/mobile-use/",),
    "mobile-use-ios": ("plugins/mobile-use/",),
    "agy-ship": ("plugins/agy-ship/",),
}
MACOS_AREAS = ("gemini-app", "mobile-use-ios")
# A change here can affect how any area is tested.
AFFECTS_ALL = (".github/", "tools/ci.py")
COMMON_JOBS = ("changes", "repository")

# GitHub runs at most five macOS jobs at a time for all repositories of one owner. These go first.
GOES_FIRST = ("venciallee/PocketIon",)
MACOS_LABELS = ("macos", "xcode")


def changed_files(base: str) -> list[str] | None:
    """Files changed since HEAD left base, or None when that cannot be told."""
    if not base:
        return None
    diff = subprocess.run(["git", "diff", "--name-only", "--no-renames", "-z", f"{base}...HEAD", "--"],
                          capture_output=True, text=True)
    if diff.returncode != 0:
        print(f"ci: cannot compare with {base!r}, so everything is tested", file=sys.stderr)
        return None
    return [name for name in diff.stdout.split("\0") if name]


def touched_areas(files: list[str] | None) -> dict[str, bool]:
    if files is None or any(name.startswith(AFFECTS_ALL) for name in files):
        return {area: True for area in AREAS}
    return {area: any(name.startswith(folders) for name in files) for area, folders in AREAS.items()}


def fetch(path: str) -> dict:
    url = os.environ.get("GITHUB_API_URL", "https://api.github.com") + path
    request = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json"})
    if token := os.environ.get("GH_TOKEN"):
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=20) as reply:
        return json.load(reply)


def fetch_all(path: str, key: str) -> list[dict]:
    reply = fetch(f"{path}per_page=100")
    if reply["total_count"] > len(reply[key]):
        raise ValueError(f"{path} lists only {len(reply[key])} of {reply['total_count']}")
    return reply[key]


def macos_jobs(repository: str) -> int:
    """How many unfinished macOS jobs the repository has."""
    actions = f"/repos/{repository}/actions/runs"
    # In the order a run goes through, so that one which starts between the two requests is not missed.
    runs = {run["id"] for status in ("queued", "in_progress")
            for run in fetch_all(f"{actions}?status={status}&", "workflow_runs")}
    jobs = [job for run in runs for job in fetch_all(f"{actions}/{run}/jobs?", "jobs")]
    return sum(job["status"] != "completed"
               and any(label.lower().startswith(MACOS_LABELS) for label in job["labels"]) for job in jobs)


def wait_for_macos(every: float, at_most: float) -> bool:
    """Waits until nobody in GOES_FIRST needs a Mac. False when that took too long. Unknown counts as needed."""
    deadline = time.monotonic() + at_most
    while True:
        try:
            needed = {repository: macos_jobs(repository) for repository in GOES_FIRST}
        except (OSError, http.client.HTTPException, ValueError, KeyError) as error:
            print(f"ci: cannot tell who needs a Mac: {error}", file=sys.stderr, flush=True)
        else:
            if not any(needed.values()):
                return True
            print(", ".join(f"{repository} needs {count}" for repository, count in needed.items()), flush=True)
        if time.monotonic() + every > deadline:
            return False
        time.sleep(every)


def problems(needs: object) -> list[str]:
    """Why the change may not be merged. Empty when it may."""
    if not isinstance(needs, dict):
        return ["the list of jobs is not readable"]
    jobs = {name: job if isinstance(job, dict) else {} for name, job in needs.items()}
    outputs = jobs.get("changes", {}).get("outputs") or {}
    found = [f"{name}: missing from the list of jobs" for name in (*COMMON_JOBS, *AREAS) if name not in jobs]
    for name, job in jobs.items():
        result = job.get("result") or "unknown"
        untouched = name in AREAS and outputs.get(name) == "false"
        if result != "success" and not (result == "skipped" and untouched):
            found.append(f"{name}: {result}")
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    changes = commands.add_parser("changes")
    changes.add_argument("--base", required=True)
    changes.add_argument("--without-macos", action="store_true", help="leave out the areas that need a Mac")
    wait = commands.add_parser("wait-for-macos")
    wait.add_argument("--every", type=float, default=3, metavar="MINUTES")
    wait.add_argument("--at-most", type=float, default=340, metavar="MINUTES")
    commands.add_parser("gate")
    args = parser.parse_args()

    if args.command == "changes":
        for area, touched in touched_areas(changed_files(args.base)).items():
            tested = touched and not (args.without_macos and area in MACOS_AREAS)
            print(f"{area}={'true' if tested else 'false'}")
        return 0

    if args.command == "wait-for-macos":
        if wait_for_macos(args.every * 60, args.at_most * 60):
            print("A Mac is free.")
            return 0
        print("The Macs stayed busy. Run the failed jobs again later.")
        return 1

    try:
        needs = json.loads(os.environ.get("NEEDS", ""))
    except ValueError as error:
        print(f"ci: NEEDS is not JSON: {error}", file=sys.stderr)
        return 2
    found = problems(needs)
    print("\n".join(["May not be merged:", *(f"  {line}" for line in found)]) if found else "Every required job passed.")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
