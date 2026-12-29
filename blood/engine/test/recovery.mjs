// Part of wire-matrix.mjs. Reuse its isolated gateway, profile and provider.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export async function verifyRecovery({ cli, home, origin, headers, upstream, keys, records, pauses }) {
  const rows = () => cli(['state']).snapshot.accounts
  const ids = rows().map(a => a.id)
  const fresh = () => 'fixture-' + randomBytes(16).toString('hex')
  const replace = (i, preset = 'custom') => {
    keys[i] = fresh()
    cli(['edit-key', ids[i], 'fixture ' + (i + 1), upstream + '/v1', 'fixture-model', preset], keys[i])
  }
  const select = (policy, i) => {
    cli(['policy', policy])
    cli(['choose', ids[i]])
  }
  let cases = 0
  async function check(attempts, earliest, { compact = false, credential = '', status = 429 } = {}) {
    const before = records.length
    const res = await fetch(origin + '/v1/responses' + (compact ? '/compact' : ''), {
      method: 'POST', signal: AbortSignal.timeout(6000),
      headers: credential ? { ...headers, authorization: 'Bearer ' + credential } : headers,
      body: JSON.stringify({ model: 'cartelink-main', input: 'recovery' })
    })
    const data = await res.text()
    assert(!data.includes('private fixture') && keys.every(key => !data.includes(key)))
    assert.deepEqual(records.slice(before).map(r => r.index), attempts, 'Wrong attempt order or repeated POST')
    assert.equal(res.status, status)
    if (earliest !== null) {
      const observed = Number(res.headers.get('retry-after'))
      // The clock may tick while the CLI reads the persisted cooldown.
      const left = rows()[earliest].cooldown
      assert(observed > 0 && observed >= left && observed <= left + 1,
        'Expected remaining cooldown ' + left + 's, got ' + observed + 's')
    } else assert(!res.headers.has('retry-after'))
    cases++
  }

  // The aggregate timer belongs to the first eligible provider to recover,
  // even when a different provider sent the last HTTP status.
  for (const [first, delays] of [[0, [34, 96, 188]], [1, [96, 34, 188]], [2, [188, 96, 34]]]) {
    for (let i = 0; i < 3; i++) {
      replace(i)
      pauses[i] = { seconds: delays[i] }
    }
    select(first === 0 ? 'round-robin' : 'drain', 0)
    if (first === 1) pauses[2].status = 503
    await check([0, 1, 2], first, { status: pauses[2].status || 429 })
    await check([], first)
  }

  // A slow third response outlives the first pause. Reuse the recovered
  // account only for a separate client request, never inside this one.
  for (let i = 0; i < 3; i++) replace(i)
  select('round-robin', 0)
  pauses[0] = { seconds: 1 }
  pauses[2].hold = 1250
  await check([0, 1, 2], 0)
  pauses[0] = null
  await check([0], null, { status: 200 })

  // The private grant has the shortest pause. The next one belongs to a
  // Chat-only endpoint which cannot handle Responses compaction.
  replace(1, 'custom-compat')
  replace(2)
  keys.push(fresh())
  ids.push(cli(['add-key', 'fixture 4', upstream + '/v1', 'fixture-model', 'custom'], keys[3]).snapshot.accounts[3].id)
  cli(['grant-create', ids[3]])
  cli(['scope', ids[3], 'private'])
  const preview = cli(['preview', 'codex', ids[3]])
  cli(['connect', 'codex', preview.revision, ids[3]])
  const config = await readFile(path.join(home, '.codex/config.toml'), 'utf8')
  const credential = config.match(/^experimental_bearer_token\s*=\s*"(cl-api-[0-9a-f]{64})"/m)?.[1]
  assert(credential && !headers.authorization.includes(credential))
  pauses[3] = { seconds: 22 }
  await check([3], 3, { credential })
  select('manual', 1)
  pauses[1] = { seconds: 55 }
  await check([1], 1)
  await check([], 1)
  select('drain', 0)
  pauses[0] = { seconds: 92 }
  pauses[2] = { seconds: 153 }
  await check([0, 2], 0, { compact: true })
  await check([], 0, { compact: true })
  await check([], 1)
  await check([], 3, { credential })

  // Replacing a key clears only its own pause. A ready incompatible
  // fallback must not hide another compatible account's earlier window.
  replace(0)
  replace(1, 'custom-compat')
  select('drain', 0)
  pauses[0] = { seconds: 210 }
  await check([0], 2, { compact: true })
  return cases
}
