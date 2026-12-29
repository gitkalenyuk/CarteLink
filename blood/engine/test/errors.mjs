// Real Blood executable and two disposable loopback providers. No client
// process is launched. The only prompts and credentials are synthetic.
// node blood/engine/test/errors.mjs [--cli path/to/CarteLink-CLI.exe]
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
import { sendProviderReply } from './wire-fixtures.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const source = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'engine-dev')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'errors-'))
const home = path.join(root, 'clients')
const app = path.join(root, 'CarteLink-CLI.exe')
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(root, 'profile')
env.PATH = path.join(env.SystemRoot, 'System32')
const wires = ['responses', 'chat', 'anthropic', 'gemini']
const presets = ['custom', 'custom-compat', 'anthropic-native', 'gemini-native']
const salt = () => 'synthetic-' + randomBytes(16).toString('hex')
const prompt = salt()
const alternateKey = salt()
const model = 'cartelink-main'
const text = 'safe-chunk'
const refusal = 'The model declines this request.'
const seen = []
const faults = []
let token = ''
let activeKey = salt()
let connected = false
let started = false
let primary, upstream, endpoint, scenario
let policy = ''
let cases = 0

function clean(value) {
  return [prompt, alternateKey, activeKey, token].every(secret => !secret || !value.includes(secret))
}

function cli(args, input = '') {
  const proc = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 30000, encoding: 'utf8' })
  if (proc.error) throw proc.error
  assert(proc.status === 0, 'CLI failed ' + args[0])
  assert(clean(proc.stdout + proc.stderr), 'Sensitive fixture data in UI state')
  const result = JSON.parse(proc.stdout)
  assert(result.ok)
  return result
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

function request(client, stream) {
  if (client === 'responses') return ['/v1/responses', { model, stream, input: prompt }]
  if (client === 'gemini') return ['/v1beta/models/' + model + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent'),
    { contents: [{ role: 'user', parts: [{ text: prompt }] }] }]
  return [client === 'chat' ? '/v1/chat/completions' : '/v1/messages',
    { model, stream, max_tokens: 80, messages: [{ role: 'user', content: prompt }] }]
}

const usage = { input_tokens: 15, output_tokens: 7, prompt_tokens: 15, completion_tokens: 7 }
const usageMetadata = { promptTokenCount: 15, candidatesTokenCount: 7 }

function event(name, node) {
  return (name ? 'event: ' + name + '\r\n' : '') + 'data: ' + JSON.stringify(node) + '\r\n\r\n'
}
function preface(wire) {
  if (wire === 'responses') return event('response.output_text.delta', { type: 'response.output_text.delta', delta: text })
  if (wire === 'chat') return event('', { choices: [{ index: 0, delta: { content: text } }], usage })
  if (wire === 'anthropic') return event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  return event('', { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'FINISH_REASON_UNSPECIFIED' }], usageMetadata })
}
function bufferedCall(wire) {
  const name = 'read_fixture', id = 'call_fixture'
  if (wire === 'responses') return event('response.output_item.added', {
    type: 'response.output_item.added', output_index: 0,
    item: { type: 'function_call', call_id: id, name, arguments: '', status: 'in_progress' }
  })
  if (wire === 'chat') return event('', { choices: [{ index: 0, delta: { tool_calls: [
    { index: 0, id, type: 'function', function: { name, arguments: '{"key":' } }
  ] }, finish_reason: null }] })
  if (wire === 'anthropic') return event('content_block_start', { type: 'content_block_start', index: 0,
    content_block: { type: 'tool_use', id, name, input: {} } })
  return event('', { candidates: [{ content: { role: 'model', parts: [
    { functionCall: { id, name, args: { key: 'one' } } }
  ] } }] })
}

// The provider has acknowledged the request, without producing output.
function setupEvent(wire) {
  if (wire === 'responses') return event('response.created', {
    type: 'response.created', response: { status: 'in_progress', output: [] }
  })
  if (wire === 'chat') return event('', { choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
  if (wire === 'anthropic') return event('message_start', { type: 'message_start',
    message: { role: 'assistant', content: [], usage: { input_tokens: 0, output_tokens: 0 } } })
  return event('', { candidates: [], usageMetadata: { candidatesTokenCount: 0 } })
}

function limit(wire, stream, message) {
  const error = { code: 'rate_limit_exceeded', message, retry_after_ms: 2300 }
  if (wire === 'responses') {
    const response = { status: 'failed', error, output: [], usage }
    return stream ? { type: 'response.failed', response } : response
  }
  if (wire === 'chat') return { error, choices: [{ finish_reason: 'error', delta: {} }], usage }
  if (wire === 'anthropic') return { type: 'error', error: { type: 'rate_limit_error', message, retry_after: 3 }, usage }
  return { error: { code: 429, message, status: 'RESOURCE_EXHAUSTED', details: [
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '2.30s' }
  ] }, usageMetadata }
}
function rejection(wire, stream) {
  if (wire === 'chat') {
    const message = { role: 'assistant', content: null, refusal }
    if (!stream) return { choices: [{ message, finish_reason: 'stop' }] }
    return event('', { choices: [{ delta: { refusal }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'
  }
  if (wire === 'responses') {
    const response = { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal }] }] }
    if (!stream) return response
    return event('response.refusal.done', { type: 'response.refusal.done', refusal }) +
      event('response.completed', { type: 'response.completed', response })
  }
  if (!stream) return { type: 'message', stop_reason: 'refusal', role: 'assistant', content: [] }
  return event('message_delta', { type: 'message_delta', delta: { stop_reason: 'refusal' } }) +
    event('message_stop', { type: 'message_stop' })
}
function partialReply(wire) {
  const message = { role: 'assistant', content: text }
  if (wire === 'chat') return { choices: [{ message, finish_reason: 'length' }], usage }
  if (wire === 'responses') return { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], usage }
  if (wire === 'anthropic') return { type: 'message', stop_reason: 'max_tokens', role: 'assistant', content: [{ type: 'text', text }], usage }
  return { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'MAX_TOKENS' }], usageMetadata }
}

let providerFault = false
const provider = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const auth = req.headers['x-api-key'] || req.headers['x-goog-api-key'] || req.headers.authorization?.slice(7)
    assert(auth === activeKey || auth === alternateKey)
    assert(raw.includes(prompt))
    const { wire, stream, late, shape, name, hold, cutoff, refused, header, json, reset } = scenario
    const alternate = auth === alternateKey
    seen.push(alternate ? 'alternate' : 'primary')
    if (alternate) return sendProviderReply(req.url.includes('chat/completions') ? 'chat' : 'responses', stream, res, 'alternate-ok')
    const sse = Boolean(stream || scenario.buffered) && !json
    const privateText = [token, activeKey, prompt].join(' ')
    const body = refused ? rejection(wire, sse) : shape ? shape(privateText) : limit(wire, sse, privateText)
    const headers = { 'Content-Type': sse ? 'text/event-stream; charset=utf-8' : 'application/json' }
    if (header) headers['Retry-After'] = String(header)
    if (scenario.quota) {
      headers['x-ratelimit-remaining-requests'] = '0'
      headers['x-ratelimit-reset-requests'] = scenario.quota + 's'
    }
    res.writeHead(200, headers)
    if (scenario.truncated) {
      // The first HTTP 200 payload ends during an output token. No complete
      // event has reached CarteLink, but another POST could duplicate work.
      const piece = sse ? 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"'
        : '{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"'
      res.write(piece + privateText)
      await sleep(80)
      return scenario.truncated === 'reset' ? res.destroy() : res.end()
    }
    if (!sse) return res.end(JSON.stringify(body))
    if (scenario.buffered) {
      const first = scenario.buffered === 'tool' ? bufferedCall(wire) : scenario.buffered === 'setup'
        ? setupEvent(wire) : scenario.buffered === 'server'
        ? event('response.web_search_call.in_progress', { type: 'response.web_search_call.in_progress', output_index: 0 })
        : preface(wire)
      res.write(first)
      await sleep(12)
      if (scenario.endEarly) return res.end()
    }
    if (late || hold || cutoff || reset) {
      res.write(preface(wire))
      if (hold) {
        res.on('close', () => { scenario.closed = true })
        return
      }
      await sleep(reset ? 80 : 20)
      if (reset) return res.destroy()
      if (cutoff) return res.end()
    }
    const frame = typeof body === 'string' ? body : event(name ?? (wire === 'responses' || wire === 'anthropic' ? body.type : ''), body)
    // Keep an error split across network writes, including malformed EOF.
    const middle = Math.floor(frame.length / 2)
    res.write(frame.slice(0, middle))
    await sleep(8)
    res.end(frame.slice(middle))
  } catch {
    providerFault = true
    res.destroy()
  }
})

function selected(snapshot) {
  return snapshot.accounts.find(row => row.id === primary)
}
function check(condition, label) {
  if (!condition) faults.push(scenario.label + ' ' + label)
}

async function run(label, wire, options = {}) {
  const stream = Boolean(options.stream || options.late || options.cutoff || options.hold || options.reset)
  const client = options.bridge ? (wire === 'responses' ? 'anthropic' : 'responses') : wire
  const auto = Boolean(options.auto || options.buffered || options.fallback || options.late || options.cutoff ||
    options.hold || options.refused || options.blocked || options.reset)
  const expected = options.status ?? (options.refused || options.partial ? 200 : options.blocked ? 400 : options.cutoff || options.reset ? 502 : 429)
  scenario = { wire, stream, ...options, label }
  const nextPolicy = auto ? 'drain' : 'manual'
  if (nextPolicy !== policy) cli(['policy', policy = nextPolicy])
  activeKey = salt()
  const base = upstream + (wire === 'gemini' ? '/v1beta' : '/v1')
  cli(['edit-key', primary, 'primary', base, 'fixture-model', presets[wires.indexOf(wire)]], activeKey)
  const before = selected(cli(['choose', primary]).snapshot)
  const count = seen.length
  const [route, body] = request(client, stream)
  const controller = new AbortController()
  const res = await fetch(endpoint + route, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
  })
  cases++
  if (options.hold) {
    await res.body.getReader().read()
    controller.abort()
    for (let n = 0; n < 60 && !scenario.closed; n++) await sleep(40)
    check(scenario.closed, 'provider socket still open')
  } else {
    const data = await res.text()
    check(clean(data), 'provider payload exposed')
    if (options.late || options.cutoff || options.reset) {
      check(res.status === 200 && data.includes(text), 'lost earlier output')
      const frames = data.split(/\r?\n/).filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)))
      const last = frames.at(-1)
      check(Number(last?.error?.code) === expected && Boolean(last.error.message), 'missing terminal error')
      if (expected === 429) check(last?.error?.retry_after === (options.header || 3), 'missing terminal cooldown')
      if (client === 'responses') check(last?.type === 'error' && typeof last.code === 'string' && Number.isInteger(last.sequence_number), 'invalid Responses error')
      if (client === 'gemini') check(Boolean(last?.error?.status), 'missing Google error status')
      check(!data.includes('[DONE]') && !data.includes('response.completed') && !data.includes('message_stop'), 'false terminal success')
    } else if (options.limitedCall) {
      check(res.status === 200 && data.includes(text) && data.includes('response.incomplete'), 'lost output limit or earlier text')
      check(!data.includes('function_call') && !data.includes('read_fixture'), 'emitted a partial tool call')
    } else if (options.refused) {
      check(res.status === 200 && (wire === 'anthropic' ? /declined|refusal/i.test(data) : data.includes(refusal)), 'lost model refusal')
    } else if (options.partial) {
      const partial = JSON.parse(data)
      check(res.status === 200 && data.includes(text), 'lost partial answer')
      check(client === 'anthropic' ? partial.stop_reason === 'max_tokens' : partial.status === 'incomplete', 'lost output token limit')
    } else if (options.fallback) {
      const output = stream && client === 'chat' ? data.split(/\r?\n/).filter(line => line.startsWith('data: {'))
        .map(line => JSON.parse(line.slice(6)).choices?.[0]?.delta?.content || '').join('') : data
      check(res.status === 200 && output.includes('alternate-ok'), 'missing alternate reply')
    } else {
      check(res.status === expected, 'expected HTTP ' + expected + ' got ' + res.status)
      if (res.status === expected) check(JSON.parse(data).error?.message?.length > 8, 'missing safe message')
      if (expected === 429) check(Number(res.headers.get('retry-after')) === (options.header || options.quota || 3), 'wrong Retry-After')
      if (options.quota && expected !== 429) check(!res.headers.has('retry-after'), 'unrelated quota applied')
    }
  }
  assert(!providerFault, 'Fixture rejected provider request')
  check(seen.slice(count).join(',') === (options.fallback ? 'primary,alternate' : 'primary'), 'wrong attempt sequence')
  const snapshot = cli(['state']).snapshot
  const after = selected(snapshot)
  check(after.requests === before.requests + 1, 'wrong request count')
  if (!options.hold) {
    // WinHTTP can report a peer reset as an aborted read (0), or a clean EOF
    // with an incomplete provider stream (502). Neither is a success.
    const reset = options.reset || options.truncated === 'reset'
    check(after.status === expected || (reset && after.status === 0), 'wrong account status ' + after.status)
    check(snapshot.recent.filter(row => row.account === primary).at(-1)?.status === after.status, 'wrong history outcome')
    check(after.failures === before.failures + (expected === 200 ? 0 : 1), 'wrong failure count')
    if (expected === 429) {
      const seconds = options.header || options.quota || 3
      check(after.cooldown >= seconds - 1 && after.cooldown <= seconds, 'wrong cooldown')
    }
  }
  if (expected !== 200 || options.hold) check(after.measured === before.measured, 'failure charged usage')
}

try {
  await copyFile(source, app)
  await mkdir(env.CARTELINK_HOME)
  upstream = 'http://127.0.0.1:' + await listen(provider)
  const reservation = tcpServer()
  const port = await listen(reservation)
  await new Promise(resolve => reservation.close(resolve))
  endpoint = 'http://127.0.0.1:' + port
  cli(['port', String(port)])
  primary = cli(['add-key', 'primary', upstream + '/v1', 'fixture-model', 'custom'], activeKey).snapshot.accounts[0].id
  cli(['add-key', 'alternate', upstream + '/v1', 'fixture-model', 'custom'], alternateKey)
  cli(['activity', 'on'])
  const revision = cli(['preview', 'codex']).revision
  cli(['connect', 'codex', revision])
  connected = true
  const config = await readFile(path.join(home, '.codex/config.toml'), 'utf8')
  token = config.match(/^experimental_bearer_token\s*=\s*"([^"]+)"/m)?.[1]
  assert(token && ![activeKey, alternateKey].includes(token))
  started = true
  cli(['start'])
  for (const wire of wires) {
    for (const bridge of [false, true]) {
      const label = wire + (bridge ? '/translated' : '/native')
      await run(label + '/json', wire, { bridge, header: 37 })
      await run(label + '/early', wire, { bridge, stream: true })
      await run(label + '/late', wire, { bridge, late: true, header: 37 })
      await run(label + '/cutoff', wire, { bridge, cutoff: true })
    }
    await run(wire + '/retry', wire, { stream: true, fallback: true })
    await run(wire + '/json-retry', wire, { fallback: true })
    await run(wire + '/output-limit', wire, { bridge: true, partial: true, shape: () => partialReply(wire) })
    await run(wire + '/reset', wire, { reset: true })
    await run(wire + '/cancel', wire, { hold: true })
    if (wire !== 'gemini') {
      await run(wire + '/refusal', wire, { bridge: true, refused: true })
      await run(wire + '/stream-refusal', wire, { bridge: true, stream: true, refused: true })
    }
    await run(wire + '/tool-limit', wire, { stream: true, bridge: true, buffered: 'tool' })
    await run(wire + '/tool-cutoff', wire, { stream: true, bridge: true, buffered: 'tool', endEarly: true, status: 502 })
    await run(wire + '/text-buffered', wire, { buffered: 'text' })
    await run(wire + '/setup-retry', wire, { stream: true, bridge: true, buffered: 'setup', fallback: true })
  }
  for (const stream of [false, true]) {
    const name = stream ? 'sse' : 'json'
    for (const truncated of ['end', 'reset']) {
      await run('responses/truncated-' + name + '-' + truncated, 'responses', { stream, truncated, auto: true, status: 502 })
    }
    await run('responses/output-in-error-' + name, 'responses', { stream, auto: true, shape: message => {
      const body = limit('responses', stream, message)
      const response = stream ? body.response : body
      response.output = [{ type: 'web_search_call', id: 'tool_fixture', status: 'completed' }]
      return body
    } })
  }
  await run('responses/hosted-tool', 'responses', { stream: true, bridge: true, buffered: 'server' })
  await run('chat/failed-conversion', 'chat', { bridge: true, auto: true, status: 502, shape: () => ({
    choices: [{ message: { tool_calls: [{ id: 'one', type: 'function', function: { arguments: '{}' } }] },
      finish_reason: 'tool_calls' }]
  }) })
  const invoke = (index, id, args = '{"section":"north"}') => ({ index, type: 'function', id,
    function: { name: 'read_fixture', arguments: args } })
  const delta = calls => event('', { choices: [{ index: 0, delta: { tool_calls: calls }, finish_reason: null }] })
  const stop = reason => event('', { choices: [{ index: 0, delta: {}, finish_reason: reason }] }) + 'data: [DONE]\n\n'
  await run('chat/duplicate-id', 'chat', { stream: true, bridge: true, auto: true, status: 502,
    shape: () => delta([invoke(0, 'same'), invoke(1, 'same')]) + stop('tool_calls') })
  await run('chat/conflicting-id', 'chat', { stream: true, bridge: true, auto: true, status: 502,
    shape: () => delta([invoke(0, 'one', '{"section":')]) + delta([invoke(0, 'two', '"north"}')]) + stop('tool_calls') })
  await run('chat/invalid-arguments', 'chat', { stream: true, bridge: true, auto: true, status: 502,
    shape: () => delta([invoke(0, 'one', '{"section":"nor')]) + stop('tool_calls') })
  await run('chat/truncated-input', 'chat', { stream: true, bridge: true, auto: true, limitedCall: true, status: 200,
    shape: () => preface('chat') + delta([invoke(0, 'one', '{"section":"nor')]) + stop('length') })
  await run('responses/wrapped', 'responses', { stream: true, shape: message => ({
    type: 'response.done', response: { status: 'failed', error: { code: 'rate_limit_exceeded', retry_after: 3, message }, output: [], usage }
  }) })
  await run('responses/cancelled', 'responses', { status: 502, shape: message => ({ status: 'cancelled', output: [], message, usage }) })
  await run('chat/choice', 'chat', { shape: message => ({
    choices: [{ error: { code: '429', message, retry_after: 3 }, finish_reason: 'error' }], usage
  }) })
  await run('chat/filter', 'chat', { blocked: true, bridge: true, shape: message => ({
    choices: [{ message: { content: null }, finish_reason: 'content_filter', detail: message }], usage
  }) })
  await run('anthropic/named', 'anthropic', { stream: true, name: 'error',
    shape: message => ({ type: 'rate_limit_error', message, retry_after: 3 }) })
  await run('gemini/feedback', 'gemini', { stream: true, blocked: true,
    shape: blockReasonMessage => ({ promptFeedback: { blockReason: 'SAFETY', blockReasonMessage }, usageMetadata }) })
  await run('gemini/safety', 'gemini', { blocked: true,
    shape: finishMessage => ({ candidates: [{ finishReason: 'SAFETY', finishMessage }], usageMetadata }) })
  await run('gemini/bridge-block', 'gemini', { late: true, bridge: true, blocked: true,
    shape: finishMessage => ({ candidates: [{ finishReason: 'RECITATION', finishMessage }], usageMetadata }) })
  await run('chat/json-on-stream', 'chat', { stream: true, json: true })
  await run('chat/no-choices', 'chat', { bridge: true, status: 502, shape: () => ({ choices: [], usage }) })
  await run('chat/no-events', 'chat', { stream: true, status: 502, shape: () => 'data: [DONE]\n\n' })
  await run('chat/usage-only', 'chat', { bridge: true, stream: true, status: 502,
    shape: () => event('', { choices: [], usage }) + 'data: [DONE]\n\n' })
  await run('chat/invalid-tool', 'chat', { bridge: true, status: 502,
    shape: () => ({ choices: [{ message: { tool_calls: [{ function: { arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage }) })
  await run('chat/late-choice', 'chat', { late: true, status: 401,
    shape: message => ({ choices: [{ delta: { error: { code: 'invalid_api_key', message } } }], usage }) })
  await run('chat/data-only', 'chat', { stream: true, shape: message => ({ code: 429, message, retry_after_ms: 2100 }) })
  await run('chat/exhausted', 'chat', { quota: 17, shape: message => ({ error: { code: 'rate_limit_exceeded', message } }) })
  await run('chat/not-a-quota', 'chat', { quota: 17, status: 400, shape: message => ({ error: { code: 'invalid_request_error', message } }) })
  await run('anthropic/overloaded', 'anthropic', { stream: true, status: 529,
    shape: message => ({ type: 'error', error: { type: 'overloaded_error', message } }) })
  await run('anthropic/truncated', 'anthropic', { bridge: true, late: true, status: 502,
    shape: () => event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }) })
  await run('responses/incomplete-filter', 'responses', { stream: true, blocked: true,
    shape: message => ({ type: 'response.incomplete', response: { status: 'incomplete', output: [], incomplete_details: { reason: 'content_filter', message } } }) })
  await run('responses/invalid-event', 'responses', { stream: true, status: 502,
    shape: message => 'event: error\ndata: {"type":"error","message":"' + message })
  await run('responses/last-line', 'responses', { stream: true, header: 37,
    shape: message => 'event: error\ndata: ' + JSON.stringify({ type: 'error', code: 'rate_limit_exceeded', message }) })
  console.log(JSON.stringify({ cases, attempts: seen.length, faults: faults.length, details: faults.slice(0, 40), ok: !faults.length }))
  if (faults.length) process.exitCode = 1
} finally {
  try {
    if (started) cli(['stop'])
    if (connected) cli(['undo', 'codex'])
  } finally {
    provider.closeAllConnections()
    if (provider.listening) await new Promise(resolve => provider.close(resolve))
    const actual = await realpath(root)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('errors-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  }
}
