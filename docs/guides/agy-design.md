# Design UI, mobile UE and decks locally · 本地画移动端 UE、前端与 PPT 设计稿

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

<img src="../showcase/agy-design.en.png" width="400" alt="Illustration: Antigravity opens a local multi-board canvas with connected iOS screens, live Tweaks sliders, passing WCAG checks, and PPTX, Figma and Handoff exports">

AGY Design turns Antigravity into a local multi-board design studio. You co-author your project's UE specification, draw mobile UE, web apps, decks, documents and 3D scenes on an interactive canvas in the side pane, run automated visual checks, and export to editable PPTX, PDF, Figma or developer handoff. Everything stays on your machine in `<workspace>/.design/` with no cloud backend.

### Set up

You need Node.js 22 or later (for building and full runtime support). Run this from the root of this repository:

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-design" ~/.gemini/config/plugins/agy-design
```

Reopen Antigravity and ask it to run `design_doctor`. The plugin runs from this folder, so keep the folder where it is.

**Optional local engines.** Core design, canvas editing, static checks and native editable PPTX work with Node.js alone. Two optional tools unlock extra capabilities if installed on your machine:

- **Chrome or Chromium** (or set `CHROME_PATH`): unlocks full headless CDP visual probes (real layout overlap, rendered contrast, accessibility tree), screenshot PPTX, vector PDF and contact sheets.
- **Blender (`blender` in `PATH`)**: unlocks procedural `.glb` meshes and Cycles/EEVEE studio renders. Without Blender, 3D scenes fall back automatically to pure Three.js previews inside the canvas.

### Use it

Start with a quick prompt—or co-author your project's own UE spec first:

> Help me create a custom UE spec for this project starting from `custom-blank`, pick a clean palette from the 30 WCAG-verified palettes, and design a 3-screen iOS onboarding flow with clickable hotspots.

> Index this repo's Tailwind tokens, explore 3 distinct directions for our settings workspace with a live Tweaks panel, and run `design_probe` to check contrast and touch targets.

> Build a 6-slide `1280×720` product architecture deck, review it in the canvas, and export both an editable `.pptx` and a developer handoff bundle.

> Create an interactive 3D hero showcase scene on the canvas and render a studio preview.

**Co-author your UE spec, layouts, tables and typography.** Instead of forcing a generic theme, start from `templates/ue-spec/custom-blank.template.json` (or the iOS, Android, Web and MiniProgram starter templates), mix in any of the 30 WCAG 2.2 AA verified Light/Dark palettes (`color-palettes-30.json`), pick from 12 `@container`-driven layout archetypes (`layout-archetypes-12.json`), apply the 3-archetype table system (`tables-3-archetypes.css`: `editorial-open` chromeless booktabs, `saas-operational` sticky hairline, or `editable-grid`) and 4 modular type scales with Latin-first CJK mixed typography (`typography-scales-cjk.css`), or layer any of the **10 built-in Design Packs** (5 platform packs + 5 aesthetic packs including `minimal-workbench` and `warm-async-workspace`).

**Edit without spending model tokens.** Use the canvas **Tweaks** panel to adjust spacing, radius, contrast or layout density live on the artboard. Shared `<ag-part>` partials and `<ag-icon>` SVGs expand at compile time across the canvas, probes and exports, so one component edit propagates cleanly across every screen.

**Review, freeze and compare.** Open the side-pane canvas or the full-page **Library** view (`global` entrypoint) to search across projects, switch between 4 diff modes (Side-by-Side, Split Curtain, Onion-Skin, Pixel Heatmap plus `data-ue-id` structural diff), and pin inline comments. Marking a board `approved` freezes it against accidental overwrites; branch it in one click when iterating.

**Automated checks & 9 export formats.** `design_probe` enforces 10 deterministic layout/hierarchy/CJK guardrails plus 9 table guardrails (`TABLE-01`..`TABLE-08` and variant-aware `TABLE-OPEN-01` for chromeless open tables, opaque sticky layers, right-aligned `tabular-nums`, touch-safe row actions and `1.35×` zoom resilience) alongside contrast and touch-target audits. Export directly to native editable PPTX, screenshot PPTX with speaker notes, print-ready vector PDF, single-file offline HTML, a zero-server stakeholder review bundle (with comment round-trip via `design_import_review_feedback`), a developer handoff bundle (`.design/handoff/`), layered Figma SVG, an idempotent local Figma Plugin Bridge IR (`figma-bridge/`, works on Figma's free plan), or 3D Three.js / Blender renders.

**Privacy and Git hygiene.** All files stay in `<workspace>/.design/`. The plugin auto-scaffolds `.design/.gitignore` to keep local camera state in `.local/session.json` out of Git, shards Format v2 metadata per board to avoid merge conflicts, and runs `design_privacy_scan` to catch secrets, personal paths or PII before sharing.

### How it works

1. **Antigravity calls a local MCP server.** The plugin bundles a zero-cloud stdio MCP server (`runtime/dist/mcp-server.js`) with 33 `design_*` tools covering specs, token indexing, board CRUD, components, probes, lifecycle freezes, releases, GC, privacy scans and exports.
2. **Codebase tokens stay in sync.** A deterministic scanner reads Tailwind CSS, CSS/SCSS/Less variables, SwiftUI, Jetpack Compose / Android XML, Flutter and MiniProgram styles into W3C DTCG `.design/tokens.json` and `.design/DESIGN.md`, and flags drift in `.design/DESIGN-SYNC.md`.
3. **You design on an offline canvas.** The bundled MCP App (`ui://agy-design/canvas.html`) renders Shadow DOM artboards with 11 zero-CDN starter components (iOS, Android, MiniProgram, responsive web, flow canvas, deck, print doc, motion, 3D and Tweaks), spatial culling and flow arrows.
4. **Checks and exports run deterministically.** `design_probe` combines static/pack rules with optional Chromium CDP audits, and `design_export` generates editable OOXML PPTX, PDF, offline HTML, Figma IR or handoff packages locally.

[All tools, workspace layout and troubleshooting](../../plugins/agy-design/README.md#english)

## 中文

<img src="../showcase/agy-design.zh.png" width="400" alt="示意图：Antigravity 打开本地多画板画布，展示连线的 iOS 界面、实时 Tweaks 滑块、通过的 WCAG 检查以及 PPTX、Figma 和 Handoff 导出">

AGY Design 把 Antigravity 变成一个本地多画板设计工作室。你可以和 Agent 共同制定项目的 UE 规范，在侧栏画布上画移动端 UE、Web 前端、PPT 演示文稿、打印文档和 3D 场景，跑自动视觉检查，再导出为可编辑 PPTX、PDF、Figma 或研发交付包。所有文件都保存在本机的 `<workspace>/.design/` 目录，不依赖云端服务。

### 安装

需要 Node.js 22 或更高版本。在本仓库根目录运行：

```sh
mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-design" ~/.gemini/config/plugins/agy-design
```

重开 Antigravity，让它运行 `design_doctor`。插件直接从这个目录运行，装好后不要移动它。

**可选的本地引擎。** 只装 Node.js 就能用核心画板、实时编辑、静态检查和原生可编辑 PPTX 导出。如果本机装了下面两个工具，会自动解锁更多能力：

- **Chrome 或 Chromium**（或设置 `CHROME_PATH`）：解锁完整的无头 CDP 视觉检查（真实重叠、渲染对比度、无障碍树）、截图版 PPTX、矢量 PDF 和拼图预览。
- **Blender（`PATH` 中有 `blender`）**：解锁程序化 `.glb` 建模与 Cycles/EEVEE 棚拍渲染；未安装时 3D 场景会自动降级为画布内纯 Three.js 预览。

### 使用

可以直接提需求，也可以先一起定好项目的 UE 规范：

> 从 `custom-blank` 开始帮我制定本项目的 UE 规范，从 30 套 WCAG 色板里挑一套配色，画一个 3 屏可点击的 iOS 引导流程。

> 扫描这个仓库的 Tailwind Design Tokens，为设置页探索 3 个视觉方向并带上 Tweaks 调参面板，然后运行 `design_probe` 检查对比度和触控热区。

> 做一套 6 页 `1280×720` 产品架构演示文稿，在画布里确认后，同时导出可编辑 `.pptx` 和研发交付包。

> 在画布里做一个可交互的 3D 产品主视觉场景，并渲染一张棚拍预览图。

**共创 UE 规范、布局、表格与中英混排。** 不用被固定模板绑死——可以从空白协作模板 `templates/ue-spec/custom-blank.template.json`（或 iOS、Android、Web、小程序起手模板）出发，搭配 30 套通过 WCAG 2.2 AA 校验的浅/深双模色板（`color-palettes-30.json`）、12 套 `@container` 响应式布局原型（`layout-archetypes-12.json`）、三式数据表体系（`tables-3-archetypes.css`：`editorial-open` 无框书页表、`saas-operational` 吸顶发丝业务表、`editable-grid` 电子表格）和 4 套模块化字阶与拉丁优先中英混排 CSS（`typography-scales-cjk.css`），再叠加 **10 个内置 Design Pack**（5 个平台规范包 + 5 个美学风格包，含 `minimal-workbench` 与 `warm-async-workspace`）。

**零 Token 实时调参和组件复用。** 在画布的 **Tweaks** 面板里直接拖滑块改圆角、间距、密度，不消耗模型 Token。公共 `<ag-part>` 片段和 `<ag-icon>` SVG 图标会在画布、检查和导出时统一展开，改一处即可同步更新所有页面。

**评审、定稿冻结与多项目资产库。** 除了侧栏画布，还可以打开全屏 **Library** 视图（`global` 入口），跨项目检索画板、使用 4 种 Diff 模式（并排、分屏卷帘、洋葱皮、像素热力图 + `data-ue-id` 结构化对比）并钉选元素评论。把画板标为 `approved` 后服务端会冻结防误改，需要继续迭代时可一键分支。

**自动化排版/表格门禁与 9 种导出格式。** `design_probe` 自动校验 10 条布局/视觉层级/中英混排规则与 9 条数据表规则（`TABLE-01`..`TABLE-08` 及变体感知 `TABLE-OPEN-01`，覆盖无框书页表、吸顶不透明防穿透、数值右对齐 `tabular-nums`、触屏热区与 `1.35×` 缩放防裁切）以及对比度和触控热区。可直接导出原生可编辑 PPTX、带备注的截图版 PPTX、可打印矢量 PDF、单文件离线 HTML、免服务器的评审包（支持 `design_import_review_feedback` 评论回流）、研发交付包（`.design/handoff/`）、分层 Figma SVG、本地 Figma Plugin Bridge IR（`figma-bridge/`，免费版 Figma 即可原地更新画板）以及 3D Three.js / Blender 渲染图。

**隐私保护与 Git 友好。** 所有产物都保存在本机 `<workspace>/.design/`。插件会自动生成 `.design/.gitignore`，把画布缩放等本地视图状态隔离到 `.local/session.json`；Format v2 按画板拆分元数据避免合并冲突；分享或导出前可用 `design_privacy_scan` 扫描密钥、本机路径和敏感信息。

### 工作原理

1. **Antigravity 调用本地 MCP 服务。** 插件内置无云端 stdio MCP 服务（`runtime/dist/mcp-server.js`），提供 33 个 `design_*` 工具，覆盖规范模板、Token 索引、画板编辑、组件复用、自动检查、定稿冻结、版本发布、垃圾回收、隐私扫描和导出。
2. **代码库 Design Tokens 双向同步。** 确定性扫描器解析 Tailwind CSS、CSS/SCSS/Less 变量、SwiftUI、Jetpack Compose / Android XML、Flutter 与小程序样式，生成 W3C DTCG `.design/tokens.json` 和 `.design/DESIGN.md`，并在 `.design/DESIGN-SYNC.md` 中标出漂移。
3. **离线画布即时渲染。** 打包好的 MCP App（`ui://agy-design/canvas.html`）在 Shadow DOM 中渲染画板，内置 11 套零 CDN Starter 组件（iOS、Android、小程序、响应式 Web、流程图、PPT 舞台、打印页、动效、3D 和 Tweaks），支持空间裁剪与流程连线。
4. **自动检查与确定性导出。** `design_probe` 结合静态/规范包规则与可选 Chromium CDP 审计，`design_export` 在本地生成可编辑 OOXML PPTX、PDF、离线 HTML、Figma IR 或研发交付包。

[全部工具、目录结构和排查方法](../../plugins/agy-design/README.md#简体中文)
