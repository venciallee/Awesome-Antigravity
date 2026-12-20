---
name: gemini-mac-worker
description: Delegate coding to a Gemini Mac app Task when the user requests Gemini Mac as a worker. Supervise local Git commits, verify results and send fixes back to the same Task. Requires desktop control for automatic dispatch.
---

# Gemini Mac worker

The parent agent owns scope, review and integration. Gemini Mac implements one round at a time. Use the signed-in Mac app's [Task interface](https://support.google.com/gemini/answer/17208717?hl=en). Check that the project and task may be shared with that account. Never substitute an API key or send secrets.

## Prepare

Run from the source repository. Set `script` to this skill's absolute `scripts/worker.sh` path and `folder` to a fresh sibling path the app can select. Keep it outside the source tree.

```sh
git status --short
sh "$script" prepare "$folder"
```

Record the printed SHA as both `base` and `previous`. The worker gets the committed HEAD snapshot, a local Git identity and no configured remote. Uncommitted edits, older history, submodule contents and local dependencies are excluded. If the task depends on missing work, resolve that dependency before dispatch. Check the snapshot for sensitive tracked files. Never grant the parent directory to fix a sandbox error.

## Dispatch

Use the host's desktop control to inspect Gemini, start a fresh Task, and select only the worker under Connected folders → Add Mac folder. Verify the account, folder and other connected resources before sending. Respect system permission prompts. If desktop control is unavailable, give the user the exact folder and filled prompt for manual dispatch, then monitor Git when started.

Fill in this prompt in the user's language. Keep the brief small.

```text
Implement <goal> in the connected folder only. Start on gemini-task at <previous SHA>.
Allowed paths: <paths>. Acceptance criteria: <observable outcomes>.
Read project instructions. Run <checks>. Review the diff and stage only your files.
Finish with exactly one local commit using the configured identity. Keep the branch and history intact.
Do not push, change remotes, or request broader access. Stop after committing.
Reply DONE with full SHA, changes, checks and limitations. If blocked, reply BLOCKED
with the failed operation and error. Do not create a placeholder commit.
```

## Receive, review and retry

Run a bounded wait in the parent session. Use background execution when available and collect its result. This requires an active parent session.

```sh
sh "$script" wait "$folder" "$previous" 300
```

Exit 2 means the deadline passed. Inspect the same Task for prompts, errors or ongoing work before waiting again. Other failures require inspection. Never resend blindly. On success compare the printed candidate with the Task reply. A commit alone does not prove the checks passed.

Review the cumulative diff and each commit's metadata. Inspect changes to build scripts and hooks before running tests. Run the acceptance checks independently in the worker folder.

```sh
git -C "$folder" log --format=fuller "$base..$candidate"
git -C "$folder" diff --check "$base" "$candidate"
git -C "$folder" diff "$base" "$candidate"
```

For a failed check, set `previous` to the candidate and send the same Task the failing command, relevant redacted output, expected behavior and the one-new-commit rule. Repeat the wait. If no commit was made, keep the previous SHA. Escalate repeated identical blockers to the parent for diagnosis.

## Integrate

Only integrate when authorized. Ensure the parent is clean and still at the original base. Otherwise preserve the worker and review conflicts separately. Fetch locally, verify the exact reviewed tip, then apply all reviewed rounds in order.

```sh
test "$(git rev-parse HEAD)" = "$base" &&
git status --porcelain && test -z "$(git status --porcelain)" &&
git fetch --no-tags "$folder" refs/heads/gemini-task &&
test "$(git rev-parse FETCH_HEAD)" = "$candidate" &&
git cherry-pick "$base..$candidate"
```

Stop on conflict. Run parent checks again, including repository privacy checks where applicable. Report worker and integrated SHAs separately, tests and remaining limitations. Push only on explicit instruction.
