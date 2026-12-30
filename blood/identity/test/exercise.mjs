// Real native workers, redirects, token POSTs, profile and local gateway.
// Only the browser launch and remote destinations are replaced by run.mjs.
const assert = (await import('node:assert/strict')).default
const {serveBalance, exerciseBalances} = await import('./balances.mjs')
const {createHash, generateKeyPairSync, randomBytes, verify} = await import('node:crypto')
const {spawn} = await import('node:child_process')
const {once} = await import('node:events')
const {createServer, request} = await import('node:http')
const {join} = await import('node:path')
const {readFile, writeFile} = await import('node:fs/promises')
const {setTimeout: delay} = await import('node:timers/promises')

const id = () => randomBytes(10).toString('hex')
const secrets = new Set()
function secret(prefix) {
  const value = `qa-${prefix}-${id()}`
  secrets.add(value)
  return value
}
function clean(text) {
  for (const value of secrets) assert(!text.includes(value), 'Test value appeared outside its intended exchange')
}
const client = '11111111-2222-4333-8444-555555555555'
const tenant = '11111111-2222-4333-8444-666666666666'
const authority = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`
const project = 'cartelink-lab'
const google = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  client: 'test-qa.apps.googleusercontent.com', project,
  scope: 'https://www.googleapis.com/auth/cloud-platform', path: '/'
}
const providers = {
  openrouter: {
    authorize: 'https://openrouter.ai/auth', token: 'https://openrouter.ai/api/v1/auth/keys',
    base: 'https://openrouter.ai/api/v1', host: 'localhost'
  },
  huggingface: {
    authorize: 'https://huggingface.co/oauth/authorize', token: 'https://huggingface.co/oauth/token',
    base: 'https://router.huggingface.co/v1', client: 'hf-qa', scope: 'inference-api'
  },
  'azure-entra': {
    authorize: authority + '/authorize', token: authority + '/token', client, tenant,
    project: 'sample-azure', model: 'prod-deployment', host: 'localhost', path: '/',
    scope: 'https://cognitiveservices.azure.com/.default offline_access',
    base: 'https://sample-azure.openai.azure.com/openai/v1'
  },
  'gemini-native': {
    ...google, secret: secret('gemini') + '=+/', base: 'https://generativelanguage.googleapis.com/v1beta'
  },
  vertex: {
    ...google, secret: secret('vertex') + '+/=', base: `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/endpoints/openapi`
  }
}
const pending = new Map(), tokens = new Map(), refreshes = new Map()
const seen = {opened: 0, rejected: 0, exchanges: 0, refreshes: 0, modelCalls: 0}
let expected, failure
let vertexService

function authorize(link) {
  const flow = expected
  assert(flow && !flow.uri)
  clean(link)
  const {provider, kind} = flow
  const url = new URL(link)
  assert.equal(url.origin + url.pathname, provider.authorize)
  assert.equal(url.hash + url.username + url.password, '')
  const params = url.searchParams
  assert.equal(new Set(params.keys()).size, params.size)
  assert.equal(params.get('code_challenge_method'), 'S256')
  assert.match(params.get('code_challenge'), /^[a-zA-Z0-9_-]{43}$/)
  assert.match(params.get('state'), /^[0-9a-f]{48}$/)
  assert(!params.has('client_secret') && !params.has('code_verifier'))
  if (kind === 'openrouter') {
    assert.equal(params.get('key_label'), 'CarteLink')
  } else {
    assert.equal(params.get('client_id'), provider.client)
    assert.equal(params.get('response_type'), 'code')
    assert.equal(params.get('scope'), provider.scope)
    if (provider.secret) assert.equal(params.get('access_type'), 'offline')
  }
  const callback = new URL(params.get(kind === 'openrouter' ? 'callback_url' : 'redirect_uri'))
  assert.equal(callback.protocol, 'http:')
  assert.equal(callback.hostname, provider.host ?? '127.0.0.1')
  assert.equal(callback.pathname, provider.path ?? '/callback')
  assert.equal(callback.search + callback.hash + callback.username + callback.password, '')
  assert(Number(callback.port) > 1023)
  flow.state = params.get('state')
  flow.challenge = params.get('code_challenge')
  flow.uri = callback
  secrets.add(flow.state)
  secrets.add(flow.challenge)
  seen.opened++
}

function response(res, status, value) {
  res.writeHead(status, {'Content-Type': 'application/json'})
  res.end(JSON.stringify(value))
}

async function exchange(url, headers, raw, res) {
  const openrouter = url === providers.openrouter.token
  assert(!headers.authorization && !headers.cookie)
  assert(headers['content-type'].startsWith(openrouter ? 'application/json' : 'application/x-www-form-urlencoded'))
  const fields = openrouter ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))
  if (fields.grant_type === 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
    assert(vertexService && url === google.token)
    assert.deepEqual(Object.keys(fields).sort(), ['assertion', 'grant_type'])
    const parts = fields.assertion.split('.')
    assert.equal(parts.length, 3)
    assert(verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')), vertexService.publicKey,
      Buffer.from(parts[2], 'base64url')))
    const [head, claims] = parts.slice(0, 2).map(p => JSON.parse(Buffer.from(p, 'base64url')))
    assert(head.alg === 'RS256' && head.kid === vertexService.keyId)
    assert(claims.iss === vertexService.email && claims.aud === google.token && claims.scope === google.scope)
    assert(!claims.sub && claims.exp - claims.iat === 600)
    secrets.add(fields.assertion)
    vertexService.access = secret('service')
    tokens.set(vertexService.access, vertexService)
    vertexService.refreshCount++
    return response(res, 200, {access_token: vertexService.access, token_type: 'Bearer', expires_in: 3600})
  }
  const refresh = fields.grant_type === 'refresh_token'
  const flow = refresh ? refreshes.get(fields.refresh_token) : pending.get(fields.code)
  assert(flow, 'Code or refresh value unknown or already redeemed')
  const {provider, kind} = flow
  assert.equal(url, provider.token)
  if (refresh) {
    refreshes.delete(fields.refresh_token)
    assert.equal(fields.code, undefined)
    assert.equal(fields.code_verifier, undefined)
    seen.refreshes++
    flow.refreshCount++
    // Give parallel requests time to arrive at the per-account lock.
    await delay(120)
  } else {
    pending.delete(fields.code)
    seen.exchanges++
    assert.match(fields.code_verifier, /^[0-9a-f]{64}$/)
    assert.equal(createHash('sha256').update(fields.code_verifier).digest('base64url'), flow.challenge)
    secrets.add(fields.code_verifier)
    if (openrouter) assert.equal(fields.code_challenge_method, 'S256')
    else {
      assert.equal(fields.grant_type, 'authorization_code')
      assert.equal(fields.redirect_uri, flow.uri.href)
    }
  }
  assert.equal(fields.client_id, provider.client)
  assert.equal(fields.client_secret, provider.secret)
  if (kind === 'azure-entra') assert.equal(fields.scope, provider.scope)
  if (flow.held && !refresh) {
    flow.waiting = true
    await flow.held
  }
  if (refresh && flow.revoked) return response(res, 400, {error:'invalid_grant', error_description:secret('revoked')})
  if (flow.mode === 'error') return response(res, 400, {error_description: secret('error')})
  if (flow.mode === 'bad-type') return response(res, 200,
    {access_token: secret('invalid'), token_type: 'Unsupported', expires_in: 600})
  const access = flow.sameToken ?? secret('access')
  flow.access = access
  if (!flow.sameToken) tokens.set(access, flow)
  if (openrouter) return response(res, 201, {key: access})
  flow.refresh = secret('refresh')
  refreshes.set(flow.refresh, flow)
  response(res, 200, {access_token: access, token_type: 'Bearer', refresh_token: flow.refresh,
    expires_in: !refresh && flow.short ? 91 : 3600})
}

function model(url, headers, raw, res) {
  const token = (headers.authorization || '').slice('Bearer '.length)
  const flow = tokens.get(token)
  assert(flow && token === flow.access && headers.authorization === `Bearer ${token}`)
  assert(!headers['x-api-key'] && !headers['api-key'] && !headers['x-goog-api-key'])
  assert.equal(headers['x-goog-user-project'], flow.kind === 'gemini-native' ? project : undefined)
  clean(raw)
  const data = JSON.parse(raw)
  const {base} = flow.provider
  const content = `ok-${flow.kind}-${flow.refreshCount}`
  seen.modelCalls++
  if (flow.kind === 'gemini-native') {
    assert.equal(url, `${base}/models/${flow.model}:generateContent`)
    assert(data.contents.length > 0)
    response(res, 200, {candidates:[{index: 0, content:{role:'model', parts:[{text:content}]}, finishReason:'STOP'}]})
  } else if (flow.kind === 'azure-entra') {
    assert.equal(url, base + '/responses')
    assert.equal(data.model, flow.model)
    response(res, 200, {id:'resp_qa', object:'response', status:'completed', model:data.model,
      output:[{id:'msg_qa', type:'message', status:'completed', role:'assistant',
        content:[{type:'output_text', text:content, annotations:[]}]}]})
  } else {
    assert.equal(url, base + '/chat/completions')
    assert.equal(data.model, flow.model)
    response(res, 200, {id:'chatcmpl-qa', object:'chat.completion', model:data.model,
      choices:[{index:0, message:{role:'assistant', content}, finish_reason:'stop'}]})
  }
}

export function service(marker) {
  const start = `/${marker}/service/`
  return async (req, res) => {
    try {
      assert(req.method === 'POST' || req.method === 'GET')
      let body = ''
      for await (const part of req) body += part
      if (req.url === `/${marker}/login`) {
        assert.equal(req.method, 'POST')
        authorize(body)
        return response(res, 200, {})
      }
      assert(req.url.startsWith(start))
      const url = decodeURIComponent(req.url.slice(start.length))
      if (req.method === 'GET') return await serveBalance(req, res, url, body)
      if (Object.values(providers).some(x => x.token === url)) await exchange(url, req.headers, body, res)
      else model(url, req.headers, body, res)
    } catch (error) {
      failure ??= error
      response(res, 400, {error:'test'})
    }
  }
}

async function callback(flow, query, expectedStatus = 200) {
  const {uri} = flow
  const req = request({
    hostname: '127.0.0.1', port: Number(uri.port), path: uri.pathname + '?' + query,
    headers: {Host: uri.host}, agent: false, signal: AbortSignal.timeout(6000)
  })
  req.end()
  const [res] = await once(req, 'response')
  let text = ''
  for await (const part of res) text += part
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.headers['referrer-policy'], 'no-referrer')
  assert.equal(res.statusCode, expectedStatus)
  clean(text)
  if (expectedStatus === 400 && !flow.cancelled) seen.rejected++
}

async function until(read, ok) {
  const end = Date.now() + 20000
  while (Date.now() < end) {
    if (failure) throw failure
    const value = await read()
    if (ok(value)) return value
    await delay(65)
  }
  throw new Error(`Timed out in ${expected?.kind} waiting for ${ok}`)
}

// Assert the HTTPS destinations before run.mjs maps them onto this single
// loopback server. Model IDs are deliberately synthetic, not a catalog.
async function regionalVertex({run, ask, state, begin, complete, cwd, initial}) {
  const choice = (code, host, version) => ({
    code, model: 'google/qa-' + code,
    base: 'https://' + host + '/' + version + '/projects/' + project + '/locations/' + code + '/endpoints/openapi'
  })
  const eu = choice('eu', 'aiplatform.eu.rep.googleapis.com', 'v1')
  const us = choice('us', 'aiplatform.us.rep.googleapis.com', 'v1')
  const europe = choice('europe-west3', 'europe-west3-aiplatform.googleapis.com', 'v1beta1')
  const iowa = choice('us-central1', 'us-central1-aiplatform.googleapis.com', 'v1beta1')
  async function move(flow, target) {
    const saved = (await state()).accounts.find(a => a.id === flow.account)
    const args = [flow.account, target.code, target.model]
    const preview = await run(['vertex-region-preview', ...args, saved.vertex_revision])
    assert(preview.detail.includes(target.base) && preview.detail.includes(saved.base))
    assert(preview.snapshot.accounts.some(a => a.id === saved.id && a.base === saved.base))
    await run(['vertex-region-set', flow.account, 'global', target.model, preview.revision], {ok:false})
    const approved = await run(['vertex-region-set', ...args, preview.revision])
    const current = approved.snapshot.accounts.find(a => a.id === flow.account)
    assert.equal(current.base, target.base)
    assert.equal(current.vertex_location, target.code)
    assert.equal(current.model, target.model)
    assert.equal(current.daily_used, saved.daily_used)
    assert.equal(current.grant, saved.grant)
    assert.notEqual(current.vertex_revision, saved.vertex_revision)
    await run(['vertex-region-set', ...args, preview.revision], {ok:false})
    flow.provider = {...flow.provider, base: target.base}
    flow.model = target.model
    await run(['choose', flow.account])
    await ask(flow)
  }
  await move(initial, eu)
  const again = await begin('vertex', {renew:initial.account, regional:eu})
  await complete(again)
  await ask(again)
  const oauth = await begin('vertex', {regional:europe, short:true})
  await complete(oauth)
  assert.notEqual(oauth.account, initial.account)
  await run(['choose', oauth.account])
  await delay(1350)
  await ask(oauth)
  assert.equal(oauth.refreshCount, 1)
  await move(oauth, us)

  const file = join(cwd, 'synthetic-service.json')
  const email = 'regional-test@' + project + '.iam.gserviceaccount.com'
  secrets.add(email)
  for (const rotate of [false, true]) {
    const {publicKey, privateKey} = generateKeyPairSync('rsa', {modulusLength:2048})
    const keyId = randomBytes(20).toString('hex')
    const pem = privateKey.export({format:'pem', type:'pkcs8'}).toString()
    secrets.add(keyId)
    secrets.add(pem.split('\n')[2])
    await writeFile(file, JSON.stringify({type:'service_account', project_id:project, client_email:email,
      private_key_id:keyId, private_key:pem, token_uri:google.token}), {mode:0o600})
    const args = rotate ? [vertexService.account] : [iowa.code, iowa.model]
    const review = await run(['vertex-preview', file, ...args])
    assert(review.detail.includes(iowa.base) && review.detail.includes(iowa.model))
    await run(['vertex-add', file, review.revision, eu.code, eu.model], {ok:false})
    const result = await run(['vertex-add', file, review.revision, ...args])
    const saved = result.snapshot.accounts.find(a => a.oauth_kind === 'vertex-service')
    assert(saved && saved.vertex_location === iowa.code && saved.base === iowa.base && saved.model === iowa.model)
    if (rotate) assert.equal(saved.id, vertexService.account)
    vertexService = {kind:'vertex-service', provider:{base:iowa.base}, account:saved.id, model:iowa.model,
      publicKey, keyId, email, refreshCount:0}
    await run(['choose', saved.id])
    await ask(vertexService)
    assert.equal(vertexService.refreshCount, 1)
  }
}

export async function exercise(exe, env, cwd) {
  async function run(args, {ok = true, input = ''} = {}) {
    const child = spawn(exe, args, {cwd, env, windowsHide: true, timeout: 35000})
    const out = [], err = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    const [exit] = await once(child, 'close')
    if (failure) throw failure
    const text = Buffer.concat(out).toString('utf8')
    clean(text + Buffer.concat(err).toString('utf8'))
    assert(text.trim().startsWith('{'), `${args[0]} returned no state (${exit})`)
    const reply = JSON.parse(text)
    assert.equal(reply.ok, ok, `${args[0]}: ${reply.message}`)
    assert.equal(exit, ok ? 0 : 1)
    return reply
  }
  const state = async () => (await run(['state'])).snapshot
  const wait = () => until(state, s => !s.signing_in)
  async function begin(kind, options = {}) {
    const provider = options.regional ? {...providers[kind], base: options.regional.base} : providers[kind]
    const args = ['identity', kind, `Test ${kind}`]
    if (provider.client) args.push(provider.client)
    if (provider.tenant) args.push(provider.tenant)
    if (provider.project) args.push(provider.project)
    if (provider.model) args.push(provider.model)
    if (options.regional && !options.renew) {
      assert.equal(kind, 'vertex')
      const {code, model, base} = options.regional
      const preview = await run(['vertex-login-preview', ...args.slice(2), code, model])
      assert(preview.detail.includes(base) && preview.detail.includes(model))
      await run([...args, 'global', model, preview.revision], {input: provider.secret, ok: false})
      await run([...args, code, model + 'x', preview.revision], {input: provider.secret, ok: false})
      args.push(code, model, preview.revision)
    }
    const flow = {kind, provider, refreshCount:0, ...options}
    expected = flow
    const renew = ['reauthorize', flow.renew]
    if (flow.renew && options.regional) {
      const current = (await state()).accounts.find(a => a.id === flow.renew)
      await run([...renew, 'stale'], {ok:false})
      renew.push(current.vertex_revision)
    }
    const result = flow.renew ? await run(renew) : await run(args, {input:provider.secret})
    assert(result.snapshot.signing_in)
    await until(() => flow.uri, Boolean)
    return flow
  }
  async function approve(flow) {
    const code = secret('callback') + '=+/'
    pending.set(code, flow)
    await callback(flow, new URLSearchParams({state: flow.state, code}))
  }
  async function complete(flow) {
    await approve(flow)
    const done = await wait()
    if (flow.mode || flow.sameToken) {
      assert(!done.login_ok && done.login_note)
      return done
    }
    assert(done.login_ok, done.login_note)
    const saved = done.accounts.find(a => a.oauth_kind === flow.kind && a.base === flow.provider.base)
    assert(saved && saved.enabled)
    assert.equal(saved.base, flow.provider.base)
    assert.equal(saved.preset, flow.kind)
    assert.equal(saved.id, flow.renew ?? saved.id)
    if (flow.regional) {
      assert.equal(saved.vertex_location, flow.regional.code)
      assert.equal(saved.model, flow.regional.model)
    }
    flow.model = saved.model
    flow.account = saved.id
    return done
  }

  const portServer = createServer()
  portServer.listen(0, '127.0.0.1')
  await once(portServer, 'listening')
  const {port} = portServer.address()
  await new Promise(resolve => portServer.close(resolve))
  const config = join(env.CODEX_HOME, 'config.toml')
  const initial = '# Original client settings\n'
  await writeFile(config, initial, {mode:0o600})
  const flows = []
  let release, access
  async function ask(flow) {
    const r = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
      method:'POST', headers:{authorization:`Bearer ${access}`, 'content-type':'application/json'},
      body:JSON.stringify({model:'cartelink-main', input:'test', stream:false}), signal:AbortSignal.timeout(25000)
    })
    const text = await r.text()
    if (failure) throw failure
    clean(text)
    assert.equal(r.status, 200, `${flow.kind} after ${seen.modelCalls} model calls. ${text}`)
    assert(text.includes(`ok-${flow.kind}-${flow.refreshCount}`), `Unexpected response for ${flow.kind}`)
  }
  try {
    assert.equal((await state()).accounts.length, 0)
    await run(['port', String(port)])
    await run(['reauthorize','not-found'], {ok:false})
    const denied = await begin('huggingface')
    await run(['identity','openrouter','Busy'], {ok:false})
    await callback(denied, `state=${denied.state}&error=access_denied`)
    const refused = await wait()
    assert(!refused.login_ok && !refused.accounts.length && refused.login_note.includes('відхилено'))
    for (const mode of ['bad-type','error']) {
      const result = await complete(await begin('azure-entra', {mode}))
      assert.equal(result.accounts.length, 0)
    }

    // Cancel a request while the token endpoint is still responding. Its
    // worker must never overwrite the new login, even after getting a token.
    const held = new Promise(resolve => { release = resolve })
    const late = await begin('vertex', {held})
    await approve(late)
    await until(() => late.waiting, Boolean)
    await run(['cancel-login'])
    const cancelled = await begin('openrouter')
    release()
    await until(() => late.access, Boolean)
    await delay(180)
    const still = await state()
    assert(still.signing_in && !still.accounts.length)
    await run(['cancel-login'])
    // Wait for the worker checking the ticket to close its own listener.
    cancelled.cancelled = true
    await until(async () => {
      try { await callback(cancelled, 'state=unknown&code=unused', 400); return false }
      catch (err) {
        if (['ECONNRESET','ECONNREFUSED','EPIPE'].includes(err.code)) return true
        throw err
      }
    }, Boolean)

    for (const kind of Object.keys(providers)) {
      if (kind === 'openrouter') await run(['default-scope','pools','shared'])
      const flow = await begin(kind, {short:true})
      if (kind === 'openrouter') await run(['default-scope','shared'], {ok:false})
      for (const invalid of [`state=${denied.state}&code=old`,
        `state=${flow.state}&state=${flow.state}&code=two`, `state=${flow.state}&code=one&error=denied`]) {
        await callback(flow, invalid, 400)
      }
      assert((await state()).signing_in)
      await complete(flow)
      if (kind === 'openrouter') {
        const first = (await state()).accounts.find(a => a.id === flow.account)
        assert(first.pools_only && !first.private_only && !first.active)
        await run(['default-scope','shared','pools'])
        await run(['scope',flow.account,'shared',first.scope_revision])
      }
      flows.push(flow)
    }
    const ids = flows.map(flow => flow.account)
    const same = await complete(await begin('openrouter', {sameToken:flows[0].access}))
    assert.deepEqual(same.accounts.map(a => a.id), ids)
    assert.equal(same.login_ok, false)
    const preview = await run(['preview','codex'])
    await run(['connect','codex',preview.revision])
    const file = await readFile(config, 'utf8')
    clean(file)
    access = file.match(/experimental_bearer_token\s*=\s*"(cl-[0-9a-f]{64})"/)?.[1]
    assert(access)
    await run(['policy','manual'])
    await delay(1350)
    for (const flow of flows) {
      await run(['choose', flow.account])
      await Promise.all([ask(flow), ask(flow), ask(flow)])
      assert.equal(flow.refreshCount, flow.kind === 'openrouter' ? 0 : 1)
    }

    // Login again with the same stored registration and a different
    // authorization grant. Model, order, usage, limits and pins must survive.
    const active = []
    for (const flow of flows) {
      await run(['grant-create', flow.account])
      await run(['daily-limit', flow.account, '123'])
      await run(['rename', flow.account, `Again ${flow.kind}`])
      await run(['model-for', flow.account, 'new-model'])
      const renewed = await begin(flow.kind, {renew: flow.account})
      const result = await complete(renewed)
      assert.deepEqual(result.accounts.map(a => a.id), ids)
      const current = result.accounts.find(a => a.id === flow.account)
      assert.equal(current.name, `Again ${flow.kind}`)
      assert.equal(current.model,'new-model')
      assert.equal(current.daily_limit,123)
      assert.equal(current.daily_used,3)
      assert(current.grant)
      await run(['choose', flow.account])
      await ask(renewed)
      active.push(renewed)
    }

    // A revoked refresh grant cannot reach the model. In drain mode that
    // account is paused, the next one handles the call, and a new browser
    // grant recovers the first without resetting its budget or its pin.
    const rejected = await begin('huggingface', {renew:ids[1], short:true, revoked:true})
    await complete(rejected)
    await run(['policy','drain'])
    await run(['choose',ids[1]])
    await delay(1300)
    const before = seen.modelCalls
    await ask(active[2])
    assert.equal(seen.modelCalls, before + 1)
    const paused = (await state()).accounts
    assert(paused[2].active && !paused[1].active && paused[1].cooldown > 0)
    assert.equal(paused[1].status, 401)
    const recovered = await begin('huggingface', {renew:ids[1]})
    const resolved = (await complete(recovered)).accounts[1]
    assert.equal(resolved.cooldown, 0)
    assert.equal(resolved.daily_used, 4)
    assert(resolved.grant)
    await run(['choose', ids[1]])
    await ask(recovered)
    assert.equal(seen.refreshes, 5)
    assert.equal(seen.modelCalls, 22)
    await run(['policy', 'manual'])
    await regionalVertex({run, ask, state, begin, complete, cwd, initial: active.find(x => x.kind === 'vertex')})
    await run(['undo','codex'])
    assert.equal(await readFile(config,'utf8'), initial)
    await run(['stop'])
    await until(state, s => !s.running && !s.stopping)
    clean((await readFile(join(env.CARTELINK_HOME,'profile.dat'))).toString('latin1'))
    seen.balanceCalls = await exerciseBalances({run, env, router:active[0], secret})
    assert.equal(seen.refreshes, 6)
    assert.equal(seen.modelCalls, 28)
    assert.equal(seen.rejected, 15)
    assert.equal(pending.size, 0)
    if (failure) throw failure
    console.log(JSON.stringify({ok:true, isolated:true, browser:false, registrations:flows.length, ...seen,
      cancelled:true, reauthorized:true, concurrent:true, revokedFailover:true, undo:true, regionalVertex:true}))
  } finally {
    release?.()
    await run(['stop']).catch(() => {})
  }
}
