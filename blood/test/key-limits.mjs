// Windows, Node 22+. Only the isolated Blood CLI and a loopback fixture run.
// node blood/test/key-limits.mjs [--cli path/to/CarteLink-CLI.exe] [--minute]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createConnection, createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { cli: { type: 'string' }, minute: { type: 'boolean' } } })
const target = fileURLToPath(new URL('../../target/', import.meta.url))
const executable = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'key-limits-dev')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'local-'))
const home = path.join(root, 'clients')
const profile = path.join(root, 'profile')
const app = path.join(root, 'CarteLink-CLI.exe')
const env = Object.fromEntries(['SYSTEMROOT', 'WINDIR', 'OS', 'NUMBER_OF_PROCESSORS', 'PATHEXT', 'COMSPEC']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]))
Object.assign(env, {
  HOME: home, USERPROFILE: home, CARTELINK_HOME: profile, CARTELINK_CLIENT_HOME: home,
  CODEX_HOME: path.join(home, '.codex'), APPDATA: path.join(home, 'Roaming'),
  LOCALAPPDATA: path.join(home, 'Local'), TEMP: root, TMP: root, PATH: path.join(root, 'bin'), BLOOD_THREADS: '3'
})
const keys = Array.from({ length: 3 }, () => 'fixture-' + randomBytes(16).toString('hex'))
const upstreamModels = ['red', 'blue', 'red']
const tokens = []
const calls = []
let limited = false, fault, port, initialized = false
const origin = () => 'http://127.0.0.1:' + port
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}
async function close(server) {
  server.closeAllConnections?.()
  if (server.listening) await new Promise(resolve => server.close(resolve))
}
function safe(text) {
  assert([...keys, ...tokens].every(value => !text.includes(value)), 'A credential escaped its test boundary')
}
const upstream = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/v1/responses')
    const index = keys.indexOf(req.headers.authorization?.replace(/^Bearer /, ''))
    assert(index >= 0, 'Unrecognized provider credential')
    let body = ''
    for await (const chunk of req) body += chunk
    const { model } = JSON.parse(body)
    assert.equal(model, upstreamModels[index])
    calls.push(index)
    if (limited && index === 0) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '4' })
      return res.end('{"error":{"message":"provider-only"}}')
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ id: 'resp_local', object: 'response', status: 'completed', output: [], model }))
  } catch (error) {
    fault = error
    res.writeHead(500).end()
  }
})
function cli(args, input = '', ok = true) {
  const child = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 20000, encoding: 'utf8' })
  if (child.error) throw child.error
  safe(child.stdout + child.stderr)
  const reply = JSON.parse(child.stdout)
  assert.equal(reply.ok, ok, args[0] + ' ' + reply.message)
  assert.equal(child.status, ok ? 0 : 1)
  return reply
}
const state = () => cli(['state']).snapshot
const owner = (s, id) => [...s.accounts, ...s.pools].find(entry => entry.id === id)
const limits = id => owner(state(), id).key_limits
const proposal = (id, on, rpm, daily, date = '-', models = '-') => [id, on, String(rpm), String(daily), date, models]
function apply(...args) {
  const request = proposal(...args)
  const old = limits(request[0])
  assert.match(old.revision, /^[0-9a-f]{64}$/)
  const review = cli(['key-limits-preview', ...request, old.revision])
  assert(review.detail && review.revision)
  assert.equal(owner(review.snapshot, request[0]).key_limits.revision, old.revision)
  const next = cli(['key-limits-set', ...request, review.revision])
  const result = owner(next.snapshot, request[0]).key_limits
  assert.notEqual(result.revision, old.revision)
  return result
}
async function bearer(id) {
  const scope = id ? [id] : []
  const preview = cli(['preview', 'codex', ...scope])
  cli(['connect', 'codex', preview.revision, ...scope])
  const text = await readFile(path.join(home, '.codex/config.toml'), 'utf8')
  const value = /^experimental_bearer_token\s*=\s*"(cl-(?:api-)?[0-9a-f]{64})"/m.exec(text)?.[1]
  assert(value && value.startsWith('cl-api-') === Boolean(id))
  tokens.push(value)
  cli(['undo', 'codex'])
  return value
}
async function request(key, options = {}) {
  const { model = 'cartelink-main', method = 'POST', url = method === 'POST' ? '/v1/responses' : '/v1/models' } = options
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }
  const response = await fetch(origin() + url, {
    method, headers, signal: AbortSignal.timeout(8000),
    body: method === 'POST' ? JSON.stringify({ model, input: 'local fixture' }) : undefined
  })
  const raw = await response.text()
  safe(raw)
  if (fault) throw fault
  return { status: response.status, delay: Number(response.headers.get('retry-after')), body: JSON.parse(raw) }
}
async function check(key, status, expected, options) {
  const at = calls.length
  const response = await request(key, options)
  assert.equal(response.status, status)
  assert.deepEqual(calls.slice(at), expected)
  if (status === 429) assert(response.delay > 0)
  else assert.equal(response.delay, 0)
  return response
}
// Hold a valid inbound request at the body boundary while access changes.
async function pending(key, change) {
  const body = JSON.stringify({ model: 'cartelink-main', input: 'already admitted' })
  const socket = createConnection({ port, host: '127.0.0.1' })
  try {
    const reply = new Promise((resolve, reject) => {
      let text = ''
      socket.on('error', reject)
      socket.on('data', chunk => { text += chunk })
      socket.on('end', () => resolve(text))
      socket.setTimeout(8000, () => reject(new Error('Pending request stalled')))
    })
    socket.write('POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1:' + port +
      '\r\nAuthorization: Bearer ' + key + '\r\nContent-Type: application/json\r\nContent-Length: ' + body.length + '\r\n\r\n')
    await sleep(100)
    change()
    socket.write(body)
    const raw = await reply
    safe(raw)
    assert.match(raw, /^HTTP\/1\.1 401 /)
  } finally { socket.destroy() }
}
async function stop() {
  cli(['stop'])
  for (let i = 0; i < 80; i++) {
    await sleep(50)
    if (!state().stopping) return
  }
  throw new Error('Isolated gateway did not stop')
}

try {
  await mkdir(env.CODEX_HOME, { recursive: true })
  await copyFile(executable, app)
  const base = 'http://127.0.0.1:' + await listen(upstream) + '/v1'
  const probe = tcpServer()
  port = await listen(probe)
  await close(probe)
  cli(['port', String(port)])
  initialized = true
  const ids = keys.map((key, i) => cli(['add-key', 'fixture ' + i, base, i === 1 ? 'blue' : 'red', 'custom'], key).snapshot.accounts[i].id)
  const [a, b, c] = ids
  cli(['grant-create', c])
  const pool = cli(['pool-new', 'work', 'round-robin', ...ids]).revision
  cli(['policy', 'manual'])
  cli(['choose', b])
  const master = await bearer()
  const pin = await bearer(c)
  let group = await bearer(pool)
  const restrict = proposal(pool, 'on', 1, 0, '-', 'red')
  const beforeEdit = limits(pool).revision
  const queuePlan = cli(['key-limits-preview', ...restrict, beforeEdit])
  const reorder = (...members) => cli(['pool-edit', pool, owner(state(), pool).revision, 'work', 'round-robin', ...members])
  reorder(c, b, a)
  assert.notEqual(beforeEdit, limits(pool).revision)
  cli(['key-limits-preview', ...restrict, beforeEdit], '', false)
  cli(['key-limits-set', ...restrict, queuePlan.revision], '', false)
  assert.equal(limits(pool).rpm, 0)
  reorder(a, b, c)
  cli(['key-limits-set', ...restrict, queuePlan.revision], '', false)
  const pinArgs = proposal(c, 'on', 2, 0, '-', 'red')
  const review = cli(['key-limits-preview', ...pinArgs])
  cli(['key-limits-set', ...pinArgs], '', false)
  cli(['key-limits-set', ...proposal(c, 'on', 3, 0, '-', 'red'), review.revision], '', false)
  cli(['key-limits-preview', ...proposal(c, 'on', 1, 0, '2026-02-29')], '', false)
  cli(['key-limits-preview', ...proposal(c, 'on', 1, 0, '-', 'cartelink-main')], '', false)
  assert.equal(limits(c).rpm, 0)
  apply(c, 'off', 2, 0)
  cli(['key-limits-set', ...pinArgs, review.revision], '', false)
  await check(pin, 401, [], { method: 'GET' })
  await check(pin, 401, [])
  const old = apply(c, 'on', 2, 0, '2000-02-29')
  assert(old.expired)
  await check(pin, 401, [])
  const today = new Date().toISOString().slice(0, 10)
  assert(!apply(c, 'on', 2, 0, today, 'red').expired)
  await check(pin, 200, [], { method: 'GET' })
  await pending(pin, () => apply(c, 'off', 2, 0))
  assert.equal(calls.length, 0)
  apply(c, 'on', 2, 0, '-', 'red')
  await check(pin, 403, [], { model: 'blue' })

  apply(pool, 'on', 1, 3, '-', 'red')
  const forecast = owner(state(), pool).upcoming
  assert(forecast.length && forecast[0] === a && !forecast.includes(b))
  const list = await check(group, 200, [], { method: 'GET' })
  assert.deepEqual(list.body.data.map(row => row.id), ['cartelink-main', 'cartelink-fast', 'cartelink-max', 'red'])
  await check(group, 404, [], { method: 'GET', url: '/v1beta/models/blue' })
  await check(group, 403, [], { model: 'blue' })
  assert.equal(limits(pool).used_minute, 0)
  limited = true
  const started = Date.now()
  await check(group, 200, [0, 2])
  limited = false
  let usage = limits(pool)
  assert.equal(usage.used_minute, 1)
  assert.equal(usage.used_today, 1)
  assert.deepEqual(state().accounts.map(entry => entry.requests), [1, 0, 1])
  assert.equal(limits(c).used_minute, 0)
  const delayed = await check(group, 429, [])
  assert(delayed.delay <= 60 && delayed.delay >= 59 - Math.ceil((Date.now() - started) / 1000))
  assert.deepEqual(owner(state(), pool).upcoming, [])
  await check(group, 200, [], { method: 'GET' })
  assert(await bearer(pool) === group)
  assert.equal(limits(pool).used_today, 1)
  await check(master, 200, [1])

  // An account cap is independent of every key, including a different
  // credential that was used by the earlier successful fallback.
  cli(['daily-limit', c, '1'])
  await check(pin, 429, [])
  assert.equal(limits(c).used_minute, 0)
  cli(['daily-limit', c, '0'])
  const front = calls.length
  const batch = await Promise.all(Array.from({ length: 6 }, () => request(pin)))
  assert.deepEqual(batch.map(r => r.status).sort(), [200, 200, 429, 429, 429, 429])
  assert(batch.every(r => r.status === 200 || (r.delay >= 1 && r.delay <= 60)))
  assert.deepEqual(calls.slice(front), [2, 2])
  assert.equal(limits(c).used_minute, 2)
  apply(c, 'off', 2, 0)
  await check(pin, 401, [])
  assert.equal(apply(c, 'on', 2, 0).used_minute, 2)
  await check(pin, 429, [])

  const getPool = () => owner(state(), pool)
  cli(['pool-edit', pool, getPool().revision, 'work renamed', 'drain', b, c, a])
  await check(group, 429, [])
  assert.equal(limits(pool).used_today, 1)
  const beforeRotate = limits(pool)
  cli(['pool-rotate', pool, getPool().revision])
  await check(group, 401, [])
  usage = limits(pool)
  assert.deepEqual(usage.models, ['red'])
  assert.notEqual(usage.revision, beforeRotate.revision)
  assert.equal(usage.used_minute, 1)
  assert.equal(usage.used_today, 1)
  apply(pool, 'on', 2, 2, '-', 'red')
  group = await bearer(pool)
  await check(group, 200, [2])
  const daily = await check(group, 429, [])
  const left = 86400 - Math.floor(Date.now() / 1000) % 86400
  assert(daily.delay >= left && daily.delay <= Math.max(left, 60) + 1)
  await stop()
  cli(['start'])
  await check(group, 429, [])
  await check(pin, 429, [])
  assert.equal(limits(pool).used_today, 2)
  await check(master, 200, [1])
  if (values.minute) {
    await sleep(Math.max(0, started + 61500 - Date.now()))
    apply(pool, 'on', 2, 3, '-', 'red')
    await check(group, 200, [2])
    assert.equal(limits(pool).used_today, 3)
  }
  cli(['grant-revoke', c])
  assert.equal(limits(c).revision, '')
  await check(pin, 401, [])
  cli(['grant-create', c])
  const fresh = limits(c)
  assert(fresh.enabled && !fresh.expired && !fresh.models.length && fresh.rpm === 0 && fresh.daily === 0)
  assert.equal(fresh.used_minute, 0)
  const replacement = await bearer(c)
  await check(replacement, 200, [2])
  const current = owner(state(), c)
  assert(current.tier_revision)
  {
    const plan = [c, current.tier_revision, 'red-fast', 'red-max']
    const stale = proposal(c, 'on', 0, 0, '-', 'red')
    const previous = cli(['key-limits-preview', ...stale, limits(c).revision])
    const approval = cli(['tier-preview', ...plan])
    cli(['tier-set', ...plan, approval.revision])
    cli(['key-limits-set', ...stale, previous.revision], '', false)
    apply(pool, 'on', 0, 0, '-', 'red-fast')
    // A key restricted to a non-default tier can still be connected.
    const partial = getPool()
    assert(partial.ready && !partial.upcoming.length)
    assert(await bearer(pool) === group)
    const fast = await check(group, 200, [], { method: 'GET' })
    assert.deepEqual(fast.body.data.map(row => row.id), ['cartelink-fast', 'red-fast'])
    await check(group, 403, [])
    await check(group, 403, [], { model: 'cartelink-max' })
    upstreamModels[2] = 'red-fast'
    for (const model of ['cartelink-fast', 'codex-mini', 'red-fast']) await check(group, 200, [2], { model })
    apply(c, 'on', 0, 0, '-', 'red-max')
    assert(await bearer(c) === replacement)
    const power = await check(replacement, 200, [], { method: 'GET', url: '/v1beta/models' })
    assert.deepEqual(power.body.models.map(row => row.name), ['models/cartelink-max', 'models/red-max'])
    await check(replacement, 403, [], { model: 'red' })
    upstreamModels[2] = 'red-max'
    for (const model of ['cartelink-max', 'codex-reason', 'red-max']) await check(replacement, 200, [2], { model })
    apply(c, 'on', 0, 0, '-', 'different')
    const empty = await check(replacement, 200, [], { method: 'GET' })
    assert.deepEqual(empty.body.data, [])
    await check(replacement, 403, [])
  }
  const sealed = await readFile(path.join(profile, 'profile.dat'))
  assert(!sealed.includes('work renamed'))
  for (const token of [...keys, ...tokens]) assert(!sealed.includes(token))
  console.log('PASS key limits: approval, expiry, model filters, admission, 6-way contention, fallback, rotation, restart, revoke' +
    ', fast/max tiers' + (values.minute ? ', real 60s window' : ''))
} finally {
  if (initialized) await stop()
  await close(upstream)
  await rm(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
}
