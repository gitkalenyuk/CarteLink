// Real CLI and gateway, disposable synthetic profiles and loopback fixtures.
// Only explicit editor reads may return the instructions. No model is run.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { cli: { type: 'string' } } })
const target = fileURLToPath(new URL('../../target/', import.meta.url))
const executable = path.resolve(values.cli || path.join(target, 'blood', 'Release', 'CarteLink-CLI.exe'))
const scratch = path.join(target, 'prompt-rules-lab')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, 'instructions-'))
const app = path.join(root, 'CarteLink-CLI.exe')
const home = path.join(root, 'clients')
const env = Object.fromEntries(['SYSTEMROOT', 'WINDIR', 'OS', 'NUMBER_OF_PROCESSORS', 'PATHEXT', 'COMSPEC']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]))
Object.assign(env, {
  HOME: home, USERPROFILE: home, CARTELINK_HOME: path.join(root, 'profile'), CARTELINK_CLIENT_HOME: home,
  CODEX_HOME: path.join(home, '.codex'), APPDATA: path.join(home, 'Roaming'),
  LOCALAPPDATA: path.join(home, 'Local'), TEMP: root, TMP: root, PATH: path.join(root, 'bin'), BLOOD_THREADS: '4'
})
const note = 'Нотатка — follow-local-preferences'
const agent = 'Тест — project-specific-fixture'
const instructions = note + '\n\n' + agent
const keys = Array.from({ length: 2 }, () => 'fixture-' + randomBytes(20).toString('hex'))
const hidden = [...keys, note, agent, 'unreviewed-file-version']
const model = 'gpt-5.4'
const route = 'cartelink-main'
const requests = []
let origin, active = false, fault, master, forceEvents = false, rejectOnce = false, blockOnce
function safe(text) {
  assert(hidden.every(key => !text.includes(key)), 'Unexpected private text or credential in a public reply')
}
function cli(args, input = '', ok = true) {
  safe(args.join(' '))
  const child = spawnSync(app, args, { cwd: root, env, input, windowsHide: true, timeout: 20000, encoding: 'utf8' })
  if (child.error) throw child.error
  const show = args.includes('--show-content') && ok
  safe(child.stderr)
  if (!show) safe(child.stdout)
  const reply = JSON.parse(child.stdout)
  if (show) safe(JSON.stringify({ ...reply, detail: '' }))
  assert.equal(reply.ok, ok, args[0] + ' ' + reply.message)
  assert.equal(child.status, ok ? 0 : 1)
  return reply
}
const state = () => cli(['state']).snapshot
const editor = () => JSON.parse(cli(['prompt-read', '--show-content']).detail)
const draft = changes => JSON.stringify({ ...changes, revision: state().prompt.revision })
function update(changes) {
  const raw = draft(changes)
  const review = cli(['prompt-preview'], raw)
  assert.match(review.revision, /^[0-9a-f]{64}$/)
  assert.equal(review.snapshot.prompt.revision, JSON.parse(raw).revision)
  const result = cli(['prompt-set', review.revision], raw)
  assert.notEqual(result.snapshot.prompt.revision, review.snapshot.prompt.revision)
  return result.snapshot.prompt
}
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return 'http://127.0.0.1:' + server.address().port
}
async function bearer() {
  const preview = cli(['preview', 'codex'])
  cli(['connect', 'codex', preview.revision])
  const text = await readFile(path.join(env.CODEX_HOME, 'config.toml'), 'utf8')
  const token = /^experimental_bearer_token\s*=\s*"(cl-[0-9a-f]{64})"/m.exec(text)?.[1]
  assert(token)
  hidden.push(token)
  cli(['undo', 'codex'])
  return token
}
const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    const key = keys.indexOf(req.headers.authorization?.replace(/^Bearer /, '') || req.headers['x-api-key'] || req.headers['x-goog-api-key'])
    assert(key >= 0, 'Unexpected credential at mock upstream')
    assert(!JSON.stringify(req.headers).includes(master))
    let chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    assert(!raw.includes(master) && !keys.some(k => raw.includes(k)) && !raw.includes('unreviewed-file-version'))
    const body = JSON.parse(raw)
    requests.push({ key, path: req.url, body })
    if (rejectOnce) {
      rejectOnce = false
      return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: raw } }))
    }
    if (blockOnce) {
      const current = blockOnce
      blockOnce = undefined
      current()
      return res.writeHead(429, { 'Retry-After': '1', 'Content-Type': 'application/json' }).end('{"error":{"message":"temporary limit"}}')
    }
    const send = json => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(json))
    if (req.url === '/v1/embeddings') return send({ data: [{ embedding: [0.25] }] })
    if (req.url === '/v1/responses/compact') return send({ object: 'response.compaction', output: [] })
    if (req.url === '/v1/messages/count_tokens') return send({ input_tokens: 4 })
    if (req.url.endsWith(':countTokens')) return send({ totalTokens: 7 })
    if (req.url === '/v1/messages') {
      return send({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })
    }
    if (req.url.endsWith(':generateContent')) {
      return send({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })
    }
    if (req.url === '/v1/chat/completions') {
      return send({ id: 'c', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })
    }
    assert.equal(req.url, '/v1/responses')
    const response = { id: 'resp_local', object: 'response', status: 'completed', instructions: body.instructions, output: [], model }
    if (!body.stream && !forceEvents) return send(response)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const [sequence_number, type] of ['response.created', 'response.completed'].entries()) {
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number, response }) + '\n\n')
    }
    res.end()
  } catch (error) {
    fault = error
    res.writeHead(500).end()
  }
})
async function post(body, endpoint = '/v1/responses', status = 200) {
  const response = await fetch(origin + endpoint, {
    method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + master },
    body: JSON.stringify(body)
  })
  const raw = await response.text()
  safe(raw)
  if (fault) throw fault
  assert.equal(response.status, status, endpoint + ' expected ' + status + ' got ' + response.status)
  return raw
}
async function stop() {
  cli(['stop'])
  for (let i = 0; i < 80; i++) {
    await sleep(50)
    if (!state().stopping) { active = false; return }
  }
  throw Error('Isolated gateway did not stop')
}

try {
  await mkdir(env.CODEX_HOME, { recursive: true })
  await copyFile(executable, app)
  const base = await listen(provider)
  const probe = tcpServer()
  origin = await listen(probe)
  await new Promise(resolve => probe.close(resolve))
  cli(['port', new URL(origin).port])
  const account = cli(['add-key', 'fixture 1', base + '/v1', model, 'custom'], keys[0]).snapshot.accounts[0].id
  const edit = preset => cli(['edit-key', account, 'fixture 1', base + (preset === 'gemini-native' ? '/v1beta' : '/v1'), model, preset], keys[0])
  active = true
  master = await bearer()
  const original = { model: route, instructions: 'client', input: [{ role: 'developer', content: 'keep' }, { role: 'user', content: 'query' }] }
  assert(!state().prompt.saved)
  await post(original)
  assert.deepEqual(requests.at(-1).body, { ...original, model })
  const source = path.join(root, 'AGENTS.md')
  const unrelated = path.join(root, 'other.md')
  // A v3 file opens as an inactive draft. Neither the old filename nor any
  // credential may become a new instruction. The original state is untouched.
  const legacy = path.join(root, 'old settings.json')
  const oldDraft = { enabled: true, mode: 'append', scope: 'openai', text: note,
    agentMd: agent, agentMdName: unrelated, agentMdEnabled: true, thinking: { enabled: true, level: 'high' } }
  const old = { schema: 3, providers: [], cliproxy: {}, prompting: oldDraft }
  const getLegacy = (filename, ok = true) => cli(['prompt-import', '--show-content'], filename, ok)
  const prior = state().prompt
  await writeFile(legacy, JSON.stringify(old))
  cli(['prompt-import'], legacy, false)
  cli(['prompt-import', legacy], '', false)
  const imported = JSON.parse(getLegacy(legacy).detail)
  assert.equal(imported.text, note)
  assert.equal(imported.agents, agent)
  assert.equal(imported.mode, 'append')
  assert.equal(imported.scope, 'openai')
  assert.equal(imported.revision, prior.revision)
  assert(!imported.enabled && !imported.agents_enabled && !imported.reasoning && !imported.override_reasoning)
  assert(!JSON.stringify(imported).includes('other.md'))
  cli(['prompt-preview'], JSON.stringify(imported))
  assert.deepEqual(state().prompt, prior)
  await writeFile(legacy, JSON.stringify({ ...old, prompting: { text: keys[0] } }))
  assert.equal(getLegacy(legacy, false).detail, 'secret')
  await writeFile(legacy, JSON.stringify({ ...old, prompting: { text: 'a'.repeat(16385) } }))
  assert.equal(getLegacy(legacy, false).detail, 'size')
  assert.deepEqual(state().prompt, prior)
  const file = (name, ok = true) => cli(['prompt-file', '--show-content'], name, ok)
  cli(['prompt-read'], '', false)
  cli(['prompt-file'], source, false)
  await writeFile(source, '\uFEFF' + agent)
  const loaded = file(source)
  assert.equal(loaded.detail, agent)
  assert(!loaded.snapshot.prompt.saved)
  await link(source, unrelated)
  assert.equal(file(source, false).detail, 'file')
  assert.equal(file(unrelated, false).detail, 'file')
  await rm(unrelated)
  await writeFile(source, 'x'.repeat(65537))
  assert.equal(file(source, false).detail, 'file')
  await writeFile(source, Buffer.from([0xc3, 0x28]))
  assert.equal(file(source, false).detail, 'file')
  await writeFile(source, keys[0])
  assert.equal(file(source, false).detail, 'secret')
  await writeFile(source, 'unreviewed-file-version')
  assert.equal(cli(['prompt-preview'], draft({ text: master }), false).detail, 'secret')
  assert.equal(cli(['prompt-preview'], draft({ text: 'x'.repeat(16385) }), false).detail, 'size')
  assert.equal(cli(['prompt-preview'], draft({ enabled: true }), false).detail, 'empty')
  const settings = { enabled: true, text: note, agents: loaded.detail, agents_enabled: true, reasoning: 'medium' }
  const raw = draft(settings)
  const plan = cli(['prompt-preview'], raw)
  const stale = draft({ ...settings, mode: 'append' })
  assert.equal(cli(['prompt-set', plan.revision], stale, false).detail, 'stale')
  assert(!state().prompt.saved)
  const enabled = cli(['prompt-set', plan.revision], raw).snapshot.prompt
  assert(enabled.saved && enabled.enabled && enabled.text_size === Buffer.byteLength(note) && enabled.agents_size === Buffer.byteLength(agent))
  assert.equal(cli(['prompt-set', plan.revision], raw, false).detail, 'stale')
  assert.equal(editor().agents, agent)
  const sealed = await readFile(path.join(env.CARTELINK_HOME, 'profile.dat'))
  for (const privateText of hidden) assert(!sealed.includes(privateText), 'Unprotected instruction or key in profile')

  const reply = await post(original)
  assert.equal(JSON.parse(reply).instructions, 'client')
  assert.deepEqual(requests.at(-1).body, { ...original, instructions: instructions + '\n\nclient', model })
  assert(!requests.at(-1).body.reasoning, 'Never infer OpenAI effort support from a compatible model name alone')
  const events = await post({ ...original, stream: true })
  assert.equal(events.match(/"instructions":"client"/g)?.length, 2)
  rejectOnce = true
  await post(original, '/v1/responses', 400)
  assert.equal(requests.at(-1).body.instructions, instructions + '\n\nclient')
  forceEvents = true
  assert.equal(JSON.parse(await post({ model: route, input: 'query' })).instructions, null)
  forceEvents = false
  await post(original, '/v1/responses/compact')
  assert.equal(requests.at(-1).body.instructions, 'client')
  await post({ model: route, input: 'vector' }, '/v1/embeddings')
  assert(!requests.at(-1).body.instructions)
  const before = requests.length
  const used = state().accounts[0].requests
  await post({ ...original, instructions: [{ invalid: true }] }, '/v1/responses', 400)
  assert.equal(requests.length, before)
  assert.equal(state().accounts[0].requests, used)

  edit('custom-compat')
  update({ ...settings, mode: 'replace', scope: 'openai', agents_enabled: false })
  const chat = { model: route, messages: [{ role: 'developer', content: 'keep' }, { role: 'system', content: 'client' },
    { role: 'system', content: 'later' }, { role: 'user', content: 'query' }] }
  await post(chat, '/v1/chat/completions')
  assert.deepEqual(requests.at(-1).body.messages, chat.messages.map((row, i) => i === 1 ? { ...row, content: note } : row))
  await post(original)
  assert.equal(requests.at(-1).path, '/v1/chat/completions')
  assert.equal(JSON.stringify(requests.at(-1).body).split(note).length, 2, 'The bridge should receive exactly one copy')

  edit('anthropic-native')
  const msg = { model: route, messages: [{ role: 'user', content: 'query' }], max_tokens: 20,
    system: [{ type: 'text', text: 'client', cache_control: { type: 'ephemeral' } }] }
  await post(msg, '/v1/messages')
  assert.deepEqual(requests.at(-1).body.system, msg.system)
  update({ enabled: true, agents: agent, agents_enabled: true, scope: 'anthropic', mode: 'append' })
  await post(msg, '/v1/messages')
  assert.deepEqual(requests.at(-1).body.system, [...msg.system, { type: 'text', text: agent }])
  await post(msg, '/v1/messages/count_tokens')
  assert.deepEqual(requests.at(-1).body.system, msg.system)

  edit('gemini-native')
  update({ enabled: true, text: note, scope: 'gemini' })
  const google = { contents: [{ role: 'user', parts: [{ text: 'query' }] }], systemInstruction: { parts: [{ text: 'client' }] } }
  const pathGemini = '/v1beta/models/' + route
  await post(google, pathGemini + ':generateContent')
  assert.deepEqual(requests.at(-1).body.systemInstruction.parts, [{ text: note }, { text: 'client' }])
  await post(google, pathGemini + ':countTokens')
  assert.deepEqual(requests.at(-1).body.systemInstruction.parts, google.systemInstruction.parts)
  const count = requests.length
  await post({ ...google, cachedContent: 'fixture' }, pathGemini + ':generateContent', 400)
  assert.equal(requests.length, count)

  edit('custom')
  const paused = update({ ...settings, enabled: false })
  assert(paused.saved && !paused.enabled && editor().text === note)
  await post(original)
  assert.deepEqual(requests.at(-1).body, { ...original, model })
  update(settings)
  await stop()
  active = true
  cli(['start'])
  assert.equal(editor().text, note)
  cli(['add-key', 'fixture 2', base + '/v1', model, 'custom'], keys[1])
  cli(['policy', 'drain'])
  const attempt = requests.length
  blockOnce = () => {}
  await post(original)
  const pair = requests.slice(attempt)
  assert.equal(pair.length, 2)
  assert.notEqual(pair[0].key, pair[1].key)
  for (const call of pair) assert.equal(call.body.instructions, instructions + '\n\nclient')
  // Both accounts must be available, otherwise a missing second attempt
  // could be caused by a cooldown rather than invalidating the prompt.
  for (let i = 0; i < 30 && state().accounts.some(a => a.cooldown); i++) await sleep(100)
  assert(state().accounts.every(a => a.cooldown === 0))
  const last = requests.length
  blockOnce = () => update({})
  await post(original, '/v1/responses', 429)
  assert.equal(requests.length, last + 1, 'Clearing the prompt must invalidate a pending retry')
  assert(!state().prompt.saved && !state().prompt.enabled && !editor().text)
  await post(original)
  assert.deepEqual(requests.at(-1).body, { ...original, model })
  console.log('PASS API instructions • approved text, AGENTS.md, 4 formats, SSE, bridge, 429 rotation, stale retry, restart and removal • ' + requests.length + ' localhost calls')
} finally {
  try {
    if (active) await stop()
  } finally {
    provider.closeAllConnections()
    if (provider.listening) await new Promise(resolve => provider.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
  }
}
