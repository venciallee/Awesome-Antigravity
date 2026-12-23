# Xcode and Instruments · 接入 Xcode 和 Instruments

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

![Illustration: the build succeeds, 48 tests pass, and a chart shows that loadCache takes 62% of CPU time during launch](../showcase/xcode.en.png)

Antigravity builds, tests and profiles your iOS app with the Xcode project you have open.

### Set up

You need Xcode, Git, and Node.js 20 or later with npm. Run this from the root of this repository, on the Mac that runs Xcode:

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

1. In Xcode, open your project and turn on **Settings → Intelligence → Allow External Agents to Use Xcode Tools**.
2. In Antigravity, open a **This Computer** conversation.
3. Ask it to list the open Xcode workspaces, then call `instruments_status`. If both work, Instruments can reach `xctrace`.

**To have Antigravity do this,** copy the [`setup-xcode-mcp`](../../skills/setup-xcode-mcp) folder to `~/.gemini/config/skills/` and select `/setup-xcode-mcp`.

### Use it

> Build the open project and run its unit tests. If one fails, find the cause and fix it.

> Record a Time Profiler trace while the app launches and tell me what takes the longest.

### How it works

MCP (Model Context Protocol) is how Antigravity calls outside tools. The installer registers two MCP servers in Antigravity:

- **`xcode`** is Apple's own server. It works on the project that is open in Xcode, which is why Xcode has to allow external agents.
- **`instruments`** runs Apple's `xctrace` command-line tool to record and read performance traces.

[Setup skill, with troubleshooting](../../skills/setup-xcode-mcp/SKILL.md)

## 中文

![示意图：构建成功，48 项测试通过，图表显示启动时 loadCache 占 62% 的 CPU 耗时](../showcase/xcode.zh.png)

Antigravity 直接用 Xcode 里打开的项目来构建、测试 iOS App，并排查性能问题。

### 安装

需要 Xcode、Git，以及 Node.js 20 或更高版本和 npm。在运行 Xcode 的 Mac 上，进入本仓库根目录运行：

```sh
node skills/setup-xcode-mcp/scripts/setup.mjs
```

1. 在 Xcode 打开项目，到 **Settings → Intelligence** 打开 **Allow External Agents to Use Xcode Tools**。
2. 回到 Antigravity，新建 **This Computer** 对话。
3. 让它列出 Xcode 当前打开的工作区，再调用 `instruments_status`。两个都成功，说明 Instruments 能找到 `xctrace`。

**想让 Antigravity 替你安装，** 把 [`setup-xcode-mcp`](../../skills/setup-xcode-mcp) 整个目录复制到 `~/.gemini/config/skills/`，再选择 `/setup-xcode-mcp`。

### 使用

> 构建当前打开的项目，跑一遍单元测试。有失败就找出原因并修好。

> 录制 App 启动时的 Time Profiler，告诉我哪一步最耗时。

### 工作原理

MCP（Model Context Protocol）是 Antigravity 调用外部工具的协议。安装脚本会在 Antigravity 里注册两个 MCP 服务：

- **`xcode`** 是 Apple 官方的服务。它操作的是 Xcode 当前打开的项目，所以要先在 Xcode 里允许外部 Agent。
- **`instruments`** 调用 Apple 的命令行工具 `xctrace`，录制并读取性能数据。

[安装 Skill 和排查方法](../../skills/setup-xcode-mcp/SKILL.md)
