# AGY Design — Offline Eval & Reference Benchmark Suite

This directory provides a zero-dependency offline evaluation and hill-climbing harness for quantitatively measuring improvements to AGY Design's skills, starter components, and Design Packs.

## Benchmark Assets

| File | Purpose |
| :--- | :--- |
| `golden-suite.json` | **80 stratified P9 golden prompts** (20 marked `canary: true`) across 9 modalities: Mobile UE (iOS / Android / MiniProgram), Web Frontend, Wireframes/Flows, Decks/Docs, Motion/3D, Interactive Prototypes + Anti-Slop Traps, Technical Diagrams & Engineering Docs, Production Interaction Flows & Edge States, and P9 Strategic Framing / Anti-Homogeneity Craft. Every prompt links to `referenceBenchmarkIds`. |
| `reference-benchmarks.json` | **34 structured reference benchmarks**: 16 **Apple Design Awards (ADA 2024–2026)** archetypes (`ada-01`..`ada-16`), 12 **Top Dribbble Craft** archetypes (`drb-01`..`drb-12`), and 6 **Mobbin Production Flow & Docs** archetypes (`mob-01`..`mob-06`) with explicit **Usability Gates**, **Anti-Dribbblisation Gates**, and **Flow/Edge-State Gates**. |
| `calibration-pairs.json` | **50 human-anchored judge calibration pairs** (`cal-01`..`cal-50`) covering Apple ADA craft wins, usable Dribbble wins, Mobbin/ADA 2026 flows, P9 strategy/taste/anti-homogeneity wins, Fake-iOS / AI-slop / optical-alignment / hollow-void traps, Dribbblisation usability traps, and diagram/docs/empty-state/paywall traps (target human agreement `>= 82%`, swap consistency `>= 80%`, anti-trap recall `>= 85%`). |
| `references/` | Gitignored local screenshot slot (`*.png`, `*.jpg`, `*.webp` ignored) so developers can optionally drop real local Apple ADA, Dribbble, or Mobbin reference screenshots without committing copyrighted media to the public repository. |
| `fixtures/` | **36 executable P9 CI benchmark fixtures** (`manifest.json` + 16 Gold Positive HTML boards + 20 Adversarial Trap HTML boards) covering iOS 26 Liquid Glass, Android M3 Expressive, WeChat MiniProgram, macOS Split Workbench, SaaS Bento + Sticky Table, Editorial Paper Open Table, Minimal Workbench, Warm Async Workspace, Canonical 1280×720 Deck, Orthogonal Architecture SVG, Scannable API Tech Docs, Actionable Empty/Calibrating State, Linear Keyboard-First Flow, P9 Design RFC, P9 5-State Lifecycle, and 20 adversarial anti-pattern traps. |
| `run-eval.mjs` | Zero-dependency Node 22+ CLI runner for the P9 self-audit (`--audit-self`), 36-fixture CI benchmark gate (`--benchmark-ci`), deterministic Layer 1/3 probes, reference benchmark scoring (Usability × Craft × Flow), swap-debiased Bradley-Terry MLE + bootstrap 95% CIs, Swiss matchmaking, and statistical promotion gates. |

## Quick Usage

```bash
# 0. Run the 36-fixture executable CI benchmark suite (16 Gold Positive + 20 Adversarial Traps) or P9 self-audit
node plugins/agy-design/evals/run-eval.mjs --benchmark-ci
node plugins/agy-design/evals/run-eval.mjs --audit-self
# Strict CI mode: fail loudly if real headless Chromium CDP cannot launch, and append Markdown scorecard
node plugins/agy-design/evals/run-eval.mjs --benchmark-ci --require-browser --summary-md "$GITHUB_STEP_SUMMARY"

# 1. Inspect all 24 Apple ADA & Dribbble reference benchmarks + local screenshot slots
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

## 36-Fixture CI Benchmark Matrix (`--benchmark-ci`)

`run-eval.mjs --benchmark-ci` executes every board in `fixtures/manifest.json` inside an isolated temporary `.design/` workspace through `runDesignProbe`, verifies the Anti-Dribbblisation dual-score cap (`<= 49`), and runs math harness self-checks (50 calibration pairs, Bradley-Terry bootstrap ordering, and promotion gate checks).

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

- **Anti-Silent-Skip Contract**: Passing `--require-browser` (as GitHub Actions CI does) probes Chromium CDP upfront and exits with status `1` loudly if headless Chrome cannot launch. Without `--require-browser`, environments that block headless browser execution transparently report `mode: "static-only-fallback"` (`browserExecuted: false`).
