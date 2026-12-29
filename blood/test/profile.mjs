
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
const server = createServer(async(req,res)=>{
  let data=''
  for await (const chunk of req) data+=chunk
  const i=keys.indexOf((req.headers.authorization||'').slice('Bearer '.length))
  if(req.method==='GET'){
    discovered.push({i,path:req.url})
    if(i<0){res.writeHead(401).end();return}
    if(req.url!=='/v1/models'){res.writeHead(404).end();return}
    res.writeHead(200,{'Content-Type':'application/json'})
    res.end(JSON.stringify({object:'list',data:['alpha','beta','beta'].map(id=>({id,object:'model'}))}))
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
  if(body.input==='refuse') {
    res.writeHead(400,{'Content-Type':'application/json'})
    res.end(JSON.stringify({error:{message:'do-not-leak-'+keys[i]}}))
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
async function run(args,{input='',ok=true,other={}}={}){
  const child=spawn(exe,args,{cwd:dir,env:{...env,...other},windowsHide:true,stdio:'pipe',timeout:16000})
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
  await run(['port','1023'],{ok:false})
  await run(['port',String(localPort)])
  await run(['add-key','Неприпустимо',`http://localhost:${localPort}/v1`,'alpha'],{ok:false,input:keys[0]})
  await run(['add-key','Не TLS','http://example.test/v1','alpha'],{ok:false,input:keys[0]})
  await run(['add-key','Заголовок',base,'alpha'],{ok:false,input:'a\r\nX-Injected: yes'})
  const alice=(await run(['add-key','Робочий 👋',base,'alpha','custom'],{input:keys[0]})).snapshot.accounts[0]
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
  assert.equal(await request('refuse'),400)
  assert.equal(seen.length,2,'400 should not be replayed')
  await run(['edit-key',alice.id,'New key',base,'alpha','custom'],{input:keys[4]})
  assert.equal((await run(['state'])).snapshot.discovery_ok,false,'edited credentials invalidate previous discovery')
  assert.equal(discovered.length,1,'model discovery must be user initiated')
  assert.equal(await request('next'),200)
  assert.equal(seen.at(-1).i,4,'current key was not picked up without restart')

  // Check a generated, revocable client key without using the operator's clipboard.
  // Only the bytes from this process' temporary synthetic profile are inspected.
  await run(['toggle',b.id])
  const created=await run(['grant-create',b.id])
  assert.equal(created.snapshot.accounts.find(a=>a.id===b.id).grant,true)
  assert.ok(!JSON.stringify(created).includes('cl-api-'))
  await run(['grant-create',b.id],{ok:false})
  const fixture = spawn('pwsh.exe',['-NoProfile','-NonInteractive','-Command',`
    $ErrorActionPreference='Stop'
    $bytes=[Convert]::FromBase64String([Console]::ReadLine())
    $fixture=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,'CurrentUser')
    $p=[Text.Encoding]::UTF8.GetString($fixture) | ConvertFrom-Json
    if($p.accounts.Count -ne 4 -or ($p.accounts | Where-Object { $_.token -notmatch '^fake-[a-f0-9-]{36}$' })) { throw 'Not an isolated fixture' }
    $key=($p.accounts | Where-Object { $_.id -eq '${b.id}' }).grant_key
    if($key -notmatch '^cl-api-[0-9a-f]{64}$') { throw 'Missing grant' }
    [Console]::Write($key)
  `],{env:{...env,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,HOME:dir,POWERSHELL_TELEMETRY_OPTOUT:'1'},stdio:['pipe','pipe','pipe'],windowsHide:true})
  const parts=[]
  fixture.stdout.on('data',data=>parts.push(data))
  fixture.stderr.resume()
  fixture.stdin.end((await readFile(profile)).toString('base64')+'\n')
  assert.equal((await once(fixture,'close'))[0],0,'cannot prepare synthetic grant test')
  const scoped=Buffer.concat(parts).toString()
  assert.match(scoped,/^cl-api-[0-9a-f]{64}$/)
  assert.ok(!config.includes(scoped))
  const list=async(key)=>fetch(`http://127.0.0.1:${localPort}/v1/models`,{
    headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(5000)
  })
  const limited=await list(scoped)
  assert.equal(limited.status,200)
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
  await run(['policy','manual'])
  await run(['add-key','Invalid',base,'alpha','custom'],{input:scoped,ok:false})
  await run(['grant-revoke',b.id])
  assert.equal((await list(scoped)).status,401)
  assert.equal(await request('removed',scoped),401)
  assert.equal((await run(['state'])).snapshot.accounts.find(a=>a.id===b.id).grant,false)
  await run(['grant-create',b.id])
  assert.equal((await list(scoped)).status,401,'new grant must not resurrect old credentials')
  await run(['grant-revoke',b.id])
  assert.equal(await request('control'),200)
  assert.equal(seen.at(-1).i,4,'shared key should remain usable')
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
  assert.ok(client.backup&&!client.connected)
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
  await run(['choose',restored.accounts.find(a=>a.id!==b.id).id])
  await writeFile(profile,'intentionally corrupt')
  await run(['state'],{ok:false})
  assert.equal(await readFile(profile,'utf8'),'intentionally corrupt')
  await writeFile(profile,sealed)
  assert.equal((await run(['state'])).snapshot.accounts.length,4)
  assert.deepEqual(await readdir(decoy),[])
  console.log('PASS profile • 4 accounts • Unicode • conflict and rollback • encrypted persistence • explicit model discovery • revocable account key • manual isolation • real worker • reload • error redaction')
}finally{
  await run(['stop'],{ok:null}).catch(()=>{})
  await Promise.all([close(server),close(busy)])
  const fromTarget=relative(target,dir)
  if(!isAbsolute(fromTarget)&&/^profile-tests-[a-zA-Z0-9]{6}$/.test(fromTarget)){
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
}
