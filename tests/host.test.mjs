import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { abortable, AsyncTtlCache, LatestValue } from '../src/hostRuntime.ts'
import { fakeClock } from './fake-clock.mjs'

// Only protocol registration and metrics filesystem I/O are replaced. The real
// host orchestration, stream handling, prompt and context selection execute.
const FS = '__dshNextPromptHostFs'
const disk = { mkdir: 0, stat: 0, append: 0, rename: 0, records: [] }
globalThis[FS] = {
  async mkdir() { disk.mkdir++ },
  async stat() { disk.stat++; return { size: 0 } },
  async rename() { disk.rename++ },
  async appendFile(_path, value) { disk.append++; disk.records.push(...value.trim().split('\n').map(JSON.parse)) },
}
const mocks = {
  '@deepseek-ai/dsh-typert-protocol': 'export const Remote=()=>()=>{}; export class TypertRemoteService { constructor(ctx){this.ctx=ctx} }',
  'node:fs/promises': `export const mkdir=(...a)=>globalThis.${FS}.mkdir(...a); export const stat=(...a)=>globalThis.${FS}.stat(...a); export const rename=(...a)=>globalThis.${FS}.rename(...a); export const appendFile=(...a)=>globalThis.${FS}.appendFile(...a);`,
}
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/src/predict.ts') && specifier in mocks) {
      return { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.endsWith('/src/predict.ts')) {
      return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText }
    }
    return next(url, context)
  },
})
const { NextPromptService } = await import('../src/predict.ts')
loader.deregister()
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const answer = (text = '提交一下') => JSON.stringify({ scene: 'delivered', candidates: [{ shape: 'instruction', text }], selected: 0 })
const request = (sessionId = 'a') => ({ sessionId, turns: [{ role: 'user', text: '修好并验证这个问题' }] })
function environment(stream, extras = {}) {
  const count = { resolve: 0, stream: 0, derive: 0 }
  const llm = {
    async resolveModelInfo() { count.resolve++; return { reasoning: { efforts: [{ id: 'off' }] }, context: { contextWindow: 128000 } } },
    stream(options) { count.stream++; return stream(options, count.stream) },
  }
  const session = {
    requestContext: () => ({ provider: 'p', model: 'm' }),
    deriveMessages() { count.derive++; return [
      { role: 'user', content: [{ type: 'text', text: '修好并验证这个问题' }] },
      { role: 'assistant', content: [{ type: 'text', text: '修复完成，测试通过。' }] },
    ] },
  }
  let dispose
  const ctx = { get: (name) => ({ llm, sessions: { get: () => session }, ...extras })[name], effect: (fn) => { dispose = fn(); return dispose } }
  return { service: new NextPromptService(ctx), count, llm, session, dispose: () => dispose() }
}

// The channel has no timer. return()/abort release even a pending next().
test('status channel stays idle, coalesces frames and cleans up pending subscriptions', async () => {
  const channel = new LatestValue({ value: 0 })
  const controller = new AbortController()
  const subscriber = channel.subscribe(controller.signal)
  assert.deepEqual((await subscriber.next()).value, { value: 0 })
  assert.equal(channel.subscriberCount, 1)
  let settled = false
  const pending = subscriber.next().then((value) => { settled = true; return value })
  await flush()
  assert.equal(settled, false)
  channel.publish({ value: 1 })
  assert.deepEqual((await pending).value, { value: 1 })
  channel.publish({ value: 2 }); channel.publish({ value: 3 })
  assert.deepEqual((await subscriber.next()).value, { value: 3 })
  const blocked = subscriber.next()
  controller.abort()
  assert.equal((await blocked).done, true)
  assert.equal(channel.subscriberCount, 0)
  const returned = channel.subscribe()
  await returned.next()
  const next = returned.next()
  await returned.return()
  assert.equal((await next).done, true)
  assert.equal(channel.subscriberCount, 0)
})

test('capability cache shares in-flight work, expires and does not cache failures', async () => {
  let now = 0
  let loads = 0
  const cache = new AsyncTtlCache(30, 2, () => now)
  const deferred = Promise.withResolvers()
  const load = () => { loads++; return deferred.promise }
  const one = cache.get('m', load)
  const two = cache.get('m', load)
  assert.equal(one, two)
  deferred.resolve('capabilities')
  assert.equal(await one, 'capabilities')
  assert.equal(loads, 1)
  now = 31
  assert.equal(await cache.get('m', async () => { loads++; return 'new' }), 'new')
  assert.equal(loads, 2)
  await assert.rejects(cache.get('failure', async () => { throw new Error('temporary') }))
  assert.equal(await cache.get('failure', async () => 'recovered'), 'recovered')
})

test('successful predictions resolve capabilities once, including route-info reuse', async () => {
  const env = environment(async function* () { yield { type: 'text-delta', text: answer() } })
  await env.service.routeInfo('p', 'm', 'a')
  assert.equal((await env.service.predict(request())).text, '提交一下')
  assert.equal((await env.service.predict(request())).text, '提交一下')
  assert.deepEqual(env.count, { resolve: 1, stream: 2, derive: 2 })
})

test('malformed output gets one correction on the same effort; no four-call cascade', async () => {
  const efforts = []
  const env = environment(async function* (options) {
    efforts.push(options.reasoningEffort)
    yield { type: 'text-delta', text: 'not json' }
  })
  assert.equal((await env.service.predict(request())).text, '')
  assert.equal(env.count.stream, 2)
  assert.deepEqual(efforts, ['off', 'off'])
})

test('one format correction can recover without changing the suggestion contract', async () => {
  const env = environment(async function* (_options, index) {
    yield { type: 'text-delta', text: index === 1 ? 'bad json' : answer('先看两个方案的影响面') }
  })
  assert.equal((await env.service.predict(request())).text, '先看两个方案的影响面')
  assert.equal(env.count.stream, 2)
})

test('transport failures and intentional silence never trigger plugin retries', async () => {
  for (const response of [
    { type: 'finish', reason: { kind: 'error', failure: { message: 'authentication failed' } } },
    { type: 'text-delta', text: '{"scene":"unclear","candidates":[]}' },
  ]) {
    const env = environment(async function* () { yield response })
    await env.service.predict(request())
    assert.equal(env.count.stream, 1)
  }
})

test('caller cancellation reaches the model and closes an uncooperative iterator', async () => {
  let receivedSignal
  let returned = 0
  const env = environment((options) => {
    receivedSignal = options.signal
    return { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => { returned++; return { done: true } } }
  })
  const controller = new AbortController()
  const pending = env.service.predict(request(), controller.signal)
  await flush()
  assert.ok(receivedSignal)
  controller.abort()
  assert.equal((await pending).text, '')
  assert.equal(receivedSignal.aborted, true)
  assert.equal(returned, 1)
  assert.equal(env.count.stream, 1)
})

test('parallel sessions keep separate ownership and an old completion cannot replace new status', async () => {
  const waits = []
  const signals = []
  const env = environment((options) => {
    const deferred = Promise.withResolvers()
    waits.push(deferred); signals.push(options.signal)
    let emitted = false
    return { [Symbol.asyncIterator]() { return this },
      async next() { if (emitted) return { done: true }; emitted = true; return { done: false, value: await deferred.promise } },
      async return() { return { done: true } },
    }
  })
  const a = env.service.predict(request('a'))
  await flush()
  const b = env.service.predict(request('b'))
  await flush()
  assert.equal(signals[0].aborted, false)
  waits[1].resolve({ type: 'text-delta', text: answer('较新会话的建议') })
  await b
  waits[0].resolve({ type: 'text-delta', text: answer('旧会话迟到的建议') })
  await a
  assert.equal(env.service.status().output, '较新会话的建议')
  assert.equal(env.service.status().sessionId, 'b')
})

test('same-session replacement cancels stale model work', async () => {
  let firstSignal
  const env = environment((options, index) => {
    if (index === 1) {
      firstSignal = options.signal
      return { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => ({ done: true }) }
    }
    return (async function* () { yield { type: 'text-delta', text: answer('新的角度') } })()
  })
  const old = env.service.predict(request())
  await flush()
  const current = env.service.predict(request())
  assert.equal((await current).text, '新的角度')
  assert.equal((await old).text, '')
  assert.equal(firstSignal.aborted, true)
  assert.equal(env.service.status().output, '新的角度')
})

test('observe remains subscribed across idle and later predictions without polling', async () => {
  const env = environment(async function* () { yield { type: 'text-delta', text: answer() } })
  const controller = new AbortController()
  const observer = env.service.observe(controller.signal)[Symbol.asyncIterator]()
  await observer.next()
  const pending = observer.next()
  const prediction = env.service.predict(request())
  assert.equal((await pending).value.active, true)
  await prediction
  const last = await observer.next()
  assert.equal(last.value.active, false)
  const idle = observer.next()
  controller.abort()
  assert.equal((await idle).done, true)
})

test('metrics burst batches disk I/O and persists all events without touching the real filesystem', async () => {
  const env = environment(async function* () {})
  for (let i = 0; i < 100; i++) env.service.metric({ kind: 'shown', length: i })
  await flush()
  assert.equal(disk.mkdir, 1)
  assert.equal(disk.stat, 2)
  assert.equal(disk.append, 2)
  assert.equal(disk.records.length, 100)
})

test('pre-aborted waits consume an underlying rejection', async () => {
  const controller = new AbortController(); controller.abort()
  await assert.rejects(abortable(Promise.reject(new Error('underlying rejected')), controller.signal), /cancelled/)
  await new Promise(setImmediate)
})

test('watch return cancels work and releases all deadline timers; observe return has no timer', async () => {
  const realSet = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const timers = new Set()
  globalThis.setTimeout = (callback, delay, ...args) => {
    const timer = realSet(() => { timers.delete(timer); callback(...args) }, delay)
    timers.add(timer)
    return timer
  }
  globalThis.clearTimeout = (timer) => { timers.delete(timer); return realClear(timer) }
  try {
    let modelSignal
    const env = environment((options) => {
      modelSignal = options.signal
      return { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => ({ done: true }) }
    })
    const observer = env.service.observe()[Symbol.asyncIterator]()
    await observer.next()
    const waiting = observer.next()
    assert.equal(timers.size, 0)
    await observer.return()
    assert.equal((await waiting).done, true)
    const watcher = env.service.watch(request())[Symbol.asyncIterator]()
    await watcher.next()
    await flush()
    assert.equal(timers.size, 2, 'only the request-inactivity and model-call deadline timers exist')
    await watcher.return()
    await flush()
    assert.equal(modelSignal.aborted, true)
    assert.equal(timers.size, 0)
  } finally {
    for (const timer of timers) realClear(timer)
    globalThis.setTimeout = realSet
    globalThis.clearTimeout = realClear
  }
})

test('service disposal aborts active calls and ends persistent observers', async () => {
  let modelSignal
  const env = environment((options) => {
    modelSignal = options.signal
    return { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => ({ done: true }) }
  })
  const observer = env.service.observe()[Symbol.asyncIterator]()
  await observer.next()
  const pending = env.service.predict(request())
  await flush()
  await observer.next()
  const next = observer.next()
  env.dispose()
  assert.equal((await pending).text, '')
  assert.equal(modelSignal.aborted, true)
  const last = await next
  if (!last.done) assert.equal(last.value.active, false)
  assert.equal((await observer.next()).done, true)
  const replacement = environment(async function* () { yield { type: 'text-delta', text: answer() } })
  const fresh = replacement.service.observe()[Symbol.asyncIterator]()
  assert.equal((await fresh.next()).done, false, 'a replacement service owns a fresh channel')
  await fresh.return()
})

test('formal Harness history is authoritative and retains early intent and long replies', async () => {
  let input
  const env = environment(async function* (options) {
    input = options.messages[0].content[0].text
    yield { type: 'text-delta', text: answer('先看前面约定的验收样例。') }
  })
  const early = `最初约定${'背景'.repeat(15000)}中间要求：保留交互，先确认建议效果。${'材料'.repeat(15000)}完整结尾`
  const reply = `较早的完整答复${'解释'.repeat(6000)}答复结尾`
  env.session.deriveMessages = () => [
    { role: 'user', content: [{ type: 'text', text: early }] },
    { role: 'assistant', content: [{ type: 'text', text: reply }] },
    ...Array.from({ length: 80 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `正式消息 ${index}` }] })),
  ]
  await env.service.predict({ sessionId: 'a', turns: [{ role: 'user', text: '过时的界面备用内容' }] })
  assert.ok(input.includes(early))
  assert.ok(input.includes(reply))
  assert.ok(input.includes('正式消息 0') && input.includes('正式消息 79'))
  assert.ok(!input.includes('过时的界面备用内容'))
  assert.equal(env.count.stream, 1)
})

test('formal history works without UI text; authoritative empty history never resurrects stale fallback', async () => {
  let input
  const env = environment(async function* (options) {
    input = options.messages[0].content[0].text
    yield { type: 'text-delta', text: answer() }
  })
  assert.equal((await env.service.predict({ sessionId: 'a', turns: [] })).text, '提交一下')
  assert.ok(input.includes('修好并验证这个问题'))
  env.session.deriveMessages = () => []
  assert.equal((await env.service.predict(request())).text, '')
  assert.equal(env.count.stream, 1)
})

test('unavailable formal history uses complete desktop fallback without fixed truncation', async () => {
  let input
  const env = environment(async function* (options) {
    input = options.messages[0].content[0].text
    yield { type: 'text-delta', text: answer() }
  })
  env.session.deriveMessages = () => { throw new Error('history unavailable') }
  const earlier = `界面备用：${'完整文本'.repeat(10000)}末尾约定。`
  await env.service.predict({ sessionId: 'a', turns: [{ role: 'user', text: earlier }, ...request().turns] })
  assert.ok(input.includes(earlier))
})

test('Harness checkpoints remain complete quoted background, separate from the latest human message', async () => {
  let input
  const env = environment(async function* (options) {
    input = options.messages[0].content[0].text
    yield { type: 'text-delta', text: answer() }
  })
  const checkpoint = '最初目标、后续纠正和已对齐约束。'.repeat(900)
  env.session.deriveMessages = () => [
    { role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: checkpoint }] },
    { role: 'user', content: [{ type: 'text', text: '按前面约定继续。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '已完成。' }] },
  ]
  await env.service.predict(request())
  assert.ok(input.includes(`CONTEXT CHECKPOINT: ${checkpoint}`))
  assert.ok(input.includes('HUMAN: 按前面约定继续。'))
})

test('the selected model window and actual prompt govern private compaction and meter usage', async () => {
  const calls = []
  const metered = []
  const tokenMeter = { estimateMessage(message) { metered.push(message.role); return message.content[0].text.length + 8 } }
  const env = environment(async function* (options) {
    calls.push(options)
    yield { type: 'text-delta', text: options.system.startsWith('Condense quoted conversation')
      ? '已对齐：保留交互，先验收建议效果。' : answer('先看前面约定的验收样例。') }
  }, { tokenMeter })
  env.llm.resolveModelInfo = async (provider, model) => {
    assert.equal(provider, 'selected-provider')
    assert.equal(model, 'small-model')
    return { context: { contextWindow: 8000 }, defaultMaxTokens: 1024, reasoning: { efforts: [{ id: 'off' }] } }
  }
  const original = [
    { role: 'user', content: [{ type: 'text', text: '约定：保留交互，先验收建议效果。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '此前的详细分析。'.repeat(2000) }] },
    { role: 'user', content: [{ type: 'text', text: '继续。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '近期完整答复。' }] },
  ]
  env.session.deriveMessages = () => original
  const before = structuredClone(original)
  const result = await env.service.predict({ ...request(), provider: 'selected-provider', model: 'small-model', promptOverride: '按照已对齐的意图生成建议。' })
  assert.equal(result.text, '先看前面约定的验收样例。')
  assert.ok(calls.length > 1)
  assert.ok(metered.includes('system') && metered.includes('user'))
  for (const call of calls) assert.ok(call.system.length + call.messages[0].content[0].text.length + 16 + call.maxTokens <= 8000)
  const prediction = calls.at(-1)
  assert.ok(prediction.messages[0].content[0].text.includes('CONTEXT CHECKPOINT: 已对齐：保留交互'))
  assert.ok(prediction.messages[0].content[0].text.includes('AI: 近期完整答复。'))
  assert.deepEqual(original, before)
})

test('a failed or output-limited summary never falls back to a sliced prediction', async () => {
  for (const reason of [{ kind: 'max-tokens' }, { kind: 'error', failure: { message: 'summary failed' } }]) {
    const env = environment(async function* () {
      yield { type: 'text-delta', text: '不完整摘要' }
      yield { type: 'finish', reason }
    }, { tokenMeter: { estimateMessage: message => message.content[0].text.length + 8 } })
    env.llm.resolveModelInfo = async () => ({ context: { contextWindow: 8000 } })
    env.session.deriveMessages = () => [
      { role: 'user', content: [{ type: 'text', text: '原有约定。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '旧说明'.repeat(5000) }] },
      { role: 'user', content: [{ type: 'text', text: '继续。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '答复。' }] },
    ]
    assert.equal((await env.service.predict({ ...request(), promptOverride: '生成建议。' })).text, '')
    assert.equal(env.count.stream, 1, 'do not retry or predict from incomplete context')
  }
})

test('provider-confirmed overflow repairs optimistic metering once without discarding old intent', async () => {
  const calls = []
  let predictions = 0
  const env = environment(async function* (options) {
    calls.push(options)
    if (options.system.startsWith('Condense quoted conversation')) {
      yield { type: 'text-delta', text: '原约定：保留交互，先确认效果。' }
    } else if (++predictions === 1) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'actual input exceeded capacity' } } }
    } else {
      yield { type: 'text-delta', text: answer('先按前面的约定看效果。') }
    }
  }, { tokenMeter: { estimateMessage: message => Math.ceil(message.content[0].text.length / 100) + 8 } })
  env.llm.resolveModelInfo = async () => ({ context: { contextWindow: 8000 }, defaultMaxTokens: 1024 })
  env.session.deriveMessages = () => [
    { role: 'user', content: [{ type: 'text', text: '原约定：保留交互，先确认效果。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '较早完整分析。'.repeat(1000) }] },
    { role: 'user', content: [{ type: 'text', text: '继续。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '近期完整答复。' }] },
  ]
  assert.equal((await env.service.predict({ ...request(), promptOverride: '生成建议。' })).text, '先按前面的约定看效果。')
  assert.equal(predictions, 2)
  assert.ok(calls.slice(1, -1).every(call => call.system.startsWith('Condense quoted conversation')))
  assert.ok(calls.at(-1).messages[0].content[0].text.includes('原约定：保留交互'))
  assert.ok(env.service.status().events.some(event => event.text.includes('provider confirmed context overflow')))
})

test('context overflow recovery is bounded, rather than repeatedly changing the history', async () => {
  let predictions = 0
  const env = environment(async function* (options) {
    if (options.system.startsWith('Condense quoted conversation')) {
      yield { type: 'text-delta', text: '原约定：保留交互。' }
    } else {
      predictions++
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } } }
    }
  })
  assert.equal((await env.service.predict(request())).text, '')
  assert.equal(predictions, 2)
})

test('the real host accepts slow first content and reasoning without the old 6/12-second cutoffs', async () => {
  const clock = fakeClock()
  try {
    const env = environment(async function* () {
      await new Promise(resolve => setTimeout(resolve, 9400))
      yield { type: 'reasoning-delta', text: 'The' }
      await new Promise(resolve => setTimeout(resolve, 15000))
      yield { type: 'text-delta', text: answer('先比较一下它对复杂任务的影响。') }
    })
    const pending = env.service.predict(request())
    await flush()
    assert.equal(env.count.stream, 1)
    clock.advance(9400)
    await flush()
    assert.equal(env.service.status().active, true)
    clock.advance(15000)
    await flush()
    assert.equal((await pending).text, '先比较一下它对复杂任务的影响。')
    assert.equal(env.service.status().error, undefined)
    assert.equal(clock.timers.size, 0)
  } finally { clock.restore() }
})

test('host timeout records an explicit failed status, not an apparently unfinished scene', async () => {
  const clock = fakeClock()
  try {
    let signal
    const env = environment((options) => {
      signal = options.signal
      return { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => ({ done: true }) }
    })
    const pending = env.service.predict(request())
    await flush()
    clock.advance(60000)
    await flush()
    assert.equal((await pending).text, '')
    assert.equal(signal.aborted, true)
    assert.equal(env.service.status().active, false)
    assert.match(env.service.status().error, /首个内容超过 60 秒/)
    assert.equal(env.count.stream, 1, 'timeouts must not cause an automatic retry cascade')
    assert.equal(clock.timers.size, 0)
  } finally { clock.restore() }
})
