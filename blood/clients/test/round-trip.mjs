// Real Windows CLI clients -> native CarteLink gateway -> loopback fixture.
// No external accounts, service keys or user's configuration are required.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { runClientSmoke, sandboxEnvironment } from './cli-smoke.mjs'
import { assertProtectedBackup, exerciseBackupVault, priorSecret } from './backup-vault.mjs'

const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const { values } = parseArgs({ options: {
  cli: { type: 'string', default: path.join(target, 'blood/Release/CarteLink-CLI.exe') },
  clients: { type: 'string', default: 'codex,opencode' },
  'from-v3': { type: 'boolean', default: false },
  backup: { type: 'boolean', default: false },
  rotation: { type: 'boolean', default: false }
} })
const ids = values.clients.split(',')
if ((values.rotation || values.backup) && !ids.includes('codex')) ids.unshift('codex')
const seed = {
  codex: { '.codex/config.toml': '# Додаткові параметри\r\n# ' + priorSecret + '\r\nmodel = "previous"\r\n' },
  opencode: { '.config/opencode/opencode.jsonc': '// Профіль\r\n{"model":"previous/model",}\r\n' },
  claude: { '.claude/settings.json': '{"env":{"KEEP_LOCAL":"ok"}}\n' },
  gemini: { '.gemini/.env': '# Профіль\nKEEP_LOCAL=ok\n', '.gemini/settings.json': '{"model":{"name":"previous"}}\n' },
  qwen: { '.qwen/settings.json': '{"$version":4,"env":{"KEEP_LOCAL":"ok"}}\n' }
}
assert(ids.every(id => Object.hasOwn(seed, id)), 'Unknown client ID')
const app = await realpath(values.cli)
const secrets = Array.from({ length: values.rotation ? 3 : 1 }, () => 'fixture-' + randomBytes(24).toString('hex'))
const marker = 'CARTELINK_IS_OK'
const model = 'fixture-model'
const seen = []
let exhausted = -1

function reply(body, res) {
  const part = { type: 'output_text', text: marker, annotations: [], logprobs: [] }
  const msg = { id: 'msg_' + randomBytes(8).toString('hex'), type: 'message', role: 'assistant', content: [part], status: 'completed' }
  const response = {
    id: 'resp_' + randomBytes(8).toString('hex'), object: 'response', created_at: Math.floor(Date.now() / 1000),
    status: 'completed', model, output: [msg], error: null, incomplete_details: null, tools: [], tool_choice: 'auto',
    parallel_tool_calls: true, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } }
  }
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(response))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  let sequence = 0
  function event(type, payload) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: sequence++, ...payload }) + '\n\n')
  }
  const ix = { item_id: msg.id, output_index: 0, content_index: 0 }
  event('response.created', { response: { ...response, status: 'in_progress', output: [], usage: null } })
  event('response.output_item.added', { output_index: 0, item: { ...msg, status: 'in_progress', content: [] } })
  event('response.content_part.added', { ...ix, part: { ...part, text: '' } })
  event('response.output_text.delta', { ...ix, delta: marker, logprobs: [] })
  event('response.output_text.done', { ...ix, text: marker, logprobs: [] })
  event('response.content_part.done', { ...ix, part })
  event('response.output_item.done', { output_index: 0, item: msg })
  event('response.completed', { response })
  res.end()
}

const fixture = http.createServer(async (req, res) => {
  try {
    const account = secrets.findIndex(secret => req.headers.authorization === 'Bearer ' + secret)
    assert(account >= 0, 'Missing test upstream token')
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model', owned_by: 'fixture' }] }))
      return
    }
    assert(req.method === 'POST' && url.pathname === '/v1/responses', 'Wrong wire protocol')
    req.setEncoding('utf8')
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      assert(raw.length < 4000000, 'Fixture request too large')
    }
    const body = JSON.parse(raw)
    assert(body.model === model, 'Alias was not routed to the configured model')
    assert(body.input, 'Missing Responses input')
    const limited = exhausted === account
    seen.push({ account, limited, stream: body.stream === true, prompt: body.prompt_cache_key })
    if (limited) {
      exhausted = -1
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' })
      res.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Synthetic account limit' } }))
      return
    }
    reply(body, res)
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'Unexpected fixture request' } }))
  }
})

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

function close(server) {
  return new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  })
}

const scratch = path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(scratch, 'round-'))
const home = path.join(session, 'home')
const exe = path.join(session, 'CarteLink-CLI.exe')
await copyFile(app, exe)
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(session, 'server')
await mkdir(env.CARTELINK_HOME)

async function command(args, { input = '', rejection = false } = {}) {
  const child = spawn(exe, args, { env, cwd: session, windowsHide: true, timeout: 45000, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.resume()
  child.stdin.end(input)
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  let data
  try { data = JSON.parse(output) } catch { throw new Error(args[0] + ' produced no valid JSON (exit ' + code + ')') }
  assert([priorSecret, ...secrets].every(secret => !output.includes(secret)), 'Test credential appeared in CLI output')
  if (rejection) assert(!data.ok, 'Expected command to reject the test case')
  else assert(code === 0 && data.ok, args[0] + ' failed: ' + data.message)
  return data
}

// Exercise the real transport, account selection and retry together. Codex
// sends exactly one logical prompt here, so one request per run is expected
// except when CarteLink retries a synthetic 429 on the next key.
async function exerciseRouting(port) {
  const { snapshot } = await command(['state'])
  const accounts = secrets.map((_, i) => snapshot.accounts[i])
  assert(accounts.every(account => account?.id), 'Mock accounts missing from server state')
  async function prompt(count = 1) {
    const before = seen.length
    await runClientSmoke({ home, port, clients: ['codex'], expect: marker })
    const calls = seen.slice(before)
    assert(calls.length === count && calls.every(c => c.stream), 'Unexpected Codex request count or streaming mode')
    return calls
  }
  await command(['policy', 'round-robin'])
  const cycle = []
  for (let i = 0; i < 4; i++) cycle.push((await prompt())[0].account)
  assert.equal(new Set(cycle.slice(0, 3)).size, 3)
  assert.equal(cycle[0], cycle[3])
  await command(['policy', 'manual'])
  await command(['choose', accounts[2].id])
  assert.equal((await prompt())[0].account, 2)
  assert.equal((await prompt())[0].account, 2)
  await command(['policy', 'drain'])
  await command(['choose', accounts[0].id])
  assert.equal((await prompt())[0].account, 0)
  assert.equal((await prompt())[0].account, 0)
  exhausted = 0
  const [failed, retry] = await prompt(2)
  assert(failed.limited && failed.account === 0 && !retry.limited && retry.account !== 0)
  assert(failed.prompt === retry.prompt, 'Retry changed the logical prompt')
  assert.equal((await prompt())[0].account, retry.account)
  console.log(JSON.stringify({ id: 'codex', accounts: 3, roundRobin: cycle.map(i => i + 1),
    manual: 3, drain: [1, retry.account + 1], retried429: true, ok: true }))
}

async function prepareAccounts(url) {
  if (!values['from-v3']) {
    for (const [i, secret] of secrets.entries()) {
      await command(['add-key', 'Local mock ' + (i + 1), url, model, 'custom'], { input: secret + '\n' })
    }
    return
  }
  const file = path.join(session, 'config.yaml')
  const text = [
    '# Managed by CarteLink 3 — synthetic API credentials only',
    'host: 127.0.0.1', 'port: 38170', 'api-keys:', '- cl-internal-fixture',
    'codex-api-key:', ...secrets.flatMap(key => [
      '- api-key: ' + key, '  base-url: ' + url, '  models:', '  - name: ' + model
    ]), ''
  ].join('\r\n')
  await writeFile(file, text, { flag: 'wx' })
  const preview = await command(['import-preview', file])
  const result = await command(['import', file, preview.revision])
  const { accounts } = result.snapshot
  assert.equal(accounts.length, secrets.length)
  assert(accounts.every(account => !account.enabled && !account.active && account.base === url && account.model === model))
  assert((await readFile(file, 'utf8')) === text, 'Migration changed the synthetic source file')
  for (const account of accounts) await command(['toggle', account.id])
  console.log(JSON.stringify({ imported: accounts.length, initiallyDisabled: true, sourceUntouched: true }))
}

let started = false
let passed = false
try {
  const upstreamPort = await listen(fixture)
  const reservation = http.createServer()
  const port = await listen(reservation)
  await close(reservation)
  const url = 'http://127.0.0.1:' + upstreamPort + '/v1'
  await command(['port', String(port)])
  await prepareAccounts(url)
  started = true
  await command(['start'])
  await command(['verify'])
  for (const id of ids) {
    const files = Object.entries(seed[id]).map(([relative, text]) => ({ name: path.join(home, relative), text }))
    for (const file of files) {
      await mkdir(path.dirname(file.name), { recursive: true })
      await writeFile(file.name, file.text, { flag: 'wx' })
    }
    const original = await command(['preview', id])
    assert(original.revision && original.detail, 'No preview details')
    for (const file of files) {
      assert(await readFile(file.name, 'utf8') === file.text, 'Preview modified configuration')
      assert(!existsSync(file.name + '.cartelink.v2.bak'), 'Preview created a backup')
    }
    // Simulate an editor changing the file while the preview is open.
    const edited = files.at(-1)
    edited.text += '\n'
    await writeFile(edited.name, edited.text)
    await command(['connect', id, original.revision], { rejection: true })
    assert(await readFile(edited.name, 'utf8') === edited.text, 'A stale preview overwrote an edit')
    const preview = await command(['preview', id])
    await command(['connect', id, preview.revision])
    assert(existsSync(files[0].name + '.cartelink.v2.bak'), 'Backup was not created')
    await assertProtectedBackup(files[0].name)
    if (values.backup && id === 'codex') await exerciseBackupVault({ home, session, env, command })
    const before = seen.length
    const [result] = await runClientSmoke({ home, port, clients: [id], expect: marker })
    const requests = seen.length - before
    assert(requests > 0, 'No fixture requests originated from this client')
    if (values.rotation && id === 'codex') await exerciseRouting(port)
    await command(['undo', id])
    for (const file of files) {
      assert(await readFile(file.name, 'utf8') === file.text, 'Undo must restore the exact original bytes')
      assert(!existsSync(file.name + '.cartelink.v2.bak'), 'Undo left a stale backup')
    }
    console.log(JSON.stringify({ ...result, requests, restored: true }))
  }
  passed = true
} finally {
  try {
    if (started) await command(['stop'])
  } finally {
    await close(fixture)
  }
  if (passed) {
    const actual = await realpath(session)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('round-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  } else console.error('Retained isolated test directory:', session)
}
