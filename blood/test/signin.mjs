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
async function cleaned() {
  await until(async()=>!(await readdir(root)).some(name=>name.startsWith('CarteLink-rpc-')))
  assert.deepEqual(await readFile(join(decoy,'auth.json')),original)
  assert.deepEqual(await readdir(decoy),['auth.json'])
  const bytes=await readFile(join(root,'profile.dat'))
  for(const text of ['fake-','unit-one','refresh_token','access_token'])assert.ok(!bytes.includes(text),'unencrypted token cache')
}
async function signIn(mode,name,replace=null) {
  await writeFile(config,mode)
  const result=await run('login',name,...(replace?[replace]:[]))
  assert.ok(result.ok,result.message)
  assert.ok(result.snapshot.signing_in)
  const state=await until(async()=>{
    const s=(await run('state')).snapshot
    return !s.signing_in && s
  })
  await cleaned()
  return state
}
try {
  const one=await signIn('one','Домашній')
  assert.ok(one.login_ok,one.login_note)
  assert.equal(one.accounts.length,1)
  const id=one.accounts[0].id
  assert.equal(one.accounts[0].kind,'codex')
  assert.equal(one.accounts[0].active,true)
  const two=await signIn('two','Другий')
  assert.ok(two.login_ok,two.login_note)
  assert.equal(two.accounts.length,2)
  assert.notEqual(two.accounts[1].id,id)
  for(const [mode,replace] of [['one',null],['three',id],['two',id],['corrupt',null],['error',null]]){
    const state=await signIn(mode,'Повторний',replace)
    assert.equal(state.login_ok,false)
    assert.equal(state.accounts.length,2)
    assert.equal(state.accounts[0].id,id)
  }
  const refreshed=await signIn('one','Домашній',id)
  assert.ok(refreshed.login_ok,refreshed.login_note)
  assert.equal(refreshed.accounts[0].id,id)
  assert.equal(refreshed.accounts.length,2)
  await writeFile(config,'models')
  assert.ok((await run('discover',id)).ok)
  const info=await until(async()=>{
    const s=(await run('state')).snapshot
    return !s.discovering&&s
  })
  assert.ok(info.discovery_ok,info.discovery_note)
  assert.ok(info.models.includes('model-a')&&info.models.includes('model-b')&&!info.models.includes('hidden'))
  assert.equal(info.models.filter(name=>name==='model-a').length,1)
  await cleaned()
  const second=info.accounts[1].id
  for(const mode of ['limits','no-limits']){
    await writeFile(config,mode)
    assert.ok((await run('limits',second)).ok)
    const snapshot=await until(async()=>{
      const s=(await run('state')).snapshot
      return !s.accounts[1].limits_busy && s
    })
    const a=snapshot.accounts[1]
    assert.equal(a.limits_ok,mode==='limits',a.limits_note)
    assert.ok(a.limits_primary.includes('43%')&&a.limits_secondary.includes('72%'))
    if(mode==='no-limits')assert.match(a.limits_note,/попереднього/)
    assert.equal(snapshot.accounts[0].limits_primary,'')
    assert.equal(snapshot.accounts[0].active,true)
    assert.equal(snapshot.running,false)
    await cleaned()
  }
  await writeFile(config,'hang')
  assert.ok((await run('login','Незавершений')).ok)
  await until(async()=>(await readdir(root)).includes('waiting.txt'))
  assert.equal((await run('login','Паралельний')).ok,false)
  const cancelled=await run('cancel-login')
  assert.ok(cancelled.ok)
  assert.equal(cancelled.snapshot.signing_in,false)
  await cleaned()
  const after=(await run('state')).snapshot
  assert.equal(after.accounts.length,2)
  assert.ok(!after.login_ok && !after.signing_in)
  console.log('PASS isolated sign-in • two accounts • renew • duplicates • workspace • invalid data • cancellation • model pagination • quota staleness • no ambient keys • cleanup')
}finally{
  await run('cancel-login').catch(()=>{})
  if(dirname(root)===target && basename(root).startsWith('signin-tests-')){
    await rm(root,{recursive:true,force:true,maxRetries:30,retryDelay:75})
  }
}
