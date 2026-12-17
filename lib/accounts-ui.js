// Account management UI (dsh-go native panel) + tools for OpenAI-compatible
// providers added directly inside DSH. These accounts do NOT go through the
// Android AI gateway app: the plugin registers its own LLM adapter routes.

import {
  fetchUpstreamModels,
  loadAccountsSync,
  newAccountId,
  normalizeBaseUrl,
  parseModelList,
  saveAccounts,
} from './accounts.js'
import { OwnerAdapter, providerIdOf } from './owner-adapter.js'

const isZh = (locale) => !String(locale ?? '').startsWith('en')

export function createAccountManager(ctx, cfg) {
  /** @type {Array<{id:string,name:string,baseUrl:string,apiKey:string,models:Array<{id:string,name?:string,contextWindow?:number}>}>} */
  const accounts = loadAccountsSync()
  let llm = null
  let regHandle = null
  let adapter = null

  const manager = {
    accounts,
    providerIds() { return accounts.map((a) => providerIdOf(a.id)) },
    getAccount(provider) { return accounts.find((a) => providerIdOf(a.id) === provider) },
    async persist() {
      await saveAccounts(accounts)
    },
    syncAdapters() {
      if (!llm) return
      const ids = manager.providerIds()
      if (regHandle === null) {
        if (ids.length === 0) return
        adapter = new OwnerAdapter({ getAccount: (p) => manager.getAccount(p) })
        try {
          regHandle = llm.registerAdapter(ids, adapter)
        } catch (error) {
          ctx.logger?.warn?.(`[dsh-go-ai-gateway] registerAdapter failed: ${error?.message ?? error}`)
          regHandle = null
        }
        return
      }
      if (ids.length === 0) {
        try { regHandle() } catch {}
        regHandle = null
        return
      }
      try {
        regHandle.replace(ids)
      } catch (error) {
        // Routes changed underneath us; re-register from scratch.
        try { regHandle() } catch {}
        regHandle = null
        try {
          adapter = new OwnerAdapter({ getAccount: (p) => manager.getAccount(p) })
          regHandle = llm.registerAdapter(ids, adapter)
        } catch (inner) {
          ctx.logger?.warn?.(`[dsh-go-ai-gateway] adapter re-register failed: ${inner?.message ?? inner}`)
          regHandle = null
        }
      }
    },
    async addAccount(input, signal) {
      const name = String(input?.name ?? '').trim()
      const baseUrl = normalizeBaseUrl(input?.baseUrl)
      const apiKey = String(input?.apiKey ?? '').trim()
      if (baseUrl === '') return { ok: false, error: '请填写 Base URL' }
      if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: 'Base URL 需要以 http:// 或 https:// 开头' }
      let models = parseModelList(input?.models)
      if (models.length === 0) {
        const fetched = await fetchUpstreamModels(baseUrl, apiKey, 8000)
        if (!fetched.ok || fetched.models.length === 0) {
          return { ok: false, error: fetched.error || '这个地址没有返回模型列表，请手动填写模型名' }
        }
        models = fetched.models
      }
      const id = newAccountId()
      const account = {
        id,
        name: name || new URL(baseUrl).host,
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        models,
        createdAt: Date.now(),
      }
      accounts.push(account)
      await manager.persist()
      manager.syncAdapters()
      return { ok: true, account }
    },
    async removeAccount(accountId) {
      const idx = accounts.findIndex((a) => a.id === accountId)
      if (idx < 0) return { ok: false, error: '账号不存在' }
      const [removed] = accounts.splice(idx, 1)
      await manager.persist()
      manager.syncAdapters()
      return { ok: true, account: removed }
    },
    panelData() {
      const items = accounts.map((a) => ({
        title: a.name,
        subtitle: `${a.baseUrl} · ${a.models.length} 个模型 · ${a.apiKey ? '已填 Key' : '无 Key'}`,
        trailing: '删除',
        icon: 'account',
        tone: 'muted',
        action: { id: 'deleteAccount', args: { accountId: a.id } },
      }))
      return {
        note: '在下面填写 OpenAI 兼容中转站即可直接使用，不依赖 AI 聚合网关 App。账号信息保存在本机的 accounts.json，API Key 明文存储，请勿分享该文件。',
        summary: accounts.length > 0
          ? `已添加 ${accounts.length} 个账号，添加后可直接在模型选择器里选择（provider 名以 aigw- 开头）。`
          : '还没有添加账号。填写下面的表单，或点「刷新」查看已有账号。',
        items,
        form: { name: '', baseUrl: '', apiKey: '', models: '' },
        status: '',
      }
    },
    panelView() {
      return {
        v: 2,
        type: 'stack',
        title: '我的账号',
        children: [
          { type: 'callout', text: { $: 'data.note' }, tone: 'info' },
          { type: 'text', text: { $: 'data.summary' } },
          { type: 'list', items: { $: 'data.items' } },
          { type: 'text', text: { $: 'data.status' }, tone: 'muted' },
          {
            type: 'form',
            submit: 'addAccount',
            submitLabel: '添加账号',
            children: [
              { type: 'textField', label: '名称', bind: 'data.form.name', placeholder: '例如：我的中转站', maxLength: 60 },
              { type: 'textField', label: 'Base URL', bind: 'data.form.baseUrl', placeholder: 'https://api.example.com/v1', required: true, maxLength: 300 },
              { type: 'textField', label: 'API Key', bind: 'data.form.apiKey', placeholder: 'sk-...（可留空）', maxLength: 512 },
              { type: 'textField', label: '模型', bind: 'data.form.models', placeholder: '留空自动从 /v1/models 拉取；也可填 gpt-4o,deepseek-chat', multiline: true, maxLines: 4, maxLength: 2000 },
            ],
          },
          { type: 'actions', items: [{ label: '刷新', action: 'refresh', icon: 'refresh' }] },
        ],
      }
    },
    attachDshGo(dshGo, panelId = 'aigw-providers') {
      dshGo.panel(panelId, {
        view: manager.panelView(),
        data: (scope, emit) => {
          let stopped = false
          const push = () => { if (!stopped) emit(manager.panelData()) }
          push()
          return () => { stopped = true }
        },
        actions: {
          refresh: () => ({ patch: manager.panelData(), toast: '已刷新' }),
          deleteAccount: (scope, event) => {
            const accountId = String(event?.value?.accountId ?? '')
            return {
              pending: { label: '正在删除账号', timeoutMs: 10000 },
              result: async () => {
                const r = await manager.removeAccount(accountId)
                if (!r.ok) return { toast: r.error }
                return { patch: manager.panelData(), toast: `已删除 ${r.account.name}` }
              },
            }
          },
          addAccount: (scope, event) => ({
            pending: { label: '正在添加账号', timeoutMs: 30000 },
            result: async (signal) => {
              const values = event?.value?.values ?? {}
              const input = {
                name: values['data.form.name'] ?? '',
                baseUrl: values['data.form.baseUrl'] ?? '',
                apiKey: values['data.form.apiKey'] ?? '',
                models: values['data.form.models'] ?? '',
              }
              if (signal?.aborted) return { toast: '已取消' }
              const r = await manager.addAccount(input, signal)
              if (!r.ok) return { toast: r.error }
              return { patch: manager.panelData(), toast: `已添加 ${r.account.name}（${r.account.models.length} 个模型）` }
            },
          }),
        },
      })
    },
    registerTools(tools) {
      if (!tools || typeof tools.register !== 'function') return
      const text = (value) => [{ type: 'text', text: JSON.stringify(value) }]
      const register = (def) => { try { return tools.register(def) } catch { return () => {} } }

      register({
        name: 'aigw_accounts_list',
        description: '列出本插件里自己添加的 OpenAI 兼容账号（不依赖 AI 聚合网关 App）。',
        parameters: { type: 'object', properties: {}, required: [] },
        output: {
          schema: {
            type: 'object',
            properties: {
              accounts: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, baseUrl: { type: 'string' }, models: { type: 'array', items: { type: 'string' } }, provider: { type: 'string' } } } },
            },
            required: ['accounts'],
          },
          render: (_a, v) => text(v),
        },
        async execute() {
          return {
            accounts: manager.accounts.map((a) => ({
              id: a.id,
              name: a.name,
              baseUrl: a.baseUrl,
              models: a.models.map((m) => m.id),
              provider: providerIdOf(a.id),
            })),
          }
        },
      })

      register({
        name: 'aigw_account_add',
        description: '在本插件里添加一个 OpenAI 兼容账号（Base URL + API Key + 模型），添加后会出现在 DSH 的模型选择器里。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '显示名称' },
            baseUrl: { type: 'string', description: 'OpenAI 兼容接口地址，例如 https://api.example.com/v1' },
            apiKey: { type: 'string', description: 'API Key（可留空）' },
            models: { type: 'array', items: { type: 'string' }, description: '模型 id 列表；留空则自动从 /v1/models 拉取' },
          },
          required: ['baseUrl'],
        },
        output: {
          schema: { type: 'object', properties: { ok: { type: 'boolean' }, error: { type: 'string' }, id: { type: 'string' }, name: { type: 'string' }, models: { type: 'array', items: { type: 'string' } } }, required: ['ok'] },
          render: (_a, v) => text(v),
        },
        async execute(args, exec) {
          const r = await manager.addAccount({
            name: args?.name ?? '',
            baseUrl: args?.baseUrl ?? '',
            apiKey: args?.apiKey ?? '',
            models: Array.isArray(args?.models) ? args.models.join(',') : '',
          }, exec?.signal)
          if (!r.ok) return { ok: false, error: r.error }
          return { ok: true, id: r.account.id, name: r.account.name, models: r.account.models.map((m) => m.id) }
        },
      })

      register({
        name: 'aigw_account_remove',
        description: '删除本插件里添加的 OpenAI 兼容账号。',
        parameters: { type: 'object', properties: { id: { type: 'string', description: '账号 id（aigw_accounts_list 可查）' } }, required: ['id'] },
        output: {
          schema: { type: 'object', properties: { ok: { type: 'boolean' }, error: { type: 'string' } }, required: ['ok'] },
          render: (_a, v) => text(v),
        },
        async execute(args) {
          const r = await manager.removeAccount(String(args?.id ?? ''))
          return r.ok ? { ok: true } : { ok: false, error: r.error }
        },
      })
    },
  }

  // Register the LLM adapter as soon as the llm service is available.
  ctx.inject(['llm'], (llmCtx) => {
    llm = llmCtx.llm
    manager.syncAdapters()
  })

  return manager
}
