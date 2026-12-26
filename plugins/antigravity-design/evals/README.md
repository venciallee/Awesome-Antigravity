# Antigravity Design — Offline Eval & Reference Benchmark Suite

This directory provides a zero-dependency offline evaluation and hill-climbing harness for quantitatively measuring improvements to Antigravity Design's skills, starter components, and Design Packs.

## Benchmark Assets

| File | Purpose |
| :--- | :--- |
| `golden-suite.json` | **56 stratified golden prompts** (12 marked `canary: true`) across Mobile UE (iOS / Android / MiniProgram), Web Frontend, Wireframes/Flows, Decks/Docs, Motion/3D, and Interactive Prototypes + Anti-Slop Traps. Every prompt links to `referenceBenchmarkIds`. |
| `reference-benchmarks.json` | **24 structured reference benchmarks**: 12 **Apple Design Awards (ADA) & Apple-Craft** archetypes (`ada-01`..`ada-12`) + 12 **Top Dribbble Craft** archetypes (`drb-01`..`drb-12`) with explicit **Anti-Dribbblisation Usability Gates** (WCAG 2.2 AA `4.5:1`, `APCA Lc >= 60`, `>= 44pt`/`48dp` targets, `>= 12px` type floor, zero overflow). |
| `calibration-pairs.json` | **30 human-anchored judge calibration pairs** (`cal-01`..`cal-30`) covering Apple ADA craft wins, usable Dribbble wins, Fake-iOS / AI-slop traps, and Dribbblisation usability traps (target human agreement `>= 82%`, swap consistency `>= 80%`, anti-trap recall `>= 85%`). |
| `references/` | Gitignored local screenshot slot (`*.png`, `*.jpg`, `*.webp` ignored) so developers can optionally drop real local Apple ADA or Dribbble reference screenshots without committing copyrighted media to the public repository. |
| `run-eval.mjs` | Zero-dependency Node 22+ CLI runner for deterministic Layer 1/3 probes, reference benchmark scoring, swap-debiased Bradley-Terry MLE + bootstrap 95% CIs, Swiss matchmaking, and statistical promotion gates. |

## Quick Usage

```bash
# 1. Inspect all 24 Apple ADA & Dribbble reference benchmarks + local screenshot slots
node plugins/antigravity-design/evals/run-eval.mjs --list-refs

# 2. Run the 12-prompt fast smoke summary (or probe a target .design workspace)
node plugins/antigravity-design/evals/run-eval.mjs --smoke
node plugins/antigravity-design/evals/run-eval.mjs --smoke --workspace /path/to/workspace

# 3. Run reference-anchored evaluation (auto-detects local PNGs in evals/references/)
node plugins/antigravity-design/evals/run-eval.mjs --ref-eval
node plugins/antigravity-design/evals/run-eval.mjs --ref-eval --references-dir /path/to/local/refs --workspace /path/to/workspace

# 4. Compute swap-debiased Bradley-Terry Elo + 95% bootstrap CIs from pairwise VLM matches
node plugins/antigravity-design/evals/run-eval.mjs --arena matches.json --out arena-report.json

# 5. Evaluate statistical promotion gate (HPR >= 95%, ΔBT-Elo CI > 0, max modality drop <= 5%)
node plugins/antigravity-design/evals/run-eval.mjs --gate baseline.json candidate.json
```

## Optional Local Reference Screenshots (Zero-Copyright-Commit Workflow)

1. Save local reference screenshots into `plugins/antigravity-design/evals/references/<id>.png` matching IDs in `reference-benchmarks.json` (for example `ada-01.png` for Apple Weather-class telemetry or `drb-02.png` for AI SaaS Bento 2.0).
2. `evals/references/.gitignore` automatically excludes `*.png`, `*.jpg`, `*.jpeg`, and `*.webp` so copyrighted screenshots are never committed.
3. When `--ref-eval` runs:
   - Benchmarks **without** a local image run in **`rubric-anchored`** mode (deterministic Pack rules + structural targets + VLM rubric IDs).
   - Benchmarks **with** a local image unlock **`visual-reference-pairwise-bt`** mode for side-by-side VLM craft comparison + Bradley-Terry scoring.
4. **Craft vs. Usability Dual Score**: Every benchmark requires **both** a Craft Score (`>= 75`) and a **100% passing Usability Gate** (`p0Count === 0`, WCAG 2.2 AA contrast, touch target & safe-area compliance, zero overflow). A Dribbble-pretty mockup that fails Layer 1 usability always receives `dualPassed: false` and a capped composite score so thumbnail eye-candy can never pass promotion gates.
