// Exercise a real CarteLink gateway on loopback with isolated, synthetic CLI
// configurations. The stub accepts only the expected upstream credential/ID.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { inSandbox } from '../clients/test/queues/harness.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const block = [400, 403, 404, 422, 503]
await inSandbox(values.cli, async (lab, [main, second, code, chat]) => {
  const { run, original, key, catalog, ask, models, expectModel, trace } = lab
  const ok = (...args) => run(args)
  const reject = (...args) => run(args, { rejection: true })
  async function owner(id) {
    const { snapshot: s } = await ok('state')
    const entry = [...s.accounts, ...s.pools].find(item => item.id === id)
    assert(entry)
    return entry
  }
  async function tiers(id, quick, big) {
    const args = [id, (await owner(id)).tier_revision, quick, big]
    const plan = await ok('tier-preview', ...args)
    await ok('tier-set', ...args, plan.revision)
  }
  async function aliases(id, quick, mainNames, big) {
    const { tier_revision: before } = await owner(id)
    const args = [id, before, quick, mainNames, big]
    const review = await ok('aliases-preview', ...args)
    assert(review.revision && review.detail && review.detail.includes((await owner(id)).name))
    await reject('aliases-set', ...args, 'wrong')
    await reject('aliases-set', ...args.slice(0, -1), 'unapproved', review.revision)
    await ok('aliases-set', ...args, review.revision)
    await reject('aliases-set', ...args, review.revision)
    const changed = await owner(id)
    assert.notEqual(changed.tier_revision, before)
    const clean = s => s.split(',').map(p => p.trim()).join(',')
    assert.deepEqual(['fast', 'main', 'maximum'].map(k => changed.aliases?.[k] || ''), [quick, mainNames, big].map(clean))
  }
  async function limit(id, permitted) {
    const { key_limits: limits } = await owner(id)
    const args = [id, 'on', '0', '0', '-', permitted]
    const review = await ok('key-limits-preview', ...args, limits.revision)
    await ok('key-limits-set', ...args, review.revision)
  }
  async function link(id, target, required) {
    const rest = target ? [target] : []
    const review = await ok('preview', id, ...rest)
    for (const name of required) assert(review.detail.includes(name), 'Missing name in preview: ' + name)
    await ok('connect', id, review.revision, ...rest)
    return key(id, !!target)
  }
  async function route(token, name, index, actual) {
    const seen = expectModel(index, actual)
    await ask(token, [index], name)
    assert.deepEqual(seen, [actual])
  }

  await tiers(main, 'tiny-a', 'big-a')
  const pending = await ok('preview', 'codex')
  const stamp = (await owner(main)).tier_revision
  for (const bad of ['*', 'a*a', 'fast,FAST', 'a,,b', 'cartelink-main', 'tiny-a', 'x'.repeat(321)]) {
    await reject('aliases-preview', main, stamp, bad, '', '')
  }
  await aliases(main, 'Fast , client-*', 'client-pro-*, Default', 'Client-pro-max,vendor/*')
  await reject('connect', 'codex', pending.revision)
  await original('codex')
  const shared = await link('codex', '', ['Fast', 'client-pro-*', 'Client-pro-max'])
  await catalog(shared, [0, 1], ['Fast', 'Default', 'Client-pro-max', 'tiny-a', 'big-a'])
  await route(shared, 'FaSt', 0, 'tiny-a')
  await route(shared, 'client-Code', 0, 'tiny-a')
  await route(shared, 'CLIENT-pro-advanced', 0, models[0])
  await route(shared, 'CLIENT-Pro-max', 0, 'big-a')
  await route(shared, 'vendor/test', 0, 'big-a')
  await route(shared, 'cartelink-max', 0, 'big-a')
  await ask(shared, [], 'client-*', block)
  await ask(shared, [], 'not-client', block)

  await ok('grant-create', second)
  await tiers(second, 'tiny-b', 'big-b')
  await aliases(second, 'small,sml-*', '', 'work')
  const pinned = await link('claude', second, ['small', 'work'])
  await route(pinned, 'small', 1, 'tiny-b')
  await ask(pinned, [], 'fast', block)
  await limit(second, 'tiny-b')
  await catalog(pinned, [], ['tiny-b', 'small'], ['cartelink-fast'])
  await route(pinned, 'sml-x', 1, 'tiny-b')
  await ask(pinned, [], 'work', [403])
  await ask(pinned, [], 'cartelink-main', [403])

  await tiers(code, 'tiny-c', 'big-c')
  await tiers(chat, 'tiny-d', 'big-d')
  await aliases(code, 'Task,fixture-*', '', 'work')
  await aliases(chat, 'Task', '', 'work')
  const { revision: queue } = await ok('pool-new', 'Labels', 'round-robin', code, chat)
  const pool = await link('opencode', queue, ['Task', 'fixture-*', 'work'])
  await catalog(pool, [2, 3], ['Task', 'work', 'tiny-c', 'big-c', 'tiny-d', 'big-d'])
  for (const i of [2, 3]) await route(pool, 'task', i, i === 2 ? 'tiny-c' : 'tiny-d')
  await limit(queue, 'tiny-c')
  await catalog(pool, [], ['tiny-c', 'Task'], ['cartelink-fast'])
  for (const name of ['Task', 'TASK', 'fixture-fresh']) await route(pool, name, 2, 'tiny-c')
  await ask(pool, [], 'work', [403])
  await ask(pool, [], 'tiny-d', [403])
  await ask(shared, [], 'Task', block)
  await aliases(main, '', '', '')
  await ask(shared, [], 'FAST', block)
  await route(shared, 'cartelink-fast', 0, 'tiny-a')
  for (const id of ['codex', 'claude', 'opencode']) {
    await ok('undo', id)
    await original(id)
  }
  console.log(JSON.stringify({ customNames: true, exactAndLongest: true, isolated: 3, restrictions: 2, restored: 3, requests: trace.length }))
}, { tiers: true })
