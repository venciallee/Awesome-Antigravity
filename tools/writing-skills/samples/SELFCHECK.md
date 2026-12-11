# 四篇样例的自检记录

四篇样例写的是同一件事：Cursor 怎么训练 Composer 模型在上下文快满时自己写摘要。2026-12-11 按 `facts-and-flow.md` 第 6 节的七步重新查了一遍，逐条对照原文 [Training Composer for longer horizons](https://cursor.com/blog/self-summarization)（Cursor，2026-03-17）。下面先列事实和来源，再列查出来并改掉的问题。

## 1. 事实对照表

| 项目 | 位置 | 来源（原文） | 是否通过 |
|---|---|---|---|
| 压缩带来的错误降低 50% | 四篇开头；Devin 图 1 | 「Self-summary consistently reduces the error from compaction by 50%」 | 通过 |
| token 只用提示词基线的五分之一 | 四篇开头 | 「using one-fifth of the tokens」 | 通过 |
| 摘要平均约 1,000 token | 四篇；Claude 图 1、图 2；OpenAI 图 2；Cursor 图；Devin 图 2 | 「on average only around 1,000 tokens」 | 通过 |
| 基线压缩结果超过 5,000 token | 四篇；Cursor 图 | 「on average more than 5,000 tokens」 | 通过 |
| 基线提示词有几千 token，自摘要提示词约一句话 | Claude、OpenAI、Cursor | 「is thousands of tokens」；「not much more content than, 'Please summarize the conversation'」 | 通过 |
| 触发阈值 80k 和 40k | 四篇；Claude 图 1；OpenAI 图 1；Devin 图 2 | 「one with an 80k token trigger and another with a 40k trigger」 | 通过 |
| 170 轮任务，超过 100k token 压到 1,000 | 四篇；Claude 图 2 | 「worked for 170 turns」；「more than 100,000 tokens down to the 1,000」 | 通过 |
| 压缩后附带计划、剩余任务、压缩次数 | Claude、OpenAI、Devin；OpenAI 图 3；Devin 图 2 | 「plan state, remaining tasks, number of prior summarizations」 | 通过 |
| 模型先思考再写摘要 | 四篇的步骤 | 「given scratch space to think about the best summary」 | 通过（原来写成「先规划」，已改） |
| 用强化学习，最终得分算到摘要上 | Claude、Cursor | 「We use the final reward for all tokens produced by the model in the chain」 | 通过 |
| 压缩可能让模型忘掉关键信息 | 四篇的局限 | 「can cause the model to forget critical information」（原文说的是各种压缩方法） | 通过 |
| 「不到原来的 1%」 | Claude 图 2 alt | 自己算的：1,000 ÷ 100,000 | 通过 |

## 2. 查出来并改掉的问题

**原文没说、样例写成了事实（4 处）：**

- Devin「护栏」写了「压缩永远不会删掉系统提示」。原文没提系统提示，已删。
- Claude 图 2 画了「系统提示」和「最近几轮」原样保留，还给了大小。原文没提，已改成只画原文有的两个数：压缩前超过 100k，压缩后约 1,000。
- 四篇都写了「压缩多次后，早期细节会越来越模糊」。原文没测过，已改成原文的说法（可能忘掉关键信息），推测的部分标成「我们推测」或「还没有测」。
- Cursor 开头「上下文窗口在变长，agent 的轨迹变长得更快」没有来源，已改成「上下文窗口是固定的，agent 的轨迹不是」。

**正文和图说法不一致（4 处）：**

- Devin 架构图写「计划 + 最近几轮」，正文是「计划、剩余任务、压缩次数」，已改图。
- Devin 架构图的连线用英文 summarize / replace history，正文是中文，已改成「总结请求」「替换旧历史」。
- OpenAI 系列图第 1 张说「超过 80k 触发」，第 2 张说「约 10 万 token 的历史」，同一次压缩前后两个数对不上，已改成「先想清楚该留什么，再写约 1,000 token 的摘要」。
- 同一个数有两种写法：正文「10 万 token」，图里「100k」「1k」。四篇统一成 100k、80k、40k、1,000、5,000。

**说法比证据强（4 处）：**

- 「模型先规划，再写摘要」，原文是先思考再写，没说规划，已改。
- Claude 结尾「这也说明压缩质量取决于模型，不取决于提示词」，原文没有这样比较过，已改成描述 Cursor 的做法。
- Devin 小标题「团队用它跑完 100 轮以上的任务」，下面的场景却是示意，已改成「两个示意场景」，并把说明挪到场景前面。
- Devin 结尾建议「从一句『请总结这段对话』开始」，和正文「效果来自训练模型」矛盾，已改成先测成功率、再决定要不要训练。

**术语和连贯（3 处）：**

- agent、token、harness、flaky test 第一次出现没有解释。前三个已补一句定义，flaky test 改成「时好时坏的测试」。
- Claude 从「截断和压缩」跳到护士交接班，中间缺一句过渡，已补「压缩到底在做什么，用交接班来想最直观」。
- OpenAI 结尾「后者会成为……」指代不清，已改成直接说「写好摘要」。

**突出（3 处）：**

- Claude 的核心数字（错误降低 50%、token 五分之一）埋在开头第二句里，扫读时看不到，已加粗；局限「压缩是有损的」改成「> 注意：」引用块；最反直觉的亮点（提示词只有一句话，效果靠训练）原来没点出来，已补一句。
- OpenAI 第一屏有 3 处加粗（结论、「截断」「压缩」两个词），已把两个词的加粗去掉，只留结论。
- Cursor 的「错误也降了 50%」和「短不是目的」挤在一段里，已拆成单独成段的短句，这是 Cursor 风格的突出方式。

## 3. 还保留的

- Devin 的「怎么运作」「护栏」是主题词小标题，这是 Devin 功能发布的写法，故意保留；check.py 会对它们报警。
- Devin 架构图全灰，没有强调色，这是 Devin 架构图的规则；check.py 会提示，可以忽略。
- 每篇样例里「我们的理解是」「我们推测」这类判断是改写时加的，原文没有，文中已标出。
- Cursor 样例没有加粗句，check.py 会提示；Cursor 风格用单独成段的短句来突出，故意保留。
