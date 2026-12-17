import assert from 'node:assert/strict'
import { createTestHost } from '/root/.dsh/skills/dsh-go-plugin/kit/lib/testing.js'
import * as plugin from '../lib/index.js'

const here = new URL('..', import.meta.url).pathname
const PANELS = ['aigw-overview', 'aigw-providers', 'aigw-models', 'aigw-records']

/** Every {"$":"data.x"} in a view must resolve against the panel's data payload. */
function missingBindings(view, data, path = 'view') {
  const out = []
  if (Array.isArray(view)) {
    view.forEach((v, i) => out.push(...missingBindings(v, data, `${path}[${i}]`)))
    return out
  }
  if (view === null || typeof view !== 'object') return out
  if (typeof view.$ === 'string') {
    const parts = view.$.replace(/^data\.?/, '').split(/[.[\]]/).filter(Boolean)
    let cur = data
    for (const p of parts) {
      if (cur === null || cur === undefined || typeof cur !== 'object') { out.push(`${path} -> ${view.$}`); return out }
      cur = cur[p]
    }
    if (cur === undefined) out.push(`${path} -> ${view.$}`)
    return out
  }
  for (const [k, v] of Object.entries(view)) out.push(...missingBindings(v, data, `${path}.${k}`))
  return out
}

const host = createTestHost({ dir: here, services: { tools: { register: () => () => {} } } })
plugin.apply(host.ctx, { baseUrl: 'http://127.0.0.1:8790' })

// Manifest shape.
const contrib = host.contributions()
assert.equal(contrib.contributes.panels.length, 4)
assert.equal(contrib.contributes['composer.actions'].length, 2)
assert.equal(contrib.contributes['composer.strip'].length, 1)
for (const p of contrib.contributes.panels) assert.equal(p.ready, true, `${p.id} not ready`)
for (const a of contrib.contributes['composer.actions']) assert.equal(a.ready, true, `${a.id} not ready`)

// Every panel: view renders, data binds completely, no feed errors.
const feeds = []
for (const id of PANELS) {
  const { view } = await host.view(id, { sessionId: 's1' }, { locale: 'zh-CN' })
  assert.equal(view.type, 'stack', `${id} root`)
  const feed = host.subscribe(id, { sessionId: 's1' })
  feeds.push([id, feed, view])
  await new Promise((r) => setTimeout(r, 900))
  assert.deepEqual(feed.errors, [], `${id} feed errors`)
  assert.ok(feed.data, `${id} pushed no data`)
  // EVERY push must resolve, including the first (pre-refresh) one: the app
  // dereferences bindings, so a missing key reaches it as null.
  assert.ok(feed.history.length >= 1, `${id} pushed nothing`)
  for (const [i, payload] of feed.history.entries()) {
    const missing = missingBindings(view, payload)
    assert.deepEqual(missing, [], `${id} push #${i} unresolved bindings`)
  }
  const missing = missingBindings(view, feed.data)
  assert.deepEqual(missing, [], `${id} unresolved bindings`)
}
for (const [id, feed] of feeds) {
  const last = feed.history[feed.history.length - 1]
  console.log(id, '->', JSON.stringify(last).slice(0, 260))
  feed.stop()
}

// Strip emits a readable line.
const strip = host.subscribe('aigw-strip', { sessionId: 's1' })
await new Promise((r) => setTimeout(r, 900))
assert.ok(strip.history.length >= 1, 'strip emitted nothing')
const stripText = strip.history[strip.history.length - 1].text
assert.ok(typeof stripText === 'string' && stripText.length <= 24, `strip text: ${stripText}`)
console.log('strip ->', stripText)
strip.stop()

// Capsules: refresh settles; empty draft answers without a network round trip.
const inv = await host.invoke('aigw-refresh', {})
const settled = inv.settled ? await inv.settled : { t: 'done', effects: [] }
assert.equal(settled.t, 'done')
console.log('refresh ->', JSON.stringify(settled.effects))
const routeNoDraft = await host.invoke('aigw-route', {})
assert.equal(routeNoDraft.effects[0]?.type, 'toast')
console.log('route(empty draft) ->', JSON.stringify(routeNoDraft.effects))

// Panel actions settle with a patch matching the panel data shape.
const creditAction = await host.invoke('aigw-providers', { action: 'refreshCredits' })
if (creditAction.settled) {
  const r = await creditAction.settled
  assert.equal(r.t, 'done')
  const patch = r.effects.find((e) => e.type === 'patch')
  assert.ok(patch, 'refreshCredits returned no patch')
  console.log('refreshCredits patch keys ->', Object.keys(patch.data).join(','))
}

host.dispose()
console.log('smoke OK')