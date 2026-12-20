import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, rmdirSync, realpathSync, lstatSync} from 'node:fs'
import {join} from 'node:path'
import {loadConfig} from '../src/core/config.mjs'
import {SwiftAXDriver} from '../src/driver/ax-driver.mjs'

const config = loadConfig()
async function check(name, action) {
  try {
    console.log('OK', name, await action())
  } catch (error) {
    console.error('FAIL', name, error.message)
    process.exitCode = 1
  }
}

await check('Node', () => {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Use Node.js 20 or newer')
  return process.version
})
await check('Git', () => execFileSync('git', ['--version'], {encoding:'utf8'}).trim())
for (const [name, dir] of Object.entries({state: config.stateDir, workspaces: config.workspacesDir})) {
  await check(name, () => {
    mkdirSync(dir, {recursive:true, mode:0o700})
    const stat = lstatSync(dir)
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error("Use a private directory owned by this user (0700)")
    rmdirSync(mkdtempSync(join(dir, '.write-test-')))
    return 'writable'
  })
}
await check('repositories', () => {
  if (!config.allowedRepos.length) throw new Error('Set GEMINI_APP_ALLOWED_REPOS to a Git root')
  for (const repo of config.allowedRepos) {
    const git = (...args) => execFileSync('git', ['-C', repo, 'rev-parse', ...args], {encoding:'utf8'}).trimEnd()
    if (realpathSync(repo) !== git('--show-toplevel')) throw new Error('Expected a Git root')
    git('--verify', 'HEAD^{commit}')
  }
  return config.allowedRepos.length
})
await check('Gemini AX', async () => {
  const result = await new SwiftAXDriver(config).preflight()
  if (result.trusted === false || result.appRunning === false) throw new Error('Check Accessibility and open Gemini')
  return 'ready'
})
