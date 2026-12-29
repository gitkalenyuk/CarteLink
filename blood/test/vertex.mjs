// Isolated Windows smoke test. Never request a token or send an upstream request.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sandboxEnvironment } from '../clients/test/cli-smoke.mjs'

const target = resolve(dirname(fileURLToPath(import.meta.url)), '../../target')
const exe = resolve(process.argv[2] || join(target, 'blood/Release/CarteLink-CLI.exe'))
const home = await mkdtemp(join(target, 'vertex-check-'))
const profile = join(home, 'Мій профіль')
const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: profile }
const file = join(home, 'Мій ключ 🔐.json')
const secrets = new Set(['PRIVATE KEY', 'oauth_secret', 'oauth_client', 'grant_key', 'private_key', 'gserviceaccount.com'])
function fixture(email = 'test@demo-project.iam.gserviceaccount.com') {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
  const id = randomBytes(20).toString('hex')
  secrets.add(privateKey.split('\n')[2])
  secrets.add(id)
  return {
    type: 'service_account', project_id: 'demo-project', client_email: email,
    private_key_id: id, private_key: privateKey,
    token_uri: 'https://oauth2.googleapis.com/token', universe_domain: 'googleapis.com'
  }
}
function check(data) {
  for (const secret of secrets) assert(!data.includes(secret), 'Service-account material escaped its boundary')
}
function run(args, ok = true, options = {}) {
  const p = spawnSync(exe, args, { cwd: home, env: { ...env, ...options }, timeout: 10000,
    encoding: 'utf8', windowsHide: true, input: '' })
  if (p.error) throw p.error
  check(p.stdout)
  check(p.stderr)
  const result = JSON.parse(p.stdout)
  assert.equal(result.ok, ok, args[0] + ' replied: ' + result.message)
  assert.equal(p.status, ok ? 0 : 1)
  return result
}
const save = obj => writeFile(file, JSON.stringify(obj))
const vault = () => readFile(join(profile, 'profile.dat'))
try {
  const first = fixture()
  const rotated = fixture()
  const unrelated = fixture('other@demo-project.iam.gserviceaccount.com')
  assert.equal(run(['state']).snapshot.accounts.length, 0)
  const empty = await vault()
  for (const patch of [
    { type: 'authorized_user' }, { private_key_id: 'missing' }, { private_key: 'broken' },
    { token_uri: 'https://example.invalid' }, { universe_domain: 'example.invalid' },
    { client_email: 'person@example.com' }, { project_id: '../other' }
  ]) {
    await save({ ...first, ...patch })
    run(['vertex-preview', file], false)
  }
  await save(first)
  const preview = run(['vertex-preview', file])
  assert(preview.detail.includes('demo-project'))
  assert(preview.detail.includes('https://aiplatform.googleapis.com/v1/projects/demo-project/locations/global/endpoints/openapi'))
  assert(preview.revision && !preview.detail.includes(file))
  run(['vertex-add', file, preview.revision], false, { CARTELINK_HOME: join(home, 'another') })
  await save(rotated)
  run(['vertex-add', file, preview.revision], false)
  assert.deepEqual(empty, await vault(), 'Preview, bad input or stale confirmation changed the vault')
  await save(first)
  run(['default-scope', 'pools'])
  run(['vertex-add', file, preview.revision], false)
  run(['default-scope', 'shared'])
  const result = run(['vertex-add', file, preview.revision])
  assert.equal(result.snapshot.accounts.length, 1)
  const account = result.snapshot.accounts[0]
  assert.equal(account.oauth_kind, 'vertex-service')
  assert(account.enabled && account.active && account.kind === 'compat' && account.preset === 'vertex')
  assert.equal(account.requests, 0)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), first)
  run(['vertex-preview', file], false)
  run(['vertex-add', file, preview.revision], false)
  run(['edit-key', account.id, 'test', 'https://example.invalid/v1', 'alpha'], false)
  run(['port', '27015'])
  run(['model', 'google/custom-test', account.id])
  run(['grant-create', account.id])
  run(['toggle', account.id])
  run(['scope', account.id, 'pools'])
  await save(unrelated)
  run(['vertex-preview', file, account.id], false)
  await save(rotated)
  const before = await vault()
  const change = run(['vertex-preview', file, account.id])
  run(['vertex-add', file, change.revision], false)
  assert.deepEqual(before, await vault())
  const updated = run(['vertex-add', file, change.revision, account.id]).snapshot.accounts
  assert.equal(updated.length, 1)
  assert.equal(updated[0].id, account.id)
  assert.equal(updated[0].model, 'google/custom-test')
  assert(!updated[0].enabled && updated[0].grant && updated[0].pools_only && !updated[0].private_only)
  assert.equal(updated[0].requests, 0)
  assert.notDeepEqual(before, await vault())
  check(await vault())
  assert.deepEqual(await readdir(profile), ['profile.dat'])
  // The countdown to the next UTC day is recomputed for every snapshot.
  const stored = rows => rows.map(({ daily_reset, ...rest }) => {
    assert(Number.isInteger(daily_reset) && daily_reset >= 1 && daily_reset <= 86400)
    return rest
  })
  assert.deepEqual(stored(run(['state']).snapshot.accounts), stored(updated))
  run(['vertex-add', file, change.revision, account.id], false)
  run(['grant-revoke', account.id])
  run(['delete', account.id])
  assert.equal(run(['state']).snapshot.accounts.length, 0)
  console.log('PASS Vertex AI • temporary PKCS#8 • review, stale input, rotation, grant, vault, no network')
} finally {
  if (relative(target, home).startsWith('vertex-check-') && dirname(home) === target)
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
}
