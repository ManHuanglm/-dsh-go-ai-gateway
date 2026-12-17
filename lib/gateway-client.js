// HTTP client for the Android-AI-gateway local AI aggregation gateway.
// The gateway is an OpenAI-compatible server on http://127.0.0.1:8790 by default;
// its loopback-only observability endpoints (/v1/credits, /v1/usage, /v1/health,
// /v1/usage/requests, /v1/route) are what this plugin surfaces in DSH.

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8790'

/** Normalize a user-entered base URL: strip trailing slashes and a trailing `/v1`. */
export function normalizeBaseUrl(raw) {
  let u = String(raw ?? '').trim()
  if (u === '') u = DEFAULT_BASE_URL
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(u)) u = `http://${u}`
  u = u.replace(/\/+$/, '')
  u = u.replace(/\/v1$/i, '')
  return u.replace(/\/+$/, '')
}

function authHeaders(apiKey) {
  const key = String(apiKey ?? '').trim()
  return key === '' ? {} : { Authorization: `Bearer ${key}` }
}

/** Turn an error status/body into a short human readable message (zh). */
function describeFailure(status, bodyText, route) {
  const snippet = String(bodyText ?? '').trim().replace(/\s+/g, ' ').slice(0, 180)
  if (status === 401 || status === 403) return `网关拒绝访问（${status}）：检查 API Key 是否正确`
  if (status === 404) return `网关没有这个接口（${status}）${route ? `：${route}` : ''}`
  if (status >= 500) return `网关内部错误（${status}）${snippet ? `：${snippet}` : ''}`
  return `网关返回 ${status}${snippet ? `：${snippet}` : ''}`
}

/**
 * Low level request helper.
 * @returns {Promise<{ok: boolean, status: number, json?: any, text?: string, error?: string}>}
 */
export async function request(baseUrl, path, options = {}) {
  const { apiKey = '', method = 'GET', body, signal, timeoutMs = 8000, raw = false } = options
  const base = normalizeBaseUrl(baseUrl)
  const url = `${base}${path}`
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  let res
  try {
    res = await fetch(url, {
      method,
      headers: {
        Accept: raw ? '*/*' : 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...authHeaders(apiKey),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: combined,
    })
  } catch (error) {
    const name = error?.name ?? ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      // Distinguish caller cancellation from our own timeout.
      if (signal?.aborted) return { ok: false, status: 0, error: '已取消' }
      return { ok: false, status: 0, offline: true, error: `网关没有响应（${base}）` }
    }
    return { ok: false, status: 0, offline: true, error: `连不上网关（${base}）` }
  }
  try {
    if (raw) {
      const text = await res.text()
      if (!res.ok) return { ok: false, status: res.status, text, error: describeFailure(res.status, text, path) }
      return { ok: true, status: res.status, text }
    }
    const text = await res.text()
    let json
    try {
      json = text === '' ? undefined : JSON.parse(text)
    } catch {
      return { ok: false, status: res.status, text, error: `网关返回了无法解析的内容（${res.status}）` }
    }
    if (!res.ok) return { ok: false, status: res.status, json, error: describeFailure(res.status, text, path) }
    return { ok: true, status: res.status, json }
  } catch (error) {
    return { ok: false, status: 0, error: `读取网关响应失败：${error?.message ?? error}` }
  }
}

/** GET /healthz → plain `ok` text. */
export async function healthz(baseUrl, options = {}) {
  const r = await request(baseUrl, '/healthz', { raw: true, timeoutMs: 4000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true }
}

/** GET /v1/credits → provider/account credit snapshot. */
export async function credits(baseUrl, options = {}) {
  const r = await request(baseUrl, '/v1/credits', { timeoutMs: 15000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: r.json ?? null }
}

/** GET /v1/usage → today/total/30-day aggregate stats. */
export async function usage(baseUrl, options = {}) {
  const r = await request(baseUrl, '/v1/usage', { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: r.json ?? null }
}

/** GET /v1/usage/requests?limit=N → recent call records. */
export async function usageRequests(baseUrl, options = {}) {
  const limit = Math.max(1, Math.min(500, Math.trunc(Number(options.limit) || 10)))
  const r = await request(baseUrl, `/v1/usage/requests?limit=${limit}`, { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  const data = Array.isArray(r.json?.data) ? r.json.data : []
  return { ok: true, data }
}

/** GET /v1/health → in-memory provider × model health window snapshot. */
export async function health(baseUrl, options = {}) {
  const r = await request(baseUrl, '/v1/health', { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: r.json ?? null }
}

/** GET /v1/models → OpenAI-shaped model list, filtered by the gateway exposure list. */
export async function models(baseUrl, options = {}) {
  const r = await request(baseUrl, '/v1/models', { timeoutMs: 15000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  const data = Array.isArray(r.json?.data) ? r.json.data : []
  return { ok: true, data }
}

/** GET /v1/route?model=… → candidate route preview (provider order, account availability). */
export async function route(baseUrl, model, options = {}) {
  const m = String(model ?? '').trim()
  if (m === '') return { ok: false, error: '需要模型名' }
  const r = await request(baseUrl, `/v1/route?model=${encodeURIComponent(m)}`, { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: r.json ?? null }
}

/** GET /v1/limit → current key's quota limits (loopback call returns anonymous shape). */
export async function limit(baseUrl, options = {}) {
  const r = await request(baseUrl, '/v1/limit', { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: r.json ?? null }
}

/**
 * POST /v1/chat/completions (non-streaming).
 * @returns {Promise<{ok: boolean, content?: string, model?: string, usage?: any, error?: string}>}
 */
export async function chat(baseUrl, options = {}) {
  const { messages, model = '', temperature, maxTokens, signal, timeoutMs = 120000 } = options
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: 'messages 不能为空' }
  }
  const body = { model, messages, stream: false }
  if (typeof temperature === 'number' && Number.isFinite(temperature)) body.temperature = temperature
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens)) body.max_tokens = Math.trunc(maxTokens)
  const r = await request(baseUrl, '/v1/chat/completions', {
    method: 'POST',
    body,
    signal,
    timeoutMs,
  })
  if (!r.ok) return { ok: false, error: r.error }
  const json = r.json ?? {}
  if (json.error) {
    const msg = typeof json.error === 'string' ? json.error : json.error?.message ?? JSON.stringify(json.error)
    return { ok: false, error: `网关返回错误：${msg}` }
  }
  const choice = Array.isArray(json.choices) ? json.choices[0] : undefined
  const content = choice?.message?.content
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('')
      : ''
  return {
    ok: true,
    content: text,
    model: json.model ?? model,
    usage: json.usage,
    raw: json,
  }
}

const gateway = {
  DEFAULT_BASE_URL,
  normalizeBaseUrl,
  request,
  healthz,
  credits,
  usage,
  usageRequests,
  health,
  models,
  route,
  limit,
  chat,
}

export default gateway
