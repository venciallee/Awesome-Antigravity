# Games and animation · 游戏与动画

## A timed host

Import the built module from a Node host. Supply your own generator. The example uses a local fixture so it needs no account. Run it from the runtime folder in a new project directory by passing that directory as the first argument to your script. Browser verification needs Chrome or Chromium.

```js
import { runTimedBoard } from './dist/game/timed.js'

const options = {
  workspaceRoot: process.argv[2], id: 'doors', platform: 'game',
  w: 720, h: 480, budgetMs: 450000, reserveMs: 55000,
  checks: { playbackChecks: [{ boardId: 'doors', route: {
    reset: 'reset', choices: [['left'], ['right']], depth: 2,
    goal: { ueId: 'result', text: 'Open' }
  } }] }
}
const result = await runTimedBoard({
  ...options,
  async generate({ checkpoint, signal }) {
    const draft = {
      html: ['left','right','reset'].map(id =>
        '<button data-ue-id="' + id + '" data-action="' + id + '">' + id + '</button>'
      ).join('') + '<p data-ue-id="result">Locked</p>',
      css: 'button { width:120px; height:56px; margin:8px }',
      logicJs: `let path = ''
        onAction('*', (_, el) => {
          const move = el.dataset.action
          path = move === 'reset' ? '' : path + move
          boardRoot.querySelector('p').textContent = path === 'rightleft' ? 'Open' : 'Locked'
        })`
    }
    checkpoint(draft) // The preview and editable sources now exist on disk.
    signal.throwIfAborted()
    return draft
  }
})
console.log(result.stage, result.status, result.reports.at(-1)?.playback)
```

Only this host call sets a deadline. A regular canvas session keeps its existing time limits. Forward the signal and remainingMs to the provider and stop any subprocess on abort. Synchronous work cannot be preempted. For a new board, split long generation into two calls. First request a compact playable scene. Submit complete snapshots with checkpoint. Each call immediately updates the normal editable board and standalone preview. It replaces the last snapshot without keeping a separate history. A later invalid controller or a change to the saved source blocks replacement. A provider that never sends a complete draft can still leave no preview.

Return the last scene to verify it. The optional refine callback receives a fresh time allowance, saved layer hashes and the probe report. It can return one targeted edit or null. It takes precedence over repair, which runs only on failed checks. Both require time left above the reserve. Use saves to see the time, type and layer hashes of each write. To resume after interruption, open the saved preview and use edit mode with the current layer hash.
Check timedOut, usedCheckpoint, savedAtMs and status separately. A previous preview may still exist after a failed edit. A passed probe covers only the requested checks.

## Edits and verification

For a change use the same options with edit set to true. Return just a sourceEdit. For example the generator can return the following object. An optional repair callback receives the context and failed report, and returns a single edit directly or null. The host rechecks a saved repair once.

```js
({ sourceEdit: {
  layer: 'css', expectedHash: layerHashes.css,
  replacements: [{ find: 'width:120px', replace: 'width:136px' }]
} })
```

In MCP, request design_get_manifest with boardId. Use the returned layerHashes with design_upsert_board, passing only workspaceRoot, id and sourceEdit. Match 1–32 unique disjoint literal spans against one unchanged HTML, CSS or logicJs layer. Read the layer again on conflict. Use a full save for a new layer. Approved boards remain frozen.

For design_probe pass the playbackChecks above on layer 3. Use visible data-ue-id controls, a synchronous reset per attempt and exact visible text. Limit the search to 128 candidates and 1024 potential clicks. Report the path and replay each level separately. A bounded miss cannot rule out longer routes. For animation use timed key steps. [Controller examples](../skills/design-studio/references/game-direction.md) cover fixed ticks and swept discs. [Performance guidance](../skills/design-studio/references/character-performance.md) covers head compensation and two-link limbs.

## Movement checks

The opt-in game kit uses screen coordinates in the plane of movement. Keep both the ball and heel clear of the floor during swing. During contact use the world anchor for foot, and solve the knee from hip to ankle with limb. The fixed anchor is only valid on a stationary surface. Apply the platform transform before solving on a moving one. The look helper leads head rotation with iris travel. It does not animate brows, lids or lips.

For a fixed step call jump with the previous return value (initially null), grounded, button down and elapsed milliseconds. The last two optional arguments are edge grace and input buffer in milliseconds, defaulting to 90 and 115. The game applies the launch impulse and collision response. Use jumpWindow with a function that replays each offset and returns true only on an actual win. The default checks five consecutive ticks. Any missing win triggers GAME-JUMP-WINDOW on the startup probe. Check each takeoff separately as well as together. An authored simulation still needs independent keyboard verification.

## 中文

上例从本地草稿创建画板。Node 宿主调用 runTimedBoard 时自行提供生成器，将 signal 和 remainingMs 传给模型调用，并在取消时停掉子进程。普通画布会话不会自动启用该时限。同步代码无法被强制中断。新建画板时先请求一份可玩的完整首稿。每次 checkpoint 返回前就会更新画板源码和独立预览，只保留最新版本。把这份稿件返回给宿主检查，随后可用 refine 请求一次单层精修。它优先于仅在检查失败时运行的 repair。通过 saves 核对各阶段时间和图层哈希。中断后可重新打开预览并使用编辑模式。模型一直没有交回完整内容时，可能没有预览。分别检查 timedOut、usedCheckpoint、savedAtMs 和 status。旧预览仍在时也可能没有保存本次修改。

增量修改时设置 edit 为 true，返回上例的 sourceEdit。也可用 design_get_manifest 加 boardId 获取 layerHashes，再向 design_upsert_board 提交 workspaceRoot、id 和 sourceEdit。一次限一层，原文中每段必须唯一且互不重叠。冲突后重读，已审批的画板保持冻结。可选的 repair 接收上下文与失败报告，返回一次修改或 null。保存修改后重新检查。

在 design_probe 第三层使用上例的 playbackChecks。每次从可见按钮同步重置，按真实控件操作并精确匹配可见胜利文字。最多检查 128 种组合，预估点击总数不超过 1024。逐关复验，步数上限内未找到解不代表整关无解。实时动作另用定时按键复验。角色和物理辅助函数需要在独立脚本开头加 `/* @agy-game */`，启动自测的统计与真实通关记录分开查看。


支撑期用 foot 从固定脚印算出鞋跟、鞋尖和踝点，用 limb 连接髋膝踝。移动平台要先变换坐标。look 让眼睛先于头部转动，眉眼、嘴角与呼吸仍需设计。固定时间步中用 jump 处理离台宽限与落地前的按键缓冲，默认分别为 90 和 115 毫秒。jumpWindow 默认在前后各两帧复验，启动自测若有一次未赢就会提示。还要通过真实按键独立验证。

The phase helper returns the exact target at the duration boundary. Trigger recovery from the elapsed tick. Verify a miss followed by a hit without reset. A buffered tap released before landing sets both launch and released on takeoff, allowing a short jump.

phase 在到达时限时直接返回终值。用经过的时间步决定收势，并连测挥空后能否立即再次命中。落地前已经松开的短按在起跳时同时返回 launch 和 released，供游戏缩短上升过程。
