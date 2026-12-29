// Real Codex and OpenCode sessions. All model replies and the only callable
// fixture operation are local. Run from the repository root with Node 22+.
// node blood/engine/test/tool-loop.mjs [--dialog] [--cli path/to/CarteLink-CLI.exe]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { launchPrivate, sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'
import { sendProviderReply } from './wire-fixtures.mjs'
import { declaration, sections as compass, sendTool, stages as chain, transcript } from './tool-wire.mjs'

const { values } = parseArgs({ options: {
  cli: { type: 'string' }, clients: { type: 'string', default: 'codex,opencode' }, dialog: { type: 'boolean' }
} })
const dialog = Boolean(values.dialog)
const prompts = dialog ? 3 : 1
const sections = dialog ? Array.from({ length: 24 }, (_, i) => 'part_' + i) : compass
const stages = dialog ? [chain[0], chain[1], chain[3]] : chain
const ids = values.clients.split(',')
assert(ids.every(id => ['codex', 'opencode'].includes(id)) && new Set(ids).size === ids.length)
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const source = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, dialog ? 'gateway-dialog-lab' : 'engine-dev')
const nonce = () => randomBytes(10).toString('hex')
const toolName = 'read_fixture'


async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

async function launch(id, env, cwd, prompt, session) {
  // Only resume the exact ID returned by this disposable profile. Using
  // --last could silently pick a new session if a client lost the old one.
  const args = id === 'codex'
    ? ['exec', '--skip-git-repo-check', ...(dialog ? [] : ['--ephemeral']), '--sandbox', 'read-only',
      '--json', ...(session ? ['resume', session] : []), prompt]
    : ['run', '--format', 'json', ...(session ? ['--session', session] : []), prompt]
  const { stdout, version } = await launchPrivate(id, args, env, cwd)
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
  const answer = id === 'codex'
    ? events.filter(e => e.type === 'item.completed' && e.item.type === 'agent_message').map(e => e.item.text).join('')
    : events.filter(e => e.type === 'text').map(e => e.part.text).join('')
  const current = id === 'codex' ? events.find(e => e.type === 'thread.started')?.thread_id
    : events.find(e => e.sessionID)?.sessionID
  if (dialog) {
    assert(current && /^[a-zA-Z0-9_-]{10,100}$/.test(current), 'Missing test session ID')
    assert(!session || current === session, 'Unexpected new session during resume')
  }
  return { answer: answer.trim(), session: current, version }
}

async function run(id) {
  const root = await mkdtemp(path.join(scratch, 'tool-loop-'))
  const home = path.join(root, 'home')
  const work = path.join(home, 'work')
  const app = path.join(root, 'CarteLink-CLI.exe')
  const env = await sandboxEnvironment(home)
  env.CARTELINK_HOME = path.join(root, 'profile')
  const data = Object.fromEntries(sections.map(section => [section, 'READ_' + nonce()]))
  const fixtureValues = Object.fromEntries(sections.map(section => [
    section, data[section] + (dialog ? ' Стенд '.repeat(280) + 'END_' + section + ';' : '')
  ]))
  const keys = stages.map(() => 'synthetic-' + nonce())
  const calls = sections.map(() => 'call_' + nonce())
  const marker = 'fixture_' + nonce()
  const signature = 'signature_' + nonce()
  const mcpPath = '/mcp/' + nonce()
  const fixture = path.join(work, 'synthetic.json')
  const tasks = []
  const replies = []
  const toolSources = []
  const limits = new Map([[5, 429], [11, 503]])
  const statuses = []
  const reads = []
  const accepted = []
  const rejected = []
  const mcpMethods = new Set()
  let fault
  let started = false
  let connected = false
  let boundary = 0
  let largest = 0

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
      assert.equal(toolSources.length, reads.length + 1, 'Tool executed without a matching provider call')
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
    const tool = declaration(body, marker, sections)
    const stream = wire === 'gemini' || !!body.stream
    if (!tool && id === 'opencode' && !body.tools?.length) {
      // OpenCode can title the session concurrently with the main request.
      return sendProviderReply(wire, stream, res, 'Local fixture')
    }
    assert(tool, 'Missing local read tool, declared tools=' + (body.tools?.length || 0))
    assert(stream, 'Main tool request must be streamed')
    const request = JSON.stringify(body)
    largest = Math.max(largest, Buffer.byteLength(request))
    assert(tasks.every(task => request.includes(task)), 'Lost a user prompt')
    assert(replies.every(reply => request.includes(reply)), 'Lost an earlier assistant reply')
    const history = transcript(wire, body)
    const turn = reads.length
    // The issuing account needs the signature on its own continuation.
    // The retry through a different identity must not receive it.
    assert.equal(history.length, turn * 2, 'Missing or repeated tool history')
    const received = []
    for (let i = 0; i < turn; i++) {
      assert.equal(request.includes(signature + ':' + i + ';'), wire === 'gemini' && toolSources[i] === 'gemini',
        'Incorrect Gemini signature scope')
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
      if (dialog) assert(output.output.includes('END_' + sections[i] + ';'), 'Truncated a long tool result')
      received.push(values[0])
    }
    for (const section of sections.slice(turn)) {
      assert(!request.includes(data[section]), 'Client received data before the tool was called')
    }
    const failure = dialog ? limits.get(turn) : index < turn ? 429 : 0
    assert(!rejected.includes(index), 'Reused an exhausted account')
    if (failure) {
      if (dialog) limits.delete(turn)
      else assert.equal(index, turn - 1, 'Unexpected quota handoff')
      rejected.push(index)
      statuses.push(failure)
      res.writeHead(failure, { 'Content-Type': 'application/json', 'Retry-After': '600' })
      const code = failure === 429 ? 'rate_limit_exceeded' : 'server_error'
      return res.end(JSON.stringify({ error: { code, message: 'fixture unavailable' } }))
    }
    if (!dialog) {
      assert.equal(index, turn)
      assert.equal(rejected.length, turn, 'Changed account before reaching the quota')
    }
    assert.equal(accepted.length, turn + replies.length, 'Duplicated an accepted turn')
    accepted.push(wire)
    if (turn === boundary) {
      // Reconstruct from the actual request. An unpredictable suffix proves
      // that the next process resumed the assistant's part of the dialog.
      const suffix = dialog ? ' reply_' + nonce() : ''
      replies.push(suffix)
      return sendProviderReply(wire, true, res, received.join(' ') + suffix)
    }
    toolSources.push(wire)
    sendTool(res, wire, model, tool, calls[turn], sections[turn], signature + ':' + turn + ';')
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
    await mkdir(path.join(work, '.git')) // Stop repository discovery at the test boundary.
    await writeFile(fixture, JSON.stringify(fixtureValues), { flag: 'wx' })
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
    cli(['policy', dialog ? 'round-robin' : 'drain'])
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
    let session, version
    for (let i = 0; i < prompts; i++) {
      const task = 'task_' + nonce()
      tasks.push(task)
      const stop = sections.length * (i + 1) / prompts
      const prompt = task + '. Use only the read_fixture tool on the local CarteLink fixture. Read ' +
        sections.slice(boundary, stop).join(', ') + ' once each in order. Return all READ markers so far joined by spaces.'
      boundary = stop
      const turn = await launch(id, env, work, prompt, session)
      if (fault) throw fault
      session = turn.session
      version = turn.version
      assert.equal(reads.length, boundary)
      assert.equal(replies.length, i + 1)
      const expected = Object.values(data).slice(0, boundary).join(' ') + replies[i]
      assert(turn.answer === expected, 'CLI did not receive the combined file values exactly once')
    }
    assert.deepEqual(reads, sections)
    if (dialog) {
      assert.equal(accepted.length, sections.length + prompts)
      assert.equal(new Set(accepted).size, stages.length)
      assert.deepEqual(statuses, [429, 503])
      assert(largest > 65536, 'Expected a long conversation')
    } else {
      assert.deepEqual(accepted, stages.map(([wire]) => wire))
      assert.deepEqual(rejected, [0, 1, 2, 3])
    }
    assert(await readFile(fixture, 'utf8') === JSON.stringify(fixtureValues), 'Tool modified its read-only fixture')
    const accounts = cli(['state']).snapshot.accounts
    assert.equal(accounts.length, stages.length)
    assert(accounts.every((row, i) => (row.cooldown > 0) === rejected.includes(i)))
    cli(['undo', id])
    connected = false
    assert(await readFile(pathToConfig, 'utf8') === initial, 'Client configuration was not restored')
    assert(!existsSync(pathToConfig + '.cartelink.v2.bak'), 'Undo left a stale client backup')
    console.log(JSON.stringify({ client: id, version, prompts, accepted, reads, handoffs: rejected.length,
      statuses, maxInputBytes: largest, restored: true, ok: true }))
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
