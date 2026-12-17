import gw from './gateway-client.js'

export const name = 'local-ai-gateway'
export const inject = ['tools']

const zhOf = (locale) => !String(locale ?? '').startsWith('en')

const DEFAULTS = { baseUrl: 'http://127.0.0.1:8790', apiKey: '', timeoutSecs: 30 }
const DEFAULT_BASE = 'http://127.0.0.1:8790'

/** Let the DSH runner resolve on device, keeping the pure schema shape for `check.mjs`. */
async function loadConfigSchema() {
  try {
    const { default: Schema } = await import('@deepseek-ai/schemastery')
    return Schema.object({
      baseUrl: Schema.string().default(DEFAULT_BASE),
      apiKey: Schema.string().default(''),
      timeoutSecs: Schema.number().default(30),
    })
  } catch {
    return fallbackConfigSchema()
  }
}

/** Minimal Standard Schema fallback so hosts without schemastery still validate config. */
function fallbackConfigSchema() {
  return {
    '~standard': {
      version: 1,
      vendor: 'local-ai-gateway',
      validate(value) {
        const v = value && typeof value === 'object' ? value : {}
        const baseUrl = v.baseUrl === undefined ? DEFAULT_BASE : v.baseUrl
        const apiKey = v.apiKey === undefined ? '' : v.apiKey
        const timeoutSecs = v.timeoutSecs === undefined ? 30 : v.timeoutSecs
        if (typeof baseUrl !== 'string') return { issues: [{ message: 'baseUrl 必须是字符串', path: ['baseUrl'] }] }
        if (typeof apiKey !== 'string') return { issues: [{ message: 'apiKey 必须是字符串', path: ['apiKey'] }] }
        if (typeof timeoutSecs !== 'number' || !Number.isFinite(timeoutSecs) || timeoutSecs <= 0) {
          return { issues: [{ message: 'timeoutSecs 必须是正数', path: ['timeoutSecs'] }] }
        }
        return { value: { baseUrl, apiKey, timeoutSecs } }
      },
    },
  }
}

export const Config = await loadConfigSchema()

function readConfig(config) {
  return {
    baseUrl: String(config?.baseUrl ?? DEFAULTS.baseUrl),
    apiKey: String(config?.apiKey ?? DEFAULTS.apiKey),
    timeoutSecs: Number.isFinite(Number(config?.timeoutSecs)) ? Math.max(1, Number(config.timeoutSecs)) : DEFAULTS.timeoutSecs,
  }
}

async function gather(cfg, signal) {
  const base = cfg.baseUrl
  const key = cfg.apiKey
  const timeoutMs = cfg.timeoutSecs * 1000
  const probe = await gw.request(base, '/healthz', { timeoutMs: Math.min(timeoutMs, 4000), raw: true, signal })
  if (!probe.ok) {
    return { online: false, base, offlineError: probe.error ?? '连不上网关', fetchedAt: Date.now() }
  }
  const [usage, credits, models] = await Promise.all([
    gw.usage(base, { apiKey: key, timeoutMs, signal }),
    gw.credits(base, { apiKey: key, timeoutMs, signal }),
    gw.models(base, { apiKey: key, timeoutMs, signal }),
  ])
  return { online: true, base, usage, credits, models, fetchedAt: Date.now() }
}

const pct = (value) => {
  const n = Number(value)
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '—'
}

const successRate = (today) => {
  const req = Number(today.requests ?? 0)
  if (req <= 0) return 0
  return (Number(today.success ?? 0) / req) * 100
}

function stripText(snapshot, locale) {
  const zh = zhOf(locale)
  if (!snapshot) return zh ? 'AI 网关：检查中…' : 'AI Gateway: checking…'
  if (snapshot.online !== true) return zh ? 'AI 网关：离线' : 'AI Gateway: offline'
  const today = Number(snapshot.usage?.data?.today?.requests ?? 0)
  return zh ? `AI 网关：在线 · 今日 ${today}` : `AI Gateway: online · ${today} today`
}

function views(cfg, snapshot, locale) {
  const zh = zhOf(locale)
  const title = zh ? 'AI 聚合网关' : 'AI Gateway'
  if (!snapshot) {
    return {
      type: 'stack',
      title,
      children: [{ type: 'callout', text: zh ? '正在检查本机网关…' : 'Checking the local gateway…', tone: 'info' }],
    }
  }
  if (snapshot.online !== true) {
    return {
      type: 'stack',
      title,
      children: [
        { type: 'callout', text: zh ? '连不上本机网关：请先在手机上打开 AI 聚合网关并启动服务。' : 'Cannot reach the local gateway. Start the AI Gateway app on this phone first.', tone: 'warn' },
        { type: 'keyValue', items: [[zh ? '网关地址' : 'Base URL', snapshot.base]] },
        { type: 'actions', items: [{ label: zh ? '重新检查' : 'Recheck', action: 'refresh', icon: 'refresh' }] },
      ],
    }
  }
  const today = snapshot.usage?.data?.today ?? {}
  const total = snapshot.usage?.data?.total ?? {}
  const providers = Array.isArray(snapshot.credits?.data?.providers) ? snapshot.credits.data.providers : []
  const modelCount = Array.isArray(snapshot.models?.data) ? snapshot.models.data.length : 0
  const healthy = providers.filter((p) => Number(p.totalCredits ?? 0) > 0).length
  const rows = providers
    .filter((p) => Number(p.totalCredits ?? 0) > 0 || (Array.isArray(p.accounts) && p.accounts.length > 0))
    .slice(0, 8)
    .map((p) => [
      String(p.displayName ?? p.id ?? '?'),
      p.creditsKnown ? String(p.totalCredits ?? 0) : '—',
      String(Array.isArray(p.accounts) ? p.accounts.length : 0),
    ])
  return {
    type: 'stack',
    title,
    children: [
      { type: 'callout', text: zh ? '网关在线' : 'Gateway is online', tone: 'good' },
      { type: 'metric', label: zh ? '今日请求' : 'Requests today', value: String(today.requests ?? 0), caption: zh ? `成功率 ${pct(successRate(today))}` : `success ${pct(successRate(today))}` },
      { type: 'metric', label: zh ? '今日 Token' : 'Tokens today', value: String(today.total_tokens ?? 0), caption: zh ? `累计 ${String(total.total_tokens ?? 0)}` : `total ${String(total.total_tokens ?? 0)}` },
      {
        type: 'keyValue',
        items: [
          [zh ? '网关地址' : 'Base URL', snapshot.base],
          [zh ? '可用模型' : 'Models', String(modelCount)],
          [zh ? '有余额供应商' : 'Providers with credits', String(healthy)],
        ],
      },
      ...(rows.length > 0 ? [{
        type: 'table',
        columns: [zh ? '供应商' : 'Provider', zh ? '积分' : 'Credits', zh ? '账号' : 'Accounts'],
        rows,
      }] : []),
      { type: 'actions', items: [{ label: zh ? '刷新' : 'Refresh', action: 'refresh', icon: 'refresh' }] },
    ],
  }
}

function snapshotNarrative(snapshot, zh) {
  if (!snapshot) return zh ? '尚无网关数据' : 'No data yet'
  if (snapshot.online !== true) return zh ? `网关离线：${snapshot.offlineError ?? snapshot.base}` : `Offline: ${snapshot.offlineError ?? snapshot.base}`
  const today = snapshot.usage?.data?.today ?? {}
  const total = snapshot.usage?.data?.total ?? {}
  const providers = Array.isArray(snapshot.credits?.data?.providers) ? snapshot.credits.data.providers : []
  const lines = [
    zh ? `网关在线（${snapshot.base}）` : `Gateway online (${snapshot.base})`,
    zh ? `今日：请求 ${today.requests ?? 0}，Token ${today.total_tokens ?? 0}` : `Today: requests ${today.requests ?? 0}, tokens ${today.total_tokens ?? 0}`,
    zh ? `累计：请求 ${total.requests ?? 0}，Token ${total.total_tokens ?? 0}` : `Total: requests ${total.requests ?? 0}, tokens ${total.total_tokens ?? 0}`,
    zh ? `模型 ${Array.isArray(snapshot.models?.data) ? snapshot.models.data.length : 0} 个` : `Models: ${Array.isArray(snapshot.models?.data) ? snapshot.models.data.length : 0}`,
  ]
  for (const p of providers.slice(0, 8)) {
    if (Number(p.totalCredits ?? 0) <= 0 && !(Array.isArray(p.accounts) && p.accounts.length > 0)) continue
    lines.push(`${p.displayName ?? p.id}: ${p.creditsKnown ? p.totalCredits : '—'}`)
  }
  return lines.join('\n')
}

export function apply(ctx, rawConfig) {
  const cfg = readConfig(rawConfig)
  let snapshot = null
  let refreshing = null
  const timeoutMs = cfg.timeoutSecs * 1000

  const refresh = async (signal) => {
    if (refreshing) return refreshing
    refreshing = gather(cfg, signal).then((next) => {
      snapshot = next
      refreshing = null
      return next
    }, (error) => {
      refreshing = null
      throw error
    })
    return refreshing
  }

  // Native dsh-go surface.
  ctx.inject(['dshGo'], (goCtx) => {
    const dshGo = goCtx.dshGo

    dshGo.strip('aigw-strip', (scope, emit, caps) => {
      const locale = caps?.locale ?? 'zh'
      let cancelled = false
      const tick = async () => {
        try {
          await refresh()
        } catch {
          if (!snapshot) snapshot = { online: false, base: cfg.baseUrl, offlineError: '连不上网关' }
        }
        if (!cancelled) emit({ text: stripText(snapshot, locale) })
      }
      void tick()
      const timer = setInterval(() => { void tick() }, 60_000)
      return () => {
        cancelled = true
        clearInterval(timer)
      }
    })

    dshGo.panel('aigw-main', {
      view: (scope, caps) => views(cfg, snapshot, caps?.locale ?? 'zh'),
      data: async (scope, emit, caps) => {
        const locale = caps?.locale ?? 'zh'
        if (!snapshot) {
          emit(views(cfg, null, locale))
          await refresh().catch(() => {})
        }
        emit(views(cfg, snapshot, locale))
        return () => {}
      },
      actions: {
        refresh: (scope, event) => ({
          pending: { label: '重新检查网关', timeoutMs: 10000 },
          result: async (signal) => {
            await refresh(signal).catch(() => {})
            const locale = event?.locale ?? 'zh'
            return { patch: views(cfg, snapshot, locale) }
          },
        }),
      },
    })

    dshGo.on('aigw-refresh', (scope, event) => ({
      pending: { label: '刷新网关', timeoutMs: 15000 },
      result: async (signal) => {
        await refresh(signal).catch(() => {})
        const zh = zhOf(event?.locale)
        if (snapshot?.online) return { toast: zh ? '网关在线，已刷新' : 'Gateway online, refreshed' }
        return { toast: zh ? '网关离线' : 'Gateway offline' }
      },
    }))
  })

  // Host tools. Register lazily so the plugin works even without a tool registry.
  ctx.inject(['tools'], (toolCtx) => {
    const tools = toolCtx.tools
    if (!tools || typeof tools.register !== 'function') return

    const register = (definition) => {
      try {
        return tools.register(definition)
      } catch {
        return () => {}
      }
    }

    const jsonResult = (value) => [{
      type: 'text',
      text: JSON.stringify(value),
    }]

    register({
      name: 'aigw_status',
      description: '查看本机 AI 聚合网关（Android-AI-gateway，http://127.0.0.1:8790）是否在线，并汇总今日/累计用量、模型数与供应商余额。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: { type: 'object', properties: { online: { type: 'boolean' }, summary: { type: 'string' } }, required: ['online', 'summary'] },
        render: (_args, value) => jsonResult(value),
      },
      async execute(_args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const next = await refresh(sig).catch(() => null)
        return { online: next?.online === true, summary: snapshotNarrative(next, true) }
      },
    })

    register({
      name: 'aigw_list_models',
      description: '列出本机 AI 聚合网关暴露的模型（OpenAI 兼容模型列表），返回每个模型的 id、显示名与能力标记。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, count: { type: 'number' }, models: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, provider: { type: 'string' } } } } }, required: ['ok', 'count', 'models'] },
        render: (_args, value) => jsonResult(value),
      },
      async execute(_args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const res = await gw.models(cfg.baseUrl, { apiKey: cfg.apiKey, timeoutMs, signal: sig })
        if (!res.ok) return { ok: false, count: 0, models: [], error: res.error }
        const list = res.data.map((m) => ({
          id: String(m.id ?? ''),
          name: String(m.display_name ?? m.id ?? ''),
          provider: String(m.owned_by ?? ''),
        }))
        return { ok: true, count: list.length, models: list }
      },
    })

    register({
      name: 'aigw_route',
      description: '预览本机 AI 聚合网关对某个模型名的路由候选（供应商顺序、上游模型、是否有可用账号）。',
      parameters: { type: 'object', properties: { model: { type: 'string', description: '模型名，例如 loomy/spark-x2.6 或 gemini-3.8-flash' } }, required: ['model'] },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            error: { type: 'string' },
            requested_model: { type: 'string' },
            provider: { type: 'string' },
            upstream_model: { type: 'string' },
            account_strategy: { type: 'string' },
            candidates: { type: 'array', items: { type: 'object', properties: { provider: { type: 'string' }, upstream_model: { type: 'string' }, has_account: { type: 'boolean' } } } },
          },
          required: ['ok'],
        },
        render: (_args, value) => jsonResult(value),
      },
      async execute(args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const model = String(args?.model ?? '').trim()
        if (model === '') return { ok: false, error: '需要模型名' }
        const res = await gw.route(cfg.baseUrl, model, { apiKey: cfg.apiKey, timeoutMs, signal: sig })
        if (!res.ok) return { ok: false, error: res.error }
        const data = res.data ?? {}
        const candidates = Array.isArray(data.candidates) ? data.candidates : []
        return {
          ok: true,
          requested_model: String(data.requested_model ?? model),
          provider: String(data.provider ?? ''),
          upstream_model: String(data.upstream_model ?? ''),
          account_strategy: String(data.account_strategy ?? ''),
          candidates: candidates.map((c) => ({
            provider: String(c.provider ?? ''),
            upstream_model: String(c.upstream_model ?? ''),
            has_account: c.has_account === true,
          })),
        }
      },
    })

    register({
      name: 'aigw_probe',
      description: '仅检查本机 AI 聚合网关的健康接口 /healthz，返回在线或离线。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: { type: 'object', properties: { online: { type: 'boolean' }, base: { type: 'string' } }, required: ['online'] },
        render: (_args, value) => jsonResult(value),
      },
      async execute(_args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const r = await gw.healthz(cfg.baseUrl, { apiKey: cfg.apiKey, timeoutMs: Math.min(timeoutMs, 4000), signal: sig })
        return { online: r.ok, base: cfg.baseUrl, ...(r.ok ? {} : { error: r.error }) }
      },
    })
  })
}
