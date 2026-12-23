# Awesome-Antigravity

[English](#english) · [简体中文](#中文)

## English

### Use Gemini Mac App as a coding subagent

With [Gemini App MCP Server](plugins/gemini-app/README.md), **Codex, Claude Code or Antigravity can ask Gemini to write code, run sandbox checks and commit locally.** A Swift driver uses macOS Accessibility to operate the signed-in Gemini Mac app. No Gemini API key is required.

![The parent agent dispatches a task through the local MCP server to Gemini Mac App, reviews the local commit in a separate checkout, and sends failed cases back to the same conversation.](docs/gemini-app/figures/handoff-en.png)

The server watches Git and the task window locally. If Gemini cannot run a check, or stops without a valid receipt, the task comes back as `needs_parent`. The parent agent reviews the diff, runs the missing checks and sends failures back to the same conversation. The plugin never merges or pushes automatically.

> **[Rule One](plugins/gemini-app/SECURITY.md)** — Even a one-file task shares the entire committed snapshot and Git metadata. Uncommitted edits stay behind. Check the Gemini account and review the first request of each task yourself. Your approval also covers its follow-ups. Deny it if unsure.

**You can keep working in other apps while a task is sent.** The approval window opens in the middle of the screen without taking your keyboard. Gemini may come to the front for a moment when it receives the folder, then you return to the app you were using. Do not switch conversations in Gemini during this step. If a folder picker opens, stop typing until it closes.

You can also let a project skip the approval dialog for 30 days. Do this only if you are willing to keep sharing that project. In `plugins/gemini-app`, `node scripts/approvals.mjs list` shows what you allowed and `clear` revokes all of it.

**Quick start with `/setup-gemini-app-mcp`**

1. Sign in to Gemini on macOS. Install Git, Node.js 20+ and Xcode Command Line Tools. Review Accessibility permissions for the host running MCP.
2. Copy the [setup skill folder](skills/setup-gemini-app-mcp) once to `~/.codex/skills/`, `~/.claude/skills/` or `~/.gemini/config/skills/` for Codex, Claude Code or Antigravity respectively. Reload the client.
3. Select `/setup-gemini-app-mcp` (or `$setup-gemini-app-mcp` in Codex) and specify the Git roots you approve. The skill builds the helper, registers the server, installs the coding skill and checks all nine tools. Reload the client to start coding. Running setup again checks the existing installation without widening access.

<details>
<summary>Manual installation without the setup skill</summary>

From this repository root, replace the example path with an approved Git root.

```sh
cd plugins/gemini-app
export GEMINI_APP_ALLOWED_REPOS="/path/to/sample-repo"
npm run build:helper
npm run doctor
node scripts/client-config.mjs codex "$GEMINI_APP_ALLOWED_REPOS"
```

The last command **prints** the registration command. Review and run it, then reload Codex. For Claude Code, replace `codex` with `claude` and run the printed command in the target project. For Antigravity, use `antigravity` and add the generated `gemini-app` entry to `mcpServers` in `~/.gemini/config/mcp_config.json`.

For the Codex shortcut, copy the [gemini-app skill folder](plugins/gemini-app/skills/gemini-app) into `~/.codex/skills/` and reload Codex.

</details>

**Try it** in the approved repository. Select **Gemini App** from the `/` menu or type `$gemini-app`. You can also ask directly without the skill.

> Use the gemini-app MCP server to have Gemini write a script that counts nonblank lines, test it and commit locally. Review the diff and test mixed line endings yourself. Send any failures back to Gemini. Do not merge or push.

[How it works, with a real rework example (Chinese)](docs/gemini-app/README.md) · [Setup and tools](plugins/gemini-app/README.md#english)

### Test mobile apps with a live preview

With [Mobile Use](plugins/mobile-use/README.md), **Antigravity can run your app on iOS and watchOS simulators and Android emulators, operate it and check the result.** You watch the device in the side pane of the conversation and can use it there yourself. The agent can also measure scrolling performance and inject faults, such as a lost network.

**Quick start**

1. Install Node.js 20 or later, plus Xcode for Apple simulators or the Android SDK for emulators. Then run this from the repository root:

   ```sh
   (cd plugins/mobile-use/runtime && npm install)
   mkdir -p ~/.gemini/config/plugins
   ln -s "$(pwd)/plugins/mobile-use" ~/.gemini/config/plugins/mobile-use
   ```

2. Reopen Antigravity and ask it to run `mobile_doctor`. If a tool such as `idb` or `adb` is missing, `mobile_setup` can install it.
3. Ask for a check in plain words:

   > Open my app on the iPhone simulator with a live preview. Go to Settings, turn on dark mode, and check that the page is still readable.

**What to expect**

| Topic | What happens |
|---|---|
| **Picture and input** | The iOS preview shows full-resolution H.264 video. A touch reaches the simulator while your finger is still down. Typing, shortcuts, input methods and paste work too. If H.264 is unavailable, the preview falls back to MJPEG, then to screenshots. |
| **What the agent is doing** | A pointer shows where the agent acts, and a line above the device names the action. Typed text is never shown there. |
| **Several windows** | All windows share one Preview Hub, which runs as its own process. Closing one window leaves the others working. Input for the same device runs one action at a time. |
| **Lost connections** | If Mobile Use cannot tell whether a tap or text arrived, it reports that and does not send it again. Look at the screen before you retry. |
| **Access** | The Hub accepts connections only from your own computer. Open the preview with the whole link the agent gives you, because without the part after `#` the page is view-only. Other programs on the computer can still see the device screen. |

**Hand over a whole flow.** Mobile SkyDive runs several steps from one request, in one of two modes:

- **Agent mode** runs the steps your agent planned. It needs no API key and makes no model requests.
- **Model mode** lets a vision model you configure decide each step, so screen images go to that provider. You can correct the model midway, and it continues from the current screen.

[Setup, tools and troubleshooting](plugins/mobile-use/README.md)

### Antigravity skills

The `skills/` directory contains ten skills for Antigravity on macOS. Five cover developer tools and desktop automation. Five write technical articles with figures.

| Skill | What it does | Section |
|---|---|---|
| [`setup-xcode-mcp`](skills/setup-xcode-mcp/SKILL.md) | Lets Antigravity build, test, and profile iOS apps with Xcode and Instruments | [Xcode and Instruments](#set-up-xcode-and-instruments-in-antigravity) |
| [`setup-codex-computer-use`](skills/setup-codex-computer-use/SKILL.md) | Connects Antigravity or Gemini Mac to the Computer Use runtime in the ChatGPT desktop app | [Codex Computer Use](#set-up-codex-computer-use) |
| [`codex-computer-use`](skills/codex-computer-use/SKILL.md) | Lets the agent read and operate a Mac app through that runtime | [Codex Computer Use](#set-up-codex-computer-use) |
| [`setup-gemini-app-mcp`](skills/setup-gemini-app-mcp/SKILL.md) | Install Gemini App MCP and the coding skill, then check readiness | [Quick start](#use-gemini-mac-app-as-a-coding-subagent) |
| [`gemini-mac-worker`](skills/gemini-mac-worker/SKILL.md) | Delegates coding to a Gemini Mac Task and reviews local commits | [Setup and handoff](skills/gemini-mac-worker/SKILL.md) |
| [`write-and-draw`](skills/write-and-draw/SKILL.md) | Writes an article with figures, picks the article type and style for you, then checks its own facts | [Writing and figures](#write-articles-with-figures) |
| `write-like-claude` · `write-like-codex` · `write-like-cursor` · `write-like-devin` | Same as `write-and-draw`, in the style you name | [Writing and figures](#write-articles-with-figures) |

**To add any of these skills to Antigravity,** copy its whole folder from `skills/` to `~/.gemini/config/skills/`, then type `/` in a conversation and select it.

### Set up Xcode and Instruments in Antigravity

On the Mac that runs Xcode, install Git and Node.js 20 or later with npm. Then run this from the repository root:

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

The installer registers two MCP (Model Context Protocol) servers in Antigravity: Apple's `xcode` server and the `instruments` server. MCP is the protocol Antigravity uses to call outside tools. Three steps finish the setup:

1. In Xcode, open your project and turn on **Settings → Intelligence → Allow External Agents to Use Xcode Tools**.
2. In Antigravity, open a **This Computer** conversation.
3. Ask it to list the open Xcode workspaces, then call `instruments_status`. If both work, Instruments can reach `xctrace`.

To have Antigravity run the setup for you, add the `setup-xcode-mcp` skill as shown above and select `/setup-xcode-mcp`.

### Set up Codex Computer Use

You need three things:

- an Apple Silicon Mac;
- the official ChatGPT desktop app, with Computer Use installed;
- Antigravity or Gemini Mac. Gemini Mac also needs Node.js 20 or later, because it talks to Computer Use through a local relay.

LCU is the bridge that connects these two clients to the Computer Use runtime inside the ChatGPT app. To set it up for both clients, run this from the repository root in your local Terminal:

```bash
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

To set up only one client, replace `both` with `antigravity` or `gemini`.

**In Antigravity,** the script registers the `lcu` MCP server and installs the `codex-computer-use` skill. Reopen Antigravity, start a **This Computer** conversation, type `/Codex-Computer-Use`, and select `codex-computer-use`.

**In Gemini Mac,** the script starts the local relay and prints two things: a connector command and the path to `SKILL.md`. Then:

1. Under **Customize → Connectors → Custom → Local MCP**, enter the printed command.
2. If the skill is missing, import the printed `SKILL.md` under **Customize → Skills → Create → Upload skill**. A setup agent with desktop access can do steps 1 and 2 in the app for you.
3. In a **Task**, select `@codex-computer-use` and the local connector. If your Gemini build opens the Skills picker with `/`, you can use that shortcut.

> **Note: keep Terminal open while you use Gemini Mac.** The relay runs in that Terminal window.

To have an agent run the setup, add the `setup-codex-computer-use` skill to Antigravity as shown above, or import its `SKILL.md` under **Customize → Skills** in Gemini Mac. [Setup skill](skills/setup-codex-computer-use/SKILL.md) · [Invocation skill](skills/codex-computer-use/SKILL.md)

#### Approving an app

When you authorize a desktop app for the agent, macOS may show an `lcu-owner-auth` prompt. Approve it with Touch ID or your Mac login password.

> **Check that the prompt names the app you asked to use before you approve.** An **always allow** approval lasts until you revoke it.

#### If Gemini Mac disconnects

LCU cleans up the current turn after 60 seconds with no active tool call. What happens on a disconnect depends on timing:

- If Gemini Mac disconnects after all calls finish, the relay keeps the idle backend alive long enough for that cleanup.
- If it disconnects during a call, the relay interrupts the call.

If a task often pauses between tool calls, set a longer `LCU_IDLE_END_MS` when you start the relay, then restart any relay that is already running.

### How Antigravity calls Codex Computer Use

The integration has to solve two problems: reaching the OpenAI runtime that is already installed, and getting permission to control the app you asked for. The runtime includes a JavaScript tool server and a signed macOS helper. LCU connects Antigravity to that runtime, so **no separate Codex sign-in is needed**. Permission is still granted per app, for Calculator or any other app. [LCU runtime and app approvals](https://github.com/amontlabs/lcu/tree/v0.17.0)

![Antigravity reaches a Mac app in 3 hops: it sends a js tool call over local MCP to LCU, LCU hands it to OpenAI Computer Use, and the runtime acts on the app. Results return the same way.](docs/antigravity-codex-computer-use.en.svg)

1. **Antigravity plans the action.** `/Codex-Computer-Use` loads instructions that point the agent to the `js` tool on `lcu`. For example, to read Calculator, the agent sends `await cua.getApp("com.apple.calculator")` as the code to run.
2. **LCU forwards the request.** Antigravity and LCU exchange MCP messages over standard input and output on your Mac. LCU passes the call to the OpenAI runtime that the ChatGPT desktop app supplies. LCU's Antigravity hooks also tell the runtime when the turn ends, so it can clean up.
3. **OpenAI Computer Use handles the desktop.** It runs the `cua` code, checks that the app is approved, then reads the UI or performs the action. The result, such as UI state or a screenshot, comes back through LCU to Antigravity. [LCU Antigravity adapter](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/ADAPTERS.md#antigravity)

### Write articles with figures

`write-and-draw` turns a request such as "write a postmortem of last week's outage, with figures" into a Markdown article, SVG and PNG figures, and an optional short video. It goes from task to delivery in five steps:

![write-and-draw goes from task to delivery in 5 steps: pick 1 of 16 article types, pick 1 of 4 styles, write the text and figures, self-check facts, flow and emphasis, then deliver](docs/writing-skills-flow.en.svg)

The self-check is the step that catches mistakes before you publish. **Before delivery, the skill checks every fact against its source and hands you the check as a table.** It also checks four other things: the text, figures, and video agree with each other; sections and sentences follow from each other; jargon is explained at first use; and only one or two points per screen are emphasized.

The four styles come from studying each company's own engineering blog. Each style has its own way of arguing and its own palette:

| Style | How it argues | Palette |
|---|---|---|
| Claude | analogy, then mechanism, then numbers, then limits | warm off-white with coral |
| OpenAI | a roadmap first, a numbered series of figures, limits in a table | white with one blue |
| Cursor | short claims, one sentence per paragraph, few figures | one orange |
| Devin | numbers in pairs, user scenarios, firm guardrails, a call to action | near-white with electric blue |

Here is the same topic, Cursor's post on self-summarization, drawn in each style. The text inside these sample figures is in Chinese.

| Claude | OpenAI |
|---|---|
| ![Claude style: when the context is nearly full, the agent writes the old history into a summary of about 1,000 tokens, then keeps working](docs/writing-skills/claude.svg) | ![OpenAI style, step 2 of 3: the model first decides what to keep, then writes a summary of about 1,000 tokens](docs/writing-skills/openai.svg) |
| **Cursor** | **Devin** |
| ![Cursor style: the trained self-summary averages about 1,000 tokens, while the prompted baseline exceeds 5,000](docs/writing-skills/cursor.svg) | ![Devin style: with the prompted baseline at 100, self-summarization cuts errors to 50](docs/writing-skills/devin.svg) |

The full sample articles, their self-check table, and a short video sample are in [`tools/writing-skills/samples/`](tools/writing-skills/samples/).

**To use it,** add the skills to Antigravity as shown at the top, then ask for an article in plain words. Antigravity picks `write-and-draw` from its description. The `write-like-*` skills run only when you name them, for example `/write-like-cursor explain our cache optimization`.

The scripts need different tools for different jobs:

- Drawing figures (`figkit.py`) needs only the Python standard library.
- Rendering and checking PNGs (`check.py`) needs Chrome, or `pip install cairosvg pillow`.
- Making videos (`vidkit.py`) also needs ffmpeg. Without it, the skill delivers a storyboard instead.

**Other platforms.** The same skills also build for Claude Code, claude.ai, Codex, and the Gemini app. See [`tools/writing-skills/INSTALL.zh.md`](tools/writing-skills/INSTALL.zh.md), which is in Chinese.

**Changing the rules.** Edit only `tools/writing-skills/src/`. Then run `python3 build.py --repo-skills ../../skills` from `tools/writing-skills/`. It rebuilds every platform and updates the five skills in `skills/`. CI fails when `skills/` differs from a fresh build.

### Control Antigravity from your phone

[PocketIon](https://github.com/venciallee/PocketIon) is a native iOS, Apple Watch and Android client for Antigravity Remote Control. Scan the Remote Control QR code in Antigravity Desktop to pair. You can then follow agent sessions, review plans and changed files, and approve or skip terminal commands from your phone or wrist. It helps most with long tasks that stop to wait for your approval while you are away from the desk.

[![Download on the App Store](https://img.shields.io/badge/Download%20on%20the-App%20Store-0D96F6?style=flat-square&logo=apple&logoColor=white)](https://apps.apple.com/us/app/pocketion/id6844347255) · [Source on GitHub](https://github.com/venciallee/PocketIon) (MIT)

The iOS app is on the App Store, though not yet in mainland China. PocketIon is the maintainer's own project. It is an unofficial client and is not affiliated with or endorsed by Google.

### Contributing

This repository is public, so it must not contain anyone's personal or work information. The rules and the checks are in [`AGENTS.md`](AGENTS.md). Before your first commit, run `git config core.hooksPath .githooks` to turn on the post-commit and pre-push checks. They also remind you when a change looks like something this README should tell users.

After changing `plugins/mobile-use/runtime/src/`, run `npm run typecheck`, `npm test` and `npm run build` in `plugins/mobile-use/runtime/`, and commit the rebuilt `dist/` with your change. CI runs the same checks.

## 中文

### 把 Gemini Mac App 变成编程子代理（Coding Subagent）

通过 [Gemini App MCP Server](plugins/gemini-app/README.md)，**Codex、Claude Code 或 Antigravity 可以把写代码、沙箱内自测和本地提交交给 Gemini。** 插件用 Swift 调用 macOS 辅助功能，操作已登录的 Gemini Mac App，无需配置 Gemini API Key。

![Gemini 在独立副本里提交，Codex 用 7 个外部用例验收，把失败用例发回原对话。](docs/gemini-app/figures/handoff.png)

等待期间，本地服务监控 Git 和任务窗口。遇到沙箱里跑不了的测试，或 Gemini 停下却没交有效回执时，任务会以 `needs_parent` 交回主 Agent。主 Agent 审查代码、补跑测试，发现问题就把失败用例发回原对话。插件不会自动合入或推送。

> **[Rule One](plugins/gemini-app/SECURITY.md)** — 即使只改一个文件，Gemini 也能访问整个提交快照和 Git 元数据。未提交的修改不会随副本共享。每个任务首次派单时，请本人核对当前账号和共享内容，拿不准就拒绝。允许后，该任务的追问和返工不再询问。

**派单时可以继续用其他应用。** 授权窗口出现在屏幕中间，不抢键盘。Gemini 收到文件夹时可能会跳到前台一下，随后会切回你正在用的应用。这段时间不要在 Gemini 里切换对话。如果弹出了文件夹选择窗口，请等它关闭再打字。

也可以让某个项目 30 天内不再弹授权窗口。只对愿意持续共享的项目这样做。在 `plugins/gemini-app` 目录运行 `node scripts/approvals.mjs list` 可以查看已允许的内容，换成 `clear` 则全部撤销。

**用 `/setup-gemini-app-mcp` 一键安装**

1. 打开并登录 Gemini Mac App，准备好 Git、Node.js 20+ 和 Xcode Command Line Tools，确认启动 MCP 的宿主有 macOS 辅助功能权限。
2. 首次使用时，把 [setup-gemini-app-mcp 整个目录](skills/setup-gemini-app-mcp) 复制到当前客户端的技能目录，再重新加载客户端。Codex 用 `~/.codex/skills/`，Claude Code 用 `~/.claude/skills/`，Antigravity 用 `~/.gemini/config/skills/`。
3. 输入 `/` 选择 `setup-gemini-app-mcp`，也可以在 Codex 输入 `$setup-gemini-app-mcp`。确认允许共享的仓库后，Skill 会编译驱动、注册当前客户端、安装编码 Skill 并检查 9 个工具。重新加载客户端即可派单。再次运行 setup 可以自检，不会自动扩大授权。

<details>
<summary>不使用安装 Skill 时的手动步骤</summary>

从本仓库根目录运行以下命令，把示例路径换成允许共享的 Git 仓库根目录。

```sh
cd plugins/gemini-app
export GEMINI_APP_ALLOWED_REPOS="/path/to/sample-repo"
npm run build:helper
npm run doctor
node scripts/client-config.mjs codex "$GEMINI_APP_ALLOWED_REPOS"
```

最后一条命令**只打印配置**。核对后执行打印出的注册命令，再重新加载 Codex。使用 Claude Code 时，把 `codex` 换成 `claude`，在目标项目执行打印出的命令。使用 Antigravity 时，换成 `antigravity`，将输出的 JSON 合并到[已有 MCP 配置](plugins/gemini-app/README.md#安装和连接)。

要在 Codex 使用快捷入口，将 [gemini-app 技能目录](plugins/gemini-app/skills/gemini-app) 复制到 `~/.codex/skills/`，重新加载 Codex。

</details>

**试一次派单**　在已授权的仓库里输入 `/` 选择 **Gemini App**，或输入 `$gemini-app`。只装了 MCP 也可以直接用下面这段话派单。

> 用 gemini-app MCP 让 Gemini 写一个统计非空行数的脚本，自测并本地提交。你负责审查代码，独立验证混合换行的输入，把失败用例发回原对话返工。先不要合入或推送。

[工作原理与真实返工案例](docs/gemini-app/README.md) · [安装与工具说明](plugins/gemini-app/README.md)

### 边看实时预览边测试移动 App

有了 [Mobile Use](plugins/mobile-use/README.md)，**Antigravity 可以在 iOS、watchOS 模拟器和 Android 模拟器上运行你的 App，动手操作并检查结果。** 设备画面显示在对话的侧栏里，你可以一直看着，也可以自己上手点。Agent 还能测滚动性能，或模拟断网等故障。

**快速开始**

1. 安装 Node.js 20 或更高版本。用苹果模拟器需要 Xcode，用 Android 模拟器需要 Android SDK。然后在仓库根目录运行：

   ```sh
   (cd plugins/mobile-use/runtime && npm install)
   mkdir -p ~/.gemini/config/plugins
   ln -s "$(pwd)/plugins/mobile-use" ~/.gemini/config/plugins/mobile-use
   ```

2. 重开 Antigravity，让它运行 `mobile_doctor`。如果缺少 `idb`、`adb` 等工具，可以用 `mobile_setup` 安装。
3. 直接说要检查什么：

   > 在 iPhone 模拟器上打开我的 App，并显示实时预览。进入设置页，打开深色模式，检查页面内容是否仍然看得清。

**用起来是什么样**

| 方面 | 实际表现 |
|---|---|
| **画面和输入** | iOS 预览是全分辨率的 H.264 视频，手指还没抬起，触摸就已经传到模拟器。打字、快捷键、输入法和粘贴都能用。H.264 不可用时退回 MJPEG，再不行就用截图。 |
| **Agent 在做什么** | 光标标出 Agent 操作的位置，设备上方的一行字写明当前动作，其中不会出现输入的文字。 |
| **同时开几个窗口** | 所有窗口共用一个独立运行的 Preview Hub。关掉一个窗口，其他窗口照常使用。对同一台设备的操作会排队，逐个执行。 |
| **连接中断** | 无法确认点击或文字是否送达时，Mobile Use 会如实报告，不会自动重发。重试前请先看一眼屏幕。 |
| **访问权限** | Hub 只接受本机连接。请用 Agent 给出的完整链接打开预览，缺了 `#` 后面的部分，页面就只能看、不能操作。本机的其他程序仍然能看到设备画面。 |

**把整段流程交出去。** Mobile SkyDive 一次请求就能跑完多个步骤，有两种模式：

- **Agent 模式**：执行 Agent 事先排好的步骤，不需要 API Key，也不请求模型。
- **模型模式**：由你配置的视觉模型决定每一步，所以屏幕图像会发给对应的服务商。中途可以纠正它，它会从当前画面继续。

[安装、工具和排查方法](plugins/mobile-use/README.md)

### Antigravity 技能

`skills/` 目录下有 10 个适用于 macOS 版 Antigravity 的 Skill，其中 5 个用于开发工具和桌面自动化，另 5 个用于撰写带配图的技术文章。

| Skill | 做什么 | 章节 |
|---|---|---|
| [`setup-xcode-mcp`](skills/setup-xcode-mcp/SKILL.md) | 让 Antigravity 用 Xcode 和 Instruments 构建、测试 iOS App，并排查性能问题 | [Xcode 和 Instruments](#在-antigravity-接入-xcode-和-instruments) |
| [`setup-codex-computer-use`](skills/setup-codex-computer-use/SKILL.md) | 把 Antigravity 或 Gemini Mac 接到 ChatGPT 桌面 App 自带的 Computer Use 运行时 | [Codex Computer Use](#安装-codex-computer-use) |
| [`codex-computer-use`](skills/codex-computer-use/SKILL.md) | 让代理通过这个运行时读取和操作 Mac 上的 App | [Codex Computer Use](#安装-codex-computer-use) |
| [`setup-gemini-app-mcp`](skills/setup-gemini-app-mcp/SKILL.md) | 安装 Gemini App MCP 和编码 Skill，检查连接与权限 | [安装说明](skills/setup-gemini-app-mcp/SKILL.md) |
| [`gemini-mac-worker`](skills/gemini-mac-worker/SKILL.md) | 主代理通过桌面操作给 Gemini Mac 派单，检查本地提交，失败时回到原任务返工 | [派单与验收](skills/gemini-mac-worker/SKILL.md) |
| [`write-and-draw`](skills/write-and-draw/SKILL.md) | 写带配图的文章，自动选文章类型和风格，交付前自查事实 | [写作和画图](#写带配图的文章) |
| `write-like-claude` · `write-like-codex` · `write-like-cursor` · `write-like-devin` | 和 `write-and-draw` 一样，但用你点名的风格 | [写作和画图](#写带配图的文章) |

**在 Antigravity 里添加任何一个 Skill，** 都是把 `skills/` 下对应的整个目录复制到 `~/.gemini/config/skills/`，然后在对话里输入 `/` 选择它。

### 在 Antigravity 接入 Xcode 和 Instruments

在运行 Xcode 的 Mac 上准备好 Git、Node.js 20 或更高版本，以及 `npm`。然后在仓库根目录运行：

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

脚本会在 Antigravity 里注册两个 MCP（Model Context Protocol）服务：Apple 官方的 `xcode` 和 `instruments`。MCP 是 Antigravity 调用外部工具的协议。接下来还有三步：

1. 在 Xcode 打开项目，到 **Settings → Intelligence** 打开 **Allow External Agents to Use Xcode Tools**。
2. 回到 Antigravity，新建 **This Computer** 对话。
3. 让它列出 Xcode 当前打开的工作区，再调用 `instruments_status`。两个都成功，说明 Instruments 能找到 `xctrace`。

如果想让 Antigravity 替你执行安装，按上面的方法添加 `setup-xcode-mcp`，然后选择 `/setup-xcode-mcp`。

### 安装 Codex Computer Use

需要准备三样东西：

- 一台 Apple 芯片的 Mac；
- 官方 ChatGPT 桌面 App，并已安装 Computer Use；
- Antigravity 或 Gemini Mac。用 Gemini Mac 还需要 Node.js 20 或更高版本，因为它要通过本地中继连接 Computer Use。

LCU 是一座桥，负责把这两个客户端接到 ChatGPT App 自带的 Computer Use 运行时。两个客户端都装的话，在本机终端进入仓库根目录，运行：

```bash
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

只装一个客户端时，把 `both` 换成 `antigravity` 或 `gemini`。

**Antigravity：** 脚本会注册 `lcu` MCP 服务，并自动安装 `codex-computer-use` Skill。重开 Antigravity，在 **This Computer** 对话里输入 `/Codex-Computer-Use`，选择 `codex-computer-use`。

**Gemini Mac：** 脚本会启动本地中继，并在终端打印两样东西：连接命令和 `SKILL.md` 的路径。接着：

1. 在 **自定义 → 关联应用 → 自定义 → 本地 MCP** 填入打印出来的连接命令。
2. 如果技能列表里还没有 `codex-computer-use`，到 **自定义 → 技能 → 创建 → 上传 Skill** 导入打印出来的 `SKILL.md`。有桌面操作权限的代理可以替你在 App 里完成第 1、2 步。
3. 在**任务**里选择 `@codex-computer-use` 和刚配置的本地连接器。部分版本用 `/` 打开技能选择器。

> **注意：用 Gemini Mac 时要保持终端窗口打开。** 本地中继就运行在这个终端里。

如果想直接让代理执行安装，在 Antigravity 按上面的方法添加 `setup-codex-computer-use`，或在 Gemini Mac 的**自定义 → 技能**里导入该目录下的 `SKILL.md`。[安装 Skill](skills/setup-codex-computer-use/SKILL.md) · [调用 Skill](skills/codex-computer-use/SKILL.md)

#### 授权 App

给代理授权某个桌面 App 时，macOS 可能弹出 `lcu-owner-auth`。用 Touch ID 或 Mac 登录密码确认即可。

> **确认前先看清弹窗里写的是不是你要操作的 App。** 如果选了 **always allow**，授权会一直有效，直到你撤销。

#### Gemini Mac 断开连接时

LCU 会在连续 60 秒没有运行中的工具调用后，清理当前这一轮任务。断开时会发生什么，取决于断开的时机：

- 所有调用都已完成后断开：中继会让空闲的 LCU 进程多留一会儿，等清理完成。
- 调用还在运行时断开：中继会中断这次调用。

如果任务经常在两次调用之间停顿较久，可以在启动中继时把 `LCU_IDLE_END_MS` 调大，再重启已经在运行的中继。

### Antigravity 怎么调用 Codex Computer Use

接入要解决两个问题：一是让 Antigravity 调到本机已安装的 OpenAI 运行时，二是确认这个运行时有权操作你指定的 App。这个运行时包含一个 JavaScript 工具服务和一个已签名的 macOS 辅助程序。LCU 负责把 Antigravity 接到它上面，所以**不需要单独登录 Codex**。但每个 App 仍要单独授权，计算器也不例外。[LCU 运行时和应用授权](https://github.com/amontlabs/lcu/tree/v0.17.0)

![Antigravity 经过 3 跳操作 Mac 上的 App：通过本地 MCP 把 js 调用交给 LCU，LCU 转给 OpenAI Computer Use，运行时再读界面或操作 App，结果沿原路返回](docs/antigravity-codex-computer-use.zh.svg)

1. **Antigravity 决定怎么做。** `/Codex-Computer-Use` 会加载 Skill，告诉代理使用 `lcu` 的 `js` 工具。比如要读取计算器，代理会把 `await cua.getApp("com.apple.calculator")` 作为待执行的代码传过去。
2. **LCU 负责转接。** Antigravity 和 LCU 在本机通过标准输入输出交换 MCP 消息。LCU 把调用交给 ChatGPT 桌面 App 提供的 OpenAI 运行时，并在一轮任务结束时通知它清理。
3. **OpenAI Computer Use 操作桌面。** 它执行 `cua` 代码，检查目标 App 是否已授权，再读取界面或执行操作。界面状态、截图等结果经过 LCU 回到 Antigravity。[LCU 的 Antigravity 适配器](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/ADAPTERS.md#antigravity)

### 写带配图的文章

`write-and-draw` 能把「写一篇上周故障的复盘，配几张图」这样的要求，变成一篇 Markdown 文章、几张 SVG 和 PNG 配图，需要时再加一段短视频。从任务到交付分五步：

![write-and-draw 从任务到交付分 5 步：从 16 种文章类型里选 1 种，从 4 种风格里选 1 种，写正文和配图，按事实、连贯和突出自检，再交付](docs/writing-skills-flow.zh.svg)

其中自检这一步负责在发布前把错误拦下来。**交付前，skill 会把每个事实对回来源，并把核对结果做成一张自检表交给你。** 此外还查四件事：文字、图和视频说的是同一回事；章节之间、句子之间前后衔接；术语在第一次出现时讲清楚；每一屏只突出一两处重点。

四种风格来自对四家公司工程博客的拆解，每种风格有自己的论述顺序和配色：

| 风格 | 怎么讲 | 配色 |
|---|---|---|
| Claude | 先类比，再讲机制，然后给数字，最后说局限 | 暖白底，珊瑚橙 |
| OpenAI | 开头先给路线图，配一组编号图，局限写进表格 | 白底，一种蓝 |
| Cursor | 短句下判断，一句一段，图很少 | 一种橙 |
| Devin | 数字成对出现，有用户场景，护栏用绝对句，结尾给行动号召 | 近白底，电光蓝 |

下面是同一个主题（Cursor 关于自摘要的博客）用四种风格画出来的样子：

| Claude | OpenAI |
|---|---|
| ![Claude 风格：上下文快满时，agent 把旧历史写成约 1,000 token 的摘要，再带着摘要继续干活](docs/writing-skills/claude.svg) | ![OpenAI 风格，三步中的第 2 步：模型先想清楚该留什么，再写约 1,000 token 的摘要](docs/writing-skills/openai.svg) |
| **Cursor** | **Devin** |
| ![Cursor 风格：训练后的自摘要平均约 1,000 token，提示词基线超过 5,000 token](docs/writing-skills/cursor.svg) | ![Devin 风格：以提示词基线为 100，自摘要压缩带来的错误降到 50](docs/writing-skills/devin.svg) |

完整的样例文章、自检表和短视频样例都在 [`tools/writing-skills/samples/`](tools/writing-skills/samples/)。

**使用方法：** 按开头的方法把 Skill 加进 Antigravity，然后直接说要写什么，Antigravity 会按描述选用 `write-and-draw`。`write-like-*` 只在你点名时运行，比如 `/write-like-cursor 讲讲我们的缓存优化`。

脚本做不同的事，需要的工具也不同：

- 画图（`figkit.py`）只用 Python 标准库。
- 渲染并检查 PNG（`check.py`）需要本机 Chrome，或 `pip install cairosvg pillow`。
- 做视频（`vidkit.py`）还需要 ffmpeg。没有 ffmpeg 时，skill 会改交分镜表。

**其他平台。** 同一套 Skill 还能构建出 Claude Code、claude.ai、Codex 和 Gemini App 的版本，安装方法见 [`tools/writing-skills/INSTALL.zh.md`](tools/writing-skills/INSTALL.zh.md)。

**改规则。** 只改 `tools/writing-skills/src/`，然后在 `tools/writing-skills/` 里运行 `python3 build.py --repo-skills ../../skills`。它会重新生成所有平台的版本，并更新 `skills/` 里的 5 个写作 Skill。`skills/` 和重新构建的结果不一致时，CI 会失败。

### 在手机上控制 Antigravity

[PocketIon](https://github.com/venciallee/PocketIon) 是 Antigravity Remote Control 的原生 iOS、Apple Watch 和 Android 客户端。在 Antigravity 桌面端扫一下 Remote Control 二维码就能配对。之后可以在手机或手表上查看 Agent 会话、审阅计划和改动的文件，一键批准或跳过终端命令。离开电脑时，长任务中途停下来等你批准，这时最用得上。

[![Download on the App Store](https://img.shields.io/badge/Download%20on%20the-App%20Store-0D96F6?style=flat-square&logo=apple&logoColor=white)](https://apps.apple.com/us/app/pocketion/id6844347255) · [GitHub 源码](https://github.com/venciallee/PocketIon)（MIT）

iOS 版已上架 App Store，中国大陆区暂未上架。PocketIon 是本仓库维护者自己的项目，属于非官方客户端，与 Google 没有关联，也没有得到 Google 认可。

### 参与修改

这是公开仓库，不能有任何人的个人信息或工作信息。规则和检查方法见 [`AGENTS.md`](AGENTS.md)。第一次提交前运行 `git config core.hooksPath .githooks`，打开 post-commit 和 pre-push 检查。如果某次改动看起来应该在 README 里告诉用户，它们也会提醒你。

改了 `plugins/mobile-use/runtime/src/` 之后，在 `plugins/mobile-use/runtime/` 里运行 `npm run typecheck`、`npm test` 和 `npm run build`，并把重新生成的 `dist/` 一起提交。CI 会做同样的检查。
