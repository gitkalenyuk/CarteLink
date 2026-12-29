// Exercise named routing with a real client in its disposable, already-connected home.
// The same check runs on Windows and inside the isolated macOS CI session.
import assert from 'node:assert/strict'

export async function checkClientQueue({ id, command, connect, send }) {
  const { snapshot } = await command(['state'])
  const accounts = snapshot.accounts
  assert(accounts.length >= 3 && accounts.slice(0, 3).every(a => a.id && a.enabled))
  // Account 0 may still be cooling down after the earlier synthetic 429.
  await command(['policy', 'manual'])
  await command(['choose', accounts[2].id])
  const policy = id === 'codex' ? 'round-robin' : 'drain'
  const result = await command(['pool-new', 'Черга ' + id, policy, accounts[1].id, accounts[2].id])
  const group = result.snapshot.pools.find(item => item.id === result.revision)
  assert(group?.ready && group.upcoming[0] === accounts[1].id)
  await connect(group.id)
  const checkLink = async paused => {
    const current = (await command(['state'])).snapshot
    const client = current.clients.find(item => item.id === id)
    assert(client && client.pool_id === group.id && client.connected === !paused && !client.stale_route)
    assert(client.backup && !client.account_id && current.policy === 'manual' && current.accounts[2].active)
  }
  await checkLink(false)
  const first = await send()
  assert(first.length && first.every(call => call.account === 1 && !call.limited))
  const paused = await command(['pool-pause', group.id, group.revision, 'on'])
  await checkLink(true)
  const revision = paused.snapshot.pools.find(item => item.id === group.id).revision
  const resumed = await command(['pool-pause', group.id, revision, 'off'])
  await checkLink(false)
  if (id === 'codex') {
    assert.equal(first.length, 1)
    const next = await send()
    assert(next.length === 1 && next[0].account === 2, 'The queue lost its position while paused')
  }
  const live = resumed.snapshot.pools.find(item => item.id === group.id)
  await connect('')
  const clean = (await command(['pool-remove', live.id, live.revision])).snapshot
  const client = clean.clients.find(item => item.id === id)
  assert(client.connected && !client.pool_id && !client.account_id)
  assert(!clean.pools.some(item => item.id === group.id))
  console.log(JSON.stringify({ client: id, queue: policy, resume: true, globalPositionPreserved: true }))
}
