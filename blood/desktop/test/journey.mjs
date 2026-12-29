// Drives the QA-only headless Blood executable with a local Responses server.
// No application window is opened. Never use an existing profile or keychain.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'

const mac = process.platform === 'darwin'
if (mac) await import('../../macos/isolated.mjs')
const cpu = mac || process.argv[3] === '--outline'
const target = mac ? await realpath(process.env.RUNNER_TEMP) : fileURLToPath(new URL('../../../target', import.meta.url))
const app = await realpath(resolve(process.argv[2]))
if (mac) {
  const tests = await realpath(fileURLToPath(new URL('../../../target/macos', import.meta.url)))
  assert.equal(dirname(dirname(app)), tests)
  assert.match(basename(dirname(app)), /^render\.[a-zA-Z0-9]{6}$/)
  assert.equal(basename(app), 'journey')
}
const cli = cpu ? app : join(target, 'blood', 'Release', 'CarteLink-CLI.exe')
await Promise.all([access(app), access(cli)])
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
for (const route of ['pinned', 'shared', 'pool']) for (const client of ['codex', 'opencode']) {
  const shared = route === 'shared'
  const named = route === 'pool'
  const sequence = named ? [2, 1, 2] : shared ? [1, 2, 1] : [1]
  const home = await mkdtemp(join(target, 'journey-check-'))
  const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: join(home, 'profile') }
  env.PATH = join(home, '.local', 'bin')
  env.CARTELINK_QA_CPU = cpu ? '1' : '0'
  env.CARTELINK_QA_QUEUE = shared ? '1' : '0'
  env.CARTELINK_QA_POOL = named ? '1' : '0'
  if (mac) {
    for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH']) delete env[key]
    Object.assign(env, { TMPDIR: env.TEMP + '/', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', SHELL: '/bin/sh',
      RUNNER_TEMP: target, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS, RUNNER_ENVIRONMENT: process.env.RUNNER_ENVIRONMENT,
      RUNNER_OS: process.env.RUNNER_OS, CARTELINK_TEST_KEYCHAIN: process.env.CARTELINK_TEST_KEYCHAIN })
  }
  const received = []
  const upstream = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    const key = ['Bearer qa-fixture-123', 'Bearer qa-fixture-456'].indexOf(req.headers.authorization) + 1
    received.push([req.method, req.url, key, JSON.parse(data || '{}').model])
    await delay(120)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/v1/models') {
      return res.end(JSON.stringify({data: ['other', 'journey', 'qa-fixture-123', 'journey'].map(id => ({id}))}))
    }
    res.end(JSON.stringify({ id: 'resp_journey', object: 'response', status: 'completed', model: 'journey',
      output: [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'OK', annotations: [] }] }] }))
  })
  async function invoke(exe, args) {
    const control = ['state', 'stop', 'port'].includes(args[0])
    // Use one QA executable for the entire CPU journey. On macOS this keeps
    // all access to this temporary profile under one code signature.
    const action = cpu && control ? ['--fixture', ...args] : args
    const child = spawn(exe, action, { env, windowsHide: true, cwd: home, timeout: 50000, stdio: ['ignore', 'pipe', 'pipe'] })
    const data = []
    child.stdout.on('data', b => data.push(b))
    child.stderr.on('data', b => data.push(b))
    const [exit] = await once(child, 'close')
    const out = Buffer.concat(data).toString('utf8')
    assert(!out.includes('qa-fixture-') && !/cl-(?:api-)?[a-f0-9]{64}/i.test(out), 'Fixture key leaked')
    assert.equal(exit, 0, client + ' ' + route + ' ' + args[0] + ' failed at journey step ' + exit + (exe === app ? ' ' + out.slice(-240) : ''))
    return control ? JSON.parse(out).snapshot : out
  }
  try {
    await writeFile(join(home, 'fixture.txt'), 'isolated CarteLink QA')
    // Make discovery deterministic even on a machine without the clients.
    // These are nonempty discovery markers. Nothing in this directory is executed.
    const bin = join(home, '.local', 'bin')
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, client + (mac ? '' : '.exe')), 'discovery marker', { mode: 0o700, flag: 'wx' })
    const file = client === 'codex' ? join(home, '.codex/config.toml') : join(home, '.config/opencode/opencode.json')
    await mkdir(dirname(file), { recursive: true })
    const before = Buffer.from(client === 'codex' ? '# ці дані зберігаємо\r\nmodel = "before"\r\n' : '{"model":"original/sample"}\r\n')
    await writeFile(file, before, { mode: 0o600, flag: 'wx' })
    const port = await listen(upstream)
    const reserve = createServer()
    const gatewayPort = await listen(reserve)
    await new Promise(done => reserve.close(done))
    const fresh = await invoke(cli, ['port', String(gatewayPort)])
    assert(!fresh.running && fresh.accounts.length === 0 && fresh.pools.length === 0)
    await invoke(app, [client, String(port)])
    const result = await invoke(cli, ['state'])
    assert.equal(result.accounts.length, shared || named ? 2 : 1)
    assert.deepEqual(result.accounts.map(a => a.requests), named ? [1, 2] : shared ? [2, 1] : [1])
    assert.equal(result.accounts[0].grant, route === 'pinned')
    if (shared || named) assert.equal(result.accounts[1].grant, false)
    if (shared) assert.equal(result.policy, 'round-robin')
    assert.equal(result.pools.length, named ? 1 : 0)
    if (named) {
      const [first, second] = result.accounts.map(a => a.id)
      const [pool] = result.pools
      assert.equal(pool.name, 'Редакція QA')
      assert.equal(pool.policy, 'round-robin')
      assert.equal(pool.paused, false)
      assert(pool.ready && pool.enabled)
      assert.deepEqual(pool.members, [second, first])
      assert.deepEqual(pool.upcoming, [first, second, first, second])
      assert.equal(result.policy, 'drain')
      assert.deepEqual(result.upcoming, [first, first, first, first])
    }
    assert(!result.clients.some(c => c.backup || c.connected || c.pool_id || c.account_id))
    const restored = await readFile(file)
    if (!named) assert.deepEqual(restored, before)
    else if (client === 'codex') {
      const expected = Buffer.concat([before,Buffer.from("[projects.'journey-edit']\r\ntrust_level='untrusted'\r\n")])
      assert(restored.equals(expected),'Codex did not preserve the later project')
    } else {
      const clean = JSON.parse(restored.toString())
      assert(clean.theme === 'journey-edit' && clean.model === 'original/sample' && Object.keys(clean).length === 2,
        'OpenCode did not retain only the original model and the accepted theme')
    }
    const expected = sequence.map(n => ['POST', '/v1/responses', n, 'journey'])
    if (client === 'opencode') expected.unshift(['GET', '/v1/models', 1, undefined])
    assert.deepEqual(received, expected)
    const selection = client === 'opencode' ? 'model lookup before save' : 'manual model'
    const mode = named ? 'named queue 2→1→2, pause, targeted repair, resume' :
      shared ? 'second account and round robin 1→2→1' : 'pin to one account'
    console.log('PASS headless Blood • ' + (cpu ? 'CPU layout' : 'native render') + ' • ' + client + ' • first frame, detect, ' + selection + ', add, ' + mode + ', commit, test, diagnostics, ' + (named ? 'review, accept, undo with edits' : 'exact undo'))
  } finally {
    await invoke(cli, ['stop']).catch(() => {})
    await delay(300)
    await new Promise(done => upstream.close(done))
    if (dirname(home) === target && /^journey-check-[a-zA-Z0-9]{6}$/.test(basename(home)))
      await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}
