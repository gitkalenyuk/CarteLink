// Development-only smoke test. Run with Node 22+ after configuring a throwaway
// profile in target/ or the OS temp directory against a local mock upstream.
// node blood/clients/test/cli-smoke.mjs --home <sandbox> --port 8317
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const locations = {
  codex: ['.codex/config.toml'],
  opencode: ['.config/opencode/opencode.jsonc', '.config/opencode/opencode.json'],
  claude: ['.claude/settings.json'],
  gemini: ['.gemini/.env'],
  qwen: ['.qwen/settings.json']
}

function inside(root, file) {
  const relative = path.relative(root, file)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function checkProfile(home, id, port) {
  assert(Object.hasOwn(locations, id), 'Unknown client ID')
  const config = locations[id].map(p => path.join(home, p)).find(existsSync)
  assert(config, id + ' is not configured in the sandbox')
  assert(inside(home, await realpath(config)), 'Config points outside the sandbox')
  const stat = await lstat(config)
  assert(stat.isFile() && stat.nlink === 1 && stat.size <= 2 * 1024 * 1024, 'Unsafe sandbox config')
  const text = await readFile(config, 'utf8')
  assert(text.includes('cartelink-main'), 'Sandbox must select the CarteLink alias')
  assert(text.includes('http://127.0.0.1:' + port), 'Sandbox must use the requested loopback gateway')
  assert(!existsSync(path.join(home, '.codex/auth.json')), 'Use a throwaway home without real credentials')
}

function command(id) {
  const installed = process.env.APPDATA && path.join(process.env.APPDATA, 'npm/node_modules')
  const local = path.join(target, 'clients-dev/npm-clients/node_modules')
  const modules = [installed, local].filter(Boolean)
  const special = process.env['CARTELINK_TEST_' + id.toUpperCase()]
  const moduleFiles = {
    codex: ['@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe', '@openai/codex/bin/codex.js'],
    opencode: ['@opencode/cli/bin/opencode.exe', '@opencode/cli-windows-' + process.arch + '/bin/opencode.exe',
      'opencode-ai/bin/opencode.exe', 'opencode-ai/node_modules/opencode-windows-' + process.arch + '/bin/opencode.exe'],
    claude: ['@anthropic-ai/claude-code-win32-x64/claude.exe', '@anthropic-ai/claude-code/bin/claude.exe'],
    gemini: ['@google/gemini-cli/bundle/gemini.js', '@google/gemini-cli/dist/index.js'],
    qwen: ['@qwen-code/qwen-code/cli-entry.js']
  }
  const candidates = [
    special, ...modules.flatMap(m => moduleFiles[id].map(name => path.join(m, name))),
    ...(process.env.PATH || '').split(path.delimiter).map(dir => path.join(dir, id + '.exe'))
  ]
  const file = candidates.find(name => name && path.isAbsolute(name) && existsSync(name))
  assert(file, 'Missing ' + id + ' executable. Set CARTELINK_TEST_' + id.toUpperCase() + ' to an .exe or .js path.')
  return file.endsWith('.js') ? [process.execPath, file] : [file]
}

export async function sandboxEnvironment(home) {
  const keep = ['PATH', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'OS']
  const env = Object.fromEntries(keep.filter(k => process.env[k]).map(k => [k, process.env[k]]))
  const dirs = {
    APPDATA: 'Roaming', LOCALAPPDATA: 'Local', XDG_CONFIG_HOME: '.config', XDG_CACHE_HOME: '.cache',
    XDG_DATA_HOME: '.data', XDG_STATE_HOME: '.state', TEMP: 'temp', TMP: 'temp', CODEX_HOME: '.codex',
    CLAUDE_CONFIG_DIR: '.claude', npm_config_cache: '.npm'
  }
  for (const [name, dir] of Object.entries(dirs)) {
    env[name] = path.join(home, dir)
    await mkdir(env[name], { recursive: true })
  }
  // No inherited keys, shell startup scripts, profile mappings or auto-updaters.
  // The trusted Gemini workspace is a newly created empty test directory.
  return Object.assign(env, {
    HOME: home, USERPROFILE: home, USERNAME: 'test', USER: 'test', HOMEDRIVE: path.parse(home).root.slice(0, 2),
    HOMEPATH: home.slice(2), CARTELINK_CLIENT_HOME: home, NO_COLOR: '1', CI: 'true',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost', NODE_USE_ENV_PROXY: '1',
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_AUTO_INSTALL: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_SHARE: '1',
    OPENCODE_DISABLE_EXTERNAL_SKILLS: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_CEILING_DIRECTORIES: home, DO_NOT_TRACK: '1', OTEL_SDK_DISABLED: 'true',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
    DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_INSTALLATION_CHECKS: '1',
    GEMINI_TELEMETRY_ENABLED: 'false', GEMINI_CLI_NO_RELAUNCH: 'true', GEMINI_CLI_DISABLE_AUTO_UPDATE: 'true',
    GEMINI_CLI_TRUST_WORKSPACE: 'true', QWEN_CODE_HOME: home, QWEN_CODE_NO_RELAUNCH: 'true',
    QWEN_CODE_DISABLE_AUTO_UPDATE: 'true', QWEN_CODE_TELEMETRY_ENABLED: 'false'
  })
}

// Use the very same binary for the version check and the private session.
// OpenCode 2 otherwise delegates to a server shared with other sessions.
export async function launchPrivate (id, args, env, cwd, timeout = 60000) {
  const cmd = command(id)
  const version = (await launch(id, cmd, ['--version'], env, cwd)).trim().split('\n')[0]
  const flags = [...args]
  if (id === 'opencode') {
    assert(flags[0] === 'run', 'Unexpected OpenCode command')
    const release = version.match(/^(?:opencode\s+)?v?(\d+)\./i)
    assert(release, 'Unexpected OpenCode version. Cannot ensure isolated execution.')
    if (Number(release[1]) >= 2) flags.splice(1, 0, '--standalone')
  }
  return { version, stdout: await launch(id, cmd, flags, env, cwd, timeout) }
}

function launch(id, cmd, args, env, cwd, timeout = 60000) {
  const [file, ...prefix] = cmd
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...prefix, ...args], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
      if (stdout.length > 4194304) child.kill()
    })
    // Don't forward CLI errors which might contain local authorization headers.
    child.stderr.resume()
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve(stdout) : reject(new Error(id + ' exited with ' + (code ?? 'timeout'))))
  })
}

function answer(id, stdout) {
  if (id === 'codex' || id === 'opencode') {
    const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    if (id === 'codex') return events.filter(e => e.type === 'item.completed' && e.item.type === 'agent_message').map(e => e.item.text).join('')
    return events.filter(e => e.type === 'text').map(e => e.part.text).join('')
  }
  const json = JSON.parse(stdout)
  if (id === 'gemini') return json.response
  if (id === 'qwen' && Array.isArray(json)) return json.findLast(e => e.type === 'result')?.result
  return json.result
}

export async function runClientSmoke({ home, port, clients = ['codex', 'opencode'], expect = 'CARTELINK_IS_OK', cpuInference = false, role = '' }) {
  assert(home && port, 'Specify --home <sandbox> and --port <loopback port>')
  assert(/^[1-9]\d{0,4}$/.test(String(port)) && +port <= 65535, 'Invalid port')
  assert(/^[A-Za-z0-9._ -]{1,128}$/.test(expect), 'Invalid test marker')
  const root = await realpath(home)
  assert(inside(await realpath(target), root) || inside(await realpath(os.tmpdir()), root), 'Test home must be under target/ or the system temp directory')
  for (const id of clients) await checkProfile(root, id, port)
  const env = await sandboxEnvironment(root)
  const prompt = 'Respond with only ' + expect + '. Do not call tools.'
  const args = {
    codex: ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json', prompt],
    opencode: ['run', '--format', 'json', prompt],
    claude: ['-p', prompt, '--output-format', 'json', '--no-session-persistence', '--tools', ''],
    gemini: ['-p', prompt, '--output-format', 'json'],
    qwen: ['-p', prompt, '--output-format', 'json']
  }
  if (role) {
    assert(!cpuInference && (role === 'fast' || role === 'max'))
    const alias = 'cartelink-' + role
    args.codex.splice(1, 0, '--model', alias)
    args.opencode.splice(1, 0, '--model', 'cartelink/' + alias)
    args.claude.push('--model', role === 'fast' ? 'haiku' : 'opus')
  }
  const results = []
  for (const id of clients) {
    const work = await mkdtemp(path.join(root, 'work-'))
    const { version, stdout } = await launchPrivate(id, args[id], env, work, cpuInference ? 200000 : 60000)
    let actual
    try { actual = answer(id, stdout) } catch { throw new Error(id + ' produced invalid JSON') }
    const numeric = cpuInference && /^\d{1,6}$/.test(actual?.trim() ?? '')
    const stats = cpuInference ? ' size=' + (actual?.length ?? -1) + ' includesExpected=' + Boolean(actual?.includes(expect)) : ''
    assert(actual?.trim() === expect, id + ' returned a different answer' + (numeric ? ' (' + actual.trim() + ')' : stats))
    results.push({ id, version, ok: true })
  }
  return results
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    home: { type: 'string' }, port: { type: 'string' }, expect: { type: 'string' },
    clients: { type: 'string', default: 'codex,opencode' }
  } })
  const results = await runClientSmoke({ ...values, clients: values.clients.split(',') })
  console.log(JSON.stringify(results))
}
