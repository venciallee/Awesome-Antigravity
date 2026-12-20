import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('real stdio transport starts outside the plugin and fails closed with no authorized repositories',
  {timeout: 10000}, async t => {
    const state = mkdtempSync(join(tmpdir(), 'gemini-mcp-'))
    const entry = fileURLToPath(new URL('../src/index.mjs', import.meta.url))
    const child = spawn(process.execPath, [entry], {
      cwd: state, env: {PATH: process.env.PATH, HOME: state, GEMINI_APP_STATE_DIR: state}
    })
    t.after(() => {
      child.kill()
      rmSync(state, {recursive: true, force: true})
    })
    const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]()
    const send = (method, params, id) =>
      child.stdin.write(JSON.stringify({jsonrpc:'2.0', method, params, id}) + '\n')
    async function call(method, params, id) {
      send(method, params, id)
      const response = JSON.parse((await lines.next()).value)
      assert.equal(response.id, id)
      assert.equal(response.jsonrpc, '2.0')
      assert.equal(response.error, undefined)
      return response.result
    }
    const init = await call('initialize', {
      protocolVersion:'2025-03-26', capabilities:{}, clientInfo:{name:'test',version:'1'}
    }, 0)
    assert.ok(init.capabilities.tools)
    send('notifications/initialized', {})
    assert.deepEqual(await call('ping', {}, 1), {})
    const {tools} = await call('tools/list', {}, 2)
    const names = tools.map(tool => tool.name)
    for (const verb of ['dispatch','status','wait','result','feedback','cancel','recover']) {
      assert.ok(names.includes('gemini_' + verb))
    }
    const result = await call('tools/call', {
      name:'gemini_dispatch', arguments:{repo_path:state,prompt:'test'}
    }, 3)
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /ALLOWLIST_EMPTY|GEMINI_APP_ALLOWED_REPOS/)
    const override = await call("tools/call", {
      name:"gemini_dispatch", arguments:{repo_path:state,prompt:"test",approved:true}
    }, 4)
    assert.equal(override.isError,true)
    assert.match(override.content[0].text,/overrides/)
    assert.equal(override.structuredContent.retry,false)
    const recovered = await call("tools/call",{name:"gemini_recover",arguments:{}},5)
    assert.equal(recovered.structuredContent.status,"no_lock")
    const bad = await call("tools/call",{name:"gemini_recover",arguments:{action:"archive",approved:true}},6)
    assert.equal(bad.isError,true)
    child.stdin.end()
  })
