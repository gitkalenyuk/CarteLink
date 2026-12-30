// Optional installed-client check. No local inference or online services.
// Public CLI flags, a temporary user root and a loopback Responses fixture.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { inSandbox } from '../clients/test/queues/harness.mjs'

const { values } = parseArgs({ options: {
  cli: { type: 'string' },
  clients: { type: 'string', default: 'claude,codex,opencode' }
} })
const clients = values.clients.split(',')
assert(clients.length && clients.every(id => ['claude', 'codex', 'opencode'].includes(id)))
await inSandbox(values.cli, async (lab, [primary]) => {
  const { run, original, key, trace, expectModel, models, smoke } = lab
  const get = (...args) => run(args)
  const { snapshot } = await get('state')
  const a = snapshot.accounts.find(item => item.id === primary)
  const args = [primary, a.tier_revision, 'fast-qa', 'max-qa']
  const change = await get('tier-preview', ...args)
  await get('tier-set', ...args, change.revision)
  for (const id of clients) {
    const plan = await get('preview', id)
    assert(plan.detail.includes('fast-qa') && plan.detail.includes('max-qa'))
    await get('connect', id, plan.revision)
    await key(id, false)
    for (const role of ['fast', 'max']) {
      const expected = role + '-qa'
      // The title generator in OpenCode still uses the primary model.
      const names = expectModel(0, expected, id === 'opencode' ? [models[0]] : [])
      const start = trace.length
      const result = await smoke(id, role)
      assert(names.includes(expected), id + ' did not select the expected ' + role + ' model')
      assert(trace.slice(start).every(e => e.account === 0 && e.code === 200), id + ' switched account or sent a rejected model')
      console.log('PASS', id, result.version, role, '→', expected, 'on synthetic HTTP endpoint')
    }
    await get('undo', id)
    await original(id)
  }
}, { tiers: true })
