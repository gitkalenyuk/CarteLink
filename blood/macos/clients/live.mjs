// Native Intel or Apple Silicon clients, the signed app's CLI and a local provider.
// No account, interactive setup, open window or login is needed.
import '../isolated.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { priorSecret } from '../../clients/test/backup-vault.mjs'
import { launchPrivate, sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'
import { close, listen, responsesFixture, sandboxCommand, seed } from '../../clients/test/client-fixture.mjs'
import { installClients } from './tools.mjs'
import { checkClientQueue } from '../../clients/test/queues/client.mjs'

const { values } = parseArgs({ options: {
  cli: { type: 'string' }, rotation: { type: 'boolean', default: false }
} })
assert(path.isAbsolute(values.cli ?? ''), 'Pass --cli /absolute/path/to/CarteLink')
const exe = await realpath(values.cli)
assert(exe.endsWith('/CarteLink.app/Contents/MacOS/CarteLink') && (await lstat(exe)).isFile())
const root = await realpath(process.env.RUNNER_TEMP)
process.umask(0o077)
const session = await mkdtemp(path.join(root, 'clm-'))
const home = path.join(session, 'home')
const marker = 'CARTE_MAC_' + randomBytes(8).toString('hex')
const model = 'fixture-model'
const secrets = Array.from({ length: values.rotation ? 3 : 1 }, () => 'fixture-' + randomBytes(24).toString('hex'))
const { server, seen, limit } = responsesFixture(secrets, model, marker)
const ids = ['codex', 'opencode']
const configs = new Map()
const redactions = [...secrets, priorSecret]
const linked = new Set()
let started = false
let command
let env
let tools
let port

async function privateFile(file, mode) {
  const stat = await lstat(file)
  assert(file.startsWith(session + path.sep) && await realpath(file) === file)
  assert(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid())
  assert.equal(stat.mode & 0o7777, mode, 'Unexpected mode on ' + path.basename(file))
}

async function prepare() {
  tools = await installClients(session)
  const bin = path.join(session, 'bin')
  for (const id of ids) {
    assert.equal(tools[id].arch, process.arch, 'Client does not match the native Mac runner')
    await privateFile(tools[id].file, 0o700)
    // launchPrivate uses this absolute path for both --version and the run.
    // These are process-local test selectors, never persisted or inherited.
    process.env['CARTELINK_TEST_' + id.toUpperCase()] = tools[id].file
  }
  const runtime = path.join(session, 'run')
  const profile = path.join(session, 'profile')
  for (const folder of [home, runtime, profile]) await mkdir(folder, { mode: 0o700 })
  // Build a fresh environment. In particular do not inherit signing secrets,
  // OPENAI_API_KEY, OPENCODE_CONFIG_CONTENT, OPENCODE_SERVER_URL or PATH.
  env = await sandboxEnvironment(home)
  for (const name of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME']) delete env[name]
  Object.assign(env, {
    PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin', SHELL: '/bin/sh', TMPDIR: env.TEMP + '/',
    LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', XDG_RUNTIME_DIR: runtime, TERM: 'dumb',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_ASKPASS: '/usr/bin/false', CODEX_DISABLE_TELEMETRY: '1',
    http_proxy: env.HTTP_PROXY, https_proxy: env.HTTPS_PROXY, no_proxy: env.NO_PROXY
  })
  assert.equal(env.CODEX_HOME, path.join(home, '.codex'))
  assert.equal(env.XDG_CONFIG_HOME, path.join(home, '.config'))
  assert.equal(env.OPENCODE_TEST_HOME, home)
  const appEnv = { ...env, CARTELINK_HOME: profile, CARTELINK_CLIENT_HOME: home }
  delete env.CARTELINK_CLIENT_HOME
  command = sandboxCommand({ exe, env: appEnv, session, secrets: redactions })
  const initial = (await command(['state'])).snapshot
  assert.equal(initial.accounts.length, 0, 'Expected a fresh protected profile')
  for (const id of ids) {
    const [[relative, text]] = Object.entries(seed[id])
    const file = path.join(home, relative)
    const detected = initial.clients.find(item => item.id === id)
    assert(detected?.found && detected.path.startsWith(home + path.sep), 'Undetected CLI ' + id)
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const original = Buffer.from(id === 'opencode' ? '// ' + priorSecret + '\r\n' + text : text)
    await writeFile(file, original, { flag: 'wx', mode: 0o600 })
    await privateFile(file, 0o600)
    configs.set(id, { file, original, journal: file + '.cartelink.v2.bak' })
  }
  const upstream = 'http://127.0.0.1:' + await listen(server) + '/v1'
  const reservation = createServer()
  port = await listen(reservation)
  await close(reservation)
  await command(['port', String(port)])
  for (const [i, key] of secrets.entries()) {
    await command(['add-key', 'Local fixture ' + (i + 1), upstream, model, 'custom'], { input: key + '\n' })
  }
  started = true
  await command(['start'])
  await command(['verify'])
}

async function connect(id, account = '') {
  const config = configs.get(id)
  const { file, journal, original } = config
  const args = account ? [account] : []
  if (!linked.has(id)) {
    const before = await command(['preview', id])
    assert(before.revision && before.detail.includes(file) && before.detail.includes('0600'))
    assert((await readFile(file)).equals(original) && !existsSync(journal))
    // An external editor must invalidate confirmation even inside the CI home.
    const changed = Buffer.concat([original, Buffer.from('\n')])
    await writeFile(file, changed)
    await command(['connect', id, before.revision], { rejection: true })
    assert((await readFile(file)).equals(changed) && !existsSync(journal))
    await writeFile(file, original)
  }
  const review = await command(['preview', id, ...args])
  assert(review.revision && review.detail.includes(file))
  const result = await command(['connect', id, review.revision, ...args])
  linked.add(id)
  const item = result.snapshot.clients.find(client => client.id === id)
  const pooled = account.startsWith('pool-')
  assert(item?.connected && item.backup && item.path === file && !item.stale_route)
  assert.equal(item.pool_id, pooled ? account : '')
  assert.equal(item.account_id, pooled ? '' : account)
  await privateFile(file, 0o600)
  await privateFile(journal, 0o600)
  const text = await readFile(file, 'utf8')
  assert(text.includes('http://127.0.0.1:' + port) && text.includes('cartelink-main'))
  assert(secrets.every(secret => !text.includes(secret)), 'Provider key in client settings')
  const key = text.match(account ? /cl-api-[0-9a-f]{64}/ : /cl-[0-9a-f]{64}/)?.[0]
  assert(key, 'Missing the expected local credential')
  assert(!JSON.stringify([review, result]).includes(key), 'Local credential appeared in CLI output')
  if (!redactions.includes(key)) redactions.push(key)
  const sealed = await readFile(journal, 'utf8')
  assert(sealed.startsWith('CarteLink macOS Vault v1\n'))
  assert(redactions.every(secret => !sealed.includes(secret)), 'Plaintext journal')
  config.applied = Buffer.from(text)
}

async function restore(id) {
  const { file, journal, original, applied } = configs.get(id)
  if (applied) assert((await readFile(file)).equals(applied), 'Client changed its settings unexpectedly')
  await command(['undo', id])
  linked.delete(id)
  await privateFile(file, 0o600)
  assert((await readFile(file)).equals(original), 'Undo must restore the exact original bytes for ' + id)
  assert(!existsSync(journal), 'Stale journal after Undo')
}

async function prompt(id, count = 0) {
  const config = configs.get(id)
  await privateFile(tools[id].file, 0o700)
  await privateFile(config.file, 0o600)
  assert((await readFile(config.file)).equals(config.applied))
  assert(!existsSync(path.join(env.CODEX_HOME, 'auth.json')), 'Unexpected Codex login')
  const cwd = await mkdtemp(path.join(home, 'work-'))
  const input = 'Return the local test receipt. Do not call tools.'
  const args = id === 'codex'
    ? ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json', input]
    : ['run', '--format', 'json', input]
  const before = seen.length
  // launchPrivate inserts --standalone after "run" for the pinned OpenCode 2.
  const { version, stdout } = await launchPrivate(id, args, env, cwd, 90000)
  assert(version.match(/\bv?(\d+\.\d+\.\d+)\b/i)?.[1] === tools[id].version, 'Unexpected client version')
  assert(redactions.every(secret => !stdout.includes(secret)), 'Client echoed an authorization value')
  let answer
  try {
    const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    answer = id === 'codex'
      ? events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message').map(e => e.item.text).join('')
      : events.filter(e => e.type === 'text').map(e => e.part.text).join('')
  } catch { throw new Error(id + ' produced malformed output') }
  assert(answer.trim() === marker, id + ' did not receive the fixture response')
  const calls = seen.slice(before)
  assert(calls.length && (!count || calls.length === count), 'Unexpected number of requests from ' + id)
  if (id === 'codex') assert(calls.every(call => call.stream), 'Expected streamed Responses')
  return calls
}

async function rotate() {
  const { accounts } = (await command(['state'])).snapshot
  assert(accounts.length === 3 && accounts.every(item => item.id))
  const one = async () => (await prompt('codex', 1))[0].account
  await command(['policy', 'round-robin'])
  const cycle = []
  for (let i = 0; i < 4; i++) cycle.push(await one())
  assert(new Set(cycle.slice(0, 3)).size === 3 && cycle[3] === cycle[0])
  await command(['policy', 'manual'])
  await command(['choose', accounts[2].id])
  assert.equal(await one(), 2)
  assert((await prompt('opencode')).every(call => call.account === 2))
  await command(['policy', 'drain'])
  await command(['choose', accounts[0].id])
  assert.equal(await one(), 0)
  assert.equal(await one(), 0)
  limit(0)
  const [failed, retry] = await prompt('codex', 2)
  assert(failed.account === 0 && failed.limited && retry.account !== 0 && !retry.limited)
  assert(failed.prompt === retry.prompt, 'Retry changed the logical prompt')
  assert.equal(await one(), retry.account, 'Drain must stay with the next account')
  for (const id of ids) {
    await checkClientQueue({ id, command, connect: pool => connect(id, pool), send: () => prompt(id) })
  }
  // The original JSONC must survive repeated changes of scope.
  await command(['policy', 'manual'])
  await command(['choose', accounts[2].id])
  await command(['grant-create', accounts[1].id])
  await command(['scope', accounts[1].id, 'private'])
  await connect('opencode', accounts[1].id)
  assert((await prompt('opencode')).every(call => call.account === 1))
  assert.equal(await one(), 2)
  console.log(JSON.stringify({ cycle: cycle.map(i => i + 1), drainAfter429: retry.account + 1, shared: 3, privateOpenCode: 2 }))
}

async function finish() {
  const failures = []
  for (const id of [...linked].reverse()) {
    try { await restore(id) } catch (error) { failures.push(error) }
  }
  if (started) {
    try {
      let state = (await command(['stop'])).snapshot
      const deadline = Date.now() + 15000
      while ((state.running || state.stopping) && Date.now() < deadline) {
        await pause(100)
        state = (await command(['state'])).snapshot
      }
      assert(!state.running && !state.stopping, 'Gateway failed to stop')
    } catch (error) { failures.push(error) }
  }
  if (server.listening) await close(server)
  const actual = await realpath(session)
  assert(actual === session && path.dirname(actual) === root && /^clm-[a-zA-Z0-9]{6}$/.test(path.basename(actual)))
  await rm(actual, { recursive: true, force: false, maxRetries: 5 })
  if (failures.length) throw new AggregateError(failures, 'macOS restoration or gateway shutdown failed')
}

try {
  await prepare()
  for (const id of ids) {
    await connect(id)
    const calls = await prompt(id)
    assert(calls.every(call => !call.limited))
    const { version, arch, variant } = tools[id]
    console.log(JSON.stringify({ id, version, arch, variant, requests: calls.length, local: true }))
  }
  if (values.rotation) await rotate()
} finally {
  await finish()
}
console.log('PASS macOS real CLI round trip · ' + process.arch + ' · restored TOML and JSONC byte for byte · stopped and cleaned up')
