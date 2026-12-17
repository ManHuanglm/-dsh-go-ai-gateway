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
  const snippet = String(bodyText ?? '').trim().replace(/\s+/g, ' ').slice(0, 160)
  if (status === 401 || status === 403) return `网关拒绝访问（${status}）：检查 API Key 是否正确`
  if (status === 404) return `网关没有这个接口（${status}）${route ? `：${route}` : ''}`
  if (status >= 500) return `网关内部错误（${status}）${snippet ? `：${snippet}` : ''}`
  return `网关返回 ${status}${snippet ? `：${snippet}` : ''}`
}

/**
 * Low level request helper.
 * @returns {Promise<{ok: boolean, status: number, json?: any, text?: string, error?: string, offline?: boolean}>}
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
      if (signal?.aborted) return { ok: false, status: 0, error: '已取消' }
      return { ok: false, status: 0, offline: true, error: `网关没有响应（${base}）` }
    }
    return { ok: false, status: 0, offline: true, error: `连不上网关（${base}）` }
  }
  try {
    const text = await res.text()
    if (raw) {
      if (!res.ok) return { ok: false, status: res.status, text, error: describeFailure(res.status, text, path) }
      return { ok: true, status: res.status, text }
    }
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
  return r.ok ? { ok: true } : { ok: false, error: r.error }
}

/** GET /v1/credits[?refresh=true] → provider/account credit snapshot. */
export async function credits(baseUrl, options = {}) {
  const refresh = options.refresh === true ? '?refresh=true' : ''
  const r = await request(baseUrl, `/v1/credits${refresh}`, { timeoutMs: 20000, ...options })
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
  const limit = Math.max(1, Math.min(500, Math.trunc(Number(options.limit) || 20)))
  const r = await request(baseUrl, `/v1/usage/requests?limit=${limit}`, { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: Array.isArray(r.json?.data) ? r.json.data : [] }
}

/** GET /v1/models → OpenAI-shaped model list, filtered by the gateway exposure list. */
export async function models(baseUrl, options = {}) {
  const r = await request(baseUrl, '/v1/models', { timeoutMs: 15000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: Array.isArray(r.json?.data) ? r.json.data : [] }
}

/** GET /v1/route?model=… → candidate route preview (provider order, account availability). */
export async function route(baseUrl, model, options = {}) {
  const m = String(model ?? '').trim()
  if (m === '') return { ok: false, error: '需要模型名' }
  const r = await request(baseUrl, `/v1/route?model=${encodeURIComponent(m)}`, { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: r.json ?? null }
}

/** GET /v1/health → queue/store/model health snapshot (loopback only). */
export async function health(baseUrl, options = {}) {
  const r = await request(baseUrl, '/v1/health', { timeoutMs: 8000, ...options })
  if (!r.ok) return { ok: false, error: r.error }
  return { ok: true, data: r.json ?? null }
}

const gateway = { DEFAULT_BASE_URL, normalizeBaseUrl, request, healthz, credits, usage, usageRequests, models, route, health }

export default gateway