// Real CLI and local gateway only. All upstreams, model names, credentials,
// profiles and client files are disposable. No installed model client is run.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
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
const scratch = path.join(target, 'key-budget-lab')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'budget-'))
const app = path.join(root, 'CarteLink-CLI.exe')
const home = path.join(root, 'clients')
const env = Object.fromEntries(['SYSTEMROOT', 'WINDIR', 'OS', 'NUMBER_OF_PROCESSORS', 'PATHEXT', 'COMSPEC']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]))
Object.assign(env, {
  HOME: home, USERPROFILE: home, CARTELINK_HOME: path.join(root, 'profile'), CARTELINK_CLIENT_HOME: home,
  CODEX_HOME: path.join(home, '.codex'), APPDATA: path.join(home, 'Roaming'),
  LOCALAPPDATA: path.join(home, 'Local'), TEMP: root, TMP: root, PATH: path.join(root, 'bin'), BLOOD_THREADS: '4'
})
const secrets = Array.from({ length: 3 }, () => 'fixture-' + randomBytes(20).toString('hex'))
const hidden = secrets.flatMap(key => [key, createHash('sha256').update(key).digest('hex')])
const calls = []
let origin, active = false, fault, pause, refuse = false
function safe(text) {
  assert(hidden.every(key => !text.includes(key)), 'Unexpected key or digest in a reply')
}
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return 'http://127.0.0.1:' + server.address().port
}
function provider(second) {
  return createServer(async (req, res) => {
    try {
      assert(req.method === 'POST' && ['/v1/responses', '/other/v1/responses'].includes(req.url))
      const key = secrets.indexOf(req.headers.authorization?.replace(/^Bearer /, ''))
      assert(key >= 0, 'Unexpected credential at mock upstream')
      let body = ''
      for await (const chunk of req) body += chunk
      safe(body)
      const { model } = JSON.parse(body)
      assert.equal(model === 'separate', second)
      assert.equal(req.url === '/other/v1/responses', model === 'beta')
      calls.push([model, key])
      if (pause && model === 'alpha') {
        pause.started()
        await pause.released
      }
      res.setHeader('content-type', 'application/json')
      if (refuse && model === 'alpha') {
        res.writeHead(429, { 'Retry-After': '1' })
        return res.end('{"error":{"message":"temporary limit"}}')
      }
      res.end(JSON.stringify({ id: 'resp_local', object: 'response', status: 'completed', output: [], model }))
    } catch (error) {
      fault = error
      res.writeHead(500).end()
    }
  })
}
const upstreams = [provider(false), provider(true)]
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
const budget = id => card(id).api_budget
function change(id, value) {
  const args = [id, String(value)]
  const before = budget(id)
  const plan = cli(['api-budget-preview', ...args, before.revision])
  assert(plan.detail.includes('00:00 UTC') || value === 0)
  assert.match(plan.revision, /^[0-9a-f]{64}$/)
  const updated = cli(['api-budget-set', ...args, plan.revision]).snapshot.accounts.find(row => row.id === id)
  assert.equal(updated.api_budget.limit, value)
  assert.equal(updated.api_budget.used, before.used)
  cli(['api-budget-set', ...args, plan.revision], '', false)
}
async function bearer(id) {
  const scope = id ? [id] : []
  const preview = cli(['preview', 'codex', ...scope])
  cli(['connect', 'codex', preview.revision, ...scope])
  const text = await readFile(path.join(env.CODEX_HOME, 'config.toml'), 'utf8')
  const token = /^experimental_bearer_token\s*=\s*"(cl-(?:api-)?[0-9a-f]{64})"/m.exec(text)?.[1]
  assert(token && token.startsWith('cl-api-') === Boolean(id))
  hidden.push(token)
  cli(['undo', 'codex'])
  return token
}
async function request(key, model, status = 200) {
  const start = Math.floor(Date.now() / 1000)
  const response = await fetch(origin + '/v1/responses', {
    method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ model, input: 'local fixture' })
  })
  safe(await response.text())
  if (fault) throw fault
  assert.equal(response.status, status, model + ' expected ' + status + ' got ' + response.status)
  if (status === 429) {
    const delay = Number(response.headers.get('retry-after'))
    const end = Math.floor(Date.now() / 1000)
    assert(delay >= 86400 - end % 86400 && delay <= 86400 - start % 86400, 'Missing UTC retry delay')
  }
}
async function stop() {
  cli(['stop'])
  for (let i = 0; i < 80; i++) {
    await sleep(50)
    if (!state().stopping) { active = false; return }
  }
  throw Error('Isolated gateway did not stop')
}

try {
  await mkdir(env.CODEX_HOME, { recursive: true })
  await copyFile(executable, app)
  const base = await listen(upstreams[0])
  const separate = await listen(upstreams[1])
  const probe = tcpServer()
  origin = await listen(probe)
  await new Promise(resolve => probe.close(resolve))
  cli(['port', new URL(origin).port])
  const add = (model, key = 0, url = base + '/v1') => cli(['add-key', 'fixture ' + model, url, model, 'custom'], secrets[key])
    .snapshot.accounts.find(row => row.model === model).id
  const a = add('alpha')
  const b = add('beta', 0, base + '/other/v1')
  const c = add('reserve', 1)
  const d = add('separate', 0, separate + '/v1')
  cli(['grant-create', b])
  const pool = cli(['pool-new', 'work', 'drain', a, b, c]).revision
  active = true
  const master = await bearer(), group = await bearer(pool), pin = await bearer(b)
  assert.equal(budget(a).members, 2)
  assert.equal(budget(d).members, 1)
  assert(!budget(b).tracked)
  await request(master, 'alpha')
  await request(pin, 'beta')
  assert.equal(budget(b).used, 2)
  const stale = cli(['api-budget-preview', a, '4'])
  await request(master, 'alpha')
  cli(['api-budget-set', a, '4', stale.revision], '', false)
  assert.equal(budget(a).limit, 0)
  change(a, 4)
  assert.equal(budget(b).used, 3)

  // Keep the last billable request open. While it has not returned, the
  // shared route, named queue and private pin must all see the reservation.
  const gate = {}
  gate.entered = new Promise(resolve => { gate.started = resolve })
  gate.released = new Promise(resolve => { gate.release = resolve })
  pause = gate
  const last = request(master, 'alpha')
  try {
    await Promise.race([gate.entered, last.then(() => { throw Error('Request unexpectedly finished') })])
    assert.equal(budget(b).used, 4)
    await Promise.all([request(pin, 'beta', 429), request(group, 'beta', 429), request(master, 'alpha', 429)])
    assert.equal(calls.length, 4)
  } finally {
    gate.release()
    pause = undefined
    await last
  }
  assert.equal(card(b).daily_used, 1)
  assert.equal(state().upcoming[0], c)
  assert.equal(state().pools[0].upcoming[0], c)
  await request(master, 'reserve')
  await request(master, 'separate')
  const e = add('third')
  assert.equal(budget(e).members, 3)
  await request(master, 'third', 429)
  cli(['policy', 'manual'])
  cli(['choose', b], '', false)
  await stop()
  active = true
  cli(['start'])
  await request(pin, 'beta', 429)
  assert.equal(calls.length, 6)

  // The local queue spends one logical call. The upstream 429 exhausts
  // this provider key, so retry must skip beta and choose reserve.
  const local = [pool, 'on', '0', '2', '-', '-']
  const review = cli(['key-limits-preview', ...local])
  cli(['key-limits-set', ...local, review.revision])
  change(b, 5)
  refuse = true
  await request(group, 'cartelink-main')
  refuse = false
  assert.deepEqual(calls.slice(-2), [['alpha', 0], ['reserve', 1]])
  assert.equal(state().pools[0].key_limits.used_today, 1)
  assert.equal(budget(e).used, 5)
  await request(group, 'beta', 429)
  assert.equal(state().pools[0].key_limits.used_today, 1)
  assert.equal(budget(c).limit, 0)
  assert.equal(budget(d).limit, 0)

  // Local and per-record caps remain independent. Explicit disabling keeps
  // today's provider count even if another key is installed temporarily.
  cli(['daily-limit', b, '1'])
  change(b, 0)
  await request(pin, 'beta', 429)
  cli(['daily-limit', b, '0'])
  await request(pin, 'beta')
  change(e, 6)
  assert(budget(e).blocked && budget(e).used === 6)
  const edit = key => cli(['edit-key', b, 'fixture beta', base + '/other/v1', 'beta', 'custom'], secrets[key])
  edit(2)
  assert.equal(card(b).daily_used, 2)
  assert.equal(budget(b).used, 0)
  await request(pin, 'beta')
  assert.deepEqual(calls.at(-1), ['beta', 2])
  assert.equal(budget(b).used, 1)
  change(b, 1)
  await request(pin, 'beta', 429)
  assert.equal(budget(a).used, 6)
  edit(0)
  await request(pin, 'beta', 429)
  assert.equal(budget(b).used, 6)
  assert.equal(card(b).daily_used, 3)
  const finalCount = calls.length
  for (const id of [a, b, e]) cli(['delete', id])
  const replacement = add('replacement')
  assert.equal(budget(replacement).members, 1)
  assert.equal(budget(replacement).used, 6)
  cli(['policy', 'drain'])
  await request(master, 'replacement', 429)
  assert.equal(calls.length, finalCount)
  const sealed = await readFile(path.join(env.CARTELINK_HOME, 'profile.dat'))
  for (const key of hidden) assert(!sealed.includes(key), 'Clear credential in profile')
  console.log('PASS API budget • pending last attempt, 3 scopes, fallback, 2 origins, key edit, restart, delete/restore • ' + calls.length + ' local attempts')
} finally {
  try {
    if (active) await stop()
  } finally {
    for (const server of upstreams) {
      server.closeAllConnections()
      if (server.listening) await new Promise(resolve => server.close(resolve))
    }
    await rm(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
  }
}
