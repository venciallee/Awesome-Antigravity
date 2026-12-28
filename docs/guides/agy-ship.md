# Review, autofix, ship and self-improve · 代码评审、自动修复、安全合入与自进化

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

**AGY Ship** adds four deterministic engineering workflows to Antigravity: multi-agent Code Review, Persistent Agent Autofix with a Dual-Agent Observer, fail-closed `.agy-ship.yml` Approvals & Watch-Mode PR stewardship, and Eval / Hillclimb v2 self-improvement. It runs on Python 3.9+ with zero third-party packages and includes ready-made presets for **Go, Android (Kotlin/Gradle), iOS (Swift/Xcode), Rust, TypeScript, and AI Agent harnesses, skills, and prompts**.

### Set up

You need Python 3.9 or later (plus `gh` if you work with GitHub pull requests). Run this from the root of this repository:

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-ship" ~/.gemini/config/plugins/agy-ship
```

Reopen Antigravity and verify the plugin:

```sh
python3 plugins/agy-ship/runtime/cli.py doctor
```

**Tamper-proof PR gating (recommended for shared repositories).** A local plugin alone cannot block a direct push or a pull request that edits its own rules. Copy `plugins/agy-ship/templates/agy-ship.yml` to `.agy-ship.yml` and `plugins/agy-ship/templates/github-workflows/agy-ship.yml` to `.github/workflows/agy-ship.yml` on your default branch, then require the `agy-ship / approvals` status check in GitHub Branch Protection.

### Use it

Ask Antigravity for any stage of the delivery loop:

> Review this Go + TypeScript PR against `REVIEW.md`, verify findings with a multi-lens panel, and buffer inline comments without leaking secrets.

> Watch PR #42 and fix failing CI checks, trusted reviewer comments, and merge conflicts under the fail-closed watch fence. Do not auto-merge.

> Evaluate our `.agy-ship.yml` policy for this PR, check Watch-Mode shell and PATH hygiene, and prepare a GraphQL `expectedHeadOid` merge when ready.

> Run a paired-delta Hillclimb v2 round on our `code-review` skill and harness, enforce the SHA-256 harness integrity gate, and generate an offline `report.html`.

**Multi-stack verification.** Pair `/verify` with `go test`, `cargo test`, `npm test`, or the [`mobile-use`](mobile-use.md#english) plugin for live Android emulator and iOS simulator checks before shipping.

**Persistent Agent & Dual-Agent Observer.** The plugin registers two lifecycle hooks in `hooks.json`:
- `Stop` (`scripts/stop_hook.py`): keeps an authorized Ralph-loop autofix pass converging until exit criteria or max iterations are reached, while stopping immediately on tamper or budget exhaustion.
- `PostToolUse` (`scripts/observer_hook.py`): records structured tool observations so the `dual-observer` agent can audit drift, unsafe commands, or stuck loops without interfering with the worker.

**Watch-Mode safety boundaries.** Unattended watch passes never auto-merge, never force-push or rewrite history, never edit protected files (`.agy-ship.yml`, `.claude/**`, `.github/**`, `.mcp.json`, `REVIEW.md`, `AGENTS.md`, `CODEOWNERS`, `.env*`, binaries/shared libraries), and reject shell substitutions, chained writes, or `PATH` symlinks pointing into the checkout.

### How it works

1. **Deterministic MCP server (`runtime/mcp_server.py`).** Exposes 9 fail-closed JSON-RPC 2.0 stdio tools so policy verdicts, panel tallies, text sanitization, backoff intervals, watch guards, SHA-256 harness checks, and paired-delta statistics never rely on model guesswork.
2. **Multi-agent workflows (`workflows/`).** `cr_workflow.py` fans out 4 finder angles (with stack-aware Angle D) and multi-lens verifier panels; `hillclimb_workflow.py` feeds only `train`-split traces to the analyzer so held-out `test` cases stay uncontaminated.
3. **Default-branch CI anchor (`templates/github-workflows/agy-ship.yml`).** Evaluates `.agy-ship.yml` strictly from the default branch, restores 9 sensitive config paths from the trusted base ref (`restore-config`), and strips write/shell tools on untrusted or fork PRs (`untrusted-pr`).
4. **Offline CSP-locked reporting (`SafeReportBuilder`).** Builds `trajectory/scores.tsv`, `state.json` (`hillclimb/v2`), and a single-file `report.html` with strict CSP, formula-injection escaping, string-table deduplication, 24 KB tool-payload clipping, and held-out test transcript redaction.

[Plugin README, tool table and CLI reference](../../plugins/agy-ship/README.md)

## 中文

**AGY Ship** 为 Antigravity 补齐四条确定性工程交付闭环：多智能体 Code Review、持久化 Autofix 与双 Agent 观测器、默认阻断的 `.agy-ship.yml` 审批策略与 Watch-Mode PR 托管，以及 Eval / Hillclimb v2 自进化。运行时仅依赖 Python 3.9+ 标准库，内置面向 **Go、Android（Kotlin/Gradle）、iOS（Swift/Xcode）、Rust、TypeScript 以及 AI Agent Harness / Skill / Prompt** 的模板与预设。

### 安装

需要 Python 3.9 或更高版本（操作 GitHub PR 时需要 `gh`）。在本仓库根目录运行：

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-ship" ~/.gemini/config/plugins/agy-ship
```

重开 Antigravity，然后检查插件健康状态：

```sh
python3 plugins/agy-ship/runtime/cli.py doctor
```

**防篡改 PR 门禁（推荐团队仓库开启）。** 本地插件无法阻止直接推送或在 PR 分支里削弱规则。把 `plugins/agy-ship/templates/agy-ship.yml` 复制为默认分支的 `.agy-ship.yml`，把 `plugins/agy-ship/templates/github-workflows/agy-ship.yml` 复制为 `.github/workflows/agy-ship.yml`，并在 GitHub Branch Protection 中把 `agy-ship / approvals` 设为必过检查。

### 使用

直接向 Antigravity 提出任意阶段的任务：

> 对照 `REVIEW.md` 评审当前 Go + TypeScript PR，用多视角验证 Panel 核实发现的问题，并将行内评论脱敏后写入缓冲。

> 托管 PR #42：在 Watch-Mode 安全围栏下自动修复 CI 失败、可信评审意见和合并冲突，不要自动合并。

> 用 `.agy-ship.yml` 评估当前 PR 的审批状态，检查 Watch-Mode 命令与 PATH 安全，并在就绪后用 GraphQL `expectedHeadOid` 安全合入。

> 对我们的 `code-review` Skill 和 Harness 跑一轮配对差值 Hillclimb v2，校验 SHA-256 Harness 完整性门禁，并生成离线 `report.html`。

**多技术栈运行时验收。** `/verify` 可结合 `go test`、`cargo test`、`npm test`，或与 [`mobile-use`](mobile-use.md#中文) 插件联动，在 Android 模拟器与 iOS 模拟器上完成真机/模拟器回归。

**持久化 Agent 与双 Agent 观测器。** 插件通过 `hooks.json` 挂载两个生命周期 Hook：
- `Stop`（`scripts/stop_hook.py`）：驱动受控的 Ralph-loop 持续收敛，直到满足验收条件或达到最大轮次，发现篡改或超限时立即停止。
- `PostToolUse`（`scripts/observer_hook.py`）：记录结构化工具轨迹，供 `dual-observer` 旁路审计越界行为、命令风险或死循环。

**Watch-Mode 安全边界。** 无人值守托管轮次绝不自动合并、绝不强推或改写历史、绝不修改受保护文件（`.agy-ship.yml`、`.claude/**`、`.github/**`、`.mcp.json`、`REVIEW.md`、`AGENTS.md`、`CODEOWNERS`、`.env*`、二进制/动态库），并拦截命令替换、串行写操作以及指向工作区的 `PATH` 软链接。

### 工作原理

1. **确定性 MCP 服务（`runtime/mcp_server.py`）。** 通过 JSON-RPC 2.0 stdio 提供 9 个默认阻断的工具，把策略裁决、Panel 计票、注入清洗、退避计算、安全围栏、SHA-256 完整性校验和统计检验全部交给确定性代码。
2. **多智能体工作流（`workflows/`）。** `cr_workflow.py` 并发调度 4 视角找 Bug（含语言栈感知的 Angle D）与多视角验证 Panel；`hillclimb_workflow.py` 严格只向分析器暴露 `train` 集轨迹，确保 `test` 集不被污染。
3. **默认分支 CI 锚点（`templates/github-workflows/agy-ship.yml`）。** 始终读取默认分支的 `.agy-ship.yml`，从可信基线恢复 9 类敏感配置文件（`restore-config`），并对 Fork 或外部 PR 移除写/Shell 工具权限（`untrusted-pr`）。
4. **离线 CSP 锁定报告（`SafeReportBuilder`）。** 生成 `trajectory/scores.tsv`、`state.json`（`hillclimb/v2`）与单文件 `report.html`，内置严格 CSP、表格公式注入防护、字符串表去重、24 KB 工具输出截断与测试集轨迹脱敏。

[插件 README、工具列表与 CLI 参考](../../plugins/agy-ship/README.md)
