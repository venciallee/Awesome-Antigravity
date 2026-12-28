# Write articles with figures · 写带配图的文章

[English](#english) · [简体中文](#中文) · [README](../../README.md)

## English

Ask for an article in plain words. You get a Markdown article, SVG and PNG figures, an optional short video, and a table that checks every fact against its source.

### Set up

For Antigravity, run this from the root of this repository:

```sh
mkdir -p ~/.gemini/config/skills && cp -R skills/write-* ~/.gemini/config/skills/
```

For Claude Code, claude.ai, Codex and the Gemini app, see [`INSTALL.zh.md`](../../tools/writing-skills/INSTALL.zh.md), which is in Chinese.

The scripts need different tools for different jobs:

- Drawing figures (`figkit.py`) needs only the Python standard library.
- Rendering and checking PNGs (`check.py`) needs Chrome, or `pip install cairosvg pillow`.
- Making videos (`vidkit.py`) also needs ffmpeg. Without it, the skill delivers a storyboard instead.

### Use it

> Write a postmortem of last week's outage, with figures. My notes are in docs/incident.md.

Your agent picks [`write-and-draw`](../../skills/write-and-draw/SKILL.md), which chooses the article type and the style. To choose the style yourself, name one of the other four skills, for example `/write-like-cursor explain our cache optimization`.

| Style | How it argues | Palette |
|---|---|---|
| Claude | analogy, then mechanism, then numbers, then limits | warm off-white with coral |
| OpenAI | a roadmap first, a numbered series of figures, limits in a table | white with one blue |
| Cursor | short claims, one sentence per paragraph, few figures | one orange |
| Devin | numbers in pairs, user scenarios, firm guardrails, a call to action | near-white with electric blue |

For example, ask “Show how the conversation turns into a summary, then compare token counts on one scale.” A flow can show the data changing at each step. A bar chart can mark the gap between two values. For consecutive stages of one request, the [timing example](../../skills/write-and-draw/assets/templates/claude-flow.svg) shows the share of time spent in each stage. Use durations from the same request for this calculation.

For an architecture review, try “Follow one request through the source. Show where a rejection stops it, and explain what the trace proves.” All five skills look for the version, entry point, branch and result. Each figure is followed by the implication for the reader. A [sequence diagram](../../skills/write-and-draw/assets/templates/openai-sequence.svg) shows message order. A field map can show how a value changes hands. Custom SVG and optional standalone HTML are supported when the templates do not fit.

For a decision, ask “What could reverse the recommendation?” The skills check whether the result survives a change of assumptions, flag irreversible steps and explain when to stop or roll back. The figure should let a reader check the deciding comparison without hunting through the text.

The [decision review](../../tools/writing-skills/evals/decision/) tests ten pairs of articles and rendered diagrams. It checks whether each draft supports a decision, records the evidence for each verdict and repeats the comparison in reverse order.

For a multi-system decision, ask which component can still act after another fails, what evidence permits recovery and who handles unresolved work. The [warehouse handover example](../writing-skills/takeover.svg) aligns two views of one action and separates capacity from recovery time. This custom illustration uses invented data and was made separately from the scored drafts.

For a decision memo, name the group that takes on extra work or risk and how to limit the impact. Give the key calculation in the prose so the decision remains checkable without the chart. The [two-limit example](../../skills/write-and-draw/assets/templates/openai-limits.svg) keeps values aligned outside the plotting area, with one scale per metric.

The [new architecture and visual review](../../tools/writing-skills/evals/stress/) grades the reasoning without the image. A separate reader sees only the diagrams at half and full width. Visual preference and the number of verifiable relationships are reported separately.

Here is the same topic, Cursor's post on self-summarization, drawn in each style. The text inside these sample figures is in Chinese.

| Claude | OpenAI |
|---|---|
| ![Claude style: when the context is nearly full, the agent writes the old history into a summary of about 1,000 tokens, then keeps working](../writing-skills/claude.svg) | ![OpenAI style, step 2 of 3: the model first decides what to keep, then writes a summary of about 1,000 tokens](../writing-skills/openai.svg) |
| **Cursor** | **Devin** |
| ![Cursor style: the trained self-summary averages about 1,000 tokens, while the prompted baseline exceeds 5,000](../writing-skills/cursor.svg) | ![Devin style: with the prompted baseline at 100, self-summarization cuts errors to 50](../writing-skills/devin.svg) |

The full sample articles, their self-check table, and a short video sample are in [`tools/writing-skills/samples/`](../../tools/writing-skills/samples/).

### How it works

![write-and-draw goes from task to delivery in 5 steps: pick 1 of 16 article types, pick 1 of 4 styles, write the text and figures, self-check facts, flow and emphasis, then deliver](../writing-skills-flow.en.svg)

The self-check is the step that catches mistakes before you publish. **Before delivery, the skill checks every fact against its source and hands you the check as a table.** It also checks four other things: the text, figures, and video agree with each other; sections and sentences follow from each other; jargon is explained at first use; and only one or two points per screen are emphasized.

The four styles come from studying each company's own engineering blog.

**Changing the rules.** Edit only `tools/writing-skills/src/`. Then run `python3 build.py --repo-skills ../../skills` from `tools/writing-skills/`. It rebuilds every platform and updates the five skills in `skills/`. CI fails when `skills/` differs from a fresh build.

## 中文

直接说要写什么，就能得到一篇 Markdown 文章、几张 SVG 和 PNG 配图，需要时再加一段短视频，另附一张把每个事实对回来源的自检表。

### 安装

用 Antigravity 时，在本仓库根目录运行：

```sh
mkdir -p ~/.gemini/config/skills && cp -R skills/write-* ~/.gemini/config/skills/
```

Claude Code、claude.ai、Codex 和 Gemini App 的装法见 [`INSTALL.zh.md`](../../tools/writing-skills/INSTALL.zh.md)。

脚本做不同的事，需要的工具也不同：

- 画图（`figkit.py`）只用 Python 标准库。
- 渲染并检查 PNG（`check.py`）需要本机 Chrome，或 `pip install cairosvg pillow`。
- 做视频（`vidkit.py`）还需要 ffmpeg。没有 ffmpeg 时，skill 会改交分镜表。

### 使用

> 写一篇上周故障的复盘，配几张图。材料在 docs/incident.md。

Agent 会选用 [`write-and-draw`](../../skills/write-and-draw/SKILL.md)，自动决定文章类型和风格。想自己指定风格，就点名另外 4 个 Skill 之一，比如 `/write-like-cursor 讲讲我们的缓存优化`。

| 风格 | 怎么讲 | 配色 |
|---|---|---|
| Claude | 先类比，再讲机制，然后给数字，最后说局限 | 暖白底，珊瑚橙 |
| OpenAI | 开头先给路线图，配一组编号图，局限写进表格 | 白底，一种蓝 |
| Cursor | 短句下判断，一句一段，图很少 | 一种橙 |
| Devin | 数字成对出现，有用户场景，护栏用绝对句，结尾给行动号召 | 近白底，电光蓝 |

例如，试着说「画出对话记录怎么变成摘要，再用同一把尺子比较两种方案的 token 用量」。流程图可以画出每一步数据的变化，条形图可以直接标出两者相差多少。[耗时示例](../../skills/write-and-draw/assets/templates/claude-flow.svg) 还画出了各阶段的用时占比。计算占比时，只用同一次请求中连续执行的阶段。

做架构评审时，可以说「沿源码跟踪一次请求，画出拒绝发生在哪一步，说明证据能证明什么」。五个 Skill 都会查版本、入口、关键分支和结果。每张图下面紧接一句对读者有用的判断。看消息顺序可以用[时序图](../../skills/write-and-draw/assets/templates/openai-sequence.svg)，看字段去向可以画映射图。现成图型不合适时，可以直接定制 SVG，按需附自包含 HTML。

写决策稿时，可以追问「什么情况下应该改变推荐？」五个 Skill 会检查假设变化后的结果，标出不可逆的步骤，说明何时停止或回退。只读图也应该能核对影响决策的关键差异。

[决策盲评](../../tools/writing-skills/evals/decision/)用十组图文检查建议是否有足够依据。评审逐项写出证据，交换顺序再评一次。

跨系统评审可以追问「一个组件停了，谁还会继续执行？依据什么恢复？谁处理未决任务？」[仓位接管示例](../writing-skills/takeover.svg)把同一个动作在两个系统里的状态对齐，再分别画出容量限制和恢复时间。示意数据来自虚构题目，图片为单独制作的参考图，不参与评分。

写决策稿时，点明谁承担新增的工作或风险，以及如何限制损失。关键算式写进正文，收起图也能复算。[双指标上限示例](../../skills/write-and-draw/assets/templates/openai-limits.svg)把同一方案放在一行，每个指标独立定标，读数单独右对齐，避开阈值线。

[新一轮架构与视觉评测](../../tools/writing-skills/evals/stress/)分开评正文和图片。视觉评审只看半宽和原宽图，分别记录视觉偏好与可独立核对的关系数。

下面是同一个主题（Cursor 关于自摘要的博客）用四种风格画出来的样子：

| Claude | OpenAI |
|---|---|
| ![Claude 风格：上下文快满时，agent 把旧历史写成约 1,000 token 的摘要，再带着摘要继续干活](../writing-skills/claude.svg) | ![OpenAI 风格，三步中的第 2 步：模型先想清楚该留什么，再写约 1,000 token 的摘要](../writing-skills/openai.svg) |
| **Cursor** | **Devin** |
| ![Cursor 风格：训练后的自摘要平均约 1,000 token，提示词基线超过 5,000 token](../writing-skills/cursor.svg) | ![Devin 风格：以提示词基线为 100，自摘要压缩带来的错误降到 50](../writing-skills/devin.svg) |

完整的样例文章、自检表和短视频样例都在 [`tools/writing-skills/samples/`](../../tools/writing-skills/samples/)。

### 工作原理

![write-and-draw 从任务到交付分 5 步：从 16 种文章类型里选 1 种，从 4 种风格里选 1 种，写正文和配图，按事实、连贯和突出自检，再交付](../writing-skills-flow.zh.svg)

其中自检这一步负责在发布前把错误拦下来。**交付前，skill 会把每个事实对回来源，并把核对结果做成一张自检表交给你。** 此外还查四件事：文字、图和视频说的是同一回事；章节之间、句子之间前后衔接；术语在第一次出现时讲清楚；每一屏只突出一两处重点。

四种风格来自对四家公司工程博客的拆解。

**改规则。** 只改 `tools/writing-skills/src/`，然后在 `tools/writing-skills/` 里运行 `python3 build.py --repo-skills ../../skills`。它会重新生成所有平台的版本，并更新 `skills/` 里的 5 个写作 Skill。`skills/` 和重新构建的结果不一致时，CI 会失败。
