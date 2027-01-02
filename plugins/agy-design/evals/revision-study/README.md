# Offline mobile reading experiments · 移动端阅读离线对照

## English

Run from the plugin directory with Node 22+ and a local Chrome. Use a **new private directory outside the repository** for every study. Use trusted local boards, images and a reviewed, network-isolated model adapter. The adapter runs as local code with the caller's permissions. A fresh working directory is not a sandbox. No adapter, model, expert data or external sharing is configured by default.

```sh
study=evals/revision-study/study.mjs
node "$study" debug "$work/debug"
node "$study" baseline "$work/trial" "$work/tasks.json" pilot
node "$study" freeze "$work/trial" "$work/config.json" "$work/cases.json"
node "$study" run "$work/trial" "$fingerprint" "$work/adapter.mjs"
node "$study" issue "$work/trial" seat-01 panel "$work/selection.json" "$work/review.html"
node "$study" receive "$work/trial" "$work/response.json"
node "$study" report "$work/trial"
node "$study" retest "$work/trial" "$task" C
```

Set `work` to an existing private directory. `debug` creates 24 synthetic fault and control pages, their inputs, probe runs and four captures per page. Use it alone to test the instrument. Keep the debug cohort, known examples and prompt experiments out of pilot and confirmation sets.

1. Review the [task generator](fixtures.mjs) for the board schema. `tasks.json` is an array. Use unique task and source IDs. Record product, template, family (diff/log/list), one board, a neutral task, question and exact answer, a first declared action and expectations. Provide `targets` and `peers` with actual `data-ue-id` values for `identity`, `sign`, plain `text` and `scroller`. Include the focus in peers. Review additions, removals and symbols separately. Freeze `needsRevision` before editing. Only set `unseen` and `confirmed` for independently screened tasks. Pilot requires 24 and controls in each family. The first instrument tests one reading obstacle, associating an identifier and symbol with accessible text. It cannot certify general UX.
2. Use a JSON config with pinned `reviewer`, `editor`, SHA-256 `adapterHash`, positive integer `timeoutMs`, and preselected (0,1] floors `task` and `image`. For `confirmation` also predeclare proportions `minGain` and `harm`, and supply `exclusions` with previous source/product/template IDs. Inspect the frozen manifest and use the fingerprint printed by freeze. Each adapter call reads one JSON request on stdin and writes a single JSON reply matching its `format` and model version. See [protocol](protocol.mjs). Pin decoding settings and local weights in the adapter. No retries, conversation reuse, tools, network calls or model substitution. The operator must verify model identity and independence externally. The runner enforces one invocation per edit, even if interrupted.
3. Cases are an optional normalized local array. Require `origin: "human"`, `approved: true`, source/product/template IDs, task, comment, attribution, matched string screenId and annotationId, normalized rect [x,y,width,height], local PNG file and sha256. For UICrit set uicrit to true and also match ricoId. Pair comments and comments_source by index, omit mixed or generated comments, verify permissions for the linked image independently. Distinct cases rank by task word overlap and 12×12 RGB similarity. These are simple local proxies. Inspect retrieval before running. No suitable cases leaves B/D missing.
4. A/C share one observation. B/D share another informed by up to eight references. Only C/D receive extra bindings. Same source, text, editor and one local CSS edit in every arm. Keep is valid. The reference condition is the unassisted critique in this adapter. Match the existing reviewer settings before interpreting it as production. Preserve the original probe, repeat its action plan, and inspect the supplemental frames. Never change the inputs or resume a failed attempt.
5. Assign people before looking at outcomes. `selection.json` is an array of [task ID, arm] pairs, at most one per task for each person. Balance arms across people. Use at least three independent blind participants per pair. Distribute only the generated HTML with permission. Keep keys, assignments and responses private. Use fresh anonymous codes for `panel`, `reading` and independent `confirm`. Each HTML returns one JSON file. The operator verifies identities and blinding. Codes alone cannot prove independence. Timed reading uses one randomized side's static captures. It does not measure gestures. `swap DIR first.json reversed.json` checks model-only votes (left/right/tie/neither) by dimension. Never count model votes as people.
6. Report task-level differences D−A, B−A, C−A, D−B and D−C. Require resolved target, delivery majority, no critical regression or adverse task preference. A tie, timeout or missing evidence cannot win. Control edits and unknowns are separate. Keep reading accuracy and time, craft, task, delivery, color and type distinct. Review time is attributed to each applicable arm, separate from edit plus replay. Only confirmation computes within-family 95% paired template-cluster percentile intervals, with at least two clusters. Few clusters, missing comparisons or intervals spanning zero preclude reliable claims. Compare costs at similar benefit. A positive candidate needs independent confirmation and a clean same-build retest. Nothing is stored in a shared library, released or approved automatically.

## 中文

在插件目录执行上面的命令。先把 `work` 设为仓库外的私有目录。只运行第一条 `debug` 就能得到 24 份合成样页和两档字号的行首、行尾截图。它们用于调试，不能替代正式样本。需要 Node 22 以上版本和本地 Chrome。适配器会以当前账户运行，临时工作目录不能隔离权限。仅使用审查过、断网运行的本地适配器。工具不自带模型和数据，不自动发送材料。

- 按 [样页结构](fixtures.mjs) 准备任务数组。记录来源、产品、模板、任务类型、原稿、阅读问题及答案、交互回放。用 targets 指定焦点行，用 peers 列出所有同类行，每行提供编号、语义标记、纯文字、滚动容器的元素 ID。事前确认是否需要修改，独立核查未见性和授权。正式试点需要 24 题，代码差异、日志、列表各含对照。旧题只做调试。
- 配置中锁定评审和编辑模型版本、适配器摘要、超时和检索下限。按 [协议](protocol.mjs) 收发单条 JSON。模型参数、权重和会话隔离由适配器保证。检查冻结清单后使用输出摘要启动。每组至多改一次，允许保留原稿。禁止补跑失败项。确认集另锁定有意义的提升、可容忍退步和排除清单。
- 专家表与截图按上面的字段在本地关联。只取经授权的人工评语，核对截图和归一化坐标。按来源、产品和模板隔离，按任务词项及缩略图相似度检索。无证据时 B/D 留缺。A/C 共用无案例意见，B/D 共用有案例意见。C/D 额外收到组件定位。四组共用源码及局部 CSS 修改格式。A 代表当前适配器的无案例流程，需核实它与线上流程的对应关系。
- 事先平衡分派，每人每题只看一组。每对至少三位独立评委，只交付匿名 HTML，回收下载的 JSON。协调者负责核实独立性，不能通过换编号重复投票。先锁定整体、任务与交付，再看颜色和排版。独立阅读和复评分别用 reading 和 confirm。阅读计时仅覆盖静态截图。模型换序分歧保留，不能抵人票。
- 按所有计划修订题统计。目标解决、交付过半、关键行为无回归且任务偏好无退步才算成功。超时、缺证据和平票留在分母。对照误改和未知单列。五个配对差值、分项偏好、阅读正确率和时间分别解读。仅确认集按任务类型、以模板为簇计算区间。簇少、证据缺失或区间跨零都不能声称稳定提升。收益相近时比较成本。正例候选另需独立复评和同构建复验，跨项目复用仍需原有授权。

### Research boundaries · 证据边界

[UICrit §5.3](https://arxiv.org/pdf/2407.08850#page=12) motivates case retrieval and position cues. [UICrit data](https://github.com/google-research-datasets/uicrit) documents the source labels. [RLDF](https://arxiv.org/pdf/2509.16779#page=7) motivates region-linked revisions. [TASTE Table 6](https://arxiv.org/pdf/2605.20731#page=17) motivates separate preferences. None establishes an improvement here. No reward training, weights or universal taste score.

论文用于选择对照方法。评语质量、图对偏好和移动端实际体验应分别验证。没有引入奖励模型、外部权重或审美总分。
