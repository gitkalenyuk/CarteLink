// Windows-only detection and NTFS transaction checks followed by one genuine
// OpenCode run. All install stubs, profiles, API keys and endpoints are local
// fixtures. Nothing in an installer directory or PATH is ever executed here.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { assertProtectedBackup } from './backup-vault.mjs'
import { close, listen, responsesFixture, sandboxCommand } from './client-fixture.mjs'
import { launchPrivate, sandboxEnvironment } from './cli-smoke.mjs'

assert(process.platform === 'win32', 'Run on an NTFS Windows test volume')
const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const { values } = parseArgs({ options: {
  cli: { type: 'string', default: path.join(target, 'blood/Release/CarteLink-CLI.exe') }
} })
const app = await realpath(values.cli)
const scratch = path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(scratch, 'windows-paths-'))
const exe = path.join(session, 'CarteLink-CLI.exe')
await copyFile(app, exe)
const home = path.join(session, 'Користувач 🌿')
const work = path.join(home, 'workspace')
const env = await sandboxEnvironment(home)
env.CARTELINK_HOME = path.join(session, 'service')
await mkdir(env.CARTELINK_HOME)
await mkdir(work)
const clientEnv = { ...env }
delete env.CARTELINK_CLIENT_HOME
delete env.XDG_CONFIG_HOME
env.PATH = path.join(home, 'empty-path')
await mkdir(env.PATH)
const secrets = [0, 1].map(() => 'fixture-' + randomBytes(24).toString('hex'))
const command = sandboxCommand({ exe, env, session, secrets })
const info = (reply, id) => reply.snapshot.clients.find(client => client.id === id)
const marker = 'LOCAL_WINDOWS_OK'
const model = 'fixture-model'
const { server, seen } = responsesFixture(secrets, model, marker)
const read = file => readFile(file, 'utf8')
const journal = file => file + '.cartelink.v2.bak'
const stage = async (file, text) => {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text, { flag: 'wx' })
}

async function discovery() {
  const clean = await command(['state'])
  assert(!info(clean, 'codex').found && !info(clean, 'opencode').found)
  const codex = path.join(env.LOCALAPPDATA, 'Programs/OpenAI/Codex/bin/codex.exe')
  const opencode = path.join(env.APPDATA, 'npm/opencode.cmd')
  await stage(codex, 'metadata only')
  await stage(opencode, 'metadata only')
  const found = await command(['state'])
  assert(info(found, 'codex').found && info(found, 'opencode').found)
  await unlink(codex)
  await unlink(opencode)
  env.CODEX_INSTALL_DIR = path.join(home, 'Окремі програми')
  env.PNPM_HOME = path.join(home, 'менеджер')
  await stage(path.join(env.CODEX_INSTALL_DIR, 'codex.exe'), 'metadata only')
  await stage(path.join(env.PNPM_HOME, 'bin/opencode.exe'), 'metadata only')
  const custom = await command(['state'])
  assert(info(custom, 'codex').found && info(custom, 'opencode').found)
  assert(info(custom, 'opencode').path === path.join(home, '.config/opencode/opencode.json'))
}

async function locationChecks(id, folder, name, original) {
  const pathA = path.join(folder, name)
  const saved = folder + '-saved'
  const other = folder + '-other'
  const pathB = path.join(other, name)
  await stage(pathA, original)
  await stage(pathB, original)
  const review = await command(['preview', id])
  assert(review.revision && review.detail.includes(pathA))
  const variable = id === 'codex' ? 'CODEX_HOME' : 'OPENCODE_CONFIG_DIR'
  env[variable] = other
  await command(['connect', id, review.revision], { rejection: true })
  env[variable] = folder
  assert(await read(pathB) === original && !existsSync(journal(pathB)))

  // Exchanging two identical directories must expire the preview.
  await rename(folder, saved)
  await rename(other, folder)
  await command(['connect', id, review.revision], { rejection: true })
  assert(await read(pathA) === original && !existsSync(journal(pathA)))
  await rename(folder, other)
  await rename(saved, folder)

  // A junction before the last path component must not bypass nofollow.
  const before = await command(['preview', id])
  await rename(folder, saved)
  await symlink(other, folder, 'junction')
  try {
    const denied = await command(['connect', id, before.revision], { rejection: true })
    assert(denied.message.includes('посилань'))
    assert(await read(pathB) === original && !existsSync(journal(pathB)))
  } finally {
    await unlink(folder)
    await rename(saved, folder)
  }
  assert(await read(pathA) === original && !existsSync(journal(pathA)))

  // Same path, same bytes, different underlying file.
  const fresh = await command(['preview', id])
  await rename(pathA, pathA + '.prior')
  await stage(pathA, original)
  await command(['connect', id, fresh.revision], { rejection: true })
  assert(await read(pathA) === original && !existsSync(journal(pathA)))
}

let started = false
let passed = false
try {
  await discovery()
  const upstreamPort = await listen(server)
  const reservation = http.createServer()
  const port = await listen(reservation)
  await close(reservation)
  const upstream = 'http://127.0.0.1:' + upstreamPort + '/v1'
  await command(['port', String(port)])
  await command(['add-key', 'Windows fixture', upstream, model, 'custom'], { input: secrets[0] + '\n' })
  started = true
  await command(['start'])
  await command(['verify'])
  env.CODEX_HOME = path.join(home, 'Код')
  env.OPENCODE_CONFIG_DIR = path.join(home, 'Конфігурація')
  await locationChecks('codex', env.CODEX_HOME, 'config.toml', '# Налаштування\r\nmodel="old"\r\n')
  await locationChecks('opencode', env.OPENCODE_CONFIG_DIR, 'opencode.jsonc', '// Білий аркуш\r\n{}\r\n')
  for (const bad of [path.join(home, '.codex/auth.json'), path.join(home, 'x.json:stream.json'), 'relative.json']) {
    env.OPENCODE_CONFIG = bad
    await command(['preview', 'opencode'], { rejection: true })
  }
  delete env.OPENCODE_CONFIG
  const pathA = path.join(env.OPENCODE_CONFIG_DIR, 'opencode.jsonc')
  const program = { ...clientEnv, OPENCODE_CONFIG_DIR: env.OPENCODE_CONFIG_DIR }
  const { version } = await launchPrivate('opencode', ['run', '--help'], program, work)
  const v2 = Number(version.match(/^(?:opencode\s+)?v?(\d+)\./i)[1]) >= 2
  const settings = { baseURL: upstream, apiKey: secrets[1] }
  const foreign = { name: 'Other', models: { [model]: { name: 'Other' } },
    ...(v2 ? { package: 'aisdk:@ai-sdk/openai', settings } : { npm: '@ai-sdk/openai', options: settings }) }
  const map = v2 ? 'providers' : 'provider'
  const agents = v2 ? 'agents' : 'agent'
  const noOverride = { $schema: 'https://opencode.ai/config.json', model: 'other/' + model,
    [map]: { other: foreign }, [agents]: { plan: { model: 'other/' + model } } }
  if (v2) {
    for (const extra of [
      { agents: { title: { model: 'other/' + model } } },
      { providers: { cartelink: foreign } },
      { policies: [{ action: 'provider.use', resource: 'carte*', effect: 'deny' }] }
    ]) {
      const bad = JSON.stringify({ ...noOverride, ...extra })
      await writeFile(pathA, bad)
      await command(['preview', 'opencode'], { rejection: true })
      assert(await read(pathA) === bad && !existsSync(journal(pathA)))
    }
  }
  const original = '// Особисте 🌿\r\n' + JSON.stringify(noOverride) + '\r\n'
  await writeFile(pathA, original)
  const review = await command(['preview', 'opencode'])
  const applied = await command(['connect', 'opencode', review.revision])
  assert(info(applied, 'opencode').connected)
  const active = await read(pathA)
  assert(active.includes(JSON.stringify(foreign)) && active.includes('Особисте 🌿'))
  assert(active.includes('127.0.0.1:' + port + '/v1') && !active.includes(secrets[0]))
  assert(!(await assertProtectedBackup(pathA)).includes(secrets[1]))
  const prior = seen.length
  const { stdout } = await launchPrivate('opencode', ['run', '--format', 'json',
    'Respond with only ' + marker + '. Do not call tools.'], program, work)
  const answer = stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
    .filter(event => event.type === 'text').map(event => event.part.text).join('')
  assert(answer.trim() === marker)
  const traffic = seen.slice(prior)
  assert(traffic.length && traffic.every(request => request.account === 0), 'A foreign provider received a request')
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ model: 'other/' + model, [map]: { other: foreign } })
  const blocked = info(await command(['state']), 'opencode')
  assert(!blocked.connected && blocked.error.includes('OPENCODE_CONFIG_CONTENT'))
  await command(['preview', 'opencode'], { rejection: true })
  await command(['undo', 'opencode'])
  assert(await read(pathA) === original && !existsSync(journal(pathA)))
  console.log(JSON.stringify({ version, discovery: true, rejectedPathChanges: 8, junctions: 2,
    format: map, requests: traffic.length, foreignRequests: 0, inlineRejected: true, restored: true }))
  passed = true
} finally {
  try {
    if (started) {
      let state = (await command(['stop'])).snapshot
      const end = Date.now() + 15000
      while (state.stopping && Date.now() < end) {
        await pause(100)
        state = (await command(['state'])).snapshot
      }
      assert(!state.running && !state.stopping)
    }
  } finally { await close(server) }
  if (passed) {
    const actual = await realpath(session)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('windows-paths-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  } else console.error('Retained isolated test directory:', session)
}
