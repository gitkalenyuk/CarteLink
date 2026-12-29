// Run after a Windows Release build with Node 22+ and the five test CLIs.
// node blood/engine/test/cli-matrix.mjs [--clients codex,opencode] [--exe path]
// Each client goes through real configuration, native routing and four local
// provider protocols. No external API keys, client homes or live models.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { runClientSmoke, sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'
import { sendProviderReply } from './wire-fixtures.mjs'

const supported = ['codex', 'opencode', 'claude', 'gemini', 'qwen']
const { values } = parseArgs({ options: {
  exe: { type: 'string' }, clients: { type: 'string', default: supported.join(',') },
  'command-code': { type: 'boolean', default: false }
} })
const clients = values.clients.split(',')
assert(clients.every(c => supported.includes(c)) && new Set(clients).size === clients.length, 'Invalid client selection')
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const executable = path.resolve(values.exe || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'engine-dev')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'cli-'))
const home = path.join(root, 'clients')
const app = path.join(root, 'CarteLink-CLI.exe')
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(root, 'profile')
const key = 'fixture-' + randomBytes(24).toString('hex')
const command = values['command-code']
const protocols = command ? [
  ['responses', 'commandcode', '/v1'],
  ['chat', 'commandcode-chat', '/v1'],
  ['anthropic', 'commandcode-messages', '/v1']
] : [
  ['responses', 'custom', '/v1'],
  ['chat', 'custom-compat', '/v1'],
  ['anthropic', 'anthropic-native', '/v1'],
  ['gemini', 'gemini-native', '/v1beta']
]
let expected
let marker
let requests = 0
let fault

function cli(args, input = '') {
  const child = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 30000, encoding: 'utf8' })
  if (child.error) throw child.error
  assert(!child.stdout.includes(key), 'CLI output contained the synthetic upstream credential')
  assert(child.status === 0, 'Command failed ' + args[0])
  const reply = JSON.parse(child.stdout)
  assert(reply.ok, 'Command rejected ' + args[0])
  return reply
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

const fixture = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    const endpoint = new URL(req.url, 'http://127.0.0.1')
    const wire = endpoint.pathname === '/v1/responses' ? 'responses'
      : endpoint.pathname === '/v1/chat/completions' ? 'chat'
        : endpoint.pathname === '/v1/messages' ? 'anthropic'
          : /^\/v1beta\/models\/fixture:(streamGenerateContent|generateContent)$/.test(endpoint.pathname) ? 'gemini' : ''
    assert.equal(wire, expected)
    const header = command ? 'authorization' : wire === 'gemini' ? 'x-goog-api-key' : wire === 'anthropic' ? 'x-api-key' : 'authorization'
    const session = req.headers['commandcode-session-id']
    if (command) {
      assert.match(session, /^[a-f0-9]{64}$/, 'Missing per-conversation tag')
      assert.equal(req.headers['x-api-key'], undefined)
    } else assert.equal(session, undefined)
    for (const raw of ['session-id', 'session_id', 'x-session-id', 'x-claude-code-session-id']) {
      assert.equal(req.headers[raw], undefined, 'Original client session header was forwarded')
    }
    assert(req.headers[header] === (header === 'authorization' ? 'Bearer ' + key : key), 'Upstream authentication mismatch')
    assert(!JSON.stringify(req.headers).includes('cl-') && !req.url.includes('cl-'), 'Unexpected local token')
    req.setEncoding('utf8')
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      assert(raw.length <= 16_777_216)
    }
    const body = JSON.parse(raw)
    if (wire !== 'gemini') assert.equal(body.model, 'fixture')
    const content = wire === 'gemini' ? body.contents : wire === 'responses' ? body.input : body.messages
    assert(content?.length, 'Empty prompt')
    const stream = wire === 'gemini' ? endpoint.searchParams.get('alt') === 'sse' : !!body.stream
    requests++
    sendProviderReply(wire, stream, res, marker)
  } catch (error) {
    fault ||= error
    if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end('{"error":{"code":"fixture_error"}}')
  }
})

let started = false
try {
  await copyFile(executable, app)
  await mkdir(env.CARTELINK_HOME)
  const upstream = 'http://127.0.0.1:' + await listen(fixture)
  const reserve = tcpServer()
  const port = await listen(reserve)
  await new Promise(resolve => reserve.close(resolve))
  cli(['port', String(port)])
  const account = cli(['add-key', 'fixture', upstream + '/v1', 'fixture', 'custom'], key).snapshot.accounts[0].id
  started = true
  cli(['start'])
  cli(['verify'])
  for (const id of clients) {
    const preview = cli(['preview', id])
    assert(preview.revision && preview.detail)
    cli(['connect', id, preview.revision])
  }
  let cases = 0
  for (const [wire, preset, suffix] of protocols) {
    expected = wire
    cli(['edit-key', account, 'fixture', upstream + suffix, 'fixture', preset], key)
    const total = requests
    for (const client of clients) {
      const before = requests
      marker = 'CARTE_' + randomBytes(8).toString('hex')
      try {
        await runClientSmoke({ home, port, clients: [client], expect: marker })
      } catch (error) {
        throw fault || new Error(client + ' -> ' + wire + ' failed', { cause: error })
      }
      if (fault) throw fault
      assert(requests > before, 'No provider request from ' + client)
      cases++
    }
    console.log(JSON.stringify({ wire, clients, requests: requests - total, command }))
  }
  for (const id of clients) cli(['undo', id])
  console.log(JSON.stringify({ cases, requests, restored: true, ok: true }))
} finally {
  try {
    if (started) cli(['stop'])
  } finally {
    fixture.closeAllConnections()
    if (fixture.listening) await new Promise(resolve => fixture.close(resolve))
    const actual = await realpath(root)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('cli-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  }
}
