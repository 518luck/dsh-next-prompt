import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { PredictionCache, predictionKey } from '../src/client/predictionCache.ts'

const identity = (patch = {}) => ({
  sessionId: 'session-a',
  turns: [{ role: 'user', text: '先讨论目标' }, { role: 'assistant', text: '可以从哪些角度考虑？', provider: 'p', model: 'm' }],
  temperature: 0.5, prompt: 'Suggest a useful next message.',
  ...patch,
})

test('identity includes earlier text, roles, route metadata and every generation setting', () => {
  const tail = '相同的长尾'.repeat(180)
  const a = identity({ turns: [{ role: 'user', text: `先别改代码${tail}` }] })
  const b = identity({ turns: [{ role: 'user', text: `直接改代码${tail}` }] })
  assert.equal(a.turns[0].text.slice(-600), b.turns[0].text.slice(-600))
  assert.notEqual(predictionKey(a), predictionKey(b))
  const base = identity()
  for (const patch of [
    { sessionId: 'session-b' }, { provider: 'other' }, { model: 'other' },
    { effort: 'high' }, { temperature: 0.8 }, { prompt: 'A different instruction' },
    { turns: base.turns.map((turn) => ({ ...turn, role: 'user' })) },
    { turns: base.turns.map((turn) => ({ ...turn, provider: 'other', model: 'other' })) },
  ]) assert.notEqual(predictionKey(base), predictionKey({ ...base, ...patch }))
})

test('cancellation and manual restart invalidate tickets even for identical input', () => {
  const cache = new PredictionCache()
  const key = predictionKey(identity())
  const first = cache.begin(key)
  assert.equal(cache.finish(first, { text: '' }), true)
  assert.deepEqual(cache.read(key), { text: '' })
  cache.restart()
  assert.equal(cache.read(key), undefined)
  const old = cache.begin(key)
  cache.cancel()
  const current = cache.begin(key)
  assert.equal(cache.finish(old, { text: 'old' }), false)
  assert.equal(cache.pending, true)
  assert.equal(cache.finish(current, { text: 'new' }), true)
  assert.deepEqual(cache.read(key), { text: 'new' })
})

// Exercise the real hook with deterministic timers and controlled RPC results.
// Only its React/DOM/transport boundary is replaced; cache and orchestration run
// unchanged. No browser, host or paid model is needed.
const ENV = '__dshNextPromptCacheTest'
const mocks = {
  react: `export const useRef=(...a)=>globalThis.${ENV}.useRef(...a); export const useCallback=(...a)=>globalThis.${ENV}.useCallback(...a); export const useEffect=(...a)=>globalThis.${ENV}.useEffect(...a);`,
  './editor.ts': `export const COMPOSER_CARD='composer'; export const editorHost=()=>globalThis.${ENV}.host; export const focusEditor=()=>{}; export const isEditorTarget=()=>true; export const setEditorCaret=()=>{};`,
  '../prompt.ts': `export const DEFAULT_PROMPT='Default prediction instruction';`,
  './predict.ts': `export const getActiveBridge=()=>globalThis.${ENV}.bridge; export const subscribeActiveBridge=f=>globalThis.${ENV}.subscribe('bridge',f);`,
  './tracePanel.ts': `export const getRouteChoice=()=>globalThis.${ENV}.route; export const subscribeRouteChoice=f=>globalThis.${ENV}.subscribe('route',f);`,
  './prefs.ts': `export const getPrefs=()=>globalThis.${ENV}.prefs; export const subscribePrefs=f=>globalThis.${ENV}.subscribe('prefs',f);`,
  './activity.ts': `export const setActivity=x=>{globalThis.${ENV}.activity=x};`,
  './nodes.ts': `export const flatten=turns=>{ globalThis.${ENV}.contextBuilds++; return turns.map(t=>t.role+': '+t.text).join('\\n'); };`,
  './overlay.ts': `export const dialogOpen=()=>false; export const hideSuggestion=()=>{globalThis.${ENV}.ghost=null}; export const markAccepted=()=>{}; export const showPending=()=>{globalThis.${ENV}.ghost=null}; export const showSuggestion=text=>{globalThis.${ENV}.ghost=text}; export const suggestionVisible=()=>globalThis.${ENV}.ghost!==null;`,
}
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/src/client/usePredict.ts') && specifier in mocks) {
      return { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { usePredict } = await import('../src/client/usePredict.ts')
loader.deregister()

function environment() {
  const hooks = []
  const effects = []
  const timers = new Map()
  let cursor = 0
  let timerId = 0
  const same = (a, b) => a?.length === b?.length && a.every((value, index) => Object.is(value, b[index]))
  const listeners = { prefs: new Set(), route: new Set(), bridge: new Set(), visibilitychange: new Set() }
  const env = {
    route: {},
    prefs: { enabled: true, temperature: 0.5, promptOverride: '', metrics: false },
    ghost: null, activity: 'idle', calls: [], inserted: [], contextBuilds: 0, timers,
    host: { addEventListener() {}, removeEventListener() {} },
    useRef(value) { const index = cursor++; return hooks[index] ??= { current: value } },
    useCallback(fn, deps) {
      const index = cursor++
      if (!same(hooks[index]?.deps, deps)) hooks[index] = { deps, fn }
      return hooks[index].fn
    },
    useEffect(fn, deps) {
      const index = cursor++
      if (same(hooks[index]?.deps, deps)) return
      effects.push(() => {
        hooks[index]?.cleanup?.()
        hooks[index] = { deps, cleanup: fn() }
      })
    },
    subscribe(kind, listener) { listeners[kind].add(listener); return () => listeners[kind].delete(listener) },
    changeBridge(bridge) { env.bridge = bridge; for (const fn of listeners.bridge) fn() },
    visibility(hidden) { globalThis.document.visibilityState = hidden ? 'hidden' : 'visible'; for (const fn of listeners.visibilitychange) fn() },
    dispose() { for (const hook of hooks) hook?.cleanup?.() },
    changePrefs(patch) { Object.assign(env.prefs, patch); for (const fn of listeners.prefs) fn() },
    changeRoute(route) { env.route = route; for (const fn of listeners.route) fn() },
    render(input, flush = true) {
      cursor = 0
      const controls = usePredict(input)
      if (flush) while (effects.length) effects.shift()()
      return controls
    },
    flushTimers() {
      let remaining = 100
      while (timers.size) {
        assert.ok(remaining-- > 0, 'timer loop did not settle')
        const [id, fn] = timers.entries().next().value
        timers.delete(id)
        fn()
      }
    },
    async resolve(index, result) { env.calls[index].resolve(result); await Promise.resolve(); await Promise.resolve() },
  }
  env.bridge = {
    note() {}, metric() {},
    predict(request, signal) {
      const deferred = Promise.withResolvers()
      env.calls.push({ request, signal, ...deferred })
      return deferred.promise
    },
  }
  globalThis[ENV] = env
  globalThis.window = {
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id },
    clearTimeout(id) { timers.delete(id) },
  }
  globalThis.document = {
    visibilityState: 'visible', querySelector: () => env.host,
    addEventListener(type, listener) { listeners[type]?.add(listener) },
    removeEventListener(type, listener) { listeners[type]?.delete(listener) },
  }
  const liveRef = { current: { draft: '', phase: 'plain', removed: false, inputActions: { setDraft: text => env.inserted.push(text) } } }
  env.input = { sessionId: 'session-a', liveRef, draft: '', phase: 'plain', turnsLength: 2, turns: identity().turns, sessionRunning: false }
  return env
}

test('manual retry reruns the real hook after cached text or intentional silence', async () => {
  for (const text of ['一个建议', '']) {
    const env = environment()
    const controls = env.render(env.input)
    env.flushTimers()
    await env.resolve(0, { text, empty: text === '' })
    controls.request()
    env.flushTimers()
    assert.equal(env.calls.length, 1, 'automatic requests reuse the exact cached result')
    controls.requestNow()
    env.flushTimers()
    assert.equal(env.calls.length, 2, 'manual retry bypasses cached results')
    await env.resolve(1, { text: '新的角度' })
    assert.equal(env.ghost, '新的角度')
  }
})

test('old responses cannot replace a manual retry or finish its activity indicator', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  controls.requestNow()
  env.flushTimers()
  await env.resolve(0, { text: '旧回答' })
  assert.equal(env.ghost, null)
  assert.equal(env.activity, 'running')
  await env.resolve(1, { text: '新回答' })
  assert.equal(env.ghost, '新回答')
  assert.equal(env.activity, 'idle')
})

test('an old response arriving last cannot overwrite the newer visible result', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  controls.requestNow()
  env.flushTimers()
  await env.resolve(1, { text: '保留这个新回答' })
  await env.resolve(0, { text: '迟到的旧回答' })
  assert.equal(env.ghost, '保留这个新回答')
  controls.clear()
  assert.equal(controls.accept('Tab'), false, 'hidden cached text cannot be accepted')
})

test('model, effort, temperature and prompt changes immediately invalidate the hook', async () => {
  const env = environment()
  env.render(env.input)
  env.flushTimers()
  env.changeRoute({ provider: 'new-provider', model: 'new-model', effort: 'high' })
  env.flushTimers()
  await env.resolve(0, { text: '来自旧模型' })
  assert.equal(env.ghost, null)
  assert.equal(env.calls[1].request.effort, 'high')
  env.changePrefs({ temperature: 0.8, promptOverride: '补充一个不同角度' })
  env.flushTimers()
  await env.resolve(1, { text: '来自旧设置' })
  assert.equal(env.ghost, null)
  assert.equal(env.calls[2].request.temperature, 0.8)
  assert.equal(env.calls[2].request.promptOverride, '补充一个不同角度')
  await env.resolve(2, { text: '来自当前设置' })
  assert.equal(env.ghost, '来自当前设置')
  env.changePrefs({ metrics: true })
  env.flushTimers()
  assert.equal(env.calls.length, 3, 'metrics-only change does not call the model')
})

test('same-length context changes and session switches reject old responses', async () => {
  const env = environment()
  env.render(env.input)
  env.flushTimers()
  const next = { ...env.input, turns: [{ role: 'user', text: '换个问题' }, env.input.turns[1]] }
  env.render(next)
  env.flushTimers()
  await env.resolve(0, { text: '旧上下文' })
  assert.equal(env.ghost, null)
  env.render({ ...next, sessionId: 'session-b' })
  env.flushTimers()
  await env.resolve(1, { text: '旧会话' })
  assert.equal(env.ghost, null)
  await env.resolve(2, { text: '当前会话' })
  assert.equal(env.ghost, '当前会话')
})

test('accept refuses a stale suggestion even before the invalidation effect runs', async () => {
  const env = environment()
  env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '先前的建议' })
  const controls = env.render({ ...env.input, sessionId: 'session-b' }, false)
  assert.equal(controls.visible(), false)
  assert.equal(controls.accept('Tab'), false)
  assert.deepEqual(env.inserted, [])
})

test('100 unchanged focus and ownership checks reuse one context projection', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '先检查共同假设。' })
  for (let i = 0; i < 100; i += 1) { controls.request(); controls.visible() }
  assert.equal(env.contextBuilds, 1)
  assert.equal(env.calls.length, 1)
  assert.equal(env.timers.size, 0)
})

test('an empty conversation schedules no retry timers and wakes when context arrives', () => {
  const env = environment()
  env.render({ ...env.input, turns: [], turnsLength: 0 })
  assert.equal(env.timers.size, 0)
  assert.equal(env.calls.length, 0)
  env.render(env.input)
  env.flushTimers()
  assert.equal(env.calls.length, 1)
})

test('late bridge readiness wakes prediction without startup probe timers', () => {
  const env = environment()
  const bridge = env.bridge
  env.bridge = null
  env.render(env.input)
  assert.equal(env.timers.size, 0)
  env.changeBridge(bridge)
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  env.dispose()
  assert.equal(env.calls[0].signal.aborted, true)
})

test('hidden pages cancel real transport and do no projection or retry work', async () => {
  const env = environment()
  env.visibility(true)
  const controls = env.render(env.input)
  controls.requestNow()
  assert.equal(env.contextBuilds, 0)
  assert.equal(env.timers.size, 0)
  env.visibility(false)
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  env.visibility(true)
  assert.equal(env.calls[0].signal.aborted, true)
  await env.resolve(0, { text: '已经隐藏的结果' })
  assert.equal(env.ghost, null)
  assert.equal(env.timers.size, 0)
})

test('one host failure is not multiplied by client retries or repeated focus', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '', empty: false })
  for (let i = 0; i < 100; i += 1) { controls.request(); env.flushTimers() }
  assert.equal(env.calls.length, 1)
  assert.equal(env.timers.size, 0)
  controls.requestNow()
  env.flushTimers()
  assert.equal(env.calls.length, 2)
})

test('manual prediction reads fresh context even when the streaming projection is gated', () => {
  const env = environment()
  const controls = env.render({
    ...env.input, turns: [], turnsLength: 0, sessionRunning: true,
    readContext: () => ({ turns: env.input.turns }),
  })
  assert.equal(env.contextBuilds, 0)
  controls.requestNow()
  env.flushTimers()
  assert.deepEqual(env.calls[0].request.turns, env.input.turns)
})

test('route settings notify immediately and keep working when localStorage is unavailable', async () => {
  const { getRouteChoice, setRouteChoice, subscribeRouteChoice } = await import('../src/client/tracePanel.ts')
  let stored = null
  let unavailable = false
  let storageListener
  let changes = 0
  globalThis.window = {
    localStorage: {
      getItem() { return stored },
      setItem(_key, value) { if (unavailable) throw new Error('storage disabled'); stored = value },
    },
    addEventListener(_type, listener) { storageListener = listener },
    removeEventListener() { storageListener = undefined },
  }
  const stop = subscribeRouteChoice(() => { changes += 1 })
  setRouteChoice({ provider: 'p', model: 'm', effort: 'high' })
  assert.equal(changes, 1)
  setRouteChoice({ provider: 'p', model: 'm', effort: 'high' })
  assert.equal(changes, 1, 'unchanged settings do not invalidate predictions')
  unavailable = true
  setRouteChoice({ provider: 'p', model: 'm', effort: 'low' })
  assert.equal(getRouteChoice().effort, 'low')
  assert.equal(changes, 2)
  stored = JSON.stringify({ provider: 'another-window', model: 'm' })
  storageListener({ key: 'dsh-next-prompt.route' })
  assert.equal(getRouteChoice().provider, 'another-window')
  assert.equal(changes, 3)
  stop()
  assert.equal(storageListener, undefined)
})
