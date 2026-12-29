// No inference or external request. The stored bases and model names are
// inspected through the public CLI with a fresh, disposable local profile.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sandboxEnvironment } from '../clients/test/cli-smoke.mjs'
import { sandboxCommand } from '../clients/test/client-fixture.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../target')
const mac = process.platform === 'darwin'
if (mac) await import('../macos/isolated.mjs')
const exe = await realpath(values.cli ?? path.join(target, 'blood/Release/CarteLink-CLI.exe'))
const cases = [
  ['azure-responses', 'Team-East', 'https://team-east.openai.azure.com/openai/v1', 'team-deployment'],
  ['azure', 'https://work.openai.azure.com/', 'https://work.openai.azure.com/openai/v1', 'my-chat'],
  ['bedrock-runtime', 'us-west-2', 'https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1', 'us.demo'],
  ['bedrock-mantle', 'eu-central-1', 'https://bedrock-mantle.eu-central-1.api.aws/v1', 'demo'],
  ['bedrock-mantle-responses', 'ap-southeast-1', 'https://bedrock-mantle.ap-southeast-1.api.aws/v1', 'my-deployment'],
  ['databricks', 'demo-data', 'https://demo-data.cloud.databricks.com/serving-endpoints', 'workplace'],
  ['cloudflare', '1234567890ABCDEF1234567890ABCDEF', 'https://api.cloudflare.com/client/v4/accounts/1234567890abcdef1234567890abcdef/ai/v1', '@cf/example/model']
]
const secrets = cases.map(() => 'fixture-' + randomBytes(22).toString('hex'))
const scratch = mac ? process.env.RUNNER_TEMP : path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(await realpath(scratch), 'cloud-forms-'))
try {
  const home = path.join(session, 'Тимчасова тека')
  const profile = path.join(session, 'Налаштування')
  const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: profile, CARTELINK_CLIENT_HOME: home }
  const command = sandboxCommand({ exe, env, session, secrets })
  const vault = () => readFile(path.join(profile, 'profile.dat'))
  for (const [i, [id, input, base, model]] of cases.entries()) {
    const added = await command(['add-key', 'Тест ' + id, input, model, id], { input: secrets[i] })
    const row = added.snapshot.accounts.find(a => a.preset === id)
    assert.equal(row.base, base)
    assert.equal(row.model, model)
    assert.equal(row.enabled, true)
    assert.equal(added.snapshot.accounts.length, i + 1)
    const edited = await command(['edit-key', row.id, row.name, base, model, id])
    const check = edited.snapshot.accounts.find(a => a.id === row.id)
    assert.equal(check.base, base)
    const sealed = await vault()
    assert(!sealed.includes(secrets[i]) && !sealed.includes(base))
    await command(['edit-key', row.id, row.name, 'https://example.invalid/v1', model, id], { rejection: true })
    await command(['add-key', 'invalid', 'bad-id@sample.invalid', model, id], { rejection: true, input: secrets[i] })
    assert((await vault()).equals(sealed), 'Rejected form changed the profile')
  }
  const active = await command(['state'])
  assert(!active.snapshot.running)
  assert.equal(active.snapshot.accounts.length, cases.length)
  console.log(`PASS ${cases.length} cloud shortcuts, ${2 * cases.length} rejected edits, encrypted storage, no model calls`)
} finally {
  await rm(session, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
}
