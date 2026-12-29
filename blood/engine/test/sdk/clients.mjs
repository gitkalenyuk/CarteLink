// Load only the pinned SDKs installed in the disposable worker directory.
// Each method uses a public SDK API. The provider fixtures never invoke code.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'

const model = 'cartelink-main'
const schema = {
  type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false
}
const tool = { name: 'forecast', description: 'Read one value from a test table', parameters: schema, strict: true }
const instruction = 'Використай локальну тестову таблицю.'

// Argument deltas are ordered within one tool call, not across calls.
function deltas() {
  const chunks = new Map()
  return {
    add(index, data) { chunks.set(index, (chunks.get(index) || '') + data) },
    verify(calls) {
      const byIndex = [...chunks].sort(([a], [b]) => a - b).map(([, data]) => JSON.parse(data))
      assert.deepEqual(byIndex, calls.map(call => call.args))
    }
  }
}

export function makeClients(endpoint, apiKey, request) {
  const local = createRequire(path.join(process.cwd(), 'package.json'))
  const load = name => {
    assert(local.resolve(name).startsWith(path.join(process.cwd(), 'node_modules') + path.sep))
    return local(name)
  }
  const { OpenAI } = load('openai')
  const { Anthropic } = load('@anthropic-ai/sdk')
  const { GoogleGenAI } = load('@google/genai')
  const opts = { apiKey, maxRetries: 0, timeout: 8000, fetch: request }
  const openai = new OpenAI({ ...opts, baseURL: endpoint + '/v1' })
  const anthropic = new Anthropic({ ...opts, baseURL: endpoint })
  const google = new GoogleGenAI({
    apiKey, vertexai: false, apiVersion: 'v1beta',
    httpOptions: { baseUrl: endpoint, fetch: request, timeout: 8000, retryOptions: { attempts: 1 } }
  })

  async function catalog() {
    for (const sdk of [openai, anthropic]) {
      const page = await sdk.models.list()
      assert(page.data.some(entry => entry.id === model))
      assert.equal((await sdk.models.retrieve(model)).id, model)
    }
    const models = await google.models.list()
    const ids = []
    for await (const entry of models) ids.push(entry.name)
    assert(ids.includes('models/' + model))
    assert.equal((await google.models.get({ model })).name, 'models/' + model)
  }

  async function responses(prompt, stream, turn) {
    const input = [{ role: 'user', content: prompt }]
    if (turn) input.push(...turn.history, ...turn.calls.map(call => ({
      type: 'function_call_output', call_id: call.id, output: JSON.stringify(call.result)
    })))
    const body = { model, input, instructions: instruction, tools: [{ type: 'function', ...tool }], tool_choice: 'auto', store: false }
    let textDelta = ''
    const args = deltas()
    const reply = stream ? await openai.responses.stream(body)
      .on('response.output_text.delta', event => { textDelta += event.delta })
      .on('response.function_call_arguments.delta', event => args.add(event.output_index, event.delta))
      .finalResponse() : await openai.responses.create(body)
    const calls = reply.output.filter(part => part.type === 'function_call')
      .map(call => ({ name: call.name, id: call.call_id, args: JSON.parse(call.arguments) }))
    if (stream) {
      assert.equal(textDelta, reply.output_text ?? '')
      args.verify(calls)
    }
    assert.equal(reply.status, 'completed')
    return {
      text: reply.output_text ?? '', history: reply.output, calls,
      usage: [reply.usage?.input_tokens, reply.usage?.output_tokens]
    }
  }

  async function chat(prompt, stream, turn, interleaved) {
    const messages = [{ role: 'system', content: instruction }, { role: 'user', content: prompt }]
    if (turn) messages.push(turn.history, ...turn.calls.map(call => ({
      role: 'tool', tool_call_id: call.id, content: JSON.stringify(call.result)
    })))
    const body = { model, messages, tools: [{ type: 'function', function: tool }], tool_choice: 'auto' }
    if (interleaved) {
      // The SDK's strict finalChatCompletion helper closes the previous
      // function on an index change. With interleaved fragments use the
      // public chunk iterator and finish each argument only at tool_calls.
      const byIndex = new Map()
      let reason, usage
      const frames = await openai.chat.completions.create({ ...body, stream: true, stream_options: { include_usage: true } })
      for await (const frame of frames) {
        const choice = frame.choices[0]
        for (const part of choice?.delta?.tool_calls || []) {
          const item = byIndex.get(part.index) || { id: part.id, name: part.function.name, args: '' }
          item.args += part.function.arguments
          byIndex.set(part.index, item)
        }
        if (choice?.finish_reason) reason = choice.finish_reason
        if (frame.usage) usage = [frame.usage.prompt_tokens, frame.usage.completion_tokens]
      }
      assert.equal(reason, 'tool_calls')
      const entries = Array.from(byIndex.values())
      const history = { role: 'assistant', content: null, tool_calls: entries.map(({ id, name, args }) => ({
        id, type: 'function', function: { name, arguments: args }
      })) }
      return { text: '', history, calls: entries.map(call => ({ ...call, args: JSON.parse(call.args) })), usage }
    }
    let textDelta = ''
    const args = deltas()
    const reply = stream ? await openai.chat.completions.stream({ ...body, stream_options: { include_usage: true } })
      .on('content.delta', event => { textDelta += event.delta })
      .on('tool_calls.function.arguments.delta', event => args.add(event.index, event.arguments_delta))
      .finalChatCompletion() : await openai.chat.completions.create(body)
    const { message, finish_reason: reason } = reply.choices[0]
    const calls = (message.tool_calls || []).map(call => ({
      name: call.function.name, id: call.id, args: JSON.parse(call.function.arguments)
    }))
    if (stream) {
      assert.equal(textDelta, message.content ?? '')
      args.verify(calls)
    }
    assert.equal(reason, calls.length ? 'tool_calls' : 'stop')
    return {
      text: message.content ?? '', history: message, calls,
      usage: [reply.usage?.prompt_tokens, reply.usage?.completion_tokens]
    }
  }

  async function messages(prompt, stream, turn) {
    const messages = [{ role: 'user', content: prompt }]
    if (turn) messages.push({ role: 'assistant', content: turn.history }, {
      role: 'user', content: turn.calls.map(call => ({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(call.result) }))
    })
    const body = {
      model, messages, system: instruction, max_tokens: 512,
      tools: [{ name: tool.name, description: tool.description, input_schema: schema }], tool_choice: { type: 'auto' }
    }
    let textDelta = ''
    const args = deltas()
    const reply = stream ? await anthropic.messages.stream(body)
      .on('text', delta => { textDelta += delta })
      .on('streamEvent', event => {
        if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
          args.add(event.index, event.delta.partial_json)
        }
      })
      .finalMessage() : await anthropic.messages.create(body)
    const calls = reply.content.filter(part => part.type === 'tool_use')
      .map(call => ({ name: call.name, id: call.id, args: call.input }))
    const text = reply.content.filter(part => part.type === 'text').map(part => part.text).join('')
    if (stream) {
      assert.equal(textDelta, text)
      args.verify(calls)
    }
    assert.equal(reply.stop_reason, calls.length ? 'tool_use' : 'end_turn')
    return {
      text, history: reply.content, calls,
      usage: [reply.usage?.input_tokens, reply.usage?.output_tokens]
    }
  }

  async function gemini(prompt, stream, turn) {
    const contents = [{ role: 'user', parts: [{ text: prompt }] }]
    if (turn) contents.push({ role: 'model', parts: turn.history }, {
      role: 'user', parts: turn.calls.map(call => ({ functionResponse: { name: call.name, id: call.id, response: call.result } }))
    })
    const config = {
      systemInstruction: instruction,
      tools: [{ functionDeclarations: [{ name: tool.name, description: tool.description, parametersJsonSchema: schema }] }]
    }
    const chunks = stream ? await google.models.generateContentStream({ model, contents, config })
      : [await google.models.generateContent({ model, contents, config })]
    const parts = []
    let stats, reason
    for await (const chunk of chunks) {
      if (chunk.error) throw Object.assign(new Error('Google SDK stream error'), { status: chunk.error.code })
      const candidate = chunk.candidates?.[0]
      if (candidate?.content?.parts) parts.push(...candidate.content.parts)
      if (candidate?.finishReason) reason = candidate.finishReason
      if (chunk.usageMetadata) stats = chunk.usageMetadata
    }
    assert.equal(reason, 'STOP')
    const calls = parts.filter(part => part.functionCall).map(({ functionCall: call }) => ({
      name: call.name, id: call.id, args: call.args
    }))
    return {
      text: parts.map(part => part.text || '').join(''), history: parts, calls,
      usage: [stats?.promptTokenCount, stats?.candidatesTokenCount]
    }
  }
  return { sdk: { responses, chat, anthropic: messages, gemini }, catalog }
}
