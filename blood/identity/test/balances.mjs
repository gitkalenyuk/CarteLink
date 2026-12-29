// Called from the test-only identity binary, whose external HTTP destinations
// are replaced at build time with one disposable loopback HTTP listener.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const routerURL = 'https://openrouter.ai/api/v1/key'
const deepURL = 'https://api.deepseek.com/user/balance'
const kimiURL = 'https://api.moonshot.ai/v1/users/me/balance'
let expected
let calls = 0

export async function serveBalance(req, res, url, body) {
  const request = expected
  assert(request && request.url === url, 'Unexpected metadata request')
  expected = undefined
  assert(req.method === 'GET' && !body)
  assert(req.headers.authorization === 'Bearer ' + request.credential, 'Credential did not match the selected service')
  assert(!req.headers.cookie && !req.headers['x-api-key'])
  ++calls
  if (request.hold) {
    request.hold.started.resolve()
    await request.hold.release.promise
  }
  res.writeHead(request.status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(request.data))
}

export async function exerciseBalances({ run, env, router, secret }) {
  const profile = path.join(env.CARTELINK_HOME, 'profile.dat')
  const hidden = secret('private-metadata')
  const probes = [
    { preset:'deepseek', base:'https://api.deepseek.com/v1', url:deepURL, credential:secret('deep'), provider:'DeepSeek',
      data:{is_available:true,balance_infos:[{total_balance:'110.0125',currency:'CNY'}],user:hidden}, amount:'110,0125 CNY' },
    { preset:'moonshot', base:'https://api.moonshot.ai/v1', url:kimiURL, credential:secret('moon'), provider:'Kimi',
      data:{code:0,data:{available_balance:5.25,voucher_balance:3.75,cash_balance:1.5},msg:hidden}, amount:'5,25 USD' }
  ]
  for (const probe of probes) {
    const reply = await run(['add-key', probe.provider, probe.base, 'test-model', probe.preset], { input:probe.credential })
    probe.id = reply.snapshot.accounts.at(-1).id
  }
  const routerProbe = { id:router.account, credential:router.access, provider:'OpenRouter', url:routerURL,
    data:{data:{label:hidden,limit_remaining:400,usage_daily:0.19,effective_budget:{scope:'workspace',remaining_usd:1.3}}},
    amount:'1,30 USD' }
  probes.push(routerProbe)
  const custom = (await run(['add-key','Custom URL','https://other.invalid/v1','test-model','deepseek'],
    { input:secret('custom') })).snapshot.accounts.at(-1)
  assert(!custom.balance_provider)
  const state = (await run(['state'])).snapshot
  const onDisk = await readFile(profile)
  assert(!state.running && !state.stopping)
  const before = calls
  for (const args of [[],[custom.id],[probes[0].id,'123456789'],[probes[0].id,'0','extra'],['missing']]) {
    const reply = await run(['balance',...args],{ok:false})
    assert(!reply.balance.amount && reply.snapshot.accounts.length === state.accounts.length)
  }
  assert.equal(calls, before)
  for (const probe of probes) {
    const row = state.accounts.find(a=>a.id===probe.id)
    assert.equal(row.balance_provider,probe.provider)
    expected = { ...probe, status:200 }
    const result = await run(['balance',probe.id,String(row.balance_revision)])
    assert(!expected)
    const b = result.balance
    assert(b.account_id===probe.id && b.revision===row.balance_revision && b.provider===probe.provider)
    assert(b.label && b.amount===probe.amount && b.checked>0 && b.checked<=Date.now()/1000+5)
    assert(!JSON.stringify(result.snapshot).includes(probe.amount) && !result.snapshot.running)
    assert.equal(result.snapshot.accounts.find(a=>a.id===probe.id).requests,row.requests)
  }
  for (const status of [200,401,403,429,500]) {
    expected = { ...routerProbe, status, data:{error:{message:hidden}} }
    const error = await run(['balance',router.account],{ok:false})
    assert(!expected && !error.balance.amount)
  }
  assert.deepEqual(await readFile(profile),onDisk,'Read-only balance command rewrote the profile')
  assert.equal(calls-before,8)

  // A slow response from an earlier revision cannot overwrite a refreshed key.
  const hold = { started:Promise.withResolvers(), release:Promise.withResolvers() }
  const deep = probes[0]
  expected = { ...deep, status:200, hold }
  const pending = run(['balance',deep.id],{ok:false})
  const early = pending.then(()=>{throw Error('Balance finished before the test service was released')})
  try {
    await Promise.race([early,hold.started.promise])
    await run(['edit-key',deep.id,deep.provider,deep.base,'test-model',deep.preset], { input:secret('changed-key') })
  } finally { hold.release.resolve() }
  const stale = await pending
  assert(!stale.balance.amount && !JSON.stringify(stale).includes(deep.amount))
  assert.equal(calls-before,9)
  return calls-before
}
