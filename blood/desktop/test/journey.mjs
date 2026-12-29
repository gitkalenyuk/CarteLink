// Drives the QA-only headless Blood executable with a local Responses server.
// No window is opened on the Windows desktop. Never use an existing profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { sandboxEnvironment } from '../../clients/test/cli-smoke.mjs'

const target = fileURLToPath(new URL('../../../target', import.meta.url))
const app = resolve(process.argv[2])
const cli = join(target, 'blood', 'Release', 'CarteLink-CLI.exe')
await Promise.all([access(app), access(cli)])
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
for (const client of ['codex', 'opencode']) {
  const home = await mkdtemp(join(target, 'journey-check-'))
  const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: join(home, 'profile') }
  const received = []
  const upstream = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    received.push([req.method, req.url, req.headers.authorization === 'Bearer qa-fixture-123', JSON.parse(data || '{}').model])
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
    const child = spawn(exe, args, { env, windowsHide: true, cwd: home, timeout: 50000, stdio: ['ignore', 'pipe', 'pipe'] })
    const data = []
    child.stdout.on('data', b => data.push(b))
    child.stderr.on('data', b => data.push(b))
    const [exit] = await once(child, 'close')
    const out = Buffer.concat(data).toString('utf8')
    assert(!out.includes('qa-fixture-123') && !out.includes('cl-api-'), 'Fixture key leaked')
    assert.equal(exit, 0, client + ' ' + args[0] + ' failed at journey step ' + exit + (exe === app ? ' ' + out.slice(-240) : ''))
    return exe === cli ? JSON.parse(out).snapshot : out
  }
  try {
    await writeFile(join(home, 'fixture.txt'), 'isolated CarteLink QA')
    // Make discovery deterministic even on a machine without the clients.
    // These are empty path markers. Nothing in this directory is executed.
    const bin = join(home, '.local', 'bin')
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, client + '.exe'), '')
    const file = client === 'codex' ? join(home, '.codex/config.toml') : join(home, '.config/opencode/opencode.json')
    await mkdir(dirname(file), { recursive: true })
    const before = Buffer.from(client === 'codex' ? '# ці дані зберігаємо\r\nmodel = "before"\r\n' : '{"model":"original/sample"}\r\n')
    await writeFile(file, before)
    const port = await listen(upstream)
    const reserve = createServer()
    const gatewayPort = await listen(reserve)
    await new Promise(done => reserve.close(done))
    const fresh = await invoke(cli, ['port', String(gatewayPort)])
    assert(!fresh.running && fresh.accounts.length === 0)
    await invoke(app, [client, String(port)])
    const result = await invoke(cli, ['state'])
    assert.equal(result.accounts.length, 1)
    assert.equal(result.accounts[0].requests, 1)
    assert.equal(result.accounts[0].grant, true)
    assert(!result.clients.some(c => c.backup || c.connected))
    assert.deepEqual(await readFile(file), before)
    const expected = [['POST', '/v1/responses', true, 'journey']]
    if (client === 'opencode') expected.unshift(['GET', '/v1/models', true, undefined])
    assert.deepEqual(received, expected)
    const selection = client === 'opencode' ? 'model lookup before save' : 'manual model'
    console.log('PASS headless Blood • ' + client + ' • first frame, detect, ' + selection + ', add, pin, commit, test, diagnostics, exact undo')
  } finally {
    await invoke(cli, ['stop']).catch(() => {})
    await delay(300)
    await new Promise(done => upstream.close(done))
    if (dirname(home) === target && /^journey-check-[a-zA-Z0-9]{6}$/.test(basename(home)))
      await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}
