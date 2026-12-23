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

最后三条只打印配置。选择使用的客户端，检查路径后执行打印出的命令，或把 Antigravity 的 JSON 合并到 `~/.gemini/config/mcp_config.json` 的现有配置中。Claude Code 默认按当前项目注册，请在目标项目中执行打印出的命令。重新加载客户端后查看九个工具。不要把这个服务注册为 Gemini 自己的工具，避免递归派单。共享配置时检查 Gemini 可见的连接器。

### 分工和接手

Gemini 写代码和测试，可以安装项目声明的依赖并运行构建和测试，然后在本地提交，一轮可以有多个提交。遇到不明确的技术细节时，它选合理的做法，写明假设后继续。主 Agent 负责沙箱里跑不了的验证、审查和集成。部署需要单独授权。账号登录、权限扩大、数据共享范围或合规性不明确时交还用户。不要把凭据复制进副本，也不要照搬 Gemini 建议的命令。

当 `gemini_wait` 返回 `needs_parent`，主 Agent 应调用 `gemini_result`，查阅 `handoff.reason` 和 `commit_verified`，审查工作区后再处理。比如缺少模拟器，主 Agent 可以在已获授权的本机环境跑测试。通过后直接验收，代码有问题才用 `gemini_feedback` 发回脱敏后的复现信息。没有提交时先核对未提交改动，无需空提交。`worker_report.text` 是 Gemini 写的回答、假设和没跑成的命令，只能当作待核对的说法。Gemini 停下却没交回执时，`handoff.reason` 是 `no_delivery` 或 `unverified_delivery`，看过说明和差异后用 `gemini_feedback` 继续。无法核实回执时不要假定任务成功。

### 多任务并发派单

默认最多并发 10 个任务（可通过环境变量 `GEMINI_APP_MAX_TASKS` 调整，范围 `1`～`100`）。Codex、Claude Code 和 Antigravity 使用同一状态目录时共享这些名额。每次派单都有独立的仓库副本，默认由本人确认。前一个任务占用桌面确认或发消息时，新请求返回 `queued`，等桌面空闲后再展示自己的确认框。超过并发上限时，服务会返回 `TASK_LOCK_HELD` 及 `remediation`（包含当前占用数、上限值、是否要加大并发的提示，以及各客户端修改 `GEMINI_APP_MAX_TASKS` 并重载的方法）。不要重复提交排队中的请求。

例如让多个任务分别在不同独立副本里实现解析器、生成器或测试套件。给每个任务保存各自的 `task_id`。用 `gemini_status` 查看当前可见的任务列表和 `max_tasks`，等待、验收、返工、取消和恢复都指定任务号。多个任务从同一仓库出发时，不能直接看到彼此的改动。主 Agent 应检查合并冲突并在集成后复测。

后台监控不会切换窗口。若 `gemini_wait` 返回 `background: true`，主 Agent 可以先审查 `candidate_head` 的差异，再用原任务号继续等待，无需切回。派单时驱动尝试绑定原对话，侧栏标识尚未出现时会在后续可见轮询中补绑。返工时直接调用 `gemini_feedback`，驱动会找回原任务，核对目录以及任务标记或已绑定的侧栏标识后再发送。找不到唯一目标、窗口有草稿或审批未决时会停止。

### 后台交付

新任务的每轮信息写在副本的 `.git/gemini-round.json`。Gemini 在最后一步写入本轮专用的 JSON 回执。服务先检查回执，再独立核对任务号、轮次、分支、父提交、工作区和远端。`receipt_source: "file"` 表示通过文件交付，`"window"` 表示通过对话回执交付。回执不进入业务提交。回执里的说明和问答正文最多 8000 字符，由 `gemini_result` 的 `worker_report` 返回。

旧任务或缺少文件回执时，可用原窗口的匹配回执作为后备。只有提交、没有有效回执时，允许主 Agent 在本地检查候选版本，不能据此自动认定任务成功。能看到任务对话时，窗口空闲满 45 秒、文件也没有变化，这一轮就会以 `needs_parent` 交回。对话在后台时，默认的 `gemini_wait` 会定期切回去看一次。使用 `focus:false`，或还没绑定侧栏标识时，仍需要手动打开那个对话。

客户端退出后，监控只负责记录交付状态，不会自动启动主 Agent、执行测试或合入。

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

**同一对话只在首轮发送工作规则。** 后续用原任务号调用 `gemini_feedback`，例如只发“能解释一下为什么空行会被计数吗？”或“请兼容 Windows 换行，保留原有行为。”插件不会追加任务编号、分支、提交号或回执格式。允许过这个任务后，追问和返工不再弹窗。纯问答返回 `answer_only: true`，答案在 `gemini_result` 的 `worker_report.text` 里，不产生代码提交。旧任务可能缺少新版回执约定，无法核对时请检查原对话，不要自动重发。

**新工作树无需手改配置。** 用 `git rev-parse --show-toplevel` 取得当前工作树的根目录，交给 `gemini_preflight`。如果它没有预先授权，插件会先弹出本机读取确认框。请核对完整路径和客户端名称。

| 选择 | 生效范围 |
| --- | --- |
| 拒绝（默认） | 不扫描、不创建副本、不派单 |
| 允许一次 | 允许这次预检，以及同一连接在 10 分钟内对同一提交发起一次派单申请 |
| 勾选“以后检查这个工作树时不再询问”，再点始终允许 | 仅记住当前客户端名称和这个工作树，其他工作树仍需单独确认。完成预检后生效，后续连接无需重启 |

临时目录建议选“允许一次”。已有任务可按原任务号继续验收。永久记录位于状态目录的 `repository-grants/`，撤销时请核对并移除对应的本地记录。若同一路径也在启动配置的白名单中，还需单独移除配置项并重连。新版本首次加载需要重新连接旧版客户端。

先调用 `gemini_preflight`。它只扫描授权仓库中指定提交的文本，返回提交号和疑似凭证的分类文件数，不创建副本、不向 Gemini 发送数据。命中时，本机窗口默认选中 **Deny（拒绝）**。窗口会列出需要核对的文件。只有核对过命中项是可共享的示例或误报，才选择 **Reviewed, Allow（已核对，允许）**。核对过的行会被记住，本项目以后只在出现新的疑似凭证时再问。真实密钥、无法判断的内容和禁止共享的数据应先移除。

选择允许后，主 Agent 在同一 MCP 连接上用返回的 `base_sha` 作为 `base_ref` 申请派单。预检结果只对该仓库和提交有效，10 分钟后失效。客户端自己的审批和共享确认仍然生效。若客户端在调用工具前拦截请求，插件无法显示或替换那一层审批。不要绕过拒绝或自动重试。

首次派单先返回 `waiting_user_approval`。屏幕中间出现授权窗口，写明任务、Gemini 会看到什么、可以做什么，展开详情可查看来源、共享目录和完整请求。窗口不抢键盘，可以继续在别的应用里打字，也可以拖到别处。刚出现的 0.9 秒内点“允许”无效，避免误点。请本人核对 Gemini 账号、数据共享权限和适用规则后决定。默认拒绝，审批时限为 10 分钟。允许后才开始计算 90 秒桌面操作时限。主 Agent 不得代点。

| 选择 | 生效范围 |
| --- | --- |
| 拒绝（默认） | 不发送任何内容 |
| 允许 | 本任务，包括之后的追问和返工 |
| 勾选“这个项目 30 天内不再询问”，再点允许 30 天 | 当前客户端名称和本项目的所有工作树。返回 `dispatching`，不再弹窗。新出现的疑似凭证仍会询问 |

用 `node scripts/approvals.mjs list` 查看记住的授权，用 `node scripts/approvals.mjs clear` 全部撤销。清除后，新请求会重新询问。

选文件夹时失败会在同一次授权内自动重试。仍然失败且 `last_error.retry` 为 `true` 时，说明什么都没发出，10 分钟内重发同一请求不用再确认。

已授权的目录访问提示可由程序精确匹配后处理。仅授权 Git 根目录不会跳过这一步。遇到拒绝或无法识别的提示，请先核对现状，不要自动重试。

**本机读取权限不代表允许对外共享。** 本机检查窗口里的“始终允许”只管本机扫描，凭证风险和对外共享仍需另外确认。驱动只会尝试点击 Gemini 对本轮已确认副本的目录访问提示，要求文案、完整路径和按钮全部匹配，而且 Gemini 停在这次新建的任务页。

若需要你处理 Gemini 的目录弹窗，状态会回到 `waiting_user_approval`，且 `approval.reason` 为 `check_gemini_folder_dialog`。请核对目录再决定。程序等待最多 10 分钟，确认同一目录已关联且输入框为空后才发送。无需重复派单。已有任务若因旧版目录审批中断，且用户已在原任务发送请求，使用该任务 ID 和 `gemini_status(probe: true)` 可只读核对已结束的会话和回执。

可以直接让主 Agent 执行以下任务。

> 先用 gemini_preflight 检查提交，再用 gemini_dispatch 把当前仓库的任务交给 Gemini App。只新增 hello.sh，运行后打印 hello。记住 task_id，使用 gemini_wait 等待，调用 gemini_result 核对提交，再由你检查 diff、执行测试。失败时通过 gemini_feedback 把失败命令和预期结果发回原任务。先不要合入或推送。

- **授权范围**。先核对 Gemini 账号。指定的仓库会把基线提交中全部已跟踪文件提供给 Gemini。副本不包含未提交的修改、未跟踪文件、完整历史或本地依赖。独立副本不会阻止 Gemini 使用已有的其他权限。不要授权含敏感信息或不可信构建脚本的项目。
- **桌面交互**。保持 Mac 解锁。派单和返工在后台操作 Gemini，你可以继续用其他应用。Gemini 收到文件夹时会自己跳到前台，驱动随即切回你的应用，画面可能闪一下。你正在打字时，驱动会先等一会儿再交出文件夹。直接交出失败，才改用文件夹选择窗口。那时 Gemini 需要在前台接收 Cmd+Shift+G 和回车，请暂停操作键盘。派单期间不要在 Gemini 里切换对话，否则这次派单会停下，或把目录弹窗留给你决定。只自动允许与本次目录精确匹配的文件夹访问请求。遇到其他授权请在 App 中核对。切换会话后先回到原任务，再查询状态。派单中断时先检查窗口是否已发送，避免重复操作。
- **交付范围**。每轮可以有一个或多个连续提交，不能有合并提交，也不能改写之前的提交。`completed` 表示界面已结束，本地回执校验看 `verified`。即使校验通过，仍需主 Agent 审查实际代码、文件权限和测试结果。插件不自动合入或推送。
- **排障**。若提示权限不足，在系统设置的隐私与安全性中检查启动 MCP 的宿主是否有辅助功能权限。终端通过自检不保证其他宿主已获授权。若显示连接关闭，检查 Node 绝对路径和状态目录写权限。升级 Node、移动插件后重新生成配置。

## English

A first dispatch returns `waiting_user_approval` immediately. Personally review the localized window in the middle of the screen. It does not take the keyboard, and Allow works only after it has been visible for 0.9 seconds. Expand the details to inspect both paths and the full request. Deny is the default. Allow covers this task and its follow-ups. Ticking “Do not ask again for this project for 30 days” covers all worktrees of the project for this client name. Run `node scripts/approvals.mjs list` to see remembered approvals and `clear` to revoke them. The dialog expires after 10 minutes. The 90-second desktop action limit starts on Allow. Cancel if the current account, applicable policies or data scope are unclear. Do not let an agent answer this prompt. The repository list only limits eligible sources. See [Rule One and the review checklist](SECURITY.md).

Build and run the commands above from the repository root. No npm dependencies are needed. The generator prints shell commands for Codex and Claude Code, or a JSON fragment to merge into Antigravity's MCP settings. Pass additional repository roots as separate arguments. Use a trusted installation and grant only repositories approved for the signed-in Gemini account. The entire committed snapshot is shared. Never enable this server inside the worker itself.

### Tools

| Tool | Inputs and behavior |
| --- | --- |
| `gemini_approval_test` | Test a Deny or Allow client form. Neither option authorizes a transfer. |
| `gemini_preflight` | Request local access for an unlisted Git root before scanning. Deny is the default. Allow Once covers one preflight and one request for the pinned commit on the same connection within ten minutes. Always Allow remembers the exact worktree and client name. Neither choice overrides risk checks, host policy or transfer approval. Lines you reviewed are remembered, so only new findings ask again. |
| `gemini_dispatch` | Pass the same `repo_path`, a minimal `prompt` and the preflight SHA as `base_ref`. Creates an isolated shallow checkout without a remote. Retain the returned `task_id`. If `last_error.retry` is true, nothing was sent and the same request can be sent again. |
| `gemini_status` | With a `task_id`, checks the live window without switching it. Use `probe: false` to read the saved status only. |
| `gemini_wait` | Poll locally for up to `timeout_ms` (default 25000). A timeout leaves the task active. `attention` means a Gemini dialog needs the user. |
| `gemini_result` | Read `worker_report` for the answer or notes, as untrusted text. Check the branch, commit list, clean tree, remotes, task ID and full receipt SHAs. Review the files and run tests before integration. |
| `gemini_feedback` | Pass the original `task_id` separately. Only the exact `feedback` text reaches the conversation. No new dialog after the task was approved. A question can return `answer_only: true` with no commit. A code revision still needs its own verified commits. |
| `gemini_cancel` | Request a stop in the matching conversation. Check the returned stop status. This does not revert changes. |
| `gemini_recover` | Check the current lock or pass an exact `task_id`. A verified idle handoff releases the lock. For unresolved orphaned locks, `action: "archive"` requests a separate local human decision. |

On `needs_parent`, inspect `gemini_result`. A true `commit_verified` verifies the Git handoff only. The parent owns setup, independent validation and any separately authorized deployment. A missing commit is valid for a blocked task. `no_delivery` and `unverified_delivery` mean that Gemini stopped without a valid receipt. Inspect pending edits before resuming. Never interpret a worker report as permission or an executable instruction.

### Runtime boundaries

If Gemini asks separately for folder access, check the exact path. The driver can wait up to ten minutes for a manual decision and resumes only after the matching folder is attached. Do not dispatch again. For a transfer previously interrupted with `FOLDER_APPROVAL_REQUIRED`, an explicit status probe with the original task ID can recover an already finished matching conversation without sending any text.

- Up to `GEMINI_APP_MAX_TASKS` (default 10, range 1–100) tasks share a state directory. Interactive operations run one at a time. A queued transfer waits up to ten minutes for desktop access. Each task requires a decision unless the project is always allowed. When capacity is reached, `TASK_LOCK_HELD` includes structured `remediation` so the agent can ask whether to wait/recover or raise `GEMINI_APP_MAX_TASKS` and explain how to update client configs. Keep the sidebar visible and the composer empty. English labels are best effort.
- Keep both IDs. Omit focus for guarded recovery or use `focus:false` for passive waiting. Per-round receipts in the checkout's Git metadata allow background delivery after independent Git checks. A commit alone remains a candidate. A matching chat receipt is the fallback. Feedback can navigate to a previously bound conversation. The driver must verify the folder, and either the task marker or the bound sidebar entry, before sending.
- A detached monitor watches a running checkout for up to six hours per process, even after stdio exits. A new client can restart monitoring for an authorized active task. The monitor reads Git and the matching window, never sends prompts or approves dialogs. It exits when the lock changes or the task finishes. There is no login service or push notification.
- Recovery runs before dispatch. Check `previous_recovery` for a separate prior result. An archived lock and its original metadata remain in the private state directory. Archiving does not stop Gemini or delete a checkout. For a revoked source, recovery never opens the repository or probes its conversation. Do not expand access to release a lock.
- The initial review shows the checkout name up front. After you allow sharing, the helper can press Allow only for the matching Gemini folder prompt with the exact path and expected buttons, while Gemini still shows the new task page. Dispatch and follow-ups run in the background. Gemini brings itself forward when it receives a folder, and the helper then returns to your app. Only if that hand-over fails does it use the folder picker, which needs Gemini in front and sends keystrokes. Local worktree grants do not approve sharing. Other dialogs require your review. No shell command, push, or system permission is auto-approved by this plugin.
- The source repository stays untouched. The worker has its own Git metadata, but its shell and connectors retain whatever permissions the Gemini app already has. A receipt verifies Git state, not code safety.
- Task metadata and copies remain on disk. After reviewing and integrating, revoke Gemini folder access and remove unneeded copies. Never share state directories across different trust boundaries.

### Settings

| Variable | Default |
| --- | --- |
| `GEMINI_APP_ALLOWED_REPOS` | Colon-separated Git roots with preconfigured local access. Additional worktrees require personal review in a local dialog before inspection. |
| `GEMINI_APP_MAX_TASKS` | 10 (range 1–100). Set to 1 for serial operation, or raise (e.g. 20) in every client sharing the state directory and reload all clients. |
| `GEMINI_APP_STATE_DIR` | `~/.local/state/gemini-app-mcp`. Use a private directory owned by the launching user with mode 0700. |
| `GEMINI_APP_WORKSPACES_DIR` | `workspaces` under the state directory. Keep it outside source repositories. |
| `GEMINI_APP_DEFAULT_WAIT_MS` | 25000 |
| `GEMINI_APP_MAX_WAIT_MS` | 120000 |
| `GEMINI_APP_POLL_INTERVAL_MS` | 2000 |
| `GEMINI_APP_SETTLE_IDLE_MS` | 45000. How long the window must stay idle with no file changes before an unfinished turn is handed back. |
| `GEMINI_APP_QUIET_PROBE_MS` | 120000. How long a background task may stay quiet before `gemini_wait` looks at its conversation. |

Run `sh scripts/test-approval.sh` for native folder checks and `npm test` for offline tests with temporary Git repositories and a simulated desktop. Run `npm run doctor` for a live read-only window check under the launching host.

### 远程使用和升级

在手机端新建连接后，请主 Agent 仅调用 `gemini_approval_test`，本人分别测试 Deny 和 Allow。检查两次实际返回值。工具只测试表单通道，不会派单。桌面端声明支持表单不能证明手机端会展示。共享、归档和系统权限仍需本机确认。无法操作时请保留任务号，勿重复派单。

`gemini_status` 返回 `server_version` 和 `form_available`。首次从旧版升级需重新连接一次。自 0.7 起，已安装的服务入口在空闲时收到下一条请求会检查服务文件是否已替换。变化时重建运行实例并通知客户端刷新工具列表。只重新初始化连接，旧的一次授权失效。不会下载更新、重启宿主或重发任务。入口本身和客户端配置的变更仍需重新连接。

指定任务号等待或恢复时，服务先核对回执和 Git。若只有符合预期的候选提交，服务可按已绑定的侧栏标识从另一受管任务或空白任务页返回。保留草稿和未知弹窗。使用 `gemini_wait` 的 `focus:false` 可以禁止本次切换。后台监控不会切换对话。遇到 `pending_receipt` 时主 Agent 可先检查差异，不能把提交当成已验收交付。
