# AGY Design — Offline Eval & Reference Benchmark Suite

This directory provides a zero-dependency offline evaluation and hill-climbing harness for quantitatively measuring improvements to AGY Design's skills, starter components, and Design Packs.

## Compare UI skill revisions

Use the [paired UI study](ui-study/README.md) for 24 tasks across seven product families, repeated generation, local browser replay, reversed blind judgments and same-version controls. The report separates production reliability, task fit and craft, with nine diagnostic dimensions. Keep generated material outside source control.

用[界面对照评测](ui-study/README.md)比较两版 Skill 的首稿。24 题覆盖 7 类场景，支持重复生成、浏览器回放、换序盲评与同版本对照。按题汇总，分别报告生成稳定性、任务表现和视觉工艺。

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
- Record `pass` only after verifying the required behavior, `fail` for a reproduced defect, or `unverified` with the blocker. A missing review stays unverified. The summary exits nonzero unless all 17 pass. It does not launch a model or infer success from a screenshot.

每题使用独立空目录，只发送打印出的题面。C05 要先保留暖光场景，再在同一会话发送 `followUp`。作品、工具版本和评审记录放在仓库外。按 `game-cg-suite.json` 的评审步骤试玩或播放，记录输入或时间码及实际结果。反例用于识别缺陷，盲评问题留给独立体验者。行为验证通过记 `pass`，复现缺陷记 `fail`，缺证记 `unverified` 并说明原因。漏评也计入未验证。只有 17 题全通过才返回零。汇总命令不会启动模型，也不会凭截图判定通过。

Example review file / 评审文件格式示例

```json
[
  { "id": "G01", "verdict": "unverified", "evidence": "No boundary replay available." }
]
```

### Acting and lighting in v2 / 第二版角色表演与布光

The original twelve briefs keep their IDs. Five new briefs bring the totals to seven games, seven CG shots and three interactive animation tasks. Import a version 1 score file directly. The report identifies the input version and leaves all five additions unverified. Compare matching IDs across versions, since the denominators differ.

原有十二题的题面与编号不变。新版共七道游戏、七道 CG、三道交互动画。可直接导入第一版评分文件，报告会标明来源版本，新增五题均保留未验证。跨版本比较请只选共同题号，避免混用分母。

| ID | Review exercise / 评审重点 | Injected fault in the browser fixture / 自动回放反例 |
|---|---|---|
| G06 | Check stance, toe roll and stopping against a seam · 观察承重、抬跟、停步 | Mid-step slide · 中途滑步 |
| G07 | Mirror the target before the head turns and retry both doors · 换向注视与双门重试 | Frozen pupils · 瞳孔不动 |
| C06 | Compare matched expressions and record an independent first read · 同拍表情对照与独立首看 | Mouth-only variation · 两版只改嘴 |
| C07 | Move and block one light at a fixed camera · 固定镜头移灯和遮光 | Fixed shadows · 阴影不动 |
| X03 | Cancel before contact and during lift, then try a distant object · 合拢前、悬空时取消和超距重试 | Lift before grip · 未夹稳先离座 |

For each new case, copy its `checks` object from `--template` into the quick review row or fill it in place for `--score`. Each of the three checks takes a `result` (`+`, `-`, `?`) and an `evidence` string. Cite a frame, interaction trace or observation for each pass or failure. A negative overrides a pass, a missing check prevents a pass, and an unknown key is rejected. For C06, hide take names, change playback order and cite an independent viewer's account under `reading`. Leave it unknown without one. The CLI validates the record structure. The reviewer is responsible for evidence quality.

新题用 `--template` 生成的 `checks`。简评把对应对象复制到单题记录里，细评直接填写。每项填 `result`（`+`、`-`、`?`）和 `evidence`。通过或失败均须提供时间码、操作记录或可定位的观察。失败优先，漏项不能通过，未知键会报错。C06 隐去版本名、交换播放顺序，把独立观察者的首次解读记在 `reading`，无人观察时保留问号。命令检查记录格式，证据质量由评审者核实。

Example of a partial G06 review / G06 缺证示例

```json
[
  {
    "id": "G06",
    "verdict": "unverified",
    "evidence": "Foot detail available. No input replay.",
    "checks": {
      "plant": { "result": "+", "evidence": "Frames 8–11 show the toe at the same seam." },
      "roll": { "result": "+", "evidence": "Heel rises on frame 10. Toe clears on frame 12." },
      "stop": { "result": "?", "evidence": "Missing stop and reverse inputs." }
    }
  }
]
```

### Evidence and scoring / 证据与评分

[Reference library](game-cg/library.json) · [Scoring anchors](game-cg/anchors.json) · [Profiles, principles and paired examples](game-cg/profiles.json)

The library links to work, production notes and research. Each card describes one observation exercise. Links are for study only. All examples in the scoring guide are invented. Keep the evaluation directory out of the generator's workspace.

参考库按作品、制作案例与研究分类，每张卡说明观察对象和对照方法。外部作品仅供学习，评分示例为原创。生成工作区只应收到题面，评测目录由评审方保管。

```sh
node evals/run-eval.mjs --game-cg --rubric
node evals/run-eval.mjs --game-cg --template
node evals/run-eval.mjs --game-cg --score reviews-v2.json
node evals/run-eval.mjs --game-cg --html reviews-v2.json > report.html
node evals/run-eval.mjs --game-cg --pairs
node evals/run-eval.mjs --game-cg --calibrate ballot.json
```

1. Save the template outside the repository. Set a run label, record the build and time budget, and archive the first output before any retry. Record a separate review after repair. For C05 retain both versions. Do not compare runs with different inputs as a controlled experiment.
2. **L0** covers launch, actual behavior, task constraints and recovery. Enter `+`, `-` or `?` for each gate with an observation, input trace or blocker. One failure blocks acceptance. Missing cases stay unverified. The CLI exits nonzero for failed or unverified gates. A zero exit code only certifies that reviewers passed all gates.
3. **L1–L4** cover visuals, motion, domain skills and experience. **L5** rates the generator separately using its own tool history. External tester actions never count as agent self-verification. X tasks have both work profiles and count once in the gate totals.
4. Enter four integers or missing values per dimension, in anchor order. Use 1 for the negative example, 3 for adequate performance and 5 for the positive example. Use 2 or 4 only for intermediate behavior. Record concrete evidence with every scored dimension. Keep `null` for missing evidence and the preset `"na"` for excluded items. All briefs are silent. Score visual effects separately. Only C05 requests a second creative turn. Use `panel` to reference independent playtest records for the appeal group, surprise and recognition. Never infer these from a screenshot.
5. Within each profile, the four items divide the dimension weight equally. Multiply the listed focus weights by 1.25, then renormalize over applicable items. This multiplier is a pilot hypothesis. The diagnostic mean uses observed weights only. Coverage is their fraction of applicable weight. The range assigns all unknown items 1 or 5. A final work score requires all applicable evidence and a passing gate. Agent scores require complete evidence. The dimensional summary gives each observed task one vote per dimension, including failed cases, and reports sample counts. No global work/agent average is computed.
6. For calibration keep the key private and distribute the two shuffled forms separately. Collect A, B, tie or null, then reassemble the original envelope. The report counts correct choices and consistent opposite-side choices across completed pairs. A tie is answered but neither correct nor consistent. These text exercises test the rubric, not visual expertise or agreement with real players.

1. 将模板保存到仓库外，填写批次名，记录版本、时限及首轮产物。修复后另记一轮，C05 留存改灯前后两个版本。条件变化时仅作描述性对比。
2. **L0** 分别核验入口、实际行为、题面约束与恢复能力。逐项填 `+` 通过、`-` 失败、`?` 缺证，在 observation 写下具体操作与结果。任一失败即不通过，漏题保留未验证。失败或缺证时命令返回非零。零退出码仅代表所有题的基础验收通过。
3. **L1–L4** 评价视觉、运动、专业能力和用户体验。**L5** 依据生成端自身的工具历史独立评价 Agent，不能把外部测试者做的复核算给它。X 题同时评价游戏和动画，基础验收只计一次。
4. 各维度按表中顺序填写 4 项。1 分对应反例、3 分对应合格、5 分对应正例，2 和 4 分用于相邻两档之间。每组已评分项必须记录证据。缺证保留 null，不适用保留预填的 na。本套题静音，视觉特效可单评。仅 C05 明确要求第二轮创作。情感与趣味性、惊喜、辨识度需要在 panel 中引用独立体验记录。
5. 每维四项等分权重，题型重点项权重乘 1.25，再对适用项归一化。此系数为试评假设。诊断均分仅统计有证据的权重，覆盖率分母包含全部适用权重。区间上下界分别将缺证项按 1 分和 5 分代入。作品总分要求证据完整且通过 L0，Agent 总分要求证据完整。维度汇总时有证据的每题一票，含失败作品，附题数与观察项数。作品和 Agent 不合并为一个分数。
6. 校准时保留答案，分开发放两份乱序对照表。填 A、B、tie 或 null 后重组原始文件。输出统计正确选择次数和交换位置后仍选同一内容的题数。平票计为已答，不算正确或一致。文字校准题用于核对判断规则，不能代替真实玩家或视觉专家的标注。

## Automatic game and CG regressions / 游戏和 CG 自动回归

For any change selected by the AGY Design CI area, including plugin files and shared workflow changes, the **Game and CG browser regressions** job runs on pull requests and again on pushes to main. It feeds into the required `ci-ok` check. Run it locally with Node 22+ and Chrome or Chromium from the plugin directory.

当 PR 或 main 推送涉及 AGY Design 插件或共享 CI 配置时，**Game and CG browser regressions** 会自动运行，结果纳入 `ci-ok`。本地可在插件目录使用 Node 22 及以上版本和 Chrome 或 Chromium 复测。

```sh
node evals/game-cg/ci.mjs --output "${TMPDIR:-/tmp}/game-cg"
node evals/game-cg/ci.mjs --base /path/to/previous/plugins/agy-design --output "${TMPDIR:-/tmp}/game-cg-compare"
```

- The job builds small, controlled boards for all seventeen IDs through the runtime and drives keyboard, pointer and timeline events in Chrome. Each case checks a specific part of the pilot brief. It checks visible state, detects covered stages and compares rendered frames. The C05 test also checks scene data through a lighting update and renders front and side views through the offline fallback.
- Missing Chrome, runtime errors, a failed current replay, missing cases, or failure to detect any of nine deliberately broken boards fails the job. A previous version that cannot play a particular case is identified in the report. That case still has to pass on the current runtime.
- Compare the same fixtures on the previous and current runtimes. The summary shows the largest fraction of changed pixels per case. A pixel counts when any channel differs by more than 16 on a 0–255 scale. Visual change alone calls for inspection. Download the `game-cg` artifact within seven days for PNGs, JSON and Markdown. Keep the output directory separate from the repository.
- The offline job uses the checked-in build, starters and game pack. It does not sign into a generator, use model credits or grade aesthetics. For changes to instructions or model behavior, use the separate generation and review protocol above. An unchanged image cannot establish unchanged model output.

- 17 个题号各有精简的固定画板，经过插件编译后用浏览器发送键盘、点击和时间轴事件。每题覆盖原题中的一个专项，检查可见状态、画布遮挡和关键帧变化。C05 还核对改灯后的场景数据，并通过离线回退引擎输出正面与侧面图。
- 缺少浏览器、运行异常、当前版本回放失败、漏题或未按预期识别九个故障反例中的任意一个，任务都会失败。基线个别题无法运行时会单独报告，当前版本仍须通过。
- 用相同输入对比前后版本，摘要列出每题变化最大的画面差异比例。任一颜色或透明度通道差值超过 16（满量程 255）就计为变化像素。纯画面变化留给人工核对。在七天内下载 `game-cg` 产物查看 PNG、JSON 和 Markdown。输出目录放在仓库外。
- CI 使用仓库内的运行时、组件和游戏设计包，不登录生成服务、不消耗模型额度、不评价审美。涉及指令和模型行为的变更仍需按前文的生成流程另行评测，固定画面未变无法证明模型输出未变。

Open `frames.html` inside the downloaded artifact for five normal and fault pairs. The new probes measure color regions on decoded stage screenshots and save their pixel bounds and counts under `results[].samples` in `report.json`. These masks are specific to the fixed 320 × 180 scenes. Apply the human review exercises to generated works. For example, a complete blink in the fixture tests eyelid clipping. Other performances may deliberately avoid blinking.

下载产物后打开 `frames.html` 查看五组正常与故障画面。新用例对浏览器舞台截图解码，按颜色区域测量边界与像素数，结果见 `report.json` 的 `results[].samples`。这些区域只适用于固定的 320 × 180 测试场景。生成作品另按题面和评审步骤验收。例如固定样例用完整眨眼检查眼睑遮挡，表演中有理由保持睁眼的作品无需照搬。
