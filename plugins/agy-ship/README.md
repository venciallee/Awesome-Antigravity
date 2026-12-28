# AGY Ship

[English](#english) · [简体中文](#中文)

---

## English

**AGY Ship** is a zero-dependency (Python 3.9+ standard library) Antigravity Agent Plugin that brings four production engineering delivery loops into one cohesive package:

1. **Multi-Agent Code Review & Verification (`/code-review`, `/verify`, `/bug-hunter`)** — Deterministic routing and panel budgeting, 4-angle finder orchestration (including stack-aware Angle D for Go, Android/Kotlin, iOS/Swift, Rust, TypeScript, and AI Agent harnesses), multi-lens verification panels with early settlement, and two-phase buffered inline PR comments with secret redaction.
2. **Persistent Agent Autofix & Dual-Agent Observer (`/autofix`)** — Prompt-injection sanitization for untrusted PR/CI text, deterministic PR owner election, adaptive polling backoff with host-failure circuit breakers, merge-queue tracking, a `Stop` hook for persistent Ralph-loop convergence, and a `PostToolUse` hook feeding a Dual-Agent Observer.
3. **Fail-Closed Ship & `.agy-ship.yml` Approvals (`/ship`, `/approvals`, `/steward`)** — Deterministic v1 policy engine (strict schema, duplicate-key refusal, directory inheritance with `nested: inherit|bypass`, protected-file anti-tamper guard, thread-resolve decision matrix), GraphQL `expectedHeadOid` double-TOCTOU approve/merge client, Watch-Mode shell/PATH/never-edit safety fence, and a drop-in GitHub Actions Required Status Check template with `restore-config` and `untrusted-pr` isolation.
4. **Eval & Hillclimb v2 Self-Improvement (`/self-improve`)** — SHA-256 `HarnessIntegrityGate` (`--approve-harness`, fail-closed exit code 2 on tamper), stratified train/test splitting with held-out isolation, paired-delta 95% Wald CI, build-variance checks, cost-hillclimb adoption gates, `REVIEW.md` 6-branch verdict engine, and CSP-locked offline `report.html` generation.

### Quick Install

Symlink the plugin into Antigravity's plugin directory:

```sh
mkdir -p ~/.gemini/config/plugins
ln -sfn "$(pwd)/plugins/agy-ship" ~/.gemini/config/plugins/agy-ship
```

Verify the installation:

```sh
python3 plugins/agy-ship/runtime/cli.py doctor
```

### Architecture & Layout

```text
plugins/agy-ship/
├── plugin.json                              # Antigravity plugin manifest
├── mcp_config.json                          # Stdio MCP server definition (Python 3.9+)
├── hooks.json                               # Stop (Ralph-loop) + PostToolUse (Dual-Agent Observer)
├── assets/logo.svg
├── runtime/
│   ├── mcp_server.py                        # 9 fail-closed MCP tools over JSON-RPC 2.0 stdio
│   ├── cli.py                               # Unified CLI (review, autofix, approvals, hillclimb, doctor)
│   ├── cr_engine.py                         # Routing, panel scoring, buffered inline comments
│   ├── autofix_engine.py                    # Sanitization, owner election, backoff, Ralph-loop state
│   ├── approvals_engine.py                  # .agy-ship.yml v1 engine, ShipGuardClient, Watch-Mode fence
│   └── hillclimb_engine.py                  # HarnessIntegrityGate, StatsEngine, SafeReportBuilder
├── scripts/
│   ├── stop_hook.py                         # Persistent-loop Stop hook
│   ├── observer_hook.py                     # Dual-Agent PostToolUse event collector
│   └── patch_artifacts.py                   # Incremental patch/diff artifact helper
├── workflows/
│   ├── cr_workflow.py                       # run_workflow 4-angle CR + panel pipeline
│   └── hillclimb_workflow.py                # run_workflow train-only analyzer + hillclimb loop
├── skills/                                  # code-review, verify, bug-hunter, autofix, ship, self-improve
├── agents/                                  # cr-verifier, dual-observer, hillclimb-analyzer
├── templates/                               # REVIEW.md, agy-ship.yml, classifiers, GitHub Actions, hillclimb presets
└── tests/                                   # Stdlib unittest suites
```

### MCP Tools (`runtime/mcp_server.py`)

| Tool | Track | Responsibility |
|---|---|---|
| `agy_cr_route_and_budget` | Code Review | Cell routing, threaded effort, finder budget, ultrareview limits, stack detection |
| `agy_cr_verify_panel` | Code Review | Multi-lens vote parsing, early settlement, tally, severity floor |
| `agy_cr_buffer_inline_comment` | Code Review | Secret-redacted inline comment buffer (`add`, `remove`, `list`, `sanitize`) |
| `agy_autofix_sanitize` | Autofix | Prompt-injection text sanitization and structured CI monitor event building |
| `agy_autofix_elect_and_backoff` | Autofix | Deterministic PR owner election, adaptive tick backoff, host-failure block check |
| `agy_approvals_evaluate` | Ship / Approvals | Strict `.agy-ship.yml` / `.claude/approvals.yml` v1 evaluation (fail-closed) |
| `agy_approvals_watch_guard` | Ship / Approvals | Shell hygiene, env-var fence, PATH checkout-symlink check, never-edit & commit-path guards |
| `agy_hillclimb_gate` | Eval / Hillclimb | SHA-256 harness verify/approve, paired delta, noise floor, build variance, cost & REVIEW.md gates |
| `agy_hillclimb_build_report` | Eval / Hillclimb | `scores.tsv`, `state.json` (`hillclimb/v2`), and CSP-locked offline `report.html` |

### CLI Usage

```sh
python3 plugins/agy-ship/runtime/cli.py doctor
python3 plugins/agy-ship/runtime/cli.py review --diff-lines 180 --files-count 6 --paths cmd/api/main.go
python3 plugins/agy-ship/runtime/cli.py autofix --failures 2 --background
python3 plugins/agy-ship/runtime/cli.py approvals --check-command "git status"
python3 plugins/agy-ship/runtime/cli.py approvals --policy plugins/agy-ship/templates/agy-ship.yml
python3 plugins/agy-ship/runtime/cli.py hillclimb --noise-floor --cases 30 --reps 3
```

### GitHub Required Status Check (Tamper-Proof PR Gate)

Local hooks and plugins cannot prevent someone from pushing directly or editing policy files in a PR branch. Copy `plugins/agy-ship/templates/github-workflows/agy-ship.yml` to `.github/workflows/agy-ship.yml` and `plugins/agy-ship/templates/agy-ship.yml` to `.agy-ship.yml` on your default branch, then mark `agy-ship / approvals` as a Required Status Check in Branch Protection.

### Running Tests

```sh
python3 -m unittest discover -s plugins/agy-ship/tests -v
```

---

## 中文

**AGY Ship** 是一个零第三方依赖（仅使用 Python 3.9+ 标准库）的 Antigravity Agent 插件，将四条工程交付闭环整合为一套可落地的确定性工具与工作流：

1. **多智能体 Code Review 与验证（`/code-review`、`/verify`、`/bug-hunter`）** — 确定性路由与预算分配、四视角并发找 Bug（支持 Go、Android/Kotlin、iOS/Swift、Rust、TypeScript 与 AI Agent Harness 栈感知 Angle D）、多视角验证 Panel 提前收敛，以及带密钥脱敏的两阶段行内评论缓冲。
2. **持久化 Autofix 与双 Agent 观测器（`/autofix`）** — 针对不可信 PR/CI 文本的提示词注入清洗、多会话 PR Owner 确定性选举、自适应轮询退避与主机故障熔断、Merge Queue 追踪，配合 `Stop` Hook（Ralph-loop 收敛）与 `PostToolUse` Hook（Dual-Agent Observer）。
3. **默认阻断的 Ship 与 `.agy-ship.yml` 审批策略（`/ship`、`/approvals`、`/steward`）** — 确定性 v1 策略引擎（严格 Schema、重复键拒绝、目录继承 `nested: inherit|bypass`、受保护文件防篡改、Thread Resolve 决策矩阵）、GraphQL `expectedHeadOid` 双重 TOCTOU 审批/合并护栏、Watch-Mode Shell/PATH/禁止编辑围栏，以及带 `restore-config` 和 `untrusted-pr` 隔离的 GitHub Actions Required Status Check 模板。
4. **Eval 与 Hillclimb v2 自进化（`/self-improve`）** — SHA-256 `HarnessIntegrityGate`（`--approve-harness`，篡改时以退出码 2 强制阻断）、分层划分与 held-out 隔离、配对差值 95% Wald 置信区间、构建方差检测、成本优化三门禁、`REVIEW.md` 六分支裁决树，以及带 CSP 锁定的离线 `report.html` 生成器。

### 快速安装

将插件软链接到 Antigravity 插件目录：

```sh
mkdir -p ~/.gemini/config/plugins
ln -sfn "$(pwd)/plugins/agy-ship" ~/.gemini/config/plugins/agy-ship
```

验证安装状态：

```sh
python3 plugins/agy-ship/runtime/cli.py doctor
```

### 常用命令

```sh
python3 plugins/agy-ship/runtime/cli.py review --diff-lines 180 --files-count 6 --paths cmd/api/main.go
python3 plugins/agy-ship/runtime/cli.py autofix --failures 2 --background
python3 plugins/agy-ship/runtime/cli.py approvals --check-command "git status"
python3 plugins/agy-ship/runtime/cli.py approvals --policy plugins/agy-ship/templates/agy-ship.yml
python3 plugins/agy-ship/runtime/cli.py hillclimb --noise-floor --cases 30 --reps 3
```

### 运行测试

```sh
python3 -m unittest discover -s plugins/agy-ship/tests -v
```
