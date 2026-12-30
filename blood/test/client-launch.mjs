// Launch only sandboxed copies of the test fixture. The test binary changes
// the console flag and restricts both paths before CreateProcessW is reached.
import { execFileSync, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { sandboxEnvironment } from '../clients/test/cli-smoke.mjs'

const target = resolve(dirname(fileURLToPath(import.meta.url)), '../../target')
const [source, compiler, fixture] = process.argv.slice(2, 5).map(p => resolve(p))
assert(source && compiler && fixture && basename(fixture)==='codex-test-fixture.exe' && process.platform==='win32')
const root = await mkdtemp(join(target, 'subscription-tests-client-'))
const src = join(root, 'Source')
const tools = join(root, 'Tools')
const ids = ['codex', 'claude', 'opencode', 'gemini', 'copilot', 'kimi', 'qwen']
const exe = join(root, 'client-no-console.exe')
const secret = 'fixture-' + randomBytes(16).toString('hex')
const env = await sandboxEnvironment(root)
Object.assign(env, {
  PATH: tools + ';' + join(process.env.SystemRoot, 'System32'),
  CARTELINK_HOME: join(root,'Vault'), OPENAI_API_KEY: 'test-never-forward',
  ANTHROPIC_AUTH_TOKEN: 'test-never-forward', GEMINI_API_KEY: 'test-never-forward',
  GITHUB_TOKEN: 'test-never-forward', OPENAI_BASE_URL: 'test-never-forward',
  KIMI_API_KEY: 'test-never-forward', GOOGLE_APPLICATION_CREDENTIALS: 'test-never-forward'
})
let calls = 0, checks = 0, launched = 0, running = false
const fake = createServer((req,res)=>{ calls++; res.writeHead(500).end() })
const port = async server => {
  await new Promise((ok,reject)=>server.once('error',reject).listen(0,'127.0.0.1',ok))
  return server.address().port
}
const close = async server => {
  if(server.listening) await new Promise((ok,reject)=>server.close(e=>e?reject(e):ok()))
}
const run = (args, ok=true, input='') => {
  checks++
  const child = spawnSync(exe, args, {cwd:root,env,input,timeout:16000,windowsHide:true,encoding:'utf8'})
  assert.ifError(child.error)
  assert(child.stdout && [0,1,2].includes(child.status), args[0]+' CLI response')
  const raw = child.stdout + child.stderr
  assert(!/cl-[0-9a-f]{64}|test-never-forward/.test(raw) && !raw.includes(secret),'secret in client reply')
  const result = JSON.parse(child.stdout)
  assert.equal(result.ok, child.status===0)
  assert.equal(result.ok, ok, args[0]+' '+result.message)
  return result
}
const state = () => run(['state']).snapshot
const until = async (label, fn) => {
  const end = Date.now()+11000
  while(Date.now()<end) { if(await fn())return; await delay(50) }
  assert.fail('timeout '+label)
}
const ready = dir => readFile(join(dir,'ready'),'utf8').then(x=>x==='ok',()=>false)
const review = (id,dir) => {
  const p = run(['client-open-preview',id,dir])
  assert.match(p.revision,/^[0-9a-f]{64}$/)
  assert(p.detail.includes(dir) && p.detail.includes('127.0.0.1') && p.detail.includes('Відкривайте лише довірені проєкти'))
  return p.revision
}
const stop = async () => {
  run(['stop'])
  await until('closed',()=>{const v=state();return !v.running&&!v.stopping})
  running=false
}
const start = async () => {
  run(['start'])
  running = true
  await until('running',()=>state().running)
}
async function project(name, program) {
  const dir = join(root,'Proj '+name+' & (демо) % !')
  await mkdir(dir)
  await writeFile(join(dir,'client.txt'),program)
  return dir
}
async function approved(id, dir) {
  const stamp = review(id,dir)
  assert(!await ready(dir))
  const opened = run(['client-open',id,dir,stamp])
  assert(opened.snapshot.clients.find(c=>c.id===id).connected)
  await until('launch '+id,()=>ready(dir))
  launched++
  run(['client-open',id,dir,stamp],false)
}
try {
  await mkdir(src)
  await mkdir(tools)
  await writeFile(join(root,'fixture.txt'),'disposable')
  await writeFile(join(root,'scenario.txt'),'connected-launch')
  for(const entry of await readdir(source, {withFileTypes:true})) {
    if(entry.isFile() && (entry.name.endsWith('.blood') || entry.name==='package.lock')) {
      await copyFile(join(source,entry.name),join(src,entry.name))
    }
  }
  for(const id of ids) {
    if(id==='qwen'||id==='claude')continue
    const path = join(tools,id+'.exe')
    await copyFile(fixture,path)
    env['CARTELINK_'+id.toUpperCase()+'_EXE']=path
  }
  const npm=join(tools,'node_modules','@anthropic-ai')
  const placeholder=join(npm,'claude-code','bin','claude.exe')
  const nativeClaude=join(npm,'claude-code-win32-x64','claude.exe')
  await mkdir(dirname(placeholder),{recursive:true})
  await mkdir(dirname(nativeClaude),{recursive:true})
  await writeFile(placeholder,'echo "test placeholder: not a program"')
  await writeFile(join(tools,'claude.cmd'),'@exit /b 50')
  const qwen = join(tools,'node_modules','@qwen-code','qwen-code','cli-entry.js')
  await mkdir(dirname(qwen),{recursive:true})
  await writeFile(qwen,'// fixture entry, never executed')
  await writeFile(join(tools,'qwen.cmd'),'@exit /b 50')
  await copyFile(fixture,join(tools,'node.exe'))
  for(const name of ['journey_controls.blood','project_journey.blood']) {
    await copyFile(join(target,'../blood/desktop/test',name),join(src,name))
  }
  const main=join(src,'main.blood')
  const before=await readFile(main,'utf8')
  const point='        app_dispatch(args)'
  assert.equal(before.split(point).length,2)
  await writeFile(main,before.replace(point,
    '        if args.len() == 3 && args[0] == "--project-journey" { return project_test_window(args[1], args[2]) }\n'+point))
  const file=join(src,'windows_client_open.blood')
  const original=await readFile(file,'utf8')
  const child='let child = app_prepare_terminal(program.exe, client_open_args(id, program), folder, env, true)'
  assert.equal(original.split(child).length,2,'review test launch guard')
  const guard = [
    'if !program.exe.starts_with('+JSON.stringify(tools+'\\')+') || !folder.starts_with('+JSON.stringify(root+'\\Proj ')+') { return app_bad_args() }',
    child.replace('env, true)','env, false)')
  ].join('\n    ')
  await writeFile(file,original.replace(child,()=>guard))
  const options={cwd:src,windowsHide:true,stdio:'inherit'}
  execFileSync(compiler,['check','--frozen','--offline'],options)
  execFileSync(compiler,['build','--dev','--frozen','--offline','-o',exe],options)

  const api = 'http://127.0.0.1:'+await port(fake)+'/v1'
  const local = createServer()
  const listen = await port(local)
  await close(local)
  run(['port',String(listen)])
  const card = () => state().subscription_apps.find(app=>app.kind==='claude')
  assert(!card().found,'the npm error placeholder cannot be used as Claude')
  run(['subscription-tool-preview','claude',placeholder,card().binding],false)
  await copyFile(fixture,nativeClaude)
  const detected=card()
  assert(detected.found && detected.location===nativeClaude,'prefer the working platform binary')
  const selection=run(['subscription-tool-preview','claude',join(tools,'claude.cmd'),detected.binding])
  assert(selection.revision && selection.detail===join(tools,'claude.cmd'))
  run(['add-key','Project A',api,'test-model'],true,secret)
  run(['add-key','Project B',api,'other-model'],true,secret+'-b')
  const [a,b]=state().accounts.map(item=>item.id)
  run(['grant-create',a])
  const pool=run(['pool-new','Team','round-robin',a,b]).snapshot.pools[0].id
  const another = await project('other','codex.exe')
  run(['client-open-preview','codex',another],false)
  await start()
  run(['client-open-preview','codex',another],false)
  run(['client-open','unknown',another,'x'],false)
  for(const id of ids) {
    const name=id==='qwen'?'node.exe':id+'.exe'
    const dir=await project(id,name)
    const scope=id==='claude'?[a]:id==='opencode'?[pool]:[]
    const plan=run(['preview',id,...scope])
    const view=run(['connect',id,plan.revision,...scope]).snapshot
    const info=view.clients.find(x=>x.id===id)
    assert(info.connected && !info.stale_route)
    const before = await readFile(info.path)
    const stamp = review(id, dir)
    run(['client-open',id,another,stamp],false)
    run(['client-open',id,dir,'f'.repeat(64)],false)
    if(id==='codex') {
      await writeFile(info.path,Buffer.concat([before,Buffer.from('\n# outside edit\n')]))
      run(['client-open',id,dir,stamp],false)
      run(['client-open-preview',id,dir],false)
      await writeFile(info.path,before)
      const now=review(id,dir)
      await stop()
      run(['client-open',id,dir,now],false)
      await start()
      run(['client-open',id,dir,now],false)
    }
    if(id==='gemini') {
      const current=env.CARTELINK_GEMINI_EXE
      env.CARTELINK_GEMINI_EXE=join(tools,'claude.exe')
      run(['client-open',id,dir,stamp],false)
      env.CARTELINK_GEMINI_EXE=current
    }
    if(id==='qwen') {
      await writeFile(qwen,'// fixture update')
      run(['client-open',id,dir,stamp],false)
    }
    if(id==='opencode') {
      const p=state().pools[0]
      run(['pool-pause',p.id,p.revision,'on'])
      run(['client-open',id,dir,stamp],false)
      const after=state().pools[0]
      run(['pool-pause',after.id,after.revision,'off'])
    }
    await approved(id,dir)
    const viewDir=await project('UI '+id,name)
    const scene=spawnSync(exe,['--project-journey',id,viewDir],
      {cwd:root,env,timeout:30000,windowsHide:true,encoding:'utf8'})
    assert.ifError(scene.error)
    assert.equal(scene.status,0,'headless '+id+' step '+scene.status)
    await until('UI launch '+id,()=>ready(viewDir))
    launched++
    console.log('PASS headless Blood • '+id+' • client card → folder → preview → approval → terminal fixture')
    assert((await readFile(info.path)).equals(before),'launch edited '+id)
    run(['undo',id])
    run(['client-open-preview',id,dir],false)
    assert(!await ready(another))
  }
  // With the ordinary USERPROFILE the selected client alone gets its own
  // explicit config path. All environment and paths still belong to this test.
  delete env.CARTELINK_CLIENT_HOME
  env.CLAUDE_CONFIG_DIR=join(root,'custom Claude')
  await mkdir(env.CLAUDE_CONFIG_DIR)
  const custom=await project('custom','claude.exe')
  await writeFile(join(custom,'override.txt'),env.CLAUDE_CONFIG_DIR)
  const v=run(['preview','claude'])
  run(['connect','claude',v.revision])
  await approved('claude',custom)
  run(['undo','claude'])
  await stop()
  assert.equal(launched,15)
  assert.equal(calls,0,'opening a client must not query an upstream')
  console.log('PASS API projects • '+checks+' checks • '+launched+' hidden fixture launches • stale proofs and exact undo • no provider calls')
} finally {
  if (running) { try { await stop() } catch { /* leave fixture files if still active */ } }
  await close(fake)
  if(!running && dirname(root)===target && basename(root).startsWith('subscription-tests-client-')) {
    await rm(root,{force:true,recursive:true,maxRetries:5,retryDelay:120})
  }
}
