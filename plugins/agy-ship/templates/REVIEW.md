# REVIEW.md — Multi-Stack High-Signal Code Review Policy

> Drop this file at the repository root (or any subdirectory to scope rules to that subtree).
> Rules below are enforced by `agy-ship` `/code-review` (`Conventions` angle) and `.agy-ship.yml` review gates.

## Global Policy

- **Signal bar**: Flag real correctness bugs, security vulnerabilities, resource/concurrency hazards, and explicit violations of rules stated in this file. Ignore pure formatting, naming preferences, and nitpicks caught by linters.
- **Mandatory surfacing**: Findings categorized as `security` or `review-md` MUST always be surfaced regardless of severity — never hide them under minor/nit thresholds.
- **Generated & vendored code**: Do not review generated protobuf/OpenAPI stubs, lockfile diffs, or vendored third-party directories except for dependency/supply-chain policy checks or live data flows entering from first-party code.
- **Pre-existing issues**: Only flag pre-existing bugs when they sit in a function modified by the diff or are newly exposed/reachable because of the diff.

---

## Go

- **No nil-map writes**: Every map written to on any branch must be initialized with `make(...)` or a composite literal before assignment.
- **Context propagation**: Request/RPC/background workers must accept and propagate `context.Context` as their first parameter; never silently replace a caller's `ctx` with `context.Background()` on I/O paths.
- **Goroutine lifecycle**: Every spawned goroutine must have a bounded exit path (context cancellation, closed channel, or `errgroup`) so it cannot leak on error or client disconnect.
- **No `defer` inside unbounded loops**: Resource cleanup (`Close()`, `Unlock()`) inside loops must run per-iteration (helper function or explicit release), never deferred until the outer function returns.
- **Error checking**: Never discard returned `error` values on state-mutating or writable-handle `Close()` calls (`_ = f.Close()` on write paths is a bug).
- **No mutex copies & slice aliasing**: Never copy structs containing `sync.Mutex`/`sync.RWMutex`/`sync.WaitGroup` by value; use full slice expressions `s[:n:n]` before returning slices that callers may `append` to.
- **SQL & command safety**: Never build SQL queries or shell commands by concatenating untrusted strings; use parameterized placeholders and `exec.CommandContext(ctx, bin, args...)` without `sh -c`.

---

## Android / Kotlin

- **Structured concurrency only**: Never launch work on `GlobalScope`. Bind coroutines to `viewModelScope`, `lifecycleScope`, or an injected application scope with explicit cancellation.
- **Never swallow `CancellationException`**: Any `catch (e: Exception)` or `catch (t: Throwable)` inside a `suspend` function MUST rethrow `CancellationException` immediately (`if (e is CancellationException) throw e`).
- **No main-thread I/O**: Disk reads/writes, SQLite/Room queries, JSON parsing of large payloads, and synchronous network calls must run on `Dispatchers.IO` / `Dispatchers.Default`, never `Dispatchers.Main`.
- **Jetpack Compose state hygiene**: Never mutate `MutableState` directly during composition; provide explicit keys to `remember(...)` and `LaunchedEffect(...)` whenever values derive from parameters; avoid allocating unstable lambdas/lists inside hot lazy-list items.
- **Lifecycle & memory leaks**: Clear `Fragment` view bindings in `onDestroyView()`, unregister broadcast receivers/listeners in matching teardown callbacks, and never retain `Activity`/`View` references inside singletons or `ViewModel`s.
- **Serialization & R8/ProGuard**: Any new DTO serialized via Gson/Moshi/kotlinx.serialization or invoked via reflection must carry `@Keep` or an explicit ProGuard keep rule.

---

## iOS / Swift

- **Prevent retain cycles**: Escaping closures, `Combine` `sink` subscriptions, notification observers, and long-lived `Task` closures referencing `self` must capture `[weak self]` unless ownership lifetime is provably bounded.
- **Main-actor UI isolation**: All UIKit / AppKit / SwiftUI view-state updates must execute on `@MainActor`; never mutate published UI properties from background queues or non-isolated async functions.
- **Preserve structured cancellation**: Prefer `Task { ... }` or `TaskGroup` over `Task.detached { ... }` so parent cancellation, priority, and actor context propagate; cancel stored tasks on view disappearance (`onDisappear` / `deinit`).
- **No unsafe force-unwraps on external data**: Ban `!`, `try!`, and `as!` on network responses, user input, persisted storage, or dictionary lookups in production code.
- **Swift concurrency & persistence confinement**: Shared mutable state crossing concurrency domains must be an `actor` or lock-protected `Sendable`; never pass CoreData `NSManagedObject` or non-Sendable SwiftData models across threads/contexts.

---

## Rust

- **Soundness documentation for `unsafe`**: Every `unsafe { ... }` block and `unsafe fn` must have a `// SAFETY:` comment proving every invariant (aliasing, alignment, validity, lifetime, FFI contract). Reject undocumented or unprovable `unsafe`.
- **No panics on untrusted input**: Production request handlers, parsers, and library crates must return `Result`/`Option` rather than calling `.unwrap()`, `.expect()`, or unchecked slice indexing `buf[i]` on caller/network data.
- **No `std::sync::MutexGuard` across `.await`**: Never hold synchronous locks (`std::sync::Mutex`, `RwLock`, `RefCell`) across an `.await` point; drop the guard before awaiting or use an async-aware lock only when necessary.
- **No blocking calls on async executors**: Offload blocking filesystem, crypto, or synchronous FFI calls via `tokio::task::spawn_blocking` rather than stalling async worker threads.
- **Overflow & allocation bounds**: Use `checked_*` / `saturating_*` arithmetic for untrusted sizes, offsets, and financial/quota calculations; cap `Vec::with_capacity` / buffer allocations derived from external length prefixes.

---

## TypeScript / JavaScript / React

- **Falsy-zero & nullish coalescing**: Never use `||` or truthy `if (!x)` when `0`, `""`, or `false` are valid values; use `??` or explicit `x === undefined || x === null`.
- **No floating promises**: Every async call must be `await`ed, returned, or explicitly attached with `.catch(...)` error handling.
- **Boundary validation over type casts**: Reject `as SomeType` or `any` casts on untrusted HTTP/JSON/IPC payloads; validate with Zod or an explicit runtime type guard first.
- **Prototype pollution**: When indexing plain objects by untrusted keys, use `Map` or `Object.create(null)` and guard against `__proto__`, `constructor`, and `prototype`.
- **React effect cleanup & memory leaks**: Async `useEffect` hooks must cancel in-flight work (`AbortController` or cancellation flag) on cleanup; avoid long-lived closure-built objects retaining large enclosing scopes.

---

## Harness, Agent, Persistent Agent & Dual-Agent Systems

- **Untrusted data fencing**: Any repository text, PR comment, diff, log line, or tool output interpolated into an agent prompt MUST pass through deterministic sanitization (`fence()` / `M(t)` control-char & tag-breakout escaping) and sit inside explicit untrusted delimiters.
- **Fail-closed security boundaries**: Never rely on fail-open client hooks (`hooks.json`) as the sole security enforcement boundary for secret redaction, path restrictions, or merge gating. Enforce fail-closed checks inside deterministic MCP server code, CLI runtimes, or CI Required Status Checks.
- **Workspace & instruction isolation**: Parallel editing agents must run in isolated git worktrees; adversarial verifiers and untrusted-PR reviewers must strip or isolate repository instruction files (`.claude/`, `CLAUDE.md`, `AGENTS.md`) so untrusted repos cannot inject skip rules.
- **Atomic SHA-pinned mutations (TOCTOU defense)**: PR approvals, auto-merge enablement, and automated pushes must bind to `expectedHeadOid` and withdraw/abort immediately if the remote head moves mid-operation.
- **Persistent Agent guardrails**: Long-running/scheduled agents must use 0-token pre-checks before waking an LLM, enforce exponential backoff with hard caps, coalesce same-workflow bursts, and persist crash-safe wake journals so restarts never lose or double-fire mutations.
- **Dual-Agent independence**: Observers and verifiers must remain read-only, stay silent in steady state (alerting only on compounding mistakes or concrete rule breaches), and verify candidate bugs **blind** (from the claim and code alone, without inheriting the author's reasoning bias).
- **Eval & Hillclimb integrity**: Never weaken or mutate eval harness/grader files without explicit SHA256 approval (`--approve-harness`), never expose held-out test cases to an analyzer agent, and never ship a prompt/harness change without verifying `PairedDelta` above the noise floor.
