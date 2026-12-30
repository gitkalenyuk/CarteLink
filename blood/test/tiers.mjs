// Real CLI, disposable profile, local HTTP fixtures only. The fixtures check
// the exact model and account on the upstream wire, not just the UI labels.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { inSandbox } from '../clients/test/queues/harness.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const block = [400, 403, 404, 422, 503]
await inSandbox(values.cli, async (lab, ids) => {
  const { run, original, key, catalog, ask, models, expectModel, configs, trace } = lab
  const [main, second, code, chat] = ids
  const ok = (...args) => run(args)
  const reject = (...args) => run(args, { rejection: true })
  async function get(id) {
    const { snapshot } = await ok('state')
    const a = snapshot.accounts.find(item => item.id === id)
    assert(a && a.tier_revision && a.tier_revision.length === 64)
    return a
  }
  async function set(id, fast, power) {
    const a = await get(id)
    const fields = [id, a.tier_revision, fast, power]
    const plan = await ok('tier-preview', ...fields)
    assert(plan.revision && plan.detail.includes(a.name) && plan.detail.includes(a.model))
    assert(plan.detail.includes(fast || 'як основна') && plan.detail.includes(power || 'як основна'))
    await reject('tier-set', ...fields, 'stale-preview')
    await reject('tier-set', ...fields.slice(0, -1), 'unapproved', plan.revision)
    await ok('tier-set', ...fields, plan.revision)
    await reject('tier-set', ...fields, plan.revision)
    const b = await get(id)
    assert.equal(b.fast_model ?? '', fast)
    assert.equal(b.max_model ?? '', power)
    assert.notEqual(a.tier_revision, b.tier_revision)
  }
  async function link(id, target, names) {
    const args = target ? [target] : []
    const review = await ok('preview', id, ...args)
    assert(review.revision)
    for (const name of names) assert(review.detail.includes(name), 'Missing ' + name + ' in ' + id + ' preview')
    const { snapshot } = await ok('connect', id, review.revision, ...args)
    assert(snapshot.clients.find(item => item.id === id && item.connected && item.backup))
    return key(id, !!target)
  }
  const route = (token, alias, index, name) => {
    expectModel(index, name)
    return ask(token, [index], alias)
  }
  const pending = await ok('preview', 'codex')
  const stamp = (await get(main)).tier_revision
  for (const bad of ['cartelink-main', 'codex-mini', 'claude-cartelink-fast', 'broken/model/', 'sk-credential-example']) {
    await reject('tier-preview', main, stamp, bad, '')
  }
  await set(main, 'tiny-a', 'big-a')
  await reject('connect', 'codex', pending.revision)
  await original('codex')
  await set(second, 'tiny-b', '')
  await set(code, 'tiny-c', 'big-c')
  await set(chat, 'tiny-d', 'big-d')
  const shared = await link('codex', '', ['tiny-a', 'big-a'])
  await catalog(shared, [0, 1], ['tiny-a', 'tiny-b', 'big-a'])
  const roles = [
    ['tiny-a', 'cartelink-fast claude-cartelink-fast cursor-small codex-mini windsurf-fast cascade-fast'],
    [models[0], 'cartelink-main claude-cartelink-main cursor-sonnet cursor-primary cursor-default codex-smart codex-default windsurf-base cascade-base'],
    ['big-a', 'cartelink-max claude-cartelink-max codex-reason windsurf-adv cascade-adv cascade-advanced']
  ]
  for (const [actual, names] of roles) {
    for (const name of names.split(' ')) await route(shared, name, 0, actual)
    await route(shared, actual, 0, actual)
  }
  await ask(shared, [], 'tiny-b', block)
  await ask(shared, [], 'tiny-c', block)
  await ok('grant-create', second)
  const pinned = await link('claude', second, ['tiny-b', 'cartelink-fast', 'cartelink-main', 'cartelink-max'])
  const claude = JSON.parse(await readFile(configs.claude.file, 'utf8'))
  assert(!('ANTHROPIC_API_KEY' in claude.env) && claude.env.KEEP_LOCAL === 'ok')
  assert.equal(claude.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'cartelink-fast')
  assert.equal(claude.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'cartelink-main')
  assert.equal(claude.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'cartelink-max')
  assert.equal(claude.model, 'cartelink-main')
  await catalog(pinned, [1], ['tiny-b'])
  await route(pinned, 'cartelink-fast', 1, 'tiny-b')
  await route(pinned, 'cartelink-max', 1, models[1])
  await ask(pinned, [], 'tiny-a', block)
  const { revision: queue } = await ok('pool-new', 'Models', 'round-robin', code, chat)
  const poolDraft = await ok('preview', 'opencode', queue)
  await set(code, 'tiny-code', 'big-c')
  await reject('connect', 'opencode', poolDraft.revision, queue)
  const pool = await link('opencode', queue, ['tiny-code', 'big-c', 'tiny-d', 'big-d', 'CarteLink Max'])
  const config = await readFile(configs.opencode.file, 'utf8')
  assert(config.includes('// Профіль'))
  for (const [id, label] of [['main', ''], ['fast', ' Fast'], ['max', ' Max']]) {
    const pattern = new RegExp('"cartelink-' + id + '"\\s*:\\s*\\{\\s*"name"\\s*:\\s*"CarteLink' + label + '"')
    assert(pattern.test(config), 'Missing named OpenCode entry ' + id)
  }
  await catalog(pool, [2, 3], ['tiny-code', 'big-c', 'tiny-d', 'big-d'])
  await route(pool, 'cartelink-fast', 2, 'tiny-code')
  await route(pool, 'cartelink-fast', 3, 'tiny-d')
  await route(pool, 'cartelink-max', 2, 'big-c')
  await route(pool, 'cartelink-max', 3, 'big-d')
  await ask(pool, [], 'tiny-b', block)
  await route(pool, 'big-d', 3, 'big-d')
  await route(pool, 'tiny-code', 2, 'tiny-code')
  await set(main, '', '')
  await route(shared, 'cartelink-max', 0, models[0])
  await ask(shared, [], 'tiny-a', block)
  await catalog(shared, [0, 1], ['tiny-b'])
  const previous = await get(second)
  await ok('model-for', second, 'changed')
  await reject('tier-preview', second, previous.tier_revision, '', '')
  await route(pinned, 'cartelink-fast', 1, 'tiny-b')
  await route(pinned, 'cartelink-max', 1, 'changed')
  for (const id of ['opencode', 'claude', 'codex']) {
    await ok('undo', id)
    await original(id)
  }
  console.info('PASS 21 aliases, exact names and grants, queue rotation, stale previews, three restored clients, upstream requests:', trace.length)
}, { tiers: true })
