import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSystem, DEFAULT_PROMPT } from '../src/prompt.ts'
import { learningHost, flushLearning } from './learning-host.mjs'

const KEY = 'dsh-next-suggestion.prefs'

function storage(t, initial) {
  let raw = initial ? JSON.stringify(initial) : null
  const listeners = new Set()
  globalThis.window = {
    localStorage: {
      getItem: key => key === KEY ? raw : null,
      setItem(key, value) { assert.equal(key, KEY); raw = value },
    },
    addEventListener(type, fn) { if (type === 'storage') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'storage') listeners.delete(fn) },
  }
  t.after(() => { delete globalThis.window })
  return {
    read: () => JSON.parse(raw).data,
    emit(key = KEY) { for (const fn of listeners) fn({ key, newValue: raw }) },
    clear() { raw = null; this.emit(null) },
    listeners,
  }
}

test('closing capture in another window updates mounted subscribers without resetting host learning', async t => {
  const store = storage(t, { version: 5, data: { metrics: true, saveContexts: true } })
  const a = await import('../src/client/prefs.ts?writer')
  const b = await import('../src/client/prefs.ts?reader')
  const host = learningHost()
  const domain = host.open()
  const disconnect = b.connectLearning(host.bridge(domain))
  t.after(async () => { disconnect(); await domain.close() })
  await flushLearning()
  b.setPref('personalize', true)
  await flushLearning()
  const changes = []
  const stop = b.subscribePrefs(() => changes.push(b.getPrefs().saveContexts))
  const stopSecond = b.subscribePrefs(() => {})
  a.setPref('saveContexts', false)
  store.emit('unrelated')
  assert.deepEqual(changes, [])
  store.emit()
  assert.equal(b.getPrefs().saveContexts, false)
  assert.deepEqual(changes, [false])
  assert.equal(b.getPrefs().personalize, true)
  assert.equal(b.getPrefs().learningStatus, 'ready')
  stopSecond()
  a.setPref('saveContexts', true)
  store.emit()
  assert.equal(b.getPrefs().saveContexts, true)
  store.clear()
  assert.equal(b.getPrefs().saveContexts, false)
  assert.equal(b.getPrefs().personalize, true)
  stop()
  assert.equal(store.listeners.size, 0)
})

test('a stale temperature edit cannot restore consent before the storage event arrives', async t => {
  const store = storage(t, { version: 5, data: { metrics: true, saveContexts: true } })
  const a = await import('../src/client/prefs.ts?consent')
  const b = await import('../src/client/prefs.ts?temperature')
  a.setPref('metrics', false)
  b.setPref('temperature', 0.3)
  assert.equal(store.read().metrics, false)
  assert.equal(store.read().saveContexts, false)
  assert.equal(b.getPrefs().saveContexts, false)
  assert.equal(store.read().temperature, 0.3)
  assert.ok(!('personalize' in store.read()) && !('learningStatus' in store.read()))
})

test('a failed storage write does not undo this window’s earlier choices on its next edit', async t => {
  storage(t, { version: 5, data: { metrics: true, saveContexts: true } })
  const client = await import('../src/client/prefs.ts?quota')
  window.localStorage.setItem = () => { throw new Error('quota') }
  client.setPref('saveContexts', false)
  client.setPref('temperature', 0.2)
  assert.equal(client.getPrefs().saveContexts, false)
  assert.equal(client.getPrefs().temperature, 0.2)
})

const jsonPrompt = '遵守用户要求。\nOUTPUT STRICT JSON ONLY:\n{"scene":"delivered","candidates":[{"shape":"question","text":"..."}],"selected":0}'

for (const version of [3, 5]) {
  test(`the v${version} JSON override is available as a backup but never sent as the YAML prompt`, async t => {
    const store = storage(t, { version, data: { promptOverride: jsonPrompt } })
    const client = await import('../src/client/prefs.ts?json-' + version)
    assert.equal(buildSystem(client.getPrefs().promptOverride), DEFAULT_PROMPT)
    assert.equal(client.getPrefs().legacyPrompt, jsonPrompt)
    client.setPref('temperature', 0.3)
    assert.equal(store.read().legacyPrompt, jsonPrompt)
    const reload = await import('../src/client/prefs.ts?backup-' + version)
    assert.equal(reload.getPrefs().legacyPrompt, jsonPrompt)
    assert.equal(reload.getPrefs().promptOverride, '')
  })
}

test('earlier promptExtra and its migrated v3 form keep the custom instruction in the YAML prompt', async t => {
  for (const [version, data] of [
    [2, { promptExtra: '请用中文。' }],
    [3, { promptOverride: jsonPrompt + '\n\nAdditional instruction from the user:\n请用中文。' }],
  ]) {
    const store = storage(t, { version, data })
    const client = await import('../src/client/prefs.ts?extra-' + version)
    const active = buildSystem(client.getPrefs().promptOverride)
    assert.ok(active.includes(DEFAULT_PROMPT))
    assert.ok(active.includes('请用中文。'))
    assert.ok(!active.includes('OUTPUT STRICT JSON ONLY'))
    client.setPref('temperature', 0.1)
    assert.equal(store.read().promptOverride, active)
    if (version === 3) assert.equal(store.read().legacyPrompt, data.promptOverride)
  }
})

test('the current custom YAML prompt remains active across preference migrations', async t => {
  const promptOverride = DEFAULT_PROMPT + '\n用我的措辞。'
  storage(t, { version: 5, data: { promptOverride } })
  const client = await import('../src/client/prefs.ts?yaml')
  assert.equal(client.getPrefs().promptOverride, promptOverride)
})

test('a v3 override with no JSON contract remains active', async t => {
  const promptOverride = '请使用中文。'
  const store = storage(t, { version: 3, data: { promptOverride } })
  const client = await import('../src/client/prefs.ts?short')
  assert.equal(client.getPrefs().promptOverride, promptOverride)
  client.setPref('temperature', 0.2)
  assert.equal(store.read().promptOverride, promptOverride)
})
