# Operate Mac apps · 操作 Mac 上的 App

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

Antigravity or the Gemini Mac app reads and operates the apps on your Mac, through the Computer Use runtime that comes with the ChatGPT desktop app. No separate Codex sign-in is needed.

### Set up

You need three things:

- an Apple Silicon Mac;
- the official ChatGPT desktop app, with Computer Use installed;
- Antigravity or Gemini Mac. Gemini Mac also needs Node.js 20 or later, because it talks to Computer Use through a local relay.

Run this from the root of this repository, in your local Terminal. Use `antigravity` or `gemini` to set up only one client:

```sh
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

**In Antigravity,** the script registers the `lcu` MCP server and installs the `codex-computer-use` skill. Reopen Antigravity, start a **This Computer** conversation, type `/Codex-Computer-Use`, and select `codex-computer-use`.

**In Gemini Mac,** the script starts the local relay and prints two things: a connector command and the path to `SKILL.md`. Then:

1. Under **Customize → Connectors → Custom → Local MCP**, enter the printed command.
2. If the skill is missing, import the printed `SKILL.md` under **Customize → Skills → Create → Upload skill**. A setup agent with desktop access can do steps 1 and 2 in the app for you.
3. In a **Task**, select `@codex-computer-use` and the local connector. If your Gemini build opens the Skills picker with `/`, you can use that shortcut.

> **Note: keep Terminal open while you use Gemini Mac.** The relay runs in that Terminal window.

**To have an agent do this,** copy the [`setup-codex-computer-use`](../../skills/setup-codex-computer-use) folder to `~/.gemini/config/skills/` in Antigravity, or import its `SKILL.md` under **Customize → Skills** in Gemini Mac.

### Use it

Start with something harmless, in a **This Computer** conversation:

> /codex-computer-use Open Calculator, work out 128 × 46 and tell me the result.

When you authorize a desktop app for the agent, macOS may show an `lcu-owner-auth` prompt. Approve it with Touch ID or your Mac login password.

> **Check that the prompt names the app you asked to use before you approve.** An **always allow** approval lasts until you revoke it.

### If Gemini Mac disconnects

LCU cleans up the current turn after 60 seconds with no active tool call. What happens on a disconnect depends on timing:

- If Gemini Mac disconnects after all calls finish, the relay keeps the idle backend alive long enough for that cleanup.
- If it disconnects during a call, the relay interrupts the call.

If a task often pauses between tool calls, set a longer `LCU_IDLE_END_MS` when you start the relay, then restart any relay that is already running.

### How it works

The integration has to solve two problems: reaching the OpenAI runtime that is already installed, and getting permission to control the app you asked for. The runtime includes a JavaScript tool server and a signed macOS helper. LCU connects Antigravity to that runtime, so **no separate Codex sign-in is needed**. Permission is still granted per app, for Calculator or any other app. [LCU runtime and app approvals](https://github.com/amontlabs/lcu/tree/v0.17.0)

![Antigravity reaches a Mac app in 3 hops: it sends a js tool call over local MCP to LCU, LCU hands it to OpenAI Computer Use, and the runtime acts on the app. Results return the same way.](../antigravity-codex-computer-use.en.svg)

1. **Antigravity plans the action.** `/Codex-Computer-Use` loads instructions that point the agent to the `js` tool on `lcu`. For example, to read Calculator, the agent sends `await cua.getApp("com.apple.calculator")` as the code to run.
2. **LCU forwards the request.** Antigravity and LCU exchange MCP messages over standard input and output on your Mac. LCU passes the call to the OpenAI runtime that the ChatGPT desktop app supplies. LCU's Antigravity hooks also tell the runtime when the turn ends, so it can clean up.
3. **OpenAI Computer Use handles the desktop.** It runs the `cua` code, checks that the app is approved, then reads the UI or performs the action. The result, such as UI state or a screenshot, comes back through LCU to Antigravity. [LCU Antigravity adapter](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/ADAPTERS.md#antigravity)

> **Terms & compatibility:** This integration calls an undocumented local runtime bundled with the ChatGPT desktop app through third-party [`amontlabs/lcu`](https://github.com/amontlabs/lcu). Make sure your use complies with OpenAI's terms of service and your organization's policies, and note that upstream ChatGPT app updates may break it.

[Setup skill](../../skills/setup-codex-computer-use/SKILL.md) · [Invocation skill](../../skills/codex-computer-use/SKILL.md)

## 中文

Antigravity 或 Gemini Mac App 借助 ChatGPT 桌面 App 自带的 Computer Use 运行时，读取并操作 Mac 上的 App，不需要单独登录 Codex。

### 安装

需要准备三样东西：

- 一台 Apple 芯片的 Mac；
- 官方 ChatGPT 桌面 App，并已安装 Computer Use；
- Antigravity 或 Gemini Mac。用 Gemini Mac 还需要 Node.js 20 或更高版本，因为它要通过本地中继连接 Computer Use。

在本机终端进入本仓库根目录运行。只装一个客户端时，把 `both` 换成 `antigravity` 或 `gemini`：

```sh
bash skills/setup-codex-computer-use/scripts/setup.sh both
```

**Antigravity：** 脚本会注册 `lcu` MCP 服务，并自动安装 `codex-computer-use` Skill。重开 Antigravity，在 **This Computer** 对话里输入 `/Codex-Computer-Use`，选择 `codex-computer-use`。

**Gemini Mac：** 脚本会启动本地中继，并在终端打印两样东西：连接命令和 `SKILL.md` 的路径。接着：

1. 在 **自定义 → 关联应用 → 自定义 → 本地 MCP** 填入打印出来的连接命令。
2. 如果技能列表里还没有 `codex-computer-use`，到 **自定义 → 技能 → 创建 → 上传 Skill** 导入打印出来的 `SKILL.md`。有桌面操作权限的代理可以替你在 App 里完成第 1、2 步。
3. 在**任务**里选择 `@codex-computer-use` 和刚配置的本地连接器。部分版本用 `/` 打开技能选择器。

> **注意：用 Gemini Mac 时要保持终端窗口打开。** 本地中继就运行在这个终端里。

**想让 Agent 替你安装，** 在 Antigravity 里把 [`setup-codex-computer-use`](../../skills/setup-codex-computer-use) 整个目录复制到 `~/.gemini/config/skills/`，或在 Gemini Mac 的**自定义 → 技能**里导入该目录下的 `SKILL.md`。

### 使用

先在 **This Computer** 对话里试一件没有风险的事：

> /codex-computer-use 打开计算器，算一下 128 × 46，把结果告诉我。

给代理授权某个桌面 App 时，macOS 可能弹出 `lcu-owner-auth`。用 Touch ID 或 Mac 登录密码确认即可。

> **确认前先看清弹窗里写的是不是你要操作的 App。** 如果选了 **always allow**，授权会一直有效，直到你撤销。

### Gemini Mac 断开连接时

LCU 会在连续 60 秒没有运行中的工具调用后，清理当前这一轮任务。断开时会发生什么，取决于断开的时机：

- 所有调用都已完成后断开：中继会让空闲的 LCU 进程多留一会儿，等清理完成。
- 调用还在运行时断开：中继会中断这次调用。

如果任务经常在两次调用之间停顿较久，可以在启动中继时把 `LCU_IDLE_END_MS` 调大，再重启已经在运行的中继。

### 工作原理

接入要解决两个问题：一是让 Antigravity 调到本机已安装的 OpenAI 运行时，二是确认这个运行时有权操作你指定的 App。这个运行时包含一个 JavaScript 工具服务和一个已签名的 macOS 辅助程序。LCU 负责把 Antigravity 接到它上面，所以**不需要单独登录 Codex**。但每个 App 仍要单独授权，计算器也不例外。[LCU 运行时和应用授权](https://github.com/amontlabs/lcu/tree/v0.17.0)

![Antigravity 经过 3 跳操作 Mac 上的 App：通过本地 MCP 把 js 调用交给 LCU，LCU 转给 OpenAI Computer Use，运行时再读界面或操作 App，结果沿原路返回](../antigravity-codex-computer-use.zh.svg)

1. **Antigravity 决定怎么做。** `/Codex-Computer-Use` 会加载 Skill，告诉代理使用 `lcu` 的 `js` 工具。比如要读取计算器，代理会把 `await cua.getApp("com.apple.calculator")` 作为待执行的代码传过去。
2. **LCU 负责转接。** Antigravity 和 LCU 在本机通过标准输入输出交换 MCP 消息。LCU 把调用交给 ChatGPT 桌面 App 提供的 OpenAI 运行时，并在一轮任务结束时通知它清理。
3. **OpenAI Computer Use 操作桌面。** 它执行 `cua` 代码，检查目标 App 是否已授权，再读取界面或执行操作。界面状态、截图等结果经过 LCU 回到 Antigravity。[LCU 的 Antigravity 适配器](https://github.com/amontlabs/lcu/blob/v0.17.0/docs/ADAPTERS.md#antigravity)

> **条款与兼容性提示**：此集成通过第三方 [`amontlabs/lcu`](https://github.com/amontlabs/lcu) 调用 ChatGPT 桌面 App 内置的非公开本地运行时。使用前请自行确认符合 OpenAI 服务条款与所在组织策略；该集成依赖上游客户端内部运行时，可能随 ChatGPT App 更新失效。

[安装 Skill](../../skills/setup-codex-computer-use/SKILL.md) · [调用 Skill](../../skills/codex-computer-use/SKILL.md)
