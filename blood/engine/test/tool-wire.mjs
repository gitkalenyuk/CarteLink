// Wire-level fixtures for an actual CLI tool loop. Only the single synthetic
// read operation advertised by our local MCP server can be selected here.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

export const sections = ['north', 'east', 'south', 'west']
export const stages = [
  ['responses', 'custom', '/v1'],
  ['chat', 'custom-compat', '/v1'],
  ['anthropic', 'anthropic-native', '/v1'],
  ['gemini', 'gemini-native', '/v1beta'],
  ['responses', 'custom', '/v1']
]

export function declaration(body, marker, allowedSections = sections) {
  const found = []
  function visit(tool, namespace = '') {
    if (tool.type === 'namespace') {
      for (const child of tool.tools) visit(child, tool.name)
    } else if (tool.function) {
      visit(tool.function)
    } else if (tool.functionDeclarations) {
      for (const child of tool.functionDeclarations) visit(child)
    } else if (tool.description?.includes(marker)) {
      const schema = tool.parameters || tool.parametersJsonSchema || tool.input_schema
      assert.equal(schema?.type, 'object')
      assert.deepEqual(schema.properties?.section?.enum, allowedSections, 'Changed tool argument schema')
      assert(schema.required?.includes('section'))
      assert(tool.name?.includes('read_fixture'), 'Unexpected operation in fixture declaration')
      found.push({ name: tool.name, namespace })
    }
  }
  for (const tool of body.tools || []) visit(tool)
  assert(found.length <= 1, 'Ambiguous fixture tool')
  return found[0]
}

// Normalize only tool calls and results. The actual generated provider
// request must retain both their association and their interleaving.
export function transcript(wire, body) {
  const items = []
  const call = (id, name, args, namespace = '') => {
    items.push({ id, name, namespace, args: typeof args === 'string' ? JSON.parse(args) : args })
  }
  const output = (id, value, name) => items.push({ id, output: JSON.stringify(value), name })
  if (wire === 'responses') {
    for (const part of body.input) {
      if (part.type === 'function_call') call(part.call_id, part.name, part.arguments, part.namespace ?? '')
      if (part.type === 'function_call_output') output(part.call_id, part.output)
    }
  } else if (wire === 'chat') {
    for (const msg of body.messages) {
      for (const fn of msg.tool_calls || []) {
        assert.equal(msg.role, 'assistant')
        call(fn.id, fn.function.name, fn.function.arguments)
      }
      if (msg.role === 'tool') output(msg.tool_call_id, msg.content)
    }
  } else if (wire === 'anthropic') {
    for (const msg of body.messages) {
      for (const part of msg.content) {
        if (part.type === 'tool_use') {
          assert.equal(msg.role, 'assistant')
          call(part.id, part.name, part.input)
        }
        if (part.type === 'tool_result') {
          assert.equal(msg.role, 'user')
          output(part.tool_use_id, part.content)
        }
      }
    }
  } else {
    for (const msg of body.contents) {
      for (const part of msg.parts) {
        if (part.functionCall) {
          const fn = part.functionCall
          assert.equal(msg.role, 'model')
          call(fn.id, fn.name, fn.args)
        }
        if (part.functionResponse) {
          const fn = part.functionResponse
          assert.equal(msg.role, 'user')
          output(fn.id, fn.response, fn.name)
        }
      }
    }
  }
  return items
}

export function sendTool(res, wire, model, tool, callId, section, signature) {
  const id = randomBytes(9).toString('hex')
  const args = { section }
  const raw = JSON.stringify(args)
  const chunks = [raw.slice(0, 5), raw.slice(5, 12), raw.slice(12)]
  const usage = { input_tokens: 31, output_tokens: 9, total_tokens: 40 }
  let sequence = 0
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' })
  const send = (type, fields) => {
    const event = type ? { type, ...fields } : fields
    if (wire === 'responses') event.sequence_number = sequence++
    if (type) res.write('event: ' + type + '\n')
    res.write('data: ' + JSON.stringify(event) + '\n\n')
  }
  const name = tool.name
  if (wire === 'responses') {
    const response = {
      id: 'resp_' + id, object: 'response', model, created_at: Math.floor(Date.now() / 1000),
      output: [], status: 'in_progress', usage: null
    }
    const item = { type: 'function_call', id: 'fc_' + id, status: 'in_progress', call_id: callId, name, arguments: '' }
    if (tool.namespace) item.namespace = tool.namespace
    send('response.created', { response })
    send('response.output_item.added', { output_index: 0, item })
    for (const delta of chunks) {
      send('response.function_call_arguments.delta', { output_index: 0, item_id: item.id, delta })
    }
    send('response.function_call_arguments.done', { output_index: 0, item_id: item.id, arguments: raw })
    item.arguments = raw
    item.status = 'completed'
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response: { ...response, output: [item], status: 'completed', usage } })
  } else if (wire === 'chat') {
    const emit = (delta, reason = null) => send('', {
      id, model, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }]
    })
    emit({ role: 'assistant', tool_calls: [
      { index: 0, id: callId, type: 'function', function: { name, arguments: chunks[0] } }
    ] })
    for (const value of chunks.slice(1)) emit({ tool_calls: [{ index: 0, function: { arguments: value } }] })
    emit({}, 'tool_calls')
    send('', { choices: [], usage: { prompt_tokens: 31, completion_tokens: 9, total_tokens: 40 } })
    res.write('data: [DONE]\n\n')
  } else if (wire === 'anthropic') {
    send('message_start', { message: {
      id, model, role: 'assistant', type: 'message', content: [], stop_reason: null,
      usage: { input_tokens: 31, output_tokens: 0 }
    } })
    send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: callId, name, input: {} } })
    for (const partial_json of chunks) {
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json } })
    }
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } })
    send('message_stop', {})
  } else {
    const part = { functionCall: { id: callId, name, args }, thoughtSignature: signature }
    send('', {
      candidates: [{ index: 0, content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 31, candidatesTokenCount: 9, totalTokenCount: 40 },
      modelVersion: model, responseId: id
    })
  }
  res.end()
}
