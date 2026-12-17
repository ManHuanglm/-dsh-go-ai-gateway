// OpenAI-compatible LLM adapter for accounts the user adds inside DSH itself.
//
// The plugin owns an account list (baseUrl + apiKey + model ids) and registers
// one provider route per account with the Harness LLM runtime. The adapter
// speaks `/v1/chat/completions` (streaming SSE), so any OpenAI-compatible
// relay can be used directly without the Android AI gateway app.

export const ACCOUNT_PROVIDER_PREFIX = 'aigw-'

/** Provider route id for an account id. Keeps the route stable across restarts. */
export function providerIdOf(accountId) {
  return `${ACCOUNT_PROVIDER_PREFIX}${accountId}`
}

export function accountIdOf(providerId) {
  return String(providerId ?? '').startsWith(ACCOUNT_PROVIDER_PREFIX)
    ? String(providerId).slice(ACCOUNT_PROVIDER_PREFIX.length)
    : ''
}

const MODALITY_IMAGE = ['image', 'text']

function modelInput(modalities) {
  return Array.isArray(modalities) && modalities.includes('image') ? [...MODALITY_IMAGE] : ['text']
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('')
}

/**
 * Convert Harness request messages into OpenAI chat messages.
 * @param {any[]} messages
 * @param {string | undefined} systemText
 * @param {Record<string, boolean>} capabilities
 */
export function toOpenAiMessages(messages, systemText, capabilities = {}) {
  const out = []
  const system = typeof systemText === 'string' && systemText !== '' ? systemText : ''
  if (system !== '') out.push({ role: 'system', content: system })
  const toolNames = new Map()

  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue
    const role = message.role
    const content = Array.isArray(message.content) ? message.content : []

    if (role === 'system' || role === 'developer') {
      const text = content
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
      if (text !== '') out.push({ role: system !== '' ? 'system' : 'developer', content: text })
      continue
    }

    if (role === 'tool') {
      const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
      const name = toolNames.get(toolCallId) ?? 'tool'
      const text = textOf(content)
      out.push({
        role: 'tool',
        tool_call_id: toolCallId,
        ...(name ? { name } : {}),
        content: message.isError === true && text === '' ? 'error' : text,
      })
      continue
    }

    if (role === 'user') {
      if (content.some((b) => b && b.type === 'image')) {
        const parts = []
        for (const block of content) {
          if (!block || typeof block !== 'object') continue
          if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
            parts.push({ type: 'text', text: block.text })
          } else if (block.type === 'image') {
            const attachment = block.attachment ?? {}
            const data = block.data ?? attachment.data
            const mediaType = block.mediaType ?? attachment.mediaType ?? 'image/png'
            if (typeof data === 'string' && data !== '') {
              parts.push({ type: 'image_url', image_url: { url: `data:${mediaType};base64,${data}` } })
            } else if (typeof block.url === 'string' && block.url !== '') {
              parts.push({ type: 'image_url', image_url: { url: block.url } })
            } else {
              parts.push({ type: 'text', text: '[image omitted: the adapter cannot read this attachment]' })
            }
          }
        }
        out.push({ role: 'user', content: parts.length > 0 ? parts : [{ type: 'text', text: '' }] })
      } else {
        const text = textOf(content)
        const hasFile = content.some((b) => b && b.type === 'file')
        out.push({ role: 'user', content: hasFile ? `${text}\n${fileText(content)}`.trim() : text })
      }
      continue
    }

    if (role === 'assistant') {
      const text = textOf(content)
      const calls = content
        .filter((b) => b && b.type === 'tool-call')
        .map((b) => {
          const id = typeof b.id === 'string' && b.id !== '' ? b.id : `call_${Math.random().toString(36).slice(2)}`
          toolNames.set(id, typeof b.name === 'string' ? b.name : 'tool')
          return {
            id,
            type: 'function',
            function: {
              name: typeof b.name === 'string' ? b.name : 'tool',
              arguments: typeof b.arguments === 'string' ? b.arguments : JSON.stringify(b.arguments ?? {}),
            },
          }
        })
      const msg = { role: 'assistant', content: text === '' ? null : text }
      if (calls.length > 0) msg.tool_calls = calls
      if (typeof content.find === 'function') {
        const reasoning = content
          .filter((b) => b && b.type === 'reasoning' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('')
        if (reasoning !== '' && capabilities.reasoning !== false) msg.reasoning_content = reasoning
      }
      out.push(msg)
      continue
    }
  }
  return out
}

function fileText(content) {
  return content
    .filter((b) => b && b.type === 'file')
    .map((b) => {
      const a = b.attachment ?? {}
      return `[file: ${a.name ?? a.attachmentId ?? 'attached file'}${a.mediaType ? ` (${a.mediaType})` : ''}]`
    })
    .join('\n')
}

function toolSchema(tool) {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      parameters: tool.parameters && typeof tool.parameters === 'object' ? tool.parameters : { type: 'object', properties: {} },
    },
  }
}

/**
 * Minimal Harness-compatible adapter. It does NOT inherit the host LlmAdapter
 * class (the host resolves that package from its own node_modules, which an
 * external plugin cannot import); every method the runtime calls is implemented
 * here directly.
 */
export class OwnerAdapter {
  /**
   * @param {{ getAccount: (provider: string) => { id: string, name?: string, baseUrl: string, apiKey?: string, models?: any[], headers?: Record<string,string> } | undefined }} deps
   */
  constructor(deps) {
    this.deps = deps
  }

  providerInfo(provider) {
    const account = this.deps.getAccount(provider)
    return { id: provider, name: account?.name || provider }
  }

  providerRetryPolicy(_provider) {
    return undefined
  }

  async listModels(provider) {
    const account = this.deps.getAccount(provider)
    if (!account) return []
    const models = Array.isArray(account.models) ? account.models : []
    return models
      .filter((m) => m && typeof (m.id ?? m) === 'string' && String(m.id ?? m) !== '')
      .map((m) => {
        const id = typeof m === 'string' ? m : m.id
        return {
          provider,
          id,
          name: typeof m === 'object' && typeof m.name === 'string' && m.name !== '' ? m.name : id,
          ...(m && typeof m === 'object' && m.description ? { description: m.description } : {}),
          inputModalities: modelInput(typeof m === 'object' ? m.input : undefined),
        }
      })
  }

  async resolveModel(provider, model) {
    const account = this.deps.getAccount(provider)
    const configured = Array.isArray(account?.models)
      ? account.models.find((m) => (typeof m === 'string' ? m : m?.id) === model)
      : undefined
    const meta = configured && typeof configured === 'object' ? configured : {}
    const contextWindow = Number(meta.contextWindow ?? meta.context_length ?? 0)
    return {
      provider,
      id: model,
      name: typeof meta.name === 'string' && meta.name !== '' ? meta.name : model,
      inputModalities: modelInput(meta.input ?? (meta.supports_vision === true ? ['image', 'text'] : undefined)),
      ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { context: { contextWindow } } : {}),
    }
  }

  async prepareCall(provider, model, signal) {
    const account = this.deps.getAccount(provider)
    if (!account) throw new Error(`账号 ${provider} 不存在`)
    this.deps.ensureLoaded?.(provider)
    const info = await this.resolveModel(provider, model, signal)
    return {
      model: info,
      stream: (options) => this.streamWith(account, options),
    }
  }

  async *stream(options) {
    const account = this.deps.getAccount(options.provider)
    if (!account) throw new Error(`账号 ${options.provider} 不存在`)
    yield* this.streamWith(account, options)
  }

  async *streamWith(account, options) {
    const signal = options.signal
    const messages = toOpenAiMessages(options.messages, options.system, { reasoning: true })
    const body = {
      model: options.model,
      messages,
      stream: true,
    }
    if (Number.isFinite(options.temperature)) body.temperature = options.temperature
    if (Number.isFinite(options.maxTokens)) body.max_tokens = options.maxTokens
    if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop
    if (Array.isArray(options.tools) && options.tools.length > 0) {
      body.tools = options.tools.map(toolSchema)
      body.tool_choice = 'auto'
    }

    const headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'user-agent': 'deepseek-harness-ai-gateway-plugin/1.0',
      ...(account.apiKey ? { authorization: `Bearer ${account.apiKey}` } : {}),
      ...(account.headers ?? {}),
    }

    let res
    try {
      res = await fetch(`${normalizeBase(account.baseUrl)}/v1/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      })
    } catch (error) {
      throw transportError(error, signal)
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      let detail = text
      try {
        const j = JSON.parse(text)
        detail = j?.error?.message ?? j?.message ?? text
      } catch {}
      throw httpError(res.status, detail, account)
    }

    const contentType = String(res.headers.get('content-type') ?? '')
    if (contentType.includes('application/json')) {
      const json = await res.json().catch(() => null)
      yield* emitFromCompletion(json, options)
      return
    }

    const reader = res.body?.getReader?.()
    if (!reader) {
      const text = await res.text().catch(() => '')
      const json = parseJson(text)
      if (json) { yield* emitFromCompletion(json, options); return }
      throw new Error('网关返回了空响应')
    }

    const decoder = new TextDecoder()
    let buffer = ''
    const state = new StreamState()
    let sawAny = false
    try {
      while (true) {
        if (signal?.aborted) throw abortError()
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, '')
          buffer = buffer.slice(idx + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '' || data === '[DONE]') continue
          const json = parseJson(data)
          if (!json) continue
          sawAny = true
          for (const chunk of state.onChunk(json)) yield chunk
        }
      }
    } catch (error) {
      if (error && error.name === 'AbortError') throw abortError()
      throw transportError(error, signal)
    } finally {
      try { await reader.cancel() } catch {}
    }
    if (!sawAny) throw new Error('网关返回了空响应')
    for (const chunk of state.finish()) yield chunk
  }
}

function normalizeBase(raw) {
  let u = String(raw ?? '').trim()
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(u)) u = `http://${u}`
  return u.replace(/\/+$/, '').replace(/\/v1$/i, '')
}

function parseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

class TransportError extends Error {
  constructor(message, code = 'TRANSPORT') {
    super(message)
    this.name = 'LlmError'
    this.code = code
  }
}

function transportError(error, signal) {
  if (signal?.aborted) return abortError()
  return new TransportError(`上游请求失败：${error?.message ?? error}`, 'TRANSPORT')
}

function abortError() {
  const e = new TransportError('已取消', 'ABORTED')
  e.name = 'AbortError'
  return e
}

function httpError(status, detail, account) {
  const snippet = String(detail ?? '').trim().slice(0, 240)
  const message = status === 401 || status === 403
    ? `上游拒绝认证（${status}）：检查「${account?.name ?? '账号'}」的 API Key。${snippet ? ` ${snippet}` : ''}`
    : status === 404
      ? `上游没有这个接口（404）：检查 Base URL 是否为 OpenAI 兼容地址。${snippet ? ` ${snippet}` : ''}`
      : `上游返回 ${status}${snippet ? `：${snippet}` : ''}`
  const e = new TransportError(message, status === 401 || status === 403 ? 'AUTH' : status === 404 ? 'NO_ADAPTER' : 'PROVIDER_HTTP_ERROR')
  e.status = status
  return e
}

/** Fold OpenAI SSE deltas into Harness StreamChunks (text, reasoning, tool-call, usage, finish). */
class StreamState {
  constructor() {
    this.blocks = []          // { kind: 'text'|'reasoning'|'tool', index, started, text, id, name, args }
    this.byOpenAiIndex = new Map()
    this.nextIndex = 0
    this.finishReason = 'stop'
    this.usage = null
    this.toolCalls = 0
    this.textSeen = false
    this.sawFinish = false
  }

  ensure(kind) {
    const existing = this.blocks.find((b) => b.kind === kind)
    if (existing) return existing
    const block = { kind, index: this.nextIndex++, started: false, text: '', id: '', name: '', args: '' }
    this.blocks.push(block)
    return block
  }

  *start(block) {
    if (block.started) return
    block.started = true
    yield { type: 'block-start', index: block.index, blockType: block.kind === 'tool' ? 'tool-call' : block.kind }
  }

  *onChunk(json) {
    if (json?.error) {
      const msg = json.error.message ?? JSON.stringify(json.error)
      throw new TransportError(`上游错误：${msg}`, 'PROVIDER_HTTP_ERROR')
    }
    const choice = Array.isArray(json?.choices) ? json.choices[0] : undefined
    const delta = choice?.delta ?? {}
    const finish = choice?.finish_reason ?? null
    if (finish) this.finishReason = finish

    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') {
      const block = this.ensure('reasoning')
      yield* this.start(block)
      block.text += delta.reasoning_content
      yield { type: 'reasoning-delta', index: block.index, text: delta.reasoning_content }
    }

    if (typeof delta.content === 'string' && delta.content !== '') {
      const block = this.ensure('text')
      this.textSeen = true
      yield* this.start(block)
      block.text += delta.content
      yield { type: 'text-delta', index: block.index, text: delta.content }
    }

    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const key = Number.isInteger(call.index) ? call.index : 0
      let block = this.byOpenAiIndex.get(key)
      if (!block) {
        block = this.ensure('tool')
        this.byOpenAiIndex.set(key, block)
      }
      if (typeof call.id === 'string' && call.id !== '' && block.id === '') block.id = call.id
      if (call.function && typeof call.function.name === 'string' && call.function.name !== '' && block.name === '') {
        block.name = call.function.name
      }
      if (block.id === '') block.id = `call_${Math.random().toString(36).slice(2, 12)}`
      if (block.name === '') block.name = 'tool'
      const argsDelta = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
      yield* this.start(block)
      if (argsDelta !== '') {
        block.args += argsDelta
        yield { type: 'tool-call-delta', index: block.index, id: block.id, name: block.name, argumentsDelta: argsDelta }
      }
    }

    if (json?.usage && typeof json.usage === 'object') this.usage = json.usage
  }

  *finish() {
    if (this.blocks.length === 0) {
      throw new TransportError('上游返回了空响应', 'EMPTY_RESPONSE')
    }
    for (const block of this.blocks) {
      if (!block.started) yield* this.start(block)
      if (block.kind === 'text') {
        yield { type: 'block-end', index: block.index, block: { type: 'text', text: block.text } }
      } else if (block.kind === 'reasoning') {
        yield { type: 'block-end', index: block.index, block: { type: 'reasoning', text: block.text } }
      } else {
        const id = block.id || `call_${Math.random().toString(36).slice(2, 12)}`
        const args = block.args === '' ? '{}' : block.args
        yield { type: 'block-end', index: block.index, block: { type: 'tool-call', id, name: block.name || 'tool', arguments: args } }
        this.toolCalls += 1
      }
    }
    if (this.usage && typeof this.usage === 'object') {
      const prompt = Number(this.usage.prompt_tokens ?? 0)
      const completion = Number(this.usage.completion_tokens ?? 0)
      const cached = Number(this.usage.prompt_tokens_details?.cached_tokens ?? 0)
      const total = Number(this.usage.total_tokens ?? prompt + completion)
      yield {
        type: 'usage',
        usage: {
          inputTokens: Number.isFinite(prompt) ? prompt : 0,
          outputTokens: Number.isFinite(completion) ? completion : 0,
          totalTokens: Number.isFinite(total) ? total : prompt + completion,
          ...(Number.isFinite(cached) && cached > 0 ? { cacheReadTokens: cached } : {}),
        },
      }
    }
    let kind = 'stop'
    if (this.toolCalls > 0 || this.finishReason === 'tool_calls') kind = 'tool-calls'
    else if (this.finishReason === 'length') kind = 'max-tokens'
    else if (this.finishReason === 'content_filter') {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED', message: '上游因内容策略中止了回复' } } }
      return
    }
    yield { type: 'finish', reason: { kind } }
  }
}

function* emitFromCompletion(json, options) {
  if (!json || typeof json !== 'object') throw new TransportError('上游返回了非 JSON 响应', 'MALFORMED_RESPONSE')
  if (json.error) throw new TransportError(`上游错误：${json.error.message ?? JSON.stringify(json.error)}`, 'PROVIDER_HTTP_ERROR')
  const state = new StreamState()
  const choice = Array.isArray(json.choices) ? json.choices[0] : undefined
  const message = choice?.message ?? {}
  yield* state.onChunk({
    choices: [{
      delta: {
        content: typeof message.content === 'string' ? message.content : '',
        reasoning_content: typeof message.reasoning_content === 'string' ? message.reasoning_content : '',
        tool_calls: Array.isArray(message.tool_calls)
          ? message.tool_calls.map((call, i) => ({ index: i, id: call.id, function: call.function }))
          : [],
      },
      finish_reason: choice?.finish_reason ?? null,
    }],
    usage: json.usage,
  })
  yield* state.finish()
}
