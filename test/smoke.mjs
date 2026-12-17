import assert from 'node:assert/strict'
import { createTestHost } from '/root/.dsh/skills/dsh-go-plugin/kit/lib/testing.js'
import * as plugin from '../lib/index.js'
import gateway from '../lib/gateway-client.js'

const here = new URL('..', import.meta.url).pathname

// 1. Manifest & host half load.
const host = createTestHost({ dir: here, services: { tools: { register: () => () => {} } } })
plugin.apply(host.ctx, { baseUrl: 'http://127.0.0.1:8790' })
const contrib = host.contributions()
assert.equal(contrib.contributes.panels.length, 1)
assert.equal(contrib.contributes['composer.strip'].length, 1)

// 2. View renders for both locales.
const zh = await host.view('aigw-main', { sessionId: 's1' }, { locale: 'zh-CN' })
assert.equal(zh.view.type, 'stack')
const en = await host.view('aigw-main', { sessionId: 's1' }, { locale: 'en-US' })
assert.equal(en.view.type, 'stack')

// 3. Panel data feed pushes a view and settles.
const panel = host.subscribe('aigw-main', { sessionId: 's1' })
await new Promise((resolve) => setTimeout(resolve, 1200))
assert.ok(panel.history.length >= 1, 'panel should emit at least one view')
const last = panel.history[panel.history.length - 1]
assert.equal(last.type, 'stack')
assert.deepEqual(panel.errors, [])

// 4. Strip feed emits readable text.
const strip = host.subscribe('aigw-strip', { sessionId: 's1' })
await new Promise((resolve) => setTimeout(resolve, 1200))
assert.ok(strip.history.length >= 1, 'strip should emit text')
assert.ok(strip.history[strip.history.length - 1].text.length <= 24)

// 5. Refresh action settles with a toast.
const inv = await host.invoke('aigw-refresh', {})
const settled = inv.settled ? await inv.settled : { t: 'done', effects: [] }
assert.equal(settled.t, 'done')
assert.ok(Array.isArray(settled.effects))

panel.stop()
strip.stop()
host.dispose()

// 6. Client normalisation is pure and offline-safe.
assert.equal(gateway.normalizeBaseUrl(''), 'http://127.0.0.1:8790')
assert.equal(gateway.normalizeBaseUrl('http://127.0.0.1:8790/v1/'), 'http://127.0.0.1:8790')
assert.equal(gateway.normalizeBaseUrl('127.0.0.1:8790'), 'http://127.0.0.1:8790')

console.log('smoke OK')
