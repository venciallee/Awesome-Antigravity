#!/usr/bin/env python3
"""Decides what CI has to test, and whether a change may be merged.

  python3 tools/ci.py changes --base REV   # one line per area: gemini-app=true|false ...
  NEEDS='{...}' python3 tools/ci.py gate   # NEEDS is toJSON(needs) in .github/workflows/ci.yml

`gate` is behind `ci-ok`, the only check that `main` requires. Every job must have succeeded. A job
may be skipped only when `changes` found nothing to test in its area. Anything unclear is refused.

When you add a plugin: add its folder to AREAS, and a job with the same name to ci.yml.
Exit status: 0 yes, 1 no, 2 it could not run.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

# Area (also the job's name in ci.yml) -> folders whose changes it tests.
AREAS = {
    "gemini-app": ("plugins/gemini-app/", "skills/setup-gemini-app-mcp/"),
    "mobile-use": ("plugins/mobile-use/",),
}
# A change here can affect how any area is tested.
AFFECTS_ALL = (".github/", "tools/ci.py")
COMMON_JOBS = ("changes", "repository")


def changed_files(base: str) -> list[str] | None:
    """Files that differ between base and HEAD, or None when that cannot be told."""
    if not base:
        return None
    diff = subprocess.run(["git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"],
                          capture_output=True, text=True)
    if diff.returncode != 0:
        print(f"ci: cannot compare with {base!r}, so everything is tested", file=sys.stderr)
        return None
    return [name for name in diff.stdout.split("\0") if name]


def touched_areas(files: list[str] | None) -> dict[str, bool]:
    if files is None or any(name.startswith(AFFECTS_ALL) for name in files):
        return {area: True for area in AREAS}
    return {area: any(name.startswith(folders) for name in files) for area, folders in AREAS.items()}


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
    commands.add_parser("changes").add_argument("--base", required=True)
    commands.add_parser("gate")
    args = parser.parse_args()

    if args.command == "changes":
        for area, touched in touched_areas(changed_files(args.base)).items():
            print(f"{area}={'true' if touched else 'false'}")
        return 0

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
