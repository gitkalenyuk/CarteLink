// Isolated Windows queue fixture. No clipboard calls, credentials from the host,
// provider connections or writes to installed clients. The only configured
// upstream is a throwaway loopback server and all upstream keys are generated.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { assertProtectedBackup, priorSecret } from '../backup-vault.mjs'
import { runClientSmoke, sandboxEnvironment } from '../cli-smoke.mjs'
import { close, listen, responsesFixture, sandboxCommand, seed } from '../client-fixture.mjs'

const target = fileURLToPath(new URL('../../../../target/', import.meta.url))
const scratch = path.join(target, 'clients-dev')
const mac = process.platform === 'darwin'
const marker = 'QUEUE_' + randomBytes(10).toString('hex')
const aliases = ['cartelink-main', 'cartelink-fast', 'cartelink-max']
const models = ['fixture-global', 'fixture-overlap', 'fixture-code', 'fixture-chat']
const upstream = models.map(() => 'fixture-' + randomBytes(24).toString('hex'))
const credentials = [priorSecret, ...upstream]

function assertPublic(text) {
  assert(!credentials.some(secret => text.includes(secret)) &&
    !/cl-(?:api-)?[0-9a-f]{64}|pool-grant-|\b(?:grant_key|grant_id|pool_grant)\b/i.test(text),
  'Private credential or internal grant in a public response')
}

function providers() {
  const fixtures = models.map((model, i) => responsesFixture([upstream[i]], model, marker))
  const trace = []
  const pending = new Map()
  const server = http.createServer(async (req, res) => {
    try {
      const account = upstream.findIndex(secret => req.headers.authorization === 'Bearer ' + secret)
      const event = { account, code: 0 }
      trace.push(event)
      res.once('finish', () => { event.code = res.statusCode })
      assert(account >= 0 && req.method === 'POST' && req.url === '/v1/responses')
      const fault = pending.get(account)
      if (!fault) {
        fixtures[account].server.emit('request', req, res)
        return
      }
      pending.delete(account)
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        assert(raw.length < 4000000)
      }
      assert(JSON.parse(raw).model === models[account], 'Model mismatch on synthetic failure')
      fault.started()
      await fault.wait
      const headers = { 'Content-Type': 'application/json' }
      if (fault.status !== 402) headers['Retry-After'] = '60'
      else if (fault.variant === 'provider-wait') headers['Retry-After'] = '480'
      res.writeHead(fault.status, headers)
      if (fault.status === 402) {
        const refusal = { error: { code: 402, message: 'FixtureOnlyPayment', metadata: { limit_source: 'api_key' } } }
        if (fault.variant === 'broken') return res.end('{"error":')
        if (fault.variant === 'empty') return res.end()
        if (fault.variant === 'output') refusal.output = [{ type:'function_call',name:'test_only' }]
        if (fault.variant === 'policy') refusal.error.code = 'content_filter'
        return res.end(JSON.stringify(refusal))
      }
      res.end(JSON.stringify({ error: {
        code: fault.status === 429 ? 'rate_limit_exceeded' : 'service_unavailable', message: 'Synthetic pause'
      } }))
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end('{}')
    }
  })
  function fail(account, status, hold = false, variant = 'normal') {
    assert(!pending.has(account))
    const { promise: entered, resolve: started } = Promise.withResolvers()
    const { promise: wait, resolve: release } = Promise.withResolvers()
    if (!hold) release()
    pending.set(account, { status, started, wait, variant })
    return { entered, release }
  }
  function expectModel(account, name, permitted = []) {
    const actual = []
    fixtures[account] = responsesFixture([upstream[account]], name, marker, permitted, model => actual.push(model))
    return actual
  }
  return { server, trace, fail, expectModel }
}

function local(port, token, endpoint, model) {
  const data = model ? JSON.stringify({ model, input: 'local routing probe', stream: false }) : ''
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: endpoint, agent: false, method: data ? 'POST' : 'GET', timeout: 15000,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => {
        text += chunk
        if (text.length > 1048576) res.destroy(new Error('Oversized gateway response'))
      })
      res.once('error', reject)
      res.once('end', () => resolve({ code: res.statusCode, text }))
    })
    req.once('timeout', () => req.destroy(new Error('Local request timed out')))
    req.once('error', reject)
    req.end(data)
  }).then(({ code, text }) => {
    assertPublic(text)
    try { return { code, body: JSON.parse(text) } } catch { throw new Error('Invalid gateway JSON') }
  })
}

async function setup(session, cli, providers, options) {
  const home = path.join(session, 'home')
  const exe = mac ? cli : path.join(session, 'CarteLink-CLI.exe')
  if (!mac) await copyFile(cli, exe)
  const env = mac ? {
    HOME: home, CARTELINK_CLIENT_HOME: home, TMPDIR: path.join(session, 'tmp'),
    LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8'
  } : await sandboxEnvironment(home)
  if (mac) await mkdir(env.TMPDIR, { mode: 0o700 })
  env.CARTELINK_HOME = path.join(session, 'server')
  env.PATH = path.join(session, 'detected')
  await mkdir(env.CARTELINK_HOME, { mode: 0o700 })
  await mkdir(env.PATH, { mode: 0o700 })
  const configs = {}
  for (const id of options.tiers ? ['codex', 'opencode', 'claude'] : ['codex', 'opencode']) {
    // Make doctor deterministic without searching the user's PATH. These
    // inert files are only used by detection, never passed to runClientSmoke.
    const markerFile = path.join(env.PATH, mac ? id : id + '.exe')
    await writeFile(markerFile, mac ? '#!/bin/sh\nexit 78\n' : 'detection only', { flag: 'wx', mode: 0o700 })
    const [[relative, sample]] = Object.entries(seed[id])
    const text = id === 'claude' ? JSON.stringify({ env: {
      KEEP_LOCAL: 'ok', ANTHROPIC_API_KEY: priorSecret,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'prev-haiku',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'prev-sonnet',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'prev-opus'
    } }) : sample
    const file = path.join(home, relative)
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, text, { flag: 'wx', mode: 0o600 })
    configs[id] = { file, text }
  }
  const upstreamPort = await listen(providers.server)
  const reserved = http.createServer()
  const port = await listen(reserved)
  await close(reserved)
  const command = sandboxCommand({ exe, env, session, secrets: credentials })
  async function run(args, options) {
    const reply = await command(args, options)
    assertPublic(JSON.stringify(reply))
    return reply
  }
  function doctor() {
    const result = spawnSync(exe, ['doctor'], { cwd: session, env, windowsHide: true, encoding: 'utf8',
      timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] })
    assert(result.status === 0, 'doctor failed')
    assertPublic(result.stdout)
    let report
    try { report = JSON.parse(result.stdout) } catch { throw new Error('Invalid diagnostics JSON') }
    assert(!/pool-[0-9a-f]{32}|fixture-|Черга/i.test(result.stdout), 'Identifying details in diagnostics')
    return report
  }
  async function original(id) {
    const { file, text } = configs[id]
    assert(await readFile(file, 'utf8') === text && !existsSync(file + '.cartelink.v2.bak'),
      id + ' original bytes or backup state changed')
  }
  async function key(id, scoped = true) {
    const { file } = configs[id]
    const stat = await lstat(file)
    assert(stat.isFile() && stat.nlink === 1 && stat.size <= 2 * 1024 * 1024 && await realpath(file) === file)
    const text = await readFile(file, 'utf8')
    assert(text.includes('http://127.0.0.1:' + port + (id === 'claude' ? '"' : '/v1')) && text.includes(aliases[0]))
    assert(!upstream.some(value => text.includes(value)), 'Upstream credential written to a client')
    const keys = text.match(/cl-(?:api-)?[0-9a-f]{64}/g) ?? []
    assert(keys.length === 1 && keys[0].startsWith('cl-api-') === scoped, 'Wrong local grant in ' + id)
    if (!credentials.includes(keys[0])) credentials.push(keys[0])
    if (mac) {
      assert.equal(stat.mode & 0o7777, 0o600)
      const journal = await lstat(file + '.cartelink.v2.bak')
      assert(journal.isFile() && journal.nlink === 1 && (journal.mode & 0o7777) === 0o600)
    }
    assert(!(await assertProtectedBackup(file)).includes(keys[0]), 'Plaintext key in client journal')
    return keys[0]
  }
  async function boot() {
    await run(['port', String(port)])
    const base = 'http://127.0.0.1:' + upstreamPort + '/v1'
    for (const [i, model] of models.entries()) {
      if (i === 2) {
        const { snapshot } = await run(['default-scope', 'pools', 'shared'])
        assert(snapshot.new_scope === 'pools' && snapshot.accounts.every(a => !a.pools_only && !a.private_only))
        await run(['default-scope', 'private', 'shared'], { rejection: true })
      }
      await run(['add-key', 'Local ' + (i + 1), base, model, 'custom'], { input: upstream[i] + '\n' })
    }
    const { snapshot } = await run(['state'])
    assert(snapshot.accounts.length === 4 && snapshot.pools.length === 0)
    assert(snapshot.accounts.every((a, i) => a.scope_revision && !a.private_only && a.pools_only === (i > 1)))
    assert(snapshot.new_scope === 'pools')
    await run(['default-scope', 'shared', 'pools'])
    const ids = models.map(model => snapshot.accounts.find(item => item.model === model).id)
    assert(new Set(ids).size === 4)
    await run(['policy', 'manual'])
    await run(['choose', ids[0]])
    await run(['activity', 'on'])
    await run(['start'])
    await run(['verify'])
    return ids
  }
  async function stop() {
    let { snapshot } = await command(['stop'])
    if (snapshot.running || snapshot.stopping) {
      for (let i = 0; i < 80 && (snapshot.running || snapshot.stopping); i++) {
        await pause(100)
        snapshot = (await command(['state'])).snapshot
      }
      assert(!snapshot.running && !snapshot.stopping, 'Isolated gateway failed to stop')
    }
  }
  const { trace, fail } = providers
  async function catalog(token, members, extra = [], roles = aliases) {
    const start = trace.length
    const { code, body } = await local(port, token, '/v1/models')
    if (!members) {
      assert.equal(code, 401, 'Revoked, disabled or paused token unexpectedly authorized')
    } else {
      assert.equal(code, 200)
      const visible = body.data.map(item => item.id)
      assert.deepEqual(visible.sort(), [...roles, ...members.map(i => models[i]), ...extra].sort(), 'Model list escaped its grant')
      for (const [i, name] of models.entries()) {
        const single = await local(port, token, '/v1/models/' + name)
        assert.equal(single.code, members.includes(i) ? 200 : 404, 'Single-model route escaped its grant')
        if (single.code === 200) assert(single.body.id === name)
      }
    }
    assert.equal(trace.length, start, 'Discovery exposed a local key to an upstream')
  }
  async function ask(token, expected, model = aliases[0], allowed = [200]) {
    const start = trace.length
    const { code, body } = await local(port, token, '/v1/responses', model)
    assert(allowed.includes(code), 'Unexpected gateway status ' + code + ' for ' + model)
    assert.deepEqual(trace.slice(start), expected.map(v => typeof v === 'number'
      ? { account: v, code: 200 } : { account: v[0], code: v[1] }), 'Unexpected route for ' + model)
    if (code === 200) assert(body.output?.[0]?.content?.[0]?.text === marker, 'Wrong synthetic response')
    else {
      assert(body.error, 'Expected a structured failure')
      assert(!JSON.stringify(body).includes('FixtureOnlyPayment'), 'Provider billing details were exposed')
    }
  }
  async function revoked(token) {
    await catalog(token, null)
    await ask(token, [], aliases[0], [401])
  }
  async function smoke(id, role) {
    assert(!mac, 'Use blood/macos/clients/live.mjs for the real macOS binaries')
    const [result] = await runClientSmoke({ home, port, clients: [id], expect: marker, role })
    const version = result.version.match(/\d+\.\d+\.\d+/)?.[0]
    assert(version)
    return { id, version }
  }
  return { run, boot, stop, key, original, doctor, catalog, ask, revoked, models, smoke, trace, fail, configs, expectModel: providers.expectModel }
}

export async function inSandbox(cli, test, options = {}) {
  assert((mac || process.platform === 'win32') && Number(process.versions.node.split('.')[0]) >= 24,
    'Windows or an isolated GitHub Actions Mac and Node.js 24+ required')
  if (mac) await import('../../../macos/isolated.mjs')
  const name = mac ? 'CarteLink' : 'CarteLink-CLI.exe'
  assert(cli && path.basename(cli) === name, 'Specify --cli followed by the built executable')
  const app = await realpath(cli)
  assert(path.basename(app) === name && (await lstat(app)).isFile())
  let root
  if (mac) {
    // All workers on a Mac must use the exact binary extracted and verified
    // by ci.sh, with the original code signature and bundled resources.
    assert(path.isAbsolute(cli) && cli === app && app.endsWith('/expanded/CarteLink.app/Contents/MacOS/CarteLink'))
    assert((await lstat(app)).mode & 0o100)
    root = await realpath(process.env.RUNNER_TEMP)
  } else {
    for (const dir of [target, scratch]) {
      await mkdir(dir, { recursive: true })
      assert((await lstat(dir)).isDirectory() && await realpath(dir) === path.resolve(dir), 'Invalid sandbox directory')
    }
    root = await realpath(scratch)
  }
  const session = await mkdtemp(path.join(root, 'queues-'))
  const targets = providers()
  try {
    const lab = await setup(session, app, targets, options)
    try {
      return await test(lab, await lab.boot())
    } finally { await lab.stop() }
  } finally {
    if (targets.server.listening) await close(targets.server)
    const actual = await realpath(session)
    assert(actual === session && path.dirname(actual) === root && /^queues-[A-Za-z0-9]{6}$/.test(path.basename(actual)))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  }
}
