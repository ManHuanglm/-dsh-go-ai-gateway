import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'

// Isolate DSH_HOME before importing the plugin modules (accounts path is read lazily).
const home = mkdtempSync(join(tmpdir(), 'aigw-test-'))
process.env.DSH_HOME = home

const { OwnerAdapter, providerIdOf, toOpenAiMessages } = await import('../lib/owner-adapter.js')
const accounts = await import('../lib/accounts.js')
const { createAccountManager } = await import('../lib/accounts-ui.js')

// ---- Part 1: OpenAI SSE -> Harness StreamChunks ------------------------------
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'test-model', context_length: 128000 }, { id: 'vision-model' }] }))
      return
    }
    if (req.url === '/v1/chat/completions') {
      const parsed = JSON.parse(body || '{}')
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
      send({ choices: [{ delta: { reasoning_content: '思考中…' } }] })
      send({ choices: [{ delta: { content: '你好' } }] })
      send({ choices: [{ delta: { content: '，世界' } }] })
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'aigw_status', arguments: '{"a":' } }] } }] })
        send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] } }] })
      }
      send({ choices: [{ delta: {}, finish_reason: parsed.tools?.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404).end('not found')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

// ---- Part 2: account manager + adapter registration -------------------------
let registeredProviders = []
let registeredAdapter = null
let replaceCalls = 0
const fakeLlm = {
  registerAdapter(ids, adapter) {
    registeredProviders = [...ids]
    registeredAdapter = adapter
    const h = () => { registeredProviders = [] }
    h.replace = (next) => { registeredProviders = [...next]; replaceCalls++ }
    return h
  },
}
const ctx = {
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  inject(deps, cb) {
    if (deps.includes('llm')) cb({ llm: fakeLlm })
    return () => {}
  },
}
const manager = createAccountManager(ctx, {})

// Add account via fetched models path.
const added = await manager.addAccount({ name: 'Test', baseUrl: base + '/v1', apiKey: 'sk-test', models: '' })
assert.equal(added.ok, true, JSON.stringify(added))
assert.deepEqual(added.account.models.map((m) => m.id), ['test-model', 'vision-model'])
assert.deepEqual(registeredProviders, [providerIdOf(added.account.id)])
// Stored on disk under DSH_HOME.
const saved = JSON.parse(readFileSync(accounts.accountsPath(), 'utf8'))
assert.equal(saved.accounts.length, 1)
assert.equal(saved.accounts[0].baseUrl, base)

// Adapter model catalog.
const models = await registeredAdapter.listModels(registeredProviders[0])
assert.equal(models.length, 2)
assert.equal(models[0].provider, registeredProviders[0])
assert.equal(models[0].context?.contextWindow ?? undefined, undefined) // catalog path omits context (kept in resolveModel)
const info = await registeredAdapter.resolveModel(registeredProviders[0], 'test-model')
assert.equal(info.context.contextWindow, 128000)
assert.equal(info.provider, registeredProviders[0])
const prepared = await registeredAdapter.prepareCall(registeredProviders[0], 'test-model')
assert.equal(prepared.model.id, 'test-model')

// Stream text + reasoning + usage + finish.
const collect = async (stream) => { const out = []; for await (const chunk of stream) out.push(chunk); return out }
const opts = {
  provider: registeredProviders[0],
  model: 'test-model',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
  ],
  system: '你是助手',
  signal: new AbortController().signal,
}
const chunks = await collect(prepared.stream(opts))
const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
const reasoning = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('')
assert.equal(text, '你好，世界')
assert.equal(reasoning, '思考中…')
assert.ok(chunks.some((c) => c.type === 'block-end' && c.block.type === 'text'))
assert.ok(chunks.some((c) => c.type === 'block-end' && c.block.type === 'reasoning'))
const usage = chunks.find((c) => c.type === 'usage')
assert.ok(usage, 'usage chunk emitted')
assert.equal(usage.usage.inputTokens, 10)
assert.equal(usage.usage.outputTokens, 5)
assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
assert.equal(chunks.at(-1).type, 'finish')

// Streaming with tools -> tool-call chunks and finish kind tool-calls.
const toolChunks = await collect(prepared.stream({
  ...opts,
  tools: [{ name: 'aigw_status', description: 'x', parameters: { type: 'object', properties: {} } }],
}))
const toolEnd = toolChunks.find((c) => c.type === 'block-end' && c.block.type === 'tool-call')
assert.ok(toolEnd, 'tool-call block emitted')
assert.equal(toolEnd.block.id, 'call_1')
assert.equal(toolEnd.block.name, 'aigw_status')
assert.equal(toolEnd.block.arguments, '{"a":1}')
assert.equal(toolChunks.at(-1).reason.kind, 'tool-calls')
assert.ok(toolChunks.some((c) => c.type === 'tool-call-delta' && c.argumentsDelta))

// Message conversion: tool result and assistant tool_calls round-trip.
const converted = toOpenAiMessages([
  { role: 'user', content: [{ type: 'text', text: '查状态' }] },
  { role: 'assistant', content: [
    { type: 'text', text: '我查一下' },
    { type: 'tool-call', id: 'call_9', name: 'aigw_status', arguments: '{}' },
  ] },
  { role: 'tool', toolCallId: 'call_9', content: [{ type: 'text', text: '{"online":true}' }] },
], '系统提示')
assert.equal(converted[0].role, 'system')
assert.equal(converted[1].role, 'user')
assert.equal(converted[2].role, 'assistant')
assert.equal(converted[2].tool_calls[0].id, 'call_9')
assert.equal(converted[3].role, 'tool')
assert.equal(converted[3].tool_call_id, 'call_9')
assert.equal(converted[3].name, 'aigw_status')

// Auth error surfaces a readable error instead of hanging.
// Isolate the second manager on its own DSH_HOME so it does not load the
// first manager's persisted account.
const home2 = mkdtempSync(join(tmpdir(), 'aigw-test2-'))
process.env.DSH_HOME = home2
let badRegistered = []
const badFakeLlm = {
  registerAdapter(ids) {
    badRegistered = [...ids]
    const h = () => { badRegistered = [] }
    h.replace = (next) => { badRegistered = [...next] }
    return h
  },
}
const badCtx = {
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  inject(deps, cb) { if (deps.includes('llm')) cb({ llm: badFakeLlm }) },
  normalizer: null,
}
const manager2 = createAccountManager(badCtx, {})
const badAdd = await manager2.addAccount({ name: 'Bad', baseUrl: 'http://127.0.0.1:1', apiKey: 'x', models: 'm1' })
assert.equal(badAdd.ok, true) // models provided explicitly -> account can be added without probing
const badAdapter = new OwnerAdapter({ getAccount: (p) => manager2.getAccount(p) })
const badProvider = providerIdOf(badAdd.account.id)
let failure = null
try {
  await collect(badAdapter.stream({ provider: badProvider, model: 'm1', messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] }))
} catch (error) {
  failure = error
}
assert.ok(failure, 'offline upstream should throw')
assert.match(String(failure.message), /上游请求失败|账号/)

// Deleting updates the registration and disk.
const removed = await manager.removeAccount(added.account.id)
assert.equal(removed.ok, true)
assert.deepEqual(registeredProviders, [])
assert.deepEqual(badRegistered, [providerIdOf(badAdd.account.id)])
const savedAfter = JSON.parse(readFileSync(accounts.accountsPath(), 'utf8'))
assert.equal(savedAfter.accounts.filter((a) => a.id !== badAdd.account.id).length, 0)

server.close()
rmSync(home, { recursive: true, force: true })
rmSync(home2, { recursive: true, force: true })
console.log('adapter test OK')
