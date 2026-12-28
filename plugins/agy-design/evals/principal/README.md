# Principal design evaluation · 设计评测

52 public development tasks cover mobile (12), web (12), real-time game worlds (24) and game interfaces (4). Begin with the 13 pilot IDs in `judge.json`. The suite is a versioned development set. Keep independent assessment tasks private. Use a separate workspace for a candidate and supply only its single task and the applicable common instructions from `candidate.json`. Never provide fixtures, expected results or previous reviews.

这 52 题是公开开发集，移动与 Web 各 12 题、实时游戏世界 24 题、游戏界面 4 题。先运行 `judge.json` 中的 13 个试点。候选在独立目录工作，只接收当前题与对应的公共说明。裁判数据和正式保留题须隔离。P 表示可操作原型，R 表示可控实时场景。

## Browser replay · 预览回放

Run from the plugin directory against trusted local simulations only. The script uses an isolated Chromium profile, blocks network URLs through CDP and operates real controls. Use synthetic data and keep screenshots outside the repository. Use a new output directory for every run. For example, give a board a visible button and an initially empty status output, then save this action plan outside the repository.

仅对可信的本地模拟页面操作。请使用虚构数据，将计划、截图和日志放在仓库外。每次使用新输出目录。示例页面有保存按钮和初始为空的结果区域。

```json
{
  "width": 1280, "height": 800, "input": "keyboard",
  "steps": [
    {"click": "[data-action='save']", "expect": {"selector": "output", "value": "Saved"}}
  ]
}
```

```sh
node evals/principal/replay.mjs preview.html plan.json replay-output
node evals/principal/check.mjs results.json --pilot
node evals/principal/check.mjs results.json
```

Choose pointer (default) or keyboard (Tab then Enter). Each step must change one observed value. An optional `expect.attribute` checks an attribute. The runner stores the preview, plan and screenshot digests and rejects exceptions, unreachable actions and unchanged values. A successful replay covers only the specified DOM transitions. Use separate drivers for touch, analog input, native accessibility, world state, long-running operations and independent business records.

支持指针或键盘。每步核对实际变化，属性检查用 `expect.attribute`。单条回放不会证明完整流程、原生触觉、读屏、真实物理或后台数据正确。跨屏任务需另行接入驱动。

## Intake · 证据接收

Use a JSON array with one record per task. Each record includes `suiteVersion`, `caseId`, `runId`, `buildId` (SHA-256 hex for the whole tested build), `observed` (nested independent values matching fixture paths), `replays` and `interactionChecks`. Attach normal, interrupted and recovery replay entries with the same runId and buildId, a distinct traceDigest (SHA-256 hex), path and PASS or FAIL outcome. Each AC1–AC6 entry needs id, status and evidenceIds pointing to relevant trace digests. Document every NA. AC4 and AC6 always apply. A minor FAIL uses severity `minor`. Review the actual files separately. Intake checks metadata and fixture values, and does not authenticate files or reviewers.

R tasks need different `worldTraceDigest` and `controlTraceDigest`. Supply G03 matched control and wind samples with a measured noiseFloor and G20 stable contact cycles as documented in `physics.mjs`. Missing samples stay incomplete. Numerical observations are subject to review.

接收器保留全部题数。缺记录标记 NOT_RUN，证据不全标记 INCOMPLETE，版本冲突标记 INVALID，确认阻断标记 BLOCKED。所有资料齐备后也只进入 REVIEW_REQUIRED，退出码 0 仅表示整批可交给评委。评委另核对原件、验收条件与评分表。每条线的现场实测、盲评和未见题结果应分开列出。任何单一 CLI 分数都不能作为 Principal 认证。

The full pilot definitions are in `pilot-fixtures.json`. `rubrics.json` describes scoring, dissent resolution and same-build gates. `judge.json` includes lighting, wind, contact, animal gait and object transfer protocols. Drivers for the complete suite and external blind review are not bundled.

G28 requires a trusted observer to record `delivery` on the normal replay. Use its `traceDigest`, `bagId: "P"` and `carrierSeparated: true` only after the boat has moved clear. Record independent booleans `onShore` and `onCarrier` from the visible support contacts. Omit uncertain values. A correct mass delta alone does not establish delivery.

G28 要在正常回放中让船离岸，独立观察同一只包的实际支撑面。把正常路径摘要、包标识、船岸分离、是否由岸或船承托记录在 `delivery`。遮挡时留空。重量变化不能证明物体已经上岸。

For `delivery.transferContinuous`, follow the payload through approach, handoff and release. Check contact or a physically explained free flight in each interval. A jump between two correct endpoints fails. Leave the field unknown when only endpoints are observable.

`delivery.transferContinuous` 要求跟踪靠岸、交接和释放的连续过程。逐段确认支撑关系或合理的自由运动。瞬移判失败，只见起点和终点则留空。
