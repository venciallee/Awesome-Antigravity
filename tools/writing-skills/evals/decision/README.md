# Decision review · 决策盲评

[Scoring protocol / 预先固定的判据](protocol.md) · [Tasks / 十道题](cases.json) · [Original comparison / 上轮评测](../)

The original judge gave full marks on 96 of 100 dimensions. The new review asks whether a draft supports a consequential decision under incomplete evidence. It uses ten invented briefs across five topics. Each skill receives two different topics. Each pair uses identical materials. A separate judge reads both drafts with their rendered PNGs, then a fresh session reviews the reversed pair. The test measures one-shot writing and custom SVG composition. It does not measure live research, retries, multi-turn editing or a full application's tool use.

上轮 100 个分项有 96 个满分。本轮不按文风印象打分。读者要据此作出决定，作者必须处理相互冲突的信号、不可逆的操作和缺失的数据。每个入口做两类题。评审在独立会话中读匿名正文与 PNG，第二轮交换顺序。模型评审不等于人工共识。

## What counts / 如何判定

Each item earns one point only if all parts are evidenced. Six checks are specific to each problem and four cover reversal conditions, validation, the takeaway below the figure and legibility. Both critical checks, the visual evidence check, the legibility check, no fatal error and at least 8/10 are required for a decision-ready draft. A consistent result must survive both orders. The comparison rule, calibration and rollout criterion are fixed in the protocol. They are engineering criteria, not a significance test.

每篇有 6 项专属检查和 4 项共用检查，每项必须给出依据。先看前两项必要条件及致命错误，再看能否据此决策，最后才看相差是否至少 2 分。第 6 项只看图能否核对关键证据，第 10 项看图面可读性。两项都必须通过。两个顺序都达到门槛才算稳定可用。另有一组校准图，只改动条长，检查评审是否发现比例与标注矛盾。

## Reproduce / 复算与复测

Use Python 3.10+ from the repository root. Replaying saved ballots needs no model. Rebuilding reader packets also requires rsvg-convert.

在仓库根目录运行。复算只用 Python 标准库，生成匿名包另需 rsvg-convert。下方前两条命令复算已存评分，第三条从存档样稿创建新盲评包。

```sh
d=tools/writing-skills/evals/decision
python3 "$d/run.py" score "$d/results"
python3 "$d/run.py" pair "$d/samples" "$(mktemp -d)/review"
```

To test a new change, point BASE_SKILLS at a pinned baseline's generated skills. Use separate write sessions with the same model settings. Supply the text of just one prompt file, save the first response as the matching JSON file, and record delivery failures. Do not show the writer any checks. For each batch pass only prompt.txt and its PNGs in filename order to a fresh vision judge. Save its JSON as answer.json. Keep keys and raw SVG private until both passes finish.

复测其他版本时，将 BASE_SKILLS 指向固定基线的 skills 目录。每篇仅给对应的 txt，使用相同模型、设置和新会话。保留首次输出，原名改为 json。生成端看不到评分项。每批评审只给 prompt.txt 和按文件名排序的 PNG，评分写到同目录 answer.json。不要把版本、路径、答案或另一轮评分给评审。

```sh
r=$(mktemp -d)
python3 "$d/run.py" prepare "$BASE_SKILLS" "$r/samples/base"
python3 "$d/run.py" prepare skills "$r/samples/candidate"
# Generate the JSON drafts beside their prompts before pairing.
python3 "$d/run.py" pair "$r/samples" "$r/pairs"
# Grade each first/* and swapped/* packet in a fresh session.
python3 "$d/run.py" collect "$r/pairs"
# Only if every draft was valid on first delivery:
printf '[]\n' > "$r/pairs/failures.json"
python3 "$d/run.py" score "$r/pairs"
```

Keep the raw response if the wrapper is malformed. Record failures in failures.json as pairs of case ID and arm, e.g. `[["capacity","base"]]`. A syntax-only recovery with unchanged text and figure may enter a separate content comparison. Without a usable article or graphic the packet fails to build. Report the failed task and do not silently substitute a second draft. Never mix keys from different trial runs.

原始交付失败计零。仅当能保持文章及图形完全不变时，允许修复包装语法，再单列内容盲评。若缺正文或图形，停止组包并报告该次失败。不能重抽稿件，也不能混用不同批次的映射表。

## Recorded run · 本轮结果

The baseline is `0f568be`. The [cases and gates](protocol.md) were committed in `b920df5` before the drafts were generated. All twenty drafts used the same Codex model with medium reasoning effort, a fresh read-only session per draft, the same per-case brief and the same one-SVG format. A second pass used that same model as the judge in fresh contexts, three batches per order. Neither grading order had the key. Both caught the deliberately reversed bar lengths. This calibration tests a specific error, not general reviewer reliability.

The candidate won eight pairs in both orders, with two order-sensitive results. Five wins also cleared a two-point margin in both orders without gates. Eight candidate drafts and one baseline draft were decision-ready in both orders. The result meets the predeclared benchmark criterion. This is a small, task-specific, same-model comparison, not evidence of a professional rank or an industry-wide effect.

下面用修复包装后的**内容分**比较。每格按第一次、换序后排列。星号表示两轮均达到决策门槛。没有把第二轮算成新样本。

| 题目 | 旧版 /10 | 新版 /10 | 两轮判定 | 差异或未决问题 |
|---|---|---|---|---|
| [一次投递](samples/candidate/delivery.json) | 8 / 8 * | 8 / 7 | 不稳定 | 对并发交错是否讲完整有分歧，未明确谁接手未知结果 |
| [协议回滚](samples/candidate/rollout.json) | 9 / 8 | 9 / 9 * | 不稳定 | 两版都遗漏何时可移除旧格式兼容 |
| [峰谷计费](samples/candidate/capacity.json) | 8 / 8 | 8 / 8 * | 新版胜 | 旧版总额正确却误算保底月费差额，触发致命错误 |
| [跨区容量](samples/candidate/regions.json) | 7 / 7 | 8 / 8 * | 新版胜 | 新版额外核算保留全部承接能力的代价，仍缺争用分配规则 |
| [流量构成](samples/candidate/mix.json) | 4 / 4 | 7 / 7 | 新版胜 | 图能直接看到同权重后反转，但仍未区分全部请求与成功请求的构成 |
| [备用请求](samples/candidate/hedge.json) | 6 / 5 | 9 / 9 * | 新版胜 | 分开按均值推算的比例与可执行的峰值限制 |
| [付费覆盖](samples/candidate/adoption.json) | 7 / 7 | 8 / 8 * | 新版胜 | 图标明严格过半界线，仍缺证伪所需的非付费下界 |
| [基准比较](samples/candidate/benchmark.json) | 3 / 3 | 9 / 9 * | 新版胜 | 画出首次成功数的可行区间，构造可逆转排序的情形 |
| [时钟偏差](samples/candidate/clock.json) | 6 / 6 | 8 / 8 * | 新版胜 | 有停试条件，仍缺真实恢复时刻的区间推断 |
| [重试归因](samples/candidate/retry.json) | 6 / 5 | 9 / 9 * | 新版胜 | 展示两窗分母差异和具体撤回条件，未推导重试成功数范围 |

- **原始交付**。旧版 8/10、新版 10/10 能直接解析。基线 [capacity](results/capacity.raw.txt) 和 [retry](results/retry.raw.txt) 分别多出一个右花括号和一个右方括号。原始交付按零分处理，均分 4.90 → 8.25。
- **内容比较**。仅移除上述多余字符，不改正文或 SVG。均分 6.25 → 8.25，40 次整稿评分范围为 3–9 分。两种口径的稳定胜负和稳定可用数相同。图中关键证据通过 11/20 → 20/20，能改变建议的条件 11/20 → 20/20，可执行验证 9/20 → 16/20。分母为同十题各评两次。
- **区分度有限的地方**。可读性项两版均为 20/20。单看图面美观无法判断有提升。跨区容量、付费覆盖均只差 1 分，峰谷计费同分，三题均由门槛决定。若只认两轮都领先至少 2 分的内容差距，则只有五题胜出。
- **适用范围**。同模型生成和评审，未做独立人工评审。十题及判据在改写作指令前已知，评分要点不进入生成提示。每题每版只取一篇，换序只能检查顺序敏感性，不能估计生成波动。下一轮应另备未见过的题，避免对固定题库反复调优。

[旧版原稿](samples/base/) · [新版原稿](samples/candidate/) · [首轮逐项理由](results/first.json) · [换序逐项理由](results/swapped.json) · [版本映射](results/key.json)
