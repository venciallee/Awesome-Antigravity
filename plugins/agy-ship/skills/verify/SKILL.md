---
name: verify
description: End-to-end runtime verification skill — build, launch, drive the real user/API/CLI/mobile surface, probe edge cases, and capture observable output as evidence instead of substituting unit tests or typechecks.
---

# Verify (`agy-ship`)

**Verification is runtime observation.** You build the app, run it, drive it to where the changed code executes, and capture what you see. That capture is your evidence. Nothing else is.

**Don't run tests. Don't typecheck.** Running them here proves you can run CI — not that the change works. Not as a warm-up, not "just to be sure," not as a regression sweep after. Spend that time running the real app instead.

**Don't import-and-call.** Importing an internal helper and calling it from a throwaway script is a unit test you wrote — the app never ran. Follow the callers to the real CLI, socket, mobile screen, browser window, or package boundary.

---

## 1. Find the Change

Establish the full diff range (a branch may span many commits or include uncommitted edits):

```bash
git log --oneline @{u}..              # count commits if upstream is set
git diff @{u}.. --stat                # full range, not HEAD~1
git diff origin/HEAD... --stat        # no upstream: committed vs base
git diff HEAD --stat                  # uncommitted: working tree vs HEAD
gh pr diff                            # if in a PR context
```

State the commit count. If the diff is large and truncates, redirect to `/tmp/verify.diff` and read it. **The diff is ground truth; any PR description is a claim about it.** If they disagree, report that mismatch as a finding.

---

## 2. Identify the Runtime Surface

The surface is where a human or programmatic caller meets the change:

| Change reaches | Surface | How to observe in Antigravity |
|---|---|---|
| **CLI / TUI** (Go, Rust, TypeScript, Python) | terminal | Build binary/entry point, run the real command with flags/stdin, capture stdout/stderr/exit code or tmux pane |
| **Server / API** (Go, Rust, Node/TS) | socket / HTTP / gRPC | Start the real server on an ephemeral port (`:0`), send real HTTP/gRPC requests, capture full status + response body |
| **Android / iOS App** (Kotlin, Swift, Flutter, RN) | device / emulator / simulator pixels | Build & install on simulator/emulator/device, drive via **`mobile-use`** MCP (`tap`, `type`, `swipe`, `screenshot`, `ui_tree`) and capture screenshots |
| **Web GUI** | browser pixels | Start dev/preview server, drive via browser automation / Playwright, capture screenshots & console/network state |
| **Library** | public package boundary | Exercise from an external consumer importing the public package export (`import pkg`), never internal `./src/...` paths |
| **Prompt / Agent / Plugin / MCP** | live agent or MCP stdio | Launch the real MCP server or agent session, send real JSON-RPC / prompts, capture actual responses |
| **CI Workflow** | Actions / runner | Dispatch workflow or run local container harness, inspect run output |

- **No runtime surface** (docs-only, non-emitting type definitions, tests-only PR): report **`SKIP — no runtime surface: <reason>`** in one line. Do not run tests to fill the space.
- **Mixed `src` + `tests`**: read tests as a spec to understand expected behavior, then verify `src` through the live surface.

---

## 3. Get a Handle (Check Existing Skills First)

Check both the repository root AND touched package/app subdirectories (critical in monorepos):

```bash
ls .agent/skills/ .claude/skills/ 2>/dev/null
ls <touched-dir>/.agent/skills/ <touched-dir>/.claude/skills/ 2>/dev/null
```

1. **Matching `verifier-*` skill**: invoke it first so evidence capture (screenshots, recordings, replay logs) follows the repository's protocol. If a verifier is broken for reasons unrelated to this diff, ask the user before patching it — do not `FAIL` the change for verifier rot.
2. **Matching `run-*` skill**: use its build/launch primitives as your handle.
3. **Neither**: cold-start from `README`, `Makefile`, `go.mod`, `Cargo.toml`, `package.json`, `build.gradle.kts`, or `.xcodeproj` (timebox ~15 minutes).
   - If blocked, report **`BLOCKED`** with the exact blocker and next steps.
   - If cold-start succeeds, **persist the verified recipe** in `.agent/skills/verify/SKILL.md` (repo root for single-package repos; touched app/package dir in monorepos) with only the working build/launch/drive commands and gotchas.

---

## 4. Drive It (Happy Path + Observations)

Take the smallest end-to-end path that executes the changed code:
- Changed a CLI flag -> run the CLI with that flag.
- Changed an HTTP/gRPC handler -> start the server and hit that route.
- Changed a mobile screen/ViewModel/SwiftUI view -> launch app and drive the exact user flow with `mobile-use`.
- Changed error handling -> trigger the real error condition end-to-end.

**Read your plan back before running**: if every step is build / typecheck / unit test, you planned a CI rerun, not a verification.

**Destructive paths**: if the change deletes data, publishes packages, pushes remotes, or mutates external services without a dry-run or sandbox target, do NOT execute it live; verify everything up to the boundary and explicitly state which path was not exercised and why.

**Isolate shared host state**: always use `tmux -L agy-verify`, ephemeral port `:0`, and `mktemp -d` so verification never collides with the host environment.

---

## 5. Push on It (Mandatory Adversarial Probes `🔍`)

Confirming the happy path is only the first half. Probe **around** the change at the same live surface (include at least one `🔍` probe):

- **New flag / option**: empty value, passed twice, conflicting flag, typo (does the error name it clearly?).
- **New handler / route**: wrong HTTP method, malformed JSON, missing required field, oversized payload, unauthorized caller.
- **Changed error path**: adjacent sibling errors untouched by the diff.
- **Mobile / GUI / TUI**: rapid taps/keystrokes, background/foreground or rotation, empty/offline state, Ctrl-C mid-operation, resize.
- **State / persistence / concurrency**: run twice (idempotency), stale on-disk state, two concurrent requests/sessions.

A probe that holds cleanly is still valuable evidence — record it!

---

## 6. Report Contract & Verdicts

```markdown
## Verification: <one-line summary of what changed>

**Verdict:** PASS | FAIL | BLOCKED | SKIP

**Claim:** <what the change should do from the diff and description; flag any mismatch>

**Method:** <which verifier/run skill or cold-start recipe launched the surface>

### Steps
1. ✅/❌/⚠️/🔍 <action performed on the running app> → <observed output>
   <raw captured evidence: stdout/stderr, HTTP response, UI tree, or screenshot path>

### Findings
- ⚠️ <friction, mismatch, or unexpected behavior worth interrupting the reviewer for>
- 🔍 <probe performed and whether it held>
```

**Verdict rules**:
- **`PASS`**: You ran the app end-to-end and the change behaved correctly at its live surface (not merely "tests pass").
- **`FAIL`**: It does not work, broke something else, or materially disagrees with its claim. **No partial pass** ("3 of 4 passed" is `FAIL`). **When in doubt, `FAIL`** with the raw capture attached.
- **`BLOCKED`**: Could not reach an observable state (broken build, missing device/credentials). Never report `BLOCKED` before checking skills along the touched subtree.
- **`SKIP`**: No runtime surface exists (docs-only, types-only, tests-only). One line explaining why.
