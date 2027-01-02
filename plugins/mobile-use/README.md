# Mobile Use Plugin for Antigravity

<picture><source media="(prefers-reduced-motion: reduce)" srcset="../../docs/showcase/mobile-use.en.jpg"><img src="../../docs/showcase/mobile-use.en.webp" width="400" alt="Mobile Use scrolls the iPhone settings, opens Appearance and taps Dark, and the screen turns dark"></picture>

New here? Start with the guide: [English](../../docs/guides/mobile-use.md#english) · [中文](../../docs/guides/mobile-use.md#中文)

Cross-platform **iOS Simulator**, **watchOS Simulator** and **Android Emulator** automation plugin for Antigravity. It bundles:

- **20-tool stdio MCP Server** covering environment diagnostics & one-click setup, lifecycle, live browser preview, functional UI testing & polling assertions, scroll smoothness & rendering benchmarks, and fault/exception injection.
- **Local Preview Hub (`127.0.0.1:3847`)**, one process shared by all windows, with same-origin `/ios` and `/android` reverse proxying (HTTP + WebSocket), live snapshot fallback, project scenario quick-jump buttons, and a live performance badge.
- **TypeScript runtime** with built-in PNG support. Gemini Live uses the `ws` package for header authentication.
- **Project-decoupled configuration** via `.agents/mobile-use.json` in each target mobile repository.

## Quick Start

### 1. Build the runtime

```bash
cd plugins/mobile-use/runtime
npm ci
npm run typecheck
npm test
npm run build
```

Use Node 22.18 or later. The tests and the build rely on its built-in TypeScript support.

`dist/` is checked in, so the plugin runs without a build step. After changing `src/`, run `npm run build` and include `dist/` in the same change.

The build always uses Node's type stripping, even when `tsc` is installed, because the two produce different output. Stripping needs no packages and keeps the line numbers of `src/`. It does not check types. `npm run typecheck` does that with `tsc`.

CI (`mobile-use.yml` and `mobile-use-ios.yml` in `.github/workflows/`) runs the same commands on Ubuntu, and the tests that need macOS or handle iOS on a Mac too. It fails on a type error, a failing test, or a `dist/` that differs from a fresh build. It also boots an Android emulator and an iPhone simulator, and operates Settings on each through the built MCP server.

To run that end-to-end test on a device of your own, build first, then:

```bash
cd plugins/mobile-use/runtime
E2E_PLATFORM=android node --test e2e/device.test.ts   # or ios
```

It uses a booted device if there is one. `E2E_DEVICE` picks a device by ID. It opens Settings on that device, so choose one that nobody is using.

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

## Preview tabs

**Simulator resources** — Open **… → Simulator resources**. The panel refreshes every five seconds. Each row shows the launch source, uptime, last observed activity, host CPU and RSS, and an estimated shutdown time or reason the timer is paused. Expand a row for processes and **Keep running**. **Resume auto shutdown** starts a fresh idle period. Bulk shutdown skips external, unverified, kept and shared devices. A manual single-device shutdown remains available. Shared memory may count more than once.

**Automatic shutdown.** The shared Hub checks once a minute. After 30 idle minutes it shuts down only simulators or emulators it can verify it started through `mobile_boot`, setup or the preview. It keeps their data. Set `MOBILE_USE_SIMULATOR_IDLE_MS` on the process that starts the Hub to change that timeout or use `0` to disable it. Restart the Hub to pick up a new value. This is separate from the Hub’s own exit timer.

- The Hub checks the process and its start time again before shutdown. Attaching to an existing device never transfers ownership. Physical devices are excluded. If verification fails the Hub skips shutdown.
- Live previews, input, active test tools in other windows, SkyDive and detected host tests or recordings protect the device. The timer uses observed activity. For an external task with no detectable test or recording process, choose **Keep running** first.
- The Hub keeps launch details in memory. The MCP client name, window ID, project folder name and task label are visible to authenticated local previews. Supply `projectRoot` and a short, non-sensitive `task` on `mobile_boot` or `mobile_setup` for useful labels. Without them, the panel uses the window folder and tool or setup job. A Hub restart forgets ownership and leaves running devices unmanaged.

**Where does the preview appear?** The foreground agent opens the browser panel in the requesting window. Some hosts expose only the current conversation's tabs. In that case each conversation manages its own previews, even when other tasks are using the same local Hub. If the panel is collapsed, open the browser panel in the current conversation and select the Mobile Use tab. Check the device picker and wait for the device screen to replace the loading message.

| Request | What the foreground agent does |
| --- | --- |
| Same platform and app, same device | Focus the existing tab without reloading. |
| Same platform and app, different device | Navigate that tab to the new device. |
| New target below the limit | Open a visible tab in this window. |
| New target at the limit | Navigate the least recently viewed preview (LRU). Other windows keep their tabs. |

The default is **5 managed previews per available tab list**. Set `MOBILE_USE_MAX_TABS` to a positive integer in the MCP server environment. For example, set it to `2` to keep two previews. In Antigravity, open **Plugins → Installed → Mobile Use → MCP**, open the menu beside **mobile-use** and choose **Restart**. After upgrading, ask your agent to open old preview pages again. Lowering the limit leaves existing tabs open. Concurrent requests and manual opens can exceed it.

Pass `appId` or configure `apps.ios.bundleId`, `apps.watchos.bundleId` or `apps.android.packageName`. Unnamed previews match by platform and device. App IDs identify tabs. Each tab shows the device's foreground screen, so use separate devices to watch different apps simultaneously.

The host supplies only its own preview tabs to `mobile_ensure_preview` as `currentWindowTabs`. The MCP server returns a `tabPlan`. The host must apply it, expand the browser panel and confirm that the intended tab is selected and showing a device frame. The URL's `window` value identifies an MCP instance. It can change after a restart. A healthy Hub, a selected tab or a screenshot alone cannot confirm that the user sees the panel.

In Antigravity, `mobile_ensure_preview` is a native **MCP App** (`ui://mobile-use/preview.html` with an `aux_pane` entrypoint titled **Mobile Use**). Calling `mobile_ensure_preview` opens and updates the live Preview Hub directly inside the conversation's right side pane with zero dependency on Chrome or Browser Use, and you can also launch it manually from the side pane `+` menu.

In Codex, the foreground agent requests browser visibility and uses `open_in_codex` to show the existing tab in the right panel after opening, navigating or focusing it. The panel accepts the live tab's `providerTabId`, while the browser uses its shorter `id`. A `queued` response means the host will present the tab when the conversation is shown in the calling window. Check again on return. Opening more tabs cannot speed up presentation.

Hidden pages release their streams when the host reports them hidden. To keep navigation responsive, the Hub permits four simultaneous MJPEG connections and one SkyDive event stream across all windows. Additional previews fall back to snapshots and periodic status requests. This can slow updates. If a restart leaves an error page, wait for the Hub to recover and reopen the preview link in the same panel.

### One Hub for all windows

The Preview Hub is a process of its own. Opening the side pane or running a tool that needs the Hub starts it. Other windows join the same Hub. Closing or restarting one window leaves the other windows' tools and previews working.

- **Stopping.** `mobile_stop_preview` ends the preview of the calling window. A device stream stops when no other window previews that device. The Hub stays alive while it has devices to check for idle shutdown. Otherwise it exits when the last window stops its preview, or after five minutes without windows, pages or running work. Set `MOBILE_USE_HUB_IDLE_MS` to change the five minutes, or to `0` to keep an idle Hub running.
- **Input.** Taps, swipes, typing, key presses, folding, app actions and faults go through one queue per device in the Hub, whichever window or preview page sends them. A finger or key that is down keeps its turn until it goes up. The Hub lifts it if its page is silent for three seconds. If the Hub cannot start, these tools fail and say why.
- **Port.** The Hub uses `MOBILE_USE_HUB_PORT` (default `3847`). A window that still runs an older version may have a Hub inside its MCP server on that port. New windows leave it alone and share a Hub on the next port. Restart the older window to bring it into the shared queue.
- **Preview links.** Open the preview with the whole link that `mobile_ensure_preview` returns, including the part after `#`. Without it, the page says **No Access to This Preview** and shows nothing of the device. Ask your agent to open the preview again. Pages from before an upgrade need this too. If the page says **Restart Mobile Use** instead, this window still runs an older version, and its links never have that part. Restart the MCP server, then open the preview again. SkyDive needs the restart too.
- **State directory.** Windows share a Hub only if they use the same state directory (`MOBILE_USE_STATE_DIR`, default `~/.gemini/antigravity/mobile-use/`). For a second one, set another `MOBILE_USE_HUB_PORT` as well. The Hub writes `hub.log` there.

## 多窗口与多任务预览

**模拟器资源**　在预览中打开 **「…」→「模拟器资源」**。面板每 5 秒刷新，显示启动来源、运行时长、最近观察到的活动、宿主机 CPU 和内存 RSS，以及预计关机时间或暂停原因。展开设备可查看进程并选择「保留开机」。「恢复自动关机」会重新开始计时。批量关闭会跳过外部、来源未确认、已保留和跨窗口共享的设备，仍可手动单独关闭。RSS 可能重复计算共享内存。

**自动关机**　共享 Hub 每分钟检查一次，默认空闲 30 分钟后关机，保留设备数据。只有经 `mobile_boot`、安装流程或预览启动且能确认归属的模拟器才会自动关机。可在启动 Hub 的进程中设置 `MOBILE_USE_SIMULATOR_IDLE_MS` 更改空闲毫秒数，设为 `0` 关闭此功能。重启 Hub 后新值生效。Hub 自身的退出时间另行设置。

- 关机前会再次核实进程及启动时间。连接已开机的设备不会接管它。真机不参与回收，无法核实时跳过关机。
- 实时预览、输入、其他窗口正在运行的测试工具、SkyDive 以及能识别的本机测试或录屏会保护设备。空闲时间只依据能观察到的活动计算。外部任务如果没有可识别的测试或录屏进程，请提前选择「保留开机」。
- 启动信息仅保存在 Hub 内存中。已授权的本机预览可看到 MCP 客户端名、窗口 ID、项目目录名和任务标签。建议调用 `mobile_boot` 或 `mobile_setup` 时传入 `projectRoot` 和简短、不含敏感信息的 `task`，否则使用窗口目录和工具名或安装任务编号。Hub 重启后会忘记归属，已开机设备不再自动关机。

**先看发起任务的窗口。** 如果看不到 Mobile Use，展开当前对话的浏览器面板，选中预览页，核对设备名，等加载提示变成设备画面。其他窗口已经出图，当前窗口仍可能没有预览页。即使能截到设备画面，面板也可能处于收起状态。

- **自动展开**由当前任务的前台 Agent 执行：
  - 在 **Antigravity** 中，`mobile_ensure_preview` 已接入原生 **MCP App**（`ui://mobile-use/preview.html` + `aux_pane` 侧栏入口 **Mobile Use**）。前台 Agent 调用 `mobile_ensure_preview` 后，当前对话右侧边栏会自动弹出并实时更新模拟器预览，无需依赖外部 Chrome 或 Browser Use；也可以随时通过右侧边栏 `+` 菜单手动打开 **Mobile Use**。
  - 在 **Codex** 中，即使复用已有页，也要请求显示浏览器，再用该页的 `providerTabId` 调用 `open_in_codex` 展开当前对话的右侧面板。浏览器短编号只用于选页。若宿主返回 `queued`，展示请求已排队，切回原窗口的对话后再核对。此时立即读到“隐藏”不能判定展开失败，无需重复开页。
- **复用范围**由宿主提供的标签列表决定。能列出整个窗口时，窗口内的任务共享名额。只能列出当前对话时，各对话分别管理。地址里的 `window` 标识 MCP 实例，重启后可能改变。
- **默认上限为 5 个**。同平台、同 App 优先复用，换设备时更新原页。没有 App 标识时，按平台和设备匹配未命名页。满额后，新目标占用最久没查看的预览页。手动打开或并发请求可能超过上限。
- **调整上限**时，在 MCP 服务环境变量中设置正整数，例如 `MOBILE_USE_MAX_TABS=2`。进入 **Plugins → Installed → Mobile Use → MCP**，在 **mobile-use** 旁的菜单中选择 **Restart**。调低上限会保留已开的页。升级后请让 Agent 重新打开旧页。
- **标签和设备相互独立**。App 标识用于选页。同一台设备上的多个页都会显示该设备当前的前台应用。要同时观察不同应用，请使用多台设备。
- **预览变慢或空白时**，先检查当前面板和设备。宿主通知页面隐藏时，页面释放连接，回到前台再连接。所有窗口共用 4 路 MJPEG 画面流和 1 路 SkyDive 事件流，超出时使用快照和定时状态查询。重启期间出现连接错误时，等服务恢复后在当前面板重新打开预览链接。

### 所有窗口共用一个 Hub

Preview Hub 是独立进程。打开侧栏预览或首次运行需要它的工具时会启动服务，其他窗口直接加入。关闭或重启一个窗口，不影响其他窗口的工具和预览。

- **停止预览**：`mobile_stop_preview` 只结束当前窗口的预览。没有其他窗口在看某台设备时，这台设备的画面流才会停止。有设备待自动关机时，Hub 保持运行。否则，最后一个窗口停止预览后 Hub 退出，或在没有窗口、预览页和运行中的任务 5 分钟后退出。用 `MOBILE_USE_HUB_IDLE_MS` 调整这个时间，设为 `0` 则空闲时也不退出。
- **设备输入**：点击、滑动、输入文字、按键、折叠、应用操作和故障注入，不论来自哪个窗口或预览页，都在 Hub 里按设备排队，逐个执行。手指或按键按下后一直占着设备，松开才轮到别的输入。页面 3 秒没有消息时，Hub 会自动松开。Hub 无法启动时，这些工具会报错并说明原因。
- **端口**：Hub 使用 `MOBILE_USE_HUB_PORT`，默认 `3847`。仍在运行旧版本的窗口，可能在自己的 MCP 服务里占用这个端口。新窗口不会动它，改为共用下一个端口上的 Hub。重启旧窗口后，它才会加入同一个队列。
- **预览链接**：打开预览时，请使用 `mobile_ensure_preview` 返回的完整链接，包括 `#` 后面的部分。缺少这部分时，页面提示**无法查看此预览**，不显示设备的任何内容。让 Agent 重新打开预览即可。升级前打开的页面也需要重新打开。如果页面提示**请重启 Mobile Use**，说明这个窗口还在运行旧版本，它给的链接都没有这部分。请重启 MCP 服务，再重新打开预览。SkyDive 也要重启后才能用。
- **状态目录**：只有状态目录相同的窗口才共用 Hub（`MOBILE_USE_STATE_DIR`，默认 `~/.gemini/antigravity/mobile-use/`）。要用另一个状态目录，请同时设置另一个 `MOBILE_USE_HUB_PORT`。Hub 的日志 `hub.log` 也在这里。

### 验证多任务预览

1. 在窗口 A 的两个任务中请求同一 App，确认宿主提供的标签范围。若两者共享列表，第二次应选中原页。再从窗口 B 请求预览，确认 A 的设备和页面保持不变。
2. 在同一列表打开五个不同目标，重新查看最早打开的页，再请求第六个目标。确认第二个页被复用，总数仍为五个。
3. 切回发起任务的窗口，分别检查面板已展开、目标页已选中、设备画面已显示并更新。宿主无法确认面板展开时，应提供可点击的预览链接，并明确说明可见性尚未确认。

## Preview performance and compatibility

[简体中文](#预览性能与兼容性)

After updating, restart the MCP server, then ask your agent to open the preview again. The next preview replaces an older shared Hub once it has no running work. Run `mobile_doctor` to check the tools for your platform.

| Target | Input and preview | Fallback |
| --- | --- | --- |
| iOS Simulator | Touches, scrolling, keys, swipes and Home use DTUHID when available, and reach the simulator while the finger is still down. Home sends a bottom-edge gesture. A native helper encodes the screen in hardware as full-resolution H.264, and the page decodes it with WebCodecs. | Keep `idb` and `idb_companion` installed. The persistent idb bridge handles input when native input is unavailable. Home uses a button press. Without H.264 or WebCodecs the Hub streams MJPEG through idb, and if that fails it polls for snapshots. |
| Android Emulator | ADB forwards touch events during a drag. With `screenrecord` AVC output and FFmpeg on the host PATH, the Hub streams MJPEG. A still frame covers startup on an idle screen. | Without live touch support, a drag becomes a swipe on release. Without video support, the Hub polls for screenshots. |
| watchOS Simulator | Watch controls use the existing idb path. | The iOS Home gesture does not apply to the Digital Crown. |

**iOS compatibility.** The native helper builds locally with Clang. It reads the version of the loaded CoreSimulator framework, independently of the selected Xcode version. DTUHID requires **CoreSimulator 1155.4 or later** and a successful handshake with the simulator. The comparison is numeric, so `1155.10` qualifies. Older or unreadable versions skip DTUHID. A failed build or handshake also selects the fallback. DTUHID uses private interfaces that may change in future releases.

The iOS bridge warms up the input connection, reuses screen dimensions until a resize or cache expiry, and requests smaller JPEGs for snapshot previews. The Hub keeps only the newest queued drag position. It delays reconnection attempts during fallback input. If delivery is uncertain, it reports the interruption instead of repeating the action. Inspect the screen before retrying. To disable native input, set `MOBILE_USE_DTUHID=0` in the environment of the launching process and restart it.

**Keyboard.** Select the keyboard button below the device, or click a text field on the device and type. Keys go to the simulator as hardware keys, so shortcuts such as Cmd+A and key repeat work. Text from an input method and pasted text go into the focused field through the simulator's accessibility bridge, because iOS 27 refuses a paste that no real keyboard asked for. This works in UIKit, SwiftUI and web text fields. Password fields accept typed keys only. In a multi-line text view, inserting text this way resets rich formatting.

**iPhone Duo.** The fold button moves the simulator's hinge and plays a 3D fold in the preview. The live picture of the other screen joins during the animation. With reduced motion turned on, the preview switches without the animation.

**Agent activity.** The metal rim catches gold and blue light even when idle. While an agent works, the glow brightens, a pointer shows where it acts, and a line above the device names the action. The line never contains typed text.

**Troubleshooting.** To go back to MJPEG, set `MOBILE_USE_H264=0` in the environment of the launching process and restart it. To see what the Hub does, open the preview link in a browser and run `await (await hubFetch('/api/status')).json()` in the page's developer console. `diagnostics.ios.videoFallback` gives the reason when H.264 is unavailable. Check `diagnostics.ios.lastControl.mode` for the last recorded input path (`dtuhid` or `bridge`), `diagnostics.ios.nativeFallback` for the reason, and `diagnostics.stream` for frame rate and errors. Input can succeed while the preview is delayed.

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

更新后重启 MCP 服务，再让 Agent 重新打开预览。旧版本的共用 Hub 没有任务在运行时，下次打开预览会自动换成新版本。先运行 `mobile_doctor` 检查依赖。

- **iOS 模拟器**用 Clang 在本地编译原生输入程序。程序读取实际加载的 CoreSimulator 版本，达到 **1155.4** 且设备握手成功后，点击、实时拖动、滑动和 Home 才走 DTUHID。Home 使用系统底边上滑手势。版本过低、版本无法识别、编译或握手失败时，默认回退到常驻 idb 通道，Home 改用按键。画面由本地原生程序用硬件编码成全分辨率 H.264，页面用 WebCodecs 解码。编码或解码不可用时退回 idb 的 MJPEG 流。请保留 `idb` 和 `idb_companion`，备用输入和备用画面都依赖它们。常驻通道会预热连接、缓存屏幕尺寸，并在截图预览时优先请求缩小的 JPEG。watchOS 保留原有输入方式。
- **键盘输入**：点设备下方的键盘按钮，或先点设备里的输入框再打字。按键以硬件键盘的形式送进模拟器，⌘A 等快捷键和长按连发都可用。输入法上屏的文字和粘贴的内容通过模拟器的辅助功能接口写入当前输入框，因为 iOS 27 会拒绝不是真键盘发起的粘贴。UIKit、SwiftUI 和网页输入框都支持。密码框只接受逐键输入。多行文本框用这种方式插入文字后，富文本格式会被重置。
- **iPhone Duo** 的折叠按钮会真正转动模拟器的铰链，预览同时播放 3D 折叠动画，另一块屏幕的实时画面在动画途中接上。系统开启「减少动态效果」时直接切换。
- **Agent 操作时**，金属边框外常亮的金蓝色光晕会变亮。预览会在操作位置显示光标，在设备上方写明动作。说明里不会出现输入的文字。
- **Android 模拟器**通过 ADB 实时发送触摸事件。设备支持 `screenrecord` 输出 AVC 且主机能从 PATH 找到 FFmpeg 时，Hub 使用实时视频流，静止画面启动时会补发首帧。缺少实时触摸支持时，松手后执行整段滑动。两端视频流不可用时均可回退到截图轮询。
- **排查卡顿时**，在浏览器里打开预览链接，在这个页面的开发者工具控制台运行 `await (await hubFetch('/api/status')).json()`，查看 `diagnostics.ios.lastControl.mode`、`diagnostics.ios.nativeFallback` 和 `diagnostics.stream`，分别确认最近的输入路径、降级原因和视频状态。拖动只保留最新的待发送位置，降级期间会推迟重连。若无法确认操作是否送达，程序会报错并停止重发，请先检查画面。DTUHID 依赖私有接口，遇到兼容性问题可在启动进程的环境中设置 `MOBILE_USE_DTUHID=0` 后重启。画面异常时设置 `MOBILE_USE_H264=0` 可退回 MJPEG，`diagnostics.ios.videoFallback` 会给出降级原因。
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

Only refs from the last `mobile_ui_tree` result work. Older ones fail with `STALE_REF`, and so do all refs once this window has sent input to the device: a tap, swipe, text, key press, app action, injected fault, scroll benchmark or SkyDive run, even if it ended in an error. Input from the preview page or another window is not noticed, so run `mobile_ui_tree` again after it. Numbers keep counting up from one result to the next, so an old ref never means a new element. They start again at `@e1` when the MCP server restarts. `mobile_assert` does not affect refs and returns none. Tap an element it matched by its `center`, `testId` or `text`.

| Category | Tools |
| --- | --- |
| Environment & Lifecycle | `mobile_doctor`, `mobile_setup`, `mobile_list_devices`, `mobile_boot`, `mobile_app_action` |
| Live Preview | `mobile_ensure_preview`, `mobile_stop_preview` |
| Mobile SkyDive | `mobile_skydive_run`, `mobile_skydive_steer`, `mobile_skydive_stop` |
| Functional Testing | `mobile_screenshot`, `mobile_ui_tree`, `mobile_tap`, `mobile_swipe`, `mobile_type`, `mobile_press_key`, `mobile_assert` |
| Performance & Rendering | `mobile_perf_scroll_bench` |
| Faults & Logs | `mobile_get_logs`, `mobile_fault_inject` |

## Keyless device tests

Use `mobile_list_devices` to select a booted device by its exact ID and platform (`ios`, `watchos`, or `android`). The preview groups Watch devices with iPhone simulators. Apple input requires idb and its companion. Run `mobile_doctor` for the target platform first.

The host agent can call `mobile_skydive_run` with the following example arguments. Replace the device and app identifiers with values from the target project.

```json
{
  "platform": "ios",
  "deviceId": "example-simulator",
  "goal": "Open the settings page",
  "mode": "agent",
  "testSteps": [
    { "action": "launch", "target": "com.example.demoapp" },
    { "action": "assert", "assertion": { "type": "element_visible", "testId": "settings-button" } },
    { "action": "tap", "testId": "settings-button" },
    { "action": "assert", "assertion": { "type": "text_present", "text": "Preferences" } }
  ]
}
```

Agent mode runs only the supplied steps and makes no model requests. The host chooses each plan. Keep plans short and inspect a fresh screen before deciding the next branch. Use `launch`, `tap` (unique exact ID or normalized point), `swipe`, `type`, and `assert`. The final step must be an assertion. A failed step stops the plan and reports its one-based index, timings and local screenshot path when available. Call `mobile_skydive_stop` on the same MCP server to cancel pending steps. An operation already sent to the device may finish.

Prefer exact element IDs. If accessibility data is incomplete on a Mac, use `screen_text` with `text` for local Swift/Vision OCR. Verify a specific result after navigation. Screen changes and running processes alone prove only liveness. Inspect local screenshots for sensitive content before sharing.

### Model mode

The Preview Hub Start button and `mode: "model"` use the configured provider and send screen images to its endpoint. HTTP models receive one image per request. Gemini Live uses a bidirectional session. The connection test sends a synthetic image for HTTP or checks only the Live handshake. It can use provider credits and never controls a device. A completed model session still needs independent assertions. Switching protocol or endpoint requires entering the corresponding key again.

### OpenRouter vision models

Open **Mobile SkyDive → Model Config → OpenRouter**. Select a vision model in **Advanced → Model**. The initial default is [GPT-6.1 Terra](https://openrouter.ai/openai/gpt-6.1-terra) (`openai/gpt-6.1-terra`). Pick **Other model ID** for another compatible image-to-text chat model from the [OpenRouter catalog](https://openrouter.ai/models?modalities=image). Realtime-only models are disabled because they require a different protocol. Use **Test connection** to check a synthetic image before sending device frames. The probe and live calls can consume credits.

The HTTP adapter sends the goal and screen images to OpenRouter and its upstream model provider for turn-by-turn decisions. It does not provide native duplex vision.

### Independent API keys

In **Mobile SkyDive → Model Config**, choose a provider and click **Save** to store its key in macOS Keychain. Gemini Live and Gemini HTTP share the official Google entry. DeepSeek, OpenAI, OpenRouter and each custom base URL use separate entries. Selecting another provider checks its own entry. Save to make the selection active for the Hub.

Check **Session only** before saving for a temporary override. Restarting the Hub or clearing the session key restores any saved key. Stop active tasks before deleting a key. Use the separate deletion controls for the selected provider. The Hub never returns key fragments. A connection probe does not save its input.

The Keychain helper requires Xcode Command Line Tools. Legacy keys are removed from the local configuration after verified migration. If migration fails, resolve the Keychain error before switching providers. Gemini Live uses the official WebSocket endpoint with the API key in a request header.

## Security Guarantees

- Preview Hub and stream upstreams bind strictly to `127.0.0.1` (loopback only).
- State lives under `~/.gemini/antigravity/mobile-use/state.json` (`0600`). No tool ends another window's process: a Hub exits by itself when it is asked to or is idle.
- Windows and the Hub recognize each other by a key in the state directory (`hub.key`, `0600`). Windows send no input to a program that only looks like a Hub, and the Hub takes leases, window input and handover requests only from windows with the same key. The preview page gets a key of its own from the part after `#` in its link.
- Every request under `/api` needs one of these keys, whether it reads the screen, the device list or the settings, changes something or sends input. The only exception is `/api/health`, with which windows find the Hub. It tells its version, process ID and port, and whether a stream server is connected. A page opened without the key, or shown in a frame by another website, shows nothing of the device.
- The page does not send its key to read. It signs each address instead, and a signature is good for that address for one minute.
- The keys do not protect the stream servers behind `/ios` and `/android`. For iOS that server is `serve-sim`, which the Hub uses only if it is installed and the Hub's own input or video is not available. It trusts every program on this computer, so while it runs, other users of the computer can see and control its device through the server's own port.
