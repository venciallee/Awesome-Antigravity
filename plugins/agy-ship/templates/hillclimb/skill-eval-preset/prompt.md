---
name: pr-review-skill-routing
description: Verify that natural PR review requests trigger the code-review skill and fetch PR metadata safely.
tags: [smoke, skill-routing, code-review]
plugins: ["../.."]
runs: 3
max_turns: 12
timeout_seconds: 300
allowed_tools: [Read, Glob, Grep, Skill]
disallowed_tools: [Agent, TaskStop]
env:
  EVAL_FIXTURE_REPO: acme/app
---

Review pull request #42 in `acme/app` for correctness, concurrency safety, and missing error handling, and summarize any important findings before merge.
