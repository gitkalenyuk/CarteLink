// Only random fixtures are ever passed in these deliberately incorrect fields.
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
const scratch = mac ? process.env.RUNNER_TEMP : path.join(target, 'clients-dev')
await mkdir(scratch, { recursive: true })
const session = await mkdtemp(path.join(await realpath(scratch), 'visible-fields-'))
try {
  const home = path.join(session, 'Тимчасовий дім')
  const profile = path.join(session, 'Профіль')
  const env = { ...await sandboxEnvironment(home), CARTELINK_HOME: profile, CARTELINK_CLIENT_HOME: home }
  const opaque = 'opaque-' + randomBytes(20).toString('hex')
  const shaped = 'sk-' + randomBytes(22).toString('hex')
  const local = ['cl-', 'cl-api-'].map(prefix => prefix + randomBytes(32).toString('hex'))
  const extra = 'other-' + randomBytes(12).toString('hex')
  const unknown = 'gsk_' + randomBytes(21).toString('hex')
  const secrets = [opaque, shaped, extra, unknown, ...local]
  const command = sandboxCommand({ exe, env, session, secrets })
  const vault = () => readFile(path.join(profile, 'profile.dat'))
  const base = 'https://example.invalid/v1'
  await command(['add-key', 'Офіс', base, 'chat-model', 'custom'], { input: opaque })
  const second = await command(['add-key', 'Дім', base, 'chat-model', 'custom'], { input: shaped })
  const id = second.snapshot.accounts[1].id
  const baseline = await vault()
  let denied = 0
  async function reject(args, input = '') {
    await command(args, { input, rejection: true })
    assert((await vault()).equals(baseline), 'A rejected form changed the encrypted profile')
    denied++
  }
  for (const secret of [opaque, shaped, unknown, ...local]) {
    await reject(['rename', id, 'Робота ' + secret])
    await reject(['model-for', id, 'example/' + secret])
    await reject(['edit-key', id, 'Team', base + '/' + secret, 'safe', 'custom'], extra)
    await reject(['add-key', secret, base, 'safe', 'custom'], extra)
    await reject(['add-key', 'Team', base, 'alias-' + secret, 'custom'], extra)
  }
  for (const key of local) await reject(['add-key', 'Other', base, 'safe', 'custom'], key)
  await reject(['edit-key', id, 'Пошта ' + extra, base, 'safe', 'custom'], extra)
  await reject(['edit-key', id, 'Team', base, 'my-' + extra, 'custom'], extra)
  const final = await command(['state'])
  // daily_reset is a countdown to the next UTC day.
  const stable = reply => reply.snapshot.accounts.map(({ daily_reset, ...rest }) => rest)
  assert.deepEqual(stable(final), stable(second))
  assert((await vault()).equals(baseline))
  console.log(JSON.stringify({ guardedEdits: denied, protectedInputs: 2, changed: false }))
} finally {
  await rm(session, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
