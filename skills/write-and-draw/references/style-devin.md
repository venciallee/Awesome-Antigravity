# Devin 风格（devin.ai/blog）

**一句话定位：** 用数字说服、按篇幅分三档结构、用人物剧本讲抽象功能、护栏写成绝对句；配图是近白底加一圈细边框，电光蓝只给赢家，架构图全灰。

**最适合：** 功能发布、模型上线和跑分公告、成本或权限类企业功能、进展汇报、带数字的观点文。

## 写作

### 先定篇幅档位

| 档位 | 篇幅 | 结构 |
|---|---|---|
| 模型上线 / 公告 | 120–330 字，无小标题 | 上线了 → 分数对比前代和最近的对手 → 成本也更低 → 行动号召（CTA，一句「现在就试试」加链接） |
| 功能发布 | 480–750 字，二级或三级标题 | 一句定义 → 怎么用（编号步骤，粗体动词开头）→ 怎么运作 → 团队怎么用 → CTA |
| 工程深挖 | 约 1,900 字，二级 + 三级 / 四级标题，6 张以上图 | 论点 → 问题 → 三个功能或三层架构 → 每层「机制 → 图 → 解释」→ 愿景收尾 |

120 字的公告不加小标题，也不硬凑背景。

### 口吻

- 一句话给新值、旧值和最近的对手：「It scored **73.5, up from 56.9 for Mythos 5.1 and more than double Claude Opus 5.5's 32.7**.」
- 冒号揭晓产品名：「Today we're introducing a new way for enterprises to manage AI spend: hierarchical budgets.」
- 类比当论点：「Blanket usage caps are akin to a hiring freeze in the AI era.」
- 三个词的短句收口：「Defenders need the same speed.」「All had their time in the sun.」
- 坦白自己过去的做法：「(ourselves included at TierZero)」
- 方法写得很具体：「We ran each model 3 times on every repo and report the mean score.」

### 目录模板

**公告**（无小标题，三段）

1. 「X 现已上线。」+ 一句同位语定义它是什么
2. 分数：新值，对比前代，对比最近的对手；有排名就写排名
3. 成本第二拍：「而且更便宜：……」
4. 一行 CTA

**功能发布**

1. 一句定义 + 三拍用户故事（「你描述……它构建……你的团队打开链接」）
2. 怎么用：编号步骤，每步粗体动词开头（「**Map the attack surface.** …」）
3. 怎么运作
4. 团队怎么用：两个场景
5. 适合什么、不适合什么：「It is a good fit for internal tools and dashboards, not for high-traffic production services.」
6. CTA

**企业功能（人物剧本）**

1. 类比当论点
2. 问题：三句短句
3. 用一家虚构公司的三个人演一遍：Alice（IT 设总额）→ Bob（给团队临时加额度，带具体数字）→ Carol（在自己的面板里看用量）
4. 护栏：写成绝对句，「It never denies a request automatically.」
5. CTA

**工程深挖**：「自动驾驶」式愿景开头 → 「Agents are (now) all you need」这类论点 → 三层架构，每层对应「一个优秀的人类工程师需要什么」→ 每层「机制 → 图 → 解释」→ 首尾呼应的愿景。

### 小标题和元信息

- 主题词和结论句混用。
- 元信息行用大写等宽：`COGNITION | 日期 | N MIN READ`。写中文文章时可以保留这一行的格式：`团队名 | 2026-12-11 | 5 分钟阅读`。

### 结尾

呼应开头的愿景 + 一行 CTA：「That is what makes software self-driving: a team can take on more ambitious software without becoming the manual operator for everything it creates.」

## 配色

| 角色 | 色值 | 来源 |
|---|---|---|
| 画布底色 | `#fcfcfc` | 截图取色（上轮截图取色） |
| 外框 / 分隔 | `#e4e4e4` | 截图取色（上轮截图取色） |
| 节点填充 | `#f2f2f2` | 截图取色（上轮截图取色） |
| 连线 | `#cccccc` | 截图取色（上轮截图取色） |
| 主文字 | `#19191a` | 截图取色（上轮截图取色） |
| 次文字 | `#595957` | 截图取色（上轮截图取色） |
| 弱化 / 讲过的 | `#93949a` | 截图取色（上轮截图取色） |
| 强调色（唯一） | `#2600ff` | 截图取色（上轮截图取色） |
| 强调浅底 | `#eae7fc` | 截图取色（上轮截图取色） |
| 强调文字 | `#2600ff` | 截图取色（上轮截图取色） |
| 基线 / 次要浅色 | `#c7d3ff` | 截图取色（上轮截图取色） |
| 深色（慎用） | `#141414` | 截图取色（上轮截图取色） |
| 非焦点柱 | `#cccccc` | 截图取色（上轮截图取色） |
| 网格线 | `#e4e4e4` | 截图取色（上轮截图取色） |
| 分类色（颜色本身表示类别时才用） | `#ff7151` `#33bf6b` `#d8b426` `#84e1fb` | 截图取色（跨厂商对比图里的各家品牌色） |

字体：正文无衬线；标签用等宽（标签全大写）；圆角 10px；标题画进图里。运行 `python3 scripts/figkit.py --tokens devin` 可以看到完整色板。

色板来源：全部为上一轮截图取色。正文灰 `#595957`、标题近黑 `#19191A` 取自页面正文。跨厂商对比图里每家用自己的品牌色（Claude 珊瑚 `#FF7151`、OpenAI 绿 `#33BF6B`、Gemini 芥末黄 `#D8B426`、Cognition 青 `#84E1FB`），只在那种图里用。

## 写给决策者时

站在受影响的使用方写。分开最低承诺、当前实际能力和拟议变化。明确代价由谁承担，先验证什么才能扩大承诺。

## 画图

把每个选项的限制、余量和实际承担者对齐到同一行。给出共同基准和条件，不能只强调选中项。资源成本和对使用者的代价分开交代。

把约束和结果排成对齐的比较行。灰色架构图用轮廓粗细、间距和局部实底区分关键节点，突出哪一方承担外部后果。

- **画布**：近白 `#fcfcfc`，外面一圈 1px 浅灰边框，大圆角。
- **标题区**：标题写主题 + 右侧灰色胶囊写指标名（等宽大写）；**副标题写结论句**：「Auto-approvals allow the highest-output users to be unblocked.」
- **强调**：电光蓝 `#2600ff` 只给赢家那根柱子或那条路径，面积 ≤ 10%（实测 Mythos 条形图约 6%）；浅蓝 `#c7d3ff` / `#eae7fc` 铺一条高亮路径或一块目标区域。
- **架构图全灰**：`#f2f2f2` 圆角框，框里粗体名字 + 一个白色状态小卡；连线是细的直角折线，边上灰色小字。没有强调色也可以。
- **大面积黑色**：只有一个例外，层级预算图里的根节点 `#141414`，表示「一切从这里分出去」。
- **图内批注**：直接写在图上（「blocked 4 days」）；散点图把目标象限写出来（「↖ Faster and more accurate」）。
- **每张图下面**：紧接一句对使用者的影响，灰色小字另写方法或数据来源（figkit 的 `note`）。
- **alt**：一句带数字的完整结论。原文：「Devin Oncall with Claude Opus 5.5 reaches 100% in 2 minutes 21 seconds, the fastest of the results at 100%.」
- **长文**：在图之前先用文字「讲一遍图」：「The chart below follows two real engineers at different companies…」

## 一段样例（中文）

> 自摘要现已用于 Composer 的长任务训练。它把压缩带来的错误降低了 50%，只用基线五分之一的 token：基线压缩后的上下文平均超过 5,000 token，自摘要约 1,000。
>
> 在一个 170 轮的任务里，它把超过 100k token 的历史压到 1,000，然后找到了正确解法。

## 怎么突出重点

见 `facts-and-flow.md` 第 5 节的表，Devin 那一列。一屏只突出一两处。
