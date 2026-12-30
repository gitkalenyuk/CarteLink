// No actual OAuth, system profile or external network. The Blood fixture
// only accepts a marked CODEX_HOME under a fresh signin-tests-* directory.
const {default: assert} = await import('node:assert/strict')
const {spawn} = await import('node:child_process')
const {once} = await import('node:events')
const {mkdtemp, mkdir, writeFile, readFile, readdir, stat, rm} = await import('node:fs/promises')
const {resolve, join, dirname, basename} = await import('node:path')
const {fileURLToPath} = await import('node:url')
const {setTimeout: delay} = await import('node:timers/promises')
const target = resolve(dirname(fileURLToPath(import.meta.url)),'../../target')
const exe = resolve(process.argv[2] || join(target,'blood/Release/CarteLink-CLI.exe'))
const fixture = resolve(process.argv[3] || join(target,'blood/qa/codex-test-fixture.exe'))
assert.equal(basename(fixture),'codex-test-fixture.exe')
await Promise.all([stat(exe),stat(fixture)])
const root = await mkdtemp(join(target,'signin-tests-'))
const clients = join(root,'Тестові програми ✨')
const config = join(root,'scenario.txt')
const decoy = join(clients,'.codex')
await mkdir(decoy,{recursive:true})
const original = Buffer.from('Keep this original client file.\r\n')
await writeFile(join(decoy,'auth.json'),original)
const env = {
  CARTELINK_HOME:root, CARTELINK_CLIENT_HOME:clients, CARTELINK_CODEX_EXE:fixture,
  USERPROFILE:clients,HOME:clients,LOCALAPPDATA:clients,APPDATA:clients,CODEX_HOME:decoy,
  OPENAI_API_KEY:'synthetic-must-not-pass', CODEX_API_KEY:'synthetic-must-not-pass',
  ANTHROPIC_API_KEY:'synthetic-must-not-pass'
}
for(const key of ['SYSTEMROOT','WINDIR','TEMP','TMP','PATH','PATHEXT','COMSPEC','SYSTEMDRIVE','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE']) {
  if(process.env[key])env[key]=process.env[key]
}
async function run(...args) {
  const child=spawn(exe,args,{env,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:10000})
  const parts=[],errs=[]
  child.stdout.on('data',data=>parts.push(data))
  child.stderr.on('data',data=>errs.push(data))
  const [exit]=await once(child,'close')
  const output=Buffer.concat(parts).toString('utf8')
  assert.ok(!/(fake-|synthetic-must-not-pass|unit-one|refresh_token|managed_auth|access_token)/.test(output+Buffer.concat(errs)),'test secret in output')
  const result=JSON.parse(output)
  assert.equal(exit,result.ok?0:1)
  return result
}
async function until(f) {
  const end=Date.now()+15000
  while(Date.now()<end) {
    const result=await f()
    if(result)return result
    await delay(80)
  }
  throw Error('local sign-in worker did not finish in time')
}

async function signIn(mode,name,replace=null) {
  await writeFile(config,mode)
  const result=await run('login',name,...(replace?[replace]:[]))
  assert.ok(result.ok,result.message)
  return until(async()=>{
    const s=(await run('state')).snapshot
    return !s.signing_in&&s
  })
}
const codexHome=id=>join(root,'Codex',id)
const readState=async()=>(await run('state')).snapshot
try {
  const one=await signIn('one','Домашній')
  assert.ok(one.login_ok,one.login_note)
  const id=one.codex_profile_id
  assert.match(id,/^[a-f0-9]{32}$/)
  assert.equal(one.codex_profiles.length,1)
  assert.equal(one.codex_profiles[0].name,'Домашній')
  assert.equal(one.codex_profiles[0].id,id)
  assert.ok(one.codex_profiles[0].enabled)
  assert.deepEqual(one.accounts,[])
  assert.equal(one.model,'')
  assert.equal(one.running,false)

  // A profile is a client of the official Codex session, never a gateway
  // account. Invalid approvals must never reach an interactive command.
  for(const args of [['choose',id],['grant-create',id],['scope',id,'shared'],['daily-limit',id,'3'],
      ['preview','codex',id],['discover',id],['codex-check',id,'relative-path'],
      ['codex-check',id,config],['codex-check',id,clients,'other'],['codex-check',id,clients,'','changed'],
      ['codex-model',id,'-c'],['codex-model',id,'model/name'],['codex-model',id,'bad model']]) {
    assert.equal((await run(...args)).ok,false,args[0])
  }
  assert.ok((await run('codex-check',id,clients)).ok)
  const approvedCli=one.subscription_apps.find(app=>app.kind==='codex').revision
  assert.ok(approvedCli)
  assert.ok((await run('codex-check',id,clients,'','Домашній',approvedCli)).ok)
  for(const stale of ['', 'changed-release', approvedCli + '1']) {
    assert.equal((await run('codex-check',id,clients,'','Домашній',stale)).ok,false)
  }
  const two=await signIn('two','Другий')
  assert.ok(two.login_ok,two.login_note)
  assert.equal(two.codex_profiles.length,2)
  const second=two.codex_profile_id
  assert.notEqual(id,second)
  assert.deepEqual(two.accounts,[])
  assert.equal((await run('codex-rename',id,'Особистий')).snapshot.codex_profiles[0].name,'Особистий')
  assert.equal((await run('codex-model',id,'user-selected')).snapshot.codex_profiles[0].model,'user-selected')
  const mismatch=await signIn('three','Невірний',id)
  assert.equal(mismatch.login_ok,false)
  assert.equal(mismatch.codex_profiles[0].enabled,false)
  assert.equal(mismatch.codex_profiles[0].name,'Особистий')
  assert.equal(mismatch.codex_profiles[1].enabled,true)
  const refreshed=await signIn('one','Особистий',id)
  assert.equal(refreshed.login_ok,true)
  assert.equal(refreshed.codex_profiles.length,2)
  assert.equal(refreshed.codex_profiles[0].model,'user-selected')
  assert.equal((await run('codex-check',id,clients,'user-selected','Особистий')).ok,true)
  assert.equal((await run('codex-model',id,'')).snapshot.codex_profiles[0].model,'')
  const bad=await signIn('corrupt','Хибні дані')
  assert.equal(bad.login_ok,false)
  assert.equal(bad.codex_profiles.length,2)

  await writeFile(config,'models')
  assert.ok((await run('codex-models',id)).ok)
  const info=await until(async()=>{
    const s=await readState()
    return !s.codex_profiles[0].discovering && s
  })
  assert.ok(info.codex_profiles[0].discovery_ok,info.codex_profiles[0].discovery_note)
  assert.deepEqual(info.codex_profiles[0].models,['model-a','model-b'])
  assert.deepEqual(info.models,[])
  assert.deepEqual(info.codex_profiles[1].models,[])
  for(const mode of ['limits','no-limits']) {
    await writeFile(config,mode)
    assert.ok((await run('limits',second)).ok)
    const snapshot=await until(async()=>{
      const s=await readState()
      return !s.codex_profiles[1].limits_busy&&s
    })
    const a=snapshot.codex_profiles[1]
    assert.equal(a.limits_ok,mode==='limits',a.limits_note)
    assert.ok(a.limits_primary.includes('43%')&&a.limits_secondary.includes('72%'))
    if(mode==='no-limits')assert.match(a.limits_note,/попереднього/)
    assert.equal(snapshot.codex_profiles[0].limits_primary,'')
    assert.equal(snapshot.running,false)
  }
  await writeFile(config,'hang')
  assert.ok((await run('login','Незавершений')).ok)
  await until(async()=>(await readdir(root)).includes('waiting.txt'))
  const pendingId=await readFile(join(root,'waiting.txt'),'utf8')
  assert.equal((await run('login','Паралельний')).ok,false)
  const cancelled=await run('cancel-login')
  assert.ok(cancelled.ok)
  assert.equal(cancelled.snapshot.signing_in,false)
  await until(async()=>(await readdir(codexHome(pendingId))).includes('logout-done'))
  const after=await readState()
  assert.equal(after.codex_profiles.length,2)
  assert.ok(!after.login_ok && !after.signing_in)

  // Simulated provider logout failure must not discard the selected entry.
  await writeFile(config,'logout-denied')
  assert.equal((await run('codex-logout',id)).ok,false)
  assert.equal((await readState()).codex_profiles.length,2)
  await writeFile(config,'expired')
  assert.equal((await run('codex-check',id,clients)).ok,false)
  assert.ok((await run('codex-models',id)).ok)
  await until(async()=>!(await readState()).codex_profiles[0].enabled)
  await writeFile(config,'ok')
  await writeFile(join(codexHome(id),'history-sample'),'retain me')
  assert.equal((await run('codex-logout',id)).ok,true)
  assert.equal(await readFile(join(codexHome(id),'history-sample'),'utf8'),'retain me')
  assert.equal(await readFile(join(codexHome(id),'test-state.txt'),'utf8'),'')
  assert.equal((await run('codex-check',second,clients)).ok,true)
  assert.deepEqual((await readState()).codex_profiles.map(a=>a.id),[second])
  // Hold a real subprocess in the middle of logout. A second CarteLink
  // instance must not start a sign-in or repopulate stale profile metadata.
  await writeFile(config,'logout-pending')
  const logout=run('codex-logout',second)
  try {
    await until(async()=>stat(join(codexHome(second),'logging-out')).catch(()=>false))
    for (const args of [['login','Повторний',second],['codex-models',second],['limits',second]]) {
      const rejected=await run(...args)
      assert.equal(rejected.ok,false,args[0])
      assert.equal(rejected.snapshot.signing_in,false)
    }
  } finally { await writeFile(config,'ok') }
  assert.equal((await logout).ok,true)
  assert.deepEqual((await readState()).codex_profiles,[])
  for (const leaf of await readdir(join(root,'Codex'))) {
    assert.match(leaf,/^[a-f0-9]{32}$/)
    assert.ok(!(await readdir(codexHome(leaf))).includes('auth.json'))
  }
  assert.deepEqual(await readFile(join(decoy,'auth.json')),original)
  const protectedBytes=await readFile(join(root,'profile.dat'))
  assert.ok(!protectedBytes.includes('unit-one')&&!protectedBytes.includes('synthetic-must-not-pass'))
  console.log('PASS isolated Codex profiles • separate homes • no API grants • preflight • stale selection • re-login • invalid identity • cancellation • models • limits • no ambient keys • logout • retained history')
} finally {
  await run('cancel-login').catch(()=>{})
  if(dirname(root)===target && /^signin-tests-[a-zA-Z0-9]{6}$/.test(basename(root))) {
    await rm(root,{recursive:true,force:true,maxRetries:30,retryDelay:75})
  }
}
