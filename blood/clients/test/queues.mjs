// node blood/clients/test/queues.mjs --cli target/blood/Release/CarteLink-CLI.exe
// --clients codex,opencode also sends headless requests through the pinned
// executables in CARTELINK_TEST_CODEX and CARTELINK_TEST_OPENCODE.
import assert from 'node:assert/strict'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { inSandbox } from './queues/harness.mjs'

const { values } = parseArgs({ options: { cli: { type: 'string' }, clients: { type: 'string' } } })
const clients = values.clients?.split(',') ?? []
assert(new Set(clients).size === clients.length, 'Duplicate client')
for (const id of clients) {
  assert(['codex', 'opencode'].includes(id), 'Supported clients are codex and opencode')
  const variable = 'CARTELINK_TEST_' + id.toUpperCase()
  const file = process.env[variable]
  assert(file && path.isAbsolute(file) && /\.exe$/i.test(file) && (await lstat(file)).isFile(),
    'Set ' + variable + ' to the verified executable')
}

async function scenario(lab, ids) {
  const { run, original, key, doctor, catalog, ask, revoked, models, smoke, trace, fail } = lab
  const [global, overlap, code, chat] = ids
  const versions = []
  let view
  const pool = id => view.pools.find(item => item.id === id)
  const info = id => view.clients.find(item => item.id === id)
  const reject = (...args) => run(args, { rejection: true })
  async function ok(...args) {
    const reply = await run(args)
    view = reply.snapshot
    assert(view.policy === 'manual' && view.accounts.find(item => item.id === global)?.active &&
      view.upcoming.length > 0 && view.upcoming.every(id => id === global),
      'Queue traffic changed the manual global selection')
    return reply
  }
  async function connect(id, target = '', approved) {
    const args = target ? [target] : []
    const review = approved ?? await ok('preview', id, ...args)
    assert(review.revision, 'Missing client precondition')
    if (pool(target)) {
      const queue = pool(target)
      let offset = review.detail.indexOf(queue.name)
      assert(offset >= 0, 'Queue name missing in preview')
      for (const member of queue.members) {
        const index = review.detail.indexOf(view.accounts.find(item => item.id === member).name, offset + 1)
        assert(index > offset, 'Wrong account order in preview')
        offset = index
      }
    }
    await ok('connect', id, review.revision, ...args)
    const link = info(id)
    assert(link.connected && !link.stale_route && link.backup)
    assert(link.pool_id === (pool(target) ? target : '') && link.account_id === (pool(target) ? '' : target),
      'Client bound to the wrong access scope')
    return key(id, Boolean(target))
  }
  async function undo(id) {
    await ok('undo', id)
    await original(id)
    const link = info(id)
    assert(!link.connected && !link.stale_route && !link.backup && !link.pool_id && !link.account_id)
  }
  async function save(name, policy, members, id = '') {
    const before = id && pool(id).revision
    const args = id ? ['pool-edit', id, before] : ['pool-new']
    const { revision: saved } = await ok(...args, name, policy, ...members)
    assert(/^pool-[0-9a-f]{32}$/.test(saved) && (!id || id === saved), 'Unexpected queue identity')
    const entry = pool(saved)
    assert(entry.name === name && entry.policy === policy && entry.revision && entry.revision !== before)
    assert.deepEqual(entry.members, members, 'Queue membership order changed')
    return saved
  }
  function next(id, expected) {
    const queue = pool(id)
    assert(queue.enabled && queue.ready && !queue.paused && queue.upcoming[0] === expected,
      'Unexpected next account for ' + queue.name)
  }
  async function exercise(id, idPool) {
    for (const live of clients.includes(id) ? [false, true] : [false]) {
      await ok('state')
      const expected = ids.indexOf(pool(idPool).upcoming[0])
      const before = trace.length
      if (live) versions.push(await smoke(id))
      else {
        await ok('test', id)
        for (let n = 0; n < 100 && view.testing; n++) {
          await pause(100)
          await ok('state')
        }
        assert(!view.testing && view.test_ok && view.test_client === id, 'Client probe failed for ' + id)
      }
      const sent = trace.slice(before)
      assert(sent.length && sent[0].account === expected && sent.every(event =>
        event.code === 200 && pool(idPool).members.includes(ids[event.account])), id + ' escaped the assigned queue')
    }
  }

  // Read only generated local keys from disposable client files. A global,
  // pinned and two queue grants must all select different permission sets.
  const shared = await connect('codex')
  await undo('codex')
  await ok('grant-create', overlap)
  const pinned = await connect('opencode', overlap)
  await undo('opencode')
  await catalog(shared, [0, 1])
  assert(view.new_scope === 'shared' && doctor().personal === 2)
  await reject('choose', code)
  await reject('choose', chat)
  await catalog(pinned, [1])
  await ask(shared, [0])
  await ask(pinned, [1])

  await reject('pool-new', 'Empty', 'drain')
  await reject('pool-new', 'Manual', 'manual', code)
  await reject('pool-new', 'Duplicate', 'drain', code, code)
  await reject('pool-new', 'Unknown', 'drain', 'missing')
  const first = await save('Черга A', 'round-robin', [overlap, chat])
  const second = await save('Черга B', 'drain', [code, overlap])
  assert(view.pools.length === 2 && first !== second)
  await reject('pool-new', 'черга b', 'drain', code)
  const scoped = () => view.accounts.find(row => row.id === overlap)
  const pendingAccess = scoped().scope_revision
  const old = pool(first).revision
  const stale = await ok('preview', 'codex', first)
  await save('Черга A', 'round-robin', [chat, overlap], first)
  // A stale confirmation cannot silently drop a newly approved membership.
  await reject('scope', overlap, 'private', pendingAccess)
  assert(scoped().scope_revision !== pendingAccess)
  await ok('scope', overlap, 'pools', scoped().scope_revision)
  assert(scoped().pools_only && !scoped().private_only && doctor().personal === 3)
  assert(pool(first).members.includes(overlap) && pool(second).members.includes(overlap))
  const onlyNamed = scoped().scope_revision
  await catalog(shared, [0])
  await catalog(pinned, [1])
  await reject('choose', overlap)
  for (const policy of ['drain', 'round-robin']) {
    const {snapshot} = await run(['policy', policy])
    assert(snapshot.upcoming.length && snapshot.upcoming.every(id => id === global) && !snapshot.fallback)
    await ask(shared, [], models[1], [400, 403, 404, 422, 503])
    await ask(shared, [], models[2], [400, 403, 404, 422, 503])
  }
  await ok('policy', 'manual')
  assert(scoped().scope_revision === onlyNamed)
  await reject('pool-edit', first, old, 'Outdated', 'drain', global)
  await reject('pool-rotate', first, old)
  await reject('pool-remove', first, old)
  await reject('connect', 'codex', stale.revision, first)
  const memberReview = await ok('preview', 'codex', first)
  await ok('rename', overlap, 'Local overlap')
  await reject('connect', 'codex', memberReview.revision, first)
  const reviewed = await ok('preview', 'codex', first)
  for (const wrong of [[], [second], [overlap]]) await reject('connect', 'codex', reviewed.revision, ...wrong)
  await original('codex')

  // An unrelated queue edit must not consume or invalidate this review.
  await save('Черга B2', 'drain', [code, overlap], second)
  const a = await connect('codex', first, reviewed)
  const b = await connect('opencode', second)
  assert(new Set([shared, pinned, a, b]).size === 4, 'Access tokens must be independent')
  const report = doctor()
  assert(report.pools === 2 && report.codex === 'pool' && report.opencode === 'pool')
  await catalog(a, [3, 1])
  await catalog(b, [2, 1])
  await ask(a, [], models[2], [400, 403, 404, 422, 503])
  await ask(b, [], models[0], [400, 403, 404, 422, 503])
  next(first, chat)
  next(second, code)
  await ask(a, [3])
  await ask(b, [2], 'cartelink-fast')
  await ask(shared, [0])
  await ok('state')
  next(first, overlap)
  next(second, code)
  await save('Черга A2', 'round-robin', [chat, overlap], first)
  next(first, overlap) // a rename retains the cursor
  await ask(a, [1], 'cartelink-max')
  await ask(b, [2])
  await ask(a, [3])
  await ask(a, [1], models[1])
  await ok('state')
  for (const [poolId, index, pinnedAttempt] of [[first, 3, false], [second, 2, false], ['', 0, false], ['', 1, true]]) {
    assert(view.recent.some(event => event.pool_id === poolId && event.account === ids[index] &&
      event.pinned === pinnedAttempt && event.status === 200), 'Incorrect activity scope')
  }
  await exercise('codex', first)
  await exercise('opencode', second)

  // Revoke one individual grant, then pause and resume only one queue.
  await ok('grant-revoke', overlap)
  await revoked(pinned)
  await ask(a, [1], models[1])
  const beforePause = pool(first).revision
  const pending = await ok('preview', 'codex', first)
  await ok('pool-pause', first, beforePause, 'on')
  assert(pool(first).paused && !pool(first).ready && !pool(first).enabled)
  assert(info('codex').pool_id === first && !info('codex').connected && !info('codex').stale_route)
  assert(doctor().codex === 'blocked')
  await reject('test', 'codex')
  await reject('pool-pause', first, beforePause, 'off')
  await ask(b, [2])
  // An intentional 401 immediately before resume must not mask a valid key.
  await revoked(a)
  await ok('pool-pause', first, pool(first).revision, 'off')
  await catalog(a, [3, 1])
  await reject('connect', 'codex', pending.revision, first)
  assert(await key('codex') === a && info('codex').connected && !pool(first).paused)

  // A single disabled member is filtered. A wholly disabled queue must not
  // become a back door to the global grant, even if it is later re-enabled.
  const rosterReview = await ok('preview', 'codex', first)
  await ok('toggle', overlap)
  await catalog(a, [3])
  await catalog(b, [2])
  await reject('connect', 'codex', rosterReview.revision, first)
  await ok('toggle', chat)
  await save('Черга A2', 'drain', [overlap, chat], first)
  assert(!pool(first).enabled && !pool(first).ready && !pool(first).paused)
  await revoked(a)
  await ok('toggle', chat)
  await ask(a, [3])
  await ok('toggle', overlap)

  // The same account has one daily budget across both queues. Its private
  // transition and later return to shared use must not restore membership.
  await save('Черга A2', 'round-robin', [overlap, chat], first)
  await save('Черга B', 'drain', [overlap, code], second)
  const untilReset = 86400000 - Date.now() % 86400000
  if (untilReset < 5000) await pause(untilReset + 100)
  await ask(a, [1])
  await ok('daily-limit', overlap, '1')
  assert(view.accounts.find(item => item.id === overlap).daily_blocked)
  next(first, chat)
  next(second, code)
  await ask(a, [], models[1], [429, 503])
  await ask(b, [], models[1], [429, 503])
  await ask(a, [3])
  await ask(b, [2])
  await ok('daily-limit', overlap, '0')
  await ask(b, [1], models[1])
  const membershipRevision = pool(first).revision
  await ok('scope', overlap, 'private', scoped().scope_revision)
  assert(scoped().private_only && !scoped().pools_only)
  assert.deepEqual(pool(first).members, [chat])
  assert.deepEqual(pool(second).members, [code])
  await reject('pool-new', 'Forbidden', 'drain', overlap)
  await reject('pool-edit', first, pool(first).revision, 'Forbidden', 'drain', chat, overlap)
  await ok('scope', overlap, 'shared', scoped().scope_revision)
  await catalog(shared, [0, 1])
  assert(!scoped().private_only && !scoped().pools_only && doctor().personal === 2)
  await reject('pool-edit', first, membershipRevision, 'Old', 'drain', overlap)
  await catalog(a, [3])
  await catalog(b, [2])
  await ask(a, [], models[1], [400, 403, 404, 422, 503])

  // Rotation invalidates the old token and review. Reconnect in place so
  // undo below must recover the initial file, not the previous local key.
  const rotating = await ok('preview', 'codex', first)
  await ok('pool-rotate', first, pool(first).revision)
  assert(info('codex').stale_route && !info('codex').connected && info('opencode').connected)
  await revoked(a)
  assert(doctor().codex === 'changed')
  await reject('connect', 'codex', rotating.revision, first)
  await reject('test', 'codex')
  const rotated = await connect('codex', first)
  assert(![a, b, shared, pinned].includes(rotated))
  await ask(rotated, [3])
  await ask(b, [2])

  // Both failovers must remain inside their own queue despite an available
  // manual global account. The same overlap member serves both queues.
  await save('Черга A2', 'drain', [chat, overlap], first)
  await save('Черга B', 'drain', [code, overlap], second)
  next(first, chat)
  next(second, code)
  fail(3, 429)
  await ask(rotated, [[3, 429], 1])
  fail(2, 503)
  await ask(b, [[2, 503], 1])
  await ok('state')
  for (const [id, index, status] of [[first, 3, 429], [second, 2, 503]]) {
    next(id, overlap)
    assert(pool(id).selected === overlap)
    assert(view.recent.some(event => event.pool_id === id && event.account === ids[index] &&
      !event.pinned && event.status === status), 'Failure was recorded against the wrong queue')
  }

  // The pending request was authenticated under the old membership. Adding
  // a fresh account while its upstream is blocked cannot authorize a replay
  // to that account. The real 429 still affects the other queue.
  const held = fail(1, 429, true)
  const inFlight = ask(rotated, [[1, 429]], 'cartelink-main', [429])
  try {
    await Promise.race([held.entered, inFlight])
    await save('Черга A2', 'drain', [overlap, global], first)
  } finally {
    held.release()
    await inFlight
  }
  await ask(b, [], 'cartelink-main', [429, 503])
  await ask(rotated, [0]) // a new request sees the new membership
  await save('Черга A2', 'drain', [chat, overlap], first)
  for (const id of [first, second]) {
    assert(pool(id).enabled && !pool(id).ready && !pool(id).upcoming.length)
  }
  await catalog(rotated, [3, 1])
  await ask(rotated, [], 'cartelink-main', [429, 503])
  await reject('test', 'codex')
  await ask(shared, [0])
  assert(await key('codex') === rotated && await key('opencode') === b, 'A membership edit rewrote a client')

  // Persist both grants across a cold gateway restart. Replacing the global
  // key must not silently revoke a queue key or resurrect the old one.
  await lab.stop()
  await ok('rotate-key', 'confirm')
  await ok('start')
  await revoked(shared)
  await revoked(a)
  await catalog(rotated, [3, 1])
  await catalog(b, [2, 1])

  await ok('delete', overlap)
  assert.deepEqual(pool(first).members, [chat])
  assert.deepEqual(pool(second).members, [code])
  await ok('delete', chat)
  assert(!pool(first).members.length && !pool(first).enabled)
  await revoked(rotated)
  await ok('pool-remove', second, pool(second).revision)
  assert(info('opencode').stale_route && !info('opencode').connected)
  assert(!view.recent.some(event => event.pool_id === second))
  await revoked(b)
  await reject('preview', 'opencode', second)
  await ok('pool-remove', first, pool(first).revision)
  assert(!view.pools.length && view.accounts.length === 2)
  await undo('codex')
  await undo('opencode')
  const replacement = await connect('codex')
  assert(replacement !== shared)
  await ask(replacement, [0])
  await undo('codex')
  return { ok: true, queues: 2, accounts: 4, scopes: 3, localAttempts: trace.length, clients: versions }
}

console.log(JSON.stringify(await inSandbox(values.cli, scenario)))
