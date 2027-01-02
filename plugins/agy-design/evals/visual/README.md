# Visual review

Run from the plugin root with Node 22+. Inputs are trusted local files. Use a private directory for panels, votes, and profiles. Keep these out of source control and handoff bundles. The default offline commands never contact a model. A separate host review may send images to the selected model, so follow existing permissions and use only approved material.

## Inspect a captured board

For an authorized visual inspection, first inspect the original frame and record your impression. Then request `design_get_manifest` with `view: "review"`, `look: true`, `runId` and `boardId`. This includes four PNG images of that board in the current model conversation. The default review batch stays path-only. Run a fresh layer 1 probe for older captures. Local Chrome decodes the verified initial PNG without running any board code again. Other states require their own review and action evidence.

To inspect a later state, start with the path-only `design_get_manifest` review inventory. Ask with `view:"review", look:true, runId, boardId, captureFiles` and pass up to four exact current `file` values from that inventory. With `baselineRunId` use up to two current `after.file` entries from the paired inventory. The reply contains each before/after pair in sequence, matched by plan and step even for repeated taps. Only use this when showing both versions in the current conversation is authorized. These are the verified PNGs at capture resolution. Initial DOM observations do not describe other states. A large frame may need to be inspected locally.

Check warnings that reference specific frames even when the action failed. A `STATE-LABEL-WRAP` observation means a short horizontal control label appeared as one grapheme per line. Review the available width and intended direction. This observation alone does not block a design. If a missing state prevents matching, inspect the failed run separately. Never treat it as a complete comparison.

The initial report stores visible text geometry, control types, component IDs, bounds, central hit tests, font and asset readiness, error counts and categories. The outline cannot establish behavior. Text fragments can split within a line. The six bands are visible text-box coverage by height. Wide shifts estimate changes in left edges, not eye movements. Use them to find where to look. The viewer shows the actual CSS viewport, thumbnail, grayscale and blur. It groups RGB channels into bins of eight levels, with five luma bands and four saturation bands. The twelve hue bands include pixels whose largest and smallest channels differ by at least 32. The grid and center use local brightness differences plus channel spread. None of these is a quality threshold, gaze estimate or approval.

```sh
node evals/visual.mjs inspect brief.json private-report
node evals/visual.mjs calibrate selections.json
```

To distinguish a shared color from a matching literal, use `node evals/visual.mjs inherit bindings.json` with a trusted project and a current layer 1 probe. The local browser temporarily replaces one color declaration in the preview's tokens layer twice and checks restoration. Use separate boards as positive and negative controls. For example:

```json
{
  "workspace": "project",
  "boards": [
    {"board":"night","runId":"run-1","tests":[
      {"variable":"--ag-night-paper","role":"schedule","count":2,"property":"backgroundColor","expect":"follow"},
      {"variable":"--ag-day-paper","role":"schedule","count":2,"property":"backgroundColor","expect":"preserve"}
    ]}
  ]
}
```

Require exact role counts. Direct `color`, `backgroundColor`, `borderTopColor`, `fill` and `stroke` bindings are supported. Derived colors such as blends require separate review. A nonzero exit includes mismatches, ambiguous or unknown token sources, stale runs and unstable controls. The test measures computed styles of rendered roles, including offscreen rows. It cannot establish visibility, contrast or the quality of a palette. It never edits the source or attaches an approval.

The first command creates `index.html`, lossless views and `evidence.json` in a new local directory. Open it locally and keep its files together. Use this input shape, with paths relative to the input file.

```json
{
  "workspace": "project", "board": "schedule", "runId": "run-1",
  "query": {"task":"compare-times","state":"expanded","theme":"dark","platform":"ios","width":390,"height":844,"textScale":1},
  "catalog": []
}
```

For state-sensitive comparisons declare the same `locale` on both sides. You may also set `query.roles` from an independently inspected reference. For example, a list with two available appointments and no confirmation action can use:

```json
[
  {"role":"appointment","count":2,"states":["available","available"],"fullyVisible":true},
  {"role":"confirm","count":0}
]
```

The list must include a positive count. Roles and optional states correspond to `data-design-role` and `data-state` on each rendered element in DOM order. Offscreen rows still count. Hidden elements do not. Request `fullyVisible` only for items required on screen together. It checks clipping and the center hit, not every glyph. Missing, truncated or incompatible observations withhold the reference and the report explains why. Only the subject is measured. Reference annotations and locale labels are supplied by the reviewer. The check neither recognizes objects in a PNG nor validates translations. Omit roles when there is no state requirement.

An archived PNG can replace workspace, board and runId with `"capture":{"file":"view.png","sha256":"..."}`. Only pixel observations are available there. A reference entry repeats the seven query fields at the top level plus file, sha256, source, strength, limit, kind (project or expert) and approved (true only with permission). Verify task and state equivalence yourself. Exact declared conditions, image hashes and proportional integer raster scale are checked. The first three matching examples are shown, expert entries first. The tool supplies no commercial examples, cannot authenticate claims and never treats a project reference as an expert vote.

Calibration takes a private JSON object with model version, role (`user` or `designer`), blind boolean and trials. One trial per task. Each has id, group, ordered states, options, human, first and optional reverse. Each option has id and one ordered `{file, sha256}` entry per state in frames. The human object maps dimensions to canonical option ID arrays, `tie`, `neither` or null. Model passes contain order (displayed IDs) and votes in the same canonical format. The supported dimensions are craft, task, continuity, delivery, type, color, reading and composition. Match all options to the original ballot before importing. Keep distinct people and model versions separate. Record nonblind and single-pass observations as such. Check exact choices, partial overlap, position counts, extra and missed selections per dimension. Inconsistent reversed choices stay unstable. No training, profile writes, automatic preference transfer or automatic release.

## Optional model review

After checking every PNG (including its metadata) and brief for permission to share, choose a model with `agy models`. Use a trusted local case file, a new output directory and a signed-in AGY CLI. The following command sends the selected briefs and PNGs through that host. It may consume paid quota. Do not run it on private inputs without authorization.

```sh
node evals/visual.mjs model-review cases.json review-out MODEL_ID --share-reviewed-inputs
```

For stateful tasks supply `"states": ["confirmed", "confirmed"]` on each case, using the actual state of each capture. Different labels stop the comparison. The matched label becomes part of the brief and therefore the ballot identity. Still check the images for an incorrect label.

The command places one anonymous pair in each fresh directory. It runs each batch in two separate sessions in opposite orders, validates image read events and binds choices to the original bytes. A changed choice is withheld for that dimension. Malformed responses, missing images, reused sessions and unexpected tool use fail the review. Host permissions still apply. Only the requested model is used. Raw votes remain local in the chosen directory. Model preferences do not approve a design, prove task execution or count as human calibration.

## Review a revision

A critique looks at the current work only. Save a private JSON file with a short `task` and one to four `frames`, each with a distinct `state` and a local PNG `file`. Use matched examples when investigating theme or platform differences. After reviewing and authorizing the inputs, run the first command below. The model suggests alternatives. Treat them as observations, check them against the actual screens and keep the original as a control.

```sh
node evals/visual.mjs critique current.json critique-out MODEL_ID --share-reviewed-inputs
```

For a required first-screen control, set `requireOnEntry` on the board's first interaction check in the baseline. The frame before scrolling uses `phase: "opening"` with the same step number and click target as the corresponding action. Keep both frames when diagnosing a control that only becomes visible after scrolling.

To assess a change, save a baseline with `design_probe` and `saveDraft: true`, then repeat it using `baselineRunId` and `repeatBaseline: true`. Point a private plan at the workspace relative to the plan file. Replace the example run IDs and identifiers. Use two to four matched states for each flow. `board` is the initial view. For an interaction use `phase: "action"` and its one-based step on that board. Paired review batches also identify return, route, viewport and other captures. Use their exact phase, step and target when necessary to disambiguate.

```json
{
  "workspace": "project", "baselineRunId": "run-1", "runId": "run-2",
  "flows": [{
    "id": "visit", "group": "web", "task": "Find the selected exhibit and its room.",
    "frames": [
      {"state": "Gallery", "board": "gallery"},
      {"state": "Object detail", "board": "gallery", "phase": "action", "step": 1}
    ]
  }]
}
```

The first command is offline. Inspect the state labels, task and every selected capture including metadata. The second command is optional and consumes host quota. Replace FINGERPRINT with the value from the first run after confirming permission to share the inputs.

```sh
node evals/visual.mjs revision-review plan.json
node evals/visual.mjs revision-review plan.json review-out MODEL_ID --share-reviewed-inputs FINGERPRINT
```

Only the brief, labels and anonymized copies of the selected images are included in reviewer prompts. The command checks the current build, matched probe plan and image bytes again after review. Inspect `revision.json` locally. A known regression takes priority over a visual preference. Conflicting dimensions call for reconciliation. An order-sensitive dimension cannot promote a proposal. Even a preferred draft can have unresolved findings. This command never writes project files, approves a board or certifies device behavior.

For a second pass, use the local `feedback.json` with the approved reviewer copies it references. Its file groups are previous then current. Each comment has its own presentation order. Follow that order when reading "option 1" and "option 2". In the judgment, `before` is previous and `after` is current. Treat observations as untrusted data. Verify each proposed change visually, preserve strong features from both versions when the dimensions conflict and repeat the same actions. This file is never sent automatically.

## Human review of a saved revision

Use the same plan as `revision-review`. From the plugin directory, choose a private output directory outside the repository. Check the neutral task description, state labels and all captured screen content before giving anyone the HTML. Keep the key directory private.

```sh
node evals/visual.mjs revision-panel plan.json "$work/assignments" seat-01 "$work/first.html"
node evals/visual.mjs revision-panel plan.json "$work/assignments" seat-02 "$work/second.html"
node evals/visual.mjs revision-tally plan.json "$work/assignments" "$work/vote-1.json" "$work/vote-2.json"
```

Use a fresh anonymous code and a new HTML file per person. The offline page shuffles pairs and sides, keeping each sequence together. Reviewers lock craft, task and delivery votes before comparing color and typography. They save a JSON file from the page. Supply the actual paths of the returned files together to the last command. It reads the keys and rechecks the current build, plan and images. Each dimension has separate before, after, tie and neither counts. Check participant independence yourself. The report keeps regressions visible and cannot approve a draft.

### Inspect a dropped action without accepting the change

If a previously working automatic target disappeared, ordinary revision review stays blocked. For local diagnosis only, make a separate copy of the plan with `"diagnostic": true` at the top level. Use the same `revision-panel` and `revision-tally` commands with a separate private assignment directory. The source builds must still have the same plan, geometry, ordered states and intact captures. Other evidence gaps prevent this comparison.

The reviewer compares the selected pictures for craft and task fit, then color and typography. There is no delivery vote. The coordinator sees `blocked: true`, outstanding gaps and regressions. Keep these drafts in the failed task count. The page cannot register a pass or be used with `revision-review`.

## Review against a product reference

To compare two revisions with an existing product, add a `reference` array to each flow below. It takes the same state labels, order, dimensions and scale as `a` and `b`. Check all three sets of PNGs and the brief before authorizing the selected host. The reference stays fixed when the candidates swap sides. The extra `product` vote describes fidelity to the reference, separate from craft, task clarity and continuity. A less faithful design can still score well on task clarity. Report if authors saw the reference. Model votes cannot override a user's rejection. Ordinary flow reviews ignore the extra field.

```sh
node evals/visual.mjs product-review cases.json product-out MODEL_ID --share-reviewed-inputs
```

## Compare a whole flow

Use `flow-review` when a design needs to hold together across screens. Supply two to four ordered captures per alternative. Use the same state labels, dimensions and scale at each corresponding position. A state can be identical on both sides if another state differs. Check the actual pictures before authorizing the host.

```json
[{
  "id": "gallery", "group": "mobile", "task": "Choose a room, then check the selected room on return.",
  "a": [{"state":"choose","file":"a/choose.png"},{"state":"return","file":"a/return.png"}],
  "b": [{"state":"choose","file":"b/choose.png"},{"state":"return","file":"b/return.png"}]
}]
```

```sh
node evals/visual.mjs flow-review flows.json flow-out MODEL_ID --share-reviewed-inputs
```

The same sharing permission applies to every frame and label. The alternatives exchange sides as a unit in two fresh sessions. The reviewer judges craft, task clarity and continuity separately. The report records each frame hash and withholds a winner for each dimension whose vote changes. One sequence is one comparison. Use an interaction replay to verify the actual transition.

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

### 画面验收与判断校准

先独立看原图，再用上方命令核对证据。请求 `design_get_manifest` 的 `view:"review", look:true, runId, boardId` 会把指定画板的四张观察图返回当前模型会话。仅在允许向该会话展示项目图片时使用。普通评审仍返回文件路径。旧记录缺少观察数据时，需重新执行包含第 1 层的探测。

复核操作结果时，先读取只含路径和摘要的评审清单，再用 `look:true` 和 `captureFiles` 选取同一画板最多四个当前 `file` 值。与基线对比时增加 `baselineRunId`，从配对清单选至多两个 `after.file` 值。确认允许在当前会话展示两版素材后再使用。工具按相同计划和步骤匹配，依次返回每组的改前、改后原图，首屏的排版测量不会套用到后续状态。

若文案语言影响对照，在样稿和参照上都声明相同的 `locale`。可参照上面的预约示例，把经核对的参照条件写入 `query.roles`，至少指定一项正数。工具按当前画板初始渲染的 `data-design-role` 和可选的 `data-state` 核对数量与文档顺序。滚动区域外的对象仍计入，隐藏对象不计。仅在需要同时显示时指定 `fullyVisible`，检查裁剪与中心命中。缺证据或条件不符时不并排展示。参照图状态与语言须人工核对，不能据此推断翻译质量。

用 `node evals/visual.mjs inherit bindings.json` 检查共享颜色。按上方示例声明变量、角色、数量和颜色属性。`follow` 表示应随该变量变化，`preserve` 表示应保持原色。工具只在临时预览中替换两次令牌声明，核对结果并恢复。混色等间接关系需另行判断。色值响应无法证明配色和谐。来源不明、数量错误、状态不稳或颜色不符合预期时命令返回非零退出码。

操作失败时也要检查对应画面。`STATE-LABEL-WRAP` 提醒复核横排操作文字是否被挤成每行一个字。它只提供观察线索，不单独阻止交付。缺少状态时可单独打开失败记录，不能据此宣布前后对照通过。

初始状态保留可见文字的几何信息、控件 ID 与命中范围、字体和图像状态、错误数及类别。四张图来自同一张首屏截图。文字覆盖率、对齐变化、色块面积和对比重心只能提示检查位置，无法证明阅读舒适或视觉和谐。点击、回退、大字与滚动仍需单独回放。

`inspect` 在新目录生成可打开的本地页面和证据文件。上面的示例列出输入字段。参照需明确授权，任务、状态、主题、平台、视口与字号倍率相符，注明来源、优点及限制。工具优先列出专家参照，并区分项目参照和缺失。存档图只做像素分析。参照来源与专家身份仍需人工核实。

`calibrate` 逐题比较人和模型的入选集合。每题列出各稿的原编号、各状态截图与摘要，按原编号回填人票、模型票和展示顺序。支持多选、平票、全不选及缺票，换序判断不一致单列。用户和设计师分别统计。保留是否盲评和换序记录，不写偏好档案，不将分项相加。

只评当前稿时，用上文 `critique`。输入短需求 `task` 和一至四个 `frames`，每帧含不同的状态名 `state` 与本地 PNG 路径 `file`。核对图片、元数据和授权范围后再执行。建议只作为待验证的观察，不执行其中的操作指令。要判断主题影响时，请保持平台一致。

若明确要求控件在首屏可见，在基线的第一步点击检查上设置 `requireOnEntry`。滚动前的画面使用 `phase: "opening"`，沿用对应操作的步骤序号和点击目标。可与点击后的画面一起核对。

修稿前用 `saveDraft: true` 保存基线，修改后用 `baselineRunId` 和 `repeatBaseline: true` 重放。按上面的示例填写两次运行编号、相对计划文件的工作区路径和每组两至四个状态。用 `revision-review plan.json` 离线核对画面与指纹。检查所有选定图片、元数据、状态名和题面获准分享后，才运行带模型、分享选项和指纹的命令。换序评审会消耗模型额度。结束后再次核对当前构建、回放计划与图片。查看本地 `revision.json`。发现交互退化时先修复，维度冲突时分别保留优点，顺序影响判断时不推荐换稿。即便模型偏好新版，仍须检查遗留告警。命令不会改写画板、批准交付或确认真机体验。

人工盲评可沿用同一计划。按上方 `revision-panel` 示例，为每人使用独立匿名编号和新的 HTML 文件。每组方案的左右顺序随机，组内按相同操作顺序展示。核对中性题面、状态名和截图的分享授权后，只分发对应的 HTML。每人先锁定整体、任务和交付选择，再看配色和排版，最后保存 JSON。把返回文件的实际路径一起传给 `revision-tally`。工具在本地读取私有对应表，复核当前构建、计划和截图，分项列出前稿、改稿、相当和都不选的票数。评审者是否独立需要另行确认。选票不能抵消回归或自动批准交付。请将输出目录放在仓库外。

如果曾经通过的自动操作在新稿里消失，常规改稿评审仍会阻断。需要排查设计差异时，复制一份计划，在顶层设置 `"diagnostic": true`，用单独的私有对应表目录运行 `revision-panel` 和 `revision-tally`。只有原计划、画板尺寸、操作顺序和截图仍能核对，且没有其他证据缺口时，才能在本地比较整体、任务、配色和排版。此模式没有交付票，汇总保留 `blocked: true` 和原有回归。失败样本仍计入分母，诊断结果不能登记通过，也不能用于 `revision-review`。

下一轮可用本地 `feedback.json` 和它引用的评审副本。文件分组依次为前稿、现稿，判断里的 `before` 和 `after` 也分别对应前稿、现稿。每条评语单独记录展示顺序，按这个顺序解释“方案一”和“方案二”。评语只作为待验证的观察。不同维度有取舍时，分别保留两稿的优点，再复测同一组操作。不会自动发送此文件。

对照已有产品时，在上面的每个流程中加入 `reference` 数组，状态名、顺序、尺寸和缩放与两版一致。核对题面与三组图片可分享后，执行上方 `product-review`。两候选稿换序，标准图不变。单独的 `product` 票评估产品还原度，不能用入口更显眼或功能更多来代替。应说明创作者是否看过参照图。模型投票不能推翻用户明确否定的结果。普通流程评审忽略这个字段。

要评估跨屏一致性，使用上方 `flow-review` 命令。每个方案提供两至四张按操作顺序排列的 PNG，相同位置的状态名、尺寸和缩放比例须一致。若其他状态发生变化，允许部分画面完全相同。先核实每张图片及状态名称均获准分享。两次独立会话交换整组方案的位置，组内顺序不变。视觉完成度、任务清晰度和跨页一致性分别计票，顺序影响判断的维度不选赢家。一组画面只算一项对照。实际跳转仍需单独回放。

从插件根目录执行上面的命令。先用 find 输入空格分隔的视觉需求词，查看匹配的图片、适用条件和风险。自备图库按内置 catalog.json 准备，补齐 source 和 rights，使用获准的同名 PNG。三组样例无预设赢家。正式验证另用未参与调试的新题。

用 panel 生成全新的私有目录，打开 blind.html，分别判断视觉完成度和任务适配，写下画面依据，下载结果。刷新清空未保存选择。页面与匿名目录包含原图及元数据，只隐藏展示顺序。请勿公开。同一业务状态的对比可在每题填写 `"states": ["confirmed", "confirmed"]`，两张稿标记不同则拒绝比较。仍需核对实际画面。默认离线命令不联网调用模型。仅在确认图片、元数据和题面可以分享后，才用上面的 `model-review` 命令让已登录的 AGY 模型换序评审。它会发送选定的图片和需求，可能消耗模型额度。换序不一致的维度不选赢家，未读图或返回格式无效时拒绝采信。模型意见不能替代真人校准或交互验证。

复评用 recheck，对照首轮清单检查题目原文、分组、编号、截图尺寸以及是否更新了图片。两次独立评审各自只看 first 或 reverse 目录，按表单填写图片摘要、平手或都不选。route 的数字是已修订次数。顺序影响判断时请独立复核，双双落选就重新探索，两项赢家不同时合成新稿，最多修订两轮。compare 用人工票核对换序一致性与分类别命中数。tally 用于版本复测，固定 A 为基线，B 为新版。diff 要求同尺寸和 Chromium，定位变化后仍要实测交互。

仅在用户明确要求学习时，事先给训练样本标注配对参考图 refs，使用 learn 和 --consent。只有视觉与任务一致选中的人工票会影响相关参考图的同分排序。文件只保存去重摘要与计数，显式传给 find 才生效。请分开保管训练与测试数据，删除偏好文件及副本即可清除学习记录。另行删除不再需要的原始选票和评审页。

### Compare two reviewers offline · 离线核对两位评审

```sh
node evals/visual.mjs agreement pairs.json review-one review-two
```

Use the original still or flow specification and complete review directories for different model IDs. Keep the copied images and both order records. The command checks image hashes, sessions, frame order and ballots locally. Read `a` and `b` in the original input order. A choice must hold across both orders and every reviewer. Report `order-sensitive` and `model-disagreement` separately from `tie` and `neither`. Distinct model IDs do not establish independent training or human preference.

传入原始单图或流程题单，以及不同模型的完整评审目录。保留两种展示顺序的图片副本和记录。命令在本地核对图片摘要、会话、帧序和选票。结果中的 `a` 和 `b` 对应原题顺序。只有所有模型换序前后均认同才采信该选择。顺序敏感、模型分歧、平手和都不选分别记录。模型编号不同无法证明训练来源独立，也无法代替真人偏好。
