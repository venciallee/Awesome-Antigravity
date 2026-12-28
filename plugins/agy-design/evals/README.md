# AGY Design — Offline Eval & Reference Benchmark Suite

This directory provides a zero-dependency offline evaluation and hill-climbing harness for quantitatively measuring improvements to AGY Design's skills, starter components, and Design Packs.

## Principal evaluation

Use the [52-task development suite](principal/README.md) for interactive evidence. The 42 fixtures below test the harness. The legacy 100 prompts are a catalog, and the math self-check uses synthetic predictions. None of these counts establishes a design rating.

Arena reports now retain raw matches. Store only anonymous IDs and votes. Each row needs playerA, playerB, promptId and both passAB and passBA (A, B or tie by displayed position). Supply a distinct judgeId per independent rater. Incomplete or duplicated votes invalidate health. The self-audit recomputes the result and only considers direct comparisons with three or more distinct prompts, at least one non-tie decision, no unresolved conflicts, and support for both players. Its conservative gap compares the upper reference bound with the lower candidate bound. This is a screening statistic. External review still requires held-out tasks, calibrated judges and a justified sample size.

## Inventory a formal visual review

Run `node evals/review-run.mjs WORKSPACE RUN_ID [PRIOR_RUN_ID]` from the plugin folder on a trusted local workspace. This offline command reads saved run reports and PNG headers and prints the filenames, dimensions, digests, action counts, failures and evidence gaps. Compare two runs of the same task and scope. Repeated clicks count separately. If a step disappears or changes order, review the difference before attributing improvement. Explicit journeys and automatic checks are distinct. A nonzero exit means the evidence is missing, invalid or blocked.

`REVIEW_REQUIRED` only asks a person to inspect the output. The inventory cannot authenticate a renderer, validate PNG pixels or establish world physics, intent, originality, chronology, screen-reader behavior or a P9 score. Retain the actual previews, generated layers, rejected alternatives and recorded paths with the run. Keep these local. Check required views against the original brief separately.

工作区内可按同一任务的运行编号对照两份报告。检查器保留重复点击和明确步骤的顺序，输出原图路径、尺寸、摘要、失败项和证据缺口。缺图、步骤丢失、顺序改变或探针失败都要核实。通过只表示可以进入独立评审，不能证明视觉、物理或 P9 达标。

The comparison and motion workflow adapts public case studies on [choosing a composition](https://claudia.gallery/record/what-could-go-right/readme/), [keeping a visual identity](https://claudia.gallery/wiki/consistency/), [reviewing physical contact](https://claudia.gallery/record/white-lie/readme/) and [learning from failed revisions](https://claudia.gallery/wiki/failures/). Platform-specific checks are local design decisions.

### Compare two renders offline

Run `node evals/compare-taste.mjs A.png B.png review.html` on two trusted, non-sensitive local images. Keep the two source digests printed in input order with the generation settings. The page shuffles the images, hides file names, records a first impression, a choice, a reason and a tradeoff, and offers an optional local JSON download. Tie and neither are valid. The result is one observation, never a standing preference or a score. Use matching content and viewport, change one factor, and disclose any confounds. This is presentation blinding only. The HTML embeds both original files including their metadata. Do not distribute private renders.

用相同数据和视口生成两张候选图，运行上述命令。将终端按输入顺序输出的摘要与生成参数一起留在本地。评审页随机交换位置，隐藏文件名，允许平局和都不选。记录第一印象、依据和取舍后，可下载本轮 JSON。页面内含图片和原始元数据，不要外传私有素材。一次选择不能自动成为长期偏好。

## Benchmark Assets

| File | Purpose |
| :--- | :--- |
| `rubric-p9-v3.json` | **Authoritative 10-dimension P9 v3 Visual & Experience Rubric** (color purity & lighting, borderless simplicity, typographic drama, brand distinctiveness, visual asset fidelity, domain idiom purity, tactile motion, flow continuity, host/preview fidelity, usability/zero-clipping) + **9 Hard Auto-Fail Veto Gates** (including 2025–2026 era/lighting/PBR purity and `VETO-IA-META-DATA-01` for Title Bar IA, meta/prompt leakage, broken KPI wrap, arithmetic/asset duplication, and missing native chrome; score capped `<= 65` even on `0 P0 / 0 P1`) + **Honest Two-Axis Self-Audit Caps**. |
| `golden-suite.json` | **100 stratified P9 v3 golden prompts** (24 marked `canary: true`) across **10 modalities**: Mobile UE (incl. Borderless Expressive Mobile), Web Frontend (incl. Luxury/Neo-Brutal Campaign Ops & Luminous Color Craft), Wireframes/Flows, Decks/Docs, Honest Motion/3D, Interactive Prototypes + Anti-Slop Traps, Technical Diagrams & Engineering Docs, Production Interaction Flows & Edge States, P9 Strategic Framing / Anti-Homogeneity Craft, and Dedicated Game UI Art Direction. Every prompt links 100% to `referenceBenchmarkIds`. |
| `reference-benchmarks.json` | **44 structured reference benchmarks**: 16 **Apple Design Awards (ADA 2024–2026)** archetypes (`ada-01`..`ada-16`), 12 **Top Dribbble Craft** archetypes (`drb-01`..`drb-12`), 10 **Mobbin Production Flow & Borderless Mobile** archetypes (`mob-01`..`mob-10`), and 6 **Game UI** archetypes (`game-01`..`game-06`: Dark Fantasy RPG, Stylized Anime/Urban, Cozy Tactile Indie, Sci-Fi Tactical HUD, Character Stage Lighting, Minimalist Spatial Game) with explicit Usability, Anti-Dribbblisation, and Flow/Edge-State gates. |
| `calibration-pairs.json` | **70 text scenarios with expected choices** (`cal-01`..`cal-70`) covering Apple ADA craft wins, usable Dribbble wins, Mobbin/ADA 2026 flows, P9 strategy/taste wins, Fake-iOS/AI-slop/Dribbblisation traps, diagram/docs/empty-state/paywall traps, and **20 ruthless "0 P0/0 P1 BUT Visually Mediocre -> MUST LOSE" v3 pairs** (card-soup, muddy dark palette, crude SVG RPG, utility-list cozy game, fake-motion copy, dark-IDE theme inversion, 1x JPEG contact-sheet rubber-stamping). Target human agreement `>= 82%`, swap consistency `>= 80%`, anti-trap recall `>= 85%`. |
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
3. `--ref-eval` inventories reference slots. Its mode labels describe availability. With a workspace it runs deterministic checks and reports `visualReview: "unmeasured"` and `dualScore: null`. The optional fixture scoring helper uses synthetic inputs. Neither reference counts nor probe results measure taste.
4. Use [real screenshot pairs](visual/README.md) for blind votes, swapped-order comparisons and optional local preference learning. 中文说明见[实图评审](visual/README.md#中文)。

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
