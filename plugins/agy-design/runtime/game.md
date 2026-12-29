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
    checkpoint(draft)
    signal.throwIfAborted()
    return draft
  }
})
console.log(result.stage, result.status, result.reports.at(-1)?.playback)
```

Only this host call sets a deadline. A regular canvas session keeps its existing time limits. Forward the signal and remainingMs to the provider and stop any subprocess on abort. Synchronous work cannot be preempted. A new board may submit complete checkpoints while streaming. The host keeps one in memory until the generator returns or expires. A single late response without a checkpoint can leave no preview. Check timedOut, usedCheckpoint, savedAtMs and status separately. A previous preview may still exist after a failed edit. A passed probe covers only the requested checks.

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

## 中文

上例从本地草稿创建画板。Node 宿主调用 runTimedBoard 时自行提供生成器，将 signal 和 remainingMs 传给模型调用，并在取消时停掉子进程。普通画布会话不会自动启用该时限。同步代码无法被强制中断。新建画板时可用 checkpoint 暂存最后一份完整草稿，超时后用预留时间保存和检查。模型一直没有交回完整内容时，可能没有预览。分别检查 timedOut、usedCheckpoint、savedAtMs 和 status。旧预览仍在时也可能没有保存本次修改。

增量修改时设置 edit 为 true，返回上例的 sourceEdit。也可用 design_get_manifest 加 boardId 获取 layerHashes，再向 design_upsert_board 提交 workspaceRoot、id 和 sourceEdit。一次限一层，原文中每段必须唯一且互不重叠。冲突后重读，已审批的画板保持冻结。可选的 repair 接收上下文与失败报告，返回一次修改或 null。保存修改后重新检查。

在 design_probe 第三层使用上例的 playbackChecks。每次从可见按钮同步重置，按真实控件操作并精确匹配可见胜利文字。最多检查 128 种组合，预估点击总数不超过 1024。逐关复验，步数上限内未找到解不代表整关无解。实时动作另用定时按键复验。角色和物理辅助函数需要在独立脚本开头加 `/* @agy-game */`，启动自测的统计与真实通关记录分开查看。
