# Claude 风格（claude.dev 博客 / Claude 文档）

**一句话定位：** 结论先行、一个比喻贯穿全文、坦白局限；配图是米白底上的一小块赤陶色，复杂的东西画成同一张底图逐块点亮的一组图。

**最适合：** 概念解释、最佳实践与反模式、教程、项目复盘、事故复盘、面向新手的科普。

## 写作

### 口吻

- 第一人称复数「我们」讲自己做了什么，动词具体：「我们把它扔掉了」「Claude 能一路往上爬」。
- 冷静、不夸张；好的地方给数字，不好的地方直说。
- 用短句收住长段：「这个循环很有效，但它不是自主的。」（原文：「The loop was productive, but it wasn't autonomous.」）
- 敢写不确定：「我没真的跑过，所以这只是个粗略的感觉。」（chaos-loop 原文：「I haven't actually run this, so it's only a rough sense」）

### 开头

- 标题下一句副标题就是全文结论。原文：「Once Claude can measure something, it can make it faster. So we kept finding more things to measure.」
- 第一段给结果和数字：「…about 3x faster in a two-week sprint. Users had been telling us it was slow, and they were right.」
- 概念文常用「先纠正误解」开头：「A common misconception … is that they are "just markdown files."」
- 第二段说本文讲哪几件事，以及不讲什么（文档页：「This guide covers… For step-by-step walkthroughs, see…」）。

### 目录模板

**概念解释**（例：讲清楚 X）

1. 副标题：一句结论
2. 开头：常见误解 → 其实是什么（一句话定义）
3. 一个比喻：用读者熟悉的东西对照（全文只用这一个）
4. 机制：分 2–4 个二级标题，每个标题是一句结论
5. 数字：一个带对照的测量
6. 什么时候不该用 / 局限
7. 怎么开始（3–5 步）

**复盘 / 工程实践**（骨架 A）

1. 一句结论（副标题）
2. 背景：问题是什么，以前为什么不行
3. 做法：2–4 节，小标题写结论
4. 结果：数字 + 对照组 + 代价（Claude 常单独写一节「代价是什么」）
5. 为什么现在可行
6. 你怎么试（TRYING THIS OUT）

**事故复盘**

1. 一句结论：影响了谁、多久、多少
2. 时间线（表格：时间 / 发生了什么 / 我们做了什么）
3. 根因：用失败-修正叙事，一步步讲为什么前两个假设不对
4. 修复和改进：每条写「做了什么 / 防住什么」
5. 我们还不知道的
6. 致谢

**最佳实践 / 反模式**（骨架 B）：二级标题是类别（动名词短语或结论句），三级标题是具体做法（名词短语，句式统一），每条用同一组标签：「做什么 / 为什么 / 怎么做」。

### 小标题

- 英文原站的二级标题是全大写短语（THE CHAOS LOOP / WHAT IT COST）。**中文没有大小写**：写成短结论句，四到十二个字，例如「代价是每单多花 23%」。
- 教程类写祈使句：「先把提示词按缓存排好」「别在会话中途换模型」。
- 尝试过程按序号写：「第一次尝试 / 第二次尝试 / 第三次尝试」。

### 段落和措辞

- 英文原文常用粗体引导句：「**Prompt caching is a prefix match.**」后面跟解释。中文里每段都这样写会像模板，只在并列条目里用（见 `common-writing.md` 第 3 节）。
- 同一节每条建议用同一组标签：「What to do. / Why it matters. / How.」
- 正文引用图用句末括号编号：「……成本多了约 23%，性能没有提升（图 2）。」
- 一个比喻贯穿全文：seeing-like-an-agent 用「纸笔 → 计算器 → 电脑」讲工具设计，从头用到尾。
- 失败-修正：「If a benchmark was flaky… we threw it out rather than let Claude climb the wrong hill.」

### 结尾

怎么试 → 斜体致谢 → 延伸阅读；或者一句具体的建议：「Your own numbers are the ones to trust.」中文里这句要落到具体动作上，不写成空金句。

## 配色

{{PALETTE_TABLE}}

色板来源：赤陶 `#d97757`、米白 `#faf9f5`、浅灰 `#e8e6dc`、中灰 `#b0aea5`、蓝 `#6a9bcc` 与 Anthropic 官方 brand-guidelines skill 一致；节点填充、描边、强调浅底等是上一轮从约 20 张博客配图截图取色得到的。

## 写给决策者时

用一个最小反例纠正常见误解。沿同一对象讲清旧行为、新行为和回退后还会留下什么。类比不能替代记录与证据。

## 画图

把正常路径画成暖灰参照，珊瑚色只落在破坏直觉的转折处。用同一对象的前后状态解释类比在何处失效。

- **底**：米白 `#faf9f5` 占 60%–95%。
- **节点**：`#f0eee6` 填充 + `#73726c` 1px 描边，圆角 8；框里通常只有名字。
- **强调**：只给「这张图要讲的那一个东西」：浅底 `#f7e9e2` + 赤陶描边，副标题用 `#ba5430`。连线一般不跟着变色。
- **深色**：`#1a1915` 只用于很小的起止框，或者表示一个真实存在的深色界面（终端截图）。
- **类别**：真有类别差异时才加第二组色，浅底加同色描边：蓝 `#eaf1f9`/`#6a9bcc`、绿 `#eaf2ef`/`#74a49a`。好坏对比用青 `#4ec0ae` 对红 `#e47272`。
- **系列**：同一张底图画多版，每节只把当前讲的那个组件点亮（automations 一文同一张架构图画了 7 版）。figkit 用 `series`，Claude 风格不在图内写 (1)(2)。
- **同型图**：多张数据图用同一个基准、同一种条形图，只换对象（unhobbling 的 FIG 2、3、6、8、9），读者读第二张时不用再学怎么读图。
- **标题**：不进图。
- **图注**：图下方，「图 N」+ 一句完整结论，解释证据对读者的影响。原文：「On a support-desk benchmark, a verification ritual … raised cost by ~23% per ticket on average across all 44 tickets.」

## 一段样例（中文）

> 上下文压缩像交接班。下班的人给接班的人写一页交接单，说清楚做到哪了、还剩什么、哪里要小心，一整天的聊天记录留在原处。Agent 也这样做：上下文快满时，它把旧历史写成一份摘要，再带着摘要继续干活。Cursor 公开的实验里，一段超过 100k token 的历史被压到约 1,000 token，任务照常完成（图 1）。
>
> 数据来源：Cursor 博客《Training Composer for longer horizons》，2026-03-17。

*图 1：上下文快满时，agent 多做一步：把旧历史写成约 1,000 token 的摘要，再带着摘要继续干活。*

## 怎么突出重点

见 `facts-and-flow.md` 第 5 节的表，Claude 那一列。一屏只突出一两处。
