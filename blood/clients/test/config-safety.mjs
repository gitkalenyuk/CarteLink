// Genuine Codex CLI + OpenCode, isolated Unicode profiles and two synthetic
// accounts. A third loopback server must see no requests, including titles.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { assertProtectedBackup } from './backup-vault.mjs'
import { close, listen, responsesFixture, sandboxCommand } from './client-fixture.mjs'
import { runClientSmoke, sandboxEnvironment } from './cli-smoke.mjs'

const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const { values } = parseArgs({ options: {
  cli: { type: 'string', default: path.join(target, 'blood/Release/CarteLink-CLI.exe') }
} })
const app = await realpath(values.cli)
const scratch = path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(scratch, 'config-safety-'))
const home = path.join(session, 'Тест 🌲')
const exe = path.join(session, 'CarteLink-CLI.exe')
await copyFile(app, exe)
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(session, 'server')
await mkdir(env.CARTELINK_HOME)
// Exercise the normal fallback and keep profile discovery isolated.
delete env.XDG_CONFIG_HOME
const marker = 'CARTELINK_CONFIGURATION_OK'
const model = 'fixture-model'
const secrets = [0, 1, 2].map(() => 'fixture-' + randomBytes(24).toString('hex'))
const { server, seen } = responsesFixture(secrets.slice(0, 2), model, marker)
const command = sandboxCommand({ exe, env, session, secrets })
const config = {
  codex: path.join(home, '.codex/config.toml'),
  opencode: path.join(home, '.config/opencode/opencode.jsonc')
}
const ids = Object.keys(config)
const profile = path.join(home, '.codex/work.config.toml')
const lower = path.join(home, '.config/opencode/opencode.json')
const backup = id => config[id] + '.cartelink.v2.bak'
const read = file => readFile(file, 'utf8')
const status = (reply, id) => reply.snapshot.clients.find(c => c.id === id)
const schema = 'https://opencode.ai/config.json'
let foreignRequests = 0
const foreign = http.createServer((request, response) => {
  foreignRequests++
  request.resume()
  response.writeHead(401)
  response.end()
})

async function deniedPreview(id, file, text, hint) {
  await writeFile(file, text)
  const reply = await command(['preview', id], { rejection: true })
  assert(reply.message.includes(hint), 'Missing hint about ' + hint)
  assert(await read(file) === text && !existsSync(backup(id)), 'A rejected preview changed files')
}

async function link(id, port, account) {
  const args = account ? [account.id] : []
  const review = await command(['preview', id, ...args])
  assert(review.detail.includes('127.0.0.1:' + port) && review.revision)
  if (account) assert(review.detail.includes(account.name))
  const connected = status(await command(['connect', id, review.revision, ...args]), id)
  assert(connected.connected && connected.backup && !connected.stale_route)
  assert(connected.account_id === (account?.id ?? ''))
  const journal = await assertProtectedBackup(config[id])
  assert(!journal.includes(secrets[2]))
}

async function checkPostConnect(id) {
  const active = await read(config[id])
  const journal = await read(backup(id))
  const edited = active + (id === 'codex' ? '\r\n# Нова зміна\r\n' : '\r\n// Нова зміна\r\n')
  await writeFile(config[id], edited)
  const changed = status(await command(['state']), id)
  assert(!changed.connected && changed.backup && changed.error.includes('після підключення'))
  for (const action of ['preview', 'undo']) {
    const reply = await command([action, id], { rejection: true })
    assert(reply.message.includes('після підключення'))
    assert(await read(config[id]) === edited && await read(backup(id)) === journal)
  }
  // Simulate the editor reverting only its own test change.
  await writeFile(config[id], active)
}

async function smoke(id, port, account) {
  const previous = seen.length
  const [result] = await runClientSmoke({ home, port, clients: [id], expect: marker })
  const received = seen.slice(previous)
  assert(received.length && received.every(item => item.account === account), 'Unexpected account in ' + id)
  assert(foreignRequests === 0, 'Unrelated provider received a request')
  console.log(JSON.stringify({ ...result, requests: received.length, account: account + 1 }))
}

async function stop() {
  const until = Date.now() + 15000
  let state = (await command(['stop'])).snapshot
  while (state.stopping && Date.now() < until) {
    await pause(100)
    state = (await command(['state'])).snapshot
  }
  assert(!state.running && !state.stopping, 'The previous test gateway did not stop')
}

let started = false
let passed = false
try {
  const upstream = 'http://127.0.0.1:' + await listen(server) + '/v1'
  const other = 'http://127.0.0.1:' + await listen(foreign) + '/v1'
  const reservations = [http.createServer(), http.createServer()]
  const [port, newPort] = await Promise.all(reservations.map(listen))
  await Promise.all(reservations.map(close))
  await command(['port', String(port)])
  for (const [i, name] of ['Shared fixture', 'Pinned fixture'].entries()) {
    await command(['add-key', name, upstream, model, 'custom'], { input: secrets[i] + '\n' })
  }
  const [shared, pinned] = (await command(['state'])).snapshot.accounts
  await command(['policy', 'manual'])
  await command(['choose', shared.id])
  await command(['grant-create', pinned.id])
  await command(['scope', pinned.id, 'private'])
  started = true
  await command(['start'])
  await command(['verify'])

  const provider = 'name = "Інший"\r\nbase_url = "' + other + '"\r\nwire_api = "responses"\r\n' +
    'experimental_bearer_token = "' + secrets[2] + '"\r\n'
  const alternate = JSON.stringify({ npm: '@ai-sdk/openai', name: 'Інший',
    options: { apiKey: secrets[2], baseURL: other }, models: { demo: { name: 'Test' } } })
  const workProfile = 'model_provider = "third.party"\r\nmodel = "demo"\r\n'
  const global = JSON.stringify({ $schema: schema, disabled_providers: ['unused'] })
  const original = {
    codex: '\uFEFF# Розробка 🌲\r\n"model" = "demo" # модель\r\nmodel_provider = "third.party"\r\n' +
      '[model_providers."third.party"]\r\n' + provider + '[profiles.work]\r\n' + workProfile,
    opencode: '/* Розробка 🌲 */\r\n{\r\n  "model": "other/demo", // модель\r\n' +
      '  "disabled_providers": [], "agent":{"plan":{"model":"other/demo"}},\r\n' +
      '  "prov\\u0069der": { /* записи */ "other": ' + alternate + ', },\r\n}\r\n'
  }
  await mkdir(path.dirname(lower), { recursive: true })
  await writeFile(profile, workProfile, { flag: 'wx' })
  await deniedPreview('codex', config.codex, 'profile = "work"\n', 'profile')
  await deniedPreview('codex', config.codex, '[model_providers."cartelink"]\r\n' + provider, 'model_providers.cartelink')
  await deniedPreview('opencode', config.opencode, '{"provider":{"carte\\u006cink":' + alternate + '}}', 'provider.cartelink')
  await deniedPreview('opencode', config.opencode, '{"agent":{"title":{"model":"other/demo"}}}', 'title.model')
  await deniedPreview('opencode', config.opencode, '{"agent":{"build":{"model":"other/demo"}}}', '.model')
  await writeFile(config.opencode, original.opencode)
  const authConflict = JSON.stringify({ $schema: schema,
    provider: { cartelink: { options: { headers: { Authorization: 'Bearer ' + secrets[2] } } } } })
  await deniedPreview('opencode', lower, authConflict, 'provider.cartelink')
  // V2 enforces a lower layer's deny even if the top file contains an
  // empty disabled_providers list that would clear it on OpenCode 1.x.
  await deniedPreview('opencode', lower, JSON.stringify({ disabled_providers: ['cartelink'] }), 'disabled_providers')
  await writeFile(lower, global)
  await writeFile(config.codex, original.codex)
  for (const id of ids) {
    const review = await command(['preview', id])
    const file = id === 'codex' ? config[id] : lower
    const before = await read(file)
    await writeFile(file, before + '\r\n')
    await command(['connect', id, review.revision], { rejection: true })
    assert(await read(file) === before + '\r\n' && !existsSync(backup(id)))
    await writeFile(file, before)
    await link(id, port)
    await checkPostConnect(id)
    await smoke(id, port, 0)
  }
  assert(await read(lower) === global && await read(profile) === workProfile)
  await writeFile(lower, authConflict)
  const denied = status(await command(['state']), 'opencode')
  assert(!denied.connected && denied.error.includes('provider.cartelink'))
  await writeFile(lower, global)

  await stop()
  await command(['port', String(newPort)])
  const moved = await command(['state'])
  for (const id of ids) assert(status(moved, id).stale_route && !status(moved, id).connected)
  await command(['start'])
  await command(['verify'])
  await link('codex', newPort, pinned)
  await link('opencode', newPort)
  await stop()
  await command(['rotate-key', 'confirm'])
  const rotated = await command(['state'])
  assert(status(rotated, 'codex').connected && status(rotated, 'codex').account_id === pinned.id)
  assert(status(rotated, 'opencode').stale_route && !status(rotated, 'opencode').connected)
  await command(['start'])
  await command(['verify'])
  await link('opencode', newPort, pinned)
  for (const id of ids) {
    const text = await read(config[id])
    assert(text.includes(id === 'codex' ? provider : alternate), 'Foreign provider lost in ' + id)
    assert(text.includes('Розробка 🌲') && text.includes('модель') && !text.includes('127.0.0.1:' + port + '/'))
    await smoke(id, newPort, 1)
    await command(['undo', id])
    assert(await read(config[id]) === original[id] && !existsSync(backup(id)))
  }
  assert(await read(lower) === global && await read(profile) === workProfile && !foreignRequests)
  console.log(JSON.stringify({ rejectedConflicts: 7, stalePreview: 2, protectedPostConnectEdits: 2,
    portChanged: true, sharedKeyRotated: true, foreignRequests, restored: 2 }))
  passed = true
} finally {
  try {
    if (started) await stop()
  } finally { await Promise.all([close(server), close(foreign)]) }
  if (passed) {
    const actual = await realpath(session)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('config-safety-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  } else console.error('Retained isolated test directory:', session)
}
