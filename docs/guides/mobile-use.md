# Test mobile apps · 测试移动 App

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

<picture><source media="(prefers-reduced-motion: reduce)" srcset="../showcase/mobile-use.en.jpg"><img src="../showcase/mobile-use.en.webp" width="400" alt="Mobile Use scrolls the iPhone settings, opens Appearance and taps Dark, and the screen turns dark"></picture>

Antigravity runs your app on iOS and watchOS simulators and Android emulators, operates it and checks the result. You watch the device in the side pane of the conversation and can use it there yourself.

### Set up

You need Node.js 20 or later, plus Xcode for Apple simulators or the Android SDK for emulators. Run this from the root of this repository:

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/mobile-use" ~/.gemini/config/plugins/mobile-use
```

Reopen Antigravity and ask it to run `mobile_doctor`. If a tool such as `idb` or `adb` is missing, `mobile_setup` can install it. The plugin runs from this folder, so keep the folder where it is.

### Use it

Say what you want checked:

> Open my app on the iPhone simulator with a live preview. Go to Settings, turn on dark mode, and check that the page is still readable.

> Scroll the main feed on the Android emulator and tell me whether it drops frames.

> On the Android emulator, turn the network off, open the app again, and check that it shows an error message with a retry button.

**Use the preview yourself.** On iPhone simulators it is live video: you can tap, drag, type and paste in it. The metal frame has a soft gold and blue glow. When the agent acts, the glow brightens and a pointer shows where it acts.

**Open the preview directly.** Choose **+ → Plugins → Mobile Use** in the Antigravity side pane. This starts or joins the local preview service. If an old tab says **No Access to This Preview**, reopen it from **+**. If it says **Restart Mobile Use**, this window still runs the version from before an update: go to **Plugins → Installed → Mobile Use → MCP**, choose **Restart** in the menu next to **mobile-use**, and open the preview again. In a browser, use the full link including everything after `#`.

**Use several windows.** Antigravity windows share one preview service. Stopping the preview in one leaves the others running, and actions on the same device run one at a time.

**Manage idle simulators.** Open **… → Simulator resources** to see which agent and project started a device and when it may shut down. Mobile Use checks every minute and shuts down verified iOS simulators and Android emulators it started after 30 idle minutes, keeping their data. Existing devices and physical phones are left alone. Live previews and detected tests and recordings pause the timer. For an external task the Hub cannot see, expand the row and choose **Keep running**. [Settings and limits](../../plugins/mobile-use/README.md#preview-tabs)

**Network tests.** Turning the network off works only on Android emulators. Apple simulators share your Mac's connection.

**Hand over a whole flow.** Mobile SkyDive runs several steps from one request, in one of two modes:

- **Agent mode** runs the steps your agent planned. It needs no API key and makes no model requests.
- **Model mode** lets a vision model you configure decide each step, so screen images go to that provider. You can correct the model midway, and it continues from the current screen. For Gemini Live, first run `npm ci` in `plugins/mobile-use/runtime`.

**If the connection breaks,** Mobile Use may not know whether a tap or text arrived. It then says so and does not send it again. Look at the screen before you retry.

### How it works

1. **Antigravity calls a tool.** The plugin includes a local MCP server with 20 tools, such as tap, type, take a screenshot and check for a text.
2. **The server drives the device.** On iOS it sends touches through a native helper, with `idb` as the fallback. On Android it uses `adb`.
3. **It finds controls by name.** The server reads the accessibility tree of the screen, so the agent can tap "Settings" and does not have to guess a position.
4. **You see the same screen.** The Preview Hub is a small web server on your Mac that shows the device in the side pane. Only your own agents and preview pages can see or control a device through it, so open the preview with the whole link the agent gives you. After an update, ask the agent for a new link. If the Hub has to use `serve-sim` for an iOS preview, other programs on the computer can still reach that device ([details](../../plugins/mobile-use/README.md#security-guarantees)).

[All tools, settings, measured response times and troubleshooting](../../plugins/mobile-use/README.md)

## 中文

<picture><source media="(prefers-reduced-motion: reduce)" srcset="../showcase/mobile-use.zh.jpg"><img src="../showcase/mobile-use.zh.webp" width="400" alt="Mobile Use 在 iPhone 设置里上滑，打开外观，点击深色，界面随即变成深色"></picture>

Antigravity 在 iOS、watchOS 模拟器和 Android 模拟器上运行你的 App，动手操作并检查结果。设备画面显示在对话的侧栏里，你可以看着，也可以自己上手点。

### 安装

需要 Node.js 20 或更高版本。用苹果模拟器需要 Xcode，用 Android 模拟器需要 Android SDK。在本仓库根目录运行：

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/mobile-use" ~/.gemini/config/plugins/mobile-use
```

重开 Antigravity，让它运行 `mobile_doctor`。如果缺少 `idb`、`adb` 等工具，可以用 `mobile_setup` 安装。插件直接从这个目录运行，装好后不要移动它。

### 使用

直接说要检查什么：

> 在 iPhone 模拟器上打开我的 App，并显示实时预览。进入设置页，打开深色模式，检查页面内容是否仍然看得清。

> 在 Android 模拟器上滚动首页信息流，告诉我有没有掉帧。

> 在 Android 模拟器上断开网络，重新打开 App，检查是否显示错误提示和重试按钮。

**自己动手操作。** iPhone 模拟器的预览是实时视频，可以直接点击、拖动、打字和粘贴。金属边框外有一圈柔和的金蓝色光晕。Agent 操作时，光晕变亮，光标标出操作位置。

**直接打开预览。** 在 Antigravity 侧栏选择 **「+」→ Plugins → Mobile Use**，插件会启动或连接本机的预览服务。旧标签页提示「无法查看此预览」时，从「+」重新打开。提示「请重启 Mobile Use」时，说明这个窗口还在运行更新前的版本：进入 **Plugins → Installed → Mobile Use → MCP**，在 **mobile-use** 旁的菜单里选择 **Restart**，再重新打开预览。在浏览器里打开时，请保留链接中 `#` 和后面的内容。

**同时开几个窗口。** 各个 Antigravity 窗口共用一个预览服务。在一个窗口停止预览，不影响其他窗口。对同一台设备的操作会排队，逐个执行。

**管理闲置模拟器。** 在「… → 模拟器资源」查看启动设备的 Agent、项目和预计关机时间。Mobile Use 每分钟检查一次，自己启动且能核实归属的 iOS 和 Android 模拟器默认空闲 30 分钟后关机，保留数据。已在运行的外部设备和真机不受影响。实时预览和能检测到的测试、录屏会暂停计时。运行 Hub 看不到的外部任务前，请展开设备，选择「保留开机」。[设置与限制](../../plugins/mobile-use/README.md#多窗口与多任务预览)

**断网测试。** 断网只支持 Android 模拟器。苹果模拟器和你的 Mac 共用网络，没法单独断开。

**把整段流程交出去。** Mobile SkyDive 一次请求就能跑完多个步骤，有两种模式：

- **Agent 模式**：执行 Agent 事先排好的步骤，不需要 API Key，也不请求模型。
- **模型模式**：由你配置的视觉模型决定每一步，所以屏幕图像会发给对应的服务商。中途可以纠正它，它会从当前画面继续。使用 Gemini Live 前，先在 `plugins/mobile-use/runtime` 里运行 `npm ci`。

**连接中断时，** Mobile Use 可能无法确认点击或文字是否送达。这时它会如实报告，不会自动重发。重试前请先看一眼屏幕。

### 工作原理

1. **Antigravity 调用工具。** 插件自带一个本地 MCP 服务，提供点击、输入、截图、检查文字等 20 个工具。
2. **服务操作设备。** iOS 通过原生辅助程序发送触摸，不可用时改用 `idb`。Android 使用 `adb`。
3. **按名字找控件。** 服务会读取屏幕的无障碍信息，所以 Agent 可以直接点「设置」，不用猜坐标。
4. **你看到同一块屏幕。** Preview Hub 是运行在你 Mac 上的小型网页服务，把设备画面显示在侧栏里。只有你自己的 Agent 和预览页，才能通过它查看和操作设备，所以请用 Agent 给出的完整链接打开预览。更新后，请让 Agent 重新给一个链接。如果 Hub 只能用 `serve-sim` 提供 iOS 预览，本机的其他程序仍然能访问那台设备（[详情](../../plugins/mobile-use/README.md#security-guarantees)）。

[全部工具、设置、响应时间实测和排查方法](../../plugins/mobile-use/README.md)
