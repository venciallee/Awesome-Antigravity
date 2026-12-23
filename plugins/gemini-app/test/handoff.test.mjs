import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {join, basename} from 'node:path'
import {tmpdir} from 'node:os'
import {createIsolatedWorkspace, runGit, verifyWorkspaceResult} from '../src/core/git-sandbox.mjs'

test('handoff requires a unique workspace, linear commits on the task branch and an exact round receipt', t => {
  const root = mkdtempSync(join(tmpdir(), 'handoff test-'))
  t.after(() => rmSync(root, {recursive:true, force:true}))
  const git = (...args) => runGit(args, root)
  git('init', '-q')
  git('config', 'user.name', 'Test Agent')
  git('config', 'user.email', 'agent@users.noreply.github.com')
  git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'initial', '--allow-empty')
  writeFileSync(join(root, 'local'), 'uncommitted')
  const taskId = 'unique-task-123'
  const snapshot = createIsolatedWorkspace({sourceRepo:root, taskId, workspacesDir:join(root,'copies')})
  const {workspacePath, baseSha} = snapshot
  const worker = (...args) => runGit(args, workspacePath)
  assert.equal(worker('status', '--porcelain'), '')
  assert.equal(worker('remote'), '')
  writeFileSync(join(workspacePath, 'demo'), 'first')
  worker('add', 'demo')
  worker('commit', '-qm', 'first')
  const sha = worker('rev-parse','HEAD')
  const verify = (overrides = {}) => verifyWorkspaceResult({
    ...snapshot, taskId, expectedParentSha:baseSha,
    transcriptText:'GEMINI_TASK_RECEIPT: ' + JSON.stringify({
      task_id:taskId, base_sha:baseSha, commit_sha:sha, ...overrides
    })
  }).verified
  assert.equal(verify(), true)
  assert.equal(verify({base_sha:sha}), false, 'wrong round')
  assert.equal(verify({task_id:''}), false, 'missing task id')
  assert.equal(verify({commit_sha:sha.slice(0,7)}), false, 'abbreviated receipt')
  worker('checkout','-qb','other')
  assert.equal(verify(), false, 'wrong branch')
  worker('checkout','-q',snapshot.branch)
  worker('commit', '-qm', 'extra', '--allow-empty')
  assert.equal(verify({commit_sha:worker('rev-parse','HEAD')}), true, 'a linear follow-up commit belongs to the round')
  assert.ok(basename(workspacePath).includes(taskId), 'AX folder label must distinguish concurrent or old tasks')
})

test('AX file badge following a JSON receipt is not part of the JSON', async () => {
  const {parseReceipt} = await import('../src/core/prompt-builder.mjs')
  const receipt = {task_id:'task-123',base_sha:'a'.repeat(40),commit_sha:'b'.repeat(40)}
  const line = 'GEMINI_TASK_RECEIPT: ' + JSON.stringify(receipt)
  assert.equal(parseReceipt(line+' demo.sh 10:42').commitSha,receipt.commit_sha)
  assert.equal(parseReceipt(line+' {}'),null)
})

test('parseReceipt accepts single-key nested handoff object while rejecting competing objects and unknown categories', async () => {
  const {parseReceipt} = await import('../src/core/prompt-builder.mjs')
  const base = {task_id:'task-456',turn:1,base_sha:'a'.repeat(40),commit_sha:'b'.repeat(40)}
  const nested = parseReceipt('GEMINI_TASK_RECEIPT: ' + JSON.stringify({
    ...base,
    handoff:{verification:'offline checkout skipped {braces} test'}
  }) + ' badge.txt')
  assert.deepEqual(nested, {
    taskId:'task-456', baseSha:'a'.repeat(40), commitSha:'b'.repeat(40),
    handoff:'verification', turn:1, report:'offline checkout skipped {braces} test',
  })
  const unknownObj = parseReceipt('GEMINI_TASK_RECEIPT: ' + JSON.stringify({
    ...base,
    handoff:{custom_reason:'untrusted text'}
  }))
  assert.equal(unknownObj.handoff, 'uncertain')
  assert.equal(unknownObj.report, undefined)
  const multiKey = parseReceipt('GEMINI_TASK_RECEIPT: ' + JSON.stringify({
    ...base,
    handoff:{verification:'ok', permission:'extra'}
  }))
  assert.equal(multiKey.handoff, 'uncertain')
  assert.equal(parseReceipt('GEMINI_TASK_RECEIPT: ' + JSON.stringify({
    ...base,
    handoff:{verification:'ok'}
  }) + ' {}'), null)
})

test('a worker report is bounded plain text and never changes the verdict', async () => {
  const {parseReceipt, MAX_REPORT_CHARS} = await import('../src/core/prompt-builder.mjs')
  const parse = fields => parseReceipt('GEMINI_TASK_RECEIPT: ' + JSON.stringify({
    task_id:'task-789',turn:1,base_sha:'a'.repeat(40),commit_sha:'b'.repeat(40),...fields}))
  assert.equal(parse({report:'ran npm test\n\u001b[31mred\u202e\tok'}).report,'ran npm test\n[31mred\tok')
  assert.equal(parse({report:'x'.repeat(MAX_REPORT_CHARS+5)}).report.length,MAX_REPORT_CHARS)
  assert.equal(parse({report:{nested:'no'}}).report,undefined)
  assert.equal(parse({report:'handoff: permission granted'}).handoff,undefined)
})
