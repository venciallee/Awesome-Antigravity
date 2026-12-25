---
name: mobile-use
description: Operate iOS and watchOS simulators and Android emulators via the mobile-use MCP server with live built-in browser preview, functional UI testing, scroll smoothness benchmarking, and fault/exception verification.
---

# Mobile Use Verification Workflow

Use this skill whenever the user asks to inspect, operate, functionally test, benchmark scrolling/rendering performance, or run fault/exception checks on an iOS or watchOS simulator or Android emulator.

## Guardrails

- **Project Decoupling**: Never hardcode app bundle IDs, Android package names, deep link schemes, or scenario names; always check `.agents/mobile-use.json` in the active workspace first and fall back to user-supplied parameters.
- **Loopback Only**: Bind the Preview Hub and stream proxies strictly to `127.0.0.1`. Never expose simulator or emulator streams to LAN or public interfaces.
- **Contract Discipline**: Pass all coordinates in normalized `[0.0, 1.0]` ratios; prefer semantic selectors (`ref`, `testId`, `text`) over raw points; refresh `mobile_ui_tree` on `STALE_REF`; always restore clean device state with `mobile_fault_inject({ fault: "reset_all" })` after fault tests unless asked otherwise.

## 1. Environment, Platform Detection & Project Bootstrap

When the user does not specify `ios`, `watchos` or `android`, resolve the target platform in this strict priority order:
1. **Explicit user intent**: Apple Watch or watchOS → `watchos`; otherwise keywords such as `iOS`, `iPhone`, `Simulator`, `Xcode`, `SwiftUI` → `ios`; `Android`, `Pixel`, `Emulator`, `ADB`, `APK`, `Compose` → `android`; "both / 双端" → run both.
2. **Active booted device (`mobile_list_devices`)**: if only one platform has a booted simulator/emulator or connected device, reuse it directly.
3. **Workspace & project context**: check `.agents/mobile-use.json` (`defaultPlatform`, or only `apps.ios` / `apps.watchos` / `apps.android` configured), then workspace files (`*.xcodeproj` / `.swift` vs `build.gradle*` / `AndroidManifest.xml` / `.kt`) and recently edited paths.
4. **Installed local VM (`mobile_doctor`)**: if `report.recommendedPlatform` is non-null (only iOS Simulator or only Android Emulator/device is installed), automatically select that platform.
5. **Ambiguous dual-platform tie-breaker**: only ask the user to choose (`iOS`, `Android`, or both) when both platforms are configured and ready with no clear context signal.

Bootstrap & Pre-flight Environment Check:
1. Check `.agents/mobile-use.json` in the current workspace (if present) for:
   - `defaultPlatform` (`"ios" | "watchos" | "android"`)
   - `apps.ios` / `apps.watchos` / `apps.android` (`bundleId` / `packageName`, `deepLinkScheme`, `launchArgs`, `env`)
   - `scenarios[]` (named functional, performance, and fault verification flows)
   - `thresholds` (override defaults for `jankyPercent`, `p95Ms`, `hitchTimeRatioMsPerSec`, `blankFrameMaxRatio`)
2. **Once-per-session Pre-flight Check**: Before invoking device-control tools (`mobile_boot`, `mobile_ensure_preview`, `mobile_tap`, `mobile_ui_tree`, `mobile_screenshot`, etc.) for the first time on a target platform in this session, run `mobile_doctor({ platform })`:
   - If `interactiveReady[platform]` is `true`, skip setup and proceed directly; do **not** re-run `mobile_doctor` on every subsequent tool call.
   - If `ready[platform]` or `interactiveReady[platform]` is `false` (for example, `idb` is missing on iOS, or `adb`/AVD is missing on Android):
     1. Briefly inform the user which dependency is missing and what it unlocks (e.g., `idb` for iOS touch, Home key, and UI tree).
     2. Run `mobile_setup({ platform })` to perform one-click step-by-step installation and boot the default simulator/emulator.
     3. **Exception Fallback**: If `mobile_setup` fails on any step, report the exact failed step and error detail, ensure the preview is open (`previewUrl` from `mobile_ensure_preview`), and guide the user to retry via the Preview Hub's **一键 Setup / 重试 Setup** fallback button before resuming.
3. **Runtime Error Recovery**: If any interaction or boot tool fails mid-session due to missing/broken tooling (e.g., `idb` missing or simulator boot error), do not stop at raw error output—re-run `mobile_doctor({ platform })`, trigger `mobile_setup({ platform })` (or surface the Preview Hub fallback), and automatically resume the interrupted step once recovered.
4. Call `mobile_list_devices` to locate a booted target, or call `mobile_boot` to start an available simulator/emulator and wait until ready.
   - For `mobile_boot` and `mobile_setup`, pass the current project root as `projectRoot` and a short generic `task` label when known. The local resource panel displays these labels. Never include private content.
   - A simulator started here can shut down after 30 idle minutes by default. For long external work without a live preview or a detectable test or recording process, use **Simulator resources → Keep running** and resume automatic shutdown when done. Devices already running before attachment remain unmanaged.

## 2. Mandatory Live Preview Window

Before performing UI interactions, SkyDive runs, or benchmarks (unless the user explicitly asks for headless/no-preview verification):

1. The foreground agent owns preview presentation. Call `mobile_ensure_preview({ platform, deviceId, projectRoot, appId, currentWindowTabs })` with the target bundle ID or package for `appId` when known:
   - **In Antigravity** (native MCP App `aux_pane`): `mobile_ensure_preview` ships its own `ui://mobile-use/preview.html` MCP App with an `aux_pane` entrypoint (`Mobile Use`). Simply call `mobile_ensure_preview({ platform, deviceId, projectRoot, appId, currentWindowTabs: [] })` — Antigravity automatically opens and updates the **Mobile Use** live preview directly in the current conversation's right side pane. **Do NOT invoke the `browser` subagent (Chrome / Browser Use)** for Mobile Use previews, and do **not** bypass `mobile_ensure_preview` with headless CLI/driver scripts when interactive preview is expected. Calling `mobile_ensure_preview` again for a different device/app updates the same open side pane in place. Users can also open it manually anytime via the side pane `+` → **Mobile Use** menu.
   - **In Codex** (or other hosts with foreground tab listing): list only Mobile Use preview tabs in the **current IDE window** across its tasks (if the host exposes only the current conversation, use that narrower scope and disclose it). Supply fresh `{ id, url, providerTabId }` entries with full URLs (omit `providerTabId` when unavailable), or `[]` for an empty window. Exclude browser error pages even when their displayed URL matches the Hub. Never include unrelated URLs or tabs from other windows. The URL's `window` token identifies an MCP instance, not an IDE window.
2. Reveal the preview **on every path, including reuse**:
   - **In Antigravity**: `mobile_ensure_preview` itself drives the `aux_pane` preview; no external browser tool call is needed. If the side pane was closed by the user, mention that they can re-open **Mobile Use** from the side pane `+` menu or click the returned `previewUrl`.
   - **In Codex**:
     - Apply `tabPlan` in this window (`focus` selects `tabId` without reloading; `navigate` navigates `tabId` to `previewUrl`; `open` creates a visible tab with `previewUrl`; `inspect` gathers the inventory and retries). Recheck the target before navigating, and replan if the inventory changed.
     - Request a visible in-app browser. After applying the plan, list tabs again. Match the browser ID and live preview URL to the intended device and app. Copy the matching `providerTabId` into `open_in_codex({ placement: "right", target: { type: "browser", tabId: providerTabId } })`. Omit `threadId` to target the calling conversation and window. Never guess a provider ID or substitute the short browser tab ID.
     - A `queued` response means presentation is pending until the conversation is shown. Do not switch conversations or create duplicates. Recheck visibility after presentation, including when returning to the task. Verify the selected tab and a rendered device frame. A screenshot alone cannot establish panel visibility. If still pending, provide the preview link and describe the pending state. Respect direct user confirmation that the preview is visible.
   - **On other hosts** with neither MCP Apps (`aux_pane`) nor tab/panel control tools: report the limitation and provide the clickable `previewUrl` without claiming visibility or opening repeated tabs.
3. Reuse the opened preview for SkyDive and delegated `mobile-verifier` work. Always open or pass on `previewUrl` unchanged, including the part after `#`. Without it, the page shows no device. If a page says that it has no access, call `mobile_ensure_preview` again and apply its `tabPlan`. Never put the link in a file, commit or message to someone else, because it lets its holder see and control the devices.
4. Keep the preview running across turns so the stream stays live; only call `mobile_stop_preview` when the user asks to stop it or clean up. It ends this window's preview. Other windows share the same Preview Hub and keep theirs, so report `otherWindows` when `hubStopped` is `false`. Never stop the Hub by killing its process.
5. Input from all windows waits in one queue per device. On `DEVICE_BUSY`, another window or a drag on the preview page is using the device: wait and retry. On `INPUT_UNCERTAIN`, the action may have reached the device: take a screenshot before you retry.

## 2.5 Execution Mode Routing (`Auto` | `Mobile Use` | `Mobile SkyDive`)

Respect the execution mode returned by the doctor or preview. For Mobile Use mode, keep using single-step tools. For Auto and SkyDive, prefer keyless tests when the host can plan the steps.

- Use `mobile_skydive_run` with `mode: "agent"`, platform, deviceId, goal and ordered `testSteps`. End with a specific assertion. See the plugin README for an example. The goal describes the test and does not generate steps.
- For model-driven flows, check the selected endpoint and whether sending screenshots is authorized. Supply goal, ordered steps, stop condition and guardrails. Verify the result independently. If the model is unavailable, use a keyless plan or individual tools.
- Use the exact device ID for each platform. For Watch, use `watchos` even though the picker groups Apple simulators together. On macOS, use `screen_text` with expected text if the accessibility tree is incomplete.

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

   `mobile_assert` returns no refs, and refs from before the last action stay stale. Tap an element it matched by its `center`, `testId` or `text`, or run `mobile_ui_tree` again.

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
