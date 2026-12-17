import gw from './gateway-client.js'

export const name = 'dsh-go-ai-gateway'
export const inject = ['tools']

const DEFAULTS = { baseUrl: 'http://127.0.0.1:8790', apiKey: '', timeoutSecs: 30, recordLimit: 20 }

/** Load the host's schemastery when present; fall back to a plain Standard Schema. */
async function loadConfigSchema() {
  try {
    const { default: Schema } = await import('@deepseek-ai/schemastery')
    return Schema.object({
      baseUrl: Schema.string().default(DEFAULTS.baseUrl),
      apiKey: Schema.string().default(''),
      timeoutSecs: Schema.number().default(DEFAULTS.timeoutSecs),
      recordLimit: Schema.number().default(DEFAULTS.recordLimit),
    })
  } catch {
    return {
      '~standard': {
        version: 1,
        vendor: 'local-ai-gateway',
        validate(value) {
          const v = value && typeof value === 'object' ? value : {}
          const num = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d)
          return {
            value: {
              baseUrl: typeof v.baseUrl === 'string' ? v.baseUrl : DEFAULTS.baseUrl,
              apiKey: typeof v.apiKey === 'string' ? v.apiKey : '',
              timeoutSecs: Math.max(1, num(v.timeoutSecs, DEFAULTS.timeoutSecs)),
              recordLimit: Math.max(1, Math.min(100, num(v.recordLimit, DEFAULTS.recordLimit))),
            },
          }
        },
      },
    }
  }
}

export const Config = await loadConfigSchema()

function readConfig(config) {
  const num = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d)
  return {
    baseUrl: String(config?.baseUrl ?? DEFAULTS.baseUrl),
    apiKey: String(config?.apiKey ?? DEFAULTS.apiKey),
    timeoutSecs: Math.max(1, num(config?.timeoutSecs, DEFAULTS.timeoutSecs)),
    recordLimit: Math.max(1, Math.min(100, num(config?.recordLimit, DEFAULTS.recordLimit))),
  }
}

// ------------------------------------------------------------------ formatting

const nf = (n) => Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US') : '—'
const pct = (v) => Number.isFinite(Number(v)) ? `${Number(v).toFixed(1)}%` : '—'
const successRate = (s) => {
  const req = Number(s?.requests ?? 0)
  return req > 0 ? (Number(s.success ?? 0) / req) * 100 : 0
}
const hhmm = (ms) => {
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return '—'
  const d = new Date(n + 8 * 3600_000) // gateway runs on Asia/Shanghai in this app
  const p = (x) => String(x).padStart(2, '0')
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
}
const capsOf = (m) => {
  const tags = []
  if (m.supports_reasoning) tags.push('推理')
  if (m.supports_tools) tags.push('工具')
  if (m.supports_vision) tags.push('看图')
  if (m.supports_audio) tags.push('音频')
  return tags.join('/')
}

// ------------------------------------------------------------------ data gathering

function makeState(cfg) {
  return {
    cfg,
    status: null,   // { online, base, error, at }
    usage: null,    // /v1/usage payload
    models: null,   // /v1/models data array
    credits: null,  // /v1/credits payload
    records: null,  // /v1/usage/requests data array
    route: null,    // last route preview
    loading: {},
  }
}

async function ensureStatus(state, signal) {
  const t = Math.min(state.cfg.timeoutSecs * 1000, 4000)
  const r = await gw.healthz(state.cfg.baseUrl, { apiKey: state.cfg.apiKey, timeoutMs: t, signal })
  state.status = r.ok
    ? { online: true, base: state.cfg.baseUrl, at: Date.now() }
    : { online: false, base: state.cfg.baseUrl, error: r.error, at: Date.now() }
  return state.status.online
}

async function loadUsage(state, signal) {
  const r = await gw.usage(state.cfg.baseUrl, { apiKey: state.cfg.apiKey, timeoutMs: state.cfg.timeoutSecs * 1000, signal })
  if (r.ok) state.usage = r.data
  return r.ok
}

async function loadModels(state, signal) {
  const r = await gw.models(state.cfg.baseUrl, { apiKey: state.cfg.apiKey, timeoutMs: state.cfg.timeoutSecs * 1000, signal })
  if (r.ok) state.models = r.data
  return r.ok
}

async function loadCredits(state, { refresh = false, signal } = {}) {
  const r = await gw.credits(state.cfg.baseUrl, {
    apiKey: state.cfg.apiKey,
    refresh,
    timeoutMs: Math.max(state.cfg.timeoutSecs * 1000, 20000),
    signal,
  })
  if (r.ok) state.credits = r.data
  return r.ok
}

async function loadRecords(state, signal) {
  const r = await gw.usageRequests(state.cfg.baseUrl, {
    apiKey: state.cfg.apiKey,
    limit: state.cfg.recordLimit,
    timeoutMs: state.cfg.timeoutSecs * 1000,
    signal,
  })
  if (r.ok) state.records = r.data
  return r.ok
}

// ------------------------------------------------------------------ panel data

function overviewData(state) {
  const s = state.status
  const usage = state.usage ?? {}
  const today = usage.today ?? {}
  const total = usage.total ?? {}
  const modelCount = Array.isArray(state.models) ? state.models.length : 0
  // Every bound key must exist on every push: the app dereferences resolved
  // bindings and a missing key reaches it as null.
  const blank = {
    status: '正在检查本机网关…',
    statusTone: 'info',
    base: state.cfg.baseUrl,
    todayRequests: '—',
    todayTokens: '—',
    successRate: '—',
    totalRequests: '—',
    totalTokens: '—',
    models: '—',
  }
  if (!s) return blank
  if (!s.online) {
    return {
      ...blank,
      status: `连不上网关：${s.error ?? '请先在手机上启动 AI 聚合网关'}`,
      statusTone: 'warn',
    }
  }
  return {
    status: '网关在线',
    statusTone: 'good',
    base: s.base,
    todayRequests: nf(today.requests ?? 0),
    todayTokens: nf(today.total_tokens ?? 0),
    successRate: pct(successRate(today)),
    totalRequests: nf(total.requests ?? 0),
    totalTokens: nf(total.total_tokens ?? 0),
    models: modelCount > 0 ? String(modelCount) : '—',
  }
}

function providersData(state) {
  const providers = Array.isArray(state.credits?.providers) ? state.credits.providers : []
  const items = providers
    .filter((p) => Array.isArray(p.accounts) ? p.accounts.length > 0 : Number(p.totalCredits ?? 0) > 0)
    .map((p) => {
      const accounts = Array.isArray(p.accounts) ? p.accounts : []
      const details = accounts
        .slice(0, 3)
        .map((a) => `${a.nickname || a.uid}: ${a.creditsKnown ? nf(a.credits) : '—'}`)
        .join(' · ')
      const more = accounts.length > 3 ? ` 等 ${accounts.length} 个` : ''
      return {
        title: String(p.displayName ?? p.id ?? '?'),
        subtitle: accounts.length > 0
          ? `${accounts.length} 个账号 · ${details}${more}`
          : '无账号',
        trailing: p.creditsKnown ? nf(p.totalCredits) : '—',
        icon: 'coin',
        tone: Number(p.totalCredits ?? 0) > 0 ? 'good' : 'muted',
      }
    })
  const totalCredits = state.credits?.totalCredits ?? 0
  const accounts = providers.reduce((n, p) => n + (Array.isArray(p.accounts) ? p.accounts.length : 0), 0)
  return {
    summary: state.credits
      ? `合计 ${nf(totalCredits)} 积分 · ${accounts} 个账号 · ${items.length} 个供应商`
      : '还没有额度数据（点「刷新额度」向各上游查询）',
    note: '账号要在手机上的 AI 聚合网关里登录；这里显示额度、可用状态与账号明细。',
    items,
  }
}

function modelsData(state) {
  const models = Array.isArray(state.models) ? state.models : []
  const items = models.slice(0, 60).map((m) => {
    const id = String(m.id ?? '')
    const ctx = Number(m.context_length ?? 0)
    const caps = capsOf(m)
    return {
      title: id,
      subtitle: `${String(m.display_name ?? id)} · ${String(m.owned_by ?? '')}${ctx > 0 ? ` · ${nf(ctx)} 上下文` : ''}`,
      trailing: caps || '文本',
      icon: 'model',
      tone: 'muted',
    }
  })
  const route = state.route
  const routeItems = route
    ? [
        ['请求模型', String(route.requested_model ?? '')],
        ['首选供应商', String(route.provider ?? '')],
        ['上游模型', String(route.upstream_model ?? '')],
        ['候选', (route.candidates ?? []).map((c) => `${c.provider}/${c.upstream_model}${c.has_account ? '' : '（无号）'}`).join('、') || '—'],
        ['选号策略', String(route.account_strategy ?? '')],
      ]
    : [['路由预览', '在输入框里输入模型名，再点「路由预览」']]
  return {
    summary: models.length > 0 ? `共 ${models.length} 个模型（按网关开放名单展示）` : '还没有模型数据',
    items,
    route: routeItems,
  }
}

function recordsData(state) {
  const records = Array.isArray(state.records) ? state.records : []
  const today = state.usage?.today ?? {}
  const items = records.map((r) => {
    const ok = String(r.status) === 'SUCCESS'
    const tokens = `${nf(r.prompt_tokens)}→${nf(r.completion_tokens)} token`
    const err = r.error ? ` · ${String(r.error).slice(0, 60)}` : ''
    return {
      title: `${hhmm(r.started_at)} · ${String(r.model ?? '')}`,
      subtitle: `${ok ? '成功' : String(r.status)} · ${tokens} · ${r.first_byte_ms >= 0 ? `${r.first_byte_ms}ms 首字` : '无首字'}${err}`,
      trailing: `${nf(r.duration_ms)}ms`,
      icon: ok ? 'check' : 'warning',
      tone: ok ? 'good' : 'bad',
    }
  })
  return {
    summary: records.length > 0
      ? `最近 ${records.length} 条 · 今日 ${nf(today.requests ?? 0)} 次 / ${nf(today.total_tokens ?? 0)} token`
      : '还没有调用记录（网关记录每次请求）',
    items,
  }
}

// ------------------------------------------------------------------ views

const VIEW = {
  overview: {
    type: 'stack',
    title: 'AI 聚合网关',
    children: [
      { type: 'callout', text: { $: 'data.status' }, tone: { $: 'data.statusTone' } },
      { type: 'metric', label: '今日请求', value: { $: 'data.todayRequests' }, caption: { $: 'data.successRate' } },
      { type: 'metric', label: '今日 Token', value: { $: 'data.todayTokens' } },
      { type: 'keyValue', items: [
        ['网关地址', { $: 'data.base' }],
        ['可用模型', { $: 'data.models' }],
        ['累计请求', { $: 'data.totalRequests' }],
        ['累计 Token', { $: 'data.totalTokens' }],
      ] },
      { type: 'actions', items: [{ label: '刷新', action: 'refresh', icon: 'refresh' }] },
    ],
  },
  providers: {
    type: 'stack',
    title: '供应商与额度',
    children: [
      { type: 'callout', text: { $: 'data.note' }, tone: 'info' },
      { type: 'text', text: { $: 'data.summary' } },
      { type: 'list', items: { $: 'data.items' } },
      { type: 'actions', items: [{ label: '刷新额度', action: 'refreshCredits', icon: 'refresh' }] },
    ],
  },
  models: {
    type: 'stack',
    title: '网关模型',
    children: [
      { type: 'text', text: { $: 'data.summary' } },
      { type: 'keyValue', items: { $: 'data.route' } },
      { type: 'list', items: { $: 'data.items' } },
      { type: 'actions', items: [{ label: '刷新', action: 'refresh', icon: 'refresh' }] },
    ],
  },
  records: {
    type: 'stack',
    title: '调用记录',
    children: [
      { type: 'text', text: { $: 'data.summary' } },
      { type: 'list', items: { $: 'data.items' } },
      { type: 'actions', items: [{ label: '刷新', action: 'refresh', icon: 'refresh' }] },
    ],
  },
}

// ------------------------------------------------------------------ plugin

export function apply(ctx, rawConfig) {
  const state = makeState(readConfig(rawConfig))
  const cfg = state.cfg
  const timeoutMs = cfg.timeoutSecs * 1000

  const refreshAll = async (signal) => {
    const online = await ensureStatus(state, signal)
    if (!online) return false
    await Promise.all([
      loadUsage(state, signal).catch(() => false),
      loadModels(state, signal).catch(() => false),
    ])
    return true
  }

  // Native dsh-go surface. Every id below is declared in package.json -> dshGo.
  ctx.inject(['dshGo'], (goCtx) => {
    const dshGo = goCtx.dshGo

    // Input-box strip: one line summary, refreshed every minute.
    dshGo.strip('aigw-strip', (scope, emit, caps) => {
      let stopped = false
      const tick = async () => {
        await refreshAll().catch(() => {})
        if (stopped) return
        const s = state.status
        if (!s) emit({ text: 'AI 网关：检查中…' })
        else if (!s.online) emit({ text: 'AI 网关：离线' })
        else emit({ text: `AI 网关：在线 · 今日 ${nf(state.usage?.today?.requests ?? 0)} 次` })
      }
      void tick()
      const timer = setInterval(() => { void tick() }, 60_000)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    })

    // Overview panel.
    dshGo.panel('aigw-overview', {
      view: VIEW.overview,
      data: (scope, emit) => {
        let stopped = false
        const push = () => { if (!stopped) emit(overviewData(state)) }
        push()
        const tick = async () => {
          await refreshAll().catch(() => {})
          push()
        }
        void tick()
        const timer = setInterval(() => { void tick() }, 30_000)
        return () => { stopped = true; clearInterval(timer) }
      },
      actions: {
        refresh: () => ({
          pending: { label: '刷新网关', timeoutMs: 15000 },
          result: async (signal) => {
            await refreshAll(signal).catch(() => {})
            return { patch: overviewData(state) }
          },
        }),
      },
    })

    // Providers & credits panel.
    dshGo.panel('aigw-providers', {
      view: VIEW.providers,
      data: (scope, emit) => {
        let stopped = false
        const push = () => { if (!stopped) emit(providersData(state)) }
        push()
        const tick = async () => {
          await ensureStatus(state).catch(() => {})
          await loadCredits(state).catch(() => {})
          push()
        }
        void tick()
        const timer = setInterval(() => { void tick() }, 300_000)
        return () => { stopped = true; clearInterval(timer) }
      },
      actions: {
        refreshCredits: () => ({
          pending: { label: '查询各上游额度', timeoutMs: 30000 },
          result: async (signal) => {
            await loadCredits(state, { refresh: true, signal }).catch(() => {})
            return { patch: providersData(state) }
          },
        }),
        refresh: () => ({
          pending: { label: '刷新供应商', timeoutMs: 20000 },
          result: async (signal) => {
            await loadCredits(state, { signal }).catch(() => {})
            return { patch: providersData(state) }
          },
        }),
      },
    })

    // Models panel.
    dshGo.panel('aigw-models', {
      view: VIEW.models,
      data: (scope, emit) => {
        let stopped = false
        const push = () => { if (!stopped) emit(modelsData(state)) }
        push()
        const tick = async () => {
          await ensureStatus(state).catch(() => {})
          await loadModels(state).catch(() => {})
          push()
        }
        void tick()
        const timer = setInterval(() => { void tick() }, 120_000)
        return () => { stopped = true; clearInterval(timer) }
      },
      actions: {
        refresh: () => ({
          pending: { label: '刷新模型', timeoutMs: 20000 },
          result: async (signal) => {
            await loadModels(state, signal).catch(() => {})
            return { patch: modelsData(state) }
          },
        }),
      },
    })

    // Call records panel.
    dshGo.panel('aigw-records', {
      view: VIEW.records,
      data: (scope, emit) => {
        let stopped = false
        const push = () => { if (!stopped) emit(recordsData(state)) }
        push()
        const tick = async () => {
          await ensureStatus(state).catch(() => {})
          await Promise.all([
            loadUsage(state).catch(() => {}),
            loadRecords(state).catch(() => {}),
          ])
          push()
        }
        void tick()
        const timer = setInterval(() => { void tick() }, 20_000)
        return () => { stopped = true; clearInterval(timer) }
      },
      actions: {
        refresh: () => ({
          pending: { label: '刷新记录', timeoutMs: 12000 },
          result: async (signal) => {
            await Promise.all([
              loadUsage(state, signal).catch(() => {}),
              loadRecords(state, signal).catch(() => {}),
            ])
            return { patch: recordsData(state) }
          },
        }),
      },
    })

    // Composer capsule: refresh, and route preview from the composer draft.
    dshGo.on('aigw-refresh', () => ({
      pending: { label: '刷新网关', timeoutMs: 15000 },
      result: async (signal) => {
        const online = await refreshAll(signal).catch(() => false)
        if (!online) return { toast: '网关离线，请先在手机上启动 AI 聚合网关' }
        const today = state.usage?.today?.requests ?? 0
        return { toast: `网关在线 · 今日 ${nf(today)} 次请求` }
      },
    }))

    dshGo.on('aigw-route', (scope) => {
      const model = String(scope.draft ?? '').trim()
      if (model === '') return { toast: '先在输入框里写模型名' }
      return {
        pending: { label: '预览路由', timeoutMs: 10000 },
        result: async (signal) => {
          const r = await gw.route(cfg.baseUrl, model, { apiKey: cfg.apiKey, timeoutMs, signal })
          if (!r.ok) return { toast: r.error ?? '路由预览失败' }
          state.route = r.data
          const data = r.data ?? {}
          const candidates = (data.candidates ?? [])
            .map((c) => `${c.provider}/${c.upstream_model}${c.has_account ? '' : '（无号）'}`)
            .join('\n')
          return {
            insert: `${data.requested_model}\n首选：${data.provider}/${data.upstream_model}\n候选：\n${candidates}\n选号：${data.account_strategy}`.slice(0, 2000),
          }
        },
      }
    })
  })

  // Host tools: let the agent inspect the gateway directly.
  ctx.inject(['tools'], (toolCtx) => {
    const tools = toolCtx.tools
    if (!tools || typeof tools.register !== 'function') return
    const register = (definition) => {
      try { return tools.register(definition) } catch { return () => {} }
    }
    const text = (value) => [{ type: 'text', text: JSON.stringify(value) }]

    register({
      name: 'aigw_status',
      description: '查看本机 AI 聚合网关（Android-AI-gateway）是否在线，并汇总今日/累计用量、模型数与供应商额度。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: { type: 'object', properties: { online: { type: 'boolean' }, summary: { type: 'string' } }, required: ['online', 'summary'] },
        render: (_a, v) => text(v),
      },
      async execute(_args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const online = await refreshAll(sig).catch(() => false)
        if (!online) return { online: false, summary: `网关离线：${state.status?.error ?? cfg.baseUrl}` }
        const today = state.usage?.today ?? {}
        const total = state.usage?.total ?? {}
        const models = Array.isArray(state.models) ? state.models.length : 0
        return {
          online: true,
          summary: `网关在线（${cfg.baseUrl}）\n今日：${today.requests ?? 0} 次 / ${today.total_tokens ?? 0} token\n累计：${total.requests ?? 0} 次 / ${total.total_tokens ?? 0} token\n模型：${models} 个`,
        }
      },
    })

    register({
      name: 'aigw_probe',
      description: '只探测网关健康接口 /healthz，返回在线或离线。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: { type: 'object', properties: { online: { type: 'boolean' }, base: { type: 'string' }, error: { type: 'string' } }, required: ['online'] },
        render: (_a, v) => text(v),
      },
      async execute(_args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(4000)
        const r = await gw.healthz(cfg.baseUrl, { apiKey: cfg.apiKey, timeoutMs: 4000, signal: sig })
        return { online: r.ok, base: cfg.baseUrl, ...(r.ok ? {} : { error: r.error }) }
      },
    })

    register({
      name: 'aigw_list_models',
      description: '列出网关通过 /v1/models 暴露的模型（含供应商、上下文长度与能力标记）。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'number' },
            models: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, provider: { type: 'string' }, context_length: { type: 'number' }, capabilities: { type: 'string' } } } },
            error: { type: 'string' },
          },
          required: ['ok', 'count', 'models'],
        },
        render: (_a, v) => text(v),
      },
      async execute(_args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const r = await gw.models(cfg.baseUrl, { apiKey: cfg.apiKey, timeoutMs, signal: sig })
        if (!r.ok) return { ok: false, count: 0, models: [], error: r.error }
        const list = r.data.map((m) => ({
          id: String(m.id ?? ''),
          name: String(m.display_name ?? m.id ?? ''),
          provider: String(m.owned_by ?? ''),
          context_length: Number(m.context_length ?? 0),
          capabilities: capsOf(m),
        }))
        return { ok: true, count: list.length, models: list }
      },
    })

    register({
      name: 'aigw_route',
      description: '预览网关对某个模型名的路由：首选供应商、上游模型名、候选顺序与是否有可用账号。',
      parameters: { type: 'object', properties: { model: { type: 'string', description: '模型名，例如 loomy/spark-x2.6' } }, required: ['model'] },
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
        render: (_a, v) => text(v),
      },
      async execute(args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const model = String(args?.model ?? '').trim()
        if (model === '') return { ok: false, error: '需要模型名' }
        const r = await gw.route(cfg.baseUrl, model, { apiKey: cfg.apiKey, timeoutMs, signal: sig })
        if (!r.ok) return { ok: false, error: r.error }
        state.route = r.data
        const d = r.data ?? {}
        return {
          ok: true,
          requested_model: String(d.requested_model ?? model),
          provider: String(d.provider ?? ''),
          upstream_model: String(d.upstream_model ?? ''),
          account_strategy: String(d.account_strategy ?? ''),
          candidates: (d.candidates ?? []).map((c) => ({
            provider: String(c.provider ?? ''),
            upstream_model: String(c.upstream_model ?? ''),
            has_account: c.has_account === true,
          })),
        }
      },
    })

    register({
      name: 'aigw_credits',
      description: '查询网关各供应商的账号与剩余额度（积分/百分比），可按 refresh 向各上游重新拉取。',
      parameters: { type: 'object', properties: { refresh: { type: 'boolean', description: '是否向各上游重新查询额度（较慢）' } }, required: [] },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            totalCredits: { type: 'number' },
            providers: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, credits: { type: 'number' }, creditsKnown: { type: 'boolean' }, accounts: { type: 'number' } } } },
            error: { type: 'string' },
          },
          required: ['ok'],
        },
        render: (_a, v) => text(v),
      },
      async execute(args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(30000)
        const r = await gw.credits(cfg.baseUrl, {
          apiKey: cfg.apiKey,
          refresh: args?.refresh === true,
          timeoutMs: Math.max(timeoutMs, 20000),
          signal: sig,
        })
        if (!r.ok) return { ok: false, error: r.error }
        state.credits = r.data
        const providers = (r.data?.providers ?? []).map((p) => ({
          id: String(p.id ?? ''),
          name: String(p.displayName ?? p.id ?? ''),
          credits: Number(p.totalCredits ?? 0),
          creditsKnown: p.creditsKnown === true,
          accounts: Array.isArray(p.accounts) ? p.accounts.length : 0,
        }))
        return { ok: true, totalCredits: Number(r.data?.totalCredits ?? 0), providers }
      },
    })

    register({
      name: 'aigw_usage',
      description: '读取网关用量聚合：今日、累计与近 30 天每天的请求数与 token。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            today: { type: 'object', properties: { requests: { type: 'number' }, tokens: { type: 'number' }, successRate: { type: 'number' } } },
            total: { type: 'object', properties: { requests: { type: 'number' }, tokens: { type: 'number' } } },
            error: { type: 'string' },
          },
          required: ['ok'],
        },
        render: (_a, v) => text(v),
      },
      async execute(_args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const r = await gw.usage(cfg.baseUrl, { apiKey: cfg.apiKey, timeoutMs, signal: sig })
        if (!r.ok) return { ok: false, error: r.error }
        state.usage = r.data
        const t = r.data?.today ?? {}
        const tot = r.data?.total ?? {}
        return {
          ok: true,
          today: { requests: Number(t.requests ?? 0), tokens: Number(t.total_tokens ?? 0), successRate: Number(successRate(t).toFixed(1)) },
          total: { requests: Number(tot.requests ?? 0), tokens: Number(tot.total_tokens ?? 0) },
        }
      },
    })

    register({
      name: 'aigw_records',
      description: '读取网关最近的调用记录：时间、模型、账号、状态、token、首字与总耗时、失败原因。',
      parameters: { type: 'object', properties: { limit: { type: 'number', description: '返回条数，默认 20，最多 100' } }, required: [] },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            records: { type: 'array', items: { type: 'object', properties: { time: { type: 'string' }, model: { type: 'string' }, provider: { type: 'string' }, status: { type: 'string' }, tokens: { type: 'number' }, duration_ms: { type: 'number' }, error: { type: 'string' } } } },
            error: { type: 'string' },
          },
          required: ['ok', 'records'],
        },
        render: (_a, v) => text(v),
      },
      async execute(args, exec) {
        const sig = exec?.signal ?? AbortSignal.timeout(timeoutMs)
        const limit = Math.max(1, Math.min(100, Math.trunc(Number(args?.limit) || cfg.recordLimit)))
        const r = await gw.usageRequests(cfg.baseUrl, { apiKey: cfg.apiKey, limit, timeoutMs, signal: sig })
        if (!r.ok) return { ok: false, records: [], error: r.error }
        state.records = r.data
        return {
          ok: true,
          records: r.data.map((x) => ({
            time: hhmm(x.started_at),
            model: String(x.model ?? ''),
            provider: String(x.provider ?? ''),
            status: String(x.status ?? ''),
            tokens: Number(x.total_tokens ?? 0),
            duration_ms: Number(x.duration_ms ?? 0),
            ...(x.error ? { error: String(x.error).slice(0, 200) } : {}),
          })),
        }
      },
    })
  })
}