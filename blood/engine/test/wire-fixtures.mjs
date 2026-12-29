// Synthetic requests contain a completed tool call and its result. Replies
// contain a new call so the test exercises both directions of every adapter.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const task = {
  name: 'forecast',
  description: 'weather',
  parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
}
const previous = { id: 'call_prev', name: task.name, args: { city: 'Київ' } }
const next = { id: 'call_next', name: task.name, args: { city: 'Львів' } }
const system = 'Будь точним.'
const prompt = 'Прогноз завтра.'
const result = 'Сонячно'
const answer = 'Готово.'
const usage = { input_tokens: 31, output_tokens: 7, total_tokens: 38 }
const schema = {
  type: 'object', properties: { summary: { type: 'string' } },
  required: ['summary'], additionalProperties: false
}
const named = { name: 'weather_report', schema, strict: true }

export function requestFor(wire, stream) {
  const model = 'cartelink-main'
  const first = { role: 'user', content: 'Погода?' }
  const last = { role: 'user', content: prompt }
  const fn = { name: previous.name, arguments: JSON.stringify(previous.args) }
  if (wire === 'chat') {
    const call = { id: previous.id, type: 'function', function: fn }
    return ['/v1/chat/completions', {
      model, stream, tools: [{ type: 'function', function: task }], tool_choice: 'auto', max_tokens: 888,
      response_format: { type: 'json_schema', json_schema: named },
      messages: [
        { role: 'system', content: system }, first,
        { role: 'assistant', content: null, tool_calls: [call] },
        { role: 'tool', tool_call_id: previous.id, content: result }, last
      ]
    }]
  }
  if (wire === 'responses') {
    return ['/v1/responses', {
      model, stream, instructions: system, tools: [{ type: 'function', ...task }],
      text: { format: { type: 'json_schema', ...named } },
      tool_choice: 'auto', max_output_tokens: 888,
      input: [
        first, { type: 'function_call', ...fn, call_id: previous.id },
        { type: 'function_call_output', call_id: previous.id, output: result }, last
      ]
    }]
  }
  if (wire === 'anthropic') {
    return ['/v1/messages?beta=true', {
      model, stream, system: [{ type: 'text', text: system }],
      output_config: { format: { type: 'json_schema', schema } },
      tools: [{ name: task.name, description: task.description, input_schema: task.parameters }],
      tool_choice: { type: 'auto' }, max_tokens: 888,
      messages: [
        first,
        { role: 'assistant', content: [{ type: 'tool_use', id: previous.id, name: previous.name, input: previous.args }] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: previous.id, content: result }, { type: 'text', text: prompt }
        ] }
      ]
    }]
  }
  const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent'
  const response = { id: previous.id, name: previous.name, response: { result } }
  return ['/v1beta/models/' + model + ':' + action, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [
      { role: 'user', parts: [{ text: first.content }] },
      { role: 'model', parts: [{ functionCall: previous }] },
      { role: 'user', parts: [{ functionResponse: response }, { text: prompt }] }
    ],
    tools: [{ functionDeclarations: [task] }],
    generationConfig: { maxOutputTokens: 888, responseMimeType: 'application/json', responseJsonSchema: schema }
  }]
}

export function inspectPrompt(body) {
  const payload = JSON.stringify(body)
  for (const marker of [system, prompt, result, previous.id, previous.name, previous.args.city, '888']) {
    assert(payload.includes(marker), 'Missing request value ' + marker)
  }
  assert(JSON.stringify(body.tools).includes('city'), 'Missing function schema')
  const actual = body.input ? body.text?.format?.schema : body.contents
    ? body.generationConfig?.responseJsonSchema : body.output_config
      ? body.output_config.format?.schema : body.response_format?.json_schema?.schema
  assert.deepEqual(actual, schema, 'Structured response schema changed')
}

// A real CLI receives only plain text, never a request to execute a tool.
export function sendProviderReply(wire, stream, res, marker = '') {
  const text = marker || answer
  const id = randomBytes(9).toString('hex')
  let sequence = 0
  const json = data => res.end(JSON.stringify(data))
  const send = (type, fields) => {
    const prefix = type ? 'event: ' + type + '\r\n' : ''
    const data = type ? { type, ...fields } : fields
    if (wire === 'responses') data.sequence_number = sequence++
    res.write(prefix + 'data: ' + JSON.stringify(data) + '\r\n\r\n')
  }
  res.writeHead(200, { 'Content-Type': stream ? 'text/event-stream; charset=utf-8' : 'application/json' })
  const args = JSON.stringify(next.args)
  if (wire === 'chat') {
    const call = { id: next.id, type: 'function', function: { name: next.name, arguments: args } }
    const stats = { prompt_tokens: 31, completion_tokens: 7, total_tokens: 38 }
    if (!stream) {
      const message = { role: 'assistant', content: text }
      if (!marker) message.tool_calls = [call]
      return json({ id, model: 'fixture', object: 'chat.completion', choices: [{ index: 0, message, finish_reason: marker ? 'stop' : 'tool_calls' }], usage: stats })
    }
    const delta = (delta, reason = null) =>
      send('', { id, model: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }] })
    delta({ role: 'assistant', content: text.slice(0, 2) })
    delta({ content: text.slice(2) })
    if (!marker) {
      delta({ tool_calls: [{ index: 0, id: next.id, type: 'function', function: { name: next.name, arguments: args.slice(0, 5) } }] })
      delta({ tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] })
    }
    delta({}, marker ? 'stop' : 'tool_calls')
    send('', { id, model: 'fixture', object: 'chat.completion.chunk', choices: [], usage: stats })
    return res.end('data: [DONE]\n\n')
  }
  if (wire === 'responses') {
    const message = {
      type: 'message', id: 'msg_' + id, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text, annotations: [], logprobs: [] }]
    }
    const call = { type: 'function_call', id: 'fc_1', call_id: next.id, name: next.name, arguments: args }
    const response = { id: 'resp_' + id, object: 'response', model: 'fixture', status: 'completed',
      created_at: Math.floor(Date.now() / 1000), output: marker ? [message] : [message, call], usage }
    if (!stream) return json(response)
    const item = { output_index: 0, content_index: 0, item_id: message.id }
    send('response.created', { response: { ...response, status: 'in_progress', output: [], usage: null } })
    send('response.output_item.added', { output_index: 0, item: { ...message, status: 'in_progress', content: [] } })
    send('response.content_part.added', { ...item, part: { ...message.content[0], text: '' } })
    send('response.output_text.delta', { ...item, delta: text, logprobs: [] })
    send('response.output_text.done', { ...item, text, logprobs: [] })
    send('response.content_part.done', { ...item, part: message.content[0] })
    send('response.output_item.done', { output_index: 0, item: message })
    if (!marker) {
      send('response.output_item.added', { output_index: 1, item: { ...call, arguments: '' } })
      send('response.function_call_arguments.delta', { output_index: 1, item_id: call.id, delta: args })
      send('response.function_call_arguments.done', { output_index: 1, item_id: call.id, arguments: args })
      send('response.output_item.done', { output_index: 1, item: call })
    }
    send('response.completed', { response })
    return res.end()
  }
  if (wire === 'anthropic') {
    const call = { type: 'tool_use', name: next.name, id: next.id, input: next.args }
    const message = {
      id: 'msg_' + id, type: 'message', role: 'assistant', model: 'fixture',
      content: [{ type: 'text', text }], stop_reason: marker ? 'end_turn' : 'tool_use', usage
    }
    if (!marker) message.content.push(call)
    if (!stream) return json(message)
    send('message_start', { message: { ...message, content: [], usage: { input_tokens: 31, output_tokens: 0 }, stop_reason: null } })
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
    send('content_block_stop', { index: 0 })
    if (!marker) {
      send('content_block_start', { index: 1, content_block: { ...call, input: {} } })
      send('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: args } })
      send('content_block_stop', { index: 1 })
    }
    send('message_delta', { delta: { stop_reason: message.stop_reason }, usage: { output_tokens: 7 } })
    send('message_stop', {})
    return res.end()
  }
  const usageMetadata = { promptTokenCount: 31, candidatesTokenCount: 7, totalTokenCount: 38 }
  const toolPart = { functionCall: next, thoughtSignature: 'fixture-signature' }
  const content = { role: 'model', parts: [{ text }] }
  if (!marker) content.parts.push(toolPart)
  const candidate = { index: 0, content, finishReason: 'STOP' }
  if (!stream) return json({ candidates: [candidate], usageMetadata })
  if (marker) {
    send('', { candidates: [candidate], usageMetadata, modelVersion: 'fixture', responseId: id })
    return res.end()
  }
  send('', { candidates: [{ index: 0, content: { role: 'model', parts: [{ text }] } }] })
  send('', { candidates: [{ ...candidate, content: { role: 'model', parts: [toolPart] } }], usageMetadata })
  res.end()
}

export function inspectReply(wire, stream, body) {
  if (wire !== 'gemini') assert(!body.includes('fixture-signature'))
  const frames = stream
    ? body.split(/\r?\n/).filter(x => x.startsWith('data:') && !x.includes('[DONE]')).map(x => JSON.parse(x.slice(5)))
    : [JSON.parse(body)]
  let text = '', id = '', name = '', args = '', input = 0, output = 0
  if (wire === 'responses') {
    const msg = stream ? frames.find(x => x.type === 'response.completed').response : frames[0]
    text = msg.output[0].content[0].text
    id = msg.output[1].call_id
    name = msg.output[1].name
    args = msg.output[1].arguments
    input = msg.usage.input_tokens
    output = msg.usage.output_tokens
    if (stream) assert.equal(frames.filter(x => x.type === 'response.output_text.delta').map(x => x.delta).join(''), answer)
  } else if (wire === 'chat') {
    for (const frame of frames) {
      const delta = stream ? frame.choices[0]?.delta : frame.choices[0]?.message
      text += delta?.content || ''
      for (const call of delta?.tool_calls || []) {
        id = call.id || id
        name = call.function.name || name
        args += call.function.arguments
      }
      if (frame.usage) {
        input = frame.usage.prompt_tokens
        output = frame.usage.completion_tokens
      }
    }
    if (stream) assert(body.includes('data: [DONE]'))
  } else if (wire === 'anthropic') {
    if (stream) {
      for (const frame of frames) {
        if (frame.type === 'message_start') input = frame.message.usage.input_tokens
        if (frame.type === 'content_block_delta') {
          text += frame.delta.text || ''
          args += frame.delta.partial_json || ''
        }
        if (frame.type === 'content_block_start' && frame.content_block.type === 'tool_use') {
          id = frame.content_block.id
          name = frame.content_block.name
        }
        if (frame.type === 'message_delta') {
          output = frame.usage.output_tokens
          input = frame.usage.input_tokens || input
        }
      }
      assert.equal(frames.at(-1).type, 'message_stop')
    } else {
      const msg = frames[0]
      text = msg.content[0].text
      id = msg.content[1].id
      name = msg.content[1].name
      args = JSON.stringify(msg.content[1].input)
      input = msg.usage.input_tokens
      output = msg.usage.output_tokens
    }
  } else {
    for (const frame of frames) {
      for (const part of frame.candidates[0].content.parts) {
        if (part.text) text += part.text
        if (part.functionCall) {
          id = part.functionCall.id
          name = part.functionCall.name
          args = JSON.stringify(part.functionCall.args)
        }
      }
      if (frame.usageMetadata) {
        input = frame.usageMetadata.promptTokenCount
        output = frame.usageMetadata.candidatesTokenCount
      }
    }
  }
  assert.equal(text, answer)
  assert.equal(id, next.id)
  assert.equal(name, next.name)
  assert.deepEqual(JSON.parse(args), next.args)
  assert.equal(input, 31)
  assert.equal(output, 7)
}
