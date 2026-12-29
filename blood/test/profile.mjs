
const {default: assert} = await import('node:assert/strict')
const {spawn} = await import('node:child_process')
const {once} = await import('node:events')
const {createServer} = await import('node:http')
const {randomUUID} = await import('node:crypto')
const {mkdtemp,mkdir,readFile,readdir,writeFile,rm,stat} = await import('node:fs/promises')
const {resolve,join,dirname,relative,isAbsolute} = await import('node:path')
const {fileURLToPath} = await import('node:url')
const {setTimeout:delay} = await import('node:timers/promises')

// Synthetic, isolated profiles only. No user credentials or external network.
const project = resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const target = join(project,'target')
const exe = resolve(process.argv[2]||join(target,'blood','Release','CarteLink-CLI.exe'))
await stat(exe)
// Optionally open a profile written by an earlier *local* Windows build.
const previous = process.argv[3] ? resolve(process.argv[3]) : exe
await stat(previous)
// Keep UTC rollover deterministic. The Blood unit suite exercises midnight.
const dayLeft = 86_400_000 - (Date.now() % 86_400_000)
if (dayLeft < 30_000) await delay(dayLeft + 100)
const dir = await mkdtemp(join(target,'profile-tests-'))
const user = join(dir,'Окремий клієнт 👋')
const root = join(dir,'Власний профіль')
const decoy = join(dir,'Ніколи не чіпати')
await Promise.all([mkdir(user),mkdir(decoy)])
const useFile = join(user,'.codex','config.toml')
const env = {}
for (const key of ['SYSTEMROOT','WINDIR','TEMP','TMP','PATH','PATHEXT','COMSPEC','SYSTEMDRIVE','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE']) {
  if (process.env[key]) env[key] = process.env[key]
}
Object.assign(env,{
  USERPROFILE:decoy,LOCALAPPDATA:decoy,APPDATA:decoy,HOME:decoy,
  CARTELINK_HOME:root,CARTELINK_CLIENT_HOME:user,
  CODEX_HOME:join(user,'.codex'),OPENCODE_CONFIG:join(user,'.config','opencode','opencode.json'),
  CARTELINK_CODEX_EXE:join(dir,'intentionally-not-installed.exe')
})
const keys = Array.from({length:5},()=>`fake-${randomUUID()}`)
const clientBytes = Buffer.from('model = "original"\r\n# Цей коментар треба зберегти.\r\n')
const seen = [], leaks = [], discovered = []
let onSlow, releaseSlow, emptyModelReply=false
const signalSlow=new Promise(resolve=>{ onSlow=resolve })
const resumeSlow=new Promise(resolve=>{ releaseSlow=resolve })
const server = createServer(async(req,res)=>{
  let data=''
  for await (const chunk of req) data+=chunk
  const i=keys.indexOf((req.headers.authorization||'').slice('Bearer '.length))
  if(req.method==='GET'){
    discovered.push({i,path:req.url})
    if(i<0){res.writeHead(401).end();return}
    if(req.url!=='/v1/models'){res.writeHead(404).end();return}
    res.writeHead(200,{'Content-Type':'application/json'})
    res.end(JSON.stringify({object:'list',data:['alpha','beta','beta',keys[i],'model-'+keys[i]].map(id=>({id,object:'model'}))}))
    return
  }
  const id='id_'+seen.length
  const body=JSON.parse(data)
  seen.push({i,model:body.model,path:req.url})
  if(i<0){res.writeHead(401).end();return}
  if(body.input==='limit') {
    res.writeHead(429,{'Retry-After':'60','Content-Type':'application/json'}).end('{"error":{"message":"limit"}}')
    return
  }
  if(body.input==='clear-while-in-flight') { onSlow(); await resumeSlow }
  if(body.input==='refuse') {
    res.writeHead(400,{'Content-Type':'application/json'})
    res.end(JSON.stringify({error:{message:'do-not-leak-'+keys[i]}}))
    return
  }
  if(emptyModelReply){
    res.writeHead(200,{'Content-Type':'application/json'})
    res.end(JSON.stringify({object:'response',id,status:'completed',model:body.model,output:[]}))
    return
  }
  const msg={id:'msg_'+id,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'OK',annotations:[]}]}
  res.writeHead(200,{'Content-Type':'application/json'})
  res.end(JSON.stringify({object:'response',id,status:'completed',model:body.model,output:[msg],usage:{input_tokens:3,output_tokens:1,total_tokens:4}}))
})
async function port(s){
  s.listen(0,'127.0.0.1')
  await once(s,'listening')
  return s.address().port
}
async function close(s){
  if(!s.listening)return
  s.closeAllConnections()
  await new Promise(resolve=>s.close(resolve))
}
async function run(args,{input='',ok=true,other={},program=exe}={}){
  const child=spawn(program,args,{cwd:dir,env:{...env,...other},windowsHide:true,stdio:'pipe',timeout:16000})
  const out=[],err=[]
  child.stdout.on('data',chunk=>out.push(chunk))
  child.stderr.on('data',chunk=>err.push(chunk))
  child.stdin.on('error',()=>{})
  child.stdin.end(input)
  const [code]=await once(child,'close')
  const stdout=Buffer.concat(out).toString('utf8')
  const stderr=Buffer.concat(err).toString('utf8')
  for(const key of keys)assert.ok(!stdout.includes(key)&&!stderr.includes(key),'private key reached output')
  assert.ok(stdout.trim().startsWith('{'),`${args[0]} returned no JSON, exit ${code}`)
  const result=JSON.parse(stdout)
  if (ok!==null){
    assert.equal(result.ok,ok,`${args[0]}: ${result.message}`)
    assert.equal(code,ok?0:1,`${args[0]} returned ${code}`)
  }
  return result
}
async function waitFor(test,seconds=12) {
  const end=Date.now()+seconds*1000
  while(Date.now()<end) {
    const state=(await run(['state'])).snapshot
    if(test(state))return state
    await delay(120)
  }
  throw Error('Timed out waiting for isolated worker')
}
const busy=createServer((req,res)=>{leaks.push(req.url);res.writeHead(403).end()})
try {
  const upstreamPort=await port(server)
  const localPort=await port(busy)
  const base=`http://127.0.0.1:${upstreamPort}/v1`
  const profile=join(root,'profile.dat')
  await mkdir(env.CODEX_HOME,{recursive:true})
  await writeFile(useFile,clientBytes)
  const initial=(await run(['state'])).snapshot
  assert.equal(initial.accounts.length,0)
  assert.equal(initial.running,false)
  assert.ok(initial.clients.every(c=>c.path.startsWith(user)))
  assert.equal(initial.policy,'drain')
  await run(['login','Example'],{ok:false})
  const clientId='11111111-2222-3333-4444-555555555555'
  const tenantId='11111111-2222-3333-4444-666666666666'
  // Malformed fields must fail before starting any browser or saving a login.
  for(const [tenant,resource,deployment,field] of [
    ['common','my-team','prod','tenant'],
    [tenantId,'my-team.invalid','prod','ресурсу'],
    [tenantId,'my-team','bad/deployment','розгортання']
  ]){
    const denied=await run(['identity','azure-entra','Office',clientId,tenant,resource,deployment],{ok:false})
    assert.ok(denied.message.includes(field),denied.message)
    assert.equal((await run(['state'])).snapshot.signing_in,false)
  }
  await run(['port','1023'],{ok:false})
  await run(['port',String(localPort)])
  await run(['add-key','Неприпустимо',`http://localhost:${localPort}/v1`,'alpha'],{ok:false,input:keys[0]})
  await run(['add-key','Не TLS','http://example.test/v1','alpha'],{ok:false,input:keys[0]})
  await run(['add-key','Заголовок',base,'alpha'],{ok:false,input:'a\r\nX-Injected: yes'})
  const previousView=(await run(['add-key','Робочий 👋',base,'alpha','custom'],{input:keys[0],program:previous})).snapshot
  const alice=previousView.accounts[0]
  assert.equal(alice.name,'Робочий 👋')
  assert.equal(alice.active,true)
  await run(['add-key','Duplicate',base,'alpha'],{ok:false,input:keys[0]})
  await run(['edit-key',alice.id,'Wrong','https://other.invalid/v1','alpha'],{ok:false})
  await run(['edit-key',alice.id,'Особистий',base,'alpha'])
  await Promise.all([1,2,3].map(i=>run(['add-key',`Work ${i}`,base,'alpha','custom'],{input:keys[i]})))
  const accounts=(await run(['state'])).snapshot.accounts
  assert.equal(accounts.length,4)
  assert.equal(new Set(accounts.map(a=>a.id)).size,4)
  const sealed=await readFile(profile)
  for(const key of keys)assert.equal(sealed.includes(key),false,'profile contains clear text')
  assert.equal(sealed.includes('Особистий'),false)
  const b=accounts[1]
  assert.deepEqual(discovered,[],'opening a profile must not contact a provider')
  // An explicit catalog request may use a typed API key, or an account's own
  // saved credential at precisely the previously approved endpoint.
  await run(['draft-models',base,'custom','wrong','extra'],{ok:false,input:keys[1]})
  await run(['draft-models','http://example.test/v1','custom'],{ok:false,input:keys[1]})
  await run(['draft-models',base+'/another','custom',alice.id],{ok:false})
  await run(['draft-models',base,'custom','missing'],{ok:false})
  assert.deepEqual(discovered,[])
  // daily_reset is a countdown to the next UTC day, not persisted state.
  const comparable=items=>items.map(({daily_reset,...account})=>account)
  const options=await run(['draft-models',base,'custom'],{input:keys[2]})
  assert.deepEqual(options.model_options,['alpha','beta'])
  assert.deepEqual(comparable(options.snapshot.accounts),comparable(accounts))
  const reusable=await run(['draft-models',base+'/','custom',alice.id])
  assert.deepEqual(reusable.model_options,['alpha','beta'])
  assert.deepEqual(comparable(reusable.snapshot.accounts),comparable(accounts))
  await run(['draft-models',base,'custom'],{ok:false,input:'invalid-example'})
  assert.deepEqual(discovered.splice(0),[2,0,-1].map(i=>({i,path:'/v1/models'})))
  assert.deepEqual(await readFile(profile),sealed,'draft listing rewrote the vault')
  await run(['discover',b.id],{ok:false})
  await run(['discover',alice.id])
  const discovery=await waitFor(s=>!s.discovering)
  assert.ok(discovery.discovery_ok,discovery.discovery_note)
  assert.deepEqual(discovery.models,['alpha','beta'])
  assert.deepEqual(discovered,[{i:0,path:'/v1/models'}])
  assert.deepEqual((await run(['state'])).snapshot.models,['alpha','beta'])
  await run(['move',b.id,'up'])
  await run(['choose',b.id])
  assert.equal((await run(['state'])).snapshot.discovery_ok,false,'discovery belongs to the selected account')
  await run(['model','beta',alice.id],{ok:false})
  await run(['model','beta',b.id])
  await run(['theme','dark'])
  assert.equal((await run(['state'])).snapshot.dark,true)
  await run(['toggle',b.id])
  await run(['choose',alice.id])
  await run(['policy','manual'])
  await run(['connect','codex','invalid'],{ok:false})
  assert.equal((await run(['state'])).snapshot.running,false)
  await run(['start'],{ok:false})
  assert.deepEqual(leaks,[],'local credentials or probes sent to another listener')
  assert.deepEqual(await readFile(useFile),clientBytes)
  await close(busy)
  const cold = (await run(['resume'])).snapshot
  assert(!cold.running && !cold.starting && !cold.start_on_open)
  await run(['start-on-open','yes'],{ok:false})
  await run(['resume','unexpected'],{ok:false})
  const armed = (await run(['start-on-open','on'])).snapshot
  assert(armed.start_on_open && !armed.running && !armed.starting)
  // Two launchers can open concurrently. Only the first starts a listener.
  await Promise.all([run(['resume']),run(['resume'])])
  const reopened = await waitFor(s=>s.running)
  assert(reopened.start_on_open)
  await run(['verify'])
  assert.deepEqual(await readFile(useFile),clientBytes)
  await run(['stop'])
  await waitFor(s=>!s.stopping&&!s.running)
  assert((await run(['state'])).snapshot.start_on_open)
  await run(['start-on-open','off'])
  const off = (await run(['resume'])).snapshot
  assert(!off.starting && !off.running && !off.start_on_open)
  assert.equal(seen.length,0,'opening the app must never incur provider traffic')
  await run(['start'])
  await run(['port','19876'],{ok:false})
  await run(['verify'])
  assert.equal(seen.length,0,'verify must not incur provider traffic')
  const preview=await run(['preview','codex'])
  const drift=Buffer.concat([clientBytes,Buffer.from('# externally edited\r\n')])
  await writeFile(useFile,drift)
  await run(['connect','codex',preview.revision],{ok:false})
  assert.deepEqual(await readFile(useFile),drift)
  const finalPreview=await run(['preview','codex'])
  await run(['connect','codex',finalPreview.revision])
  const config=await readFile(useFile,'utf8')
  for(const key of keys) assert.ok(!config.includes(key),'provider key leaked to client')
  const access=config.match(/experimental_bearer_token\s*=\s*"(cl-[0-9a-f]{64})"/)?.[1]
  assert.ok(access)
  assert.equal(seen.length,0,'client attach must only use local health probes')
  await run(['test','codex'])
  const checked=await waitFor(s=>!s.testing)
  assert.ok(checked.test_ok,checked.test_note)
  assert.deepEqual(seen,[{i:0,model:'alpha',path:'/v1/responses'}])
  const request=async(input,key=access,model='cartelink-main')=>{
    const resp=await fetch(`http://127.0.0.1:${localPort}/v1/responses`,{
      method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
      body:JSON.stringify({input,model,stream:false}),signal:AbortSignal.timeout(5000)
    })
    const text=await resp.text()
    assert.ok(!keys.some(k=>text.includes(k)),'credential present in gateway response')
    return resp.status
  }
  assert.equal(checked.recording,false)
  assert.deepEqual(checked.recent,[])
  const recording=(await run(['activity','on'])).snapshot
  assert.ok(recording.recording && recording.recent.length===0)
  assert.deepEqual(recording.upcoming,[alice.id,alice.id,alice.id,alice.id])
  assert.equal(recording.fallback,'')
  assert.equal(await request('refuse'),400)
  assert.equal(seen.length,2,'400 should not be replayed')
  await run(['edit-key',alice.id,'New key',base,'alpha','custom'],{input:keys[4]})
  assert.equal((await run(['state'])).snapshot.discovery_ok,false,'edited credentials invalidate previous discovery')
  assert.equal(discovered.length,1,'model discovery must be user initiated')
  assert.equal(await request('next'),200)
  assert.equal(seen.at(-1).i,4,'current key was not picked up without restart')
  const history=await waitFor(s=>s.recent.length===2)
  assert.deepEqual(history.recent.map(r=>r.status),[400,200])
  for (const row of history.recent){
    assert.deepEqual(Object.keys(row).sort(),['account','completed','elapsed_ms','pinned','pool_id','status'])
    assert.equal(row.pool_id, '')
    assert.equal(row.account,alice.id)
    assert.equal(row.pinned,false)
    assert(row.completed>0 && row.elapsed_ms>=0)
  }

  // Model tests, failed upstream calls and a key change all belong to the
  // same account. Enabling a guard late must not buy another day's allowance.
  const currentUser = async() => (await run(['state'])).snapshot.accounts.find(a=>a.id===alice.id)
  const before=await currentUser()
  assert.equal(before.daily_limit,0)
  assert.equal(before.daily_used,3)
  assert.equal(before.requests,3)
  assert.equal(before.failures,1)
  await run(['daily-limit',alice.id,'-2'],{ok:false})
  await run(['daily-limit',alice.id,'1000001'],{ok:false})
  const capped=(await run(['daily-limit',alice.id,'6'])).snapshot
  assert.deepEqual(capped.upcoming,[alice.id,alice.id,alice.id])
  const startCount=seen.length
  const responses=await Promise.all(Array.from({length:8},(_,i)=>request(`parallel-${i}`)))
  assert.deepEqual(responses.sort(),[200,200,200,429,429,429,429,429])
  assert.equal(seen.length,startCount+3,'daily cap must be checked inside the reservation lock')
  const events=await waitFor(s=>s.recent.length===5)
  assert.deepEqual(events.upcoming,[])
  assert(events.queue_wait>0 && events.queue_wait<=86400)
  const spent=await currentUser()
  assert.equal(spent.daily_used,6)
  assert.equal(spent.daily_blocked,true)
  assert.equal(spent.cooldown,spent.daily_reset)
  assert.ok(spent.daily_reset>=1&&spent.daily_reset<=86400)
  assert.equal(spent.failures,1)
  await run(['choose',alice.id],{ok:false})
  const block=await fetch(`http://127.0.0.1:${localPort}/v1/responses`,{
    method:'POST',headers:{Authorization:`Bearer ${access}`,'Content-Type':'application/json'},
    body:JSON.stringify({input:'not-forwarded',model:'cartelink-main'}),signal:AbortSignal.timeout(5000)
  })
  assert.equal(block.status,429)
  assert.ok(Math.abs(Number(block.headers.get('Retry-After'))-spent.daily_reset)<=5)
  await block.arrayBuffer()
  assert.equal(seen.length,startCount+3)
  await run(['daily-limit',alice.id,'0'])
  assert.equal((await currentUser()).daily_used,6)
  assert.equal((await currentUser()).daily_blocked,false)
  await run(['choose',alice.id])

  // Switch a real client configuration from the queue to a pinned account.
  // Observe only the key this test explicitly issued to a synthetic client.
  await run(['toggle',b.id])
  await run(['preview','codex',b.id],{ok:false})
  await run(['preview','codex',''],{ok:false})
  await run(['preview','codex','unknown'],{ok:false})
  const created=await run(['grant-create',b.id])
  assert.equal(created.snapshot.accounts.find(a=>a.id===b.id).grant,true)
  assert.ok(!JSON.stringify(created).includes('cl-api-'))
  await run(['grant-create',b.id],{ok:false})
  const codex=x=>x.clients.find(c=>c.id==='codex')
  const item=x=>x.accounts.find(a=>a.id===b.id)
  const outdatedPin=await run(['preview','codex',b.id])
  assert.ok(outdatedPin.detail.includes(b.name))
  await run(['model-for',b.id,'other'])
  await run(['connect','codex',outdatedPin.revision,b.id],{ok:false})
  await run(['model-for',b.id,'beta'])
  assert.equal(await readFile(useFile,'utf8'),config)
  const review=await run(['preview','codex',b.id])
  const shared=await run(['preview','codex'])
  assert.notEqual(review.revision,shared.revision)
  await run(['connect','codex',review.revision],{ok:false})
  await run(['connect','codex',shared.revision,b.id],{ok:false})
  await run(['connect','codex',review.revision,alice.id],{ok:false})
  assert.equal(await readFile(useFile,'utf8'),config)
  await run(['scope',b.id,'unknown'],{ok:false})
  const restricted=(await run(['scope',b.id,'private'])).snapshot
  assert.ok(item(restricted).private_only)
  await run(['choose',b.id],{ok:false})
  const priorRequests=seen.length
  const attached=(await run(['connect','codex',review.revision,b.id])).snapshot
  assert.ok(codex(attached).connected&&!codex(attached).stale_route)
  assert.equal(codex(attached).account_id,b.id)
  assert.equal(attached.accounts.find(a=>a.active).id,alice.id)
  assert.equal(attached.test_ok,false)
  assert.equal(seen.length,priorRequests,'preview or connection contacted provider')
  const pinned=await readFile(useFile,'utf8')
  const scoped=pinned.match(/experimental_bearer_token\s*=\s*"(cl-api-[0-9a-f]{64})"/)?.[1]
  assert.ok(scoped&&!pinned.includes(access))
  assert.ok(!JSON.stringify(attached).includes(scoped))
  for (const key of keys)assert(!pinned.includes(key))
  await run(['discover-for',b.id])
  const found=await waitFor(s=>!item(s).discovering)
  assert(item(found).discovery_ok)
  assert.deepEqual(item(found).models,['alpha','beta'])
  assert.equal(found.accounts.find(a=>a.active).id,alice.id)
  assert.equal(found.discovery_ok,false)
  assert.equal(discovered.length,2)
  assert([1,2,3].includes(discovered.at(-1).i))
  await run(['test','codex'])
  const tested=await waitFor(s=>!s.testing)
  assert(tested.test_ok,tested.test_note)
  assert.equal(tested.test_client,'codex')
  assert.equal(seen.at(-1).model,'beta')
  assert.equal(seen.at(-1).i,discovered.at(-1).i)

  assert.equal(item(tested).daily_used,1,'connect and model discovery must not reserve inference attempts')
  await run(['daily-limit',b.id,'1'])
  const hitsBeforePause=seen.length
  assert.equal(await request('pin-spent',scoped),429)
  await run(['test','codex'],{ok:false})
  await run(['preview','codex',b.id],{ok:false})
  assert.equal(seen.length,hitsBeforePause,'private daily limit must not fall through to shared accounts')
  await run(['daily-limit',b.id,'0'])
  const disabled=(await run(['toggle',b.id])).snapshot
  assert.equal(codex(disabled).account_id,b.id)
  assert(!codex(disabled).connected&&!codex(disabled).stale_route)
  assert.equal(await request('disabled-pin',scoped),401)
  await run(['test','codex'],{ok:false})
  await run(['preview','codex',b.id],{ok:false})
  await run(['toggle',b.id])
  assert.match(scoped,/^cl-api-[0-9a-f]{64}$/)
  assert.ok(!config.includes(scoped))
  const list=async(key)=>fetch(`http://127.0.0.1:${localPort}/v1/models`,{
    headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(5000)
  })
  const limited=await list(scoped)
  assert.equal(limited.status,200)
  const sharedModels=await list(access)
  assert.equal(sharedModels.status,200)
  assert(!(await sharedModels.json()).data.some(m=>m.id==='beta'))
  const prev=seen.length
  assert.ok(await request('must not send',access,'beta')>=400)
  assert.equal(seen.length,prev)
  for(const a of accounts.filter(x=>x.id!==b.id))await run(['scope',a.id,'private'])
  const onlyPinned=(await run(['state'])).snapshot
  assert(onlyPinned.accounts.every(a=>a.private_only&&!a.active))
  await run(['test'],{ok:false})
  await run(['test','codex'])
  assert((await waitFor(s=>!s.testing)).test_ok)
  assert.equal(seen.at(-1).i,discovered.at(-1).i)
  emptyModelReply=true
  const attempts=seen.length
  await run(['test','codex'])
  const emptyTest=await waitFor(s=>!s.testing)
  assert.equal(emptyTest.test_ok,false,'a completed envelope without assistant output is not proof of an answer')
  assert.ok(emptyTest.test_note&&!emptyTest.test_note.includes('Модель відповіла'))
  assert.equal(seen.length,attempts+1)
  emptyModelReply=false
  const second=await run(['preview','codex',b.id])
  await run(['connect','codex',second.revision,b.id])
  const emptyQueue=await run(['preview','codex'])
  await run(['connect','codex',emptyQueue.revision],{ok:false})
  assert.equal(await readFile(useFile,'utf8'),pinned)
  await run(['scope',alice.id,'shared'])
  await run(['choose',alice.id])
  const names=(await limited.json()).data.map(model=>model.id)
  assert.ok(names.includes('beta')&&!names.includes('alpha'))
  assert.ok(names.includes('cartelink-main'))
  const n=seen.length
  assert.ok(await request('other',scoped,'alpha')>=400)
  assert.equal(seen.length,n,'pinned model must not fall through')
  assert.equal(await request('pinned',scoped),200)
  assert.equal(seen.at(-1).model,'beta')
  assert.ok([1,2,3].includes(seen.at(-1).i))
  assert.equal((await run(['state'])).snapshot.accounts.find(a=>a.active).id,alice.id)
  await run(['policy','drain'])
  assert.ok(await request('limit',scoped)>=400)
  assert.equal(seen.length,n+2,'scoped client cannot switch accounts after 429')
  assert.equal(seen.at(-1).i,seen.at(-2).i)
  const paused=await waitFor(s=>s.recent.at(-1)?.status===429)
  assert.ok(paused.recent.at(-1).pinned && paused.recent.at(-1).account===b.id)
  await run(['policy','manual'])
  await run(['add-key','Invalid',base,'alpha','custom'],{input:scoped,ok:false})
  const revoked=(await run(['grant-revoke',b.id])).snapshot
  assert.ok(codex(revoked).stale_route&&!codex(revoked).connected&&!codex(revoked).account_id)
  assert.equal(await readFile(useFile,'utf8'),pinned)
  assert.ok(item(revoked).private_only)
  await run(['test','codex'],{ok:false})
  assert.equal((await list(scoped)).status,401)
  assert.equal(await request('removed',scoped),401)
  assert.equal((await run(['state'])).snapshot.accounts.find(a=>a.id===b.id).grant,false)
  await run(['grant-create',b.id])
  assert.equal((await list(scoped)).status,401,'new grant must not resurrect old credentials')
  await run(['grant-revoke',b.id])
  const restoreShared=await run(['preview','codex'])
  const switched=(await run(['connect','codex',restoreShared.revision])).snapshot
  assert(codex(switched).connected&&!codex(switched).account_id&&!codex(switched).stale_route)
  assert.equal(await readFile(useFile,'utf8'),config)
  assert.equal(await request('control'),200)
  assert.equal(seen.at(-1).i,4,'shared key should remain usable')
  const late=request('clear-while-in-flight')
  try {
    assert.equal(await Promise.race([signalSlow.then(()=>true),delay(3000).then(()=>false)]),true)
    const cleared=(await run(['activity','clear'])).snapshot
    assert(cleared.recording && cleared.recent.length===0)
  } finally { releaseSlow() }
  assert.equal(await late,200)
  await delay(110)
  assert.deepEqual((await run(['state'])).snapshot.recent,[],'late request repopulated cleared history')
  assert.equal(await request('fresh-event'),200)
  const firstEvent=await waitFor(s=>s.recent.length===1)
  assert.equal(firstEvent.recent[0].account,alice.id)
  const logOff=(await run(['activity','off'])).snapshot
  assert(!logOff.recording && logOff.recent.length===0)
  await run(['rotate-key','confirm'],{ok:false})
  const outdated=await run(['preview','codex'])
  await run(['stop'])
  await waitFor(s=>!s.stopping&&!s.running)
  await run(['rotate-key'],{ok:false})
  await run(['rotate-key','maybe'],{ok:false})
  await run(['grant-create',b.id])
  const rotated=(await run(['rotate-key','confirm'])).snapshot
  assert.ok(rotated.accounts.find(a=>a.id===b.id).grant,'separate grant lost during rotation')
  assert.equal(rotated.accounts.length,4)
  const client=rotated.clients.find(c=>c.id==='codex')
  assert.ok(client.backup&&!client.connected&&client.stale_route)
  assert.equal(await readFile(useFile,'utf8'),config,'rotation rewrote client before confirmation')
  await run(['connect','codex',outdated.revision],{ok:false})
  const renewed=await run(['preview','codex'])
  await run(['connect','codex',renewed.revision])
  const latest=(await readFile(useFile,'utf8')).match(/experimental_bearer_token\s*=\s*"(cl-[0-9a-f]{64})"/)?.[1]
  assert.ok(latest&&latest!==access)
  assert.equal((await list(access)).status,401)
  assert.equal((await list(latest)).status,200)
  await run(['undo','codex'])
  assert.deepEqual(await readFile(useFile),drift)
  await run(['stop'])
  await delay(450)
  await run(['delete',alice.id])
  const restored=(await run(['state'])).snapshot
  assert.equal(restored.accounts.length,3)
  assert.equal(restored.accounts.filter(a=>a.active).length,0,'manual mode must not silently switch')
  const rejoin=restored.accounts.find(a=>a.id!==b.id).id
  assert.ok(restored.accounts.every(a=>a.private_only))
  await run(['choose',rejoin],{ok:false})
  await run(['scope',rejoin,'shared'])
  await run(['choose',rejoin])
  const prior=(await run(['state'])).snapshot
  const upgraded=await run(['pool-new','Окремі проєкти 👋','drain',rejoin])
  const pool=upgraded.snapshot.pools[0]
  assert.equal(upgraded.revision,pool.id)
  assert.deepEqual(upgraded.snapshot.accounts.map(a=>[a.id,a.requests]),prior.accounts.map(a=>[a.id,a.requests]))
  const protectedQueue=await readFile(profile)
  for(const field of [pool.name,pool.id,pool.revision,...keys])assert(!protectedQueue.includes(field))
  if (!Object.hasOwn(previousView,'pools')) {
    await run(['state'],{program:previous,ok:false})
    await run(['theme','dark'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),protectedQueue,'an older release modified the newer format')
  }
  assert.deepEqual((await run(['state'])).snapshot.pools[0].members,[rejoin])
  await run(['pool-remove',pool.id,pool.revision])
  assert.equal((await run(['state'])).snapshot.pools.length,0)
  if (!Object.hasOwn(previousView,'pools')) {
    const empty=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),empty,'an older release opened the upgraded profile')
    console.log('PASS profile schema 1 → 2 • counters preserved • older build cannot rewrite named queues')
  }
  // A v2 reader must never mistake a v3 queue-only account for shared.
  const beforeScopes = (await run(['state'])).snapshot
  const createdScopePool = (await run(['pool-new','Team','drain',rejoin])).snapshot.pools[0]
  assert.equal(beforeScopes.new_scope,'shared')
  const s3=(await run(['scope',rejoin,'pools'])).snapshot
  const updatedScope = s3.accounts.find(a=>a.id===rejoin)
  assert.ok(updatedScope.pools_only && !updatedScope.private_only && !updatedScope.active)
  assert.equal(s3.pools[0].revision,createdScopePool.revision)
  assert.deepEqual(s3.pools[0].members,[rejoin])
  assert.deepEqual(s3.accounts.map(a=>[a.id,a.requests,a.grant]),beforeScopes.accounts.map(a=>[a.id,a.requests,a.grant]))
  const priorScopes=!Object.hasOwn(previousView,'new_scope')
  if(priorScopes) {
    const restricted=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    await run(['theme','dark'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),restricted,'old app rewrote a restricted identity')
  }
  await run(['pool-remove',createdScopePool.id,createdScopePool.revision])
  assert.equal((await run(['state'])).snapshot.accounts.find(a=>a.id===rejoin).pools_only,true)
  await run(['scope',rejoin,'shared',updatedScope.scope_revision],{ok:false})
  await run(['scope',rejoin,'shared'])
  await run(['default-scope','private','shared'])
  await run(['default-scope','shared','private'])
  assert.equal((await run(['state'])).snapshot.new_scope,'shared')
  if(priorScopes) {
    const reverted=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),reverted,'profile format silently downgraded')
    console.log('PASS profile schema 2 → 3 • earlier reader refuses restricted accounts even after later edits')
  }
  const olderBilling=!Object.hasOwn(previousView.accounts[0],'billing_supported')
  const allowSwitch=(await run(['billing-fallback',rejoin,'on'])).snapshot
  assert.ok(allowSwitch.accounts.find(a=>a.id===rejoin).billing_enabled)
  if(olderBilling) {
    const protectedRule=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    await run(['theme','light'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),protectedRule,'old app rewrote an approved billing decision')
  }
  await run(['billing-fallback',rejoin,'off'])
  await run(['scope',rejoin,'pools'])
  await run(['default-scope','private'])
  const locked=(await run(['state'])).snapshot
  assert.equal(locked.new_scope,'private')
  assert.equal(locked.accounts.find(a=>a.id===rejoin).billing_enabled,false)
  if(olderBilling) {
    const off=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),off)
    console.log('PASS profile schema 3 → 4 • previous executable leaves the payment preference untouched')
  }
  const olderWeights=!Object.hasOwn(previousView.accounts[0],'weight')
  const unequal=(await run(['weight',rejoin,'7'])).snapshot
  assert.equal(unequal.accounts.find(a=>a.id===rejoin).weight,7)
  if (olderWeights) {
    const weighted=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    await run(['theme','light'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),weighted,'older build reset relative shares')
  }
  await run(['billing-fallback',rejoin,'on'])
  await run(['default-scope','shared'])
  assert.equal((await run(['state'])).snapshot.accounts.find(a=>a.id===rejoin).weight,7)
  await run(['weight',rejoin,'1'])
  if (olderWeights) {
    const unweighted=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),unweighted)
    console.log('PASS profile schema 4 → 5 • previous executable leaves queue shares untouched')
  }
  const olderStats=!Object.hasOwn(previousView,'stats_since')
  const activeStats=(await run(['stats','on','off'])).snapshot
  assert(activeStats.stats_since>0 && activeStats.stats_revision!=='off')
  assert(activeStats.accounts.every(a=>a.days.length===0))
  assert.equal((await run(['state'])).snapshot.stats_revision,activeStats.stats_revision)
  if (olderStats) {
    const marked=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    await run(['theme','light'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),marked,'older build reset daily totals')
  }
  await run(['stats','off','off'],{ok:false})
  const disabledStats=(await run(['stats','off',activeStats.stats_revision])).snapshot
  assert.equal(disabledStats.stats_since,0)
  assert.notEqual(disabledStats.stats_revision,activeStats.stats_revision)
  await run(['stats','clear',disabledStats.stats_revision],{ok:false})
  if (olderStats) {
    const disabled=await readFile(profile)
    await run(['state'],{program:previous,ok:false})
    assert.deepEqual(await readFile(profile),disabled)
    console.log('PASS profile schema 5 → 6 • previous executable leaves statistics preference untouched')
  }
  await writeFile(profile,'intentionally corrupt')
  await run(['state'],{ok:false})
  assert.equal(await readFile(profile,'utf8'),'intentionally corrupt')
  await writeFile(profile,sealed)
  assert.equal((await run(['state'])).snapshot.accounts.length,4)
  assert.deepEqual(await readdir(decoy),[])
  console.log('PASS profile • 4 accounts • Unicode • rollback • encrypted persistence • 8 concurrent daily-limit attempts • pinned cap • scoped discovery and model test • shared → pinned → revoke → shared • isolation • reload • redaction')
  if (previous!==exe) console.log('PASS earlier local build → profile with usage ledger')
}finally{
  await run(['stop'],{ok:null}).catch(()=>{})
  await Promise.all([close(server),close(busy)])
  const fromTarget=relative(target,dir)
  if(!isAbsolute(fromTarget)&&/^profile-tests-[a-zA-Z0-9]{6}$/.test(fromTarget)){
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
}
