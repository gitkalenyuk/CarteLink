// Windows, Node 22+. Only the isolated Blood CLI and synthetic localhost routes.
// node blood/test/priority.mjs [--cli path/to/CarteLink-CLI.exe]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const target = fileURLToPath(new URL('../../target/', import.meta.url))
const executable = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const root = await mkdtemp(path.join(target, 'priority-local-'))
const app = path.join(root, 'CarteLink-CLI.exe')
const home = path.join(root, 'clients')
const env = Object.fromEntries(['SYSTEMROOT', 'WINDIR', 'OS', 'NUMBER_OF_PROCESSORS', 'PATHEXT', 'COMSPEC']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]))
Object.assign(env, {
  HOME: home, USERPROFILE: home, CARTELINK_HOME: path.join(root, 'profile'), CARTELINK_CLIENT_HOME: home,
  CODEX_HOME: path.join(home, '.codex'), APPDATA: path.join(home, 'Roaming'),
  LOCALAPPDATA: path.join(home, 'Local'), TEMP: root, TMP: root, PATH: path.join(root, 'bin'), BLOOD_THREADS: '3'
})
const models = ['alpha', 'beta', 'reserve', 'chat']
const keys = models.map(() => 'fixture-' + randomBytes(16).toString('hex'))
const tokens = [], calls = []
let origin, limited = false, fault, active = false

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return 'http://127.0.0.1:' + server.address().port
}
function safe(text) {
  assert([...keys, ...tokens].every(value => !text.includes(value)), 'A credential escaped its test boundary')
}
const upstream = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    assert(['/v1/responses', '/v1/responses/compact'].includes(req.url))
    const i = keys.indexOf(req.headers.authorization?.replace(/^Bearer /, ''))
    assert(i >= 0 && i < 3, 'Unexpected route')
    let body = ''
    for await (const chunk of req) body += chunk
    const { model } = JSON.parse(body)
    assert.equal(model, models[i])
    calls.push(i)
    res.setHeader('content-type', 'application/json')
    if (limited && i < 2) {
      res.writeHead(429, { 'Retry-After': '4' })
      return res.end('{"error":{"message":"provider only"}}')
    }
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
const card = id => state().accounts.find(row => row.id === id)
function priority(id, value) {
  const revision = card(id).priority_revision
  assert.match(revision, /^[0-9a-f]{64}$/)
  cli(['priority', id, String(value), revision])
  assert.equal(card(id).priority, value)
  return revision
}
async function bearer(id) {
  const scope = id ? [id] : []
  const preview = cli(['preview', 'codex', ...scope])
  cli(['connect', 'codex', preview.revision, ...scope])
  const text = await readFile(path.join(env.CODEX_HOME, 'config.toml'), 'utf8')
  const token = /^experimental_bearer_token\s*=\s*"(cl-(?:api-)?[0-9a-f]{64})"/m.exec(text)?.[1]
  assert(token && token.startsWith('cl-api-') === Boolean(id))
  tokens.push(token)
  cli(['undo', 'codex'])
  return token
}
async function check(key, expected, override = {}, status = 200, suffix = '') {
  const start = calls.length
  const response = await fetch(origin + '/v1/responses' + suffix, {
    method: 'POST', signal: AbortSignal.timeout(8000), redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ model: 'cartelink-main', input: 'local fixture', ...override })
  })
  safe(await response.text())
  if (fault) throw fault
  assert.equal(response.status, status)
  assert.deepEqual(calls.slice(start), expected)
}
async function stop() {
  cli(['stop'])
  for (let i = 0; i < 80; i++) {
    await sleep(50)
    if (!state().stopping) { active = false; return }
  }
  throw new Error('Isolated gateway did not stop')
}

try {
  await mkdir(env.CODEX_HOME, { recursive: true })
  await copyFile(executable, app)
  const base = await listen(upstream) + '/v1'
  const probe = tcpServer()
  origin = await listen(probe)
  await new Promise(resolve => probe.close(resolve))
  cli(['port', new URL(origin).port])
  const add = i => cli(['add-key', 'fixture ' + i, base, models[i], i === 3 ? 'custom-compat' : 'custom'], keys[i]).snapshot.accounts[i].id
  const [a, b, c] = [0, 1, 2].map(add)
  cli(['grant-create', c])
  const pool = cli(['pool-new', 'work', 'round-robin', b, a, c]).revision
  cli(['policy', 'round-robin'])
  cli(['weight', a, '2'])
  const old = priority(a, 20)
  cli(['priority', a, '10', old], '', false)
  cli(['priority', a, '10'], '', false)
  priority(b, 20)
  priority(c, -1000)
  active = true
  const master = await bearer(), group = await bearer(pool), pin = await bearer(c)
  assert.deepEqual(state().upcoming, [a, b, a, a])
  assert.deepEqual(state().pools[0].upcoming, [b, a, a, b])
  await check(master, [0])
  await check(group, [1])
  await check(pin, [2])
  await check(master, [2], { model: 'reserve' })
  await stop()
  active = true
  cli(['start'])
  assert.deepEqual(state().upcoming, [b, a, a, b])
  await check(master, [1])
  await check(group, [0])

  // Both preferred accounts refuse one request. The reserve must see it
  // once and the high level must resume its own turn after the pause.
  limited = true
  await check(master, [0, 1, 2])
  limited = false
  await check(master, [2])
  assert.deepEqual(state().pools[0].upcoming, [c, c, c, c])
  await sleep(4200)
  assert.deepEqual(state().upcoming, [a, a, b, a])
  await check(master, [0])
  await check(group, [0])

  const args = [pool, 'on', '0', '0', '-', 'reserve']
  const review = cli(['key-limits-preview', ...args])
  cli(['key-limits-set', ...args, review.revision])
  assert.deepEqual(state().pools[0].upcoming, [c, c, c, c])
  await check(group, [2])
  await check(group, [], { model: 'alpha' }, 403)
  cli(['policy', 'manual'])
  cli(['choose', c])
  await check(master, [2])
  await check(pin, [2])
  cli(['policy', 'drain'])
  await check(master, [0])
  const stale = cli(['preview', 'codex'])
  priority(b, 1000)
  cli(['connect', 'codex', stale.revision], '', false)
  await check(master, [1])
  cli(['toggle', b])
  await check(master, [0])
  cli(['toggle', b])
  await check(master, [1])

  // Chat-only wins ordinary routing, but cannot compact Responses history.
  priority(b, 30)
  const d = add(3)
  priority(d, 40)
  assert.equal(state().upcoming[0], d)
  await check(master, [1], {}, 200, '/compact')
  await check(master, [], { previous_response_id: 'resp_private' }, 400)
  assert.equal(card(d).requests, 0)
  cli(['policy', 'manual'])
  cli(['choose', d])
  await check(master, [], {}, 400, '/compact')
  await check(pin, [2])
  await check(group, [2])
  console.log('PASS priority: weighted levels, restart, cooldown fallback, named queues, grants, manual mode, reapproval, native formats')
} finally {
  try {
    if (active) await stop()
  } finally {
    upstream.closeAllConnections()
    if (upstream.listening) await new Promise(resolve => upstream.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
  }
}
