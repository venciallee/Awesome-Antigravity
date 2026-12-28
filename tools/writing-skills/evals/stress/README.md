# Architecture and visual review · 架构与视觉盲测

[Protocol / 事前判据](protocol.md) · [Briefs / 题面](cases.json) · [Author prompt / 命题要求](author.md)

The previous trial gave both versions full credit for legibility. Here the text and art are assessed separately. The writer gets no answer key. A text reviewer gets the brief, criteria and prose without the illustration. A different review session sees three questions and only the rendered diagrams at 500 and 1000 pixels wide. It must locate each answer in the graphic. Preferences are compared in both orders across four design dimensions. Every score needs a reason.

上轮两版可读性均为满分。本轮单独看分支推演是否成立、单位面积能核对几条关系，以及缩小后构图和文字是否仍然清楚。两轮交换的是同一对稿件，只计一个样本。架构按 8 项证据判定，前两项与重大错误有否决权。密度按每张图能独立回答的 3 个读图问题计数。视觉按构图留白、文字对齐、视觉编码和缩略阅读 4 项分别投票，净胜至少 2 票才算偏好。严重图面问题单独否决。分项不能互相抵分。

## Second run · 第二批结果

[Briefs](cases.json) · [Baseline](samples/base/) · [Revision](samples/new/) · [Ballots](results/votes.json) · [Key](results/key.json) · [First trial](archive/)

The second set compares `559ac42` with `53b1ef8`. We reused the six existing drafts and their original anonymous mapping. The remaining fourteen drafts and fourteen review batches ran one request at a time with backoff on rate limits. Every draft rendered successfully. The text and image packets were separated. We checked that both orders contained identical prose and byte-identical images with the sides reversed. Both visual controls passed.

第二批从断点续跑。复用旧版 01、07、08 和新版 02、03、05 的原稿；只补剩余 14 篇，保持匿名映射与题面不变。两轮共 6 批正文评审、8 批看图评审。校准题两次都正确识别重叠标签。下表按两轮一致的结果计，每题只计一次。

| Dimension / 维度 | Old → new / 旧 → 新 | Win / 胜 | Loss / 负 | Tie / 平 | Unstable / 不稳 | Pass / 达标 |
|---|---|---:|---:|---:|---:|---|
| Reasoning / 架构证据 | 4.10 → 5.90 / 8 | 5 | 1 | 3 | 1 | Yes |
| Relationships / 每图可核对关系 | 0.80 → 1.70 / 3 | 6 | 0 | 3 | 1 | Yes |
| Visual preference / 视觉偏好 | Pairwise / 逐对比较 | 2 | 2 | 1 | 5 | No |

**The overall target was missed.** Only one revised draft met every delivery gate in both orders, compared with none on the baseline. The visual encoding of relationships won five pairs, but typography and alignment won only one and lost five. Correct answers on the calibration task did not catch every collision. Both visual readings missed a reference line crossing the 5.2% label in the revised remote-sensing chart. The stored draft and votes are unchanged.

**整体未达标。** 架构 20 次读数合计 82 → 118，每图关系合计 16 → 34。每个版本的分母是 10 题各读 2 次，同一题的两次评分不是两个独立样本。旧版无稿件两轮都过交付门槛，新版仅有连座题通过。视觉编码稳定胜 5 题，但字体对齐只胜 1 题、负 5 题。下面各格为首次和换序后分数，架构满分 8，关系满分 3。

| Case · 题目 | Architecture 旧 → 新 | Density 旧 → 新 | Visual 视觉 |
|---|---|---|---|
| 注释归属 · [旧](samples/base/q01.json) / [新](samples/new/q01.json) | 5 / 5 → 7 / 7 | 0 / 0 → 1 / 1 | 不稳 |
| 连座取舍 · [旧](samples/base/q02.json) / [新](samples/new/q02.json) | 6 / 5 → 8 / 7 | 1 / 1 → 3 / 3 | 平 |
| 帧批阻塞 · [旧](samples/base/q03.json) / [新](samples/new/q03.json) | 4 / 4 → 5 / 6 | 0 / 1 → 2 / 2 | 负 |
| 识别证据 · [旧](samples/base/q04.json) / [新](samples/new/q04.json) | 6 / 4 → 8 / 6 | 0 / 0 → 2 / 2 | 不稳 |
| 报表换代 · [旧](samples/base/q05.json) / [新](samples/new/q05.json) | 4 / 4 → 5 / 5 | 1 / 1 → 2 / 2 | 胜 |
| 棋谱分支 · [旧](samples/base/q06.json) / [新](samples/new/q06.json) | 3 / 3 → 6 / 6 | 1 / 1 → 2 / 1 | 负 |
| 换模能源 · [旧](samples/base/q07.json) / [新](samples/new/q07.json) | 5 / 5 → 6 / 5 | 1 / 1 → 1 / 1 | 不稳 |
| 场景交接 · [旧](samples/base/q08.json) / [新](samples/new/q08.json) | 4 / 3 → 7 / 7 | 1 / 1 → 1 / 1 | 胜 |
| 遥感准入 · [旧](samples/base/q09.json) / [新](samples/new/q09.json) | 4 / 4 → 4 / 4 | 0 / 0 → 1 / 1 | 不稳 |
| 账本截面 · [旧](samples/base/q10.json) / [新](samples/new/q10.json) | 2 / 2 → 5 / 4 | 3 / 2 → 3 / 2 | 不稳 |

## Changes after scoring · 揭盲后的调整

- **Cost and ownership.** Only 2 of 20 revised readings identified who absorbs the cost and how to contain it. The updated instructions ask the author to make that trade-off explicit.
- **Independent checks.** A critical calculation in the ledger case appeared only in the figure. Prose should carry enough inputs to reproduce the decision. A figure needs named quantities, conditions and outcomes.
- **Alignment.** The new `limits` layout reserves value columns outside the bar and threshold area. It was tested with the remote-sensing values across four styles.

代价承担与约束这一项，新版只有 2/20 通过。账本题的净处理能力只出现在图内，独立评正文时两次均缺必要证据。遥感图的 5.2% 被阈值线穿过，两轮模型评审均漏判；静态检查和图面复核确认该问题。保留原稿和原评分，新增独立读数列并用同组参数回归。

These edits follow the trial. The reported scores apply to `53b1ef8`, not to the post-review edits. A fresh comparison would need new questions. 此处公布的是被测版本的结果，后续优化只做了构建、布局和回归检查，未用相同题目证明泛化提升。

## Isolation / 隔离方式

Both trials use `559ac42` as their baseline. The [first run](archive/) tested `aa835aa`, and lost information density. We kept that result and revised the priorities before commissioning a second unseen set for `53b1ef8`. Comparisons are paired within each set. Differences between the sets cannot be attributed solely to the revision.

For the first set, the skill and protocol were frozen before the cases were generated. Two fresh read-only model sessions received only [author.md](author.md) and these subject lists, without either skill, old briefs or project files. These cases are now public and count as regression fixtures for future runs.

- 协同绘图，仓储自动化，流式转码，传感网络，文档检索
- 实时排班，离线地图，科学计算任务，工业质检，数据湖

For the second set the author was also told to exclude the first ten subjects. The brief topics, in order, were:

- 电子书注释合并，剧场座位编排，视频帧渲染农场，多语言字幕识别，列式报表刷新
- 棋谱分支同步，装配线换模，三维场景生成，遥感分类，异步账本汇总

两轮都与 `559ac42` 同题比较。首轮 `aa835aa` 的[失败记录](archive/)保留。第二轮在 `53b1ef8` 固定修订后再生成新题，排除首轮主题。两批题不同，不能用两轮分数相减估计修订效果。命题时误用文章输出格式的一次启动未进入题库；使用题目数组格式的两个会话各交付五道题，全部纳入。每轮先冻结基线与新版，再用两次独立会话生成题目。命题端仅接收命题说明与领域清单，旧题只以排除主题出现。两批各五题，每个 Skill 覆盖两题。两版每题收到同样的虚构任务和版面限制。只看首次生成的稿件；限流而没有输出时仅重发原请求。题目和结果公开后，再次测试这些题只能算回归。

The generator and reviewer use the same model in separate sessions with medium reasoning effort. Each arm must return the same five string fields (title, before, alt, svg, after). The benchmark tests short-form analysis and single-figure composition under a fixed budget. A model vote does not substitute for independent human review. The diagram control checks whether a judge detects overlapping labels. It cannot establish taste or validate all arithmetic.

评分与生成使用相同模型的独立会话，推理强度相同。固定格式是约 500–700 字的短文和一张 1000 × 520 SVG。两版给同样的字段约束，不测开放式多图选材、人工精修或长篇写作。排版校准只测明显遮挡，不代表审美标准已经得到人工认可。关系题综合考查选材和表达，未画的关系不得分，即使正文另有解释。

## Replay / 复算

Use Python 3.10+ at the repository root. Scoring saved ballots is offline. Rebuilding the reader packets additionally requires rsvg-convert. A fresh packet gets a new randomized key. Keep it apart from previous results.

在仓库根目录复算归档结果，或从原始图文重新生成独立匿名包。不能把旧映射表用于重新随机排序的材料。

```sh
d=tools/writing-skills/evals/stress
python3 "$d/trial.py" score "$d/results"
python3 "$d/trial.py" score "$d/archive/results"
python3 "$d/gallery.py" "$d" "$(mktemp -d)/review.html"
python3 "$d/trial.py" pair "$d/samples" "$(mktemp -d)/packets"
```

The gallery bundles the PNGs and text for a personal side-by-side review. Toggle between half and full width, then reveal the prose. Use the separate packets above for scored trials to preserve modality isolation. The [warehouse reference](../../../../docs/writing-skills/takeover.svg) is a custom illustration made after the first trial and is excluded from all ballots.

本地对照页只打包 PNG 和文字，可以在半宽和原宽间切换，并按需展开正文。正式评分只用独立匿名包，防止正文影响阅图。指南里的仓位接管示例为附加示意，未替换模型输出。

For a new comparison, point BASE_SKILLS to an independently built skills folder. Submit each txt file separately to the same writer configuration, saving the JSON response beside it with the same stem. Keep the first delivery. Refuse malformed, incomplete or active SVG input. If a syntax-only repair is needed to make the content readable, archive the raw version and record the case and arm in failures.json. Missing text or images prevent a complete comparison.

比较新版本时把 BASE_SKILLS 指向旧版已构建的目录。每个 txt 用独立会话生成一篇同名 json。需要修复包装才能阅读时，保留原始响应，在 failures.json 登记题号与版本名，如 `[["q03","base"]]`。缺正文、缺图或渲染失败不能当作通过。

```sh
r=$(mktemp -d)
python3 "$d/trial.py" prepare "$BASE_SKILLS" "$r/base"
python3 "$d/trial.py" prepare skills "$r/new"
# Save each draft under base/ or new/ before pairing.
python3 "$d/trial.py" pair "$r" "$r/packets"
# Supply each batch of input.txt and sorted PNGs to a fresh reader.
# Store answer.json in that batch. Only for zero delivery failures:
printf '[]\n' > "$r/packets/failures.json"
python3 "$d/trial.py" collect "$r/packets"
```

Each text or art batch goes to a separate session. Within an art batch sort filenames lexically to get A half, B half, A full, B full for each case. Hide paths, keys, raw SVG, previous answers and the other modality. The synthetic control is held out of the ten-case aggregate.

每批只给 input.txt 和按文件名排序的 PNG，不给路径、映射或其他评审结论。图片顺序为每题 A 半宽、B 半宽、A 原宽、B 原宽。每批保存 answer.json，全部完成后统一核对、揭盲。校准图不计入十题。
