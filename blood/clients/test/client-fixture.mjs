// Shared local-only Responses transport and command runner for real CLI tests.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import { priorSecret } from './backup-vault.mjs'

export const seed = {
  codex: { '.codex/config.toml': '# Додаткові параметри\r\n# ' + priorSecret + '\r\nmodel = "previous"\r\n' },
  opencode: { '.config/opencode/opencode.jsonc': '// Профіль\r\n{"model":"previous/model",}\r\n' },
  claude: { '.claude/settings.json': '{"env":{"KEEP_LOCAL":"ok"}}\n' },
  gemini: { '.gemini/.env': '# Профіль\nKEEP_LOCAL=ok\n', '.gemini/settings.json': '{"model":{"name":"previous"}}\n' },
  qwen: { '.qwen/settings.json': '{"$version":4,"env":{"KEEP_LOCAL":"ok"}}\n' }
}

function reply(body, res, model, marker) {
  const part = { type: 'output_text', text: marker, annotations: [], logprobs: [] }
  const msg = { id: 'msg_' + randomBytes(8).toString('hex'), type: 'message', role: 'assistant', content: [part], status: 'completed' }
  const response = {
    id: 'resp_' + randomBytes(8).toString('hex'), object: 'response', created_at: Math.floor(Date.now() / 1000),
    status: 'completed', model, output: [msg], error: null, incomplete_details: null, tools: [], tool_choice: 'auto',
    parallel_tool_calls: true, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } }
  }
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(response))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  let sequence = 0
  function event(type, payload) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: sequence++, ...payload }) + '\n\n')
  }
  const ix = { item_id: msg.id, output_index: 0, content_index: 0 }
  event('response.created', { response: { ...response, status: 'in_progress', output: [], usage: null } })
  event('response.output_item.added', { output_index: 0, item: { ...msg, status: 'in_progress', content: [] } })
  event('response.content_part.added', { ...ix, part: { ...part, text: '' } })
  event('response.output_text.delta', { ...ix, delta: marker, logprobs: [] })
  event('response.output_text.done', { ...ix, text: marker, logprobs: [] })
  event('response.content_part.done', { ...ix, part })
  event('response.output_item.done', { output_index: 0, item: msg })
  event('response.completed', { response })
  res.end()
}

export function responsesFixture(secrets, model, marker, permitted = [], observe) {
  const seen = []
  let exhausted = -1
  const server = http.createServer(async (req, res) => {
    try {
      const account = secrets.findIndex(secret => req.headers.authorization === 'Bearer ' + secret)
      assert(account >= 0, 'Missing test upstream token')
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model', owned_by: 'fixture' }] }))
        return
      }
      assert(req.method === 'POST' && url.pathname === '/v1/responses', 'Wrong wire protocol')
      req.setEncoding('utf8')
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        assert(raw.length < 4000000, 'Fixture request too large')
      }
      const body = JSON.parse(raw)
      assert(body.model === model || permitted.includes(body.model), 'Alias was not routed to the configured model')
      if (observe) observe(body.model)
      assert(body.input, 'Missing Responses input')
      const limited = exhausted === account
      seen.push({ account, limited, stream: body.stream === true, prompt: body.prompt_cache_key })
      if (limited) {
        exhausted = -1
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' })
        res.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Synthetic account limit' } }))
        return
      }
      reply(body, res, body.model, marker)
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Unexpected fixture request' } }))
    }
  })
  return { server, seen, limit: index => { exhausted = index } }
}

export async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server.address().port
}

export function close(server) {
  return new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  })
}

export function sandboxCommand({ exe, env, session, secrets }) {
  return async function command(args, { input = '', rejection = false } = {}) {
    const child = spawn(exe, args, { env, cwd: session, windowsHide: true, timeout: 45000, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.resume()
    child.stdin.end(input)
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    let data
    try { data = JSON.parse(output) } catch { throw new Error(args[0] + ' produced no valid JSON (exit ' + code + ')') }
    assert([priorSecret, ...secrets].every(secret => !output.includes(secret)), 'Test credential appeared in CLI output')
    assert(!output.includes('cl-api-') && !output.includes('grant_key') && !output.includes('grant_id'), 'Local grant leaked in CLI output')
    if (rejection) assert(!data.ok, 'Expected command to reject the test case')
    else assert(code === 0 && data.ok, args[0] + ' failed: ' + data.message)
    return data
  }
}
