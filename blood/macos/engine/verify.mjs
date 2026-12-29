// Run against the shipped CLI. On macOS, use a hosted runner with an isolated
// temporary login keychain. No user login, installed client or API is needed.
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

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
assert(values.cli, 'Use --cli <path to the CarteLink executable>')
const executable = await realpath(values.cli)
const mac = process.platform === 'darwin'
assert(mac || process.platform === 'win32')
if (mac) {
  assert(process.arch === 'arm64' && process.env.RUNNER_OS === 'macOS' &&
    process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_TEMP &&
    process.env.CARTELINK_TEST_KEYCHAIN === '1', 'Set up an isolated runner keychain first')
}
const scratch = mac ? await realpath(process.env.RUNNER_TEMP)
  : fileURLToPath(new URL('../../../target/mac-gateway-dev/', import.meta.url))
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'verify-'))
const home = path.join(root, 'clients')
const profile = path.join(root, 'profile')
const app = mac ? executable : path.join(root, 'CarteLink-CLI.exe')
const env = {
  HOME: home, USERPROFILE: home, CARTELINK_HOME: profile, CARTELINK_CLIENT_HOME: home,
  CODEX_HOME: path.join(home, '.codex'), TMPDIR: root + path.sep, TMP: root, TEMP: root,
  ...(mac ? {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8',
    USER: process.env.USER, LOGNAME: process.env.LOGNAME
  } : {
    PATH: path.join(process.env.SystemRoot, 'System32'), SystemRoot: process.env.SystemRoot,
    APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local')
  })
}
const upstreamKey = 'fixture-' + randomBytes(20).toString('hex')
const block = 'Львів 🌐 '.repeat(512)
const count = 144
const text = block.repeat(count)
const model = 'fixture-model'
const response = { object: 'response', id: 'resp_test', model, status: 'completed', output: [] }
const created = { type: 'response.created', response: { ...response, status: 'in_progress' }, sequence_number: 0 }
const completed = { type: 'response.completed', response, sequence_number: count + 1 }
const frame = value => 'event: ' + value.type + '\r\ndata: ' + JSON.stringify(value) + '\r\n\r\n'
const deltas = Array.from({ length: count }, (_, i) => frame({
  type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0,
  content_index: 0, sequence_number: i + 1, delta: block
})).join('')
const tail = Buffer.from(deltas + frame(completed).trimEnd())
const jsonBody = JSON.stringify({ ...response, output: [{
  type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', annotations: [], text }]
}] })

function cli(args, input = '') {
  const cmd = mac ? ['--cli', ...args] : args
  const p = spawnSync(app, cmd, { input, env, cwd: root, encoding: 'utf8', windowsHide: true, timeout: 25000 })
  if (p.error) throw p.error
  assert(p.status === 0 && !p.stdout.includes(upstreamKey), 'Failed CLI command ' + args[0])
  const result = JSON.parse(p.stdout)
  assert(result.ok, 'Failed CLI operation ' + args[0])
  return result
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return 'http://127.0.0.1:' + server.address().port
}

let release
let fault
let waiting = false
let cancelled = false
const calls = []
const provider = createServer(async (req, res) => {
  try {
    assert(req.method === 'POST' && req.url === '/v1/responses', 'Redirect or unexpected provider path')
    assert(req.socket.remoteAddress === '127.0.0.1')
    assert(req.headers.authorization === 'Bearer ' + upstreamKey, 'Wrong upstream authorization')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(body.model, model)
    calls.push(body.input)
    if (body.input === 'large-json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(jsonBody)
    }
    if (body.input === 'stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.write(frame(created))
      await new Promise(resolve => { release = resolve })
      // Fragment inside a four-byte scalar, then send over a megabyte at once.
      const offset = tail.indexOf('🌐') + 1
      res.write(tail.subarray(0, offset))
      await sleep(20)
      return res.end(tail.subarray(offset))
    }
    if (body.input === 'cancel') {
      res.once('close', () => { cancelled = true })
      waiting = true
      return
    }
    if (body.input === 'redirect') {
      res.writeHead(307, { Location: '/must-not-follow' })
      return res.end()
    }
    assert.equal(body.input, 'limited')
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '37' })
    res.end(JSON.stringify({ error: { type: 'rate_limit_error', message: upstreamKey } }))
  } catch (error) {
    fault ??= error
    if (!res.headersSent) res.writeHead(400)
    res.end()
  }
})

async function run() {
  const upstream = await listen(provider)
  const probe = tcpServer()
  const origin = await listen(probe)
  const port = String(probe.address().port)
  await new Promise(resolve => probe.close(resolve))
  cli(['port', port])
  cli(['add-key', 'fixture', upstream + '/v1', model, 'custom'], upstreamKey)
  const { revision } = cli(['preview', 'codex'])
  cli(['connect', 'codex', revision])
  const config = await readFile(path.join(home, '.codex', 'config.toml'), 'utf8')
  const token = config.match(/^experimental_bearer_token\s*=\s*"([^"]+)"/m)?.[1]
  assert(token && token !== upstreamKey)
  cli(['start'])
  const get = route => fetch(origin + route, { signal: AbortSignal.timeout(5000), redirect: 'error' })
  const post = (input, stream = false, signal = AbortSignal.timeout(20000)) =>
    fetch(origin + '/v1/responses', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ input, model: 'cartelink-main', stream }), signal, redirect: 'error'
    })
  const health = await (await get('/healthz')).json()
  assert(health.ok && health.generation)
  assert.equal((await get('/v1/models')).status, 401)
  const large = await post('large-json')
  assert.equal(large.status, 200)
  const result = await large.json()
  assert(result.output[0].content[0].text === text, 'Large JSON payload was corrupted')
  const stream = await post('stream', true)
  assert.equal(stream.status, 200)
  assert(stream.headers.get('content-type').startsWith('text/event-stream'))
  const reader = stream.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader()
  let raw = ''
  while (!raw.includes('response.created')) {
    const { done, value } = await reader.read()
    assert(!done)
    raw += value
  }
  // The pending provider has sent no more data. A buffering implementation
  // would hit the fetch deadline before this first event could release it.
  assert.equal((await get('/healthz')).status, 200)
  release()
  await sleep(80) // let the upstream run ahead of this deliberately slow client
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    raw += value
  }
  const events = raw.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => JSON.parse(s.slice(5)))
  assert.equal(events.length, count + 2)
  assert.equal(events.at(-1).type, 'response.completed')
  assert(events.every((e, i) => e.sequence_number === i))
  assert(events.slice(1, -1).map(event => event.delta).join('') === text, 'Lost or duplicated SSE data')
  const abort = new AbortController()
  const pending = post('cancel', true, abort.signal).catch(() => undefined)
  for (let i = 0; i < 200 && !waiting; i++) await sleep(20)
  assert(waiting, 'No pending provider request')
  abort.abort()
  await pending
  for (let i = 0; i < 200 && !cancelled; i++) await sleep(20)
  assert(cancelled, 'Closed client did not stop the provider request')
  assert.equal((await post('redirect')).status, 502)
  const limited = await post('limited')
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '37')
  const error = await limited.text()
  assert(!error.includes(upstreamKey) && !error.includes(token), 'An error exposed a credential')
  if (fault) throw fault
  assert.deepEqual(calls, ['large-json', 'stream', 'cancel', 'redirect', 'limited'])
  cli(['undo', 'codex'])
}

let installed = false
try {
  await mkdir(home)
  await mkdir(profile)
  if (!mac) await copyFile(executable, app)
  installed = true
  await run()
} finally {
  release?.()
  provider.closeAllConnections()
  provider.close()
  try {
    if (installed) cli(['stop'])
  } finally {
    assert(path.dirname(root) === path.resolve(scratch) && path.basename(root).startsWith('verify-'))
    await rm(root, { force: true, recursive: true, maxRetries: 12, retryDelay: 150 })
  }
}
console.log(JSON.stringify({ ok: true, platform: process.platform, jsonBytes: Buffer.byteLength(jsonBody),
  streamBytes: tail.length, deltas: count, cancelled, redirectBlocked: true, retryAfter: 37 }))
