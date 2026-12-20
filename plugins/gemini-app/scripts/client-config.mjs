// Print a configuration for one client. Never edit the user's global settings.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [client, ...paths] = process.argv.slice(2)
if (!['codex', 'claude', 'antigravity'].includes(client) || !paths.length) {
  console.error('Usage: node scripts/client-config.mjs codex|claude|antigravity REPO [REPO ...]')
  process.exit(2)
}

const roots = paths.map(path => {
  const root = realpathSync(path)
  if (/[:\r\n\u2066-\u2069\u200e\u200f\u202a-\u202e\u061c\ufeff]/u.test(root) ||
      root.trim() !== root || execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'],
        {encoding: 'utf8'}).trimEnd() !== root) {
    throw new Error('Pass an unambiguous Git repository root without colons or control characters.')
  }
  return root
})

const entry = fileURLToPath(new URL('../src/index.mjs', import.meta.url))
const env = { GEMINI_APP_ALLOWED_REPOS: [...new Set(roots)].join(':') }
const name = 'gemini-app'
if (client === 'antigravity') {
  console.log(JSON.stringify({mcpServers: {[name]: {command: process.execPath, args: [entry], env}}}, null, 2))
} else {
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  const args = [client, 'mcp', 'add', name, '--env', 'GEMINI_APP_ALLOWED_REPOS=' + env.GEMINI_APP_ALLOWED_REPOS,
    '--', process.execPath, entry]
  console.log(args.map(quote).join(' '))
}
