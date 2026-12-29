// The support report is the only CLI output intended for public issues.
// No real credential, client installation or inference is used here.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { sandboxEnvironment } from '../clients/test/cli-smoke.mjs'
import { close, listen, sandboxCommand } from '../clients/test/client-fixture.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../target')
const mac = process.platform === 'darwin'
if (mac) await import('../macos/isolated.mjs')
const exe = await realpath(values.cli ?? path.join(target, 'blood/Release/CarteLink-CLI.exe'))
const scratch = mac ? process.env.RUNNER_TEMP : path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(await realpath(scratch), 'doctor-'))
const marker = 'private-' + randomBytes(9).toString('hex')
const secrets = ['sample-one-', 'sample-two-'].map(prefix => prefix + randomBytes(24).toString('hex'))
const home = path.join(session, marker, 'Мій дім')
const profile = path.join(session, marker, 'Локальний профіль')
const file = path.join(profile, 'profile.dat')
const bin = path.join(home, '.local', 'bin')
const run = promisify(execFile)
const clients = ['codex', 'opencode', 'claude', 'gemini', 'qwen', 'copilot', 'kimi']
const states = ['unknown', 'available', 'missing', 'linked', 'pinned', 'pool', 'absent', 'blocked', 'conflict', 'changed']
const counts = ['accounts', 'disabled', 'paused', 'limited', 'personal', 'ready', 'codex_profiles', 'pools',
  'detected', 'connected', 'conflicts', 'backups', 'blocked']
const schema = [...counts, ...clients, 'shared_ready', 'profile', 'server', 'version', 'platform', 'policy'].sort()
let reports = 0
let requests = 0
const upstream = http.createServer((_, res) => { ++requests; res.writeHead(500).end() })
const reservation = http.createServer()
let started = false
let command
try {
  const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: profile, CARTELINK_CLIENT_HOME: home, PATH: bin }
  if (mac) {
    for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH']) delete env[key]
    Object.assign(env, { LANG: 'en_US.UTF-8', TMPDIR: env.TEMP + '/', SHELL: '/bin/sh' })
  }
  await mkdir(bin, { recursive: true, mode: 0o700 })
  for (const id of clients.slice(0, 2)) {
    await writeFile(path.join(bin, id + (mac ? '' : '.exe')), 'detection fixture only', { flag: 'wx', mode: 0o700 })
  }
  command = sandboxCommand({ exe, env, session, secrets })
  const options = { cwd: session, env, windowsHide: true, timeout: 30000 }
  const doctor = async expected => {
    const old = existsSync(file) && await readFile(file)
    const { stdout, stderr } = await run(exe, ['doctor'], options)
    assert.equal(stderr, '')
    for (const value of [...secrets, marker, session, home, 'cl-', '127.0.0.1']) assert(!stdout.includes(value))
    const result = JSON.parse(stdout)
    assert.deepEqual(Object.keys(result).sort(), schema, 'Undocumented field in public diagnostic report')
    assert.match(result.version, /^\d+\.\d+\.\d+(?:-alpha\.\d+)?$/)
    assert.equal(result.platform, mac ? (process.arch === 'x64' ? 'macOS · Intel' : 'macOS · Apple Silicon') : 'Windows x64')
    assert(['ok', 'missing', 'busy', 'unreadable'].includes(result.profile))
    assert(['unknown', 'off', 'ok', 'unreachable', 'starting', 'stopping'].includes(result.server))
    assert(['unknown', 'drain', 'manual', 'round-robin'].includes(result.policy))
    assert.equal(typeof result.shared_ready, 'boolean')
    for (const id of clients) assert(states.includes(result[id]))
    for (const key of counts) assert(Number.isSafeInteger(result[key]) && result[key] >= 0)
    for (const [k, v] of Object.entries(expected)) assert.equal(result[k], v, 'Unexpected ' + k + ' in report ' + (reports + 1))
    if (old) assert(old.equals(await readFile(file)), 'Inspection modified the encrypted profile')
    else assert(!existsSync(file), 'Inspection created an empty profile')
    assert.equal(requests, 0)
    ++reports
  }
  await doctor({ profile: 'missing', server: 'unknown', accounts: 0 })
  const port = await listen(reservation)
  await close(reservation)
  const base = 'http://127.0.0.1:' + await listen(upstream) + '/v1'
  await command(['port', String(port)])
  await doctor({ profile: 'ok', server: 'off', codex: 'available', opencode: 'available', connected: 0 })
  for (const [i, token] of secrets.entries()) {
    await command(['add-key', marker + i, base, marker + '-model', 'custom'], { input: token })
  }
  const [a, b] = (await command(['state'])).snapshot.accounts
  await command(['policy', 'round-robin'])
  await command(['grant-create', b.id])
  await command(['scope', b.id, 'private'])
  await doctor({ accounts: 2, ready: 2, personal: 1, shared_ready: true, policy: 'round-robin' })
  started = true
  await command(['start'])
  const first = await command(['preview', 'codex'])
  await command(['connect', 'codex', first.revision])
  const second = await command(['preview', 'opencode', b.id])
  await command(['connect', 'opencode', second.revision, b.id])
  await doctor({ server: 'ok', codex: 'linked', opencode: 'pinned', backups: 2, connected: 2, conflicts: 0 })
  await command(['toggle', a.id])
  await doctor({ server: 'ok', codex: 'blocked', opencode: 'pinned', ready: 1, disabled: 1, blocked: 1, shared_ready: false })
  await command(['toggle', a.id])
  await command(['grant-revoke', b.id])
  await doctor({ codex: 'linked', opencode: 'changed', conflicts: 1, connected: 1 })
  const config = path.join(env.CODEX_HOME, 'config.toml')
  const baseline = await readFile(config)
  const edited = Buffer.concat([baseline, Buffer.from('\n# ' + marker + '\n')])
  await writeFile(config, edited)
  await doctor({ codex: 'conflict', opencode: 'changed', conflicts: 2, connected: 0 })
  assert(edited.equals(await readFile(config)), 'Inspection modified the client configuration')
  await writeFile(config, baseline)
  await command(['undo', 'codex'])
  await command(['undo', 'opencode'])
  await doctor({ connected: 0, backups: 0, conflicts: 0, codex: 'available', opencode: 'available' })
  const fresh = await command(['pool-new', marker + ' Queue', 'drain', a.id])
  const group = fresh.snapshot.pools[0]
  assert.equal(fresh.revision, group.id)
  const review = await command(['preview', 'opencode', group.id])
  await command(['connect', 'opencode', review.revision, group.id])
  await doctor({ pools: 1, connected: 1, opencode: 'pool', backups: 1, conflicts: 0 })
  const paused = await command(['pool-pause', group.id, group.revision, 'on'])
  await doctor({ pools: 1, connected: 0, opencode: 'blocked', blocked: 1, conflicts: 0 })
  const resumed = await command(['pool-pause', group.id, paused.snapshot.pools[0].revision, 'off'])
  await doctor({ pools: 1, connected: 1, opencode: 'pool', blocked: 0 })
  await command(['pool-remove', group.id, resumed.snapshot.pools[0].revision])
  await doctor({ pools: 0, connected: 0, opencode: 'changed', conflicts: 1 })
  await command(['undo', 'opencode'])
  await assert.rejects(run(exe, ['doctor', marker], options), error => error.code !== 0 && !error.stdout && !error.stderr)
  await command(['stop'])
  for (let i = 0; i < 80; ++i) {
    const { snapshot } = await command(['state'])
    if (!snapshot.stopping && !snapshot.running) { started = false; break }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert(!started)
  await doctor({ server: 'off', profile: 'ok' })
  // This is the disposable fixture, never a personal profile.
  await writeFile(file, Buffer.from('unreadable:' + marker))
  await doctor({ profile: 'unreadable', server: 'unknown', accounts: 0, connected: 0 })
  console.log(JSON.stringify({ diagnosticReports: reports, providerRequests: requests, privateData: false, writes: false }))
} finally {
  if (started) await command(['stop']).catch(() => {})
  if (reservation.listening) await close(reservation)
  if (upstream.listening) await close(upstream)
  await rm(session, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
