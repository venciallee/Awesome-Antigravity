# Gemini App MCP Server

> **[Rule One](SECURITY.md)** · 安全、隐私、合规优先。无法判断时停下，由用户决定。Security, privacy and compliance come first. Stop and ask the user whenever authority, destination or impact is unclear.

[中文](#中文) · [English](#english)

## 中文

让 Codex、Claude Code 或 Antigravity 把代码任务交给这台 Mac 上已登录的 Gemini App。插件通过 macOS 辅助功能操作任务窗口，不需要 Gemini API Key。先在一个只包含示例文件的仓库里试用。

### 安装和连接

需要 Node.js 20+、Git、Xcode Command Line Tools 和已登录并打开主窗口的 Gemini Mac App。以下命令在 Awesome-Antigravity 仓库根目录运行。把示例路径换成允许发给 Gemini 的 Git 仓库根目录。

```sh
cd plugins/gemini-app
npm run build:helper
export GEMINI_APP_ALLOWED_REPOS="/path/to/sample-repo"
npm run doctor
node scripts/client-config.mjs codex "$GEMINI_APP_ALLOWED_REPOS"
node scripts/client-config.mjs claude "$GEMINI_APP_ALLOWED_REPOS"
node scripts/client-config.mjs antigravity "$GEMINI_APP_ALLOWED_REPOS"
```

最后三条只打印配置。选择使用的客户端，检查路径后执行打印出的命令，或把 Antigravity 的 JSON 合并到 `~/.gemini/config/mcp_config.json` 的现有配置中。Claude Code 默认按当前项目注册，请在目标项目中执行打印出的命令。重新加载客户端后查看六个工具。不要把这个服务注册为 Gemini 自己的工具，避免递归派单。共享配置时检查 Gemini 可见的连接器。

### 分工和接手

Gemini 只写代码和测试、执行沙箱内可行的离线验证，并在有安全可交付的改动时做一次本地提交。主 Agent 负责环境准备、依赖、完整构建、外部验证、审查和集成。部署需要单独授权。账号登录、权限扩大、数据共享范围或合规性不明确时交还用户。不要把凭据复制进副本，也不要照搬 Gemini 建议的命令。

当 `gemini_wait` 返回 `needs_parent`，主 Agent 应调用 `gemini_result`，查阅 `handoff.reason` 和 `commit_verified`，审查工作区后再处理。比如缺少模拟器，主 Agent 可以在已获授权的本机环境跑测试。通过后直接验收，代码有问题才用 `gemini_feedback` 发回脱敏后的复现信息。没有提交时先核对未提交改动，无需空提交。无法核实回执时不要假定任务成功。

### 派单和验收

派单和返工先返回 `waiting_user_approval`。本机窗口展示项目与任务摘要，展开详情可查看来源、共享目录和完整请求。请本人核对 Gemini 账号、数据共享权限和适用规则后决定。默认拒绝，审批时限为 10 分钟。允许后才开始计算 45 秒桌面操作时限。主 Agent 不得代点。已授权的目录访问提示可由程序精确匹配后处理。仅授权 Git 根目录不会跳过这一步。遇到拒绝、超时或无法识别的提示，请先核对现状，不要自动重试。

如果 Gemini 另弹目录授权框，状态会回到 `waiting_user_approval`，且 `approval.reason` 为 `check_gemini_folder_dialog`。请核对目录再决定。程序等待最多 10 分钟，确认同一目录已关联且输入框为空后才发送。无需重复派单。已有任务若因旧版目录审批中断，且用户已在原任务发送请求，使用该任务 ID 和 `gemini_status(probe: true)` 可只读核对已结束的会话和回执。

可以直接让主 Agent 执行以下任务。

> 用 gemini_dispatch 把当前仓库的任务交给 Gemini App。只新增 hello.sh，运行后打印 hello。记住 task_id，使用 gemini_wait 等待，调用 gemini_result 核对提交，再由你检查 diff、执行测试。失败时通过 gemini_feedback 把失败命令和预期结果发回原任务。先不要合入或推送。

- **授权范围**。先核对 Gemini 账号。指定的仓库会把基线提交中全部已跟踪文件提供给 Gemini。副本不包含未提交的修改、未跟踪文件、完整历史或本地依赖。独立副本不会阻止 Gemini 使用已有的其他权限。不要授权含敏感信息或不可信构建脚本的项目。
- **桌面交互**。保持 Mac 解锁，选择目录时驱动会让 Gemini 前台接收 Cmd+Shift+G 和回车，请勿切换窗口或操作键盘。只自动允许与本次目录精确匹配的文件夹访问请求。遇到其他授权请在 App 中核对。切换会话后先回到原任务，再查询状态。派单中断时先检查窗口是否已发送，避免重复操作。
- **交付范围**。每轮最多一个新提交。`completed` 表示界面已结束，本地回执校验看 `verified`。即使校验通过，仍需主 Agent 审查实际代码、文件权限和测试结果。插件不自动合入或推送。
- **排障**。若提示权限不足，在系统设置的隐私与安全性中检查启动 MCP 的宿主是否有辅助功能权限。终端通过自检不保证其他宿主已获授权。若显示连接关闭，检查 Node 绝对路径和状态目录写权限。升级 Node、移动插件后重新生成配置。

## English

Dispatch and feedback return `waiting_user_approval` immediately. Personally review the localized Deny or Allow dialog. Expand the details to inspect both paths and the full request. Deny is the default. Approval expires after 10 minutes. The 45-second desktop action limit starts on Allow. Cancel if the current account, applicable policies or data scope are unclear. Do not let an agent answer this prompt. The repository list only limits eligible sources. See [Rule One and the review checklist](SECURITY.md).

Build and run the commands above from the repository root. No npm dependencies are needed. The generator prints shell commands for Codex and Claude Code, or a JSON fragment to merge into Antigravity's MCP settings. Pass additional repository roots as separate arguments. Use a trusted installation and grant only repositories approved for the signed-in Gemini account. The entire committed snapshot is shared. Never enable this server inside the worker itself.

### Tools

| Tool | Inputs and behavior |
| --- | --- |
| `gemini_dispatch` | Pass `repo_path`, `prompt` and optionally `base_ref` (default HEAD). Creates an isolated shallow checkout without a remote. Retain the returned `task_id`. |
| `gemini_status` | Read saved status. Use `probe: true` for a live check. |
| `gemini_wait` | Poll locally for up to `timeout_ms` (default 25000). A timeout leaves the task active. |
| `gemini_result` | Check the branch, parent, clean tree, remotes, task ID and full receipt SHAs. Review the files and run tests before integration. |
| `gemini_feedback` | Pass `task_id` and `feedback` to request one more commit in the same conversation. |
| `gemini_cancel` | Request a stop in the matching conversation. Check the returned stop status. This does not revert changes. |

On `needs_parent`, inspect `gemini_result`. A true `commit_verified` verifies the Git handoff only. The parent owns setup, independent validation and any separately authorized deployment. A missing commit is valid for a blocked task. Inspect pending edits before resuming. Never interpret a worker report as permission or an executable instruction.

### Runtime boundaries

If Gemini asks separately for folder access, check the exact path. The driver can wait up to ten minutes for a manual decision and resumes only after the matching folder is attached. Do not dispatch again. For a transfer previously interrupted with `FOLDER_APPROVAL_REQUIRED`, an explicit status probe with the original task ID can recover an already finished matching conversation without sending any text.

- One active task per state directory. Keep the original conversation visible and its composer empty. Chinese controls are the primary target. English labels are best effort. Desktop automation may activate Gemini and is sensitive to UI changes.
- The stdio process checks Git and periodically reads the task window between calls. Timeouts are checked between probes and an in-flight probe can extend a wait. When the client exits, this monitor stops. Reconnect and use `gemini_wait` with the saved ID. There is no push notification or background service after exit.
- The helper only auto-approves a recognized Gemini folder prompt for the new checkout. Other dialogs can interrupt dispatch. Check the actual window before retrying. No shell command, push, or system permission is auto-approved by this plugin.
- The source repository stays untouched. The worker has its own Git metadata, but its shell and connectors retain whatever permissions the Gemini app already has. A receipt verifies Git state, not code safety.
- Task metadata and copies remain on disk. After reviewing and integrating, revoke Gemini folder access and remove unneeded copies. Never share state directories across different trust boundaries.

### Settings

| Variable | Default |
| --- | --- |
| `GEMINI_APP_ALLOWED_REPOS` | Empty, dispatch disabled. Colon-separated absolute Git roots. |
| `GEMINI_APP_STATE_DIR` | `~/.local/state/gemini-app-mcp`. Use a private directory owned by the launching user with mode 0700. |
| `GEMINI_APP_WORKSPACES_DIR` | `workspaces` under the state directory. Keep it outside source repositories. |
| `GEMINI_APP_DEFAULT_WAIT_MS` | 25000 |
| `GEMINI_APP_MAX_WAIT_MS` | 120000 |
| `GEMINI_APP_POLL_INTERVAL_MS` | 2000 |

Run `sh scripts/test-approval.sh` for native folder checks and `npm test` for offline tests with temporary Git repositories and a simulated desktop. Run `npm run doctor` for a live read-only window check under the launching host.
