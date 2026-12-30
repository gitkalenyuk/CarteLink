// Real CLI + gateway. The sandbox supplies synthetic client files and keys.
// No CLI model client, external inference service or desktop UI is launched.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { close, listen } from '../clients/test/client-fixture.mjs'
import { inSandbox } from '../clients/test/queues/harness.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const credentials = Array.from({ length: 6 }, () => 'fixture-' + randomBytes(20).toString('hex'))
const local = []
const calls = []
const gates = new Map()
let fault

function hold(name) {
  const wait = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const timer = setTimeout(() => wait.reject(new Error('Timed out waiting for fixture ' + name)), 10000)
  timer.unref()
  gates.set(name, { wait, resume })
  return { ready: wait.promise.finally(() => clearTimeout(timer)), release: () => resume.resolve() }
}

function publicOnly(text) {
  assert([...credentials, ...local].every(key => !text.includes(key)), 'Unexpected private material in reply')
}

function assistant(text, type = 'output_text') {
  return { id: 'm', type: 'message', role: 'assistant', status: 'completed',
    content: [type === 'refusal' ? { type, refusal: text } : { type, text }] }
}

const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    assert(!req.headers['x-cartelink-check'], 'A local check ticket reached the provider')
    assert(local.every(token => !JSON.stringify(req.headers).includes(token)))
    const key = req.headers.authorization?.replace(/^Bearer /, '') || req.headers['x-api-key'] || req.headers['x-goog-api-key']
    const index = credentials.indexOf(key)
    assert(index >= 0, 'Unknown synthetic provider token')
    let raw = ''
    for await (const chunk of req) raw += chunk
    publicOnly(raw)
    const body = JSON.parse(raw)
    const uri = new URL(req.url, 'http://127.0.0.1')
    const model = body.model || uri.pathname.split('/models/').at(-1).split(':')[0]
    calls.push({ index, model, path: uri.pathname })
    const mode = typeof body.input === 'string' ? body.input : ''
    if (gates.has(mode)) {
      const gate = gates.get(mode)
      gate.wait.resolve()
      await gate.resume.promise
      gates.delete(mode)
    }
    const json = (value, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Retry-After': '1' })
      res.end(JSON.stringify(value))
    }
    if (mode === 'limit') return json({ error: { code: 'rate_limit_exceeded' } }, 429)
    if (mode === 'late-failure') return json({ error: { code: 'temporary_failure' } }, 503)
    if (mode === 'fail') return json({ error: { code: 'invalid_request_error' } }, 400)
    if (mode === 'fault-200') return json({ error: { code: 400, message: 'invalid argument' } })
    if (uri.pathname.endsWith('/compact')) return json({ output: [assistant('summary')] })
    if (uri.pathname.endsWith('/embeddings')) return json({ data: [{ embedding: [0.1] }] })
    if (uri.pathname.endsWith('/count_tokens')) return json({ input_tokens: 7 })
    if (uri.pathname.endsWith(':countTokens')) return json({ totalTokens: 7 })
    if (uri.pathname.endsWith('/chat/completions')) {
      return json({ id: 'ch', model, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] })
    }
    if (uri.pathname.endsWith('/messages')) {
      return json({ id: 'an', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' })
    }
    if (uri.pathname.endsWith(':generateContent')) {
      return json({ candidates: [{ content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] })
    }
    assert.equal(uri.pathname, '/v1/responses')
    const reply = { id: 'resp_local', object: 'response', status: 'completed', model, output: [assistant('OK')] }
    if (mode === 'refusal') reply.output = [assistant('declined', 'refusal')]
    if (mode === 'empty' || mode === 'empty-final') reply.output = []
    if (mode === 'length') reply.status = 'incomplete'
    if (mode === 'tool') reply.output.push({ type: 'function_call', call_id: 'fc1', name: 'fixture', arguments: '{}' })
    if (!body.stream && mode !== 'empty-final') return json(reply)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = data => res.write('event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n')
    event({ type: 'response.output_text.delta', delta: 'OK' })
    if (mode === 'drop') return res.end()
    if (mode === 'stream-refusal') event({ type: 'response.refusal.delta', delta: 'declined' })
    event({ type: mode === 'length' ? 'response.incomplete' : 'response.completed', response: reply })
    res.end()
  } catch (error) {
    fault ||= error
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

try {
  const upstream = 'http://127.0.0.1:' + await listen(provider)
  await inSandbox(values.cli, async lab => {
    const { run, key } = lab
    async function cli(args, options) {
      const reply = await run(args, options)
      publicOnly(JSON.stringify(reply))
      return reply
    }
    const ok = (...args) => cli(args)
    const reject = (...args) => cli(args, { rejection: true })
    const state = async () => (await ok('state')).snapshot
    async function eventually(condition) {
      for (let n = 0; n < 60; n++) {
        const s = await state()
        if (condition(s)) return s
        await pause(75)
      }
      assert.fail('Timed out waiting for an isolated state transition')
    }
    const origin = 'http://127.0.0.1:' + (await state()).port
    async function add(index, model, preset = 'custom') {
      const endpoint = upstream + (preset === 'gemini-native' ? '/v1beta' : '/v1')
      const r = await cli(['add-key', 'Local ' + model, endpoint, model, preset], { input: credentials[index] })
      return r.snapshot.accounts.find(a => a.model === model).id
    }
    async function configure(id, command, ...fields) {
      const owner = (await state()).accounts.find(a => a.id === id)
      const args = [id, owner.tier_revision, ...fields]
      const check = await ok(command + '-preview', ...args)
      await ok(command + '-set', ...args, check.revision)
    }
    async function connect(client, target) {
      const args = target ? [target] : []
      const check = await ok('preview', client, ...args)
      await ok('connect', client, check.revision, ...args)
      const token = await key(client, !!target)
      local.push(token)
      return token
    }
    async function review(...args) {
      const before = (await state()).quick.revision
      assert.match(before, /^[a-f0-9]{64}$/)
      const check = await ok('quick-preview', ...args, before)
      assert.equal(check.snapshot.quick.revision, before)
      assert.match(check.revision, /^[a-f0-9]{64}$/)
      assert(check.detail && !check.detail.includes('127.0.0.1'))
      return check.revision
    }
    async function apply(...args) {
      return (await ok('quick-set', ...args, await review(...args))).snapshot
    }
    async function blocked(list) {
      const input = JSON.stringify(list)
      const check = await cli(['blocked-preview', (await state()).blocked_revision], { input })
      return (await cli(['blocked-set', check.revision], { input })).snapshot
    }
    const a = await add(0, 'alpha')
    const b = await add(1, 'beta')
    const c = await add(2, 'chat-model', 'custom-compat')
    const d = await add(3, 'message-model', 'anthropic-native')
    const e = await add(4, 'gemini-model', 'gemini-native')
    const f = await add(5, 'incomplete')
    await configure(a, 'tier', 'swift', 'power')
    await configure(a, 'aliases', 'personal-small', 'personal', 'personal-big')
    await ok('grant-create', a)
    const team = (await ok('pool-new', 'Team', 'drain', a, b)).revision
    const master = await connect('codex')
    const pinned = await connect('claude', a)
    const queue = await connect('opencode', team)
    async function call(input, { token = master, path = '/v1/responses', model = 'cartelink-main', stream = false, extra = {}, status = 200 } = {}) {
      const event = await fetch(origin + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input, stream, ...extra }) })
      const text = await event.text()
      if (fault) throw fault
      publicOnly(text)
      assert.equal(event.status, status, input + ' ' + path + ' ' + text.slice(0, 100))
      if (stream) return text
      return JSON.parse(text)
    }
    async function catalog() {
      const response = await fetch(origin + '/v1/models', { headers: { Authorization: 'Bearer ' + master }, redirect: 'error' })
      assert.equal(response.status, 200)
      return (await response.json()).data.map(row => row.id)
    }
    function last(index, model) {
      assert.equal(calls.at(-1)?.index, index)
      assert.equal(calls.at(-1)?.model, model)
    }
    const waiting = async () => {
      const snap = await state()
      assert.equal(snap.quick.active, 1)
      assert(snap.quick.armed)
      return snap
    }
    await ok('policy', 'round-robin')
    const pair = ['save', a, 'fast', b, 'main']
    let snap = await apply(...pair)
    assert.equal(snap.policy, 'round-robin')
    assert.equal(snap.quick.active, 0)
    const once = await review('once')
    assert.equal((await reject('quick-set', 'second', once)).detail, 'stale')
    await ok('rename', b, 'Second renamed')
    assert.equal((await reject('quick-set', 'once', once)).detail, 'stale')
    const duplicate = await review('once')
    const choices = await Promise.allSettled([0, 1].map(() => ok('quick-set', 'once', duplicate)))
    assert.equal(choices.filter(x => x.status === 'fulfilled').length, 1)
    assert.match(choices.find(x => x.status === 'rejected').reason.message, /quick-set failed: Закладки або налаштування змінилися/)
    assert.equal((await reject('quick-set', 'once', duplicate)).detail, 'stale')
    snap = await waiting()
    assert.equal(snap.policy, 'manual')
    assert.equal(snap.model, 'swift')
    assert.deepEqual(snap.upcoming, [a, b, b, b])
    assert.equal(snap.accounts.find(item => item.active).id, a)
    assert.equal(snap.accounts.find(item => item.active).model, 'alpha')
    const saved = snap.quick
    await ok('stop')
    await eventually(s => !s.running && !s.stopping)
    await ok('start')
    await ok('verify')
    assert.deepEqual((await waiting()).quick, saved)
    const names = await catalog()
    assert(names.includes('cartelink-main') && names.includes('power') && !names.includes('beta'))
    await call('pin', { token: pinned }); last(0, 'alpha')
    await call('team', { token: queue }); last(0, 'alpha')
    await call('real', { model: 'power' }); last(0, 'power')
    await call('custom', { model: 'personal' }); last(0, 'alpha')
    const prior = calls.length
    await call('stateful', { extra: { previous_response_id: 'resp_local' }, status: 400 })
    assert.equal(calls.length, prior)
    await ok('test')
    assert((await eventually(s => !s.testing)).test_ok)
    last(0, 'swift')
    await call('embed', { path: '/v1/embeddings' })
    await call('compact', { path: '/v1/responses/compact' })
    for (const mode of ['empty', 'refusal', 'tool', 'length']) await call(mode)
    await call('fail', { status: 400 })
    await call('fault-200', { status: 400 })
    await call('length', { stream: true })
    await call('stream-refusal', { stream: true })
    await waiting()
    // The provider emitted a draft delta but a buffered client only received
    // the final envelope, which contained no text. It must not move the pair.
    assert.deepEqual((await call('empty-final')).output, [])
    await waiting()

    // Two requests can share one armed revision. A late reply cannot consume
    // the next review, even when it selected the exact same pair again.
    const left = hold('left'), right = hold('right')
    const first = call('left', { model: 'codex-reason' })
    const second = call('right', { model: 'cartelink-fast' })
    await Promise.all([left.ready, right.ready])
    assert.deepEqual(calls.slice(-2).map(row => row.model), ['swift', 'swift'])
    right.release()
    await second
    snap = await state()
    assert.equal(snap.quick.active, 2)
    assert(!snap.quick.armed && snap.model === 'beta')
    assert.deepEqual(snap.upcoming, [b, b, b, b])
    await call('new'); last(1, 'beta')
    await apply('once')
    left.release()
    await first
    await waiting()
    assert((await call('stream', { stream: true })).includes('response.completed'))
    snap = await eventually(s => s.quick.active === 2)
    assert(!snap.quick.armed && snap.model === 'beta')

    // One account, two distinct roles. Public model restrictions remain
    // authoritative even if a different primary model would be available.
    await apply('save', a, 'fast', a, 'max')
    await apply('once')
    await call('same'); last(0, 'swift')
    assert.equal((await state()).model, 'power')
    await call('same2'); last(0, 'power')
    await blocked(['power'])
    const beforeDeny = calls.length
    await call('blocked', { status: 403 })
    assert.equal(calls.length, beforeDeny)
    assert(!(await catalog()).includes('cartelink-main'))
    await call('unaffected', { token: pinned }); last(0, 'alpha')
    await blocked([])
    assert.equal((await apply('swap')).model, 'swift')
    assert.equal((await apply('off')).model, 'alpha')
    await apply('first')
    assert.equal((await ok('model-for', a, 'alpha')).snapshot.quick.active, 0)
    await apply(...pair)
    await apply('once')
    const canceled = hold('canceled')
    const stale = call('canceled')
    await canceled.ready
    await ok('policy', 'drain')
    canceled.release()
    await stale
    snap = await state()
    assert(snap.quick.active === 0 && !snap.quick.armed && snap.policy === 'drain')

    // Availability is reconsidered on completion, including limits spent by
    // another grant while the original request was waiting.
    await apply('once')
    const denied = hold('denied')
    const inflight = call('denied')
    await denied.ready
    await ok('daily-limit', b, '1')
    denied.release()
    await inflight
    snap = await state()
    assert(!snap.quick.armed && snap.quick.active === 1 && snap.quick.note && !snap.quick.second.ready)
    await ok('daily-limit', b, '0')
    await apply('once')
    const beforeLimit = calls.length
    await call('limit', { status: 429 })
    assert.equal(calls.length, beforeLimit + 1)
    await waiting()

    // The four real wire formats, including count endpoints and an HTTP-200
    // stream that ends before a completion. There is no replay on failure.
    await apply('save', c, 'main', b, 'main')
    await apply('once')
    await call('converted-chat')
    last(2, 'chat-model')
    assert.equal((await state()).quick.active, 2)
    const messages = { messages: [{ role: 'user', content: 'Hi' }], max_tokens: 16 }
    await apply('save', d, 'main', b, 'main')
    await apply('once')
    await call('count', { path: '/v1/messages/count_tokens', extra: messages })
    await waiting()
    await call('message', { path: '/v1/messages', extra: messages })
    last(3, 'message-model')
    assert.equal((await state()).quick.active, 2)
    const content = { contents: [{ role: 'user', parts: [{ text: 'Hi' }] }] }
    await apply('save', e, 'main', b, 'main')
    await apply('once')
    const root = '/v1beta/models/cartelink-main:'
    await call('count', { path: root + 'countTokens', extra: content })
    await waiting()
    await call('generate', { path: root + 'generateContent', extra: content })
    last(4, 'gemini-model')
    assert.equal((await state()).quick.active, 2)
    await apply('save', f, 'main', b, 'main')
    await apply('once')
    const beforeDrop = calls.length
    const drop = await call('drop', { stream: true })
    assert(drop.includes('response.output_text.delta') && !drop.includes('response.completed'))
    assert.equal(calls.length, beforeDrop + 1)
    await waiting()
    snap = await apply('clear')
    assert.equal(snap.quick.active, 0)
    assert(!snap.quick.armed && !snap.quick.first.account && !snap.quick.second.account)
    assert.equal(snap.policy, 'manual')
    // Restoring automatic routing while a request is away must not turn a
    // manual failure into a second provider call with different credentials.
    await apply('save', b, 'main', a, 'main')
    await apply('first')
    const beforeFailure = calls.length + lab.trace.length
    const failed = hold('late-failure')
    const transient = call('late-failure', { status: 503 })
    await failed.ready
    await ok('policy', 'round-robin')
    failed.release()
    await transient
    assert.equal(calls.length + lab.trace.length, beforeFailure + 1)
    assert.equal((await apply('clear')).policy, 'round-robin')
    for (const id of ['codex', 'claude', 'opencode']) {
      await ok('undo', id)
      await lab.original(id)
    }
    if (fault) throw fault
    console.log('PASS Quick switch • 4 formats, review, restart, isolated keys, roles, disabled models, limits, errors, incomplete SSE, concurrent and stale replies • ' + calls.length + ' localhost calls')
  }, { tiers: true })
} finally {
  for (const gate of gates.values()) gate.resume.resolve()
  if (provider.listening) await close(provider)
}
