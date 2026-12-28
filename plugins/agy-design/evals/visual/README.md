# Visual review

Run from the plugin root with Node 22+. Inputs are trusted local files. Use a private directory for panels, votes, and profiles. Keep these out of source control and handoff bundles. The CLI never contacts a model. A separate host review may send images to the selected model, so follow existing permissions and use only approved material.

## Start with pictures

```sh
node evals/visual.mjs find "mobile focus night"
node evals/visual.mjs panel evals/visual/seed.json review
```

Open `review/blind.html` locally. Choose independently on craft and task fit, enter visible evidence and download the result as `human.json`. Either side, a tie and neither are valid. Reloading clears unsaved choices. This is presentation blinding only. The HTML and neutral folders contain original PNG bytes including metadata. Use a new folder per run.

The six bundled studies and three variants are original fictional layouts. Rebuild them with `node evals/visual/render-library.mjs` and Chromium. They demonstrate visual relationships and carry no human quality labels. The starter pairs exercise the workflow. Keep evaluation tasks separate from examples, selection and tuning.

For new comparisons copy the schema in [seed.json](seed.json). Use stable lowercase IDs, one group per product family, a neutral task, and two distinct PNGs relative to the JSON. Match content, viewport, scale, interaction state and motion time. Check those manually. The tool checks dimensions, file bounds and digest binding. Use up to 100 pairs per batch, 16 MiB per file and 96 MiB encoded per batch.

## Independent review and repeated evaluation

Give a fresh independent reviewer only `review/first/` and the [blind comparison instruction](../../agents/design-verifier.md#blind-visual-comparison-separate-mode). Give another isolated review only `review/reverse/`. Return the filled ballot as JSON. For row 1 the two pictures are 1-1.png and 1-2.png. Keep order unchanged. Fill craft and task with the chosen digest from order, tie or neither. Record a visible reason in why. Actor labels describe provenance and are not authenticated. Never relabel model or test outputs as people.

```sh
node evals/visual.mjs route evals/visual/seed.json first.json 0 reverse.json
node evals/visual.mjs route evals/visual/seed.json human.json 0
node evals/visual.mjs compare evals/visual/seed.json human.json first.json reverse.json
node evals/visual.mjs tally evals/visual/seed.json human.json
node evals/visual.mjs diff concept.png preview.png
node evals/visual.mjs recheck original.json revised.json fresh-panel
```

For a revision copy the original manifest, keep the trials being revised and change only the screenshot paths and applicable attribution. Use recheck instead of panel. It requires the same IDs, exact task text, groups and pixel dimensions, plus a fresh render for each pair. Reviewers must return the original brief unchanged.

An order-dependent vote needs independent review. Neither requests fresh directions. Conflicting winners call for synthesis. A double tie stays undecided. After two unsuccessful repairs stop. A shortlist still requires normal acceptance checks. The [board workflow](../../skills/design-studio/references/visual-selection.md) governs regeneration. The CLI reports a decision and never silently edits a board.

Compare reports count agreement only for order-stable votes and include unstable cases in the denominator. For each release freeze a separate held-out manifest with A as baseline and B as challenger. Repeat with fresh reviewers and archive the version, task, budget and tally by group. Preserve ties and rejections. Small counts do not establish general improvement.

Diff decodes two PNGs in local Chromium and counts pixels with a difference above 16 in any channel. It lists the five most affected regions of a 6 × 6 grid, counting from the top left. Inspect these regions and repeat the actual action. This is a change locator, not a quality score.

## Optional feedback

To use a rights-cleared private library, supply a directory with `catalog.json` like the bundled one, plus source and rights fields per entry and a matching ID.png. Find uses exact space-separated tags. It returns up to three matches, with their design cue and failure risk. No overlap returns no results.

Only when the user explicitly requests it, annotate controlled trials with `"refs":["field","orbit"]` before creating the panel. These IDs identify the distinct references used for A and B. Do not infer attribution after voting. Use a separate training set and keep evaluation profiles frozen.

```sh
node evals/visual.mjs learn training.json human.json local.json --consent
node evals/visual.mjs find "mobile" - local.json
node evals/visual.mjs learn more.json new-votes.json updated.json --consent - local.json
```

Use the catalog directory instead of the dash for a private library. The profile contains only pair digests and votes by reference image digest. A pair counts once when both human choices agree on one design. A bounded preference bonus breaks relevance ties. It cannot displace a stronger tag match. This is local retrieval feedback, without model training. No automatic loading or cross-project sharing. Delete profiles and their copies to forget them. Delete separate raw votes, panels and downloads when no longer needed.

## 中文

从插件根目录执行上面的命令。先用 find 输入空格分隔的视觉需求词，查看匹配的图片、适用条件和风险。自备图库按内置 catalog.json 准备，补齐 source 和 rights，使用获准的同名 PNG。三组样例无预设赢家。正式验证另用未参与调试的新题。

用 panel 生成全新的私有目录，打开 blind.html，分别判断视觉完成度和任务适配，写下画面依据，下载结果。刷新清空未保存选择。页面与匿名目录包含原图及元数据，只隐藏展示顺序。请勿公开。CLI 不联网调用模型，另交给模型看图时遵守原授权范围。

复评用 recheck，对照首轮清单检查题目原文、分组、编号、截图尺寸以及是否更新了图片。两次独立评审各自只看 first 或 reverse 目录，按表单填写图片摘要、平手或都不选。route 的数字是已修订次数。顺序影响判断时请独立复核，双双落选就重新探索，两项赢家不同时合成新稿，最多修订两轮。compare 用人工票核对换序一致性与分类别命中数。tally 用于版本复测，固定 A 为基线，B 为新版。diff 要求同尺寸和 Chromium，定位变化后仍要实测交互。

仅在用户明确要求学习时，事先给训练样本标注配对参考图 refs，使用 learn 和 --consent。只有视觉与任务一致选中的人工票会影响相关参考图的同分排序。文件只保存去重摘要与计数，显式传给 find 才生效。请分开保管训练与测试数据，删除偏好文件及副本即可清除学习记录。另行删除不再需要的原始选票和评审页。
