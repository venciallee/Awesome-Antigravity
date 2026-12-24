import * as fs from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const name = 'gemini-app'
const upstream = 'https://github.com/venciallee/Awesome-Antigravity.git'
const home = homedir()
const runtime = join(home, '.local/share/gemini-app-mcp')
const entry = join(runtime, 'src/index.mjs')
const codexApp = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
const codex = fs.existsSync(codexApp) ? codexApp : 'codex'
const claudePath = join(home,'.local/bin/claude')
const claude = fs.existsSync(claudePath) ? claudePath : 'claude'
const buildDigest = '5b4e1940d0893a2e3e31d44b87ec1ec1aec192fa5afc2ed64ffb9f5bcd87c06f'
const installedDigest = 'cb74213da7cf785083b36f61cf665e1c92779d191be33b6b1909b4ac80381ce4'
const clients = {
  codex: process.env.CODEX_HOME || join(home, '.codex'),
  claude: process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
  antigravity: join(home, '.gemini/config'),
}

function ensure(ok, reason) {
  if (!ok) throw new Error(reason)
}

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60000, ...options })
  ensure(!r.error && r.status === 0, `${cmd} ${args[0]} failed. Check installation and permissions.`)
  return r.stdout.trim()
}

function repoRoot(path) {
  ensure(isAbsolute(path), 'Use absolute Git roots.')
  const root = fs.realpathSync(path)
  ensure(root.trim() === root && !/[:\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(root), 'Ambiguous path.')
  ensure(run('git',['-C',root,'rev-parse','--show-toplevel']) === root, 'Expected the exact Git root.')
  run('git',['-C',root,'rev-parse','--verify','HEAD^{commit}'])
  return root
}

function getEntry(client, config) {
  if (client === 'codex') {
    const r = spawnSync(codex, ['mcp','get',name,'--json'], {encoding:'utf8', timeout:15000})
    if (r.status !== 0 && /No MCP server named ['"]gemini-app['"] found/.test(r.stderr ?? '')) return
    ensure(r.status === 0, 'Codex cannot read its configuration. Check the CLI version and settings.')
    const record = JSON.parse(r.stdout)
    ensure(record.enabled, 'Existing server is disabled. Ask the user before enabling it.')
    return record.transport
  }
  return config.mcpServers?.[name]
}

function readConfig(path) {
  if (!fs.existsSync(path)) return {}
  ensure(fs.lstatSync(path).isFile(), 'Refusing to replace a linked configuration.')
  const raw = fs.readFileSync(path, 'utf8')
  let data
  try { data = raw.trim() ? JSON.parse(raw) : {} }
  catch { throw new Error('Invalid client JSON. Original file preserved.') }
  const object = x => x && typeof x === 'object' && !Array.isArray(x)
  ensure(object(data) && (!('mcpServers' in data) || object(data.mcpServers)), 'Invalid client settings.')
  return data
}

function register(client, file, config, roots) {
  const allowed = roots.join(':')
  const node = fs.existsSync('/opt/homebrew/bin/node') &&
    fs.realpathSync('/opt/homebrew/bin/node') === process.execPath ? '/opt/homebrew/bin/node' : process.execPath
  fs.mkdirSync(dirname(file), {recursive:true})
  if (fs.existsSync(file)) {
    ensure(fs.lstatSync(file).isFile(), 'Refusing to replace a linked configuration.')
    const backup = file + '.before-gemini-app-' + Date.now()
    fs.writeFileSync(backup, fs.readFileSync(file), {flag:'wx',mode:0o600})
    console.log('Backup:', backup)
  }
  if (client === 'antigravity') {
    const next = join(dirname(file), '.gemini-app-' + process.pid + '.tmp')
    config.mcpServers ??= {}
    config.mcpServers[name] = {command:node,args:[entry],env:{GEMINI_APP_ALLOWED_REPOS:allowed}}
    fs.writeFileSync(next, JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600})
    fs.renameSync(next,file)
  } else {
    const args = ['mcp','add',name]
    if (client === 'claude') args.push('--scope','user')
    run(client === 'codex' ? codex : claude, [...args,'--env','GEMINI_APP_ALLOWED_REPOS='+allowed,'--',node,entry])
  }
}

// Pin the exact executable inputs, including the native helper and build script.
// Prefer a verified local copy. Never run code from an unverified main branch.
function materialize(temp) {
  const plugin = join(temp,'plugin')
  const candidates = [fileURLToPath(new URL('../../../',import.meta.url)), process.cwd()]
  const parts = ['src','scripts','swift','skills','README.md','SECURITY.md']
  for (const dir of candidates) {
    const local = join(dir,'plugins',name)
    if (!fs.existsSync(join(local,'src/index.mjs'))) continue
    if (fingerprint(local,join(local,'skills',name),true) !== buildDigest) continue
    fs.mkdirSync(plugin)
    for (const file of parts) fs.cpSync(join(local,file), join(plugin,file), {recursive:true})
    return plugin
  }
  const gitEnv = {...process.env, GIT_NO_REPLACE_OBJECTS:'1', GIT_TERMINAL_PROMPT:'0'}
  const repo = join(temp,'source')
  run('git',['init','--bare','-q',repo])
  run('git',['-C',repo,'fetch','--no-tags','--depth=1',upstream,'main'],{env:gitEnv})
  const archive = join(temp,'plugin.tar')
  run('git',['-C',repo,'archive','--format=tar','-o',archive,'FETCH_HEAD:plugins/gemini-app',...parts],{env:gitEnv})
  fs.mkdirSync(plugin)
  run('tar',['-xf',archive,'-C',plugin])
  return plugin
}

function fingerprint(root, skill, build = false) {
  const sum = createHash('sha256')
  function visit(file, label) {
    const info = fs.lstatSync(file)
    if (info.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) visit(join(file,child),label+'/'+child)
    } else {
      ensure(info.isFile(), 'Unexpected link in the installation.')
      sum.update(JSON.stringify([label,info.size])).update(fs.readFileSync(file))
    }
  }
  visit(join(root,'src'),'src')
  visit(join(root,'scripts/doctor.mjs'),'doctor')
  visit(skill,'skill')
  if (build) {
    for (const file of ['scripts','swift','skills','README.md','SECURITY.md']) visit(join(root,file),file)
  }
  return sum.digest('hex')
}

// For whoever changes the plugin: setup refuses to install it until both digests above match again.
function checkSource(plugin) {
  const skill = join(plugin,'skills',name)
  const digests = {buildDigest:fingerprint(plugin,skill,true), installedDigest:fingerprint(plugin,skill)}
  ensure(digests.buildDigest === buildDigest && digests.installedDigest === installedDigest,
    'The plugin changed. Update these constants in setup.mjs:\n' +
    Object.entries(digests).map(([key,value])=>`const ${key} = '${value}'`).join('\n'))
  console.log('OK setup digests')
}

function install(temp, skill) {
  if (fs.existsSync(runtime) && fs.existsSync(skill)) {
    ensure(fs.lstatSync(runtime).isDirectory() && fingerprint(runtime,skill) === installedDigest,
      'Installed code or skill differs from the pinned release. Local files preserved.')
    fs.accessSync(join(runtime,'bin/gemini-ax-helper'), fs.constants.X_OK)
    console.log('Reusing installed runtime and skill.')
    return
  }
  const plugin = materialize(temp)
  const source = join(plugin,'skills',name)
  ensure(fingerprint(plugin,source,true) === buildDigest && fingerprint(plugin,source) === installedDigest, 'Unexpected release contents.')
  if (fs.existsSync(skill)) {
    ensure(fs.lstatSync(skill).isDirectory(), 'Existing skill path is not a directory.')
    ensure(fingerprint(plugin,skill) === installedDigest, 'Existing skill differs. Local files preserved.')
  }
  if (fs.existsSync(runtime)) {
    ensure(fs.lstatSync(runtime).isDirectory(), 'Check existing runtime path.')
    ensure(fingerprint(runtime,source) === installedDigest, 'Existing runtime differs. Local files preserved.')
    fs.accessSync(join(runtime,'bin/gemini-ax-helper'), fs.constants.X_OK)
    console.log('Reusing installed runtime.')
  } else {
    run('bash',[join(plugin,'scripts/build-helper.sh')])
    fs.mkdirSync(dirname(runtime),{recursive:true})
    const stage = fs.mkdtempSync(runtime+'.stage-')
    try {
      for (const part of ['src','bin','scripts','README.md','SECURITY.md'])
        fs.cpSync(join(plugin,part),join(stage,part),{recursive:true})
      fs.renameSync(stage,runtime)
    } finally { fs.rmSync(stage,{recursive:true,force:true}) }
  }
  if (!fs.existsSync(skill)) fs.cpSync(source,skill,{recursive:true,force:false,errorOnExist:true})
}

function verify(server, roots) {
  ensure(server?.args?.length === 1 && server.args[0] === entry &&
    isAbsolute(server.command) && fs.realpathSync(server.command) === process.execPath &&
    server.env?.GEMINI_APP_ALLOWED_REPOS === roots.join(':'),
    'Existing gemini-app configuration differs. Review it with the user. No automatic replacement.')
}

function main() {
  const [client,...paths] = process.argv.slice(2)
  if (client === '--check-source') return checkSource(paths[0])
  ensure(process.platform === 'darwin' && Number(process.versions.node.split('.')[0]) >= 20,'Requires macOS and Node.js 20+.')
  ensure(Object.hasOwn(clients,client),'Usage: node setup.mjs codex|claude|antigravity [ABSOLUTE_GIT_ROOT ...]')
  process.umask(0o077)
  const dir = clients[client]
  const file = client === 'claude' ? join(process.env.CLAUDE_CONFIG_DIR || home,'.claude.json')
    : join(dir,client === 'codex' ? 'config.toml' : 'mcp_config.json')
  const read = () => client === 'codex' ? {} : readConfig(file)
  const config = read()
  const existing = getEntry(client,config)
  const previous = existing?.env?.GEMINI_APP_ALLOWED_REPOS
  if (!existing && !paths.length) throw new Error('REPO_REQUIRED: ask the user which Git roots may be shared.')
  if (existing) ensure(previous,'Existing entry has no approved roots. Review it with the user.')
  const roots = [...new Set((paths.length ? paths : previous.split(':')).map(repoRoot))]
  if (existing) verify(existing,roots)
  if (client === 'claude' && !existing) run(claude,['--version'])
  const temp = fs.mkdtempSync(join(tmpdir(),'gemini-setup-'))
  try {
    install(temp,join(dir,'skills',name))
    if (!existing) register(client,file,config,roots)
    verify(getEntry(client,read()),roots)
    console.log('OK',client,'registration and gemini-app skill')
    const env = {...process.env,GEMINI_APP_ALLOWED_REPOS:roots.join(':')}
    delete env.GEMINI_APP_HELPER_PATH
    delete env.GEMINI_APP_DRIVER
    const requests = [
      {id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'setup',version:'1'}}},
      {method:'notifications/initialized'}, {id:2,method:'tools/list'}
    ]
    const input = requests.map(r=>JSON.stringify({jsonrpc:'2.0',...r})).join('\n')+'\n'
    const output = run(process.execPath,[entry],{input,env,timeout:12000})
    const names = output.split('\n').map(line=>JSON.parse(line)).find(r=>r.id===2)?.result?.tools?.map(t=>t.name)
    ensure(['dispatch','status','wait','result','feedback','cancel','recover','preflight','approval_test'].every(t=>names?.includes('gemini_'+t)),'MCP discovery failed.')
    console.log('OK all nine MCP tools')
    const check = spawnSync(process.execPath,[join(runtime,'scripts/doctor.mjs')],{env,stdio:'inherit',timeout:30000})
    if (check.status !== 0) throw new Error('Installed. Resolve the failed readiness check and run setup again.')
  } finally { fs.rmSync(temp,{recursive:true,force:true}) }
}

try { main() } catch (error) { console.error(error.message); process.exitCode=1 }
