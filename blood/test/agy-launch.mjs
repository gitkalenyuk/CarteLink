// An isolated copy changes only the new console, the source of a synthetic
// test key and the client's allowed path. Never compile this entry in Release.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { sandboxEnvironment } from '../clients/test/cli-smoke.mjs'

const target = resolve(dirname(fileURLToPath(import.meta.url)), '../../target')
const [source, compiler, fixture] = process.argv.slice(2, 5).map(p => resolve(p))
assert(source && compiler && fixture && process.platform === 'win32')
const real = process.argv[5] === '--installed-agy'
const root = await mkdtemp(join(target, 'subscription-tests-agy-'))
const src = join(root, 'source')
const profile = join(root, 'Vault')
const exe = join(root, 'agy-no-console.exe')
const client = real ? join(process.env.LOCALAPPDATA, 'agy/bin/agy.exe') : join(root, 'Tools/agy.exe')
const seen = [], leaks = []
const secrets = ['fixture-A-', 'fixture-B-', 'fixture-C-'].map(s => s + randomBytes(14).toString('hex'))
const env = await sandboxEnvironment(root)
Object.assign(env, { CARTELINK_HOME: profile, CARTELINK_ANTIGRAVITY_EXE: client,
  GOOGLE_APPLICATION_CREDENTIALS: 'do-not-inherit', GOOGLE_API_KEY: 'do-not-inherit',
  AGY_ADC_AUTH: 'do-not-inherit', GEMINI_API_KEY: 'do-not-inherit', OPENAI_API_KEY: 'do-not-inherit' })
const fake = createServer(async (req, res) => {
  let data = ''
  for await (const chunk of req) data += chunk
  const idx = secrets.indexOf(req.headers['x-goog-api-key'])
  const url = new URL(req.url, 'http://127.0.0.1')
  if (/cl-api-|do-not-inherit|cl-[0-9a-f]{64}/.test(data + JSON.stringify(req.headers) + req.url)) leaks.push(true)
  seen.push({ idx, path: url.pathname, contents: Boolean(JSON.parse(data).contents) })
  if (idx < 0) { res.writeHead(401).end(); return }
  const answer = JSON.stringify({candidates: [{index: 0, finishReason: 'STOP', content: {role: 'model', parts: [{text: 'OK-CARTELINK-AGY'}]}}],
    usageMetadata: {promptTokenCount: 2, candidatesTokenCount: 1, totalTokenCount: 3}, modelVersion: 'mock-model'})
  if (url.pathname.includes('streamGenerateContent')) {
    res.writeHead(200, {'Content-Type':'text/event-stream'}).end('data: ' + answer + '\n\n')
  } else res.writeHead(200, {'Content-Type':'application/json'}).end(answer)
})
const portOf = async server => {
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return server.address().port
}
const close = async server => {
  if (server?.listening) {
    server.closeAllConnections()
    await new Promise(done => server.close(done))
  }
}
let count = 0, active = false
const projects = []
const local = createServer()
const base = 'http://127.0.0.1:' + await portOf(fake) + '/v1beta'
const port = await portOf(local)
const endpoint = 'http://127.0.0.1:' + port
await close(local)

function run(args, ok = true, input = '') {
  count++
  const child = spawnSync(exe, args, { cwd: root, env, input, windowsHide: true, timeout: 15000, encoding: 'utf8' })
  assert.ifError(child.error)
  assert(child.stdout && [0, 1, 2].includes(child.status), args[0] + ' no CLI response')
  const raw = child.stdout + child.stderr
  assert(!/cl-api-|cl-[0-9a-f]{64}|do-not-inherit/.test(raw) && !secrets.some(k => raw.includes(k)), 'secret in public response')
  const result = JSON.parse(child.stdout)
  assert.equal(result.ok, child.status === 0)
  assert.equal(result.ok, ok, args[0] + ' ' + result.message)
  return result
}
const state = () => run(['state']).snapshot
const agy = view => view.subscription_apps.find(a => a.kind === 'antigravity')
const ready = async file => readFile(file, 'utf8').then(s => s === 'ok', () => false)
async function until(label, f, timeout = 8000) {
  const end = Date.now() + timeout
  do {
    if (await f()) return
    await delay(55)
  } while (Date.now() < end)
  throw new Error('Timed out: ' + label + ', requests=' + seen.length)
}
const instructions = async (targetId, app) => {
  const folder = join(root, 'Proj Україна & Space (' + projects.length + ')')
  const token = randomBytes(32).toString('hex')
  const key = 'cl-api-' + token
  await mkdir(folder)
  await writeFile(join(folder, 'scope.txt'), 'agy-test')
  await writeFile(join(folder, 'url.txt'), endpoint + '/antigravity')
  await writeFile(join(folder, 'expected.txt'), createHash('sha256').update(key).digest('hex'))
  const args = [folder, targetId, app.revision]
  const preview = run(['agy-preview', ...args])
  assert(preview.detail.includes('Antigravity CLI') && preview.revision)
  const record = {folder, token, key, args, preview}
  projects.push(record)
  return record
}
async function start(item) {
  env.CARTELINK_AGY_TEST = item.token
  active = true
  const result = run(['agy-open', ...item.args, item.preview.revision])
  assert(result.snapshot.running)
  item.id = result.detail
  if (real) return
  const card = result.snapshot.agy_sessions.find(a => a.id === item.id)
  assert(card && card.project === basename(item.folder) && card.revision && card.name)
  item.card = card
  await until('isolated program started with the new key', () => ready(join(item.folder, 'ready')))
}
async function finish(item) {
  await writeFile(join(item.folder, 'finish'), 'quit')
  await until('closed session removed', () => !state().agy_sessions.some(a => a.id === item.id))
}
async function request(item, expected, route = '/antigravity/v1beta/models/gemini-4-neon:generateContent') {
  const response = await fetch(endpoint + route, {method: 'POST', headers: {'Content-Type':'application/json','x-goog-api-key':item.key},
    body: JSON.stringify({contents:[{role:'user',parts:[{text:'fixture'}]}]}), signal: AbortSignal.timeout(6000)})
  const text = await response.text()
  assert.equal(response.status, expected, 'unexpected status for local API')
  assert(!text.includes(item.key))
  if (expected === 200) assert(text.includes('OK-CARTELINK-AGY'))
}

try {
  await mkdir(src)
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isFile() || (!entry.name.endsWith('.blood') && entry.name !== 'package.lock')) continue
    await copyFile(join(source, entry.name), join(src, entry.name))
  }
  await mkdir(join(root, 'Tools'))
  await writeFile(join(root, 'fixture.txt'), 'disposable')
  if (!real) await copyFile(fixture, client)
  const change = async (file, before, after) => {
    const original = await readFile(join(src, file), 'utf8')
    assert.equal(original.split(before).length, 2, 'Review test substitution in ' + file)
    await writeFile(join(src, file), original.replace(before, () => after))
  }
  if (!real) {
    for (const name of ['journey_controls.blood','agy_journey.blood']) {
      await copyFile(join(target, '../blood/desktop/test',name), join(src,name))
    }
    await change('main.blood','        app_dispatch(args)',
      '        if args.len() == 2 && args[0] == "--agy-journey" { return agy_test_window(args[1]) }\n        app_dispatch(args)')
  }
  const approved = JSON.stringify(client)
  const allowedFolder = JSON.stringify(root + '\\Proj ')
  await change('agy_program.blood', 'let key = app_nonce(32)', 'let key = platform_env("CARTELINK_AGY_TEST")')
  const replacement = [
    'if program.exe != ' + approved + ' || !cwd.starts_with(' + allowedFolder + ') { return app_bad_args() }',
    'let approved = agy_program_args()',
    ...(real ? ['for word in ["--disable-slash-commands", "--print-timeout", "8s", "--print", "Respond OK"] { approved.push(word.clone()) }'] : []),
    'let child = app_prepare_terminal(program.exe, approved, cwd, env, false)'
  ].join('\n    ')
  await change('windows_agy.blood', 'let child = app_prepare_terminal(program.exe, agy_program_args(), cwd, env, true)', replacement)
  if (real) await change('windows_agy.blood', 'let env = subscription_windows_block(move pairs)',
    'pairs.push("HTTP_PROXY=http://127.0.0.1:1")\n    pairs.push("HTTPS_PROXY=http://127.0.0.1:1")\n    let env = subscription_windows_block(move pairs)')
  const options = {cwd: src, windowsHide: true, stdio: 'inherit'}
  execFileSync(compiler, ['check','--frozen','--offline'], options)
  execFileSync(compiler, ['build','--dev','--frozen','--offline','-o',exe], options)
  const settings = join(root, '.gemini', 'antigravity-cli', 'settings.json')
  await mkdir(dirname(settings), {recursive:true})
  const original = JSON.stringify({ modelProvider: '', notEditedByCarteLink: true })
  await writeFile(settings, original)
  run(['port',String(port)])
  for (const [i, secret] of secrets.entries()) {
    run(['add-key','Account ' + i,base,'model-' + i,'gemini-native'], true, secret)
  }
  const initial = state()
  const app = agy(initial)
  assert(app.found && !initial.running)
  const [a,b,c] = initial.accounts.map(a => a.id)
  const shared = await instructions('',app)
  assert(!state().running)
  run(['agy-open',...shared.args,'stale'],false)
  assert(!state().running)
  await start(shared)
  if (real) {
    await until('installed agy reached the local fixture', () => seen.length > 0, 12000)
    await until('installed agy finished', () => !state().agy_sessions.length, 15000)
    assert(seen.every(s => s.idx >= 0 && s.path === '/v1beta/models/model-' + s.idx + ':streamGenerateContent' && s.contents))
    await request(shared, 401)
    console.log('PASS installed agy → temporary key → Blood → loopback Gemini fixture • ' + seen.length + ' streaming request(s)')
  } else {
    run(['agy-open',...shared.args,shared.preview.revision],false)
    run(['subscription-tool-preview','antigravity',client,app.binding],false)
    await request(shared,401,'/v1beta/models/gemini-4-neon:generateContent')
    await request(shared,401,'/v1/chat/completions')
    assert.equal(seen.length,0)
    await request(shared,200)
    assert(seen[0].idx >= 0)
    run(['agy-preview',shared.folder,a,app.revision],false)
    run(['grant-create',a])
    const pin = await instructions(a,app)
    await start(pin)
    await request(pin,200)
    assert.deepEqual(seen.at(-1),{idx:0,path:'/v1beta/models/model-0:generateContent',contents:true})
    const after = run(['pool-new','Team','round-robin',b,c]).snapshot
    const queue = await instructions(after.pools[0].id,app)
    await start(queue)
    assert.equal(state().agy_sessions.length,3)
    await request(queue,200)
    await request(queue,200)
    assert.deepEqual(seen.slice(-2).map(s => s.idx).sort(),[1,2])
    const pending = await instructions('',app)
    run(['policy','round-robin'])
    run(['agy-open',...pending.args,pending.preview.revision],false)
    run(['agy-revoke',shared.id,pin.card.revision],false)
    await request(shared,200)
    run(['agy-revoke',shared.id,shared.card.revision])
    await request(shared,401)
    await request(pin,200)
    run(['grant-revoke',a])
    await request(pin,401)
    await request(queue,200)
    await finish(queue)
    await request(queue,401)
    await finish(shared)
    await finish(pin)
    const last = await instructions('',app)
    await start(last)
    await request(last,200)
    run(['stop'])
    await until('gateway stopped',()=>!state().running && !state().stopping)
    run(['start'])
    await until('gateway started',()=>state().running)
    await request(last,401)
    assert.equal(state().agy_sessions.length,0)
    await finish(last)
    const walk = await instructions('',app)
    env.CARTELINK_AGY_TEST = walk.token
    const journey = spawnSync(exe, ['--agy-journey',walk.folder],
      {cwd:root,env,windowsHide:true,stdio:'ignore',timeout:35000})
    assert.ifError(journey.error)
    assert.equal(journey.status,0,'Headless Antigravity journey failed')
    assert(await ready(join(walk.folder,'ready')))
    await request(walk,401)
    await finish(walk)
    console.log('PASS headless Blood • select CLI → confirm → restore search → choose queue → review → launch → revoke')
    console.log('PASS Antigravity API • shared, account and round robin • concurrent sessions • close, revoke, restart • ' + count + ' CLI checks')
  }
  assert.equal(leaks.length,0)
  assert.equal(await readFile(settings, 'utf8'), original)
} finally {
  for (const p of projects) await writeFile(join(p.folder,'finish'),'quit').catch(()=>{})
  if (active) {
    try { run(['stop']); await until('temporary server closed',()=>!state().running && !state().stopping) }
    catch { process.exitCode = 1 }
  }
  await close(fake)
  if (dirname(root)===target && basename(root).startsWith('subscription-tests-agy-')) {
    await rm(root,{force:true,recursive:true,maxRetries:10,retryDelay:170})
  }
}
