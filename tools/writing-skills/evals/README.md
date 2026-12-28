# Blind writing review · 写作盲评

[Architecture and visual review](stress/) uses unseen cases and separates writing from two-scale visual evaluation. [架构与视觉盲测](stress/)使用新题，分开评审架构、视觉与信息密度。

For harder cases and evidence-based scoring, see the [decision review](decision/). The original trial below is retained for comparison.

[新版决策盲评](decision/)增加了反例、数值约束和逐项证据。下方保留首轮评测及原始分数。

These five controlled tasks compare the same writing skill before and after a change. Each task uses an invented brief and produces real prose and a rendered SVG. This is a small diagnostic sample. Each style appears in only one task, so it cannot rank styles. The generator and reviewer are separate runs. The scripts use Python 3.10+ and rsvg-convert. They do not invoke models or upload data.

五个入口各做一道题。同一道题在两个版本上使用相同的虚构材料、模型、推理设置、篇幅和画布。产物是完整短文和真实渲染图。题目和风格一一对应，结果只用来定位问题，不能比较风格优劣或推断总体胜率。

| Task / 题目 | Skill | What to check / 重点 |
|---|---|---|
| Architecture · 架构设计 | write-like-codex | Trace a second read · 命中路径和源码依据 |
| Selection · 技术选型 | write-and-draw | Break-even point · 成本口径和迁移条件 |
| Performance · 性能优化 | write-like-cursor | End-to-end latency · 整体收益与内存约束 |
| Research · 行业调研 | write-like-devin | Limits of a survey · 样本偏差和已上线范围 |
| Incident · 事故复盘 | write-like-claude | Competing explanations · 多次干预和因果边界 |

## Run from the repository root · 从仓库根目录运行

Use two generated skills directories. Pin both revisions or retain the exact prompts. Only the question and source material go to the writer. The grading notes stay out of the prompt. Use a fresh session for each article, with no tools or conversation history. The short format constrains the pair to one custom SVG. It tests analysis and visual communication, not agent routing, the renderer CLI or live research.

准备两份构建后的 skills 目录。记录提交或保留原始提示。每篇都用全新会话，生成端只看该题的提示文件，不能看评分要点、其他样稿或版本标签。只收第一次完整输出。遇到缺图、非法 JSON 等交付失败，记录失败，禁止悄悄换稿。此测验限定单图短文，主要测分析和视觉表达。自动选 Skill、脚本运行和在线检索需单独验证。

```sh
evals=tools/writing-skills/evals
run=$(mktemp -d)
python3 "$evals/blind.py" prepare "$BASE_SKILLS" "$run/base"
python3 "$evals/blind.py" prepare skills "$run/candidate"
```

Give each text file to the same model. Save each JSON response beside its prompt under the same stem, e.g. `base/selection.json`. For an existing set of drafts, pass their directories directly to `pair`.

逐份把 txt 交给同一个模型，答案与提示同目录同名，后缀改成 json。已有样稿可以直接用两个输出目录运行下一步。

```sh
python3 "$evals/blind.py" pair "$run/base" "$run/candidate" "$run/pairs"
```

Send only the contents of each `review/` folder to a different reader or fresh model context. Never show the parent path, keys, prompts, raw SVG or the other ballot. Open index.html at normal scale. Use rubric.txt and fill ballot.json. For a vision model supply samples.json and the actual PNGs in case order, A then B. Keep interpretation and model settings fixed. The second packet reverses every pair. Collect both ballots before opening either key.

只给评审者各自的 review 目录内容，隐藏上级路径和答案。人工打开 index.html，按 rubric.txt 填写 ballot.json。视觉模型需看到 samples.json 以及按题目顺序排列的 A、B 两图。每组换序再交给独立读者或新会话，保持评分规则和模型设置一致。收齐两份评分后再揭盲。

```sh
python3 "$evals/blind.py" score "$run/pairs" "$run/pairs/first/review/ballot.json" "$run/pairs/swapped/review/ballot.json"
```

## Interpretation · 如何读结果

Score evidence, analysis, visual legibility, integration and usefulness from 1 to 5. Each dimension carries the same weight. A draft scoring below 3 for evidence cannot win. If both fail that check or totals match among eligible drafts, record a tie. A changed verdict after reversal counts as unstable. Report wins, losses, ties and unstable pairs separately. Two model readings of one pair are one observation. Record the model, revisions, settings, per-case reasons and failure count. Keep private review packets outside the repository.

每篇按证据、分析、可读性、图文配合、行动价值各评 1–5 分。等权相加，证据低于 3 分不得胜出。两篇都未达证据要求或合格后总分相同算平局。换序前后结论不同记为不稳定。分列胜、负、平、不稳定和交付失败。同一组换序两次仍只算一题。记录模型、版本、设置和每题理由，注明是否为模型评审。私有样稿和评审记录留在仓库外。

## Recorded trial · 首次实测

The [baseline](samples/base/) is PR head `de04f95`. The [candidate](samples/candidate/) uses the revised writing instructions in this change. Both used the same Codex model and medium reasoning effort, with a fresh read-only session per draft, then two more sessions of that model as a blind visual judge. All ten drafts rendered. The second ballot reverses the order. These are model judgments, with no human panel. This trial does not establish a general improvement.

基线为 PR 更新前的 `de04f95`，候选为此次改动的写作指令。每题每版各生成一次，模型和推理设置相同，十篇全部渲染成功。评审用同一模型的两个新会话，每次只给题面、评分要求、匿名稿和按顺序排列的十张图。生成端已得到图前和图后正文的共同格式约束，因此这轮不能衡量没有格式要求时的自动配图率。后续补充的渲染复查清单未进入生成提示。

| Task / 题目 | First · 旧 → 新 | Reversed · 旧 → 新 | Outcome / 结果 |
|---|---|---|---|
| Architecture · 架构设计 | 24 → 25 | 24 → 25 | Win · 新版把写入与命中拆成两条路径，绕过存储的分支更清楚 |
| Selection · 技术选型 | 25 → 25 | 25 → 25 | Tie · 两版都算清迁移费和回本条件 |
| Performance · 性能优化 | 25 → 25 | 25 → 25 | Tie · 两版都指出端到端收益和内存限制 |
| Research · 行业调研 | 25 → 24 | 25 → 25 | Unstable · 新图省略同一论坛的样本限制，正文保留 |
| Incident · 事故复盘 | 25 → 25 | 24 → 25 | Unstable · 新图按分钟对齐日志缺口与干预，评分不一致 |

The judge missed a reference line crossing the memory label in the new performance figure. The archived draft preserves this defect. Scores cluster at the ceiling. Use independent readers and more tasks before drawing broader conclusions.

图面复核发现新版性能图的阈值线穿过 400 MiB 标签。两轮模型评审都没扣分。保留原始样稿和评分，避免修改后冒充初次输出。五题只在架构题上取得稳定优势，另两题持平、两题不稳定。分数集中在满分附近，后续应补充不同难度的题目和独立人工评审。

Replay the recorded ballots or generate fresh reader packets from the same drafts. Never reuse the archived keys with freshly randomized packets.

以下命令分别复算已存评分和生成新的匿名材料。新材料会重新随机排序，不能沿用旧答案。

```sh
evals=tools/writing-skills/evals
python3 "$evals/blind.py" score "$evals/results" "$evals/results/first/ballot.json" "$evals/results/swapped/ballot.json"
python3 "$evals/blind.py" pair "$evals/samples/base" "$evals/samples/candidate" "$(mktemp -d)/pairs"
```
