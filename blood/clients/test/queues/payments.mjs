// No inference. Only the fixture's fixed loopback responses and disposable
// Codex and OpenCode configuration files are used by this test.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { inSandbox } from './harness.mjs'

const {values} = parseArgs({options:{cli:{type:'string'}}})

async function payments({run, original, key, trace, ask, fail}, ids) {
  const [a, b, c, d] = ids
  const get = async (...args) => (await run(args)).snapshot
  const state = () => get('state')
  const row = (view, id) => view.accounts.find(a => a.id === id)
  const reject = (...args) => run(args, {rejection:true})
  const control = async (id, value) => {
    const current = row(await state(), id)
    return get('billing-fallback',id,value,current.billing_revision)
  }
  async function connect(client, ...target) {
    const {revision} = await run(['preview',client,...target])
    await get('connect',client,revision,...target)
    const result = await key(client, !!target.length)
    await get('undo',client)
    await original(client)
    return result
  }
  const auto = await connect('codex')
  await get('grant-create',a)
  const pinned = await connect('opencode',a)
  const initial = row(await state(),a)
  assert(initial.billing_supported && !initial.billing_enabled && initial.billing_revision)
  await reject('billing-fallback',a,'yes')
  await reject('billing-fallback',a,'on','stale')
  await reject('billing-resume',a,initial.billing_revision)
  await get('policy','drain')
  fail(0,402)
  await ask(auto,[[0,402]],undefined,[402])
  const declined = row(await state(),a)
  assert(declined.status === 402 && declined.active && !declined.cooldown)
  await control(a,'on')
  await reject('billing-fallback',a,'off',initial.billing_revision)
  await get('policy','manual')
  fail(0,402)
  await ask(auto,[[0,402]],undefined,[402])
  await get('policy','drain')
  fail(0,402)
  await ask(pinned,[[0,402]],undefined,[402])
  for (const variant of ['broken','empty','output','policy']) {
    fail(0,402,false,variant)
    await ask(auto,[[0,402]],undefined,[402])
    assert.equal(row(await state(),a).billing_pause, 0)
  }
  // Old requests cannot be replayed with consent granted after they began.
  const held = fail(0,402,true)
  const delayed = ask(auto,[[0,402]],undefined,[402])
  try {
    await Promise.race([held.entered,delayed.then(()=>assert.fail('Expected a pending rejection'))])
    await control(a,'off')
    await control(a,'on')
  } finally { held.release() }
  await delayed
  const ready = row(await state(),a)
  assert(ready.active && ready.billing_enabled && !ready.cooldown)
  fail(0,402)
  await ask(auto,[[0,402],1])
  const moved = await state()
  const parked = row(moved,a)
  assert(row(moved,b).active && parked.billing_pause >= 840 && parked.billing_pause <= 900)
  assert.equal(parked.billing_pause,parked.cooldown)
  assert(moved.upcoming.length && moved.upcoming.every(id=>id===b))
  assert(moved.recent.some(event=>event.account===a && event.status===402))
  await ask(auto,[1])
  await reject('choose',a)
  await reject('billing-resume',a,ready.billing_revision)
  const attempts = trace.length
  const resumed = row(await get('billing-resume',a,parked.billing_revision),a)
  assert(resumed.billing_enabled && !resumed.billing_pause && !resumed.cooldown)
  assert.equal(trace.length,attempts)
  assert.equal(parked.requests,resumed.requests)
  await get('choose',a)
  await ask(auto,[0])
  // A named queue keeps its own policy even with a manual shared account.
  await get('policy','manual')
  const {revision:poolID} = await run(['pool-new','Team','round-robin',c,d])
  const group = await connect('opencode',poolID)
  await control(c,'on')
  const firstStats = await get('stats','on')
  const stale = fail(2,402,true)
  const pending = ask(group,[[2,402]],undefined,[402])
  try {
    await Promise.race([stale.entered,pending.then(()=>assert.fail('Expected pending queue response'))])
    const mid = await state()
    const pool = mid.pools.find(p=>p.id===poolID)
    assert.equal(row(mid,c).days[0].attempts,1)
    assert.equal(row(mid,c).days[0].failures,0)
    const reset = await get('stats','clear',firstStats.stats_revision)
    assert(reset.accounts.every(a=>a.days.length===0))
    await reject('stats','off',firstStats.stats_revision)
    await get('pool-edit',pool.id,pool.revision,'Team','drain',c,d)
  } finally { stale.release() }
  await pending
  const untouched = await state()
  assert(!row(untouched,c).billing_pause)
  assert(untouched.stats_since>0 && untouched.accounts.every(a=>a.days.length===0))
  fail(2,402,false,'provider-wait')
  await ask(group,[[2,402],3])
  const after = await state()
  assert(row(after,a).active && row(after,c).billing_pause > 480 && after.pools[0].selected === d)
  assert.equal(row(after,c).days[0].failures,1)
  assert.equal(row(after,c).days[0].limited,0)
  assert.equal(row(after,d).days[0].successes,1)
  const local = row(await get('billing-resume',c,row(after,c).billing_revision),c)
  assert(local.cooldown > 400 && local.cooldown <= 480 && local.billing_enabled && !local.billing_pause)
  await ask(group,[3])
  const replaced = await run(['edit-key', a, initial.name, initial.base, initial.model, initial.preset], {
    input:'replacement-fixture-only\n'
  })
  assert(!row(replaced.snapshot,a).billing_enabled)
  await original('codex')
  await original('opencode')
  return {ok:true, fixtureResponses:trace.length, cancelledApproval:true, shared:true, named:true,
    clearedWhilePending:true, pinnedPreserved:true, manualPreserved:true, providerWaitPreserved:true}
}
console.log(JSON.stringify(await inSandbox(values.cli,payments)))
