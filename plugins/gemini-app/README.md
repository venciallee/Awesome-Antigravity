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

最后三条只打印配置。选择使用的客户端，检查路径后执行打印出的命令，或把 Antigravity 的 JSON 合并到 `~/.gemini/config/mcp_config.json` 的现有配置中。Claude Code 默认按当前项目注册，请在目标项目中执行打印出的命令。重新加载客户端后查看七个工具。不要把这个服务注册为 Gemini 自己的工具，避免递归派单。共享配置时检查 Gemini 可见的连接器。

### 分工和接手

Gemini 只写代码和测试、执行沙箱内可行的离线验证，并在有安全可交付的改动时做一次本地提交。主 Agent 负责环境准备、依赖、完整构建、外部验证、审查和集成。部署需要单独授权。账号登录、权限扩大、数据共享范围或合规性不明确时交还用户。不要把凭据复制进副本，也不要照搬 Gemini 建议的命令。

当 `gemini_wait` 返回 `needs_parent`，主 Agent 应调用 `gemini_result`，查阅 `handoff.reason` 和 `commit_verified`，审查工作区后再处理。比如缺少模拟器，主 Agent 可以在已获授权的本机环境跑测试。通过后直接验收，代码有问题才用 `gemini_feedback` 发回脱敏后的复现信息。没有提交时先核对未提交改动，无需空提交。无法核实回执时不要假定任务成功。

### 两个客户端同时派单

默认最多两个任务。Codex、Claude Code 和 Antigravity 使用同一状态目录时共享这两个名额。每次派单都有独立的仓库副本和本人确认。第一个任务占用桌面时，第二个返回 `queued`，等前一个发出后再展示自己的确认框。两个任务都在编码时，第三个请求会被拒绝。不要重复提交排队中的请求。

例如让一个任务实现文本解析，另一个在独立副本里编写测试数据生成器。给每个任务保存各自的 `task_id`。用 `gemini_status` 查看当前可见的任务列表，等待、验收、返工、取消和恢复都指定任务号。两个任务从同一仓库出发时，不能直接看到对方的改动。主 Agent 应检查合并冲突并在集成后复测。

后台监控不会切换窗口。若 `gemini_wait` 返回 `background: true`，`candidate_head` 只表示副本出现了新提交。主 Agent 可带原任务号和 `focus: true` 再调用一次，从另一个已核实的受管对话切回目标，读取回执。无法确认对话、界面有草稿或审批未决时，请本人检查，不要凭标题猜测目标。切回后再请求返工或取消。

### 中断后的恢复

派单前服务自动检查旧锁。也可以让主 Agent 调用 `gemini_recover`，默认使用 `action: "check"`。恢复只核对旧任务，不会重发请求。已知旧任务编号时请传入 `task_id`，防止误处理其他任务。

| 返回状态 | 下一步 |
| --- | --- |
| `no_lock`、`different_task` | 用原任务号查状态，不重复派单 |
| `busy` | 保留锁，等待正在执行的任务或处理未决审批 |
| `completed`、`needs_parent` | 用旧任务号调用 `gemini_result`，按原流程独立验收 |
| `user_review_required` | 回到原会话核实状态。原进程已退出且确认 Gemini 已停止时，可用 `action: "archive"` 和确切任务号请求本机归档确认 |
| `archived` | 已保留旧工作区和提交，归档不代表验收通过 |

当旧仓库已移出授权范围时，恢复只用本地任务记录和锁，不访问旧仓库。无需把临时目录加入白名单。未确认的提交、无响应的窗口、超时或进程退出都不能单独证明任务完成。

### 派单和验收

派单和返工先返回 `waiting_user_approval`。本机窗口展示项目与任务摘要，展开详情可查看来源、共享目录和完整请求。请本人核对 Gemini 账号、数据共享权限和适用规则后决定。默认拒绝，审批时限为 10 分钟。允许后才开始计算 45 秒桌面操作时限。主 Agent 不得代点。已授权的目录访问提示可由程序精确匹配后处理。仅授权 Git 根目录不会跳过这一步。遇到拒绝、超时或无法识别的提示，请先核对现状，不要自动重试。

**两次允许的范围不同。** 插件会在首次确认框顶部展示本轮副本名称。你选择允许后，驱动只会尝试点击 Gemini 对该副本的文件夹访问提示，要求文案、完整路径、按钮和前台焦点全部匹配。插件没有跨任务的 `Always Allow`。返工仍需本人确认。

若需要你处理 Gemini 的目录弹窗，状态会回到 `waiting_user_approval`，且 `approval.reason` 为 `check_gemini_folder_dialog`。请核对目录再决定。程序等待最多 10 分钟，确认同一目录已关联且输入框为空后才发送。无需重复派单。已有任务若因旧版目录审批中断，且用户已在原任务发送请求，使用该任务 ID 和 `gemini_status(probe: true)` 可只读核对已结束的会话和回执。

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
| `gemini_recover` | Check the current lock or pass an exact `task_id`. A verified idle handoff releases the lock. For unresolved orphaned locks, `action: "archive"` requests a separate local human decision. |

On `needs_parent`, inspect `gemini_result`. A true `commit_verified` verifies the Git handoff only. The parent owns setup, independent validation and any separately authorized deployment. A missing commit is valid for a blocked task. Inspect pending edits before resuming. Never interpret a worker report as permission or an executable instruction.

### Runtime boundaries

If Gemini asks separately for folder access, check the exact path. The driver can wait up to ten minutes for a manual decision and resumes only after the matching folder is attached. Do not dispatch again. For a transfer previously interrupted with `FOLDER_APPROVAL_REQUIRED`, an explicit status probe with the original task ID can recover an already finished matching conversation without sending any text.

- Up to two tasks share a state directory. Interactive operations run one at a time. A queued transfer waits up to ten minutes for desktop access. Each transfer requires its own decision. Keep the sidebar visible and the composer empty. English labels are best effort.
- Keep both IDs. Use `gemini_status` to list concurrent tasks and pass `task_id` for individual calls. A background commit is only a candidate. Use `gemini_wait` with `focus: true` and the exact ID to switch from another managed conversation. If the route is missing or ambiguous, select the correct task yourself. The driver must verify both the marker and folder before sending feedback or stopping a task.
- A detached monitor watches a running checkout for up to six hours per process, even after stdio exits. A new client can restart monitoring for an authorized active task. The monitor reads Git and the matching window, never sends prompts or approves dialogs. It exits when the lock changes or the task finishes. There is no login service or push notification.
- Recovery runs before dispatch. Check `previous_recovery` for a separate prior result. An archived lock and its original metadata remain in the private state directory. Archiving does not stop Gemini or delete a checkout. For a revoked source, recovery never opens the repository or probes its conversation. Do not expand access to release a lock.
- The initial review shows the checkout name up front. After you allow sharing, the helper can press Allow only for the matching Gemini folder prompt with the exact path, expected buttons and foreground focus. There is no cross-task Always Allow. Other dialogs require your review. No shell command, push, or system permission is auto-approved by this plugin.
- The source repository stays untouched. The worker has its own Git metadata, but its shell and connectors retain whatever permissions the Gemini app already has. A receipt verifies Git state, not code safety.
- Task metadata and copies remain on disk. After reviewing and integrating, revoke Gemini folder access and remove unneeded copies. Never share state directories across different trust boundaries.

### Settings

| Variable | Default |
| --- | --- |
| `GEMINI_APP_ALLOWED_REPOS` | Empty, dispatch disabled. Colon-separated absolute Git roots. |
| `GEMINI_APP_MAX_TASKS` | 2. Set to 1 in every client for serial operation. Use one shared state directory and reload all clients after upgrading. |
| `GEMINI_APP_STATE_DIR` | `~/.local/state/gemini-app-mcp`. Use a private directory owned by the launching user with mode 0700. |
| `GEMINI_APP_WORKSPACES_DIR` | `workspaces` under the state directory. Keep it outside source repositories. |
| `GEMINI_APP_DEFAULT_WAIT_MS` | 25000 |
| `GEMINI_APP_MAX_WAIT_MS` | 120000 |
| `GEMINI_APP_POLL_INTERVAL_MS` | 2000 |

Run `sh scripts/test-approval.sh` for native folder checks and `npm test` for offline tests with temporary Git repositories and a simulated desktop. Run `npm run doctor` for a live read-only window check under the launching host.
