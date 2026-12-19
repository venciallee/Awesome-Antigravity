---
name: mobile-use
description: Operate iOS Simulators and Android Emulators via the mobile-use MCP server with live built-in browser preview, functional UI testing, scroll smoothness benchmarking, and fault/exception verification.
---

# Mobile Use Verification Workflow

Use this skill whenever the user asks to inspect, operate, functionally test, benchmark scrolling/rendering performance, or run fault/exception checks on an iOS Simulator or Android Emulator.

## Guardrails

- **Project Decoupling**: Never hardcode app bundle IDs, Android package names, deep link schemes, or scenario names; always check `.agents/mobile-use.json` in the active workspace first and fall back to user-supplied parameters.
- **Loopback Only**: Bind the Preview Hub and stream proxies strictly to `127.0.0.1`. Never expose simulator or emulator streams to LAN or public interfaces.
- **Contract Discipline**: Pass all coordinates in normalized `[0.0, 1.0]` ratios; prefer semantic selectors (`ref`, `testId`, `text`) over raw points; refresh `mobile_ui_tree` on `STALE_REF`; always restore clean device state with `mobile_fault_inject({ fault: "reset_all" })` after fault tests unless asked otherwise.

## 1. Environment, Platform Detection & Project Bootstrap

When the user does not specify `ios` or `android`, resolve the target platform in this strict priority order:
1. **Explicit user intent**: keywords such as `iOS`, `iPhone`, `Simulator`, `Xcode`, `SwiftUI` → `ios`; `Android`, `Pixel`, `Emulator`, `ADB`, `APK`, `Compose` → `android`; "both / 双端" → run both.
2. **Active booted device (`mobile_list_devices`)**: if only one platform has a booted simulator/emulator or connected device, reuse it directly.
3. **Workspace & project context**: check `.agents/mobile-use.json` (`defaultPlatform`, or only `apps.ios` / `apps.android` configured), then workspace files (`*.xcodeproj` / `.swift` vs `build.gradle*` / `AndroidManifest.xml` / `.kt`) and recently edited paths.
4. **Installed local VM (`mobile_doctor`)**: if `report.recommendedPlatform` is non-null (only iOS Simulator or only Android Emulator/device is installed), automatically select that platform.
5. **Ambiguous dual-platform tie-breaker**: only ask the user to choose (`iOS`, `Android`, or both) when both platforms are configured and ready with no clear context signal.

Bootstrap & Pre-flight Environment Check:
1. Check `.agents/mobile-use.json` in the current workspace (if present) for:
   - `defaultPlatform` (`"ios" | "android"`)
   - `apps.ios` / `apps.android` (`bundleId` / `packageName`, `deepLinkScheme`, `launchArgs`, `env`)
   - `scenarios[]` (named functional, performance, and fault verification flows)
   - `thresholds` (override defaults for `jankyPercent`, `p95Ms`, `hitchTimeRatioMsPerSec`, `blankFrameMaxRatio`)
2. **Once-per-session Pre-flight Check**: Before invoking device-control tools (`mobile_boot`, `mobile_ensure_preview`, `mobile_tap`, `mobile_ui_tree`, `mobile_screenshot`, etc.) for the first time on a target platform in this session, run `mobile_doctor({ platform })`:
   - If `interactiveReady[platform]` is `true`, skip setup and proceed directly; do **not** re-run `mobile_doctor` on every subsequent tool call.
   - If `ready[platform]` or `interactiveReady[platform]` is `false` (for example, `idb` is missing on iOS, or `adb`/AVD is missing on Android):
     1. Briefly inform the user which dependency is missing and what it unlocks (e.g., `idb` for iOS touch, Home key, and UI tree).
     2. Run `mobile_setup({ platform })` to perform one-click step-by-step installation and boot the default simulator/emulator.
     3. **Exception Fallback**: If `mobile_setup` fails on any step, report the exact failed step and error detail, ensure the Preview Hub is open (`http://127.0.0.1:3847/?platform=<platform>`), and guide the user to retry via the Preview Hub's **一键 Setup / 重试 Setup** fallback button before resuming.
3. **Runtime Error Recovery**: If any interaction or boot tool fails mid-session due to missing/broken tooling (e.g., `idb` missing or simulator boot error), do not stop at raw error output—re-run `mobile_doctor({ platform })`, trigger `mobile_setup({ platform })` (or surface the Preview Hub fallback), and automatically resume the interrupted step once recovered.
4. Call `mobile_list_devices` to locate a booted target, or call `mobile_boot` to start an available simulator/emulator and wait until ready.

## 2. Mandatory Live Preview Window

Before performing UI interactions or benchmarks:

1. Call `mobile_ensure_preview` with `{ platform, deviceId, projectRoot }`.
2. Open the returned `http://127.0.0.1:3847/?platform=...&device=...` URL in Antigravity's built-in browser. Pass `&window=<windowId>` verbatim.
   - **Same-window reuse**: If an existing preview tab already carries the exact same `window=<windowId>` parameter from this session, reuse and update that tab instead of opening duplicate tabs.
   - **Cross-window isolation**: NEVER reuse a preview tab belonging to another window/session (missing `window=` or a different `window=<otherId>`); always open a fresh tab/window for the current session's `windowId`.
3. Keep the preview hub running across turns so the stream stays live; only call `mobile_stop_preview` when the user asks to shut it down or clean up background processes.

## 2.5 Execution Mode Routing (`Auto` | `Mobile Use` | `Mobile SkyDive`)

Always respect the `executionMode` returned by `mobile_ensure_preview` or `mobile_doctor` (synced directly from the Preview Hub top-bar tab):

- **`executionMode: "skydive"` (Mobile SkyDive Tab selected)**: Default to `mobile_skydive_run` for UI interaction flows (always specifying `goal`, ordered `steps`, `stopCondition`, and `guardrails`). Still use `mobile_assert`, `mobile_logs`, `mobile_perf_scroll`, and `mobile_fault_inject` for deterministic checks. Fall back to traditional single-step MCP only if `mobile_skydive_run` returns `fallbackToTraditionalMcp: true`.
- **`executionMode: "mobile-use"` (Mobile Use Tab selected)**: Strictly use traditional single-step MCP tools (`mobile_ui_tree`, `mobile_tap`, `mobile_swipe`, `mobile_type`, `mobile_screenshot`). Do NOT call `mobile_skydive_run` unless the user explicitly asks for Mobile SkyDive in their prompt.
- **`executionMode: "auto"` (Auto Tab selected, default)**: Decide automatically based on step count and determinism needs:
  - `<= 2` steps or deterministic checks → traditional single-step MCP.
  - `>= 3` consecutive UI steps (navigation, onboarding, forms, visual flows) → call `mobile_skydive_run` (or dispatch `mobile-verifier`) with explicit `goal`, `steps`, `stopCondition`, and `guardrails`, falling back smoothly to traditional MCP if `fallbackToTraditionalMcp: true`.

## 3. Functional Testing Loop

Follow an observe -> act -> assert cycle:

1. **Navigate / Launch**: Use `mobile_app_action` (`install`, `clear_data`, `launch`, `open_url`) to enter the target screen deterministically.
2. **Inspect**: Call `mobile_ui_tree` (with `filter` when targeting a specific control) to obtain `@eN` refs and normalized `[cx, cy]` centers. Capture `mobile_screenshot` when visual verification is needed.
3. **Act**: Prefer `mobile_tap` by `ref`, `testId`, or `text`. Use `mobile_type` for Unicode/CJK-safe input, `mobile_swipe` for scrolling/paging, and `mobile_press_key` for system navigation or dark/light appearance toggles.
   - If `mobile_tap` returns `STALE_REF`, re-run `mobile_ui_tree` before retrying.
4. **Assert**: Call `mobile_assert` with polling (`timeoutMs`) to verify:
   - `element_visible` / `element_not_visible`
   - `text_present` / `text_absent`
   - `screen_not_blank` (catches white/blank/skeleton stalls)
   - `screen_changed` (confirms navigation or scroll actually moved pixels)
   - `app_running` and `no_crash_logs`

## 4. Performance & Rendering Verification

Read `references/perf-protocol.md` for exact thresholds and bottleneck interpretation.

1. Navigate to the target scrollable screen and wait for initial data to settle (`mobile_assert` with `screen_not_blank`).
2. Run `mobile_perf_scroll_bench` with `platform`, `deviceId`, `packageOrBundleId`, optional custom `swipes`, `mode` (`"fast"` default, `"deep"` for iOS `xctrace` Animation Hitches), and `refreshRateHz` (`60` or `120`).
3. Inspect the returned metrics, before/mid/after screenshots, and `passed` / `violations` fields.
4. Verify visually that sticky headers, chat bubbles, navigation bars, and bottom input bars do not overlap or clip during and after motion.

## 5. Exception, Fault & Resilience Verification

Read `references/fault-protocol.md` for the standard fault matrix and recovery checks.

1. Record a baseline timestamp or clean log window.
2. Inject controlled faults via `mobile_fault_inject`:
   - `network_profile`: `"offline" | "3g" | "lossy" | "online"`
   - `permission`: grant/revoke/reset sensitive permissions
   - `memory_warning`: simulate low-memory pressure
   - `background_resume`: background app and resume to verify state persistence
   - `orientation`: rotate between portrait and landscape
   - `kill_process`: force-stop to verify cold-start recovery
3. Verify graceful UI degradation (error banners, retry buttons, non-blank UI) via `mobile_assert` and inspect `mobile_get_logs` for crashes, ANRs, or fatal exceptions.
4. Always run `mobile_fault_inject` with `fault: "reset_all"` after fault scenarios finish.

## 6. Reporting Format

Close every verification run with a concise summary table:

| Check | Category | Status | Key Metric / Evidence |
| --- | --- | --- | --- |
| ... | functional / performance / fault | PASS / FAIL | jank %, p95 ms, crash count, screenshot path |

If a check fails, report the exact failure reason, relevant log excerpt, and screenshot path so code fixes can be applied and re-verified immediately.
