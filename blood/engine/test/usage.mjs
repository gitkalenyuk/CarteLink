// Real Blood gateway, four loopback provider formats and disposable accounts.
// node blood/engine/test/usage.mjs [--cli path/to/CarteLink-CLI.exe]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const source = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'engine-dev')
const wires = ['responses', 'chat', 'anthropic', 'gemini']
const presets = ['custom', 'custom-compat', 'anthropic-native', 'gemini-native']
const keys = wires.map(() => 'fixture-' + randomBytes(20).toString('hex'))
const marker = 'ephemeral-' + randomBytes(12).toString('hex')
const fields = ['measured', 'input_tokens', 'output_tokens', 'cached_tokens', 'reasoning_tokens']
const totals = wires.map(() => [0, 0, 0, 0, 0])
const increments = [
  [1, 31, 17, 11, 6], [1, 29, 19, 5, 9], [1, 30, 18, 12, 0], [1, 32, 16, 7, 6]
]
const counts = {
  responses: { input_tokens: 31, input_tokens_details: { cached_tokens: 11, cache_write_tokens: 3 },
    output_tokens: 17, output_tokens_details: { reasoning_tokens: 6 }, total_tokens: 48 },
  chat: { prompt_tokens: 29, prompt_tokens_details: { cached_tokens: 5 }, prompt_cache_hit_tokens: 5,
    completion_tokens: 19, completion_tokens_details: { reasoning_tokens: 9 }, total_tokens: 48 },
  anthropic: { input_tokens: 14, cache_read_input_tokens: 12, cache_creation_input_tokens: 4, output_tokens: 18,
    cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 1 } },
  gemini: { promptTokenCount: 23, toolUsePromptTokenCount: 9, candidatesTokenCount: 10,
    thoughtsTokenCount: 6, cachedContentTokenCount: 7, totalTokenCount: 48 }
}
const routes = {
  responses: '/v1/responses', chat: '/v1/chat/completions', anthropic: '/v1/messages'
}
const seen = []
let mode = 'normal'
let fault
let cancelled = false

function request(client, model, stream) {
  const role = 'user'
  if (client === 'responses') return [routes[client], { model, input: marker, stream }]
  if (client === 'gemini') {
    const suffix = stream ? ':streamGenerateContent?alt=sse' : ':generateContent'
    return ['/v1beta/models/' + model + suffix, { contents: [{ role, parts: [{ text: marker }] }] }]
  }
  return [routes[client], { model, messages: [{ role, content: marker }], stream, max_tokens: 64 }]
}

async function reply(res, wire, stream) {
  const usage = counts[wire]
  const text = 'fixture-output'
  const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]
  const content = { role: 'model', parts: [{ text }] }
  const msg = { type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage }
  const finishReason = 'STOP'
  if (!stream) {
    const payload = {
      responses: { id: 'resp_test', object: 'response', status: 'completed', output, usage },
      chat: { choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage },
      anthropic: msg, gemini: { candidates: [{ content, finishReason }], usageMetadata: usage }
    }
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify(payload[wire]))
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  const frame = (type, body) => {
    if (type) res.write('event: ' + type + '\n')
    res.write('data: ' + JSON.stringify(type ? { type, ...body } : body) + '\n\n')
  }
  if (wire === 'responses') {
    frame('response.created', { response: { output: [], usage: null } })
    frame('response.output_text.delta', { delta: text })
    frame('response.completed', { response: { status: 'completed', output, usage } })
  } else if (wire === 'chat') {
    frame('', { choices: [{ delta: { content: text } }], usage: { prompt_tokens: 29, completion_tokens: 1 } })
    if (mode === 'cancel') {
      res.once('close', () => { cancelled = true })
      return
    }
    if (mode === 'late-failure') {
      frame('error', { error: { code: 'invalid_request_error', message: marker } })
      return res.end()
    }
    frame('', { choices: [{ delta: {}, finish_reason: 'stop' }] })
    frame('', { choices: [], usage })
    frame('', { choices: [], usage })
    res.write('data: [DONE]\n\n')
  } else if (wire === 'anthropic') {
    frame('message_start', { message: { ...msg, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } })
    frame('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
    frame('message_delta', { delta: {}, usage: { output_tokens: 4 } })
    frame('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 18 } })
    frame('message_stop', {})
  } else {
    frame('', { candidates: [{ content }], usageMetadata: { promptTokenCount: 23, candidatesTokenCount: 1 } })
    frame('', { candidates: [{ finishReason }] })
    await sleep(20)
    frame('', { usageMetadata: usage })
  }
  res.end()
}

const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1')
    const auth = req.headers.authorization?.replace(/^Bearer /, '') || req.headers['x-api-key'] || req.headers['x-goog-api-key']
    const index = keys.indexOf(auth)
    assert(index >= 0, 'Unknown synthetic account')
    const wire = wires[index]
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      raw += chunk
      assert(raw.length <= 16_777_216)
    }
    assert(raw.includes(marker))
    const body = JSON.parse(raw)
    const stream = wire === 'gemini' ? req.url.endsWith('?alt=sse') : !!body.stream
    if (wire !== 'gemini') assert.equal(body.model, 'meter-' + wire)
    seen.push(index)
    if (mode === 'fallback' && index === 0) {
      res.writeHead(429, { 'Retry-After': '60', 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: marker }, usage: counts.responses }))
    }
    if (mode === 'embeddings') {
      assert.equal(req.url, '/v1/embeddings')
      return res.end('{"data":[{"embedding":[0.25]}],"usage":{"prompt_tokens":23,"total_tokens":23}}')
    }
    if (mode === 'count') {
      assert.equal(req.url, '/v1/messages/count_tokens')
      return res.end('{"input_tokens":65}')
    }
    if (mode === 'missing') return res.end('{"output":[{"text":"usage","usage":{"input_tokens":12}}]}')
    if (mode === 'zero') return res.end('{"output":[],"usage":{"input_tokens":0,"output_tokens":0}}')
    if (mode === 'invalid') return res.end('{"output":[],"usage":{"input_tokens":"88","output_tokens":-1,"total_tokens":87}}')
    assert.equal(req.url, request(wire, 'meter-' + wire, stream)[0])
    await reply(res, wire, stream)
  } catch (error) {
    fault ||= error
    if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end('{"error":{"code":"fixture_error"}}')
  }
})

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'usage-'))
const home = path.join(root, 'clients')
const app = path.join(root, 'CarteLink-CLI.exe')
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(root, 'profile')
const accounts = []
let token = ''
let started = false
let connected = false

function cli(args, input = '') {
  const proc = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 30000, encoding: 'utf8' })
  if (proc.error) throw proc.error
  assert(proc.status === 0, 'CLI failed ' + args[0])
  assert([marker, token, ...keys].every(secret => !secret || !proc.stdout.includes(secret)), 'Client data appeared in UI state')
  const result = JSON.parse(proc.stdout)
  assert(result.ok)
  return result
}

function check(label, index = -1, increment) {
  if (increment) increment.forEach((value, i) => { totals[index][i] += value })
  const view = cli(['state']).snapshot
  const actual = accounts.map(id => {
    const row = view.accounts.find(row => row.id === id)
    return fields.map(field => row[field])
  })
  assert.deepEqual(actual, totals, 'Unexpected usage after ' + label)
}

// Client-facing counters must agree with the stored view, despite the
// different cache and reasoning conventions used by these APIs.
function checkClient(client, stream, payload, expected) {
  const frames = stream
    ? payload.split(/\r?\n/).filter(s => s.startsWith('data: ') && s !== 'data: [DONE]').map(s => JSON.parse(s.slice(6)))
    : [JSON.parse(payload)]
  const stats = {}
  for (const event of frames) {
    const body = event.response || event.message || event
    Object.assign(stats, body.usageMetadata || body.usage || {})
  }
  const [, input, output, cached, thinking] = expected
  if (client === 'responses') {
    assert.equal(stats.input_tokens, input)
    assert.equal(stats.output_tokens, output)
    assert.equal(stats.input_tokens_details.cached_tokens, cached)
    assert.equal(stats.output_tokens_details.reasoning_tokens, thinking)
  } else if (client === 'chat') {
    assert.equal(stats.prompt_tokens, input)
    assert.equal(stats.completion_tokens, output)
    assert.equal(stats.prompt_tokens_details.cached_tokens, cached)
    assert.equal(stats.completion_tokens_details.reasoning_tokens, thinking)
  } else if (client === 'anthropic') {
    assert.equal(stats.input_tokens + stats.cache_creation_input_tokens + stats.cache_read_input_tokens, input)
    assert.equal(stats.output_tokens, output)
    assert.equal(stats.cache_read_input_tokens, cached)
  } else {
    assert.equal(stats.promptTokenCount + stats.toolUsePromptTokenCount, input)
    assert.equal(stats.candidatesTokenCount + stats.thoughtsTokenCount, output)
    assert.equal(stats.cachedContentTokenCount, cached)
    assert.equal(stats.thoughtsTokenCount, thinking)
  }
}

try {
  await copyFile(source, app)
  await mkdir(env.CARTELINK_HOME)
  const base = 'http://127.0.0.1:' + await listen(provider)
  const reservation = tcpServer()
  const port = await listen(reservation)
  await new Promise(resolve => reservation.close(resolve))
  cli(['port', String(port)])
  for (const [i, wire] of wires.entries()) {
    const url = base + (wire === 'gemini' ? '/v1beta' : '/v1')
    const result = cli(['add-key', 'fixture ' + i, url, 'meter-' + wire, presets[i]], keys[i]).snapshot
    accounts.push(result.accounts.find(row => !accounts.includes(row.id)).id)
  }
  cli(['policy', 'drain'])
  const revision = cli(['preview', 'codex']).revision
  assert(revision)
  cli(['connect', 'codex', revision])
  connected = true
  const config = await readFile(path.join(home, '.codex/config.toml'), 'utf8')
  token = config.match(/^experimental_bearer_token\s*=\s*"([^"]+)"/m)?.[1]
  assert(token && !keys.includes(token))
  started = true
  cli(['start'])
  const post = ([route, body], signal = AbortSignal.timeout(6000)) =>
    fetch('http://127.0.0.1:' + port + route, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal
    })
  const send = async input => {
    const res = await post(input)
    const payload = await res.text()
    if (fault) throw fault
    assert.equal(res.status, 200, 'Gateway rejected case ' + mode)
    assert(!payload.includes(marker), 'Gateway exposed private telemetry')
    return payload
  }

  check('fresh accounts')
  let cases = 0
  for (const [index, wire] of wires.entries()) {
    for (const client of [wire, wire === 'responses' ? 'anthropic' : 'responses']) {
      for (const stream of [false, true]) {
        const payload = await send(request(client, 'meter-' + wire, stream))
        assert.equal(seen.at(-1), index)
        assert(payload.includes('fixture-output'))
        checkClient(client, stream, payload, increments[index])
        check([wire, client, stream].join('/'), index, increments[index])
        cases++
      }
    }
  }
  const concurrent = 8
  await Promise.all(Array.from({ length: concurrent }, (_, i) =>
    send(request('responses', 'meter-responses', i % 2 === 0))))
  check('parallel snapshots', 0, increments[0].map(value => value * concurrent))
  for (mode of ['missing', 'invalid', 'zero']) {
    await send(request('responses', 'meter-responses', false))
    check(mode, 0, mode === 'zero' ? [1, 0, 0, 0, 0] : undefined)
  }
  mode = 'embeddings'
  await send(['/v1/embeddings', { model: 'meter-responses', input: marker }])
  check(mode, 0, [1, 23, 0, 0, 0])
  mode = 'count'
  await send(['/v1/messages/count_tokens', { model: 'meter-anthropic', messages: [{ role: 'user', content: marker }] }])
  check(mode)
  mode = 'cancel'
  const controller = new AbortController()
  const partial = await post(request('chat', 'meter-chat', true), AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]))
  assert.equal(partial.status, 200)
  assert(!(await partial.body.getReader().read()).done)
  controller.abort()
  for (let waited = 0; waited < 60 && !cancelled; waited++) await sleep(50)
  assert(cancelled, 'Provider was not cancelled')
  check(mode)
  mode = 'late-failure'
  const late = await send(request('chat', 'meter-chat', true))
  assert(late.includes('cartelink_error'))
  check(mode)
  mode = 'fallback'
  cli(['choose', accounts[0]])
  await send(request('responses', 'cartelink-main', false))
  assert.deepEqual(seen.slice(-2), [0, 1])
  check(mode, 1, increments[1])
  cli(['stop'])
  started = false
  check('persisted counters')
  cli(['undo', 'codex'])
  connected = false
  console.log(JSON.stringify({ cases, concurrent, cancelled, providerAttempts: seen.length, fields, totals, ok: true }))
} finally {
  try {
    if (started) cli(['stop'])
    if (connected) cli(['undo', 'codex'])
  } finally {
    provider.closeAllConnections()
    if (provider.listening) await new Promise(resolve => provider.close(resolve))
    const actual = await realpath(root)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('usage-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  }
}
