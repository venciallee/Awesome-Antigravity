# AGY Design

[English](#english) · [简体中文](#简体中文)

<a id="english"></a>

## English

**AGY Design** runs a local canvas and stdio MCP server in Antigravity. Project files live in `<workspace>/.design/`.

Use [Banana Design](../../docs/guides/agy-design.md#banana-design) with `/design banana` or the **New Project** and **Ask** checkboxes to compare concepts before building an editable board. The host generates images online from your visual brief. Use only references you can share.

### Capabilities

For [games and animation](runtime/game.md), replay a winning route, inspect contact and gaze, or revise a single source layer. A Node host can save a playable pass to disk before refinement. Test planted feet and early or late jumps with the offline helpers.

- **Multi-Modal UE & Design Studio**: High-fidelity mobile UE (iOS HIG / Liquid Glass, Android Material 3 Expressive, WeChat/Alipay MiniProgram), responsive web frontends, wireframes & multi-screen flow storyboards, interactive prototypes, `1280×720` slide decks, print-ready documents & fliers, HTML emails, maps, timeline animations, and Three.js / Blender 3D scenes.
- **Canvas-First Local Design Studio (`ui://agy-design/canvas.html`) & `/design` Instant Open**: Apple × Linear neutral precision studio adapting to Antigravity's host theme (`#111112` dark / `#F5F5F7` light subtle dot-grid drafting surface), with floating glass top pills, floating bottom dock, 1×4 instant artboard picker (`Desktop`, `Phone`, `Slide 16:9`, `Doc`), single-layer `Ask Antigravity` prompt popover (`design_app_prompt_agent` / `ui/message`), and `/design` slash command that opens the side-pane canvas as the very first action. Powered by a 4-plane infinite canvas with STR R-Tree spatial culling, 4-tier LOD hysteresis, demand-driven idle-gated `rAF`, Open Shadow DOM isolation (`adoptedStyleSheets`), screen-space SVG flow connectors, Layer Inspector, inline review comments, and zero-token Tweaks controls.
- **Responsive Mobile Touch Canvas & Native WebView Bridge**: Automatically adapts on `<640px` / coarse-pointer viewports with 2-finger pinch/pan physics, real Chromium JPEG LOD0 thumbnails persisted during `design_probe` (with neutral SVG fallback), a `1/N` Focus Pager & interactive `Play` hotspot mode, `50vh` half-sheet drawers (`Pages`, `Tweaks`, `Comments`, `Share`), a floating scrollable context property bar with token swatches, and a 7-tool bottom pill dock supporting persisted direct element editing (`el.insert`, `el.toggleLock`, `el.delete`). Ships with `NativeBridgeTransport` for iOS `WKWebView` & Android `WebView` host apps, mobile memory caps (`K <= 2` hydrated boards, `32 MiB` bitmap LRU), and offline op replay.
- **6-Stack Codebase Design System Indexing & Drift Sync**: Deterministically scans Tailwind CSS v4/v3, CSS/SCSS/Less variables, SwiftUI (`Assets.xcassets` + Swift), Jetpack Compose / Android XML, Flutter `ThemeData`, and MiniProgram `app.wxss` into W3C DTCG `.design/tokens.json`, `.design/tokens.css`, `.design/DESIGN.md`, and 3-way SHA-256 drift reports (`.design/DESIGN-SYNC.md`).
- **P9 Design RFC, Divergent Strategy & 5-State Flow Continuity**: For complex greenfield multi-screen briefs (skipped automatically on bare `/design`, single-component tweaks, or surgical patches), `/design` and `design-studio` frame a compact **Design RFC** (`data-doc-type="design-rfc"` board or chat alignment block) declaring a **North Star Metric** (`data-rfc-section="north-star"`), **Explicit Non-Goals** (`data-rfc-section="non-goals"`), and **2–3 divergent interaction paradigms** (`data-rfc-option="A|B|C"`) with a **Tradeoff Matrix** before hi-fi pixel execution. Core product flows default to the **5-State Lifecycle** (`Ideal`, `Actionable Empty`, `Calibrating`, `Loading Skeleton`, `Recoverable Error`; `data-flow-contract="5-state"`) with context preservation (Side Peek drawers and non-blocking undo toasts).
- **Extensible Versioned Design Packs (`packs/`)**: Declarative 5-file packs (`pack.json`, `tokens.css`, `tokens.json`, `guidance.md`, `rules.json`) with `extends` inheritance across 3 tiers (builtin < `~/.gemini/config/design-packs` < `<workspace>/.design/packs`). Ships with **15 packs**, including the optional [scene studies](packs/SCHEMA.md#optional-scene-studies), dedicated `game-ui` (4 art directions: Dark Fantasy RPG, Stylized Anime/Urban, Cozy Tactile Indie, Sci-Fi Tactical HUD) and ADA 2026 & Mobbin **80→95 Craft Elevation** guidance (borderless-first radical subtraction, layered physical lighting & materiality, bespoke micro-iconography & semantic status glyphs, spring-physics tactile motion, living pre-data previews, and dual-channel accessibility):
  - Platform packs (5): `apple-ios-base`, `apple-ios@26-liquid-glass`, `android-m3@expressive`, `miniprogram@wechat`, `web@wcag2.2`
  - Aesthetic & Domain packs (9): `aesthetics/editorial-paper`, `aesthetics/swiss-technical`, `aesthetics/dribbble-craft`, `aesthetics/minimal-workbench`, `aesthetics/warm-async-workspace`, `aesthetics/organic-lifestyle`, `aesthetics/luxury-commerce`, `aesthetics/expressive-consumer`, `game-ui`
- **11 Zero-CDN Starter Web Components (`starters/src/`)**: Offline Shadow DOM custom elements (`<ag-ios-frame>`, `<ag-android-frame>`, `<ag-miniprogram-frame>`, `<ag-web-shell>`, `<ag-window-frame>`, `<ag-flow-canvas>`, `<ag-deck-stage>`, `<ag-doc-page>`, `<ag-image-slot>`, `<ag-motion-stage>`, `<ag-three-stage>`, `<ag-tweaks-panel>`).
- **12 Layout Archetypes, 3-Archetype Table System & CJK/Latin Typography (`templates/ue-spec/`)**: Co-author bespoke UE specs from `custom-blank` + 30 WCAG 2.2 AA dual-mode palettes (`color-palettes-30.json`), 12 `@container`-driven production layout archetypes (`layout-archetypes-12.json`, covering Mobile, Web/SaaS/Pro/Docs/Form/Table, multi-surface editorial workbenches, and the `1280×720` 6-layout deck grammar), 3-archetype table CSS (`tables-3-archetypes.css`: `editorial-open` chromeless booktabs, `saas-operational` sticky hairline, `editable-grid`), and 4 4px-snapped modular scales with Latin-first CJK mixed typography (`typography-scales-cjk.css`, `:lang(zh)` `1.72` leading, `38em` measure, `line-break: strict`, `1.35×` zoom resilience).
- **3-Layer Automated Design Evaluation, 2x Retina PNG Probes & Ruthless P9 Taste Gate**: Static + Pack-driven probes enforcing 10 layout/hierarchy/CJK rules (`HIER-*`, `TYPE-CJK-01/02`, `TYPE-CLAMP-01`), 9 table rules (`TABLE-01`..`TABLE-08` & variant-aware `TABLE-OPEN-01`), anti-mediocrity/copy-leak/asset/motion probes (`TASTE-CARDSOUP-01`, `TASTE-COLOR-MUD-01`, `ASSET-GAME-01`, `ASSET-DUP-01`, `COPY-META-LEAK-01`, `FLOW-MOTION-01`), and RFC/flow/diagram/docs/paywall contracts (`P9-RFC-01`, `FLOW-EMPTY-01`, `FLOW-STATE-01`, `FLOW-PAYWALL-01`, `DIAG-SVG-01`, `DOCS-WALL-01`); raw-CDP headless Chromium checks capturing **2x Retina lossless PNGs** (`shots/<id>.png`, `contact-sheet.png`), enforcing overflow/overlap/contrast/touch/safe-area/AX-tree rules plus KPI/dock/interactive flow state-machine probes (`TYPE-KPI-WRAP-01`, `IOS-DOCK-MARGIN-01`, `FLOW-CDP-ESC-01`, `FLOW-CDP-SCROLL-01`, `FLOW-CDP-STATE-01`); self-contained standalone `.design/previews/<id>.html` generation with board-owned light/dark surface isolation; an isolated ruthless fast-path `design-verifier` subagent (9 Hard Auto-Fail Veto Gates including `VETO-IA-META-DATA-01` on 2x PNGs, anti-inflation calibration, up to three observed gaps against a relevant available reference, 5-point 80→95 checklist, max 2 repair cycles, never running full offline suites live); and an offline eval harness (`evals/`) backed by the **10-dimension v3 rubric (`rubric-p9-v3.json`)**, **100 stratified golden prompts**, **42 executable CI fixtures** (18 Gold + 24 Traps), **44 ADA/Dribbble/Mobbin/Game reference benchmarks**, **70 calibration pairs**, and an **honest two-axis `--audit-self`** (`harnessReadinessScore` vs `visualCraftEvidenceScore`, hard-capped `<= 78` until visual Arena parity is empirically proven).
- **Design Artifact Management & Governance**:
  - **Git-Zero-Conflict Format v2 (`design_migrate_topology`)**: Shards per-board `boards/<slug>.meta.json` (immutable `uid`), `boards/<slug>.comments.json`, and `flows/<uid>.edges.json` with auto-scaffolded `.design/.gitignore` and `.local/session.json` so panning/zooming or multi-agent edits never cause Git merge conflicts.
  - **5-State Lifecycle Freeze**: `draft -> in-review -> approved -> implemented -> archived` (`design_set_board_status`); `approved` boards are server-frozen (`ERR_BOARD_FROZEN`) with 1-click `design_branch_board` copy-on-edit and `design_promote_exploration`.
  - **Zero-Token Component & Icon Reuse**: Compile-time `<ag-part>` HTML partials (`.design/components/*.html`) and `<ag-icon>` SVGs (`assets/icons/` + SHA-256 `assets/blobs/`) propagate 1 edit across 30+ screens cleanly inside `compileBoard()`, `design_probe`, and `design_export`.
  - **`global` Full-Page Library & 4-Mode Visual/Structural Diff**: Multi-project switcher, `<0.4ms` faceted fuzzy search, virtualized gallery/swimlanes, plus Side-by-Side, Split Curtain, Onion-Skin, YIQ Pixel-Diff Heatmap, and `data-ue-id` Structural Diff.
  - **5-Vector Traceability, Releases, Safe GC & Privacy Gate**: `design_link_code` + passive `@design-ref` code comments feed 5-vector drift detection; `design_release` + `design_check_staleness` flag outdated exports; `design_gc` safely moves orphans to 14-day `.trash/` (protecting `.local/` and pinned releases); `design_privacy_scan` blocks/redacts secrets, PII, Luhn cards, and local paths before sharing.
- **10 Deterministic Export Targets & Claude Design Bidirectional Interop**:
  1. Native Editable PPTX (`pptx-editable`, zero-dep pure-TS OOXML at `9525 EMU/px`)
  2. Screenshot PPTX (`pptx-screenshots` with speaker notes)
  3. Print-Ready Vector PDF (`pdf` via CDP `Page.printToPDF`)
  4. Standalone Offline HTML (`standalone-html`, single-file asset-inlined)
  5. Stakeholder Review Bundle (`review-bundle`, zero-server pinned-comment HTML + `design_import_review_feedback` round-trip)
  6. Developer Handoff Bundle (`handoff` -> `.design/handoff/` with single-source `specs/ue/ue-spec.json` semantic contract [authority order, wait ladder, springs, semantic states, popup escalation, terminology], `STANDARD.md`, `scripts/render-ue-spec.mjs --check` drift guard, Swift/Kotlin/TS `DesignSpec` & parity tests, target-repo ratchet linter `verification/verify-ui-standard.mjs` + baseline, 4-layer `tokens/` / `components/` / pure `views/` / `logic/`, PR-sized Agent prompt DAG under `prompts/`, `.design-delta/` SHA-256 sync manifest, `RETIRED.md` board tombstones, and offline `index.html` gallery)
  7. Layered Figma SVG (`figma-svg`)
  8. Idempotent Local Figma Plugin Bridge IR (`figma-ir` + `.design/sync-map.json` + `figma-bridge/` free-tier plugin updating frames in place)
  9. **Claude Design Bidirectional Interop** (`/import-from-claude-design` skill & `design_import_claude` for live `https://claude.ai/...` link browser-export sync, multi-page `canvas.json` `.zip` sync, `__bundler` single-page HTML unpacking, `.dc.html` unwrapping, zero-CDN sanitized HTML/ZIP/PNG import with `approved` auto-branching + `design_export` `claude-bundle`, `claude-canvas-html`, and `claude-design-system` with multi-page `pages`/`data-page` preservation, Light-DOM `<ag-*>` flattening, `/*EDITMODE-BEGIN*/` Tweaks, `data-agy-sync-id` round-trip sync, and mandatory `privacyMode: "block"` cloud-upload scanning)
  10. 3D Pipeline (`design_render_3d` -> headless Blender `.glb` + Cycles/EEVEE renders, with offline WebGL2 fallback and bundled Three.js GLB inspection)

### Setup & Verification

1. **Prerequisites**: Node.js `>= 22` (prebuilt `runtime/dist/` has zero external npm dependencies; no `npm install` or build step is needed).
2. **Install into Antigravity**:
   - **Recommended (one-command installer & MCP smoke check)** from the repository root:
     ```sh
     node skills/setup-agy-design/scripts/setup.mjs
     ```
     Pass `--copy` to copy instead of symlinking, `--check` to verify an existing install without modifying files, or install the [`setup-agy-design`](../../skills/setup-agy-design/SKILL.md) skill into `~/.gemini/config/skills/` and invoke `/setup-agy-design` in Antigravity.
   - **Manual symlink**:
     ```sh
     mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-design" ~/.gemini/config/plugins/agy-design
     ```
   Reopen Antigravity, then run `design_doctor` or type `/design`. See the [installation guide](../../docs/guides/agy-design.md#set-up) for update, uninstall, and standalone skill details.
3. **Optional External Engines** (gracefully degraded if absent):
   - Local Chrome / Chromium (`CHROME_PATH` / `CHROMIUM_PATH`): enables CDP visual probes, high-fidelity editable/screenshot PPTX, vector PDF, and contact sheets.
   - Blender CLI (`blender` / `BLENDER_PATH`): enables procedural Blender `.glb` mesh generation and Cycles/EEVEE studio renders.
   - ffmpeg (`ffmpeg` / `FFMPEG_PATH`): enables MP4/WebM motion video encoding.
4. **Check Environment (`design_doctor`)**:
   ```sh
   node plugins/agy-design/runtime/dist/doctor.js
   ```
5. **Build, Test & 4-Layer Automated E2E / Eval Gate (contributors & CI)**:
   Every PR and push to `main` runs a 4-layer zero-external-API verification pipeline (`.github/workflows/agy-design.yml`):
   - **Layer 1 — Unit Tests & Deterministic Build**:
     ```sh
     node plugins/agy-design/runtime/scripts/build.mjs
     node --test plugins/agy-design/runtime/test/*.test.ts
     ```
   - **Layer 2 — Live Stdio MCP E2E** covers project setup, editing, export, privacy, Claude Design interoperability and Banana concept boards using offline sample images.
     ```sh
     node plugins/agy-design/evals/run-e2e-mcp.mjs
     ```
   - **Layer 3 — Headless Chrome Design Studio UI E2E** (real CDP check of warm-paper Library minimalism, starter prompt bridge, Canvas floating dock, theme toggle, and mobile/desktop viewports):
     ```sh
     node plugins/agy-design/evals/run-e2e-browser.mjs --require-browser
     ```
   - **Layer 4 — Executable 42-Fixture P9 v3 Craft, Flow & Anti-Slop Benchmark Gate & Honest Two-Axis Self-Audit** (18 Gold positive fixtures + 24 Adversarial Traps verifying 100% rule-ID recall, Anti-Dribbblisation dual-score caps, 10-dimension `rubric-p9-v3.json`, 100 golden prompts / 44 benchmarks / 70 calibration pairs, and anti-inflation `--audit-self` separating `harnessReadinessScore` from `visualCraftEvidenceScore`):
     ```sh
     node plugins/agy-design/evals/run-eval.mjs --benchmark-ci --require-browser
     node plugins/agy-design/evals/run-eval.mjs --audit-self
     ```

### Local Workspace Layout (`.design/`)

```text
<workspace>/.design/
├── canvas.json          # Artboard geometry, starter kinds, activePacks, flow edges
├── tokens.json          # W3C DTCG 2025.10 canonical design tokens
├── tokens.css           # Auto-generated @layer tokens CSS variables
├── components.json      # Indexed codebase component prop signatures
├── tweaks.json          # Schema-driven zero-token Tweaks controls
├── comments.json        # Element-anchored inline review threads
├── DESIGN.md            # Compact <= 2,500-token design brief for agents
├── DESIGN-SYNC.md       # 3-way SHA-256 drift report & patch proposals
├── boards/              # Single-board files (<id>.html or <id>.scene.json)
├── assets/              # Local images, fonts, and uncompressed 3D .glb meshes
└── snapshots/           # Cached previews for LOD & verification
```

### Troubleshooting

- **Canvas blank or missing styles**: Rebuild `runtime/dist/ui/canvas.html` with `node runtime/scripts/build.mjs` and verify zero external CDN URLs exist in board HTML.
- **Chromium not found**: `design_probe` automatically runs Tier-0 static + Pack checks and `pptx-editable` falls back to its built-in HTML IR parser. Install Chrome/Chromium or set `CHROME_PATH` for full CDP rendering.
- **Blender not found**: `design_render_3d` uses WebGL2 for declarative primitives. An HTML preview without a verified browser render is marked `unverified`.
- **Figma import**: Load `plugins/agy-design/figma-bridge/manifest.json` in Figma Desktop (**Plugins -> Development -> Import plugin from manifest**) and import `.design/handoff/figma-ir.json`.

---

<a id="中文"></a>

## 简体中文

**AGY Design** 在 Antigravity 中运行本地画布和 stdio MCP 服务，项目文件保存在 `<workspace>/.design/`。

用 `/design banana` 或在 **New Project**、**Ask** 勾选 [Banana Design](../../docs/guides/agy-design.md#banana-design-zh)，先比较概念图，选定后再做可编辑稿。宿主会根据视觉需求在线生图，请只使用可以分享的参考图。

### 核心能力

[游戏与动画](runtime/game.md)可以回放获胜路径、检查接触和视线，或只改一层源码。Node 宿主可在精修前先将可玩首稿保存到本地。离线辅助函数支持脚底支撑和起跳时机检查。

- **全模态 UE 与设计创作**：支持移动端高保真 UE（iOS HIG / Liquid Glass、Android Material 3 Expressive、微信/支付宝小程序）、响应式 Web 前端、线框图与多屏交互流、可点击原型、`1280×720` 演示文稿、可打印文档与传单、HTML 邮件、地理地图、时间轴动效以及 Three.js / Blender 3D 场景。
- **画布优先本地设计工作室（`ui://agy-design/canvas.html`）与 `/design` 秒开入口**：采用 Apple × Linear 极简中性精度风格并自动贴合 Antigravity 宿主主题（深色 `#111112` / 浅色 `#F5F5F7` 微点阵制图画布），配悬浮玻璃顶栏胶囊、底部悬浮画布工具栏、1×4 一键起手画板选择器（`Desktop`、`Phone`、`Slide 16:9`、`Doc`）、免 CLI 的单层 `Ask Antigravity` 提示词浮窗（`design_app_prompt_agent` / `ui/message`），以及在对话中输入 `/design` 即可作为首个动作秒开右侧 `aux_pane` 画布的快捷指令；底层搭载四平面无限画布、STR R-Tree 空间裁剪、四级 LOD 滞后切换、按需休眠 `rAF`、Open Shadow DOM 隔离、SVG 流程连线、图层检查器与零 Token 实时 Tweaks 调参面板。
- **移动端触控无限画布与原生 WebView 桥接**：在 `<640px` 或触控指针下自动切换双指缩放平移、`design_probe` 自动落盘的真实 Chromium JPEG 缩略图（未渲染时回退极简中性 SVG 骨架）、`1/N` 聚焦翻页器与 `Play` 热区交互模式、`50vh` 半屏抽屉（`Pages`、`Tweaks`、`Comments`、`Share`）、带设计令牌色板的悬浮横向元素属性条，以及底部 7 工具胶囊栏（支持 `el.insert`、`el.toggleLock`、`el.delete` 直接落盘编辑）；内置 `NativeBridgeTransport` 适配 iOS `WKWebView` 与 Android `WebView`，配合移动端内存预算（`K <= 2`、`32 MiB` 位图 LRU）与断网操作队列重放。
- **四层模块化 UI 与逻辑分离代码架构**：编译与交付按 `tokens/`、`components/`（`<ag-part>`）、纯声明式 `views/`（零内联 `<script>` 与 `on*=`）和 `logic/`（独立 `*.controller.js` + `flows.json`）四层组织，由 `ARCH-UI-LOGIC-01` / `ARCH-COMP-MOD-01` 探针自动校验。
- **六栈代码库设计系统索引与双向漂移同步**：零 `eval` 确定性扫描 Tailwind CSS v4/v3、CSS/SCSS/Less 变量、SwiftUI（`Assets.xcassets` + Swift）、Jetpack Compose / Android XML、Flutter `ThemeData` 与小程序 `app.wxss`，输出 W3C DTCG `.design/tokens.json`、`.design/tokens.css`、精简 `.design/DESIGN.md` 以及三向 SHA-256 漂移报告（`.design/DESIGN-SYNC.md`）。
- **P9 Design RFC 多方向策略与五态流程连续性**：面对复杂全新多屏需求（空 `/design`、单组件微调与局部修补自动跳过以保持快路径），`/design` 与 `design-studio` 在高保真绘制前先生成精简 **Design RFC**（`data-doc-type="design-rfc"` 画板或对话对齐块），明确**北极星指标**（`data-rfc-section="north-star"`）、**显式 Non-Goals**（`data-rfc-section="non-goals"`）与 **2–3 个结构化分歧方向**（`data-rfc-option="A|B|C"`）及**权衡矩阵（Tradeoff Matrix）**；核心业务流默认覆盖**五态生命周期**（`Ideal`、`Actionable Empty`、`Calibrating`、`Loading Skeleton`、`Recoverable Error`；`data-flow-contract="5-state"`），并优先以 Side Peek 抽屉和非阻塞撤销 Toast 保持上下文连贯。
- **可扩展版本化 Design Packs（`packs/`）**：声明式 5 文件配置包（`pack.json`、`tokens.css`、`tokens.json`、`guidance.md`、`rules.json`），支持 `extends` 继承与三层优先级覆盖（内置 < `~/.gemini/config/design-packs` < `<workspace>/.design/packs`），开箱内置 **15 个规范、美学与领域包**，含[按需加载的场景库](packs/SCHEMA.md#添加场景)和专用游戏包 `game-ui`（暗黑奇幻 RPG、二次元潮流动作、治愈系独立游戏、科幻战术 HUD 四大方向）以及对标 ADA 2026 与 Mobbin 的 **80→95 工艺跃升指引**（无框减法布局、分层物理光照与质感、定制微图标与语义状态字形、弹簧物理触感微动效、活态前置数据预览与双通道无障碍）：
  - 平台规范包（5）：`apple-ios-base`、`apple-ios@26-liquid-glass`、`android-m3@expressive`、`miniprogram@wechat`、`web@wcag2.2`
  - 美学与领域包（9）：`aesthetics/editorial-paper`、`aesthetics/swiss-technical`、`aesthetics/dribbble-craft`、`aesthetics/minimal-workbench`、`aesthetics/warm-async-workspace`、`aesthetics/organic-lifestyle`、`aesthetics/luxury-commerce`、`aesthetics/expressive-consumer`、`game-ui`
- **11 套零 CDN Starter Web Components（`starters/src/`）**：离线 Shadow DOM 自定义组件，涵盖 iOS / Android / 小程序设备壳、响应式 Web 壳、桌面窗口壳、多方案对比网格、幻灯片舞台、打印文档页、图片占位槽、时间轴动效舞台、3D 舞台与 Tweaks 面板。
- **12 套生产级布局原型、三式数据表体系与中英混排工程（`templates/ue-spec/`）**：支持从 `custom-blank` 搭配 30 套 WCAG 2.2 AA 双模色板（`color-palettes-30.json`）、12 套 `@container` 响应式布局原型（`layout-archetypes-12.json`，覆盖移动、Web/SaaS/多端工作台/文档/表单/表格及 `1280×720` 六式 PPT 语法）、三式数据表黄金 CSS（`tables-3-archetypes.css`：`editorial-open` 无框书页表、`saas-operational` 吸顶发丝业务表、`editable-grid` 电子表格），以及 4 套对齐 4px 基线的模块化字阶与拉丁优先中英混排 CSS（`typography-scales-cjk.css`、`:lang(zh)` `1.72` 行高、`38em` 行宽、`line-break: strict` 与 `1.35×` 缩放抗变形）。
- **三层自动化设计评测、2x Retina PNG 探针与严苛 P9 审美门禁**：静态与 Pack 规则探针自动执行 10 条布局/层级/中英混排门禁（`HIER-*`、`TYPE-CJK-01/02`、`TYPE-CLAMP-01`）、9 条数据表门禁（`TABLE-01`..`TABLE-08` 及变体感知 `TABLE-OPEN-01`）、反平庸/元数据泄漏/资产与动效探针（`TASTE-CARDSOUP-01`、`TASTE-COLOR-MUD-01`、`ASSET-GAME-01`、`ASSET-DUP-01`、`COPY-META-LEAK-01`、`FLOW-MOTION-01`）与 RFC/流程/架构图/文档/付费墙契约（`P9-RFC-01`、`FLOW-EMPTY-01`、`FLOW-STATE-01`、`FLOW-PAYWALL-01`、`DIAG-SVG-01`、`DOCS-WALL-01`）；叠加原生 CDP 无头 Chromium **2x Retina 无损 PNG** 截屏（`shots/<id>.png`、`contact-sheet.png`）、几何/对比度/触控/安全区/无障碍树检测与**实机 CDP 排版/底栏边距与交互状态机探针**（`TYPE-KPI-WRAP-01`、`IOS-DOCK-MARGIN-01`、`FLOW-CDP-ESC-01`、`FLOW-CDP-SCROLL-01`、`FLOW-CDP-STATE-01`）；每次画板写入自动生成自包含独立预览页 `.design/previews/<id>.html` 并隔离画板自身浅/深色模式；独立快路径 `design-verifier` 子代理执行 9 条硬否决门禁（含 `VETO-IA-META-DATA-01`）、反虚高评分校准、对照可用的相关参考图列出最多 3 项有证据的差距与 5 项 80→95 工艺跃升清单（最多 2 轮修复，不跑离线全量评测），并配套 **10 维 v3 审美量表（`rubric-p9-v3.json`）**、**100 题分层黄金提示集**、**42 题可执行 CI 基准**（18 Gold + 24 Trap）、**44 项 ADA/Dribbble/Mobbin/Game 参考基准**、**70 对校准样本**与**诚实双轴 `--audit-self` 自评**（严格分离 `harnessReadinessScore` 与 `visualCraftEvidenceScore`，未验证真实视觉对等前硬封顶 `<= 78`）。
- **设计产物管理与工程治理**：
  - **Git 零冲突 Format v2（`design_migrate_topology`）**：按画板拆分 `boards/<slug>.meta.json`（不可变 `uid`）、`boards/<slug>.comments.json` 与 `flows/<uid>.edges.json`，自动生成 `.design/.gitignore` 并将视口状态隔离至 `.local/session.json`，消除多人/多 Agent 并行冲突。
  - **五态生命周期冻结**：支持 `draft -> in-review -> approved -> implemented -> archived`（`design_set_board_status`）；已定稿画板由服务端冻结保护（`ERR_BOARD_FROZEN`），通过 `design_branch_board` 一键分支演进，通过 `design_promote_exploration` 晋升探索方案。
  - **零 Token 复用组件与资产注册表**：编译期 `<ag-part>` 组件片段（`.design/components/*.html`）与 `<ag-icon>` SVG 图标库（`assets/icons/` + SHA-256 `assets/blobs/`）在画布、探针和导出全链路自动展开，改一处同步更新 30+ 页面。
  - **`global` 全局设计资产库与四模式对比**：支持多项目切换、`<0.4ms` 多维模糊检索、虚拟化画廊与流程泳道，以及并排、分屏卷帘、洋葱皮、YIQ 像素热力图与 `data-ue-id` 结构化 Diff。
  - **五维代码溯源、版本过期检测、安全 GC 与隐私闸门**：`design_link_code` 与代码 `@design-ref` 注释驱动五维漂移检查；`design_release` / `design_check_staleness` 自动识别过期交付物；`design_gc` 默认 `dryRun` 并将孤立文件移入 14 天 `.trash/`（严格保护 `.local/` 与已固定 Release）；`design_privacy_scan` 在导出分享前拦截或脱敏密钥、PII、银行卡号与本机路径。
- **10 种确定性导出与 Claude Design 双向互操作**：原生可编辑 PPTX（纯 TS OOXML，`9525 EMU/px`）、截图版 PPTX、矢量可打印 PDF、单文件离线 HTML、零服务端评审包（`review-bundle` + `design_import_review_feedback` 评论回流）、工程级研发交付包（`.design/handoff/`：含单真源 `specs/ue/ue-spec.json` 语义规范与 `scripts/render-ue-spec.mjs --check` 防漂移门禁、Swift/Kotlin/TS 规格与对齐单测、`verification/verify-ui-standard.mjs` 只降不升棘轮检查器与基线、四层模块化 `tokens/` / `components/` / `views/` / `logic/`、按 PR 拆分的 `prompts/` Agent 施工剧本、`.design-delta/` SHA-256 增量清单、`RETIRED.md` 废弃板墓碑与离线 `index.html` 图册）、分层 Figma SVG、幂等更新本地 Figma Plugin Bridge IR（`sync-map.json`，免费账号可用）、**Claude Design 双向互操作**（`/import-from-claude-design` Skill 与 `design_import_claude` 支持 `https://claude.ai/...` 链接经内置浏览器导出同步、项目 `.zip` `canvas.json` 全量多页同步、单页 `__bundler` HTML 自解压、`.dc.html` 解包与零 CDN 净化导入并对 `approved` 画板自动安全分支；`design_export` 支持 `claude-bundle`、`claude-canvas-html` 与 5 样本卡 `claude-design-system`，保留多页 `pages`/`data-page`、自动拍平 `<ag-*>`、转译 `/*EDITMODE-BEGIN*/` Tweaks、附带 `data-agy-sync-id` 往返追踪并默认开启 `privacyMode: "block"` 云端隐私硬闸），以及 Blender 无头渲染 / WebGL2 3D 导出链路。

### 安装、环境检查与使用

1. **运行环境**：Node.js `>= 22`（预构建 `runtime/dist/` 零外部 npm 依赖，无需 `npm install` 或手动构建）。
2. **安装到 Antigravity**：
   - **推荐（一条命令安装 + 本地 MCP 冒烟检查）**，在仓库根目录运行：
     ```sh
     node skills/setup-agy-design/scripts/setup.mjs
     ```
     可加 `--copy` 改为复制安装、加 `--check` 只体检不改文件；也可把 [`setup-agy-design`](../../skills/setup-agy-design/SKILL.md) 复制到 `~/.gemini/config/skills/`，在 Antigravity 中直接用 `/setup-agy-design` 安装。
   - **手动软链**：
     ```sh
     mkdir -p ~/.gemini/config/plugins && ln -sfn "$(pwd)/plugins/agy-design" ~/.gemini/config/plugins/agy-design
     ```
   完成后重开 Antigravity，输入 `/design` 或运行 `design_doctor`。完整安装、更新与卸载说明见[安装指南](../../docs/guides/agy-design.md#安装)。
3. **可选外部引擎**（未安装时自动优雅降级）：
   - 本机 Chrome / Chromium（`CHROME_PATH` / `CHROMIUM_PATH`）：解锁完整 CDP 视觉探针、高保真 PPTX/PDF 导出与拼图截屏。
   - Blender CLI（`blender` / `BLENDER_PATH`）：解锁程序化 `.glb` 建模与 Cycles/EEVEE 棚拍渲染；缺失时自动降级至 WebGL2 预览。内置 Three.js 可单独查看 GLB。
   - ffmpeg（`ffmpeg` / `FFMPEG_PATH`）：解锁动效画板导出 MP4/WebM 视频。
4. **体检命令（`design_doctor`）**：
   ```sh
   node plugins/agy-design/runtime/dist/doctor.js
   ```
5. **构建、测试与四层自动化 E2E / Eval CI 门禁**：
   每次 PR 与 `main` 推送都会自动跑完四层免外部 LLM API 的确定性验收（`.github/workflows/agy-design.yml`）：
   - **第 1 层 — 单元测试与确定性构建校验**：
     ```sh
     node plugins/agy-design/runtime/scripts/build.mjs
     node --test plugins/agy-design/runtime/test/*.test.ts
     ```
   - **第 2 层 — 实时 Stdio MCP 端到端测试**覆盖项目创建、编辑、导出、隐私检查、Claude Design 互通及使用离线样例图的 Banana 概念画板。
     ```sh
     node plugins/agy-design/evals/run-e2e-mcp.mjs
     ```
   - **第 3 层 — 无头 Chrome 设计工作室 UI 端到端测试**（真实 CDP 验收暖纸极简资产库、起手提示词桥接、画布底部悬浮胶囊、明暗切换与双端响应式）：
     ```sh
     node plugins/agy-design/evals/run-e2e-browser.mjs --require-browser
     ```
   - **第 4 层 — 42 题可执行 P9 v3 审美、交互流与反 AI 敷衍基准门禁及诚实双轴自评**（18 套 Gold 正向样板 100% 通过 + 24 套对抗陷阱 100% 命中预期规则 ID 与反 Dribbblisation 双分上限，并校验 10 维 `rubric-p9-v3.json`、100 题黄金提示 / 44 项参考基准 / 70 对校准样本与反虚高 `--audit-self`）：
     ```sh
     node plugins/agy-design/evals/run-eval.mjs --benchmark-ci --require-browser
     node plugins/agy-design/evals/run-eval.mjs --audit-self
     ```

### 常见问题排查

- **画布空白或样式丢失**：运行 `node runtime/scripts/build.mjs` 重新打包单文件 `runtime/dist/ui/canvas.html`，确认画板 HTML 中无外部 CDN 链接。
- **未检测到 Chromium**：`design_probe` 会自动降级执行静态与 Pack 规则检查，PPTX 导出也会回退至内置 HTML IR 解析器；如需完整渲染可安装 Chrome/Chromium 或设置 `CHROME_PATH`。
- **未检测到 Blender**：`design_render_3d` 会自动使用 `.scene.json` 生成 WebGL2 基本体离线预览。
- **导入 Figma**：在 Figma 桌面端通过 **Plugins -> Development -> Import plugin from manifest** 加载 `plugins/agy-design/figma-bridge/manifest.json`，再导入 `.design/handoff/figma-ir.json`。
