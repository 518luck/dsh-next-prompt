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

test('the turn key isolates sessions, uses exact content on older hosts and ignores prediction settings', () => {
  const tail = '相同的长尾'.repeat(180)
  const a = identity({ turns: [{ role: 'user', text: `先别改代码${tail}` }] })
  const b = identity({ turns: [{ role: 'user', text: `直接改代码${tail}` }] })
  assert.equal(a.turns[0].text.slice(-600), b.turns[0].text.slice(-600))
  assert.notEqual(predictionKey(a), predictionKey(b))
  const base = identity()
  for (const patch of [
    { provider: 'other' }, { model: 'other' },
    { effort: 'high' }, { temperature: 0.8 }, { prompt: 'A different instruction' },
    { turns: base.turns.map((turn) => ({ ...turn, provider: 'other', model: 'other' })) },
  ]) assert.equal(predictionKey(base), predictionKey({ ...base, ...patch }))
  assert.notEqual(predictionKey(base), predictionKey(identity({sessionId: 'session-b'})))
  assert.notEqual(predictionKey(base), predictionKey(identity({turns: base.turns.map(turn => ({ ...turn, role: 'user' }))})))
})

test('the session key contains a single lossless JSON encoding of quoted legacy turns', () => {
  const sessionId = 'a"],["b'
  const turns = [{ role: 'assistant', text: '"\n\\你好'.repeat(3000) }]
  const key = predictionKey(identity({ sessionId, turns }))
  assert.deepEqual(JSON.parse(key), [sessionId, [['assistant', turns[0].text]]])
  assert.notEqual(key, predictionKey(identity({ sessionId: 'a', turns })))
})

test('identical new replies get separate turns while paging in older messages does not', () => {
  const last = { role: 'assistant', text: '已完成', replyId: '42' }
  const key = turns => predictionKey(identity({turns}))
  assert.equal(key([last]), key([...identity().turns, last]))
  assert.notEqual(key([last]), key([{ ...last, replyId: '43' }]))
  assert.notEqual(key([last]), key([{ ...last, text: '未完成' }]))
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
  './editor.ts': `export const composerCard=()=>globalThis.${ENV}.host; export const editorHost=()=>globalThis.${ENV}.host; export const focusEditor=host=>host.focus?.(); export const isEditorTarget=()=>true; export const setEditorCaret=()=>{};`,
  '../prompt.ts': `export const DEFAULT_PROMPT='Default prediction instruction';`,
  './predict.ts': `export const getActiveBridge=()=>globalThis.${ENV}.bridge; export const subscribeActiveBridge=f=>globalThis.${ENV}.subscribe('bridge',f);`,
  './tracePanel.ts': `export const setSessionId=()=>{}; export const refreshPanel=()=>{}; export const getRouteChoice=()=>globalThis.${ENV}.route; export const subscribeRouteChoice=f=>globalThis.${ENV}.subscribe('route',f);`,
  './prefs.ts': `export const learnPreferences=(...args)=>globalThis.${ENV}.learned.push(args); export const getPrefs=()=>globalThis.${ENV}.prefs; export const subscribePrefs=f=>globalThis.${ENV}.subscribe('prefs',f);`,
  './activity.ts': `export const setActivity=x=>{globalThis.${ENV}.activity=x};`,
  './overlay.ts': `export const dialogOpen=()=>globalThis.${ENV}.dialogOpen(); export const hideSuggestion=()=>{globalThis.${ENV}.ghost=null}; export const markAccepted=()=>{}; export const showPending=()=>{globalThis.${ENV}.ghost=null}; export const showSuggestion=text=>globalThis.${ENV}.show(text); export const suggestionVisible=()=>globalThis.${ENV}.ghost!==null;`,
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
    prefs: { enabled: true, temperature: 0.5, promptOverride: '', metrics: false, saveContexts: false },
    ghost: null, activity: 'idle', calls: [], inserted: [], timers,
    metrics: [], learned: [], canPaint: true,
    dialogOpen() { return false },
    show(text) { env.ghost = env.canPaint ? text : null; return env.canPaint },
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
    changePrefs(patch) { env.prefs = {...env.prefs, ...patch}; for (const fn of listeners.prefs) fn() },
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
    note() {}, metric(event) { env.metrics.push(event) },
    async cachedPrediction() {},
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
  env.input = { sessionId: 'session-a', pendingLearning: { current: undefined }, liveRef, draft: '', phase: 'plain', turnsLength: 2, turns: identity().turns, sessionRunning: false }
  return env
}

test('only dispatched predictions allocate a transport and count routes, once per snapshot', async t => {
  const env = environment()
  t.after(() => env.dispose())
  const notes = []
  env.bridge.note = text => notes.push(text)
  env.prefs.metrics = true
  const Controller = globalThis.AbortController
  let controllers = 0
  globalThis.AbortController = class extends Controller {
    constructor() { super(); controllers++ }
  }
  t.after(() => { globalThis.AbortController = Controller })
  let reads = 0
  const turns = Array.from({ length: 10_000 }, (_, i) => ({
    get role() { reads++; return i % 2 ? 'assistant' : 'user' },
    text: String(i), replyId: String(i + 1),
  }))
  const input = { ...env.input, turns, turnsLength: turns.length, assistantShape: 'no route' }
  const controls = env.render(input)
  assert.equal(env.timers.size, 1)
  assert.ok(reads < 10)
  assert.equal(controllers, 0)
  assert.deepEqual(notes, [])
  env.render({ ...input, draft: '取消' })
  env.flushTimers()
  assert.equal(env.calls.length, 0)
  assert.deepEqual(env.metrics.map(event => event.outcome), ['typing'])
  env.render(input)
  env.flushTimers()
  assert.equal(controllers, 1)
  assert.ok(reads >= turns.length && reads < turns.length + 20)
  assert.deepEqual(notes, ['requesting (10000 turns, 5000 assistant, 0 routed, auto)', 'shape: no route'])
  await env.resolve(0, { text: '确认' })
  reads = 0
  controls.requestNow()
  assert.equal(controllers, 2)
  assert.ok(reads < 10, 'manual refresh should reuse the same projection counts')
  assert.match(notes.at(-2), /5000 assistant, 0 routed, manual/)
})

test('typing invalidates one pending attempt once, and draft focus avoids dialog scans', t => {
  const env = environment()
  t.after(() => env.dispose())
  const listeners = {}
  env.host.addEventListener = (name, fn) => { listeners[name] = fn }
  env.prefs.metrics = true
  const controls = env.render(env.input)
  const cancel = t.mock.method(PredictionCache.prototype, 'cancel')
  let dialogs = 0
  env.dialogOpen = () => { dialogs++; return false }
  listeners.paste()
  for (let i = 1; i <= 100; i++) {
    listeners.beforeinput()
    listeners.input()
    env.input.liveRef.current.draft = 'a'.repeat(i)
    env.render({ ...env.input, draft: env.input.liveRef.current.draft })
    listeners.focusin({ target: env.host })
  }
  assert.equal(cancel.mock.callCount(), 1)
  assert.equal(dialogs, 0)
  assert.equal(env.timers.size, 0)
  assert.deepEqual(env.metrics.map(event => event.outcome), ['typing'])
  env.dialogOpen = () => { dialogs++; return true }
  controls.requestNow()
  assert.equal(dialogs, 1, 'manual prediction still checks for dialogs over a draft')
  assert.equal(env.calls.length, 0)
  env.dialogOpen = () => false
  controls.requestNow()
  listeners.focusin({ target: env.host })
  assert.equal(env.calls[0].signal.aborted, false, 'draft focus keeps a manual refresh alive')
  env.dialogOpen = () => true
  listeners.focusin({ target: env.host })
  assert.equal(env.calls[0].signal.aborted, true, 'a modal can still cancel the active refresh')
})

test('acceptance reuses the resolved editor and still verifies overlay ownership', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '确认一下。' })
  const editor = env.host
  let lookups = 0
  Object.defineProperty(env, 'host', { get() { lookups++; return editor } })
  assert.equal(controls.accept('Tab', {}), false)
  assert.equal(controls.accept('Tab', editor), true)
  assert.equal(lookups, 0)
  assert.deepEqual(env.inserted, ['确认一下。'])
  env.dispose()
})

test('unusual model choices reach the ghost and the accepted draft unchanged', async () => {
  for (const text of ['我先试试', '好的，谢谢。', '我重启了，还是不行。', '改成按 Tab 接受。']) {
    const env = environment()
    const controls = env.render(env.input)
    env.flushTimers()
    await env.resolve(0, { text, scene: 'unclear', shape: 'result' })
    assert.equal(env.ghost, text)
    assert.deepEqual(env.inserted, [])
    assert.equal(controls.accept('Tab'), true)
    assert.deepEqual(env.inserted, [text])
    assert.equal(env.calls.length, 1)
    env.dispose()
  }
})

test('editing an accepted draft keeps the original panel preview but retires its acceptance marker', async () => {
  for (const key of ['Tab', 'ArrowRight']) {
    const env = environment()
    const text = '请再核对一下。'
    const { liveRef, turns } = env.input
    const draft = value => {
      liveRef.current.draft = value
      env.render({ ...env.input, draft: value, turns: value ? [] : turns })
    }
    // The composer selector suppresses turns while typing. Its reader still
    // knows which reply owns the result, including edits to that reply.
    let current = turns
    env.input.readContext = () => ({ turns: current })
    const controls = env.render(env.input)
    env.flushTimers()
    await env.resolve(0, { text })
    assert.equal(controls.acceptedSuggestion(), undefined)
    assert.equal(controls.accept(key), true)
    draft(text)
    assert.equal(controls.suggestion(), undefined)
    assert.equal(controls.panelSuggestion(), text)
    assert.equal(controls.acceptedSuggestion(), text)
    assert.equal(controls.accept(key), false)
    assert.deepEqual(env.inserted, [text])
    current = [{ role: 'assistant', text: '另一轮回复' }]
    assert.equal(controls.panelSuggestion(), undefined)
    assert.equal(controls.acceptedSuggestion(), undefined)
    current = turns
    draft(text + '改一下。')
    assert.equal(controls.panelSuggestion(), text)
    assert.equal(controls.acceptedSuggestion(), undefined)
    draft(text)
    assert.equal(controls.acceptedSuggestion(), undefined, 'typing the same text does not count as accepting')
    draft('')
    env.flushTimers()
    assert.equal(controls.suggestion(), text)
    assert.equal(env.calls.length, 1)
    assert.deepEqual(env.metrics, [])
    env.dispose()
  }
})

test('an identical draft in another session inherits neither the preview nor acceptance', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  const text = '请复核'
  await env.resolve(0, { text })
  controls.accept('Tab')
  env.input.liveRef.current.draft = text
  const input = { ...env.input, draft: text }
  env.render(input)
  assert.equal(controls.acceptedSuggestion(), text)
  env.render({ ...input, sessionId: 'other' })
  assert.equal(controls.panelSuggestion(), undefined)
  assert.equal(controls.acceptedSuggestion(), undefined)
  env.render(input)
  assert.equal(controls.acceptedSuggestion(), undefined)
  env.dispose()
})

test('manual refresh over a draft only sends conversation turns and survives refocusing and editing', async () => {
  const env = environment()
  const listeners = {}
  env.host.addEventListener = (name, callback) => { listeners[name] = callback }
  const { turns, liveRef } = env.input
  const renderDraft = draft => {
    liveRef.current.draft = draft
    return env.render({ ...env.input, draft, turns: draft ? [] : turns, readContext: () => ({ turns }) })
  }
  const controls = renderDraft('尚未发送的草稿')
  controls.request()
  env.flushTimers()
  assert.equal(env.calls.length, 0, 'a draft still blocks automatic predictions')
  controls.requestNow()
  assert.equal(env.calls.length, 1)
  const { request, signal } = env.calls[0]
  assert.equal(request.mode, 'manual')
  assert.deepEqual(request.turns, turns)
  assert.doesNotMatch(JSON.stringify(request), /尚未发送的草稿/)
  listeners.focusin({ target: env.host })
  listeners.beforeinput()
  listeners.input()
  renderDraft('继续编辑的草稿')
  assert.equal(signal.aborted, false)
  await env.resolve(0, { text: '刷新的建议' })
  assert.equal(controls.panelSuggestion(), '刷新的建议')
  assert.equal(controls.suggestion(), undefined)
  assert.equal(controls.acceptedSuggestion(), undefined)
  assert.equal(env.ghost, null)
  assert.equal(controls.accept('Tab'), false)
  assert.equal(liveRef.current.draft, '继续编辑的草稿')
  assert.deepEqual(env.inserted, [])
  renderDraft('')
  env.flushTimers()
  assert.equal(controls.suggestion(), '刷新的建议')
  assert.equal(env.calls.length, 1)
  env.dispose()
})

test('a restored draft looks up the original once without a prediction, insertion or metrics', async () => {
  const env = environment()
  env.prefs.metrics = true
  const draft = env.input.liveRef.current.draft = '这里是恢复的草稿'
  const turns = [...env.input.turns, { role: 'assistant', text: '最后一条回复', replyId: '42' }]
  const controls = env.render({ ...env.input, draft, turns: [], readContext: () => ({ turns }) })
  const reads = []
  env.bridge.cachedPrediction = async request => { reads.push(request); return '预测原文' }
  assert.equal(reads.length, 0)
  assert.equal(controls.panelSuggestion(), undefined)
  assert.equal(controls.panelSuggestion(), undefined)
  await Promise.resolve()
  assert.equal(controls.panelSuggestion(), '预测原文')
  assert.equal(controls.acceptedSuggestion(), undefined)
  assert.equal(controls.accept('Tab'), false)
  assert.equal(reads.length, 1)
  assert.equal(reads[0].replyId, '42')
  assert.equal(reads[0].sessionId, env.input.sessionId)
  assert.doesNotMatch(JSON.stringify(reads), /这里是恢复的草稿/)
  assert.equal(env.calls.length, 0)
  assert.deepEqual(env.metrics, [])
  assert.deepEqual(env.inserted, [])
  env.dispose()
})

test('a late cache lookup cannot replace the result of a manual refresh', async () => {
  const env = environment()
  const draft = env.input.liveRef.current.draft = '继续编辑'
  const controls = env.render({ ...env.input, draft })
  const lookup = Promise.withResolvers()
  env.bridge.cachedPrediction = () => lookup.promise
  assert.equal(controls.panelSuggestion(), undefined)
  controls.requestNow()
  assert.equal(controls.refreshing(), true)
  await env.resolve(0, { text: '新预测' })
  lookup.resolve('旧建议')
  await Promise.resolve()
  assert.equal(controls.panelSuggestion(), '新预测')
  assert.equal(controls.refreshing(), false)
  assert.equal(env.calls.length, 1)
  env.dispose()
})

test('manual refresh replaces the panel result without replacing the accepted draft', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '已采纳的原文' })
  assert.equal(controls.accept('Tab'), true)
  const draft = env.inserted[0]
  env.input.liveRef.current.draft = draft
  env.render({ ...env.input, draft })
  controls.requestNow()
  assert.equal(env.calls.length, 2)
  assert.equal(controls.panelSuggestion(), '已采纳的原文')
  await env.resolve(1, { text: '新预测' })
  assert.equal(controls.panelSuggestion(), '新预测')
  assert.equal(controls.acceptedSuggestion(), undefined)
  assert.equal(env.ghost, null)
  assert.equal(env.input.liveRef.current.draft, draft)
  assert.deepEqual(env.inserted, [draft])
  env.dispose()
})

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

test('changing model or settings waits for refresh and a new turn uses current settings', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '第一次预测' })
  env.changeRoute({ provider: 'new-provider', model: 'new-model', effort: 'high' })
  env.changePrefs({ temperature: 0.8, promptOverride: '我的提示词' })
  controls.request()
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  assert.equal(env.ghost, '第一次预测')
  controls.requestNow()
  const refresh = env.calls[1].request
  assert.equal(refresh.mode, 'manual')
  assert.equal(refresh.effort, 'high')
  assert.equal(refresh.temperature, 0.8)
  assert.equal(refresh.promptOverride, '我的提示词')
  await env.resolve(1, { text: '已刷新' })
  env.render({ ...env.input, turns: [...env.input.turns, ...env.input.turns] })
  env.flushTimers()
  assert.equal(env.calls.length, 3)
  assert.equal(env.calls[2].request.promptOverride, refresh.promptOverride)
  assert.equal(env.calls[2].request.mode, 'auto')
  env.dispose()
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

test('a refused editor insertion never falls through to a whole-draft replacement', async () => {
  const env = environment()
  env.prefs.metrics = true
  const actions = env.input.liveRef.current.inputActions
  actions.captureInsertion = () => ({ start: 0, end: 0, draftRev: 1 })
  actions.insertText = () => false
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '不应覆盖新草稿' })
  assert.equal(controls.accept('Tab'), false)
  assert.deepEqual(env.inserted, [])
  assert.deepEqual(env.metrics.map(event => event.kind), ['attempt', 'shown'])
  env.dispose()
})

test('100 unchanged focus and ownership checks reuse one context projection', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '先检查共同假设。' })
  for (let i = 0; i < 100; i += 1) { controls.request(); controls.visible() }
  assert.equal(env.calls[0].request.turns, env.input.turns)
  assert.equal('context' in env.calls[0].request, false)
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
  assert.equal(env.calls.length, 0)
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

test('resuming, refocusing and clearing a draft restore the latest manual result, including silence', async () => {
  for (const text of ['这次用新建议', '']) {
    const env = environment()
    const controls = env.render(env.input)
    env.flushTimers()
    await env.resolve(0, { text: '第一条' })
    controls.dismiss()
    controls.requestNow()
    assert.equal(env.timers.size, 0)
    await env.resolve(1, { text, empty: text === '' })
    env.visibility(true)
    env.visibility(false)
    env.render({ ...env.input, draft: '输入了几个字' })
    env.render({ ...env.input, sessionRoute: { provider: 'p', model: 'another' } })
    controls.request()
    env.flushTimers()
    assert.equal(env.calls.length, 2)
    assert.equal(env.ghost, text || null)
    controls.requestNow()
    await env.resolve(2, { text: '最后一条' })
    assert.equal(env.ghost, '最后一条')
    assert.equal(env.calls.length, 3)
    env.dispose()
  }
})

test('no prediction on a user message or while streaming, then exactly one for the completed reply', () => {
  const env = environment()
  const user = { ...env.input, turns: env.input.turns.slice(0, 1) }
  const controls = env.render(user)
  controls.requestNow()
  env.render({ ...env.input, sessionRunning: true })
  controls.requestNow()
  env.flushTimers()
  assert.equal(env.calls.length, 0)
  env.render(env.input)
  controls.request()
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  assert.equal(env.calls[0].request.mode, 'auto')
  env.dispose()
})

test('a manual refresh during debounce replaces the timer, and a newer reply retires stale work', async () => {
  const env = environment()
  let turns = env.input.turns
  const controls = env.render({ ...env.input, readContext: () => ({ turns }) })
  assert.equal(env.timers.size, 1)
  controls.requestNow()
  assert.equal(env.activity, 'running')
  assert.equal(env.timers.size, 0)
  assert.equal(env.calls[0].request.mode, 'manual')
  turns = [...turns, { role: 'assistant', text: '后续回复' }]
  await env.resolve(0, { text: '过期建议' })
  assert.equal(env.activity, 'idle')
  assert.equal(env.ghost, null)
  env.render({ ...env.input, turns })
  env.flushTimers()
  assert.equal(env.calls.length, 2)
  assert.equal(env.calls[1].request.mode, 'auto')
  env.dispose()
})

test('a cancelled model call cannot run twice when the draft clears, manual retry still works', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  env.render({ ...env.input, draft: '打断' })
  assert.equal(env.calls[0].signal.aborted, true)
  env.render(env.input)
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  await env.resolve(0, { text: '已过期' })
  assert.equal(env.ghost, null)
  controls.requestNow()
  await env.resolve(1, { text: '重新预测' })
  assert.equal(env.ghost, '重新预测')
  env.dispose()
})

test('shown metrics count the first successful paint of a cached result', async () => {
  const env = environment()
  env.prefs.metrics = true
  env.canPaint = false
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '稍后展示' })
  assert.equal(controls.visible(), false)
  assert.equal(controls.suggestion(), undefined)
  assert.deepEqual(env.metrics.map(event => event.kind), ['attempt'])
  env.canPaint = true
  controls.request()
  assert.equal(controls.visible(), true)
  assert.equal(controls.suggestion(), '稍后展示')
  controls.clear()
  assert.equal(controls.suggestion(), undefined)
  controls.request()
  assert.equal(env.calls.length, 1)
  assert.equal(controls.accept('Tab'), true)
  assert.deepEqual(env.metrics.map(event => event.kind), ['attempt', 'shown', 'accepted'])
  assert.ok(env.metrics[1].id)
  assert.equal(env.metrics[1].id, env.metrics[2].id)
  controls.request()
  assert.equal(controls.accept('Tab'), true)
  assert.equal(env.calls.length, 1)
  assert.deepEqual(env.metrics.map(e => e.kind), ['attempt', 'shown', 'accepted', 'shown', 'accepted'])
  assert.notEqual(env.metrics[3].id, env.metrics[1].id)
  assert.equal(env.metrics[3].id, env.metrics[4].id)
  assert.equal('captureId' in env.calls[0].request, false)
  assert.doesNotMatch(JSON.stringify(env.metrics), /稍后展示|session-a|先讨论目标/)
})

test('temporarily disabling predictions restores the same result without an extra model call', async () => {
  const env = environment()
  env.prefs.metrics = true
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '第一条建议' })
  env.changePrefs({ enabled: false })
  assert.equal(env.ghost, null)
  env.changePrefs({ enabled: true })
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  assert.equal(env.ghost, '第一条建议')
  controls.dismiss()
  assert.deepEqual(env.metrics.map(event => event.kind), ['attempt', 'shown', 'dismissed'])
  assert.equal(env.metrics[1].id, env.metrics[2].id)
  env.dispose()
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
  storageListener({ key: 'dsh-next-suggestion.route' })
  assert.equal(getRouteChoice().provider, 'another-window')
  assert.equal(changes, 3)
  stop()
  assert.equal(storageListener, undefined)
})

test('attachment, pending and read-only gates are checked at send, return and acceptance', async () => {
  const env = environment()
  const live = env.input.liveRef.current
  const controls = env.render({ ...env.input, blocked: true })
  controls.requestNow()
  assert.equal(env.calls.length, 0)
  env.render(env.input)
  env.flushTimers()
  live.blocked = true
  await env.resolve(0, { text: '旧内容' })
  assert.equal(env.ghost, null)
  live.blocked = false
  controls.request()
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  controls.requestNow()
  await env.resolve(1, { text: '新内容' })
  live.blocked = true
  assert.equal(controls.accept('ArrowRight'), false)
  assert.deepEqual(env.inserted, [])
  env.dispose()
})

test('a restored display keeps the original record id separate from this attempt only with consent', async () => {
  for (const saveContexts of [true, false]) {
    const env = environment()
    env.changePrefs({ metrics: true, saveContexts })
    const controls = env.render(env.input)
    env.flushTimers()
    await env.resolve(0, { text: '恢复的建议', usage: { cached: true }, sourceRecordId: 'original' })
    assert.equal(controls.accept('Tab'), true)
    const [attempt, display, accepted] = env.metrics
    assert.notEqual(attempt.attemptId, 'original')
    assert.equal(display.attemptId, attempt.attemptId)
    assert.equal(display.sourceRecordId, saveContexts ? 'original' : undefined)
    assert.equal(accepted.id, display.id)
    assert.doesNotMatch(JSON.stringify(env.metrics), /恢复的建议|session-a/)
    env.dispose()
  }
})

test('full capture uses the dispatch-time attempt id and never copies text into decision metrics', async () => {
  const env = environment()
  env.prefs.metrics = true
  const turns = [{ role: 'user', text: '问题'.repeat(5000) }, { role: 'assistant', text: '回答' }]
  const controls = env.render({ ...env.input, turns })
  env.changePrefs({ saveContexts: true })
  env.flushTimers()
  const first = env.calls[0].request.captureId
  assert.ok(first)
  assert.equal(env.calls[0].request.turns, turns)
  assert.equal('context' in env.calls[0].request, false)
  await env.resolve(0, { text: '做个验证', shape: 'instruction', usage: { inputTokens: 5023 } })
  assert.equal(env.metrics[0].attemptId, first)
  assert.equal(env.metrics[0].usage.inputTokens, 5023)
  controls.clear()
  controls.request()
  assert.equal(env.calls.length, 1, 'cached suggestions do not start a new capture')
  controls.dismiss()
  assert.deepEqual(env.metrics.at(-1), { kind: 'dismissed', id: env.metrics[1].id })
  controls.requestNow()
  const second = env.calls[1].request.captureId
  assert.ok(second)
  assert.notEqual(second, first)
  await env.resolve(1, { text: '再验证一次' })
  assert.equal(controls.accept('Tab'), true)
  assert.deepEqual(env.metrics.at(-1), { kind: 'accepted', key: 'Tab', id: env.metrics.at(-2).id })
  assert.doesNotMatch(JSON.stringify(env.metrics), /问题|回答|验证|context|candidate|includeText/)
  env.dispose()
})

test('changing capture never invalidates a turn and disabling either preference suppresses capture', async () => {
  const env = environment()
  env.prefs.metrics = true
  const controls = env.render(env.input)
  env.flushTimers()
  assert.equal('captureId' in env.calls[0].request, false)
  await env.resolve(0, { text: '', empty: true })
  env.changePrefs({ saveContexts: true })
  controls.request()
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  controls.requestNow()
  assert.ok(env.calls[1].request.captureId)
  await env.resolve(1, { text: '', empty: true })
  assert.equal(env.calls[1].request.captureId, env.metrics.at(-1).attemptId)
  env.changePrefs({ metrics: false })
  controls.requestNow()
  assert.equal('captureId' in env.calls[2].request, false)
  env.dispose()
})

test('a first manual prediction supplies the same turn, even when empty', async () => {
  const env = environment()
  const controls = env.render(env.input)
  controls.requestNow()
  assert.equal(env.calls.length, 1)
  await env.resolve(0, { text: '', empty: true })
  controls.request()
  env.flushTimers()
  assert.deepEqual(env.calls.map(c => c.request.mode), ['manual'])
  env.dispose()
})

test('failures require a refresh even after the old cooldown, debounce cancellation is free', async t => {
  let time = 1000
  t.mock.method(Date, 'now', () => time)
  const env = environment()
  env.prefs.metrics = true
  const controls = env.render(env.input)
  env.render({ ...env.input, draft: '先' })
  env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '', empty: false })
  time += 16000
  controls.request()
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  controls.requestNow()
  await env.resolve(1, { text: '', empty: true })
  controls.request()
  assert.equal(env.timers.size, 0)
  assert.deepEqual(env.metrics.map(e => e.outcome), ['typing','failed','silent'])
  env.dispose()
})

test('both triggers use current preferences without automatically predicting again', async () => {
  const env = environment()
  const controls = env.render(env.input)
  env.flushTimers()
  await env.resolve(0, { text: '原建议' })
  assert.equal(env.calls[0].request.includeLearning, undefined)
  env.changePrefs({ personalize: true })
  controls.request()
  env.flushTimers()
  assert.equal(env.calls.length, 1)
  controls.requestNow()
  assert.equal(env.calls[1].request.includeLearning, true)
  await env.resolve(1, { text: '按偏好建议' })
  env.render({ ...env.input, turns: [...env.input.turns, ...env.input.turns] })
  env.flushTimers()
  assert.equal(env.calls[2].request.includeLearning, true)
  env.dispose()
})

test('the composer passes opt-in and templates without selecting a label or sending counts', () => {
  const env = environment()
  env.prefs.personalize = true
  env.prefs.preferenceHints = {
    intro: '参考统计。', shape: '表达{{total}}条 {{shape}}。', intent: '意图{{total}}条 {{intent}}。', boundary: '对话优先。',
  }
  const turns = [{ role: 'assistant', text: '代码修改已完成。' }]
  env.render({ ...env.input, turns })
  env.flushTimers()
  const first = env.calls[0].request
  assert.equal(first.includeLearning, true)
  assert.deepEqual(first.preferenceHints, env.prefs.preferenceHints)
  assert.doesNotMatch(JSON.stringify(first), /implementation|byIntent|byReply|preferredIntent|"preference"/)
  env.changePrefs({ promptOverride: '只用自定义提示词' })
  env.render({ ...env.input, turns: [...turns, { role: 'user', text: '我换个问题' }, { role: 'assistant', text: '其他回复' }] })
  env.flushTimers()
  assert.equal(env.calls[1].request.includeLearning, undefined)
  assert.equal(env.calls[1].request.preferenceHints, undefined)
  env.dispose()
})

test('focus during manual acceptance cannot cancel the insertion metric', async () => {
  const env = environment()
  env.prefs.metrics = true
  let focus
  env.host.addEventListener = (key, f) => { if (key === 'focusin') focus = f }
  env.host.focus = () => focus({ target: env.host })
  const controls = env.render(env.input)
  controls.requestNow()
  env.host.focus()
  assert.equal(env.calls[0].signal.aborted, false)
  await env.resolve(0, { text: '先压测一下' })
  assert.equal(controls.accept('Tab'), true)
  assert.equal(env.calls.length, 1)
  assert.equal(env.metrics[0].outcome, 'cancelled', 'the automatic timer was cancelled before dispatch')
  assert.deepEqual(env.metrics.slice(1).map(e => e.kind), ['attempt', 'shown', 'accepted'])
  assert.equal(env.metrics[2].mode, 'manual')
  env.dispose()
})

function learningInput(env, seq) {
  env.prefs.personalize = true
  env.input.pendingLearning.current = seq
  env.input.readContext = () => ({ turns: env.input.turns, userSeq: 7 })
  return env.render(env.input)
}

const previous = { shape: 'question', intent: 'explain', reply: 'implementation' }

test('the next fresh result learns only previous, once, even when next is empty', async () => {
  for (const text of ['', '请直接修改。']) {
    const env = environment()
    const controls = learningInput(env, 7)
    env.flushTimers()
    assert.deepEqual(env.learned, [])
    const result = { previous, text, empty: !text, shape: 'instruction', intent: 'modify' }
    await env.resolve(0, result)
    assert.equal(env.input.pendingLearning.current, undefined)
    assert.deepEqual(env.learned, [['question', 'explain', 'implementation']])
    controls.request()
    controls.requestNow()
    await env.resolve(1, result)
    assert.equal(env.learned.length, 1)
    assert.equal(env.calls.length, 2)
    env.dispose()
  }
})

test('no labels are inferred from history, stale results, cache hits or a suggestion itself', async () => {
  for (const [seq, result] of [
    [undefined, { text: '', previous }],
    [5, { text: '', previous }],
    [7, { text: '建议', previous, usage: { cached: true } }],
    [7, { text: '建议', shape: 'question', intent: 'verify' }],
  ]) {
    const env = environment()
    const controls = learningInput(env, seq)
    env.flushTimers()
    await env.resolve(0, result)
    if (result.text) controls.accept('Tab')
    assert.deepEqual(env.learned, [])
    env.dispose()
  }
})

test('a later send or disabled learning invalidates a dispatched vote', async () => {
  for (const current of [8, undefined]) {
    const env = environment()
    learningInput(env, 7)
    env.flushTimers()
    env.input.pendingLearning.current = current
    await env.resolve(0, { previous, text: '下一句' })
    assert.deepEqual(env.learned, [])
    assert.equal(env.input.pendingLearning.current, current)
    env.dispose()
  }
})

test('a failed attempt can still receive its first labels on manual retry', async () => {
  const env = environment()
  const controls = learningInput(env, 7)
  env.flushTimers()
  await env.resolve(0, { text: '' })
  assert.deepEqual(env.learned, [])
  controls.requestNow()
  await env.resolve(1, { previous: { intent: 'verify' }, text: '', empty: true })
  assert.deepEqual(env.learned, [[undefined, 'verify', undefined]])
  env.dispose()
})

test('a changed user boundary makes a late result ineligible for learning', async () => {
  const env = environment()
  learningInput(env, 7)
  env.flushTimers()
  env.input.readContext = () => ({ turns: env.input.turns, userSeq: 8 })
  await env.resolve(0, { previous, text: '下一句' })
  assert.deepEqual(env.learned, [])
  env.dispose()
})
