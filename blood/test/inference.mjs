// Run a public quantized model on the CPU. No API credentials, remote model,
// user configuration, real client HOME, browser window or tray are used here.
const {default: assert} = await import('node:assert/strict')
const {spawn} = await import('node:child_process')
const {randomBytes} = await import('node:crypto')
const {once} = await import('node:events')
const {createServer} = await import('node:net')
const {constants,setPriority} = await import('node:os')
const {mkdtemp,mkdir,readFile,writeFile,rm,stat} = await import('node:fs/promises')
const {dirname,basename,resolve,join} = await import('node:path')
const {fileURLToPath} = await import('node:url')
const {setTimeout: delay} = await import('node:timers/promises')
const {runClientSmoke,sandboxEnvironment} = await import('../clients/test/cli-smoke.mjs')
const target=resolve(dirname(fileURLToPath(import.meta.url)),'../../target')
const exe=join(target,'blood/Release/CarteLink-CLI.exe')
const server=resolve(process.argv[2]||join(target,'inference/llama-b13368/llama-server.exe'))
const model=resolve(process.argv[3]||join(target,'inference/Qwen3-0.6B-Q8_0.gguf'))
await Promise.all([stat(exe),stat(server),stat(model)])
const root=await mkdtemp(join(target,'inference-tests-'))
const clients=join(root,'isolated-user')
const env=await sandboxEnvironment(clients)
env.CARTELINK_HOME=join(root,'profile')
await mkdir(env.CARTELINK_HOME)
const secrets=Array.from({length:3},()=>`local-qa-${randomBytes(24).toString('hex')}`)
const keysFile=join(root,'local-fixture-keys.txt')
await writeFile(keysFile,secrets.join('\n')+'\n')
// A 0.6B CPU model is intended for simple instructions. Give both clients
// a short deterministic task preamble and keep their tool permissions off.
const system='You are a test assistant. Repeat exactly the number in the user message, no other text. Never use tools.'
const instruction=join(clients,'.codex','test-instructions.txt')
await writeFile(instruction,system)
const original={
  codex:[join(clients,'.codex/config.toml'),'model_instructions_file = '+JSON.stringify(instruction)+'\n'],
  opencode:[join(clients,'.config/opencode/opencode.json'),JSON.stringify({
    permission:'deny',tools:{'*':false},agent:{build:{prompt:system}}
  })+'\n']
}
for(const [path,data] of Object.values(original)){
  await mkdir(dirname(path),{recursive:true})
  await writeFile(path,data)
}
async function freePort(){
  const socket=createServer()
  socket.listen(0,'127.0.0.1')
  await once(socket,'listening')
  const port=socket.address().port
  await new Promise(resolve=>socket.close(resolve))
  return port
}
const providerPort=await freePort()
let port=await freePort()
while(port===providerPort)port=await freePort()
const provider=`http://127.0.0.1:${providerPort}`
const gateway=`http://127.0.0.1:${port}/v1`
const alias='qwen-qa'
const args=['-m',model,'-a',alias,'--host','127.0.0.1','--port',String(providerPort),
  '--offline','--no-ui','--no-agent','--no-slots','--api-key-file',keysFile,
  '-t','3','-tb','4','-np','1','-c','32768','--n-predict','20','--seed','127',
  '--temp','0','--reasoning','off','--chat-template-kwargs','{"enable_thinking":false}',
  '--grammar','root ::= [0-9]{1,6}']
const llama=spawn(server,args,{env,cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']})
try{setPriority(llama.pid,constants.priority.PRIORITY_BELOW_NORMAL)}catch{}
let logs=''
for(const stream of [llama.stderr,llama.stdout]){
  stream.on('data',data=>{logs=(logs+data.toString()).slice(-4000)})
}
const attached=[]
async function command(args,input='') {
  const child=spawn(exe,args,{env,cwd:root,windowsHide:true,timeout:30000,stdio:['pipe','pipe','pipe']})
  const parts=[]
  child.stdout.on('data',d=>parts.push(d))
  child.stderr.resume()
  child.stdin.end(input)
  const [exit]=await once(child,'close')
  const text=Buffer.concat(parts).toString()
  for(const key of secrets)assert(!text.includes(key),'test credential in console output')
  const result=JSON.parse(text)
  assert.equal(exit,0,`${args[0]} failed: ${result.message}`)
  assert.ok(result.ok)
  return result
}
async function waitFor(test,seconds=60){
  const end=Date.now()+seconds*1000
  while(Date.now()<end){
    if(llama.exitCode!=null)throw Error(`local model exited ${llama.exitCode}`)
    const result=await test()
    if(result)return result
    await delay(150)
  }
  throw Error('local fixture timeout')
}
try{
  await waitFor(async()=>{
    try{return (await fetch(provider+'/health',{signal:AbortSignal.timeout(1000)})).ok}catch{return false}
  })
  await command(['port',String(port)])
  for(const [i,key] of secrets.entries()){
    await command(['add-key',`CPU ${i+1}`,provider+'/v1',alias,'custom-compat'],key)
  }
  await command(['policy','round-robin'])
  await command(['discover'])
  const state=await waitFor(async()=>{
    const s=(await command(['state'])).snapshot
    return !s.discovering&&s
  })
  assert.ok(state.discovery_ok&&state.models.includes(alias),state.discovery_note)
  for(const id of Object.keys(original)){
    const preview=await command(['preview',id])
    assert.ok(preview.revision && preview.detail)
    await command(['connect',id,preview.revision])
    attached.push(id)
  }
  const codex=await readFile(original.codex[0],'utf8')
  const access=codex.match(/experimental_bearer_token\s*=\s*"(cl-[0-9a-f]{64})"/)?.[1]
  assert.ok(access)
  // Check routing, not a small model's arithmetic. Compare the same ordinary
  // request made directly to its chat endpoint and through Responses.
  const prompt='Respond with only 951. Do not call tools.'
  const baseline=await fetch(provider+'/v1/chat/completions',{
    method:'POST',headers:{Authorization:`Bearer ${secrets[0]}`,'Content-Type':'application/json'},
    body:JSON.stringify({messages:[{role:'user',content:prompt}],model:alias,stream:false}),
    signal:AbortSignal.timeout(30000)
  })
  assert.equal(baseline.status,200)
  const expected=(await baseline.json()).choices[0].message.content.trim()
  assert.match(expected,/^\d{1,6}$/)
  const connected=await fetch(gateway+'/responses',{
    method:'POST',headers:{Authorization:`Bearer ${access}`,'Content-Type':'application/json'},
    body:JSON.stringify({input:prompt,model:'cartelink-main',stream:false}),
    signal:AbortSignal.timeout(30000)
  })
  assert.equal(connected.status,200)
  const msg=await connected.json()
  const result=msg.output.flatMap(o=>o.content||[]).map(o=>o.text||'').join('').trim()
  assert.equal(result,expected)
  console.log('PASS Qwen3 0.6B CPU • Responses → Chat Completions • direct and routed both generated',result)
  for(const [id,expected] of [['codex','42'],['opencode','73']]){
    const [test]=await runClientSmoke({home:clients,port,clients:[id],expect:expected,cpuInference:true})
    console.log('PASS Qwen3 0.6B CPU •',id,test.version,'• generated',expected)
  }
  const complete=(await command(['state'])).snapshot
  assert.ok(complete.accounts.every(a=>a.requests>0&&a.status===200),JSON.stringify(complete.accounts.map(a=>[a.requests,a.status])))
  for(const id of attached.splice(0)){
    await command(['undo',id])
    assert.equal(await readFile(original[id][0],'utf8'),original[id][1])
  }
  console.log('PASS real model • three rotating test keys • verified requests by account',complete.accounts.map(a=>a.requests).join('/'),'• exact undo')
}catch(error){
  const safe=logs.split(/\r?\n/).filter(l=>!secrets.some(k=>l.includes(k))&&/HTTP|error|failed|warning|timings|eval time/i.test(l)).slice(-10)
  if(safe.length)console.error(safe.map(l=>l.slice(0,200)).join('\n'))
  throw error
}finally{
  for(const id of attached)await command(['undo',id]).catch(()=>{})
  await command(['stop']).catch(()=>{})
  if(llama.exitCode==null){
    const ended=once(llama,'close')
    llama.kill()
    await ended
  }
  if(dirname(root)===target && basename(root).startsWith('inference-tests-')){
    await rm(root,{recursive:true,force:true,maxRetries:30,retryDelay:120})
  }
}
