// No inference process is started. Both client configuration files and all
// accounts are throwaway fixtures, and the HTTP responses are fixed JSON.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { setTimeout as pause } from 'node:timers/promises'
import { inSandbox } from './harness.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })

async function weights({ run, original, key, trace, ask, fail, models }, ids) {
  const [a, b, c, d] = ids
  const get = async (...args) => (await run(args)).snapshot
  const state = () => get('state')
  const row = (view, id) => view.accounts.find(a => a.id === id)
  const reject = (...args) => run(args, { rejection: true })
  const share = async (id, value) => {
    const old = row(await state(), id)
    assert(old.weight_revision)
    const updated = await get('weight', id, String(value), old.weight_revision)
    assert.equal(row(updated, id).weight, value)
    return old.weight_revision
  }
  async function connect(client, ...target) {
    const { revision } = await run(['preview', client, ...target])
    await get('connect', client, revision, ...target)
    const result = await key(client, !!target.length)
    await get('undo', client)
    await original(client)
    return result
  }

  const shared = await connect('codex')
  assert((await state()).accounts.every(account => account.weight === 1))
  await reject('weight', a, '0')
  await reject('weight', a, '11')
  await reject('weight', b, '3', 'stale')
  const stamp = await share(a, 2)
  await reject('weight', a, '4', stamp)
  await get('policy', 'round-robin')
  const approved = await run(['preview', 'codex'])
  assert(approved.detail.includes('Local 1 ×2 · fixture-global\nLocal 2 · fixture-overlap'))
  assert(!approved.detail.includes('Local 3') && !approved.detail.includes('Local 4'))
  await get('scope', d, 'shared')
  await reject('connect', 'codex', approved.revision)
  await original('codex')
  await get('scope', d, 'pools')
  const { revision: pool } = await run(['pool-new', 'Work', 'round-robin', c, b, d])
  const prior = await run(['preview', 'opencode', pool])
  await share(c, 3)
  await share(d, 2)
  await reject('connect', 'opencode', prior.revision, pool)
  await original('opencode')
  const beforePayment = await run(['preview', 'opencode', pool])
  await get('billing-fallback', c, 'on')
  await reject('connect', 'opencode', beforePayment.revision, pool)
  await original('opencode')
  assert((await run(['preview', 'opencode', pool])).detail.includes('402'))
  await get('billing-fallback', c, 'off')
  const group = await connect('opencode', pool)
  const upcoming = async (plain, work) => {
    const snapshot = await state()
    assert.deepEqual(snapshot.upcoming, plain.map(i => ids[i]))
    assert.deepEqual(snapshot.pools.find(p => p.id === pool).upcoming, work.map(i => ids[i]))
  }
  await upcoming([0, 1, 0, 0], [2, 3, 2, 1])
  for (const [first, second] of [[0, 2], [1, 3], [0, 2]]) {
    await ask(shared, [first])
    await ask(group, [second])
  }
  // Both active entries are now at non-zero positions within their shares.
  // Resume from the encrypted profile while both client files remain original.
  await upcoming([0, 1, 0, 0], [1, 3, 2, 2])
  await get('stop')
  for (let i = 0; i < 80; i++) {
    const stopped = await state()
    if (!stopped.running && !stopped.stopping) break
    await pause(100)
  }
  await get('start')
  await get('verify')
  await upcoming([0, 1, 0, 0], [1, 3, 2, 2])
  for (const [first, second] of [[0, 1], [1, 3], [0, 2]]) {
    await ask(shared, [first])
    await ask(group, [second])
  }
  const unchanged = await run(['preview', 'codex'])
  assert.equal(unchanged.revision, approved.revision)
  const sample = trace.map(entry => entry.account)
  assert.deepEqual(sample.filter((_, n) => n % 2 === 0), [0, 1, 0, 0, 1, 0])
  assert.deepEqual(sample.filter((_, n) => n % 2), [2, 3, 2, 1, 3, 2])
  assert.deepEqual((await state()).accounts.map(a => a.requests), [4, 3, 3, 2])
  // A scoped exact model and a pinned local key still take precedence.
  await ask(group, [1], models[1])
  await get('grant-create', a)
  const pinned = await connect('opencode', a)
  const before = (await state()).upcoming
  await ask(pinned, [0])
  assert.deepEqual((await state()).upcoming, before)
  // Refusals count as attempts, with one attempt per eligible account.
  await get('choose', a)
  fail(0, 429)
  await ask(shared, [[0, 429], 1])
  assert((await state()).upcoming.every(id => id === b))
  await get('daily-limit', c, '3')
  const final = await state()
  const plan = final.pools.find(p => p.id === pool).upcoming
  assert.equal(plan.length, 4)
  assert(plan.every(id => id === b || id === d))
  assert.equal(trace.length, 16)
  await original('codex')
  await original('opencode')
  return { ok: true, synthetic: trace.length, shared: '2:1', independent: '3:1:2', resumed: true, restored: true }
}

console.log(JSON.stringify(await inSandbox(values.cli, weights)))
