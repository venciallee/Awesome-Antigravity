# First unseen run · 第一次未见题测试

Baseline `559ac42`, revision `aa835aa`. The same [protocol](../protocol.md) applies. The author received the first two topic lists from the parent guide. To replay, run `python3 trial.py score archive/results` here from the parent folder. Both orders detected the calibration defect.

首次使用十道新题，保留回退结果。以下为两轮都一致的判定，分歧单列。

| Measure / 维度 | Win / 胜 | Loss / 负 | Tie / 平 | Both fail / 均未通过 | Unstable / 不稳定 |
|---|---:|---:|---:|---:|---:|
| Architecture / 架构 | 2 | 1 | 4 | 1 | 2 |
| Density / 有效密度 | 0 | 5 | 4 | 0 | 1 |
| Visual / 视觉 | 1 | 3 | 0 | 0 | 6 |

Mean reasoning rose from 4.15 to 4.90 out of eight. Verifiable relationships per figure fell from 1.55 to 1.10 out of three. Neither arm passed both readings on any entire case. The revision missed decision-critical evidence while simplifying the diagrams. No overall improvement.

主要回退是删掉了证据。仓位接管图强调了不可撤销的动作，却漏掉仓位吞吐和恢复下界。架构稿经常只列故障测试名称，缺少对照、预期观测和恢复判据。下一版先安排不可遗漏的证据，再做构图，并用不同题面验证。

## Paired breakdown · 逐题判定

Each cell compares both viewing orders. A win requires the same verdict in both passes. An unstable result includes a win followed by a tie. These are verdicts for `aa835aa` compared with `559ac42`.

| Case / 题目 | Architecture / 架构 | Relationships / 密度 | Visual / 视觉 |
|---|---|---|---|
| q01 画布发布 · [旧](samples/base/q01.json) / [新](samples/new/q01.json) | 换序不稳 | 负 | 换序不稳 |
| q02 仓位裁决 · [旧](samples/base/q02.json) / [新](samples/new/q02.json) | 胜 | 负 | 负 |
| q03 转码汇合 · [旧](samples/base/q03.json) / [新](samples/new/q03.json) | 换序不稳 | 负 | 胜 |
| q04 观测证据 · [旧](samples/base/q04.json) / [新](samples/new/q04.json) | 平 | 平 | 换序不稳 |
| q05 检索撤回 · [旧](samples/base/q05.json) / [新](samples/new/q05.json) | 平 | 负 | 换序不稳 |
| q06 排班切换 · [旧](samples/base/q06.json) / [新](samples/new/q06.json) | 胜 | 负 | 换序不稳 |
| q07 地图换版 · [旧](samples/base/q07.json) / [新](samples/new/q07.json) | 平 | 平 | 换序不稳 |
| q08 计算归并 · [旧](samples/base/q08.json) / [新](samples/new/q08.json) | 平 | 平 | 换序不稳 |
| q09 质检证据 · [旧](samples/base/q09.json) / [新](samples/new/q09.json) | 都未通过 | 平 | 负 |
| q10 湖表清理 · [旧](samples/base/q10.json) / [新](samples/new/q10.json) | 负 | 换序不稳 | 负 |

**读数说明。** 每道题有三条读图关系，必须直接在图里找到对应证据。两轮合计旧稿回答了 31/60 条，新稿回答了 22/60 条。分母为 10 题 × 2 个顺序 × 3 条关系。判定受评审选择的关系影响，不等于图片里的全部信息量。视觉偏好换序不稳的题有 6 道，无法声称有稳定美感提升。

[两轮逐项理由与视觉投票](results/votes.json) · [首轮匿名映射，第二轮取反](results/key.json)
