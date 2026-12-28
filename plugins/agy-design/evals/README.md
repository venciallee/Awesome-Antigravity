# AGY Design — Offline Eval & Reference Benchmark Suite

This directory provides a zero-dependency offline evaluation and hill-climbing harness for quantitatively measuring improvements to AGY Design's skills, starter components, and Design Packs.

## Benchmark Assets

| File | Purpose |
| :--- | :--- |
| `rubric-p9-v3.json` | **Authoritative 10-dimension P9 v3 Visual & Experience Rubric** (color purity & lighting, borderless simplicity, typographic drama, brand distinctiveness, visual asset fidelity, domain idiom purity, tactile motion, flow continuity, host/preview fidelity, usability/zero-clipping) + **9 Hard Auto-Fail Veto Gates** (including 2025–2026 era/lighting/PBR purity and `VETO-IA-META-DATA-01` for Title Bar IA, meta/prompt leakage, broken KPI wrap, arithmetic/asset duplication, and missing native chrome; score capped `<= 65` even on `0 P0 / 0 P1`) + **Honest Two-Axis Self-Audit Caps**. |
| `golden-suite.json` | **100 stratified P9 v3 golden prompts** (24 marked `canary: true`) across **10 modalities**: Mobile UE (incl. Borderless Expressive Mobile), Web Frontend (incl. Luxury/Neo-Brutal Campaign Ops & Luminous Color Craft), Wireframes/Flows, Decks/Docs, Honest Motion/3D, Interactive Prototypes + Anti-Slop Traps, Technical Diagrams & Engineering Docs, Production Interaction Flows & Edge States, P9 Strategic Framing / Anti-Homogeneity Craft, and Dedicated Game UI Art Direction. Every prompt links 100% to `referenceBenchmarkIds`. |
| `reference-benchmarks.json` | **44 structured reference benchmarks**: 16 **Apple Design Awards (ADA 2024–2026)** archetypes (`ada-01`..`ada-16`), 12 **Top Dribbble Craft** archetypes (`drb-01`..`drb-12`), 10 **Mobbin Production Flow & Borderless Mobile** archetypes (`mob-01`..`mob-10`), and 6 **Game UI** archetypes (`game-01`..`game-06`: Dark Fantasy RPG, Stylized Anime/Urban, Cozy Tactile Indie, Sci-Fi Tactical HUD, Character Stage Lighting, Minimalist Spatial Game) with explicit Usability, Anti-Dribbblisation, and Flow/Edge-State gates. |
| `calibration-pairs.json` | **70 human-anchored judge calibration pairs** (`cal-01`..`cal-70`) covering Apple ADA craft wins, usable Dribbble wins, Mobbin/ADA 2026 flows, P9 strategy/taste wins, Fake-iOS/AI-slop/Dribbblisation traps, diagram/docs/empty-state/paywall traps, and **20 ruthless "0 P0/0 P1 BUT Visually Mediocre -> MUST LOSE" v3 pairs** (card-soup, muddy dark palette, crude SVG RPG, utility-list cozy game, fake-motion copy, dark-IDE theme inversion, 1x JPEG contact-sheet rubber-stamping). Target human agreement `>= 82%`, swap consistency `>= 80%`, anti-trap recall `>= 85%`. |
| `references/` | Gitignored local screenshot slot (`*.png`, `*.jpg`, `*.webp` ignored) so developers can optionally drop real local Apple ADA, Dribbble, Mobbin, or Game UI reference screenshots without committing copyrighted media to the public repository. |
| `fixtures/` | **42 executable P9 v3 CI benchmark fixtures** (`manifest.json` + **18 Gold Positive** HTML boards + **24 Adversarial Trap** HTML boards), adding borderless expressive running & luminous ocean Gold fixtures alongside card-soup, muddy dark ocean, crude wireframe Game UI, cozy utility-list, and fake-motion Traps. |
| `run-eval.mjs` | Zero-dependency Node 22+ CLI runner for the **honest two-axis `--audit-self`** (`harnessReadinessScore` vs `visualCraftEvidenceScore` with hard anti-inflation cap `overallP9Score <= 78` until `>= 80%` real reference PNGs & verified `--arena-report` prove `<= 50 Elo` gap), 42-fixture CI benchmark gate (`--benchmark-ci`), deterministic Layer 1/3 probes (2x Retina PNG), reference scoring, swap-debiased Bradley-Terry MLE + bootstrap 95% CIs, Swiss matchmaking, and statistical promotion gates. |

## Quick Usage

```bash
# 0. Run the 42-fixture executable CI benchmark suite (18 Gold Positive + 24 Adversarial Traps) or honest two-axis self-audit
node plugins/agy-design/evals/run-eval.mjs --benchmark-ci
node plugins/agy-design/evals/run-eval.mjs --audit-self
node plugins/agy-design/evals/run-eval.mjs --audit-self --arena-report /path/to/arena-report.json
# Strict CI mode: fail loudly if real headless Chromium CDP cannot launch, and append Markdown scorecard
node plugins/agy-design/evals/run-eval.mjs --benchmark-ci --require-browser --summary-md "$GITHUB_STEP_SUMMARY"

# 1. Inspect all 44 Apple ADA, Dribbble, Mobbin & Game UI reference benchmarks + local screenshot slots
node plugins/agy-design/evals/run-eval.mjs --list-refs

# 2. Run the 12-prompt fast smoke summary (or probe a target .design workspace)
node plugins/agy-design/evals/run-eval.mjs --smoke
node plugins/agy-design/evals/run-eval.mjs --smoke --workspace /path/to/workspace

# 3. Run reference-anchored evaluation (auto-detects local PNGs in evals/references/)
node plugins/agy-design/evals/run-eval.mjs --ref-eval
node plugins/agy-design/evals/run-eval.mjs --ref-eval --references-dir /path/to/local/refs --workspace /path/to/workspace

# 4. Compute swap-debiased Bradley-Terry Elo + 95% bootstrap CIs from pairwise VLM matches
node plugins/agy-design/evals/run-eval.mjs --arena matches.json --out arena-report.json

# 5. Evaluate statistical promotion gate (HPR >= 95%, ΔBT-Elo CI > 0, max modality drop <= 5%)
node plugins/agy-design/evals/run-eval.mjs --gate baseline.json candidate.json
```

## Optional Local Reference Screenshots (Zero-Copyright-Commit Workflow)

1. Save local reference screenshots into `plugins/agy-design/evals/references/<id>.png` matching IDs in `reference-benchmarks.json` (for example `ada-01.png` for Apple Weather-class telemetry or `drb-02.png` for AI SaaS Bento 2.0).
2. `evals/references/.gitignore` automatically excludes `*.png`, `*.jpg`, `*.jpeg`, and `*.webp` so copyrighted screenshots are never committed.
3. When `--ref-eval` runs:
   - Benchmarks **without** a local image run in **`rubric-anchored`** mode (deterministic Pack rules + structural targets + VLM rubric IDs).
   - Benchmarks **with** a local image unlock **`visual-reference-pairwise-bt`** mode for side-by-side VLM craft comparison + Bradley-Terry scoring.
4. **Craft vs. Usability Dual Score**: Every benchmark requires **both** a Craft Score (`>= 75`) and a **100% passing Usability Gate** (`p0Count === 0`, WCAG 2.2 AA contrast, touch target & safe-area compliance, zero overflow). A Dribbble-pretty mockup that fails Layer 1 usability always receives `dualPassed: false` and a capped composite score so thumbnail eye-candy can never pass promotion gates.

## 42-Fixture CI Benchmark Matrix (`--benchmark-ci`)

`run-eval.mjs --benchmark-ci` executes every board in `fixtures/manifest.json` inside an isolated temporary `.design/` workspace through `runDesignProbe`, verifies the Anti-Dribbblisation dual-score cap (`<= 49`), and runs math harness self-checks (70 calibration pairs, Bradley-Terry bootstrap ordering, and promotion gate checks).

| Kind | Fixture ID | Platform / Packs | Assertion |
| :--- | :--- | :--- | :--- |
| Gold | `gold-ios-liquid-glass` | `ios` / `apple-ios@26-liquid-glass` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-android-m3` | `android` / `android-m3@expressive` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-miniprogram` | `miniprogram` / `miniprogram@wechat` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-saas-bento-table` | `web` / `web@wcag2.2`, `dribbble-craft` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-claude-editorial-open-table` | `web` / `editorial-paper` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-claude-minimal-workbench` | `web` / `minimal-workbench` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-claude-warm-async` | `web` / `warm-async-workspace` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-deck-1280x720` | `deck` / `web@wcag2.2` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-ios-account-detail` | `ios` / `apple-ios@26-liquid-glass` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-macos-split-workbench` | `web` / `web@wcag2.2`, `minimal-workbench` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-tech-diagram-svg` | `web` / `web@wcag2.2`, `editorial-paper` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-tech-docs-stripe` | `web` / `web@wcag2.2`, `editorial-paper` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-empty-state-actionable` | `web` / `web@wcag2.2`, `editorial-paper` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-linear-command-flow` | `web` / `web@wcag2.2` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-p9-design-rfc` | `web` / `web@wcag2.2`, `editorial-paper` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-p9-five-state-flow` | `web` / `web@wcag2.2`, `editorial-paper` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-borderless-expressive-run` | `android` / `android-m3@expressive` | `passed: true`, `P0=0, P1=0` |
| Gold | `gold-luminous-ocean-tide` | `ios` / `apple-ios@26-liquid-glass` | `passed: true`, `P0=0, P1=0` |
| Trap | `trap-ios-double-glass` | `ios` / `apple-ios@26-liquid-glass` | Static: `L0-GLASS-NESTED`, `IOS-CRAFT-07`; Browser: `IOS-GLASS-01`, `L0-GLASS-NESTED` |
| Trap | `trap-miniprogram-capsule-collision` | `miniprogram` / `miniprogram@wechat` | Static: `MP-RPX-01`; Browser: `MP-CAPSULE-01`, `MP-RPX-01` |
| Trap | `trap-dribbblisation-low-contrast` | `web` / `web@wcag2.2`, `dribbble-craft` | Static: `DRB-TYPE-02`, `DRB-TYPE-03`; Browser: `L1-CON-WCAG`, `DRB-TYPE-01`, `DRB-TYPE-02` + Dual Score `<= 49` |
| Trap | `trap-nested-cards-and-dense` | `web` / `web@wcag2.2`, `dribbble-craft` | `HIER-DENSE-01`, `HIER-NEST-01` |
| Trap | `trap-cjk-bad-typography` | `web` / `web@wcag2.2` | `TYPE-CJK-01`, `TYPE-CJK-02`, `TYPE-CLAMP-01` |
| Trap | `trap-saas-table-broken-sticky` | `web` / `web@wcag2.2` | `TABLE-STICKY-01`, `TABLE-TABULAR-01` |
| Trap | `trap-editorial-open-table-polluted` | `web` / `editorial-paper` | `TABLE-OPEN-01` |
| Trap | `trap-csp-cdn-slop` | `web` / `web@wcag2.2` | `L1-CSP-EXT`, `L1-NO-STORAGE`, `L1-CSP-EVAL` |
| Trap | `trap-axis-rail-drift` | `android` / `android-m3@expressive` | Browser: `HIER-AXIS-01` |
| Trap | `trap-hollow-mobile-void` | `android` / `android-m3@expressive` | Browser: `HIER-HOLLOW-01` |
| Trap | `trap-fake-native-back-pill` | `ios` / `apple-ios@26-liquid-glass` | Browser: `HIER-NAV-01` |
| Trap | `trap-inline-logic-soup` | `web` / `web@wcag2.2` | `ARCH-UI-LOGIC-01` |
| Trap | `trap-ios-safe-area-and-overlap` | `ios` / `apple-ios@26-liquid-glass` | Browser: `IOS-SAFE-01`, `IOS-SAFE-02`, `L1-OVL` |
| Trap | `trap-proximity-and-micro-type` | `web` / `web@wcag2.2` | Browser: `HIER-PROX-01`, `WEB-TYPE-01` |
| Trap | `trap-svg-crossing-rainbow` | `web` / `web@wcag2.2`, `editorial-paper` | `DIAG-SVG-01` |
| Trap | `trap-docs-wall-of-text` | `web` / `web@wcag2.2` | `DOCS-WALL-01` |
| Trap | `trap-dead-end-empty-state` | `web` / `web@wcag2.2` | `FLOW-EMPTY-01` |
| Trap | `trap-dark-pattern-paywall` | `web` / `web@wcag2.2` | `FLOW-PAYWALL-01` |
| Trap | `trap-p9-rfc-missing-tradeoffs` | `web` / `web@wcag2.2` | `P9-RFC-01` |
| Trap | `trap-p9-dead-end-error-state` | `web` / `web@wcag2.2` | `FLOW-STATE-01` |
| Trap | `trap-card-soup-muddy-dark` | `ios` / `apple-ios@26-liquid-glass` | `TASTE-CARDSOUP-01`, `TASTE-COLOR-MUD-01` |
| Trap | `trap-game-wireframe-utility` | `web` / `game-ui` | `ASSET-GAME-01`, `FLOW-MOTION-01` |
| Trap | `trap-cozy-game-utility-list` | `ios` / `apple-ios@26-liquid-glass` | `ASSET-GAME-01`, `TASTE-CARDSOUP-01` |
| Trap | `trap-muddy-ocean-dim-title` | `ios` / `apple-ios@26-liquid-glass` | `TASTE-COLOR-MUD-01` |

- **Anti-Silent-Skip Contract**: Passing `--require-browser` (as GitHub Actions CI does) probes Chromium CDP upfront and exits with status `1` loudly if headless Chrome cannot launch. Without `--require-browser`, environments that block headless browser execution transparently report `mode: "static-only-fallback"` (`browserExecuted: false`).

## Playable games and CG pilot / 可玩游戏与 CG 试评

Run from the plugin directory. This separate suite keeps the original 100 design prompts comparable.
The commands list tasks, print one generator brief, and summarize reviewer judgments. They run offline.
Running a brief in Antigravity uses the host model and its normal permissions.

在插件目录运行。独立题集保留原有 100 题的对照基线。以下命令分别列题、打印生成题面、汇总评审记录，均离线运行。将题面交给 Antigravity 执行时会使用宿主模型及其正常权限。

```sh
node evals/run-eval.mjs --game-cg
node evals/run-eval.mjs --game-cg --prompt G01
node evals/run-eval.mjs --game-cg --follow-up C05
node evals/run-eval.mjs --game-cg --reviews reviews.json
```

- Use one clean workspace per task. Send only the printed brief. For C05, save the warm scene before sending the separate `followUp` in the same session. Keep outputs, tool versions and reviews outside the repository.
- Open each delivered preview, play or watch it, and follow the exercise in `game-cg-suite.json`. Record the input sequence or timecode and the observed result. Negative controls describe defects to look for. Blind questions are for separate human review.
- Record `pass` only after verifying the required behavior, `fail` for a reproduced defect, or `unverified` with the blocker. A missing review stays unverified. The summary exits nonzero unless all 12 pass. It does not launch a model or infer success from a screenshot.

每题使用独立空目录，只发送打印出的题面。C05 要先保留暖光场景，再在同一会话发送 `followUp`。作品、工具版本和评审记录放在仓库外。按 `game-cg-suite.json` 的评审步骤试玩或播放，记录输入或时间码及实际结果。反例用于识别缺陷，盲评问题留给独立体验者。行为验证通过记 `pass`，复现缺陷记 `fail`，缺证记 `unverified` 并说明原因。漏评也计入未验证。只有 12 题全通过才返回零。汇总命令不会启动模型，也不会凭截图判定通过。

Example review file / 评审文件格式示例

```json
[
  { "id": "G01", "verdict": "unverified", "evidence": "No boundary replay available." }
]
```
