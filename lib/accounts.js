// Local account storage for OpenAI-compatible providers the user adds inside DSH.
// Kept under $DSH_HOME/ai-gateway/accounts.json so it survives engine restarts.

import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function accountsPath() {
  return join(dshHome(), 'ai-gateway', 'accounts.json')
}

/** Read accounts synchronously at plugin startup; malformed files mean "no accounts". */
export function loadAccountsSync() {
  try {
    const file = accountsPath()
    if (!existsSync(file)) return []
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const list = Array.isArray(parsed?.accounts) ? parsed.accounts : []
    return list.filter(isValidAccount)
  } catch {
    return []
  }
}

export function isValidAccount(account) {
  return Boolean(account)
    && typeof account.id === 'string' && account.id !== ''
    && typeof account.baseUrl === 'string' && account.baseUrl.trim() !== ''
    && Array.isArray(account.models)
}

export async function saveAccounts(accounts) {
  const file = accountsPath()
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify({ version: 1, accounts }, null, 2) + '\n', 'utf8')
  await rename(tmp, file)
}

export function newAccountId() {
  return randomBytes(4).toString('hex')
}

/** Normalize a base URL the same way the adapter does. */
export function normalizeBaseUrl(raw) {
  let u = String(raw ?? '').trim()
  if (u === '') return ''
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(u)) u = `http://${u}`
  return u.replace(/\/+$/, '').replace(/\/v1$/i, '')
}

/**
 * Query a provider's `/v1/models` and return model ids. Empty list on failure;
 * the caller decides whether that is fatal (it usually is not: the user can
 * still list model ids by hand).
 */
export async function fetchUpstreamModels(baseUrl, apiKey, timeoutMs = 8000) {
  const base = normalizeBaseUrl(baseUrl)
  if (base === '') return { ok: false, models: [], error: 'Base URL 为空' }
  const headers = { accept: 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  let res
  try {
    res = await fetch(`${base}/v1/models`, { headers, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    return { ok: false, models: [], error: `连不上 ${base}：${error?.message ?? error}` }
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    return { ok: false, models: [], error: `拉取模型失败（${res.status}）${text ? `：${text.slice(0, 120)}` : ''}` }
  }
  let json
  try { json = await res.json() } catch { return { ok: false, models: [], error: '模型列表不是合法 JSON' } }
  const data = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : []
  const models = []
  for (const item of data) {
    if (typeof item === 'string') {
      if (item.trim() !== '') models.push({ id: item.trim() })
      continue
    }
    if (item && typeof item.id === 'string' && item.id.trim() !== '') {
      const model = { id: item.id.trim() }
      if (typeof item.name === 'string' && item.name.trim() !== '') model.name = item.name.trim()
      const ctx = Number(item.context_length ?? item.contextWindow ?? 0)
      if (Number.isFinite(ctx) && ctx > 0) model.contextWindow = ctx
      models.push(model)
    }
  }
  return { ok: true, models }
}

/** Parse a comma/newline separated model list. */
export function parseModelList(text) {
  const out = []
  const seen = new Set()
  for (const raw of String(text ?? '').split(/[,，\n]/)) {
    const id = raw.trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    out.push({ id })
  }
  return out
}
