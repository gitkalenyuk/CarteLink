// Real Codex and OpenCode sessions. All model replies and the only callable
// fixture operation are local. Run from the repository root with Node 22+.
// node blood/engine/test/tool-loop.mjs [--cli path/to/CarteLink-CLI.exe]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'
import { sendProviderReply } from './wire-fixtures.mjs'
import { declaration, sections, sendTool, stages, transcript } from './tool-wire.mjs'

const { values } = parseArgs({ options: {
  cli: { type: 'string' }, clients: { type: 'string', default: 'codex,opencode' }
} })
const ids = values.clients.split(',')
assert(ids.every(id => ['codex', 'opencode'].includes(id)) && new Set(ids).size === ids.length)
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const source = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'engine-dev')
const nonce = () => randomBytes(10).toString('hex')
const toolName = 'read_fixture'

function executable(id) {
  const relative = id === 'codex' ? [
    '@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
    '@openai/codex/bin/codex.js'
  ] : ['opencode-ai/bin/opencode.exe', 'opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe']
  const bases = [process.env.APPDATA && path.join(process.env.APPDATA, 'npm/node_modules'),
    path.join(target, 'clients-dev/npm-clients/node_modules')].filter(Boolean)
  const options = [process.env['CARTELINK_TEST_' + id.toUpperCase()],
    ...bases.flatMap(base => relative.map(part => path.join(base, part))),
    ...(process.env.PATH || '').split(path.delimiter).map(dir => path.join(dir, id + '.exe'))]
  const file = options.find(file => file && path.isAbsolute(file) && existsSync(file))
  assert(file, 'Missing ' + id + ' executable')
  return file.endsWith('.js') ? [process.execPath, file] : [file]
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

function launch(id, env, cwd, prompt) {
  const [file, ...prefix] = executable(id)
  const args = id === 'codex'
    ? ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json', prompt]
    : ['run', '--format', 'json', prompt]
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...prefix, ...args], { cwd, env, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
      if (stdout.length > 4_194_304) child.kill()
    })
    // Client diagnostics might contain an authorization header.
    child.stderr.resume()
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve(stdout) : reject(new Error(id + ' exit ' + (code ?? 'timeout'))))
  })
}

async function run(id) {
  const root = await mkdtemp(path.join(scratch, 'tool-loop-'))
  const home = path.join(root, 'home')
  const work = path.join(root, 'work')
  const app = path.join(root, 'CarteLink-CLI.exe')
  const env = await sandboxEnvironment(home)
  env.CARTELINK_HOME = path.join(root, 'profile')
  const data = Object.fromEntries(sections.map(section => [section, 'READ_' + nonce()]))
  const keys = stages.map(() => 'synthetic-' + nonce())
  const calls = sections.map(() => 'call_' + nonce())
  const marker = 'fixture_' + nonce()
  const task = 'task_' + nonce()
  const signature = 'signature_' + nonce()
  const mcpPath = '/mcp/' + nonce()
  const fixture = path.join(work, 'synthetic.json')
  const prompt = task + '. Use only the read_fixture tool on the local CarteLink fixture. ' +
    'Read north, east, south, west once each in order. Return the four values joined by spaces.'
  const reads = []
  const accepted = []
  const rejected = []
  const mcpMethods = new Set()
  let fault
  let started = false
  let connected = false

  function cli(args, input = '') {
    const proc = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 30000, encoding: 'utf8' })
    if (proc.error) throw proc.error
    assert(keys.every(key => !proc.stdout.includes(key)), 'CLI disclosed synthetic credential')
    assert(proc.status === 0, 'Command failed ' + args[0])
    const result = JSON.parse(proc.stdout)
    assert(result.ok, 'Command rejected ' + args[0])
    return result
  }

  async function mcp(body, res) {
    mcpMethods.add(body.method)
    const result = value => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: value }))
    }
    if (body.id === undefined) { res.writeHead(202); return res.end() }
    if (body.method === 'initialize') {
      return result({ protocolVersion: body.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: 'cartelink_fixture', version: '1.0.0' } })
    }
    if (body.method === 'tools/list') {
      return result({ tools: [{
        name: toolName, description: marker + ' Read one section of the synthetic CarteLink fixture.',
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: { type: 'object', additionalProperties: false, required: ['section'],
          properties: { section: { type: 'string', enum: sections } } }
      }] })
    }
    if (body.method === 'tools/call') {
      const expected = sections[reads.length]
      assert(expected && body.params.name === toolName, 'Unexpected MCP operation')
      assert.deepEqual(body.params.arguments, { section: expected }, 'Wrong or duplicated MCP invocation')
      assert.equal(accepted.length, reads.length + 1, 'Tool executed without a matching provider call')
      // The tool cannot select a path or run a command. Its input is a single enum.
      const content = JSON.parse(await readFile(fixture, 'utf8'))
      reads.push(expected)
      return result({ content: [{ type: 'text', text: content[expected] }], isError: false })
    }
    if (body.method === 'resources/list') return result({ resources: [] })
    if (body.method === 'resources/templates/list') return result({ resourceTemplates: [] })
    if (body.method === 'prompts/list') return result({ prompts: [] })
    if (body.method === 'ping') return result({})
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Unknown method' } }))
  }

  function provider(req, res, body) {
    assert(!req.url.includes('cl-') && !JSON.stringify(req.headers).includes('cl-'), 'Unexpected local token')
    assert(keys.every(key => !req.url.includes(key)), 'Provider credential in the URL')
    const auth = req.headers.authorization?.replace(/^Bearer /, '') || req.headers['x-api-key'] || req.headers['x-goog-api-key']
    const index = keys.indexOf(auth)
    assert(index >= 0, 'Missing expected provider credential')
    const wire = stages[index][0]
    const model = 'fixture-' + index
    const expected = {
      responses: '/v1/responses', chat: '/v1/chat/completions', anthropic: '/v1/messages',
      gemini: '/v1beta/models/' + model + ':streamGenerateContent'
    }
    assert.equal(req.url.split('?')[0], expected[wire], 'Unexpected provider route')
    if (wire !== 'gemini') assert.equal(body.model, model)
    const tool = declaration(body, marker)
    const stream = wire === 'gemini' || !!body.stream
    if (!tool && id === 'opencode' && !body.tools?.length) {
      // OpenCode can title the session concurrently with the main request.
      return sendProviderReply(wire, stream, res, 'Local fixture')
    }
    assert(tool, 'Missing local read tool, declared tools=' + (body.tools?.length || 0))
    assert(stream, 'Main tool request must be streamed')
    const request = JSON.stringify(body)
    assert(request.includes(task), 'Lost the original user request')
    const history = transcript(wire, body)
    const turn = reads.length
    // The issuing account needs the signature on its own continuation.
    // The retry through a different identity must not receive it.
    assert.equal(request.includes(signature), wire === 'gemini' && turn === sections.length,
      'Incorrect Gemini signature scope')
    assert.equal(history.length, turn * 2, 'Missing or repeated tool history')
    const received = []
    for (let i = 0; i < turn; i++) {
      const call = history[i * 2]
      const output = history[i * 2 + 1]
      assert.equal(call.id, calls[i], 'Call id changed')
      assert.equal(call.name, tool.name, 'Tool declaration and history names diverged')
      assert.equal(call.namespace, tool.namespace, 'Lost tool namespace')
      assert.deepEqual(call.args, { section: sections[i] })
      assert.equal(output.id, calls[i], 'Result associated with the wrong call')
      if (wire === 'gemini') assert.equal(output.name, tool.name)
      const values = output.output?.match(/READ_[a-f0-9]{20}/g)
      assert(values?.length === 1 && values[0] === data[sections[i]], 'Missing or mismatched tool result')
      received.push(values[0])
    }
    for (const section of sections.slice(turn)) {
      assert(!request.includes(data[section]), 'Client received data before the tool was called')
    }
    if (index < turn) {
      assert.equal(index, turn - 1, 'Reused an exhausted account')
      assert.equal(index, rejected.length, 'Repeated a quota rejection')
      rejected.push(index)
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '180' })
      return res.end('{"error":{"code":"rate_limit_exceeded","message":"fixture exhausted"}}')
    }
    assert.equal(index, turn)
    assert.equal(rejected.length, turn, 'Changed account before reaching the quota')
    assert.equal(accepted.length, turn, 'Duplicated an accepted turn')
    accepted.push(wire)
    if (turn === sections.length) {
      // Build the answer only from the last account's actual request.
      return sendProviderReply(wire, true, res, received.join(' '))
    }
    sendTool(res, wire, model, tool, calls[turn], sections[turn], signature)
  }

  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.socket.remoteAddress, '127.0.0.1')
      if (req.url === mcpPath && req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' })
        return res.end()
      }
      assert.equal(req.method, 'POST')
      req.setEncoding('utf8')
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        assert(raw.length < 16_777_216)
      }
      const body = JSON.parse(raw)
      if (req.url === mcpPath) await mcp(body, res)
      else provider(req, res, body)
    } catch (error) {
      fault ||= error
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end('{"error":{"code":"invalid_request_error","message":"fixture assertion failed"}}')
    }
  })

  try {
    await copyFile(source, app)
    await mkdir(env.CARTELINK_HOME)
    await mkdir(work)
    await writeFile(fixture, JSON.stringify(data), { flag: 'wx' })
    const origin = 'http://127.0.0.1:' + await listen(server)
    const pathToConfig = id === 'codex' ? path.join(home, '.codex/config.toml')
      : path.join(home, '.config/opencode/opencode.json')
    const url = origin + mcpPath
    const initial = id === 'codex'
      ? '[mcp_servers.cartelink_fixture]\nurl = "' + url + '"\nenabled_tools = ["read_fixture"]\n'
      : JSON.stringify({
        mcp: { cartelink_fixture: { type: 'remote', url, enabled: true, oauth: false } },
        permission: { '*': 'deny', 'cartelink_fixture_*': 'allow' }
      })
    await mkdir(path.dirname(pathToConfig), { recursive: true })
    await writeFile(pathToConfig, initial, { flag: 'wx' })
    const reservation = tcpServer()
    const port = await listen(reservation)
    await new Promise(resolve => reservation.close(resolve))
    cli(['port', String(port)])
    let first
    for (const [i, [, preset, suffix]] of stages.entries()) {
      const reply = cli(['add-key', 'account ' + i, origin + suffix, 'fixture-' + i, preset], keys[i])
      first ||= reply.snapshot.accounts[0].id
    }
    cli(['policy', 'drain'])
    cli(['choose', first])
    started = true
    cli(['start'])
    cli(['verify'])
    const preview = cli(['preview', id])
    cli(['connect', id, preview.revision])
    connected = true
    const config = await readFile(pathToConfig, 'utf8')
    assert(config.includes(url) && config.includes('http://127.0.0.1:' + port) && config.includes('cartelink-main'))
    assert(!existsSync(path.join(home, '.codex/auth.json')))
    const output = await launch(id, env, work, prompt)
    if (fault) throw fault
    const events = output.trim().split(/\r?\n/).map(line => JSON.parse(line))
    const answer = id === 'codex'
      ? events.filter(e => e.type === 'item.completed' && e.item.type === 'agent_message').map(e => e.item.text).join('')
      : events.filter(e => e.type === 'text').map(e => e.part.text).join('')
    assert.deepEqual(reads, sections)
    assert.deepEqual(accepted, stages.map(([wire]) => wire))
    assert.deepEqual(rejected, [0, 1, 2, 3])
    assert(answer.trim() === Object.values(data).join(' '), 'CLI did not receive the combined file values')
    assert(await readFile(fixture, 'utf8') === JSON.stringify(data), 'Tool modified its read-only fixture')
    const accounts = cli(['state']).snapshot.accounts
    assert(accounts.slice(0, 4).every(row => row.cooldown > 0) && accounts[4].cooldown === 0)
    cli(['undo', id])
    connected = false
    assert(await readFile(pathToConfig, 'utf8') === initial, 'Client configuration was not restored')
    assert(!existsSync(pathToConfig + '.cartelink.v2.bak'), 'Undo left a stale client backup')
    console.log(JSON.stringify({ client: id, accepted, reads, handoffs: rejected.length, restored: true, ok: true }))
  } catch (error) {
    console.error(JSON.stringify({ client: id, mcp: [...mcpMethods], accepted, reads, rejected }))
    throw fault || error
  } finally {
    try {
      if (connected) cli(['undo', id])
    } finally {
      try {
        if (started) cli(['stop'])
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise(resolve => server.close(resolve))
        const actual = await realpath(root)
        assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('tool-loop-'))
        await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
      }
    }
  }
}

await mkdir(scratch, { recursive: true })
for (const id of ids) await run(id)
