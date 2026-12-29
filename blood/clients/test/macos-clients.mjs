// Run on a disposable macOS runner with an unlocked test Keychain. All
// secrets, home directories, commands and the upstream API are fixtures.
// No real editor, CLI login, shell profile or provider account is used.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { close, listen, responsesFixture, sandboxCommand, seed as sharedSeed } from './client-fixture.mjs'
import { priorSecret } from './backup-vault.mjs'

const seed = {
  ...sharedSeed,
  copilot: { '.copilot/providers.json': '{"providers": [], "models": null}\n' },
  kimi: { '.kimi-code/config.toml': '# Local Kimi Code\ntelemetry = false\n' }
}
const { values } = parseArgs({ options: { cli: { type: 'string' } } })
await import('../../macos/isolated.mjs')
assert(path.isAbsolute(values.cli ?? ''), 'Pass --cli /absolute/path/to/CarteLink')
const exe = await realpath(values.cli)
const scratch = await realpath(process.env.RUNNER_TEMP)
const session = await mkdtemp(path.join(scratch, 'cartelink-macos-clients-'))
const home = path.join(session, 'Тест Mac')
const env = {
  HOME: home, CARTELINK_HOME: path.join(session, 'profile'), CARTELINK_CLIENT_HOME: home,
  TMPDIR: path.join(session, 'tmp'), PATH: path.join(session, 'tools') + ':/usr/bin:/bin',
  LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8'
}
const secrets = [0, 1, 2, 3].map(() => 'fixture-' + randomBytes(24).toString('hex'))
const command = sandboxCommand({ exe, env, session, secrets })
const info = (reply, id) => reply.snapshot.clients.find(client => client.id === id)
const journal = file => file + '.cartelink.v2.bak'
const mode = async file => (await lstat(file)).mode & 0o7777
const read = file => readFile(file, 'utf8')
const model = 'fixture-local-mac'
const { server } = responsesFixture(secrets, model, 'LOCAL_MAC_OK')
const stage = async (file, text, permissions = 0o644) => {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, text, { flag: 'wx', mode: permissions })
  await chmod(file, permissions)
}

async function discovery() {
  const marker = path.join(session, 'executed')
  const shim = '#!/bin/sh\n: > "' + marker + '"\nexit 78\n'
  env.CARTELINK_CODEX_EXE = path.join(home, '.local/bin/codex')
  await stage(env.CARTELINK_CODEX_EXE, shim, 0o644)
  assert(!info(await command(['state']), 'codex').found, 'Not executable')
  await chmod(env.CARTELINK_CODEX_EXE, 0o777)
  assert(!info(await command(['state']), 'codex').found, 'Writable by everyone')
  await chmod(env.CARTELINK_CODEX_EXE, 0o755)
  const cli = path.join(session, 'installed/opencode')
  await stage(cli, shim, 0o755)
  await mkdir(path.join(home, '.opencode/bin'), { recursive: true, mode: 0o700 })
  await symlink(cli, path.join(home, '.opencode/bin/opencode'))
  await stage(path.join(home, '.local/bin/claude'), shim, 0o755)
  await stage(path.join(home, 'Library/pnpm/gemini'), shim, 0o755)
  env.QWEN_INSTALL_BIN_DIR = path.join(session, 'Qwen bin')
  await stage(path.join(env.QWEN_INSTALL_BIN_DIR, 'qwen'), shim, 0o755)
  await stage(path.join(home, '.local/bin/copilot'), shim, 0o755)
  await stage(path.join(home, '.kimi-code/bin/kimi'), shim, 0o755)
  const discovered = await command(['state'])
  for (const id of Object.keys(seed)) {
    const item = info(discovered, id)
    assert(item?.found, 'Undetected fixture ' + id)
    assert(item.path.startsWith(home + path.sep) && !existsSync(item.path), 'Unexpected configuration path for ' + id)
  }
  assert(!existsSync(marker), 'Discovery must never execute commands')
}

async function approvals() {
  const target = path.join(home, 'Окремі налаштування')
  const shadow = path.join(home, 'інша-тека')
  const paths = { CODEX_HOME: target, OPENCODE_CONFIG: path.join(target, 'profile.jsonc'),
    CLAUDE_CONFIG_DIR: target, GEMINI_CLI_HOME: target, QWEN_HOME: target,
    COPILOT_PROVIDERS_CONFIG: path.join(target, 'team.providers.json'), KIMI_CODE_HOME: path.join(target, 'Kimi') }
  Object.assign(env, paths)
  // CARTELINK_CLIENT_HOME takes precedence over every explicit override.
  const isolated = await command(['state'])
  for (const id of Object.keys(seed)) assert(!info(isolated, id).path.startsWith(target))
  delete env.CARTELINK_CLIENT_HOME
  const direct = await command(['state'])
  for (const [id, file] of Object.entries({ codex: 'config.toml', opencode: 'profile.jsonc',
    gemini: '.gemini/.env', claude: 'settings.json', qwen: 'settings.json',
    copilot: 'team.providers.json', kimi: 'Kimi/config.toml' })) {
    assert(info(direct, id).path === path.join(target, file), 'Misplaced override ' + id)
  }
  const config = path.join(target, 'config.toml')
  const original = '# ' + priorSecret + '\nmodel = "local-old"\n'
  await stage(config, original)
  const approve = () => command(['preview', 'codex'])
  const deny = revision => command(['connect', 'codex', revision], { rejection: true })
  let review = await approve()
  await chmod(config, 0o600)
  await deny(review.revision)
  review = await approve()
  await rename(config, config + '.old')
  await stage(config, original, 0o600)
  await deny(review.revision)
  review = await approve()
  await rename(target, shadow)
  await symlink(shadow, target, 'dir')
  await deny(review.revision)
  await command(['preview', 'codex'], { rejection: true })
  await unlink(target)
  await rename(shadow, target)
  await link(config, config + '.link')
  await command(['preview', 'codex'], { rejection: true })
  await unlink(config + '.link')
  assert(await read(config) === original && !existsSync(journal(config)))
  const other = await command(['preview', 'qwen'])
  env.QWEN_HOME = path.join(home, 'changed')
  await command(['connect', 'qwen', other.revision], { rejection: true })
  assert(!existsSync(env.QWEN_HOME))
  for (const key of Object.keys(paths)) delete env[key]
  env.CARTELINK_CLIENT_HOME = home
}

// Exercise each additional adapter with the real local gateway and mock
// provider. The CLI binaries themselves are tested on Windows.
async function useRegistry(id, file, port) {
  const text = await read(file)
  let apiKey, baseUrl
  if (id === 'copilot') {
    const { providers, models } = JSON.parse(text)
    const provider = providers.filter(p => p.name === 'cartelink')
    assert.equal(provider.length, 1)
    assert.equal(provider[0].wireApi, 'responses')
    assert(models.some(m => m.provider === 'cartelink' && m.id === 'main' && m.wireModel === 'cartelink-main'))
    apiKey = provider[0].apiKey
    baseUrl = provider[0].baseUrl
  } else {
    assert(/^default_model\s*=\s*"cartelink-main"/m.test(text), 'Missing default model')
    const section = text.split('[providers.cartelink]')[1]?.split('\n[')[0] ?? ''
    apiKey = section.match(/^api_key\s*=\s*"([^"]+)"/m)?.[1]
    baseUrl = section.match(/^base_url\s*=\s*"([^"]+)"/m)?.[1]
  }
  assert(baseUrl === 'http://127.0.0.1:' + port + '/v1' && apiKey?.startsWith('cl-'))
  const res = await fetch(baseUrl + '/responses', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'cartelink-main', input: 'local check' })
  })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).output[0].content[0].text, 'LOCAL_MAC_OK')
}

async function checkClient(id, initial, port) {
  const originals = Object.entries(seed[id]).map(([file, text]) => {
    // Let OpenCode create the standard .json first. A pre-existing JSONC
    // sibling must become the target on the second pass.
    const relative = initial || id !== 'opencode' ? file : file.slice(0, -1)
    return [path.join(home, relative), text]
  })
  const [[primary]] = originals
  const backup = journal(primary)
  if (initial) for (const [file, text] of originals) await stage(file, text)
  const review = await command(['preview', id])
  assert(review.revision && review.detail.includes(primary) && review.detail.includes('0600'))
  assert(!existsSync(backup) && existsSync(primary) === initial)
  await command(['connect', id, review.revision])
  const linked = info(await command(['state']), id)
  assert(linked.connected && linked.backup && linked.path === primary)
  if (!initial) assert(await mode(path.dirname(primary)) === 0o700)
  for (const [file] of originals) assert(await mode(file) === 0o600, 'Unexpected mode for ' + id)
  assert(await mode(backup) === 0o600)
  const sealed = await read(backup)
  assert(sealed.startsWith('CarteLink macOS Vault v1\n') && !sealed.includes(priorSecret))
  assert(!secrets.some(secret => sealed.includes(secret)), 'API key in journal')
  if (id === 'copilot' || id === 'kimi') await useRegistry(id, primary, port)
  if (id === 'codex' && initial) {
    const applied = await read(primary)
    await writeFile(primary, applied + '# editor\n')
    await command(['undo', id], { rejection: true })
    assert(await read(primary) === applied + '# editor\n')
    await writeFile(primary, applied)
    await writeFile(backup, sealed.slice(0, -8))
    await command(['undo', id], { rejection: true })
    assert(await read(primary) === applied)
    await writeFile(backup, sealed)
    await chmod(primary, 0o644)
    const exposed = info(await command(['state']), id)
    assert(!exposed.connected && exposed.error.includes('0600'))
    const repair = await command(['preview', id])
    await command(['connect', id, repair.revision])
    assert(await mode(primary) === 0o600)
  }
  await command(['undo', id])
  assert(!existsSync(backup))
  for (const [file, text] of originals) {
    if (initial) assert((await read(file)) === text && await mode(file) === 0o600)
    else assert(!existsSync(file))
  }
}

async function imports() {
  const folder = path.join(home, 'Library/Application Support/CarteLink')
  const file = path.join(folder, 'config.json')
  const contents = JSON.stringify({ schema: 3, apiKey: 'cl-' + secrets[2],
    cliproxy: { port: 39012, managementSecret: secrets[3] },
    providers: [{ id: 'api', label: 'Mac fixture', format: 'openai', baseUrl: 'https://test.invalid/v1',
      keys: [secrets[1]], models: [model], enabled: true, extraHeaders: {} }] })
  await stage(file, contents, 0o600)
  const alias = path.join(session, 'alias')
  await symlink(folder, alias, 'dir')
  await command(['import-preview', path.join(alias, 'config.json')], { rejection: true })
  const review = await command(['import-preview', file])
  assert(review.revision)
  await writeFile(file, contents + ' ')
  await command(['import', file, review.revision], { rejection: true })
  await writeFile(file, contents)
  const fresh = await command(['import-preview', file])
  await command(['import', file, fresh.revision])
  const accounts = (await command(['state'])).snapshot.accounts
  assert(accounts.length === 2 && accounts.filter(it => !it.enabled).length === 1)
  assert(await read(file) === contents && await mode(file) === 0o600)
}

async function caseSensitiveSettings() {
  const file = path.join(home, '.config/opencode/opencode.jsonc')
  const alternate = path.join(path.dirname(file), 'OpenCode.JSONC')
  const original = await read(file)
  delete env.CARTELINK_CLIENT_HOME
  env.OPENCODE_CONFIG = alternate
  if (existsSync(alternate)) {
    // Same physical file under two spellings. Do not treat CarteLink's own
    // provider as a foreign layer when the new settings are verified.
    const review = await command(['preview', 'opencode'])
    await command(['connect', 'opencode', review.revision])
    assert(info(await command(['state']), 'opencode').connected)
    await command(['undo', 'opencode'])
  } else {
    // On a case-sensitive filesystem both names can be independent files.
    await writeFile(file, '{"provider":{"cartelink":{"name":"Other"}}}')
    await command(['preview', 'opencode'], { rejection: true })
    assert(!existsSync(alternate))
    await writeFile(file, original)
  }
  assert(await read(file) === original)
  delete env.OPENCODE_CONFIG
  env.CARTELINK_CLIENT_HOME = home
}

let started = false
try {
  for (const dir of [home, env.TMPDIR, env.CARTELINK_HOME]) await mkdir(dir, { mode: 0o700 })
  await discovery()
  const upstreamPort = await listen(server)
  const reservation = http.createServer()
  const port = await listen(reservation)
  await close(reservation)
  await command(['port', String(port)])
  await command(['add-key', 'Mac fixture', 'http://127.0.0.1:' + upstreamPort + '/v1', model, 'custom'],
    { input: secrets[0] + '\n' })
  started = true
  await command(['start'])
  await command(['verify'])
  await approvals()
  for (const initial of [false, true]) {
    for (const id of Object.keys(seed)) await checkClient(id, initial, port)
  }
  await caseSensitiveSettings()
  await imports()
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
}
const actual = await realpath(session)
assert(path.dirname(actual) === scratch && path.basename(actual).startsWith('cartelink-macos-clients-'))
await rm(actual, { recursive: true, force: false, maxRetries: 5 })
console.log(JSON.stringify({ clients: Object.keys(seed), fresh: Object.keys(seed).length, restored: Object.keys(seed).length, additionalModelRequests: 4, permissions: '0600', importV3: true }))
