// Windows fixture. The optional official npm CLI runs without install hooks,
// native addons, a terminal, inherited account variables or a live provider.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { assertProtectedBackup, priorSecret } from './backup-vault.mjs'
import { close, listen, responsesFixture, sandboxCommand } from './client-fixture.mjs'

const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const guard = new URL('./kimi/local-only.mjs', import.meta.url).href
const { values } = parseArgs({ options: {
  cli: { type: 'string', default: path.join(target, 'blood/Release/CarteLink-CLI.exe') },
  kimi: { type: 'string' }
} })
assert(process.platform === 'win32' && process.arch === 'x64', 'Use Windows x64')
const source = await realpath(values.cli)
assert(path.basename(source) === 'CarteLink-CLI.exe' && (await lstat(source)).isFile())
const scratch = path.join(target, 'kimi-client-lab')
await mkdir(scratch, { recursive: true })
const root = await realpath(scratch)
const session = await mkdtemp(path.join(root, 'test-'))
const home = path.join(session, 'home')
const exe = path.join(session, 'CarteLink-CLI.exe')
const main = path.join(session, 'dist', 'main.mjs')
const cwd = path.join(home, 'work')
const config = path.join(home, '.kimi-code', 'config.toml')
const backup = config + '.cartelink.v2.bak'
const key = 'fixture-' + randomBytes(22).toString('hex')
const marker = 'KIMI_LOCAL_' + randomBytes(12).toString('hex')
const model = 'fixture-model'
const { server, seen } = responsesFixture([key], model, marker)
const bash = 'C:\\Program Files\\Git\\bin\\bash.exe'
const original = '# Тест Kimi Code\r\ndefault_model = "other/project" # selection\r\ntelemetry = false\r\n' +
  '[providers."other.company"]\r\ntype = "openai"\r\nbase_url = "http://127.0.0.1:1/v1"\r\napi_key = "' + priorSecret + '"\r\n' +
  '[models."other/project"]\r\nprovider = "other.company"\r\nmodel = "other"\r\nmax_context_size = 9000\r\n'
const env = {
  HOME: home, USERPROFILE: home, USERNAME: 'fixture', USER: 'fixture',
  HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2), PATH: path.join(home, 'empty-bin'),
  SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot,
  APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'),
  KIMI_CODE_HOME: path.dirname(config), KIMI_HOME: path.join(home, '.kimi'), KIMI_SHELL_PATH: bash,
  KIMI_DISABLE_TELEMETRY: '1', KIMI_CODE_NO_AUTO_UPDATE: '1', KIMI_CLI_NO_AUTO_UPDATE: '1',
  KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0', KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
  KIMI_CODE_PLUGIN_MARKETPLACE_URL: path.join(home, 'no-plugins.json'), KIMI_DISABLE_CRON: '1',
  KIMI_CODE_TOOLS_DISABLED: 'Bash,Shell,Read,Write,Edit,ReadFile,WriteFile,StrReplaceFile,Glob,Grep,SearchWeb,FetchURL,Agent,Task',
  GIT_TERMINAL_PROMPT: '0', CI: '1', DO_NOT_TRACK: '1', TERM: 'dumb', NO_COLOR: '1', LANG: 'en_US.UTF-8',
  HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost'
}
const appEnv = { ...env, CARTELINK_HOME: path.join(session, 'server'), CARTELINK_CLIENT_HOME: home }
const command = sandboxCommand({ exe, env: appEnv, session, secrets: [key] })
let started = false
let port

async function prepare() {
  await copyFile(source, exe)
  for (const dir of [appEnv.CARTELINK_HOME, env.PATH, env.APPDATA, env.LOCALAPPDATA, env.TEMP, env.KIMI_HOME, env.KIMI_CODE_HOME,
    env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_CACHE_HOME, path.join(cwd, '.git')]) {
    await mkdir(dir, { recursive: true })
  }
  await writeFile(env.KIMI_CODE_PLUGIN_MARKETPLACE_URL, '{"name":"empty","plugins":[]}', { flag: 'wx' })
  if (values.kimi !== undefined) {
    const [major, minor] = process.versions.node.split('.').map(Number)
    assert(major > 24 || (major === 24 && minor >= 15), 'Kimi Code requires Node.js 24.15 or newer')
    await assert.rejects(lstat('C:\\Program Files\\Kimi\\Code'), { code: 'ENOENT' }, 'Use a disposable host without managed Kimi policy')
    assert((await lstat(bash)).isFile(), 'Kimi Code requires Git for Windows')
    // Kimi Code 2.11.1 resolves its version from its own package.json.
    // Copy only the two pinned files. Do not run any package lifecycle hook.
    const pkg = path.resolve(path.dirname(values.kimi), '..', 'package.json')
    await mkdir(path.dirname(main))
    for (const [file, dest, size, hash] of [
      [values.kimi, main, 24775709, 'bbb02168aadb468d9021451514de22f756431fc29dbc7de024ce88b4679d4f16'],
      [pkg, path.join(session, 'package.json'), 4558, 'ac0ee2fe8e273b145f42453cf20f0b11203105a3deb70aafda2026abe29a52fb']
    ]) {
      const entry = await lstat(file)
      assert(entry.isFile() && entry.nlink === 1 && entry.size === size, 'Expected @moonshot-ai/kimi-code 2.11.1')
      const bytes = await readFile(file)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, 'Kimi CLI SHA-256 mismatch')
      await writeFile(dest, bytes, { flag: 'wx' })
    }
  }
  const upstreamPort = await listen(server)
  const reservation = createServer()
  port = await listen(reservation)
  await close(reservation)
  await command(['port', String(port)])
  await command(['add-key', 'Local fixture', 'http://127.0.0.1:' + upstreamPort + '/v1', model, 'custom'], { input: key + '\n' })
  started = true
  await command(['start'])
  await command(['verify'])
}

async function prompt(stream, expected) {
  const prior = await stat(config)
  const before = seen.length
  const runtime = { ...env, CARTELINK_TEST_PORT: String(port) }
  if (!stream) runtime.KIMI_CODE_MODEL_STREAM = '0'
  const child = spawn(process.execPath, ['--no-addons', '--import', guard, main,
    '-p', 'Return the local test receipt. Do not call tools.', '--output-format', 'stream-json'],
  { env: runtime, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 45000 })
  const output = { stdout: '', stderr: '' }
  for (const channel of Object.keys(output)) {
    child[channel].setEncoding('utf8')
    child[channel].on('data', chunk => {
      output[channel] += chunk
      if (output[channel].length > 2_000_000) child.kill()
    })
  }
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const denied = output.stderr.match(/KIMI_BLOCKED_[A-Z_a-z]+/)?.[0]
  assert(!denied && code === 0, denied || 'Kimi CLI failed in the isolated profile')
  assert([key, priorSecret].every(value => !output.stdout.includes(value)) && !output.stdout.includes('cl-api-'))
  let events
  try { events = output.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)) }
  catch { throw new Error('Kimi returned malformed stream JSON') }
  assert(events.some(e => e.type === 'system.version' && e.version === '2.11.1'))
  assert(events.some(e => e.role === 'assistant' && e.content === marker), 'Kimi did not return the test receipt')
  assert.equal(seen.length, before + 1, 'Expected one request routed by CarteLink')
  assert.equal(seen[before].stream, stream)
  const after = await stat(config)
  assert((await readFile(config)).equals(expected) && prior.ino === after.ino && prior.mtimeMs === after.mtimeMs,
    'Kimi rewrote config.toml')
}

async function exercise() {
  const missing = await command(['preview', 'kimi'])
  assert(missing.revision && !existsSync(config) && !existsSync(backup))
  await command(['connect', 'kimi', missing.revision])
  assert(existsSync(config) && existsSync(backup))
  await command(['undo', 'kimi'])
  assert(!existsSync(config) && !existsSync(backup))
  await writeFile(config, original, { flag: 'wx' })
  const old = await command(['preview', 'kimi'])
  assert(old.revision && old.detail && (await readFile(config, 'utf8')) === original && !existsSync(backup))
  const edited = original + '# Нові правки\r\n'
  await writeFile(config, edited)
  await command(['connect', 'kimi', old.revision], { rejection: true })
  assert((await readFile(config, 'utf8')) === edited && !existsSync(backup))
  const preview = await command(['preview', 'kimi'])
  const connected = await command(['connect', 'kimi', preview.revision])
  assert(connected.snapshot.clients.some(c => c.id === 'kimi' && c.connected && c.backup && !c.error))
  const applied = await readFile(config)
  assert(applied.includes(priorSecret) && applied.includes('# selection') && applied.includes('openai_responses'))
  assert(applied.includes('http://127.0.0.1:' + port + '/v1'))
  await assertProtectedBackup(config)
  if (values.kimi !== undefined) {
    await prompt(true, applied)
    await prompt(false, applied)
  }
  const external = Buffer.concat([applied, Buffer.from('\r\n# External edit\r\n')])
  await writeFile(config, external)
  await command(['undo', 'kimi'], { rejection: true })
  assert((await readFile(config)).equals(external) && existsSync(backup))
  await writeFile(config, applied)
  await command(['undo', 'kimi'])
  assert((await readFile(config, 'utf8')) === edited && !existsSync(backup))
}

try {
  await prepare()
  await exercise()
} finally {
  try {
    if (started) {
      await command(['stop'])
      let state = (await command(['state'])).snapshot
      for (let i = 0; i < 80 && (state.running || state.stopping); i++) {
        await pause(100)
        state = (await command(['state'])).snapshot
      }
      assert(!state.running && !state.stopping, 'Local test gateway did not stop')
    }
  } finally {
    if (server.listening) await close(server)
    const actual = await realpath(session)
    assert(actual === session && path.dirname(actual) === root && /^test-[a-zA-Z0-9]{6}$/.test(path.basename(actual)))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  }
}
console.log('PASS Kimi Code adapter · original TOML restored · protected later edits' +
  (values.kimi !== undefined ? ' · real CLI 2.11.1 streaming and non-streaming Responses' : ''))
