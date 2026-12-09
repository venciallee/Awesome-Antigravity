# Awesome-Antigravity

[English](#english) · [简体中文](#中文)

## English

This repository provides macOS setup skills for two workflows. Use Xcode and Instruments from Antigravity to build, test, and profile iOS apps. Use OpenAI’s Codex Computer Use from Antigravity or Gemini Mac to inspect and interact with desktop apps.

### Set up Xcode and Instruments in Antigravity

On the Mac that runs Xcode, install Git and Node.js 20 or later with npm. Run the command below from the repository root.

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

The installer registers Apple’s `xcode` MCP and the `instruments` MCP in Antigravity. In Xcode, open your project and check **Settings → Intelligence → Allow External Agents to Use Xcode Tools**. Then open a **This Computer** conversation in Antigravity. Try listing the open Xcode workspaces and calling `instruments_status` to confirm that Instruments can reach `xctrace`. [Xcode and Instruments setup skill](skills/setup-xcode-mcp/SKILL.md)

To run setup from Antigravity, copy the entire `skills/setup-xcode-mcp` folder to `~/.gemini/config/skills/` and select `/setup-xcode-mcp`.

### Set up Codex Computer Use

You need an Apple Silicon Mac, the official ChatGPT desktop app with Computer Use installed, and Antigravity or Gemini Mac. Gemini also needs Node.js 20 or later for its local relay. LCU connects the two clients to the Computer Use runtime from the ChatGPT app.

Run this from the repository root in your local Terminal. Use `antigravity` or `gemini` in place of `both` to set up one app.

```bash
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

- **Antigravity** setup registers the `lcu` MCP server and installs the `codex-computer-use` skill. Reopen Antigravity, start a **This Computer** conversation, type `/Codex-Computer-Use`, and select `codex-computer-use`.
- **Gemini Mac** setup starts a local relay and prints the connector command and the path to `SKILL.md`. Under **Customize → Connectors → Custom → Local MCP**, enter the printed command. Under **Customize → Skills → Create → Upload skill**, import the printed `SKILL.md` if the skill is missing. A setup agent with desktop access can complete both steps in the app. Keep Terminal open while using the relay. In a **Task**, select `@codex-computer-use` and the local connector. Use `/` if your Gemini build opens the Skills picker with that shortcut.

LCU cleans up after 60 seconds with no active tool call. If Gemini Mac disconnects after all calls complete, the relay keeps the idle backend alive long enough for that cleanup. A disconnect during a call triggers interruption instead. If a task often pauses between tool calls, set a longer `LCU_IDLE_END_MS` when starting the relay. Restart a running relay to load the update.

When you authorize a desktop app, macOS may show a `lcu-owner-auth` prompt. Check that it names the app you asked to use. Approve in the system dialog with Touch ID or your Mac login password. An **always allow** approval lasts until you revoke it.

To run setup from an agent, copy the entire `skills/setup-codex-computer-use` folder to `~/.gemini/config/skills/` in Antigravity, or import its `SKILL.md` under **Customize → Skills** in Gemini Mac. [Setup skill](skills/setup-codex-computer-use/SKILL.md) · [Invocation skill](skills/codex-computer-use/SKILL.md)

### How Antigravity calls Codex Computer Use

The integration needs a bridge to the installed OpenAI runtime and permission to control the requested app. The runtime includes a JavaScript tool server and a signed macOS helper. LCU connects Antigravity to that runtime without a separate Codex sign-in. Permission to control Calculator or another app is granted per app. [LCU runtime and app approvals](https://github.com/amontlabs/lcu/tree/v0.17.0)

![Antigravity sends a local MCP tool call through LCU to OpenAI Computer Use. The runtime interacts with the target Mac app and returns the result along the same path.](docs/antigravity-codex-computer-use.en.svg)

1. **Antigravity plans the action.** `/Codex-Computer-Use` loads instructions that point the agent to the `js` tool on `lcu`. For example, the agent can send `await cua.getApp("com.apple.calculator")` as the code to run.
2. **LCU forwards the request.** Antigravity talks to LCU over local MCP via standard input and output. LCU forwards the call to the OpenAI runtime supplied by the installed ChatGPT desktop app. LCU's Antigravity hooks also tell the runtime when the turn ends.
3. **OpenAI Computer Use handles the desktop.** It runs the `cua` code, checks app approval, and reads the UI or performs the action. The result, such as UI state or a screenshot, comes back through LCU to Antigravity. [LCU Antigravity adapter](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/ADAPTERS.md#antigravity)

## 中文

这个仓库提供两套在 Mac 上使用的安装 Skill。做 iOS 开发时，可以让 Antigravity 调用 Xcode 和 Instruments 构建、测试和排查性能问题。需要读取或操作桌面 App 时，可以在 Antigravity 或 Gemini Mac 里调用 OpenAI 的 Codex Computer Use。

### 在 Antigravity 接入 Xcode 和 Instruments

在运行 Xcode 的 Mac 上准备好 Git 和 Node.js 20 或更高版本，并确保可用 `npm`。在仓库根目录运行下面的命令。

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

脚本会在 Antigravity 里注册 Apple 官方的 `xcode` MCP 和 `instruments` MCP。先在 Xcode 打开项目，然后在 **Settings → Intelligence** 检查 **Allow External Agents to Use Xcode Tools** 是否已开启。回到 Antigravity 新建 **This Computer** 对话，试着列出 Xcode 当前打开的工作区，再调用 `instruments_status` 确认 Instruments 能找到 `xctrace`。[Xcode 和 Instruments 安装 Skill](skills/setup-xcode-mcp/SKILL.md)

如果想从 Antigravity 发起安装，把整个 `skills/setup-xcode-mcp` 目录复制到 `~/.gemini/config/skills/`，然后选择 `/setup-xcode-mcp`。

### 安装 Codex Computer Use

准备一台 Apple 芯片的 Mac、已安装 Computer Use 的官方 ChatGPT 桌面 App，以及 Antigravity 或 Gemini Mac。如果用 Gemini Mac，还需要 Node.js 20 或更高版本来运行本地中继。LCU 负责把这两个客户端接到 ChatGPT App 自带的 Computer Use 运行时。

在本机终端进入仓库根目录，运行下面的命令。如果只装一个客户端，把 `both` 换成 `antigravity` 或 `gemini`。

```bash
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

- **Antigravity** 会注册 `lcu` MCP 服务并自动安装 `codex-computer-use` Skill。重开 Antigravity，在 **This Computer** 对话里输入 `/Codex-Computer-Use`，选择 `codex-computer-use`。
- **Gemini Mac** 会启动本地中继，并在终端打印连接命令和 `SKILL.md` 路径。在 **自定义 → 关联应用 → 自定义 → 本地 MCP** 填入连接命令。如果技能列表里还没有 `codex-computer-use`，到 **自定义 → 技能 → 创建 → 上传 Skill** 导入打印出来的文件。有桌面操作权限的代理可以在同一次安装中完成这两步。使用时保持终端窗口打开，在**任务**里选 `@codex-computer-use` 和刚配置的本地连接器。部分版本用 `/` 打开技能选择器。

LCU 会在连续 60 秒没有运行中的工具调用后清理当前轮次。如果 Gemini Mac 在所有调用完成后断开，中继会让空闲的 LCU 进程留到清理完成所需的时间。如果断开时还有调用在运行，中继会触发中断。如果任务经常在两次调用之间停顿较久，可以在启动中继时把 `LCU_IDLE_END_MS` 调大。更新后要重启已运行的中继。

授权某个桌面 App 时，macOS 可能弹出 `lcu-owner-auth`。确认弹窗里写的是你要操作的 App，再在系统弹窗里用 Touch ID 或 Mac 登录密码确认。如果显示 **always allow**，授权会持续到你撤销为止。

如果想直接让代理执行安装，在 Antigravity 把整个 `skills/setup-codex-computer-use` 目录复制到 `~/.gemini/config/skills/`，或在 Gemini Mac 的**自定义 → 技能**里导入该目录下的 `SKILL.md`。[安装 Skill](skills/setup-codex-computer-use/SKILL.md) · [调用 Skill](skills/codex-computer-use/SKILL.md)

### Antigravity 怎么调用 Codex Computer Use

接入主要解决两件事。第一，让 Antigravity 调到本机的 OpenAI 运行时。第二，确认这个运行时能不能操作指定的 App。原版运行时包含 JavaScript 工具服务和已签名的 macOS 辅助程序。LCU 负责桥接，这条链路无需单独登录 Codex。要操作计算器或其他 App，仍需要目标 App 的授权。[LCU 运行时和应用授权](https://github.com/amontlabs/lcu/tree/v0.17.0)

![Antigravity 通过本地 MCP 把工具调用交给 LCU。LCU 转给 OpenAI Computer Use，运行时操作 Mac 上的目标 App，结果沿原路返回。](docs/antigravity-codex-computer-use.zh.svg)

1. **Antigravity 决定怎么做。** `/Codex-Computer-Use` 加载 Skill，告诉代理选用 `lcu` 的 `js` 工具。比如要读取计算器，代理可以把 `await cua.getApp("com.apple.calculator")` 作为待执行的代码传过去。
2. **LCU 负责转接。** Antigravity 通过本机的标准输入输出和 LCU 交换 MCP 消息。LCU 把调用交给本机 ChatGPT 桌面 App 提供的 OpenAI 运行时，并在一轮任务结束时通知它清理。
3. **OpenAI Computer Use 操作桌面。** 它执行 `cua` 代码，检查目标 App 是否已授权，再读取界面或执行操作。界面状态、截图等结果通过 LCU 回到 Antigravity。[LCU 的 Antigravity 适配器](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/ADAPTERS.md#antigravity)
