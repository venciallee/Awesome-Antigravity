---
name: code-review
description: Multi-angle, Model x Effort routed code review with deterministic 2/3 adversarial verification panel, multi-stack Angle D pitfalls (Go, Android/Kotlin, iOS/Swift, Rust, TypeScript, Harness/Agent), --fix, --comment (GitHub/GitLab/Stacked PRs), and automatic chaining to /verify.
---

# Code Review (`agy-ship`)

Review the current diff, or a PR number / branch / file path target, for correctness bugs, security issues, and high-signal cleanups using Model × Effort routing and deterministic code-computed verification.

## Usage & Flags

```text
/code-review [low|medium|high|xhigh|max] [--fix] [--comment] [--max-findings <n>|all|default] [<pr#>|<branch>|<path>]
```

- **Default effort**: `high` (or the last effort chosen in this session).
- **`--fix`**: Apply verified fixes directly to the working tree after reporting; skip findings that alter intended behavior, require sweeping out-of-diff refactors, or prove false positive, and state each skip reason in one line.
- **`--comment`**: Post findings to a GitHub PR (single or stacked) or GitLab MR.
- **`--max-findings <n>|all|default`**: Override default output cap (clamped to `32` when structured findings reporting is active).

---

## Step 0 — Route, Budget & Gather the Diff

1. **Compute routing & budget** via MCP tool `agy_cr_route_and_budget` (passing `model`, `effort`, `diff_lines`, `files_count`, `requested_max_findings`):
   - Resolves the Model × Effort cell (`low`, `low-sonnet5`, `medium`, `high`, `xhigh`, `max`, `o48-low-v1`, `o48-med-v1`, `o48-high-v1`, `o48-xhigh-v1`, `o5-bmin`).
   - Computes dynamic finder subagent budget `max(2, min(8, ceil(diff_lines / 150)))` when `finder_budget_hint` is active.
   - Checks diff-size guardrails (default cloud limit: `500` files / `8,000` lines).

2. **Phase 0 — Gather the diff**:
   Run `git diff @{upstream}...HEAD` (or `git diff main...HEAD` / `git diff HEAD~1` if there is no upstream) to get the unified diff under review. If there are uncommitted changes, or the range diff is empty, also run `git diff HEAD` and include working-tree changes in scope — the review often runs before the commit. If a PR number, branch name, or file path was passed as an argument, review that target instead. Treat this diff as the review scope.

   - Always run read-only git safely: `git -c core.hooksPath=/dev/null -c core.fsmonitor= -c core.askPass= diff --no-ext-diff --no-textconv ...`.
   - Load any governing `REVIEW.md` (repo root + ancestor directories of changed files). Findings with category `security` or `review-md` MUST always be surfaced regardless of severity.

---

## Cell Execution Modes

### Mode A — Fast Single Pass (`low` / `low-sonnet5` / `o48-low-v1`)
- Read the unified diff in one turn (for `low` / `low-sonnet5`, skip test/fixture hunks `test/`, `spec/`, `__tests__/`, `*_test.*`, `*.test.*`, `fixtures/`, `testdata/`). No subagents, no full-file reads.
- Flag runtime-correctness bugs visible from the hunk alone: inverted/wrong condition, off-by-one, null/undefined deref where adjacent lines show the value can be absent, removed guard, falsy-zero check, missing `await`, wrong-variable copy-paste, error swallowed in a catch that should propagate, plus obvious helper duplication and dead code. Do **not** flag style, naming, perf, or missing tests.
- Cap: `low` `<= 4`, `o48-low-v1` `<= 8` (target `>= min(files_changed, 4)`), `low-sonnet5` target `>= min(files_changed, 4)` (re-scan largest file and removed blocks if fewer).

### Mode B — Senior-Engineer Minimal Pass (`o5-bmin`)
- Review the diff as a careful senior engineer would: read every hunk, open surrounding files for context as needed (`read_file`, grep, `git log/blame/show`), and hunt for real correctness issues — wrong/inverted conditions, off-by-one, null/undefined dereference, missing `await`, dropped error handling, removed guards/validations, broken callers, races.
- Prefer real failure modes over style; every finding needs a concrete scenario in which the code misbehaves.
- Submit at most `15` findings (or `--max-findings` clamped at `32`), ranked most-severe first, and restate one line each (`file:line — summary`) in the final reply.

### Mode C — Multi-Angle Fan-Out + Adversarial Verification (`medium` / `high` / `xhigh` / `max`)

For full multi-agent fan-out and sanitized shadow-clone adversarial verification, invoke `run_workflow(ScriptPath="<plugin_root>/workflows/cr_workflow.py", Args={"mode": "code-review", ...})`. If `run_workflow` or subagents are unavailable, work through every angle sequentially in this context and state clearly in the summary that a single-pass review ran without fan-out.

#### Phase 1 — Find Candidates (8 angles at `medium`/`high` up to 6 each; 10 angles at `xhigh`/`max` up to 8 each)

**Correctness Angles (A–C at `medium`/`high`; A–E at `xhigh`/`max`)**:
- **Angle A — line-by-line diff scan**: Read every hunk line by line, then read the enclosing function for each hunk (bugs in unchanged lines of a touched function are in scope). Check inverted/wrong conditions, off-by-one, null/undefined deref, missing `await`, falsy-zero, wrong-variable copy-paste, swallowed errors, unescaped regex metachars.
- **Angle B — removed-behavior auditor**: For every line deleted or replaced, name the invariant or behavior it enforced and search the new code for where it is re-established. Flag removed guards, dropped error paths, narrowed validations, deleted real-case tests.
- **Angle C — cross-file tracer**: Grep callers of every changed function; verify no broken call sites (new preconditions, changed return shape, new exceptions, timing/ordering). Check callees for unsafe parallel changes.
- **Angle D — multi-stack language-pitfall specialist**: Scan for classic pitfalls matching the changed stack:
  - **Go**: nil-map writes, goroutine/channel leaks, `defer` in loops, slice aliasing, typed-nil interfaces, unchecked errors, mutex copies, loop-var capture.
  - **Android / Kotlin**: `GlobalScope` leaks, swallowing `CancellationException`, main-thread I/O, Compose state mutation during composition / missing `remember`/`LaunchedEffect` keys, Fragment view-binding leaks, missing R8/ProGuard `@Keep`.
  - **iOS / Swift**: escaping closure / Combine `[weak self]` retain cycles, off-`@MainActor` UI mutation, `Task.detached` dropping cancellation, `!`/`try!`/`as!` on external data, `Sendable` / CoreData cross-context races.
  - **Rust**: undocumented/unsound `unsafe`, `.unwrap()`/`.expect()` panics on untrusted input, `std::sync::MutexGuard` held across `.await`, blocking calls on async executor, release integer overflow, panic in `Drop`.
  - **TypeScript / React**: falsy-zero `||` vs `??`, `==` coercion, missing `await`, unsafe `as`/`any` casts, prototype pollution, React `useEffect` stale closures & missing cleanup, closure memory leaks.
  - **Harness / Agent / Persistent & Dual-Agent**: missing `fence()` sanitization, fail-open hooks used as security gates, missing worktree/shadow-clone isolation, TOCTOU missing `expectedHeadOid`, noisy/non-blind observer, unbounded wake loops, unverified eval harness edits.
- **Angle E — wrapper/proxy correctness**: For wrappers/caches/proxies/decorators/adapters, check every method routes to the wrapped `delegate` rather than re-entering a registry/session/global, and forwards all methods callers use.

**Cleanup, Altitude & Conventions Angles**:
- **Reuse**: Grep shared/utility modules and adjacent files for re-implemented helpers; name the existing helper.
- **Simplification**: Flag unnecessary complexity added by the diff (redundant/derivable state, near-duplicate copy-paste, deep nesting, dead code); name the simpler form.
- **Efficiency**: Flag wasted work (redundant computation, repeated I/O, sequential independent ops, startup/hot-path blocking, and long-lived closure-built objects retaining large scopes); name the cheaper alternative.
- **Altitude**: Check that each change fixes the root cause at the right depth rather than layering special cases on shared infrastructure.
- **Conventions (`REVIEW.md` / `CLAUDE.md` / `AGENTS.md`)**: Read governing policy files in repo root and ancestor directories of changed files. Only flag clear violations where you quote the exact rule and exact offending line.

> **Priority rule**: Cleanup, altitude, and conventions findings use the same `file`/`line`/`summary` shape with concrete cost in `failure_scenario`. **Correctness and security bugs always outrank cleanup/altitude/conventions findings when an output cap forces a cut.**

#### Phase 2 — Verify
- **Standard 1-vote (`medium` / `xhigh` / `max`)**: Dedup candidates pointing to the same line/mechanism. Run one independent verifier per candidate returning `CONFIRMED` (inputs/state + quoted line), `PLAUSIBLE` (real mechanism, uncertain trigger), or `REFUTED` (factually wrong or guarded elsewhere with quoted line). Keep `CONFIRMED` and `PLAUSIBLE`.
- **Recall-biased 1-vote (`high`)**: **`PLAUSIBLE` by default** for realistic runtime states (races, nil on rare reachable paths, falsy-zero, unguarded boundaries, retry storms, unanchored regex). `REFUTED` ONLY when constructible from code (factually wrong, provably impossible, already guarded in diff, or pure style).
- **High-assurance / Security 2/3 Adversarial Panel**: Dispatch independent `cr-verifier` agents across orthogonal lenses (`REACHABILITY`, `IMPACT`, `DEFENSES`) against a sanitized `/tmp` shadow clone and compute the verdict deterministically via MCP `agy_cr_verify_panel` (`verdict_of` 4-YES override + `settled_by` 2/3 early-stopping + `floored_severity` median downgrade).

#### Phase 3 — Sweep for Gaps (`xhigh` / `max`)
- Run one fresh finder given the verified list to hunt **only** for missed defects: moved/extracted code that dropped a guard or anchor; second-tier footguns (mutable defaults, non-deterministic hashing, lock-scope shrink, side-effecting predicates); setup/teardown asymmetry in tests; flipped config defaults. Surface up to `8` additional candidates; return empty if none — never pad.

---

## Posting Findings (`--comment`)

- **GitHub Single PR**: Call MCP `agy_cr_buffer_inline_comment` (with `confirmed: true` ONLY for final verified findings; include a GitHub `suggestion` block ONLY when committing it fixes the issue completely in `< 6` lines). If unavailable, fall back to `gh api repos/{owner}/{repo}/pulls/{pr}/comments`.
- **GitHub Stacked PRs**: Resolve each layer's unique open PR via `gh api 'repos/{owner}/{repo}/commits/<commit>/pulls'`. Skip long-lived/protected release branches (`develop`, `release/*`, checked via `branches-where-head`). Open each comment with plain-text severity (`"Important:"`, `"Pre-existing (not from this change, not blocking):"`, or `"Nit (optional):"`), never emojis or branch names.
- **GitLab MR**: Post one consolidated MR note via `glab mr note [iid] [-R repo] -m "<body>"` (use `glab api projects/:id/merge_requests/:iid/discussions` only when inline threads are explicitly requested).

---

## After the Review

After findings are reported (and applied when `--fix` was passed): if `/verify` has not yet run in this session and the diff has a runtime surface (not docs-only, types-only, or tests-only), invoke `/verify` now — this review checks that the diff reads right; `/verify` checks that it runs right.
