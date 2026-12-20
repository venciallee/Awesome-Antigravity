# 原理解读自检

| 核对项 | 依据和范围 | 结果 |
|---|---|---|
| MCP 与桌面操作的边界 | [服务入口](../../plugins/gemini-app/src/index.mjs)、[窗口驱动](../../plugins/gemini-app/swift/GeminiAXHelper.swift) | 已区分本地工具调用、原生窗口操作和用户确认 |
| 共享范围 | [Git 副本创建](../../plugins/gemini-app/src/core/git-sandbox.mjs)、[安全审查](../../plugins/gemini-app/SECURITY.md) | 已写明完整快照、提交元数据和既有权限风险 |
| 交接状态与回执 | [任务管理](../../plugins/gemini-app/src/core/orchestrator.mjs)、[交接测试](../../plugins/gemini-app/test/orchestrator.test.mjs) | 示例只摘录回执相关字段。两轮外部验证都由主 Agent 接手 |
| 首轮 5/7 与返工后 7/7 | 用合成输入重跑临时仓库的两版脚本。空输入、普通行、纯空白、末行无换行、数字 0 分别期望 0、2、0、1、1。另两项期望均为 2，首轮实得 4 和 3，返工后均为 2 | 已区分原需求和新增兼容性要求。临时提交不属于公开仓库 |
| 手动接续与原生复测 | 首次用户确认目录后用 Computer Use 补发，另一次从相同基线重测原生派单，外部验收 7/7 | 已说明人工步骤和适用范围 |
| 等待与成本 | [监控代码](../../plugins/gemini-app/src/core/monitor.mjs) 和 [等待逻辑](../../plugins/gemini-app/src/core/orchestrator.mjs) | 只解释减少模型轮询的机制，没有估算节省比例 |
| 图文与阅读顺序 | [图稿](figs.json)、[渲染图](figures/handoff.png) 和正文 | 已核对方向、用例数、术语和留白。强调主 Agent 验收，返工箭头表示逻辑关系 |
