// Real Blood gateway, disposable local profile and synthetic HTTP messages.
// No real client, browser, external network service or account login is used.
// node blood/engine/test/context.mjs [--cli path/to/CarteLink-CLI.exe]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'
import { sendProviderReply } from './wire-fixtures.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const source = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'engine-dev')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'context-'))
const home = path.join(root, 'clients')
const app = path.join(root, 'CarteLink-CLI.exe')
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(root, 'profile')
env.PATH = path.join(env.SystemRoot, 'System32')
const api = ['responses', 'chat', 'anthropic', 'gemini']
const presets = ['custom', 'custom-compat', 'anthropic-native', 'gemini-native']
const keys = api.map(() => 'fake-' + randomBytes(16).toString('hex'))
const secret = 'fixture-' + randomBytes(12).toString('hex')
const model = 'cartelink-main'
const paths = ['/v1/responses', '/v1/chat/completions', '/v1/messages', '/v1beta/models/' + model + ':generateContent']
const seen = []
const ids = []
let token = ''
let connected = false
let started = false
let endpoint
let rejected = 0
let passed = 0
const throttled = new Set()

function cli(args, input = '') {
  const proc = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 30000, encoding: 'utf8' })
  if (proc.error) throw proc.error
  assert(proc.status === 0, 'CLI failed ' + args[0])
  assert([secret, token, ...keys].every(k => !k || !proc.stdout.includes(k)), 'Client data appeared in UI state')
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

const provider = createServer(async (req, res) => {
  const route = keys.findIndex(key => req.headers.authorization === 'Bearer ' + key ||
    req.headers['x-api-key'] === key || req.headers['x-goog-api-key'] === key)
  let data = ''
  for await (const chunk of req) data += chunk
  const wire = req.url.endsWith('/chat/completions') ? 'chat' : api[route]
  seen.push({ route, wire, body: JSON.parse(data) })
  if (throttled.has(route)) {
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '37' })
    return res.end(JSON.stringify({ error: { message: secret } }))
  }
  sendProviderReply(wire, false, res, 'test-ok')
})

async function request([from, body], code, reason, expectedAttempts = 1) {
  const count = seen.length
  const res = await fetch(endpoint + paths[from], {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(6000)
  })
  const data = await res.text()
  assert(!data.includes(secret) && !data.includes(token) && keys.every(k => !data.includes(k)), 'Sensitive value reflected')
  assert.equal(res.status, code, 'Unexpected status in case ' + (rejected + passed) + ' (' + api[from] + ')')
  if (code === 400) {
    assert.equal(seen.length, count, 'Rejected context reached a provider')
    assert.match(JSON.parse(data).error.message, reason)
    rejected++
    return
  }
  if (code === 200) assert(data.includes('test-ok'))
  if (code === 429) assert.equal(res.headers.get('retry-after'), '37')
  assert.equal(seen.length, count + expectedAttempts, 'Unexpected number of provider attempts')
  passed++
  return seen.at(-1)
}

const user = content => [{ role: 'user', content }]
const responses = extra => [0, { model, input: secret, ...extra }]
const chat = extra => [1, { model, messages: user(secret), ...extra }]
const anthropic = extra => [2, { model, max_tokens: 128, messages: user(secret), ...extra }]
const gemini = (parts, extra) => [3, { contents: [{ role: 'user', parts }], ...extra }]
const text = { text: secret }
const search = { type: 'web_search' }
const clientFunction = { type: 'function', name: 'read', parameters: { type: 'object', properties: { file_id: { type: 'string' } } } }
const image = 'data:image/png;base64,AA=='
const continued = responses({ previous_response_id: secret })
const audio = chat({ messages: user([{ type: 'text', ...text }, { type: 'input_audio', input_audio: { format: 'wav', data: 'AA==' } }]) })
const generation = gemini([text], { generationConfig: { responseModalities: ['IMAGE'] } })
const cases = [
  [continued, /original API and account/],
  [responses({ conversation: { id: secret } }), /original API and account/],
  [responses({ input: [{ type: 'item_reference', id: secret }] }), /original API and account/],
  [responses({ input: [{ type: 'compaction', encrypted_content: secret }] }), /original API and account/],
  [responses({ input: [{ type: 'function_call_output', call_id: 'a', output: [
    { type: 'input_text', text: secret }, { type: 'input_file', file_id: secret }
  ] }] }), /original API and account/],
  [responses({ input: user([{ type: 'input_image', image_url: 'data:audio/wav;base64,AA==' }]) }), /media/],
  [responses({ tools: [search, clientFunction], tool_choice: search }), /tool/],
  [responses({ tools: [search], tool_choice: 'required' }), /tool/],
  [responses({ tools: [clientFunction], tool_choice: { type: 'allowed_tools', mode: 'auto', tools: [clientFunction] } }), /tool/],
  [responses({ input: [{ type: 'web_search_call', id: secret }] }), /history/],
  [audio, /media/],
  [chat({ modalities: ['text', 'audio'], audio: { voice: secret, format: 'wav' } }), /media/],
  [chat({ messages: [{ role: 'assistant', audio: { id: secret } }, ...user(secret)] }), /original API and account/],
  [anthropic({ messages: user([{ type: 'tool_result', tool_use_id: 'a', content: [
    { type: 'text', ...text }, { type: 'document', source: { type: 'text', data: secret } }
  ] }]) }), /media/],
  [anthropic({ tools: [{ type: 'web_search_20250305', name: 'web_search' }], tool_choice: { type: 'tool', name: 'web_search' } }), /tool/],
  [anthropic({ messages: user([{ type: 'document', source: { type: 'file', file_id: secret } }]) }), /original API and account/],
  [gemini([text], { cachedContent: 'cachedContents/' + secret }), /original API and account/],
  [gemini([text, { inlineData: { mimeType: 'audio/wav', data: 'AA==' } }]), /media/],
  [gemini([text, { inlineData: { mimeType: 'video/mp4', data: 'AA==' } }]), /media/],
  [gemini([text, { fileData: { mimeType: 'application/pdf', fileUri: secret } }]), /original API and account/],
  [gemini([{ functionResponse: { name: 'read', response: text, parts: [{ inlineData: { mimeType: 'image/png', data: 'AA==' } }] } }]), /media/],
  [generation, /media/],
  [gemini([text], { generation_config: { response_modalities: ['AUDIO'] } }), /operation/],
  [gemini([text, { inline_data: { mime_type: 'audio/wav', data: 'AA==' } }]), /media/],
  [gemini([{ functionResponse: { name: 'read', response: text, parts: [{ fileData: { fileUri: secret } }] } }]), /original API and account/],
  [gemini([text], { toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['a', 'b'] } } }), /tool/]
]

function choose(index) {
  cli(['choose', ids[index]])
}
function attempts() {
  const s = cli(['state']).snapshot
  return s.accounts.map(a => [a.requests, a.daily_used])
}

try {
  await copyFile(source, app)
  await mkdir(env.CARTELINK_HOME)
  const base = 'http://127.0.0.1:' + await listen(provider)
  const reservation = tcpServer()
  const port = await listen(reservation)
  await new Promise(resolve => reservation.close(resolve))
  endpoint = 'http://127.0.0.1:' + port
  cli(['port', String(port)])
  for (const [i, wire] of api.entries()) {
    const url = base + (wire === 'gemini' ? '/v1beta' : '/v1')
    const result = cli(['add-key', 'fixture ' + i, url, 'test-' + wire, presets[i]], keys[i]).snapshot
    ids.push(result.accounts.find(row => !ids.includes(row.id)).id)
    cli(['daily-limit', ids[i], '1000'])
  }
  cli(['policy', 'manual'])
  // Only generate a disposable config to obtain the loopback credential.
  const revision = cli(['preview', 'codex']).revision
  cli(['connect', 'codex', revision])
  connected = true
  const config = await readFile(path.join(home, '.codex/config.toml'), 'utf8')
  token = config.match(/^experimental_bearer_token\s*=\s*"([^"]+)"/m)?.[1]
  assert(token && !keys.includes(token))
  started = true
  cli(['start'])
  const initial = attempts()
  for (const [input, reason] of cases) {
    choose(input[0] === 1 ? 2 : input[0] === 0 ? 1 : 0)
    await request(input, 400, reason)
  }
  choose(3)
  const remote = responses({ input: user([{ type: 'input_image', image_url: 'https://example.invalid/picture.png' }]) })
  await request(remote, 400, /inline image/)
  choose(0)
  cli(['policy', 'round-robin'])
  await request(continued, 400, /Pin this client/)
  assert.deepEqual(attempts(), initial, 'Rejected context consumed a reservation')
  cli(['policy', 'manual'])

  for (const [input] of cases) {
    const [from, body] = input
    choose(from)
    const actual = await request(input, 200)
    assert.equal(actual.route, from)
    const expected = from === 3 ? body : { ...body, model: 'test-' + api[from] }
    assert.deepEqual(actual.body, expected, 'Native provider request changed')
  }
  choose(0)
  assert.equal((await request(audio, 200)).wire, 'chat')
  choose(1)
  const optional = await request(responses({
    previous_response_id: null, conversation: null, tools: [search, clientFunction], tool_choice: 'auto',
    include: ['reasoning.encrypted_content'], store: false, prompt_cache_key: secret
  }), 200)
  assert.equal(optional.body.tools.length, 1)
  assert.equal(optional.body.tools[0].function.name, 'read')
  const forced = await request(responses({ tools: [search, clientFunction], tool_choice: { type: 'function', name: 'read' } }), 200)
  assert.equal(forced.body.tool_choice.function.name, 'read')
  const picture = await request(remote, 200)
  assert.equal(picture.body.messages[0].content[0].image_url.url, remote[1].input[0].content[0].image_url)
  const proto = await request(gemini([{ inline_data: { mime_type: 'image/png', data: 'AA==' } }], {
    system_instruction: { parts: [text] }, tools: [{ function_declarations: [
      { name: 'read', parameters_json_schema: clientFunction.parameters }
    ] }]
  }), 200)
  assert.equal(proto.body.messages[0].content, secret)
  assert.equal(proto.body.messages[1].content[0].image_url.url, image)
  assert.deepEqual(proto.body.tools[0].function.parameters, clientFunction.parameters)
  choose(3)
  const inline = await request(responses({ input: user([{ type: 'input_image', image_url: image }]) }), 200)
  assert.equal(inline.body.contents[0].parts[0].inlineData.mimeType, 'image/png')
  // A complete, stateless Chat message can retry on another Chat account.
  // Skip both incompatible protocols between these two compatible accounts.
  cli(['policy', 'drain'])
  choose(1)
  throttled.add(1)
  await request(audio, 200, undefined, 2)
  assert.deepEqual(seen.slice(-2).map(item => item.route), [1, 0])
  for (const item of seen.slice(-2)) assert.deepEqual(item.body.messages, audio[1].messages)
  cli(['policy', 'manual'])
  choose(0)
  throttled.add(0)
  await request(continued, 429)
  assert.equal(seen.at(-1).route, 0)
  // The fallback is incompatible. The first provider's real throttling
  // response and cooldown must survive without consuming another attempt.
  cli(['policy', 'drain'])
  choose(3)
  throttled.add(3)
  await request(generation, 429)
  assert.equal(seen.at(-1).route, 3)
  assert.equal(attempts().reduce((n, [count]) => n + count, 0), seen.length)
  console.log(JSON.stringify({ ok: true, rejected, preserved: cases.length, attempts: seen.length, compatibleRetry: true, statefulReplays: 0 }))
} finally {
  try {
    if (started) cli(['stop'])
    if (connected) cli(['undo', 'codex'])
  } finally {
    provider.closeAllConnections()
    if (provider.listening) await new Promise(resolve => provider.close(resolve))
    const actual = await realpath(root)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('context-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  }
}
