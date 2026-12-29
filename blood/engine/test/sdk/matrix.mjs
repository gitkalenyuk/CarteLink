// Started only by run.mjs in a fresh test directory without inherited API keys.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer, Socket } from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { sendProviderReply } from '../wire-fixtures.mjs'
import { transcript } from '../tool-wire.mjs'
import { makeClients } from './clients.mjs'

const root = await realpath(process.cwd())
const scratch = await realpath(fileURLToPath(new URL('../../../../target/sdk-dev/', import.meta.url)))
assert(path.dirname(root) === scratch && path.basename(root).startsWith('sdk-run-'))
assert.equal(await realpath(process.env.CARTELINK_HOME), path.join(root, 'profile'))
assert.equal(await realpath(process.env.CARTELINK_CLIENT_HOME), path.join(root, 'home'))
const app = path.join(root, 'CarteLink-CLI.exe')
const configs = [
  ['responses', 'opencode-gpt', '/v1'],
  ['chat', 'custom-compat', '/v1'],
  ['anthropic', 'anthropic-native', '/v1'],
  ['gemini', 'gemini-native', '/v1beta']
]
const model = 'fixture-model'
const unique = () => 'sdk-' + randomBytes(15).toString('hex')
const prompt = unique()
const diagnostic = unique()
const keys = [unique(), unique()]
const ids = []
const issued = []
const observed = []
const totals = { catalogReads: 0, toolLoops: 0, streamLoops: 0, parallelLoops: 0, client429: 0, recovery429: 0, streamErrors: 0 }
const versions = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).dependencies
let token = ''
let connected = false
let started = false
let scenario, failure, upstream, endpoint
let step = 'startup'

function clean(data) {
  return [token, ...keys, diagnostic, prompt].every(value => !value || !data.includes(value))
}

function cli(args, input = '') {
  const result = spawnSync(app, args, { cwd: root, windowsHide: true, input, timeout: 30000, encoding: 'utf8' })
  if (result.error) throw result.error
  assert(clean(result.stdout + result.stderr), 'Private values appeared in application state')
  const parsed = JSON.parse(result.stdout)
  assert(result.status === 0 && parsed.ok, 'Command failed ' + args[0] + ' ' + parsed.message)
  return parsed
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

function wireOf(url) {
  if (url === '/v1/responses') return 'responses'
  if (url === '/v1/chat/completions') return 'chat'
  if (url === '/v1/messages') return 'anthropic'
  if (url.startsWith('/v1beta/models/' + model + ':')) return 'gemini'
  assert.fail('Unexpected provider endpoint')
}

function verifyBody(wire, body, expected) {
  const tools = body.tools || []
  const fn = wire === 'gemini' ? tools[0]?.functionDeclarations?.[0] : wire === 'chat' ? tools[0]?.function : tools[0]
  assert.equal(fn?.name, 'forecast')
  const schema = fn.parameters || fn.parametersJsonSchema || fn.input_schema
  assert.equal(schema.properties.city.type, 'string')
  assert.deepEqual(schema.required, ['city'])
  const history = transcript(wire, body)
  if (expected.phase !== 'followup') return assert.equal(history.length, 0)
  const { calls } = expected.turn
  assert.equal(history.length, calls.length * 2)
  for (const [i, call] of calls.entries()) {
    assert.equal(history[i].name, 'forecast')
    assert.equal(history[i].id, call.id)
    assert.deepEqual(history[i].args, call.args)
    const result = history[calls.length + i]
    assert.equal(result.id, call.id)
    assert(result.output.includes(call.result.trace))
    assert(result.output.includes(call.result.weather))
  }
  if (wire === 'gemini') {
    const part = body.contents.flatMap(item => item.parts).find(item => item.functionCall)
    assert.equal(part.thoughtSignature, 'fixture-signature')
  }
}

function parallelTools(res) {
  const base = { id: 'chat-completion-2', model, object: 'chat.completion.chunk', created: 1 }
  const cities = ['Львів', 'Київ']
  const fragment = (index, start) => ({
    index, ...(start ? { id: 'call_' + index, type: 'function' } : {}),
    function: start ? { name: 'forecast', arguments: '{"city":' } : { arguments: JSON.stringify(cities[index]) + '}' }
  })
  const send = payload => res.write('data: ' + JSON.stringify({ ...base, ...payload }) + '\n\n')
  const delta = (value, reason = null) => send({ choices: [{ index: 0, delta: value, finish_reason: reason }] })
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  delta({ role: 'assistant', content: null })
  delta({ tool_calls: [fragment(0, true), fragment(1, true)] })
  delta({ tool_calls: [fragment(1, false), fragment(0, false)] })
  delta({}, 'tool_calls')
  send({ choices: [], usage: { prompt_tokens: 31, completion_tokens: 7, total_tokens: 38 } })
  res.end('data: [DONE]\n\n')
}

async function interrupted(wire, res, message) {
  // Give each SDK the same valid first text fragments used in the success
  // tests, then end with an in-band limit instead of a completion.
  const chunks = []
  sendProviderReply(wire, true, { writeHead() {}, write(data) { chunks.push(data) }, end() {} })
  const count = { responses: 4, chat: 2, anthropic: 3, gemini: 1 }[wire]
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Retry-After': '37' })
  res.write(chunks.slice(0, count).join(''))
  await sleep(20)
  const error = { code: 429, type: 'rate_limit_error', message }
  res.end('event: error\ndata: ' + JSON.stringify({ type: 'error', error }) + '\n\n')
}

const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    assert.equal(req.socket.remoteAddress, '127.0.0.1')
    const { wire, stream, phase } = scenario
    assert.equal(wireOf(req.url), wire)
    const auth = req.headers['x-api-key'] || req.headers['x-goog-api-key'] || req.headers.authorization?.slice(7)
    const key = keys.indexOf(auth)
    assert(key >= 0 && !JSON.stringify(req.headers).includes(token), 'Wrong provider credential')
    let raw = ''
    for await (const chunk of req) raw += chunk
    assert(raw.includes(prompt), 'Missing earlier message')
    assert(!raw.includes(token) && keys.every(value => !raw.includes(value)), 'Credentials in request body')
    assert(raw.includes('локальну тестову таблицю'), 'Missing system instruction')
    const body = JSON.parse(raw)
    if (wire !== 'gemini') assert.equal(body.model, model)
    assert.equal(wire === 'gemini' ? req.url.includes(':streamGenerateContent') : Boolean(body.stream), stream)
    verifyBody(wire, body, scenario)
    observed.push(key)
    const message = [diagnostic, prompt, auth].join(' ')
    if (phase === 'parallel') return parallelTools(res)
    if (phase === 'late') return await interrupted(wire, res, message)
    if (phase === 'manual' || (phase === 'retry' && key === 0)) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '37' })
      return res.end(JSON.stringify({ error: { code: 429, message } }))
    }
    sendProviderReply(wire, stream, res, phase === 'first' ? '' : 'SDK_OK')
  } catch (error) {
    failure = error
    if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end('{"error":{"code":"invalid_request_error"}}')
  }
})

function isolatedFetch(port) {
  const send = globalThis.fetch.bind(globalThis)
  // Reject any secondary transport used by an SDK outside the gateway.
  const connect = Socket.prototype.connect
  Socket.prototype.connect = function (...args) {
    const opt = Array.isArray(args[0]) ? args[0][0] : args[0]
    assert(opt.host === '127.0.0.1' && Number(opt.port) === port, 'Blocked non-gateway socket')
    return connect.apply(this, args)
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(input.url || input)
    assert(url.origin === endpoint && !url.username && !url.password, 'Blocked non-gateway HTTP request')
    const reply = await send(input, { ...init, redirect: 'error' })
    const record = { status: reply.status, pause: reply.headers.get('retry-after'), chunks: [] }
    issued.push(record)
    // The OpenAI client aborts its fetch immediately on a stream error. A
    // detached clone can miss the final event, so inspect the actual bytes
    // as the SDK reads them without changing chunk contents or event order.
    const observed = reply.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        record.chunks.push(Buffer.from(chunk))
        controller.enqueue(chunk)
      }
    }))
    return new Response(observed, reply)
  }
  return globalThis.fetch
}

function configure(config, account = 0, rotate = false) {
  const [wire, preset, suffix] = config
  if (rotate) keys[account] = unique()
  const url = upstream + suffix
  const args = ['fixture ' + account, url, model, preset]
  const command = ids[account] ? ['edit-key', ids[account], ...args] : ['add-key', ...args]
  const { accounts } = cli(command, keys[account]).snapshot
  const profile = accounts.find(row => row.name === args[0])
  assert(profile && profile.base === url && profile.preset === preset, 'Profile must use its synthetic loopback URL')
  assert.equal(profile.kind, { responses: 'api', chat: 'compat', anthropic: 'anthropic', gemini: 'gemini' }[wire])
  ids[account] = profile.id
}

function exerciseTools(first, parallel = false) {
  const cities = parallel ? ['Львів', 'Київ'] : ['Львів']
  assert.deepEqual(first.calls, cities.map((city, i) => ({
    id: parallel ? 'call_' + i : 'call_next', name: 'forecast', args: { city }
  })))
  // No shell, file access or dynamically selected operation. Only this
  // deterministic lookup is callable by our synthetic provider.
  const forecast = new Map([['Львів', 'Сонячно'], ['Київ', 'Вітряно']])
  return { history: first.history, calls: first.calls.map(call => ({
    ...call, result: { weather: forecast.get(call.args.city), trace: unique() }
  })) }
}

async function invoke(sdk, client, wire, stream, phase, turn) {
  step = [client, wire, stream ? 'SSE' : 'JSON', phase].join('/')
  scenario = { wire, stream, phase, turn }
  const start = observed.length
  const calls = issued.length
  let value, error
  try { value = await sdk[client](prompt, stream, turn, phase === 'parallel') } catch (caught) { error = caught }
  if (failure) throw failure
  if (error && phase !== 'manual' && phase !== 'late') throw error
  assert.equal(issued.length, calls + 1, 'The SDK retried independently')
  const record = issued.at(-1)
  const raw = Buffer.concat(record.chunks).toString('utf8')
  assert(raw && clean(raw), 'Gateway exposed private data')
  assert.deepEqual(observed.slice(start), phase === 'retry' ? [0, 1] : [0], 'Unexpected provider attempts')
  if (phase === 'manual' || phase === 'late') {
    assert(error && error.code !== 'ERR_ASSERTION', 'SDK did not signal the limit')
    assert(clean(String(error)) && clean(JSON.stringify(error)), 'SDK exposed private diagnostics')
    if (phase === 'manual') {
      assert.equal(record.status, 429)
      assert.equal(record.pause, '37')
      assert.equal(error.status, 429)
    } else {
      assert.equal(record.status, 200)
      assert(raw.includes('429'), 'SDK did not receive the terminal rate limit')
      assert(/429|limit|capacity|cooldown/i.test([error.code, error.status, error.error?.code, error.message].join(' ')),
        'SDK did not expose a meaningful stream error')
    }
    return
  }
  assert.equal(record.status, 200)
  assert.deepEqual(value.usage, [31, 7])
  assert.equal(value.text, phase === 'parallel' ? '' : phase === 'first' ? 'Готово.' : 'SDK_OK')
  if (phase !== 'first' && phase !== 'parallel') assert.deepEqual(value.calls, [])
  return value
}

try {
  upstream = 'http://127.0.0.1:' + await listen(provider)
  const reservation = tcpServer()
  const port = await listen(reservation)
  await new Promise(resolve => reservation.close(resolve))
  endpoint = 'http://127.0.0.1:' + port
  cli(['port', String(port)])
  configure(configs[0])
  configure(configs[0], 1)
  cli(['policy', 'manual'])
  cli(['choose', ids[0]])
  const revision = cli(['preview', 'codex']).revision
  cli(['connect', 'codex', revision])
  connected = true
  const file = await readFile(path.join(process.env.CARTELINK_CLIENT_HOME, '.codex/config.toml'), 'utf8')
  token = file.match(/^experimental_bearer_token\s*=\s*"([^"]+)"/m)?.[1]
  assert(token && !keys.includes(token))
  started = true
  cli(['start'])
  const { sdk, catalog } = makeClients(endpoint, token, isolatedFetch(port))
  step = 'local model catalog'
  await catalog()
  assert.equal(observed.length, 0)
  assert.equal(issued.length, 6)
  totals.catalogReads = issued.length
  for (const config of configs) {
    configure(config)
    for (const client of Object.keys(sdk)) {
      for (const stream of [false, true]) {
        const first = await invoke(sdk, client, config[0], stream, 'first')
        const turn = exerciseTools(first)
        await invoke(sdk, client, config[0], stream, 'followup', turn)
        totals.toolLoops++
        if (stream) totals.streamLoops++
      }
      if (config[0] === 'chat') {
        const first = await invoke(sdk, client, 'chat', true, 'parallel')
        await invoke(sdk, client, 'chat', true, 'followup', exerciseTools(first, true))
        totals.parallelLoops++
      }
    }
  }
  for (const config of configs) {
    const [wire] = config
    configure(config, 1, true)
    for (const phase of ['manual', 'retry', 'late']) {
      configure(config, 0, true)
      cli(['policy', phase === 'manual' ? 'manual' : 'drain'])
      cli(['choose', ids[0]])
      await invoke(sdk, wire, wire, phase !== 'manual', phase)
      const row = cli(['state']).snapshot.accounts.find(item => item.id === ids[0])
      assert.equal(row.status, 429)
      assert(row.cooldown >= 34 && row.cooldown <= 37)
      if (phase === 'manual') totals.client429++
      if (phase === 'retry') totals.recovery429++
      if (phase === 'late') totals.streamErrors++
    }
  }
  console.log(JSON.stringify({ ok: true, versions, ...totals, sdkRequests: issued.length, providerAttempts: observed.length }))
} catch (error) {
  const reason = String(error.message || error)
  console.error(JSON.stringify({ step, error: error.name, issue: clean(reason) ? reason.slice(0, 460) : 'Private details redacted' }))
  process.exitCode = 1
} finally {
  try {
    if (started) cli(['stop'])
    if (connected) cli(['undo', 'codex'])
  } finally {
    provider.closeAllConnections()
    if (provider.listening) await new Promise(resolve => provider.close(resolve))
  }
}
