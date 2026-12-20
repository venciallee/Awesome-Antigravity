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

## Preview performance and compatibility

[简体中文](#预览性能与兼容性)

After updating, restart the MCP server and Preview Hub, then reload the browser tab. Run `mobile_doctor` to check the tools for your platform.

| Target | Input and preview | Fallback |
| --- | --- | --- |
| iOS Simulator | Taps, live drags, swipes and Home use DTUHID when available. Home sends a bottom-edge gesture. The Hub streams MJPEG separately through idb. | Keep `idb` and `idb_companion` installed. The persistent idb bridge handles input when native input is unavailable. Home uses a button press. If streaming fails, the Hub polls for snapshots. |
| Android Emulator | ADB forwards touch events during a drag. With `screenrecord` AVC output and FFmpeg on the host PATH, the Hub streams MJPEG. A still frame covers startup on an idle screen. | Without live touch support, a drag becomes a swipe on release. Without video support, the Hub polls for screenshots. |
| watchOS Simulator | Watch controls use the existing idb path. | The iOS Home gesture does not apply to the Digital Crown. |

**iOS compatibility.** The native helper builds locally with Clang. It reads the version of the loaded CoreSimulator framework, independently of the selected Xcode version. DTUHID requires **CoreSimulator 1155.4 or later** and a successful handshake with the simulator. The comparison is numeric, so `1155.10` qualifies. Older or unreadable versions skip DTUHID. A failed build or handshake also selects the fallback. DTUHID uses private interfaces that may change in future releases.

The iOS bridge warms up the input connection, reuses screen dimensions until a resize or cache expiry, and requests smaller JPEGs for snapshot previews. The Hub keeps only the newest queued drag position. It delays reconnection attempts during fallback input. If delivery is uncertain, it reports the interruption instead of repeating the action. Inspect the screen before retrying. To disable native input, set `MOBILE_USE_DTUHID=0` in the environment of the launching process and restart it.

**Troubleshooting.** Open `/api/status` on the local Hub. Check `diagnostics.ios.lastControl.mode` for the last recorded input path (`dtuhid` or `bridge`), `diagnostics.ios.nativeFallback` for the reason, and `diagnostics.stream` for frame rate and errors. Input can succeed while the preview is delayed.

### Measured response time / 响应时间实测

Median milliseconds from browser input to the first visible preview change. The test opened Settings or a Settings subpage, scrolled and returned Home. Times include video delivery. The desktop animation may take longer to finish.

| Local test / 本地测试 | Tap / 点击 | Live drag / 拖动 | Swipe command / 滑动指令 | Home |
| --- | ---: | ---: | ---: | ---: |
| iOS 27.3 · original input · 6 runs | 680 | 831 | — | 731 |
| iOS 27.3 · persistent idb bridge · 6 runs | 83 | 125 | — | 473 |
| iOS 27.3 · DTUHID · 6 runs | 71 | 104 | 105 | 125 |
| Android 15 · original snapshot polling · 5 runs | 614 | 962 | — | 551 |
| Android 15 · live stream · 5 runs | 506 | 217 | — | 204 |

The Android comparison used the same emulator and hardware rendering. The iOS measurements preceded the version-gate update. The slowest DTUHID Home response was 309 ms. Follow-up checks used CoreSimulator 1215.3, with an older version and a missing handshake reply simulated separately. These figures are local observations. A dash means the action was not measured separately.

### 预览性能与兼容性

更新后重启 MCP 服务和 Preview Hub，再刷新浏览器页面。先运行 `mobile_doctor` 检查依赖。

- **iOS 模拟器**用 Clang 在本地编译原生输入程序。程序读取实际加载的 CoreSimulator 版本，达到 **1155.4** 且设备握手成功后，点击、实时拖动、滑动和 Home 才走 DTUHID。Home 使用系统底边上滑手势。版本过低、版本无法识别、编译或握手失败时，默认回退到常驻 idb 通道，Home 改用按键。请保留 `idb` 和 `idb_companion`，视频流仍依赖它们。常驻通道会预热连接、缓存屏幕尺寸，并在截图预览时优先请求缩小的 JPEG。watchOS 保留原有输入方式。
- **Android 模拟器**通过 ADB 实时发送触摸事件。设备支持 `screenrecord` 输出 AVC 且主机能从 PATH 找到 FFmpeg 时，Hub 使用实时视频流，静止画面启动时会补发首帧。缺少实时触摸支持时，松手后执行整段滑动。两端视频流不可用时均可回退到截图轮询。
- **排查卡顿时**，打开本地 Hub 的 `/api/status`，查看 `diagnostics.ios.lastControl.mode`、`diagnostics.ios.nativeFallback` 和 `diagnostics.stream`，分别确认最近的输入路径、降级原因和视频状态。拖动只保留最新的待发送位置，降级期间会推迟重连。若无法确认操作是否送达，程序会报错并停止重发，请先检查画面。DTUHID 依赖私有接口，遇到兼容性问题可在启动进程的环境中设置 `MOBILE_USE_DTUHID=0` 后重启。
- **上表记录的延迟**为浏览器发出操作到预览首次发生可见变化的中位数，单位为毫秒。Android 前后使用同一模拟器和硬件渲染配置。iOS 各方案在版本判断调整前分别测了 6 轮，DTUHID 的 Home 最慢为 309 毫秒。调整后在 CoreSimulator 1215.3 上复测，并分别模拟旧版本和握手无回复。表中横线表示未单独测量，完整动画耗时可能更长。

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
