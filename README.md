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

When you authorize a desktop app, macOS may show a `lcu-owner-auth` prompt. Check that it names the app you asked to use. Approve in the system dialog with Touch ID or your Mac login password. An **always allow** approval lasts until you revoke it.

To run setup from an agent, copy the entire `skills/setup-codex-computer-use` folder to `~/.gemini/config/skills/` in Antigravity, or import its `SKILL.md` under **Customize → Skills** in Gemini Mac. [Setup skill](skills/setup-codex-computer-use/SKILL.md) · [Invocation skill](skills/codex-computer-use/SKILL.md)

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

授权某个桌面 App 时，macOS 可能弹出 `lcu-owner-auth`。确认弹窗里写的是你要操作的 App，再在系统弹窗里用 Touch ID 或 Mac 登录密码确认。如果显示 **always allow**，授权会持续到你撤销为止。

如果想直接让代理执行安装，在 Antigravity 把整个 `skills/setup-codex-computer-use` 目录复制到 `~/.gemini/config/skills/`，或在 Gemini Mac 的**自定义 → 技能**里导入该目录下的 `SKILL.md`。[安装 Skill](skills/setup-codex-computer-use/SKILL.md) · [调用 Skill](skills/codex-computer-use/SKILL.md)
