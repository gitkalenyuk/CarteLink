// Run after a Release build with Node 22+ on Windows.
// node blood/engine/test/wire-matrix.mjs [--exe path/to/CarteLink-CLI.exe] [--threads 1]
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
import { verifyRecovery } from './recovery.mjs'
import { requestFor, inspectPrompt, sendProviderReply, inspectReply } from './wire-fixtures.mjs'

const { values } = parseArgs({ options: { exe: { type: 'string' }, threads: { type: 'string' } } })
if (values.threads) assert(/^(?:[1-9]|1[0-6])$/.test(values.threads), 'Use 1 through 16 threads')
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const executable = path.resolve(values.exe || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'engine-dev')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'matrix-'))
const home = path.join(root, 'clients')
const profile = path.join(root, 'profile')
const app = path.join(root, 'CarteLink-CLI.exe')
const env = Object.fromEntries(['Path', 'PATH', 'SystemRoot', 'windir', 'OS', 'NUMBER_OF_PROCESSORS']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]))
Object.assign(env, {
  HOME: home, USERPROFILE: home, CARTELINK_HOME: profile, CARTELINK_CLIENT_HOME: home,
  CODEX_HOME: path.join(home, '.codex'), APPDATA: path.join(home, 'Roaming'),
  LOCALAPPDATA: path.join(home, 'Local'), TEMP: root, TMP: root
})
if (values.threads) env.BLOOD_THREADS = values.threads
const keys = Array.from({ length: 3 }, () => 'fixture-' + randomBytes(16).toString('hex'))
const replacement = 'fixture-' + randomBytes(16).toString('hex')
// Synthetic client-only metadata must never be copied into an API request.
const privateHeaders = {
  'chatgpt-account-id': 'private-fixture-account',
  originator: 'private-fixture-originator',
  'session-id': 'private-fixture-session',
  session_id: 'private-fixture-legacy-session',
  'thread-id': 'private-fixture-thread'
}
const cooldowns = [
  [{ Date: 'Sat, 31 Jan 2026 23:59:54 GMT', 'Retry-After': 'Sun, 01 Feb 2026 00:00:15 GMT' }, '21'],
  [{ 'Retry-After-Ms': '1' }, '1'],
  [{ 'Retry-After-Ms': '2001', 'Retry-After': '2' }, '3'],
  [{ 'Retry-After-Ms': '0', 'Retry-After': '-42' }, null],
  [{ 'Retry-After-Ms': '9999999999999999999999' }, '2592000'],
  [{ 'Retry-After': '2.1' }, '3'],
  [{ 'X-RateLimit-Remaining-Requests': '0', 'X-RateLimit-Reset-Requests': '1m2.5s',
     'X-RateLimit-Remaining-Tokens': '450', 'X-RateLimit-Reset-Tokens': '1h' }, '63'],
  [{ 'X-RateLimit-Remaining-Requests': '9', 'X-RateLimit-Reset-Requests': '12s' }, null],
  [{ 'X-RateLimit-Remaining-Project-Tokens': '0', 'X-RateLimit-Reset-Project-Tokens': '9001ms' }, '10'],
  [{ 'X-RateLimit-Remaining-Tokens': '0', 'X-RateLimit-Reset-Tokens': '3m',
     'X-RateLimit-Remaining-Requests': '0', 'X-RateLimit-Reset-Requests': '40s' }, '180'],
  [{ 'X-RateLimit-Remaining-Tokens': '0', 'X-RateLimit-Reset-Tokens': 'unclear' }, null],
  [{ Date: 'Sat, 31 Jan 2026 23:59:54 GMT', 'Anthropic-RateLimit-Requests-Remaining': '0',
     'Anthropic-RateLimit-Requests-Reset': '2026-02-01T00:00:15.01Z' }, '22'],
  [{ 'Retry-After': '17', 'X-RateLimit-Remaining-Tokens': '0', 'X-RateLimit-Reset-Tokens': '3m' }, '17'],
  [{ Date: 'Sat, 31 Jan 2026 23:59:54 GMT', 'Anthropic-RateLimit-Output-Tokens-Remaining': '0',
     'Anthropic-RateLimit-Output-Tokens-Reset': '2026-02-01T00:00:10Z' }, '16']
]
const records = []
const pauses = []
const connectionOwners = new WeakMap()
let release
let rejectOldKey
let waiting = false
let cancelled = false
let occupied = 0
let signatureChecks = 0
let discovery = ''
let catalogReads = 0
let fault

function cli(args, input = '') {
  const child = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 20000, encoding: 'utf8' })
  if (child.error) throw child.error
  const reply = JSON.parse(child.stdout)
  assert(child.status === 0 && reply.ok, 'CLI command failed ' + args[0] + ' ' + reply.message)
  return reply
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return 'http://127.0.0.1:' + server.address().port
}

function catalog(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const gemini = discovery === 'gemini'
  const anthropic = discovery === 'anthropic'
  const expected = gemini ? req.headers['x-goog-api-key']
    : anthropic ? req.headers['x-api-key'] : req.headers.authorization?.replace(/^Bearer /, '')
  assert(expected === keys[0], 'Incorrect catalog credential')
  assert.equal(url.pathname, gemini ? '/v1beta/models' : '/v1/models')
  if (gemini) assert.equal(url.searchParams.get('pageSize'), '512')
  if (anthropic) {
    assert.equal(url.searchParams.get('limit'), '512')
    assert(req.headers['anthropic-version'])
  }
  if (gemini || anthropic) assert(!req.headers.authorization)
  catalogReads++
  if (discovery === 'redirect') {
    res.writeHead(302, { Location: '/private' })
    return res.end()
  }
  if (discovery === 'denied') {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: { message: 'private fixture ' + keys[0] } }))
  }
  if (discovery === 'oversized') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end('{"data":[{"id":"' + 'x'.repeat(4 * 1024 * 1024) + '"}]}')
  }
  if (discovery === 'unsafe') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ data: [
      { id: 'key/' + keys[0] }, { id: 'sk-proj-opaque' }, { id: 'AIzaSyFake' }, { id: 'ghp_opaque' },
      { id: 'Bearer sensitive' }, { id: 'https://other.invalid/private' }, { id: '../path' }
    ] }))
  }
  const cursor = 'opaque&next=other'
  const next = url.searchParams.get(gemini ? 'pageToken' : anthropic ? 'after_id' : 'after')
  if (next !== null) assert.equal(next, cursor)
  assert.equal(url.searchParams.get('next'), null)
  const names = next ? ['fixture-small', 'vendor/large'] :
    ['fixture-small', 'fixture-small', 'sk-proj-redacted', keys[0], 'echo/' + keys[0], 'cl-' + 'e'.repeat(64)]
  res.writeHead(200, { 'Content-Type': 'application/json' })
  if (gemini) {
    const models = names.map(name => ({ name: 'models/' + name, supportedGenerationMethods: ['generateContent'] }))
    models.push({ name: 'models/embedding-only', supportedGenerationMethods: ['embedContent'] })
    return res.end(JSON.stringify({ models, nextPageToken: next ? '' : cursor }))
  }
  res.end(JSON.stringify({ data: names.map(id => ({ id })), has_more: !next, last_id: cursor }))
}

const provider = createServer(async (req, res) => {
  try {
    if (req.method === 'GET') return catalog(req, res)
    let source = ''
    req.setEncoding('utf8')
    for await (const chunk of req) source += chunk
    const body = JSON.parse(source)
    const endpoint = new URL(req.url, 'http://127.0.0.1')
    const wire = endpoint.pathname.startsWith('/v1/responses') ? 'responses'
      : endpoint.pathname === '/v1/chat/completions' ? 'chat'
        : endpoint.pathname.startsWith('/v1/messages') ? 'anthropic'
          : endpoint.pathname === '/v1/embeddings' ? 'embeddings' : 'gemini'
    const auth = req.headers.authorization?.replace(/^Bearer /, '') ||
      req.headers['x-api-key'] || req.headers['x-goog-api-key']
    const index = auth === replacement ? 3 : keys.indexOf(auth)
    assert(index >= 0, 'Gateway did not replace local auth')
    for (const name of Object.keys(privateHeaders)) {
      assert(!Object.hasOwn(req.headers, name), 'Forwarded a client-only identity header')
    }
    if (connectionOwners.has(req.socket)) {
      assert.equal(connectionOwners.get(req.socket), index, 'Shared a connection between credentials')
    } else {
      connectionOwners.set(req.socket, index)
    }
    assert(!req.headers.cookie, 'Replayed a provider cookie')
    res.setHeader('Set-Cookie', 'fixture-session=unused; Path=/')
    if (wire === 'anthropic' || wire === 'gemini') assert(!req.headers.authorization)
    if (wire === 'anthropic') assert(req.headers['anthropic-version'])
    if (wire === 'gemini') {
      assert(endpoint.pathname.startsWith('/v1beta/models/fixture-model:'))
      assert(!body.model)
      const call = body.contents?.flatMap(turn => turn.parts).find(part => part.functionCall?.id === 'call_next')
      if (call) {
        assert.equal(call.thoughtSignature, 'fixture-signature')
        signatureChecks++
      }
    } else {
      assert.equal(body.model, 'fixture-model')
    }
    const stream = wire === 'gemini' ? endpoint.searchParams.get('alt') === 'sse' : body.stream
    records.push({ wire, stream, index })
    if (pauses[index]) {
      const { seconds, hold, status = 429 } = pauses[index]
      if (hold) await sleep(hold)
      res.writeHead(status, { 'Content-Type': 'application/json', 'Retry-After': String(seconds) })
      return res.end('{"error":{"message":"private fixture"}}')
    }
    if (endpoint.pathname === '/v1/responses/compact') return res.end('{"object":"response.compaction","output":[]}')
    if (endpoint.pathname === '/v1/embeddings') return res.end('{"data":[{"embedding":[0.25,0.5]}]}')
    if (endpoint.pathname === '/v1/messages/count_tokens') return res.end('{"input_tokens":17}')
    if (endpoint.pathname.endsWith(':countTokens')) return res.end('{"totalTokens":19}')
    if (typeof body.input === 'string' && body.input.startsWith('wait-')) {
      const [headers] = cooldowns[Number(body.input.slice(5))]
      res.writeHead(429, { 'Content-Type': 'application/json', ...headers })
      return res.end('{"error":{"code":"rate_limit_exceeded","message":"private fixture"}}')
    }
    if (body.input === 'stale-key' && index === 0) {
      await new Promise(resolve => { rejectOldKey = resolve })
      res.writeHead(401, { 'Content-Type': 'application/json' })
      return res.end('{"error":{"code":"invalid_api_key","message":"private fixture"}}')
    }
    if (body.input === 'saturate') {
      occupied++
      res.once('close', () => { occupied-- })
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('event: response.created\ndata: {"type":"response.created","response":{"id":"fixture"}}\n\n')
      return
    }
    if (body.input === 'hold' || body.input === 'late') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('event: response.created\r\ndata: {"type":"response.created","response":{"id":"fixture"}}\r\n\r\n')
      if (body.input === 'late') {
        return res.end('event: error\ndata: {"type":"error","code":"rate_limit_exceeded","message":"private fixture"}\n\n')
      }
      await new Promise(resolve => { release = resolve })
      return res.end('event: response.completed\ndata: {"type":"response.completed","response":{"output":[]}}\n\n')
    }
    if (body.input === 'cancel') {
      waiting = true
      res.once('close', () => { cancelled = true })
      return
    }
    if (body.input === 'quota' && index === 0) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' })
      return res.end('{"error":{"code":"rate_limit_exceeded","message":"private fixture"}}')
    }
    if (body.input === 'redirect') {
      res.writeHead(302, { Location: '/private' })
      return res.end()
    }
    if (Array.isArray(body.input) || body.messages || body.contents) inspectPrompt(body)
    sendProviderReply(wire, stream, res)
  } catch (error) {
    fault ||= error
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end('{"error":{"code":"fixture_error"}}')
  }
})

async function run() {
  const upstream = await listen(provider)
  const probe = tcpServer()
  const origin = await listen(probe)
  const port = String(probe.address().port)
  await new Promise(resolve => probe.close(resolve))
  cli(['port', port])
  const first = cli(['add-key', 'fixture 1', upstream + '/v1', 'fixture-model', 'custom'], keys[0])
  const id = first.snapshot.accounts[0].id
  const refresh = async mode => {
    discovery = mode
    const before = catalogReads
    cli(['discover', id])
    let view
    for (let i = 0; i < 50; i++) {
      await sleep(80)
      view = cli(['state']).snapshot
      if (!view.discovering) break
    }
    if (fault) throw fault
    const success = ['responses', 'chat', 'anthropic', 'gemini'].includes(mode)
    assert.equal(view.discovering, false)
    assert.equal(view.discovery_ok, success)
    assert.equal(catalogReads - before, success ? 2 : 1)
    assert(!JSON.stringify(view).includes(keys[0]), 'Leaked a credential from a catalog')
    assert(!view.discovery_note.includes('private fixture'))
    assert.deepEqual(view.models, ['fixture-small', 'vendor/large', 'fixture-model'])
    discovery = ''
  }
  const preview = cli(['preview', 'codex'])
  cli(['connect', 'codex', preview.revision])
  cli(['start'])
  const config = await readFile(path.join(home, '.codex', 'config.toml'), 'utf8')
  const token = config.match(/^experimental_bearer_token\s*=\s*"([^"]+)"/m)?.[1]
  assert(token && !keys.includes(token), 'Missing local client credential')
  const headers = { ...privateHeaders, 'Content-Type': 'application/json', authorization: 'Bearer ' + token }
  const get = (url, headers) => fetch(origin + url, { headers, signal: AbortSignal.timeout(6000) })
  const post = (body, route = '/v1/responses', signal = AbortSignal.timeout(6000)) =>
    fetch(origin + route, { headers, method: 'POST', signal, body: JSON.stringify(body) })
  const health = await (await get('/healthz')).json()
  assert(health.ok && health.generation)
  assert.equal((await get('/v1/models')).status, 401)
  assert.equal((await get('/healthz', { origin: 'https://browser.invalid' })).status, 403)
  const models = await (await get('/v1/models', headers)).json()
  assert(models.data.some(model => model.id === 'cartelink-main'))
  assert(models.data.some(model => model.id === 'fixture-model'))
  assert.equal(records.length, 0)
  assert.equal(catalogReads, 0, 'Catalog access must be explicitly requested')
  const providers = [
    ['custom', 'responses', '/v1'],
    ['custom-compat', 'chat', '/v1'],
    ['anthropic-native', 'anthropic', '/v1'],
    ['gemini-native', 'gemini', '/v1beta']
  ]
  let cases = 0
  for (const [preset, output, suffix] of providers) {
    cli(['edit-key', id, 'fixture 1', upstream + suffix, 'fixture-model', preset], keys[0])
    await refresh(output)
    if (output === 'responses') {
      await refresh('denied')
      await refresh('redirect')
      await refresh('unsafe')
      await refresh('oversized')
    }
    const model = 'cartelink-main'
    if (output === 'responses' || output === 'chat') {
      const vector = await (await post({ model, input: 'fixture' }, '/v1/embeddings')).json()
      assert.deepEqual(vector.data[0].embedding, [0.25, 0.5])
    } else {
      const before = records.length
      assert.equal((await post({ model, input: 'fixture' }, '/v1/embeddings')).status, 400)
      assert.equal(records.length, before)
    }
    if (output === 'responses') {
      const compact = await (await post({ model, input: [] }, '/v1/responses/compact')).json()
      assert.equal(compact.object, 'response.compaction')
    }
    if (output === 'anthropic') {
      const count = await (await post({ model, messages: [] }, '/v1/messages/count_tokens')).json()
      assert.equal(count.input_tokens, 17)
    }
    if (output === 'gemini') {
      const count = await (await post({ contents: [] }, '/v1beta/models/cartelink-main:countTokens')).json()
      assert.equal(count.totalTokens, 19)
    }
    for (const input of ['responses', 'chat', 'anthropic', 'gemini']) {
      for (const stream of [false, true]) {
        const [route, body] = requestFor(input, stream)
        const before = records.length
        const res = await post(body, route)
        const payload = await res.text()
        if (fault) throw fault
        const expected = output === 'responses' && input === 'chat' ? 'chat' : output
        assert.equal(res.status, 200, [preset, input, stream].join(' '))
        assert.equal(records.length - before, 1)
        assert.deepEqual(records.at(-1), { wire: expected, stream, index: 0 })
        inspectReply(input, stream, payload)
        if (input === 'responses' && output === 'gemini') {
          body.input.push(
            { type: 'function_call', name: 'forecast', call_id: 'call_next', arguments: '{"city":"Львів"}' },
            { type: 'function_call_output', call_id: 'call_next', output: 'Тепло' }
          )
          const next = await post(body, route)
          assert.equal(next.status, 200)
          inspectReply(input, stream, await next.text())
        }
        cases++
      }
    }
  }
  assert.equal(signatureChecks, 2)
  cli(['edit-key', id, 'fixture 1', upstream + '/v1', 'fixture-model', 'custom'], keys[0])
  const request = (input, stream = false, signal) =>
    post({ model: 'cartelink-main', input, stream }, '/v1/responses', signal)

  // Do not release the second event until the first has reached the client.
  const reader = (await request('hold', true)).body.getReader()
  const decoder = new TextDecoder()
  let prefix = ''
  while (!prefix.includes('response.created')) {
    const { done, value } = await reader.read()
    assert(!done)
    prefix += decoder.decode(value)
  }
  release()
  let tail = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    tail += decoder.decode(value)
  }
  assert(tail.includes('response.completed'))

  const abort = new AbortController()
  const pending = request('cancel', true, abort.signal).catch(() => {})
  for (let i = 0; i < 80 && !waiting; i++) await sleep(20)
  assert(waiting, 'No upstream request to cancel')
  abort.abort()
  await pending
  for (let i = 0; i < 80 && !cancelled; i++) await sleep(20)
  assert(cancelled, 'Disconnect did not cancel the provider request')
  await Promise.all(Array.from({ length: 12 }, async () => {
    const reply = await request('simultaneous', true)
    assert.equal(reply.status, 200)
    assert((await reply.text()).includes('response.completed'))
  }))

  // Hold all provider slots while probing control routes and overload.
  const held = Array.from({ length: 10 }, () => request('saturate', true))
  for (let i = 0; i < 80 && !occupied; i++) await sleep(20)
  assert(occupied > 0)
  assert.equal((await get('/healthz')).status, 200)
  assert.equal((await get('/v1/models', headers)).status, 200)
  const open = await Promise.all(held)
  assert(open.some(res => res.status === 200))
  assert(open.some(res => res.status === 503 && res.headers.get('retry-after') === '1'))
  cli(['stop'])
  for (let i = 0; i < 80 && occupied; i++) await sleep(20)
  assert.equal(occupied, 0, 'Shutdown left a provider connection open')
  cli(['start'])
  const restarted = await (await get('/healthz')).json()
  assert(restarted.ok && restarted.generation !== health.generation)

  // An old rejection arriving after an edit cannot suspend the replacement.
  const beforeEdit = cli(['state']).snapshot.accounts[0]
  const stale = request('stale-key')
  for (let i = 0; i < 80 && !rejectOldKey; i++) await sleep(20)
  assert(rejectOldKey)
  cli(['edit-key', id, 'fixture 1', upstream + '/v1', 'fixture-model', 'custom'], replacement)
  rejectOldKey()
  const rejected = await stale
  assert.equal(rejected.status, 401)
  assert(!(await rejected.text()).includes('private fixture'))
  const afterEdit = cli(['state']).snapshot.accounts[0]
  assert.equal(afterEdit.cooldown, 0)
  assert.equal(afterEdit.status, 0)
  assert.equal(afterEdit.failures, beforeEdit.failures + 1)
  assert.equal(afterEdit.requests, beforeEdit.requests + 1)
  assert.equal((await request('replacement')).status, 200)
  assert.equal(records.at(-1).index, 3)
  cli(['edit-key', id, 'fixture 1', upstream + '/v1', 'fixture-model', 'custom'], keys[0])

  // Delay headers are tested on a single account. Replacing the synthetic
  // credential clears its cooldown without changing any system clocks.
  for (const [i, [, expected]] of cooldowns.entries()) {
    const before = records.length
    const res = await request('wait-' + i)
    assert.equal(res.status, 429)
    assert.equal(res.headers.get('retry-after'), expected)
    assert(!(await res.text()).includes('private fixture'))
    assert.equal(records.length, before + 1, 'Same credential retried after rejection')
    const seconds = cli(['state']).snapshot.accounts[0].cooldown
    if (expected === null) assert(seconds > 0, 'Invalid delay bypassed the default cooldown')
    else assert(seconds <= Number(expected) && seconds >= Number(expected) - 2)
    if (seconds > 4) {
      const idle = await request('blocked-while-cooling')
      assert.equal(idle.status, 429)
      const wait = Number(idle.headers.get('retry-after'))
      assert(wait > 0 && wait <= seconds && wait >= seconds - 3)
      assert(!(await idle.text()).includes('private fixture'))
      assert.equal(records.length, before + 1, 'Paused credential leaked a request')
    }
    cli(['edit-key', id, 'fixture 1', upstream + '/v1', 'fixture-model', 'custom'], i % 2 ? keys[0] : replacement)
  }

  // Three independent credentials, one local client key.
  for (let slot = 1; slot < keys.length; slot++) {
    cli(['add-key', 'fixture ' + (slot + 1), upstream + '/v1', 'fixture-model', 'custom'], keys[slot])
  }
  cli(['policy', 'round-robin'])
  for (let i = 0; i < 6; i++) assert.equal((await request('rotate')).status, 200)
  const cycle = records.slice(-6).map(x => x.index)
  assert.equal(new Set(cycle.slice(0, 3)).size, 3)
  assert.deepEqual(cycle.slice(0, 3), cycle.slice(3))
  cli(['policy', 'drain'])
  cli(['choose', id])
  assert.equal((await request('quota')).status, 200)
  assert.deepEqual(records.slice(-2).map(x => x.index), [0, 1])
  assert.equal((await request('stay')).status, 200)
  assert.equal(records.at(-1).index, 1)
  const before = records.length
  const late = await (await request('late', true)).text()
  assert(late.includes('event: error') && !late.includes('private fixture'))
  assert.equal(records.length, before + 1, 'Replayed a request after streaming began')
  assert.equal((await request('redirect')).status, 502)
  const recovery = await verifyRecovery({ cli, home, origin, headers, upstream, keys, records, pauses })
  if (fault) throw fault
  cli(['undo', 'codex'])
  console.log(JSON.stringify({
    cases, concurrent: 12, accounts: keys.length, catalogReads, cooldowns: cooldowns.length, threads: values.threads || 'default',
    retry: true, recovery, cancellation: true, overload: true, restart: true, midFlightEdit: true, ok: true
  }))
}

let installed = false
try {
  await mkdir(home)
  await mkdir(profile)
  await copyFile(executable, app)
  installed = true
  await run()
} finally {
  release?.()
  rejectOldKey?.()
  provider.closeAllConnections()
  provider.close()
  if (installed) cli(['stop'])
  assert(path.dirname(root) === scratch && path.basename(root).startsWith('matrix-'))
  await rm(root, { force: true, recursive: true, maxRetries: 12, retryDelay: 150 })
}
