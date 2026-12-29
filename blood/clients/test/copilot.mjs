// GitHub Copilot CLI BYOK. All accounts, files and model answers are ephemeral.
// Pass --copilot only for the pinned, offline Windows binary.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sandboxEnvironment } from './cli-smoke.mjs'
import { assertProtectedBackup, priorSecret } from './backup-vault.mjs'
import { close, listen, responsesFixture, sandboxCommand } from './client-fixture.mjs'

const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const { values } = parseArgs({ options: {
  cli: { type: 'string', default: join(target, 'blood/Release/CarteLink-CLI.exe') },
  copilot: { type: 'string' }
} })
assert.equal(process.platform, 'win32')
const copilot = values.copilot && await realpath(values.copilot)
if (copilot) {
  const digest = createHash('sha256').update(await readFile(copilot)).digest('hex')
  assert.equal(digest, '6fbee884af6adbca811a089e1a450b00c6d20829dfe8d378e94157bda6068ed9',
    'Use the pinned Copilot CLI 1.0.129 binary')
}
const scratch = join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(join(scratch, 'copilot-'))
const exe = join(session, 'CarteLink-CLI.exe')
await copyFile(await realpath(values.cli), exe)
const home = join(session, 'home')
const cwd = join(home, 'work')
const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: join(session, 'server'),
  COPILOT_HOME: join(home, 'Окремий Copilot'), COPILOT_OFFLINE: 'true', COPILOT_AUTO_UPDATE: 'false',
  COPILOT_DISABLE_TELEMETRY: 'true', COPILOT_ALLOW_ALL: 'false', GH_CONFIG_DIR: join(home, 'gh'),
  GIT_CONFIG_GLOBAL: join(home, 'empty.gitconfig'), GITHUB_COPILOT_DISABLE_TELEMETRY: 'true' }
// Both clients must resolve their own explicit, synthetic home directories.
delete env.CARTELINK_CLIENT_HOME
for (const dir of [cwd, env.CARTELINK_HOME, env.COPILOT_HOME, env.GH_CONFIG_DIR]) await mkdir(dir)
const secrets = Array.from({ length: 3 }, () => 'fixture-' + randomBytes(22).toString('hex'))
const command = sandboxCommand({ exe, env, session, secrets })
const model = 'fixture-model'
const marker = 'CarteLink-LOCAL-READY'
const { server, seen, limit } = responsesFixture(secrets, model, marker)
const config = join(env.COPILOT_HOME, 'providers.json')
const settings = join(env.COPILOT_HOME, 'settings.json')
const settingsBefore = '{"theme":"auto"}\r\n'
const prior = { name: 'mine', type: 'openai', baseUrl: 'http://127.0.0.1:1/v1', apiKey: priorSecret }
const priorModel = { provider: 'mine', id: 'main', name: 'Already here', wireModel: 'old' }
const before = JSON.stringify({ providers: [prior], models: [priorModel] }, null, 2).replaceAll('\n', '\r\n') + '\r\n'
const backup = config + '.cartelink.v2.bak'
let started = false
let passed = false
let upstream
let port

async function request() {
  const { providers } = JSON.parse(await readFile(config, 'utf8'))
  const provider = providers[1]
  assert.equal(provider.baseUrl, 'http://127.0.0.1:' + port + '/v1')
  if (copilot) {
    const flags = ['--no-auto-update', '--disable-client-telemetry', '--disable-builtin-mcps',
      '--no-custom-instructions', '--no-color', '--no-ask-user', '--sync-session=off',
      '--no-experimental', '--deny-tool=shell,write,read,url', '--model=cartelink/main',
      '--silent', '-p', 'Reply only with the word OK. Never run any tools.']
    const child = spawn(copilot, flags, { cwd, env, windowsHide: true, timeout: 45000, stdio: ['ignore', 'pipe', 'pipe'] })
    const buffers = []
    child.stdout.on('data', x => buffers.push(x))
    child.stderr.resume()
    const [code] = await once(child, 'close')
    assert(code === 0 && Buffer.concat(buffers).toString().includes(marker),
      'Offline Copilot CLI did not receive its local answer, exit ' + code + ', upstream count ' + seen.length)
  } else {
    const res = await fetch(provider.baseUrl + '/responses', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + provider.apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'cartelink-main', input: 'local test' })
    })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).output[0].content[0].text, marker)
  }
}

async function link(id = '') {
  const owner = id ? [id] : []
  const preview = await command(['preview', 'copilot', ...owner])
  assert(preview.detail.includes(config) && preview.detail.includes('copilot --model cartelink/main'))
  const result = await command(['connect', 'copilot', preview.revision, ...owner])
  const account = result.snapshot.clients.find(c => c.id === 'copilot')
  assert(account.connected && account.backup && (account.account_id || '') === id)
  const text = await readFile(config, 'utf8')
  assert(secrets.every(secret => !text.includes(secret)))
  const { providers, models } = JSON.parse(text)
  assert.equal(providers.length, 2)
  assert.equal(models.length, 2)
  assert.deepEqual(providers[0], prior)
  assert.deepEqual(models[0], priorModel)
  const { apiKey, ...entry } = providers[1]
  assert(apiKey.startsWith('cl-') && !apiKey.includes(priorSecret))
  assert.deepEqual(entry, { name: 'cartelink', type: 'openai', wireApi: 'responses',
    transport: 'http', baseUrl: 'http://127.0.0.1:' + port + '/v1' })
  assert.deepEqual(models[1], { provider: 'cartelink', id: 'main', wireModel: 'cartelink-main', name: 'CarteLink' })
  await assertProtectedBackup(config)
  return text
}

try {
  upstream = await listen(server)
  const reservation = createServer()
  port = await listen(reservation)
  await close(reservation)
  const state = await command(['state'])
  assert(state.snapshot.clients.find(c => c.id === 'copilot')?.path === config, 'Wrong synthetic Copilot directory')
  await writeFile(settings, settingsBefore)
  await writeFile(config, before)
  await command(['port', String(port)])
  for (const [i, secret] of secrets.entries()) {
    await command(['add-key', 'Local ' + (i + 1), 'http://127.0.0.1:' + upstream + '/v1', model, 'custom'], { input: secret + '\n' })
  }
  await command(['policy', 'round-robin'])
  const preview = await command(['preview', 'copilot'])
  assert(!existsSync(backup) && (await readFile(config, 'utf8')) === before)
  env.COPILOT_PROVIDER_BASE_URL = 'http://127.0.0.1:1/v1'
  await command(['connect', 'copilot', preview.revision], { rejection: true })
  delete env.COPILOT_PROVIDER_BASE_URL
  env.COPILOT_PROVIDERS_CONFIG = join(home, 'team.providers.json')
  await command(['connect', 'copilot', preview.revision], { rejection: true })
  assert(!existsSync(env.COPILOT_PROVIDERS_CONFIG))
  delete env.COPILOT_PROVIDERS_CONFIG
  await writeFile(config, before + ' ')
  await command(['connect', 'copilot', preview.revision], { rejection: true })
  assert(!existsSync(backup) && (await readFile(config, 'utf8')) === before + ' ')
  await writeFile(config, before)
  started = true
  const { snapshot } = await command(['start'])
  const owner = snapshot.accounts[2].id
  const shared = await link()
  assert.equal(await readFile(settings, 'utf8'), settingsBefore)
  for (const _ of [1, 2, 3, 1]) await request()
  assert.deepEqual(seen.map(r => r.account), [0, 1, 2, 0])
  assert(await readFile(config, 'utf8') === shared)
  limit(1)
  await request()
  assert.deepEqual(seen.slice(4).map(r => [r.account, r.limited]), [[1, true], [2, false]])
  await command(['grant-create', owner])
  const pinned = await link(owner)
  assert(shared !== pinned)
  await request()
  await request()
  assert.deepEqual(seen.slice(6).map(r => r.account), [2, 2])
  await command(['grant-revoke', owner])
  const changed = (await command(['state'])).snapshot.clients.find(c => c.id === 'copilot')
  assert(!changed.connected && changed.backup)
  const key = JSON.parse(pinned).providers[1].apiKey
  const denied = await fetch('http://127.0.0.1:' + port + '/v1/models', {
    headers: { authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(5000)
  })
  assert.equal(denied.status, 401)
  await denied.arrayBuffer()
  await command(['undo', 'copilot'])
  assert(await readFile(config, 'utf8') === before)
  assert(!existsSync(backup) && !existsSync(join(home, '.copilot/providers.json')))
  assert.equal(seen.length, 8)
  passed = true
  console.log(JSON.stringify({ client: copilot ? 'Copilot CLI 1.0.129' : 'Copilot registry', requests: seen.length,
    shared: [1, 2, 3, 1], limited: 2, retry: 3, pinned: [3, 3], revoked: true, restored: true }))
} finally {
  try {
    if (started) await command(['stop'])
  } finally { await close(server) }
  if (passed) {
    const path = await realpath(session)
    assert(dirname(path) === await realpath(scratch) && basename(path).startsWith('copilot-'))
    await rm(path, { recursive: true, force: false, maxRetries: 12, retryDelay: 200 })
  } else console.error('Retained isolated test directory:', session)
}
