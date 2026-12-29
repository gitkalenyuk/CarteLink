// Real Windows CLI clients, synthetic upstream accounts and a loopback-only
// CarteLink profile. Neither the system clipboard nor user logins are used.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { assertProtectedBackup } from './backup-vault.mjs'
import { close, listen, responsesFixture, sandboxCommand, seed } from './client-fixture.mjs'
import { runClientSmoke, sandboxEnvironment } from './cli-smoke.mjs'

const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const { values } = parseArgs({ options: {
  cli: { type: 'string', default: path.join(target, 'blood/Release/CarteLink-CLI.exe') },
  clients: { type: 'string', default: 'codex,opencode,claude,gemini,qwen' }
} })
const ids = values.clients.split(',')
assert(ids.every(id => Object.hasOwn(seed, id)) && new Set(ids).size === ids.length, 'Invalid client selection')
const app = await realpath(values.cli)
const scratch = path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(scratch, 'scoped-'))
const home = path.join(session, 'home')
const exe = path.join(session, 'CarteLink-CLI.exe')
await copyFile(app, exe)
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(session, 'server')
await mkdir(env.CARTELINK_HOME)
const marker = 'CARTELINK_SCOPED_OK'
const model = 'fixture-model'
const secrets = [0, 1].map(() => 'fixture-' + randomBytes(24).toString('hex'))
const { server, seen, limit } = responsesFixture(secrets, model, marker)
const command = sandboxCommand({ exe, env, session, secrets })
const original = new Map()

async function checkStatus(targetId, connected, stale) {
  const { snapshot } = await command(['state'])
  assert(snapshot.accounts[0].active, 'Scoped traffic changed the shared selection')
  assert(snapshot.accounts[1].private_only, 'The scoped account became available in the shared queue')
  for (const id of ids) {
    const info = snapshot.clients.find(client => client.id === id)
    assert(info && info.connected === connected && info.stale_route === stale, 'Unexpected route state for ' + id)
    assert(info.account_id === targetId && info.backup, 'Unexpected scoped identity for ' + id)
    assert(Boolean(info.error) === !connected, 'Unexpected route warning for ' + id)
  }
}

async function scopedKey(config) {
  const checked = await realpath(config)
  const relative = path.relative(await realpath(home), checked)
  const stat = await lstat(config)
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative) && stat.isFile() && stat.nlink === 1)
  const text = await readFile(checked, 'utf8')
  const key = text.match(/cl-api-[0-9a-f]{64}/)?.[0]
  assert(key, 'The isolated client did not receive an account-specific key')
  assert(secrets.every(secret => !text.includes(secret)), 'An upstream key was written into a client config')
  return key
}

async function probe(port, key, expected) {
  const before = seen.length
  const body = JSON.stringify({ model: 'cartelink-main', input: 'local routing probe', stream: false })
  const code = await new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1', port, path: '/v1/responses', method: 'POST', agent: false, timeout: 10000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: 'Bearer ' + key }
    }, response => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    })
    request.once('timeout', () => request.destroy(new Error('Local probe timed out')))
    request.once('error', reject)
    request.end(body)
  })
  if (expected === 'ok') {
    assert(code === 200 && seen.length === before + 1 && seen[before].account === 1, 'Scoped key routed incorrectly')
  } else if (expected === 'limited') {
    assert(code === 429 && seen.length === before + 1 && seen[before].account === 1 && seen[before].limited,
      'A rate-limited scoped request was not confined to its own account')
  } else {
    assert([401, 403, 429, 503].includes(code) && seen.length === before, 'Inactive key reached an upstream account')
  }
}

let started = false
let passed = false
try {
  const upstreamPort = await listen(server)
  const reservation = http.createServer()
  const port = await listen(reservation)
  await close(reservation)
  const base = 'http://127.0.0.1:' + upstreamPort + '/v1'
  await command(['port', String(port)])
  for (const [i, name] of ['Shared fixture', 'Scoped fixture'].entries()) {
    await command(['add-key', name, base, model, 'custom'], { input: secrets[i] + '\n' })
  }
  const [shared, pinned] = (await command(['state'])).snapshot.accounts
  assert(shared?.id && pinned?.id && shared.id !== pinned.id)
  await command(['policy', 'manual'])
  await command(['choose', shared.id])
  await command(['grant-create', pinned.id])
  await command(['scope', pinned.id, 'private'])
  await command(['choose', pinned.id], { rejection: true })
  started = true
  await command(['start'])
  await command(['verify'])
  let grant = ''
  for (const id of ids) {
    const files = Object.entries(seed[id]).map(([relative, text]) => ({ name: path.join(home, relative), text }))
    original.set(id, files)
    for (const file of files) {
      await mkdir(path.dirname(file.name), { recursive: true })
      await writeFile(file.name, file.text, { flag: 'wx' })
    }
    const common = await command(['preview', id])
    const review = await command(['preview', id, pinned.id])
    assert(review.revision && review.revision !== common.revision && review.detail.includes(pinned.name))
    await command(['connect', id, review.revision], { rejection: true })
    await command(['connect', id, common.revision, pinned.id], { rejection: true })
    for (const file of files) {
      assert(await readFile(file.name, 'utf8') === file.text && !existsSync(file.name + '.cartelink.v2.bak'))
    }
    const linked = await command(['connect', id, review.revision, pinned.id])
    const info = linked.snapshot.clients.find(client => client.id === id)
    assert(info.connected && info.account_id === pinned.id && !info.stale_route)
    const key = await scopedKey(files[0].name)
    if (!grant) grant = key
    assert(grant === key, 'Clients were assigned inconsistent grants')
    const backup = await assertProtectedBackup(files[0].name)
    assert(!backup.includes(key))
    const start = seen.length
    const [result] = await runClientSmoke({ home, port, clients: [id], expect: marker })
    const requests = seen.slice(start)
    assert(requests.length && requests.every(request => request.account === 1), 'Scoped requests escaped to the shared selection')
    console.log(JSON.stringify({ ...result, requests: requests.length, account: 2, sharedSelection: 1 }))
  }

  await checkStatus(pinned.id, true, false)
  await command(['toggle', pinned.id])
  await checkStatus(pinned.id, false, false)
  await probe(port, grant, 'blocked')
  await command(['toggle', pinned.id])
  await checkStatus(pinned.id, true, false)
  await probe(port, grant, 'ok')
  limit(1)
  await probe(port, grant, 'limited')
  await command(['grant-revoke', pinned.id])
  await checkStatus('', false, true)
  await probe(port, grant, 'blocked')
  await command(['preview', ids[0], pinned.id], { rejection: true })

  // Returning to the shared queue requires a new preview and confirmation.
  const sharedReview = await command(['preview', ids[0]])
  await command(['connect', ids[0], sharedReview.revision])
  const start = seen.length
  await runClientSmoke({ home, port, clients: [ids[0]], expect: marker })
  assert(seen.length > start && seen.slice(start).every(request => request.account === 0))
  const state = (await command(['state'])).snapshot
  const common = state.clients.find(client => client.id === ids[0])
  assert(common.connected && !common.stale_route && !common.account_id)
  for (const [id, files] of original) {
    await command(['undo', id])
    for (const file of files) {
      assert(await readFile(file.name, 'utf8') === file.text && !existsSync(file.name + '.cartelink.v2.bak'))
    }
  }
  console.log(JSON.stringify({ scoped: ids.length, privateOnly: true, disabledBlocked: true, revokedBlocked: true, isolated429: true,
    reactivated: true, sharedByExplicitConfirmation: true, restored: ids.length }))
  passed = true
} finally {
  try {
    if (started) await command(['stop'])
  } finally { await close(server) }
  if (passed) {
    const actual = await realpath(session)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('scoped-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  } else console.error('Retained isolated test directory:', session)
}
