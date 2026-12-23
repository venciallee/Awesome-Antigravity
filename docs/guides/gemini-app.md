# Gemini as a coding subagent · 让 Gemini 当编程子代理

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

Codex, Claude Code or Antigravity hands a coding task to the Gemini Mac app. Gemini writes the code in a separate copy of your repository, tests what it can and commits there. Your agent reviews the commit and sends failures back. Nothing is merged or pushed automatically.

### Set up

You need macOS, Git, Node.js 20 or later, Xcode Command Line Tools, and the Gemini Mac app, open and signed in. The app that starts the MCP server also needs the macOS Accessibility permission.

Run this from the root of this repository. Use `codex` or `antigravity` instead of `claude` if that is your client, and give the full path of a Git repository that Gemini may read:

```sh
node skills/setup-gemini-app-mcp/scripts/setup.mjs claude /path/to/your-repo
```

It builds the helper, registers the server, installs the `gemini-app` skill and checks all nine tools. Then reload the client. To check an existing installation, run the command again without the path. It never widens access by itself.

**To have your agent do this,** copy the [setup skill folder](../../skills/setup-gemini-app-mcp) to `~/.codex/skills/`, `~/.claude/skills/` or `~/.gemini/config/skills/` for Codex, Claude Code or Antigravity. Reload the client and select `/setup-gemini-app-mcp`, or `$setup-gemini-app-mcp` in Codex.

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

For the Codex shortcut, copy the [gemini-app skill folder](../../plugins/gemini-app/skills/gemini-app) into `~/.codex/skills/` and reload Codex.

</details>

### Use it

Open the repository you approved. Select **Gemini App** from the `/` menu, type `$gemini-app`, or just ask:

> Use the gemini-app MCP server to have Gemini write a script that counts nonblank lines, test it and commit locally. Review the diff and test mixed line endings yourself. Send any failures back to Gemini. Do not merge or push.

If Gemini cannot run a check, or stops without a valid receipt, the task comes back as `needs_parent`. Your agent then reviews the diff and runs the missing checks.

### What you approve

> **[Rule One](../../plugins/gemini-app/SECURITY.md)** — Even a one-file task shares the entire committed snapshot and Git metadata. Uncommitted edits stay behind. Check the Gemini account and review the first request of each task yourself. Your approval also covers its follow-ups. Deny it if unsure.

**You can keep working in other apps while a task is sent.** The approval window opens in the middle of the screen without taking your keyboard. Gemini may come to the front for a moment when it receives the folder, then you return to the app you were using. Do not switch conversations in Gemini during this step. If a folder picker opens, stop typing until it closes.

You can also let a project skip the approval dialog for 30 days. Do this only if you are willing to keep sharing that project. In `plugins/gemini-app`, `node scripts/approvals.mjs list` shows what you allowed and `clear` revokes all of it.

### How it works

![The parent agent dispatches a task through the local MCP server to Gemini Mac App, reviews the local commit in a separate checkout, and sends failed cases back to the same conversation.](../gemini-app/figures/handoff-en.png)

1. **A separate copy.** The local MCP server copies the committed state of your repository into its own checkout and waits for your approval.
2. **The app you already use.** A Swift driver operates the signed-in Gemini Mac app through macOS Accessibility. That is why no Gemini API key is needed.
3. **A local commit.** Gemini codes, runs sandbox checks and commits in the copy. The server watches Git and the task window to see when the round is done.
4. **A second pair of eyes.** Your agent reviews the diff, runs its own tests and sends failed cases back to the same conversation.

[The full story, with a real rework example (Chinese)](../gemini-app/README.md) · [All tools and settings](../../plugins/gemini-app/README.md#english) · [Security rules](../../plugins/gemini-app/SECURITY.md)

**Without the MCP server,** the [`gemini-mac-worker`](../../skills/gemini-mac-worker/SKILL.md) skill does a similar handoff through your agent's own desktop control.

## 中文

Codex、Claude Code 或 Antigravity 把编码任务交给 Gemini Mac App。Gemini 在仓库的独立副本里写代码、自测并提交，主 Agent 负责审查，有问题就发回去返工。插件不会自动合入或推送。

### 安装

需要 macOS、Git、Node.js 20 或更高版本、Xcode Command Line Tools，以及已打开并登录的 Gemini Mac App。启动 MCP 服务的那个应用还要有 macOS 辅助功能权限。

在本仓库根目录运行下面的命令。客户端是 Codex 或 Antigravity 时，把 `claude` 换成 `codex` 或 `antigravity`。最后的路径换成允许 Gemini 读取的 Git 仓库的完整路径：

```sh
node skills/setup-gemini-app-mcp/scripts/setup.mjs claude /path/to/your-repo
```

脚本会编译驱动、注册服务、安装 `gemini-app` Skill，并检查 9 个工具。完成后重新加载客户端。以后想自检，不带路径再运行一次即可，它不会自己扩大授权范围。

**想让 Agent 替你安装，** 把 [setup-gemini-app-mcp 整个目录](../../skills/setup-gemini-app-mcp) 复制到客户端的技能目录：Codex 用 `~/.codex/skills/`，Claude Code 用 `~/.claude/skills/`，Antigravity 用 `~/.gemini/config/skills/`。重新加载后选择 `/setup-gemini-app-mcp`，在 Codex 里输入 `$setup-gemini-app-mcp`。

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

最后一条命令**只打印配置**。核对后执行打印出的注册命令，再重新加载 Codex。使用 Claude Code 时，把 `codex` 换成 `claude`，在目标项目执行打印出的命令。使用 Antigravity 时，换成 `antigravity`，将输出的 JSON 合并到[已有 MCP 配置](../../plugins/gemini-app/README.md#安装和连接)。

要在 Codex 使用快捷入口，将 [gemini-app 技能目录](../../plugins/gemini-app/skills/gemini-app) 复制到 `~/.codex/skills/`，重新加载 Codex。

</details>

### 使用

打开已授权的仓库，输入 `/` 选择 **Gemini App**，或输入 `$gemini-app`，也可以直接说：

> 用 gemini-app MCP 让 Gemini 写一个统计非空行数的脚本，自测并本地提交。你负责审查代码，独立验证混合换行的输入，把失败用例发回原对话返工。先不要合入或推送。

遇到沙箱里跑不了的测试，或 Gemini 停下却没交有效回执时，任务会以 `needs_parent` 交回主 Agent，由它审查代码、补跑测试。

### 授权时要看什么

> **[Rule One](../../plugins/gemini-app/SECURITY.md)** — 即使只改一个文件，Gemini 也能访问整个提交快照和 Git 元数据。未提交的修改不会随副本共享。每个任务首次派单时，请本人核对当前账号和共享内容，拿不准就拒绝。允许后，该任务的追问和返工不再询问。

**派单时可以继续用其他应用。** 授权窗口出现在屏幕中间，不抢键盘。Gemini 收到文件夹时可能会跳到前台一下，随后会切回你正在用的应用。这段时间不要在 Gemini 里切换对话。如果弹出了文件夹选择窗口，请等它关闭再打字。

也可以让某个项目 30 天内不再弹授权窗口。只对愿意持续共享的项目这样做。在 `plugins/gemini-app` 目录运行 `node scripts/approvals.mjs list` 可以查看已允许的内容，换成 `clear` 则全部撤销。

### 工作原理

![Gemini 在独立副本里提交，Codex 用 7 个外部用例验收，把失败用例发回原对话。](../gemini-app/figures/handoff.png)

1. **独立副本。** 本地 MCP 服务把仓库已提交的内容复制到单独的目录，等你授权。
2. **用你已登录的 App。** Swift 驱动通过 macOS 辅助功能操作 Gemini Mac App，所以不需要 Gemini API Key。
3. **本地提交。** Gemini 在副本里写代码、在沙箱里自测并提交。服务盯着 Git 和任务窗口，判断这一轮是否结束。
4. **换个人验收。** 主 Agent 审查差异，用自己的测试验证，再把失败用例发回原对话。

[完整原理和真实返工案例](../gemini-app/README.md) · [全部工具和设置](../../plugins/gemini-app/README.md) · [安全规则](../../plugins/gemini-app/SECURITY.md)

**不装 MCP 服务时，** 可以用 [`gemini-mac-worker`](../../skills/gemini-mac-worker/SKILL.md) Skill，由主 Agent 自己操作桌面来派单。
