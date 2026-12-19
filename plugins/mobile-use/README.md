# Mobile Use Plugin for Antigravity

Cross-platform **iOS Simulator** and **Android Emulator** automation plugin for Antigravity. It bundles:

- **20-tool stdio MCP Server** covering environment diagnostics & one-click setup, lifecycle, live browser preview, functional UI testing & polling assertions, scroll smoothness & rendering benchmarks, and fault/exception injection.
- **Local Preview Hub (`127.0.0.1:3847`)** with same-origin `/ios` and `/android` reverse proxying (HTTP + WebSocket), live snapshot fallback, project scenario quick-jump buttons, and a live performance badge.
- **Zero-dependency TypeScript runtime** (Node 20+ built-ins only, pure-JS PNG decoder/downscaler/frame-diff).
- **Project-decoupled configuration** via `.agents/mobile-use.json` in each target mobile repository.

## Quick Start

### 1. Build the runtime

```bash
cd plugins/mobile-use/runtime
npm run build
npm test
```

> The build script uses `tsc` when installed and falls back to Node's built-in TypeScript type stripping so it works offline with zero runtime dependencies.

### 2. Enable the plugin in Antigravity

Symlink the plugin directory into Antigravity's plugins folder:

```bash
ln -s "$(pwd)/plugins/mobile-use" ~/.gemini/config/plugins/mobile-use
```

### 3. Run environment diagnostics (`doctor`)

```bash
node plugins/mobile-use/runtime/dist/doctor.js
```

Or invoke `mobile_doctor` from inside an Antigravity conversation to inspect `xcodebuild`, `simctl`, `xctrace`, `serve-sim`, `idb`, `adb`, `emulator`, `scrcpy`, and `ws-scrcpy`.

## Project Configuration (`.agents/mobile-use.json`)

Keep app-specific bundle IDs, deep links, scenarios, and performance budgets inside your mobile project rather than inside this plugin:

```json
{
  "schemaVersion": 1,
  "projectName": "Demo App",
  "apps": {
    "ios": {
      "bundleId": "com.example.demoapp",
      "deepLinkScheme": "demoapp",
      "defaultDevice": "iPhone 16 Pro"
    },
    "android": {
      "packageName": "com.example.demoapp",
      "deepLinkScheme": "demoapp"
    }
  },
  "thresholds": {
    "jankyPercent": 5.0,
    "p95Ms60Hz": 16.67,
    "p95Ms120Hz": 8.33,
    "hitchTimeRatioMsPerSec": 5.0
  },
  "scenarios": [
    {
      "id": "feed-scroll",
      "name": "Main Feed Scroll Benchmark",
      "category": "performance",
      "deepLink": "demoapp://feed"
    },
    {
      "id": "offline-retry",
      "name": "Offline Banner & Retry",
      "category": "fault",
      "deepLink": "demoapp://feed"
    }
  ]
}
```

## MCP Tool Contract

All coordinates use normalized `[0.0, 1.0]` ratios. `mobile_ui_tree` prunes invisible/non-interactive nodes to `<= 150` lines with `@e1, @e2...` refs and explicit `STALE_REF` protection.

| Category | Tools |
| --- | --- |
| Environment & Lifecycle | `mobile_doctor`, `mobile_setup`, `mobile_list_devices`, `mobile_boot`, `mobile_app_action` |
| Live Preview | `mobile_ensure_preview`, `mobile_stop_preview` |
| Full-Duplex Mobile SkyDive | `mobile_skydive_run`, `mobile_skydive_steer`, `mobile_skydive_stop` |
| Functional Testing | `mobile_screenshot`, `mobile_ui_tree`, `mobile_tap`, `mobile_swipe`, `mobile_type`, `mobile_press_key`, `mobile_assert` |
| Performance & Rendering | `mobile_perf_scroll_bench` |
| Faults & Logs | `mobile_get_logs`, `mobile_fault_inject` |

## Security Guarantees

- Preview Hub and stream upstreams bind strictly to `127.0.0.1` (loopback only).
- Process PIDs and state live under `~/.gemini/antigravity/mobile-use/state.json` (`0600`) with automatic dead-PID pruning and one-click cleanup via `mobile_stop_preview`.
