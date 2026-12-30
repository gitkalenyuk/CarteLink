// Real CarteLink CLI + local gateway, four synthetic upstream identities.
// The harness supplies private client files and never launches a model client.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { crc32, deflateRawSync } from 'node:zlib'
import { inSandbox } from '../clients/test/queues/harness.mjs'

// A minimal CarteLink 3 backup. Stored and deflated members exercise both
// existing readers. No ZIP dependency or system archiver is needed.
function backup(config) {
  const local = [], index = []
  let offset = 0
  for (const [file, text, method] of [
    ['manifest.json', JSON.stringify({ app: 'CarteLink', version: '3.2.1' }), 0],
    ['config.json', config, 8]
  ]) {
    const name = Buffer.from(file)
    const raw = Buffer.from(text)
    const data = method ? deflateRawSync(raw) : raw
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(method, 8)
    header.writeUInt32LE(crc32(raw), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(raw.length, 22)
    header.writeUInt16LE(name.length, 26)
    local.push(header, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    header.copy(central, 6, 4)
    central.writeUInt32LE(offset, 42)
    index.push(central, name)
    offset += header.length + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(2, 8)
  end.writeUInt16LE(2, 10)
  end.writeUInt32LE(Buffer.concat(index).length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, ...index, end])
}

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
await inSandbox(values.cli, async (lab, [first, second, code, chat]) => {
  const { run, models, trace, ask, catalog, key, fail, expectModel } = lab
  const ok = (...args) => run(args)
  const reject = (...args) => run(args, { rejection: true })
  const state = async () => (await ok('state')).snapshot
  const owner = async id => {
    const current = await state()
    return [...current.accounts, ...current.pools].find(item => item.id === id)
  }
  async function configure(id, command, ...fields) {
    const args = [id, (await owner(id)).tier_revision, ...fields]
    const plan = await ok(command + '-preview', ...args)
    await ok(command + '-set', ...args, plan.revision)
  }
  async function limit(id, permitted) {
    const args = [id, 'on', '0', '100', '-', permitted.join(',')]
    const plan = await ok('key-limits-preview', ...args, (await owner(id)).key_limits.revision)
    await ok('key-limits-set', ...args, plan.revision)
  }
  async function link(id, target) {
    const args = target ? [target] : []
    const preview = await ok('preview', id, ...args)
    await ok('connect', id, preview.revision, ...args)
    return key(id, Boolean(target))
  }
  async function plan(names, rejection = false) {
    const stamp = (await state()).blocked_revision
    return run(['blocked-preview', stamp], { input: JSON.stringify(names), rejection })
  }
  const save = (names, review, rejection = false) =>
    run(['blocked-set', review.revision], { input: JSON.stringify(names), rejection })
  async function update(names) {
    const preview = await plan(names)
    const result = await save(names, preview)
    assert.deepEqual(result.snapshot.blocked_models, names)
    assert.notEqual(result.snapshot.blocked_revision, preview.snapshot.blocked_revision)
    assert.equal((await save(names, preview, true)).detail, 'stale')
    return result.snapshot
  }
  async function once(token, name, index, actual) {
    const sent = expectModel(index, actual)
    await ask(token, [index], name)
    assert.deepEqual(sent, [actual])
  }
  async function refused(token, name, endpoint, extra = {}, status = 403) {
    const before = trace.length
    const response = await fetch('http://127.0.0.1:' + (await state()).port + endpoint, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(10000), body: JSON.stringify({ model: name, input: 'fixture', ...extra })
    })
    const body = await response.text()
    assert.equal(response.status, status, endpoint)
    assert(!body.includes(token) && JSON.parse(body).error)
    assert.equal(trace.length, before, 'Model denial must happen before any upstream call')
  }

  assert.deepEqual((await state()).blocked_models, [])
  await configure(first, 'tier', 'swift', 'huge')
  await configure(first, 'aliases', 'QuickA', 'alias-main,legacy-*', 'first-max')
  await configure(code, 'tier', 'small-code', '')
  await configure(code, 'aliases', 'CodeFast', 'code-task', '')
  await ok('grant-create', first)
  const queue = (await ok('pool-new', 'Projects', 'drain', code, chat)).revision
  await limit(first, [models[0], 'swift'])
  await limit(queue, [models[2], models[3], 'small-code'])
  const shared = await link('codex')
  const pin = await link('claude', first)
  const scoped = await link('opencode', queue)
  await ask(shared, [0], 'alias-main')
  await ask(pin, [0])
  for (const invalid of [[shared], [pin], ['*'], ['cartelink-main'], ['alias-main'], ['x'.repeat(321)], Array(257).fill('alpha'), [42]]) {
    const denial = await plan(invalid, true)
    assert(denial.detail && !denial.ok)
  }

  const dir = path.join(path.dirname(lab.configs.codex.file), '..', 'blocked-import')
  await mkdir(dir, { mode: 0o700 })
  const source = path.join(dir, 'config.json'), archive = path.join(dir, 'v3.zip')
  const fake = 'private-' + randomBytes(10).toString('hex')
  const names = [models[0].toUpperCase(), models[2], 'huge', 'vendor/swift']
  const old = { schema: 3, providers: [{ baseUrl: 'embedded://cliproxy', keys: [fake] }], cliproxy: {},
    modelBlacklist: [...names, models[0]] }
  const json = JSON.stringify(old)
  const zip = backup(json)
  const before = await state()
  const load = (file, rejection = false) => run(['blocked-import'], { input: file, rejection })
  await writeFile(source, '\uFEFF' + json, { mode: 0o600 })
  await writeFile(archive, zip, { mode: 0o600 })
  for (const file of [source, archive]) {
    const result = await load(file)
    assert.deepEqual(JSON.parse(result.detail), names)
    assert(!JSON.stringify(result).includes(fake))
    assert.equal(result.snapshot.blocked_revision, before.blocked_revision)
    assert.deepEqual(result.snapshot.blocked_models, [])
  }
  assert.deepEqual(await readFile(archive), zip)
  assert.equal(await readFile(source, 'utf8'), '\uFEFF' + json)
  await writeFile(source, JSON.stringify({ ...old, modelBlacklist: [fake] }))
  const privateValue = await load(source, true)
  assert(privateValue.detail === 'secret' && !JSON.stringify(privateValue).includes(fake))
  zip[44] ^= 1
  await writeFile(archive, zip)
  assert.equal((await load(archive, true)).detail, 'file')
  assert.deepEqual((await state()).blocked_models, [])

  const oldPlan = await plan(names)
  await configure(second, 'aliases', '', models[0] + ',fixture-glo-*', '')
  assert.equal((await save(names, oldPlan, true)).detail, 'stale')
  const review = await plan(names)
  assert.equal((await save(names.slice(1), review, true)).detail, 'stale')
  const pending = await ok('preview', 'opencode', queue)
  const blocked = await update(names)
  await reject('connect', 'opencode', pending.revision, queue)
  assert.equal(blocked.model, models[0])
  assert(!blocked.models.includes(models[0]) && !blocked.models.includes('huge'))
  assert.deepEqual(blocked.upcoming, [])
  assert.deepEqual((await owner(queue)).upcoming, Array(4).fill(chat))
  await ok('verify')
  await catalog(shared, [], ['swift', 'QuickA'], ['cartelink-fast'])
  await catalog(pin, [], ['swift', 'QuickA'], ['cartelink-fast'])
  await catalog(scoped, [3], ['small-code', 'CodeFast'])
  await reject('test')
  await reject('test', 'claude')
  await reject('model-for', second, models[0])
  await reject('tier-preview', second, (await owner(second)).tier_revision, 'huge', '')
  const counts = (await state()).accounts.map(a => a.requests)
  const used = (await owner(first)).key_limits.used_today
  for (const name of [models[0], models[0].toUpperCase(), models[0] + '(high)[1m]', 'cartelink-main', 'codex-smart',
    'windsurf-base', 'alias-main', 'legacy-x', 'cartelink-max', 'first-max']) {
    await ask(shared, [], name, [403])
  }
  for (const name of ['cartelink-main', models[0], 'legacy-fresh', 'huge']) await ask(pin, [], name, [403])
  for (const name of ['code-task', models[2]]) await ask(scoped, [], name, [403])
  for (const endpoint of ['/v1/responses/compact', '/v1/messages', '/v1/messages/count_tokens', '/v1/chat/completions',
    '/v1/embeddings', '/v1beta/models/' + models[0] + ':generateContent']) await refused(shared, models[0], endpoint)
  await refused(shared, 'swift', '/v1/chat/completions', { models: [models[0]] }, 400)
  await refused(shared, 'swift', '/v1/responses', { fallbacks: [models[0]] }, 400)
  await refused(shared, 'vendor/swift', '/v1beta/models/vendor/swift:generateContent')
  await refused(shared, 'vendor/swift', '/v1beta/models/vendor%2Fswift:generateContent')
  await refused(shared, models[0], '/v1beta/models/swift:generateContent', {}, 400)
  assert.deepEqual((await state()).accounts.map(a => a.requests), counts)
  assert.equal((await owner(first)).key_limits.used_today, used)
  await once(pin, 'quicka', 0, 'swift')
  await once(scoped, 'CodeFast', 2, 'small-code')
  await once(scoped, 'cartelink-main', 3, models[3])
  await limit(queue, [models[2], 'small-code'])
  await catalog(scoped, [], ['small-code', 'CodeFast'], ['cartelink-fast'])
  const partial = await owner(queue)
  assert(partial.ready && !partial.upcoming.length)
  await reject('test', 'opencode')
  await ask(scoped, [], 'cartelink-main', [403])
  await ask(scoped, [], models[3], [403])

  // An exact blocked ID is also a valid custom alias on another account.
  // An ordinary role can skip the first provider. An exact ID cannot.
  await ok('policy', 'drain')
  await once(shared, 'cartelink-main', 1, models[1])
  await ask(shared, [], models[0], [403])
  assert.deepEqual((await state()).upcoming, Array(4).fill(second))
  await ok('policy', 'round-robin')
  await once(shared, 'cartelink-main', 1, models[1])
  await update([...models, 'swift', 'huge', 'small-code'])
  await catalog(shared, [], [], [])
  await catalog(pin, [], [], [])
  await catalog(scoped, [], [], [])
  await reject('test')
  await lab.stop()
  await ok('start')
  await ok('verify')
  await ask(shared, [], 'cartelink-main', [403])
  await update([])
  await catalog(pin, [0], ['swift', 'QuickA', 'alias-main'], ['cartelink-fast', 'cartelink-main'])
  await ask(pin, [], 'huge', [403])
  await once(pin, 'cartelink-main', 0, models[0])
  await once(scoped, 'cartelink-main', 2, models[2])
  await ask(scoped, [], models[3], [403])

  // Change the exclusions after one reservation but before its 429.
  // No later provider should receive the now-disabled retry or a second charge.
  await limit(queue, [models[2], models[3]])
  assert.equal((await owner(queue)).upcoming[0], code)
  const start = (await owner(queue)).key_limits.used_today
  const retry = fail(2, 429, true)
  const pendingAsk = ask(scoped, [[2, 429]], 'cartelink-main', [429])
  try {
    await Promise.race([retry.entered, pendingAsk.then(() => { throw Error('Expected the held request') })])
    await update([models[3]])
  } finally { retry.release() }
  await pendingAsk
  assert.equal((await owner(queue)).key_limits.used_today, start + 1)
  await update([])
  await once(scoped, 'cartelink-main', 3, models[3])
  for (const id of ['codex', 'claude', 'opencode']) {
    await ok('undo', id)
    await lab.original(id)
  }
  console.log(JSON.stringify({ disabledModels: true, approvals: true, v3: ['JSON', 'ZIP'], scopes: 3,
    tierAliases: true, protocols: 4, restart: true, inFlightRetry: true, upstreamCalls: trace.length }))
}, { tiers: true })
