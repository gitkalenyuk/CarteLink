// File-based migration checks against the Windows application. The sandbox
// contains only synthetic legacy files. No provider or login is contacted.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sandboxEnvironment } from './cli-smoke.mjs'

const target = fileURLToPath(new URL('../../../target/', import.meta.url))
const { values } = parseArgs({ options: {
  cli: { type: 'string', default: path.join(target, 'blood/Release/CarteLink-CLI.exe') }
} })
const app = await realpath(values.cli)
const scratch = path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(scratch, 'import-'))
const legacy = path.join(session, 'Стара копія')
const exe = path.join(session, 'CarteLink-CLI.exe')
await copyFile(app, exe)
const env = await sandboxEnvironment(path.join(session, 'home'))
env.CARTELINK_HOME = path.join(session, 'server')
await mkdir(env.CARTELINK_HOME)
await mkdir(legacy)

const secrets = []
function key(prefix = 'fixture-') {
  const token = prefix + randomBytes(18).toString('hex')
  secrets.push(token)
  return token
}
const originalKey = key()
const first = key()
const second = key()
const management = key()
const scoped = key()
const profile = {
  schema: 3, apiKey: key('cl-'), scopedKeys: [{ key: scoped }],
  cliproxy: { port: 39012, managementSecret: management, apiKeys: [key()] },
  routing: { modelMap: { quick: 'fixture-a', 'client-*': 'fixture-b', 'bad*key': 'fixture-b',
    [scoped]: 'fixture-a', [first]: 'fixture-a', ['synthetic-' + second]: 'fixture-b', excluded: 'fixture-a' } },
  modelBlacklist: ['excluded'], providers: [
    { id: 'api', label: key('hidden-label-'), format: 'openai', baseUrl: 'https://api.openai.com/v1/',
      keys: [first, second, first, management, scoped], models: ['fixture-a', 'fixture-b', 'excluded'], enabled: true, extraHeaders: {} },
    { baseUrl: 'embedded://cliproxy', keys: [key()], models: ['ignored'] },
    { baseUrl: 'https://bad.example/v1', keys: [first, originalKey], models: ['wrong-service'] },
    { baseUrl: 'https://metadata.example/' + first, keys: [key()], models: ['wrong-path'] },
    { baseUrl: 'https://metadata.example/v1', keys: [key()], models: [second, 'provider/' + scoped] },
    { baseUrl: 'http://remote.invalid/v1', keys: [key()], models: ['not-local'] },
    { baseUrl: 'https://headers.example/v1', keys: [key()], models: ['unsupported'], extraHeaders: { Authorization: key() } }
  ]
}
const json = JSON.stringify(profile, null, 2)
const yaml = [
  '# Managed by CarteLink 3 — synthetic test', 'host: 127.0.0.1', 'port: 39012',
  'auth-dir: C:/sandbox/data/cliproxy/auths', 'api-keys:', '- ' + key('cl-internal-'),
  'remote-management:', '  secret-key: ' + management,
  'openai-compatibility:', '- name: Example', '  base-url: https://mock.example/v1',
  '  api-key-entries:', '  - api-key: ' + key(), '  - api-key: ' + key(),
  '  - api-key: ' + management, '  - api-key: ' + key(), '    proxy-url: http://proxy.example',
  '  models:', '  - name: actual-model', '    alias: old-alias',
  'claude-api-key:', '- api-key: ' + key(),
  'gemini-api-key:', '- api-key: ' + key(), '  models:', '  - name: gemini-fixture',
  'xai-api-key:', '- api-key: ' + key(), '  models:', '  - name: grok-fixture',
  'codex-api-key:', '- api-key: ' + key(), 'oauth-tokens:', '- api-key: ' + key(), ''
].join('\r\n')

function command(args, { input = '', reject = false } = {}) {
  const out = spawnSync(exe, args, { env, cwd: session, windowsHide: true, timeout: 30000,
    encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] })
  if (out.error) throw out.error
  for (const token of secrets) {
    assert(!out.stdout.includes(token) && !out.stderr.includes(token), 'Secret leaked in command output')
  }
  let data
  try { data = JSON.parse(out.stdout) } catch { throw new Error('Invalid JSON from ' + args[0]) }
  if (reject) assert(!data.ok && !data.revision, args[0] + ' should have rejected the input')
  else assert(data.ok && out.status === 0, args[0] + ' failed: ' + data.message)
  return data
}

async function folderSnapshot(dir) {
  const files = await readdir(dir, { withFileTypes: true })
  const result = {}
  for (const file of files) {
    const name = path.join(dir, file.name)
    if (file.isFile()) result[file.name] = await readFile(name)
    else if (file.isDirectory()) result[file.name] = await folderSnapshot(name)
    else throw new Error('Unexpected non-regular file in synthetic sandbox')
  }
  return result
}

async function roundTrip(file, text, count, newCount) {
  const copy = path.join(legacy, 'secondary-' + path.basename(file))
  await writeFile(file, text)
  await writeFile(copy, text)
  const before = await folderSnapshot(env.CARTELINK_HOME)
  const preview = command(['import-preview', file])
  assert(/^[a-f0-9]{64}$/.test(preview.revision))
  assert(preview.detail && preview.detail.split('\n').length <= 6)
  assert.equal(preview.snapshot.accounts.length, count)
  assert.deepEqual(await folderSnapshot(env.CARTELINK_HOME), before)
  command(['import', file, 'wrong'], { reject: true })
  command(['import', copy, preview.revision], { reject: true })
  await writeFile(file, text + '\n')
  command(['import', file, preview.revision], { reject: true })
  assert.deepEqual(await folderSnapshot(env.CARTELINK_HOME), before)
  await writeFile(file, text)
  const newScope = preview.snapshot.new_scope === 'pools' ? 'private' : 'pools'
  command(['default-scope', newScope, preview.snapshot.new_scope])
  command(['import', file, preview.revision], { reject: true })
  await chmod(file, 0o444)
  try {
    const next = command(['import-preview', file])
    const mapped = file.endsWith('.json')
    if (mapped) {
      assert(next.import_names === 2 && next.import_names_total === 7)
      assert.match(next.import_names_revision, /^[a-f0-9]{64}$/)
      assert.notEqual(next.import_names_revision, next.revision)
      command(['import', file, preview.import_names_revision], { reject: true })
      assert(!next.detail.includes('quick') && !next.detail.includes('client-*'))
    }
    const result = command(['import', file, mapped ? next.import_names_revision : next.revision])
    assert.equal(result.snapshot.accounts.length, count + newCount)
    const { accounts } = command(['state']).snapshot
    assert.equal(accounts.length, count + newCount)
    assert(accounts[0].enabled && accounts[0].name === 'Existing')
    assert(accounts.slice(1).every(row => !row.enabled && !row.active && !row.oauth_kind))
    assert(!accounts[0].private_only && !accounts[0].pools_only)
    assert(accounts.slice(count).every(row => row.pools_only === (newScope === 'pools') &&
      row.private_only === (newScope === 'private')))
    assert.equal(new Set(accounts.map(item => item.id)).size, accounts.length)
    for (const row of accounts.slice(count)) {
      assert.equal(row.aliases?.main || '', mapped ? (row.model === 'fixture-a' ? 'quick' : 'client-*') : '')
    }
    assert(!accounts.some(row => ['excluded', 'wrong-service', 'unsupported', 'not-local', 'old-alias'].includes(row.model)))
    assert.equal(await readFile(file, 'utf8'), text)
    command(['import-preview', file], { reject: true })
    command(['import', file, next.revision], { reject: true })
    assert.equal(command(['state']).snapshot.accounts.length, count + newCount)
  } finally { await chmod(file, 0o644) }
}

let success = false
try {
  assert.equal(command(['state']).snapshot.accounts.length, 0)
  command(['add-key', 'Existing', 'https://previous.example/v1', 'previous', 'custom'], { input: originalKey + '\n' })
  const jsonPath = path.join(legacy, 'config.json')
  const yamlPath = path.join(legacy, 'config.yaml')
  await roundTrip(jsonPath, json, 1, 4)
  await roundTrip(yamlPath, yaml, 5, 5)
  const before = await folderSnapshot(env.CARTELINK_HOME)
  const invalid = [
    ['foreign.json', JSON.stringify({ ...profile, schema: 2 })],
    ['broken.json', '{"schema":3'],
    ['duplicates.json', json.replace('"schema": 3,', '"schema": 3, "schema": 3,')],
    ['foreign.yaml', yaml.replace('cl-internal-', 'unknown-')],
    ['aliases.yml', yaml + 'anchor: &ref test\ncopy: *ref\n'],
    ['tags.yml', yaml + 'file: !include missing.yaml\n'],
    ['multiple.yml', yaml + '---\nother: true\n']
  ]
  for (const [name, data] of invalid) {
    const file = path.join(legacy, name)
    await writeFile(file, data)
    command(['import-preview', file], { reject: true })
    assert.equal(await readFile(file, 'utf8'), data)
  }
  command(['import-preview', 'config.json'], { reject: true })
  assert.deepEqual(await folderSnapshot(env.CARTELINK_HOME), before)
  assert.equal(await readFile(jsonPath, 'utf8'), json)
  assert.equal(await readFile(yamlPath, 'utf8'), yaml)
  assert.equal((await readdir(legacy)).length, invalid.length + 4)
  console.log(JSON.stringify({ ok: true, json: 4, yaml: 5, existing: 1, disabled: 9, invalid: invalid.length,
    approvedNames: 2, staleRejected: true, noSecretsInOutput: true, sourceUntouched: true }))
  success = true
} finally {
  if (success) {
    const actual = await realpath(session)
    assert(path.dirname(actual) === await realpath(scratch) && path.basename(actual).startsWith('import-'))
    await rm(actual, { recursive: true, force: false, maxRetries: 10, retryDelay: 200 })
  } else console.error('Retained isolated test directory:', session)
}
