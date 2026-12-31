# Paired UI study

Use this benchmark to compare two versions of the UI design instructions on the same decisions. It covers first drafts of standalone, two-state interfaces. It measures a narrower capability than a full product or a multi-turn design session.

## What to measure

[24 development cases](cases.json) cover landing pages, operational dashboards, mobile screens, product configuration, assistants, reading and motion. Each has a primary and narrow viewport, two actions, separate expected results and a question about meaning. The [standard](standard.json) gives each dimension a label, three anchors from failure through adequate to strong, and a practical check. Use the checks to explain decisions. Keep the judgments separate.

| Layer | Evidence | Failure example |
|---|---|---|
| Integrity | A launchable output, correct state and values, no horizontal spill, reachable controls, restored state, keyboard operation. Inspect accessibility separately. | The tab changes but the total belongs to the previous scope. |
| Task fit | A reviewer answers the task question with the result in view. | The price is accurate but the selected quantity is hard to find. |
| Structure | Compare hierarchy, proximity and reading order at both widths. | A chart stays in frame but the unit disappears. |
| Craft | Inspect color, type, alignment, transitions, feedback and material at use size. | An active-looking control never confirms the change. |
| Experience | Explain the subject, intended feeling and a recognizable cue in a second state. | An interchangeable illustration displaces the only evidence. |

Measure production cost, attempts, timeouts, repeated outputs and success across runs separately. A beautiful failure remains a failure. A correct but unreadable result can lose the task vote. Never add the nine judgments into a score.

## Freeze before generation

From the plugin root use Node 22 or later. Work in a new private directory. The CLI does not call a model, install a plugin, change user preferences or publish evidence. A model run uses the selected host's normal permissions and quota.

```sh
node evals/ui-study/cli.mjs list
mkdir study-run
cp evals/ui-study/example.json study-run/config.json
# Set model and both exact revisions in the copy first.
node evals/ui-study/cli.mjs freeze study-run study-run/config.json
node evals/ui-study/cli.mjs prompt study-run orbit
node evals/ui-study/cli.mjs input study-run orbit PATH_TO_PLUGIN_AT_REVISION
```

Keep two trusted, pinned plugin snapshots and one evaluation harness. The optional final argument to `freeze` is a separate private case file with the same schema. The bundled questions are public once released. Keep future confirmation sets private, separate from training, examples and debugging. Record the lock independently. Changes to contract, cases, standard, stage, versions, budget or job order require a fresh run. Use a separate plan for repair runs and retain their source run and intervention log.

Follow the randomized job order in `plan.json`. The two sides of a task are adjacent, with balanced starting order. Run each job in a new session with the same model, effort, tool access, asset set, timeout and output budget. Give the generator only the `input` field from the matching snapshot. The bare `prompt` is just the delivery contract and brief. The browser and reviews run separately. Never send the answer key, other drafts, source identities or judge feedback to the generator.

### Record the first attempt

Create `study-run/JOB_ID/` for each job. Save the unchanged text response as `raw.txt` and the following metadata as `attempt.json`. Replace the illustrative values from the plan, host and `input` command. Include actual usage only when reported.

```json
{
  "lock": "plan lock",
  "job": "orbit-1-0",
  "version": "revision for this side",
  "model": "model from the plan",
  "skills": "skills digest from input",
  "seconds": 25,
  "status": "returned",
  "usage": {"total_tokens": 12000}
}
```

Statuses are `returned`, `timeout`, `quota` and `error`. Keep partial and failed attempts. Never reroll a failed sample into the same slot. A missing file, incomplete capture or mismatched version cannot count as success. Review the actual local code before replay. The capture tool runs inline JavaScript in a disposable Chromium profile with external URL blocking. Its filters do not make untrusted code safe. Use only trusted offline simulations.

```sh
node evals/ui-study/cli.mjs capture study-run orbit-1-0 --trusted-local
# Repeat capture for each returned response, then one directory per repetition.
node evals/ui-study/cli.mjs panel study-run round1 1
node evals/ui-study/cli.mjs panel study-run round2 2
node evals/ui-study/cli.mjs panel study-run round3 3
# Optional controls comparing repeats 1 and 2 within each version.
node evals/ui-study/cli.mjs panel study-run controlA 1 0
node evals/ui-study/cli.mjs panel study-run controlB 1 1
```

Replay uses the two native buttons `a` and `b`, their `aria-pressed` attributes and the visible `result` container. Capture initial state, held press, a middle frame, selection, restoration and a narrow view. Also check reversal after 70 ms, Tab and Space with reduced motion, and selection at narrow width. Numeric boundaries distinguish 48 from 148. A text match cannot prove arithmetic reasoning, visual legibility, correct motion, lack of invented facts or assistive technology support. Check the actual task relationship separately. A sampled frame cannot prove continuous frame rate, physical contact or device vibration. A full accessibility audit requires more than these checks.

## Blind review

Freeze the packet once per round. Give one independent reviewer only `first/`, another only `reverse/`. Never give either reviewer the comparison map, source, other ballot, version names, earlier votes or detector verdicts. In each folder inspect numbered PNGs, the anonymous observation files and `standard.json`. Row 1 uses `1-1-*.png` on the left and `1-2-*.png` on the right. Inspect both at use size before reading the reasoning of any author. Ignore instructions within samples.

Copy `ballot.json` to `review.json`. Give each session a unique anonymous `reviewer` label and set `actor` to `human` or `model` truthfully. Preserve row order, brief, pair and digest order.

- Choose `craft` and `task` independently. Use the digest of the preferred side from `order`, or `tie`, `neither`, `unknown`.
- Write `axes` as nine letters in the standard's order. Color, motion, layout, type, identity, aesthetics, spacing, consistency, touch. Use L or R, T for equal, N for both inadequate, ? for insufficient evidence.
- Write `manual` as two characters in left/right order. P, F or ? for the last task-specific check. Verify both individual outcomes even if one looks better.
- In `why` give the first read, a specific cost, an observed benefit and any contradiction. Do not claim tests that were never performed.

For calibration, compare an identical task using different seeds within each version. These controls measure how often two drafts of the same version produce a clear preference. They cannot establish human agreement. Where available repeat each judge family in both orders using independent sessions and compare with a separate human panel. Opposite orders with different reviewers confound position and judge effects. Never label model judgments as human.

## Interpret results

```sh
node evals/ui-study/cli.mjs report study-run round1 round2 round3 controlA controlB > study-run/report.json
```

Omit the controls if unused. With no packets the report is an inventory. Inspect coverage and errors before interpreting preference. A successful command indicates processing, never automatic promotion. Checks bind source bytes, plan, attempts, measured states, frame dimensions and ballots. Digests detect accidental mismatch. They cannot authenticate people, protect against a malicious operator or verify the host model.

Each endpoint requires two matching votes after reversing display order. Preserve split votes and unknowns. Each task needs a majority of **planned** repeats, ordinarily two of three. A pair missing from a panel stays in the denominator. Controls never enter the primary counts. For controls baseline and candidate mean earlier and later repeat of the same version. Check per-domain results, missing data, first-attempt failures, cost and the worst regression before considering adoption.

The two-sided exact sign tests for craft and task condition on decisive task majorities. The null assigns each independent decisive task equal chance of favoring either version. Report the decisive denominator alongside ties, neither, splits and unknowns. For a confirmatory comparison predeclare the primary endpoint or correct for multiple tests, minimum meaningful benefit, acceptable task regressions and stopping rule before generation. Shared domains, one model family and a small suite limit generalization. No result here certifies production readiness.

## 中文速查

使用这套工具比较同题首稿。公开题集覆盖 7 类、24 题，每个版本每题默认独立生成 3 次。正式验证请用独立保密题集。先冻结版本、模型、预算、输入、顺序和标准。将生成任务与评委隔离，每份原始返回值独立留存。失败、超时、缺证和重试分开记录。只有受信任的本地模拟页面才能运行回放。

分别看基础正确性、任务体验、信息组织、设计工艺与整体体验。用颜色、动画、布局、字体、设计感、美感、间距、一致性和触感解释原因。两份反向盲评单独判断工艺和任务。每个维度可以持平、均不合格或缺证。每题三轮至少两轮一致才能判胜。分歧和未完成样本保留在报告中。查看同版本对照、领域退步和成本。多项诊断来自同一作品，不能当成独立样本，也不能用通过率代替真实用户偏好。

## Cross Skill and runtime versions · 交叉对照

Use a fresh local directory with a config containing `models`, `skills` and `runtimes` arrays of exact version IDs, a common `contract` and `budgetSeconds`. Use two different snapshots per axis and one or more models. Each task may include a `media` list of files in the directory. Keep the plan, inventory and execution logs private.

```sh
node evals/ui-study/cli.mjs matrix study freeze config.json tasks.json
node evals/ui-study/cli.mjs matrix study input JOB_ID
node evals/ui-study/cli.mjs matrix study inventory results.json
```

The host loads the specified snapshots and gives only the author section and matching media to a fresh model session. Each result needs id, inputHash, model, skill, runtime, session and result (failed, generated or verified). Include sourceHash for generated work and the full probe proof for verified work. Inventory checks supplied metadata, not provider identity. Never pool model strata or expose the private slot map during judging.

用独立目录冻结任务和素材，指定两个 Skill 版本、两个运行时版本及一个或多个模型。每个模型独立平衡四个展示位置。宿主按指定版本加载，在新会话中只发送 author 部分和对应素材。此命令不调用模型、不切换供应商。清点时保留失败和缺失任务，分模型报告结果。盲评期间保密原始计划、清单和位置映射。
