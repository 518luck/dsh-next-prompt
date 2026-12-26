import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import ts from 'typescript'
import { stringify } from 'yaml'
import { Context, Service } from '@deepseek-ai/cordis'
import { abortable, AsyncTtlCache, LatestValue } from '../src/hostRuntime.ts'
import { fakeClock } from './fake-clock.mjs'

// Only protocol registration and metrics filesystem I/O are replaced. The real
// host orchestration, stream handling, prompt and context selection execute.
const FS = '__dshNextPromptHostFs'
const disk = { mkdir: 0, stat: 0, append: 0, rename: 0, records: [], contexts: new Map() }
globalThis[FS] = {
  async mkdir() { disk.mkdir++ },
  async stat(path) { disk.stat++; return { size: Buffer.byteLength(disk.contexts.get(path) ?? '') } },
  async writeFile(path, value) { disk.contexts.set(path, Buffer.from(value).toString('utf8')) },
  async readdir() { return [...disk.contexts.keys()].map(path => ({ name: basename(path), isFile: () => true })) },
  async unlink(path) { disk.contexts.delete(path) },
  async rename() { disk.rename++ },
  async appendFile(_path, value) { disk.append++; disk.records.push(...value.trim().split('\n').map(JSON.parse)) },
}
const mocks = {
  '@deepseek-ai/dsh-typert-protocol': 'export const Remote=()=>()=>{}; export class TypertRemoteService { constructor(ctx){this.ctx=ctx} }',
  'node:fs/promises': `export const { ${Object.keys(globalThis[FS]).join(', ')} } = globalThis.${FS}`,
}
const loader = registerHooks({
  resolve(specifier, context, next) {
    if ((context.parentURL?.endsWith('/src/predict.ts') || context.parentURL?.endsWith('/src/recordStorage.ts')) && specifier in mocks) {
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
const answer = (text = '提交一下') => stringify({ scene: 'delivered', shape: 'instruction', text })
const silent = 'scene: unclear\ntext: ""'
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

test('capabilities are shared by Cordis views of one LLM service, not across services', async () => {
  let resolved = 0
  class Llm extends Service {
    async resolveModelInfo() { resolved++; return {} }
  }
  for (let i = 0; i < 2; i++) {
    const ctx = new Context()
    new Llm(ctx, 'llm')
    const service = new NextPromptService(ctx)
    await service.routeInfo('p', 'm')
    await service.routeInfo('p', 'm')
    assert.equal(resolved, i + 1)
  }
})

test('route lookup and prediction follow the pending model independently of a prediction override', async () => {
  const next = { provider: 'pending-provider', model: 'pending-model' }
  const override = { provider: 'override-provider', model: 'override-model' }
  const routes = []
  const env = environment(async function* ({ provider, model }) {
    routes.push({ provider, model })
    yield { type: 'text-delta', text: answer() }
  }, { sessionProjections: {
    getProjections: (session, keys) => session === env.session && keys.join() === 'modelSelection'
      ? { values: { modelSelection: { next } } } : { values: {} },
  } })
  for (const route of [undefined, override]) {
    const info = await env.service.routeInfo(route?.provider ?? '', route?.model ?? '', 'a')
    await env.service.predict({ ...request(), ...route })
    for (const value of [info, env.service.status()]) {
      assert.equal(value.provider, (route ?? next).provider)
      assert.equal(value.model, (route ?? next).model)
      assert.equal(value.sessionProvider, next.provider)
      assert.equal(value.sessionModel, next.model)
    }
  }
  assert.deepEqual(routes, [next, override])
})

test('a session without request context uses the same deployment default for route lookup and prediction', async () => {
  const route = { provider: 'default', model: 'first' }
  const env = environment(async function* () { yield { type: 'text-delta', text: answer() } },
    { agentDefaultModel: { currentSelection: () => route } })
  env.session.requestContext = () => undefined
  const info = await env.service.routeInfo('', '', 'a')
  assert.equal((await env.service.predict(request())).text, '提交一下')
  for (const value of [info, env.service.status()]) {
    assert.equal(value.provider, route.provider)
    assert.equal(value.model, route.model)
    assert.equal(value.sessionProvider, route.provider)
    assert.equal(value.sessionModel, route.model)
  }
})

test('context usage includes disjoint cache reads and writes, including a fully cached prompt', async () => {
  for (const inputTokens of [0, 3]) {
    const env = environment(async function* () {
      yield { type: 'text-delta', text: answer() }
      yield { type: 'usage', usage: { inputTokens, cacheReadTokens: 4000, cacheWriteTokens: 12, outputTokens: 50 } }
    })
    await env.service.predict(request())
    assert.equal(env.service.status().inputTokens, 4012 + inputTokens)
  }
})

test('missing labels need one model call and no correction', async () => {
  for (const [raw, shape, intent] of [
    ['text: 帮我复测一下', 'unknown', 'unknown'],
    ['scene: delivered\nshape: instruction\ntext: 帮我复测一下', 'instruction', 'unknown'],
    ['intent: verify\ntext: 帮我复测一下', 'unknown', 'verify'],
  ]) {
    const env = environment(async function* () { yield { type: 'text-delta', text: raw } })
    const result = await env.service.predict(automatic())
    assert.equal(result.text, '帮我复测一下')
    assert.equal(result.shape, shape)
    assert.equal(result.intent, intent)
    assert.equal(result.usage.correctionTokens, 0)
    assert.equal((await env.service.predict(automatic())).intent, intent)
    assert.equal(env.count.stream, 1)
  }
})

test('model selections survive semantic edge cases in the result, panel and cache without a correction', async () => {
  for (const [scene, shape, text] of [
    ['unclear', 'instruction', '帮我排查一下前端的服务状态判断逻辑。'],
    ['awaiting_action', 'result', '我已经重启了，还是不行。'],
    ['options', 'result', '好的。'],
    ['delivered', 'instruction', '修复完成，测试通过。'], // Exact assistant echo.
    ['custom', 'question', '为什么要按 Tab 接受？'],
  ]) {
    const env = environment(async function* () {
      yield { type: 'text-delta', text: stringify({ scene, text, shape, intent: 'verify' }) }
    })
    for (const cached of [false, true]) {
      const result = await env.service.predict(automatic())
      assert.equal(!!result.usage.cached, cached)
      assert.equal(result.usage.correctionTokens, 0)
      assert.equal(result.text, text)
      assert.equal(result.shape, shape)
      assert.equal(result.scene, scene === 'custom' ? 'unknown' : scene)
      assert.equal(env.service.status().output, text)
      assert.equal(env.service.status().empty, undefined)
    }
    assert.equal(env.count.stream, 1)
  }
})

async function learningEnvironment(t) {
  const { learningHost } = await import('./learning-host.mjs')
  const host = learningHost()
  const prompts = []
  const env = environment(async function* ({ system }) {
    prompts.push(system)
    yield { type: 'text-delta', text: stringify({
      scene: 'delivered', text: '帮我复测一下', shape: 'instruction', intent: 'verify',
    }) }
  }, { storageDomain: host.facility })
  t.after(() => env.dispose())
  const update = async change => assert.equal((await env.service.updateLearning(change)).saved, true)
  await update({ kind: 'enable', enabled: true })
  return { ...env, prompts, update }
}

test('the host supplies the two committed distributions only when learning is requested and enabled', async t => {
  const { service, prompts, update } = await learningEnvironment(t)
  const input = { ...automatic(), includeLearning: true, mode: 'manual' }
  await service.predict(input)
  assert.equal(service.status().learningSamples, undefined)
  await update({ kind: 'sample', shape: 'question', intent: 'explain', reply: 'implementation' })
  await update({ kind: 'sample', shape: 'choice' })
  await service.predict(automatic('other'))
  assert.equal(prompts[0], prompts[1])
  await service.predict(input)
  assert.deepEqual(service.status().learningSamples, { style: 2, intent: 1 })
  assert.equal(service.status().shape, 'instruction')
  assert.equal(service.status().intent, 'verify')
  assert.match(prompts[2], /提问 1（50%）.*选择 1（50%）/)
  assert.match(prompts[2], /消息意图（共 1 条）.*解释 1（100%）/)
  assert.doesNotMatch(prompts[2].slice(prompts[0].length), /implementation|完成修改|byIntent|byReply/)
  await service.predict({ ...input, promptOverride: '自定义预测' })
  assert.equal(prompts[3], '自定义预测')
  assert.equal(service.status().learningSamples, undefined)
  await update({ kind: 'enable', enabled: false })
  await service.predict(input)
  assert.equal(prompts[4], prompts[0])
  assert.equal(service.status().learningSamples, undefined)
})

test('cached status preserves the original denominators and a manual refresh uses the latest snapshot', async t => {
  const { service, prompts, update } = await learningEnvironment(t)
  const input = { ...automatic(), includeLearning: true }
  await update({ kind: 'sample', intent: 'verify' })
  await service.predict(input)
  await update({ kind: 'sample', intent: 'debug' })
  await service.predict(input)
  assert.equal(service.status().usage.cached, true)
  assert.deepEqual(service.status().learningSamples, { style: 0, intent: 1 })
  await service.predict({ ...input, mode: 'manual' })
  assert.deepEqual(service.status().learningSamples, { style: 0, intent: 2 })
  assert.equal(prompts.length, 2)
  assert.match(prompts[0], /验证 1（100%）/)
  assert.match(prompts[1], /排查 1（50%）.*验证 1（50%）/)
})

test('automatic and manual calls use identical imported distribution templates', async t => {
  const { service, prompts, update } = await learningEnvironment(t)
  await update({ kind: 'sample', shape: 'instruction', intent: 'verify' })
  const preferenceHints = {
    intro: '参考习惯。', shape: '表达共{{total}}条 {{shape}}。', intent: '意图共{{total}}条 {{intent}}。', boundary: '当前对话优先。',
  }
  const input = { ...automatic(), includeLearning: true, preferenceHints }
  await service.predict(input)
  await service.predict({ ...input, mode: 'manual' })
  assert.match(prompts[0], /参考习惯。\n表达共1条 指令 1（100%）.*\n意图共1条 .*验证 1（100%）.*\n当前对话优先。$/)
  assert.equal(prompts[1], prompts[0])
})

test('malformed output gets one correction on the same effort; no four-call cascade', async () => {
  const efforts = []
  const env = environment(async function* (options) {
    efforts.push(options.reasoningEffort)
    yield { type: 'text-delta', text: '{"scene":' }
  })
  assert.equal((await env.service.predict(request())).text, '')
  assert.equal(env.count.stream, 2)
  assert.deepEqual(efforts, ['off', 'off'])
})

test('cancelling a correction never publishes the rejected draft as a suggestion', async () => {
  const correction = Promise.withResolvers()
  const env = environment(async function* (_options, index) {
    if (index === 1) yield { type: 'text-delta', text: '{"scene":' }
    else {
      correction.resolve()
      await new Promise(() => {})
    }
  })
  const controller = new AbortController()
  const pending = env.service.predict(request(), controller.signal)
  await correction.promise
  controller.abort()
  assert.equal((await pending).text, '')
  assert.equal(env.service.status().active, false)
  assert.equal(env.service.status().output, undefined)
})

test('previous describes the real message even on silence, streamed status and cache hits', async () => {
  const previous = { shape: 'question', intent: 'compare', reply: 'options' }
  for (const text of ['按第一个方案改。', '']) {
    const next = { scene: 'delivered', shape: 'instruction', intent: 'modify', text }
    const env = environment(async function* ({ messages }) {
      assert.match(messages[0].content[0].text, /previous.*HUMAN.*next/)
      yield { type: 'text-delta', text: stringify({ previous, next }) }
    })
    env.session.deriveMessages = () => [
      { role: 'assistant', content: [{ type: 'text', text: '有 A 和 B 两个方案。' }] },
      { role: 'user', content: [{ type: 'text', text: '能比较一下这两个方案吗？' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'A 改动更小，B 速度更快。' }] },
    ]
    let last
    for await (const frame of env.service.watch(automatic())) last = frame
    assert.equal(last.active, false)
    assert.equal(last.usage.predictionCalls, 1)
    const hit = await env.service.predict(automatic())
    const snapshot = env.service.status()
    assert.equal(hit.usage.cached, true)
    assert.equal(snapshot.usage.cached, true)
    assert.equal(env.count.stream, 1)
    for (const result of [last, hit, snapshot]) {
      assert.deepEqual(result.previous, previous)
      assert.equal(result.scene, next.scene)
      if (text) {
        assert.equal(result.shape, next.shape)
        assert.equal(result.intent, next.intent)
        assert.equal(result.output ?? result.text, text)
      } else {
        assert.equal(result.empty, true)
        assert.equal(result.output, undefined)
      }
    }
  }
})

test('only supported labels with matching transcript roles survive, independently of next', async () => {
  for (const [previous, expected] of [
    [{ shape: 'question', intent: 'missing', reply: 'implementation' }, { shape: 'question' }],
    [{ shape: 'unknown', intent: 'continue', reply: 'invalid' }, { intent: 'continue' }],
    [{ shape: 'unknown', intent: 'unknown', reply: 'other' }, undefined],
    [undefined, undefined],
  ]) {
    const next = { scene: 'options', shape: 'choice', intent: 'confirm', text: '就选第一个。' }
    const env = environment(async function* () {
      yield { type: 'text-delta', text: stringify({ previous, next }) }
    })
    const result = await env.service.predict(automatic())
    assert.deepEqual(result.previous, expected, 'the final AI reply cannot precede the first HUMAN')
    assert.equal(result.text, next.text)
    assert.equal(result.shape, next.shape)
    assert.equal(result.intent, next.intent)
    env.session.deriveMessages = () => [
      { role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: 'HUMAN: 早期目标。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '这是另一个回复。' }] },
    ]
    const withoutHuman = await env.service.predict(automatic('checkpoint'))
    assert.equal(withoutHuman.previous, undefined)
    assert.equal(env.service.status().previous, undefined)
    assert.equal(withoutHuman.text, next.text)
    assert.equal(env.count.stream, 2)
  }
})

test('flat YAML keeps the legacy suggestion without assigning previous labels', async () => {
  const systems = []
  const env = environment(async function* ({ system }, index) {
    systems.push(system)
    yield { type: 'text-delta', text: index === 1
      ? 'scene: delivered\nshape: instruction\nintent: verify\ntext: "检查一下页面状态。"'
      : 'scene: unclear\ntext: ""' }
  })
  const first = await env.service.predict(automatic())
  assert.equal('candidates' in first, false)
  assert.equal('previous' in first, false)
  assert.equal(first.text, '检查一下页面状态。')
  assert.equal(first.intent, 'verify')
  assert.equal((await env.service.predict({ ...automatic(), mode: 'manual' })).empty, true)
  assert.equal((await env.service.predict(automatic())).empty, true)
  assert.equal(env.count.stream, 2)
  assert.equal(systems[0], systems[1])
  assert.match(systems[0], /YAML/)
})

test('one format correction can recover without changing the suggestion contract', async () => {
  const prompts = []
  const env = environment(async function* (options, index) {
    prompts.push(options.messages[0].content[0].text)
    yield { type: 'text-delta', text: index === 1 ? 'text: "先看两个方案的影响面' : 'text: "先看两个方案的影响面"' }
  })
  assert.equal((await env.service.predict(request())).text, '先看两个方案的影响面')
  assert.equal(env.count.stream, 2)
  assert.match(prompts[1], /保留原意.*previous.*next.*text/)
  assert.match(prompts[1], /one block-style YAML mapping/)
})

test('custom prompts also require one YAML message and never display a JSON or plain reply', async () => {
  for (const invalid of ['错误正文', '{"text":"错误正文"}', 'candidates:\n  - text: 错误正文']) {
    const env = environment(async function* ({ messages }, index) {
      assert.match(messages[0].content[0].text, /one block-style YAML mapping/)
      yield { type: 'text-delta', text: index === 1 ? invalid : 'text: "修正后的建议"' }
    })
    const result = await env.service.predict({ ...automatic(), promptOverride: '只给一句话' })
    assert.equal(env.count.stream, 2)
    assert.equal(result.text, '修正后的建议')
    assert.equal(result.previous, undefined)
    assert.equal(env.service.status().output, result.text)
  }
})

test('transport failures and intentional silence never trigger plugin retries', async () => {
  for (const response of [
    { type: 'finish', reason: { kind: 'error', failure: { message: 'authentication failed' } } },
    { type: 'text-delta', text: silent },
  ]) {
    const env = environment(async function* () { yield response })
    await env.service.predict(request())
    assert.equal(env.count.stream, 1)
  }
})

test('one abort listener covers 1000 model chunks and the final usage frame', async t => {
  let registrations
  const env = environment(({ signal }) => {
    const add = t.mock.method(signal, 'addEventListener')
    const remove = t.mock.method(signal, 'removeEventListener')
    registrations = () => [add.mock.callCount(), remove.mock.callCount()]
    return (async function* () {
      for (let i = 0; i < 998; i++) yield { type: 'reasoning-delta', text: '思' }
      yield { type: 'text-delta', text: answer() }
      yield { type: 'usage', usage: { inputTokens: 25, outputTokens: 1000 } }
    })()
  })
  const result = await env.service.predict(automatic())
  assert.equal(result.text, '提交一下')
  assert.equal(result.usage.outputTokens, 1000)
  assert.equal(result.usage.inputTokens, 25)
  assert.equal(env.service.status().reasoning, '思'.repeat(998))
  assert.deepEqual(registrations(), [1, 1])
})

test('a synchronous stream read failure is reported once and closes the iterator', async () => {
  let returned = 0
  const env = environment(() => ({
    [Symbol.asyncIterator]() { return this },
    next() { throw new Error('failed synchronously') },
    async return() { returned++; return { done: true } },
  }))
  const result = await env.service.predict(automatic())
  assert.equal(result.text, '')
  assert.match(env.service.status().error, /failed synchronously/)
  assert.equal(result.usage.predictionCalls, 1)
  assert.equal(returned, 1)
})

test('caller cancellation reaches the model and closes an uncooperative iterator', { timeout: 2500 }, async () => {
  let receivedSignal
  let returned = 0
  let reads = 0
  const late = Promise.withResolvers()
  const env = environment((options) => {
    receivedSignal = options.signal
    return {
      [Symbol.asyncIterator]() { return this },
      next() { return ++reads === 1 ? late.promise : Promise.resolve({ done: true }) },
      async return() { returned++; return { done: true } },
    }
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
  const completed = structuredClone(env.service.status())
  assert.equal(completed.usage.predictionCalls, 1)
  assert.equal(completed.usage.outputTokens, 0)
  late.resolve({ done: false, value: { type: 'reasoning-delta', text: '迟到的推理' } })
  await flush()
  assert.deepEqual(env.service.status(), completed)
  assert.equal(reads, 1)
  assert.equal(returned, 1)
})

test('cancellation before a resolved frame is consumed prevents late usage accounting', async () => {
  const controller = new AbortController()
  const frame = Promise.withResolvers()
  let reads = 0
  const env = environment(() => ({
    [Symbol.asyncIterator]() { return this },
    next() { return ++reads === 1 ? frame.promise : Promise.resolve({ done: true }) },
  }))
  const pending = env.service.predict(automatic(), controller.signal)
  await flush()
  assert.equal(reads, 1)
  frame.resolve({ done: false, value: { type: 'usage', usage: { inputTokens: 1, outputTokens: 999 } } })
  queueMicrotask(() => controller.abort())
  const result = await pending
  assert.equal(result.usage.outputTokens, 0)
  assert.equal(result.usage.predictionCalls, 1)
  assert.equal(reads, 1)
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

test('new service instances neither inherit nor mutate another service’s live or completed trace', async () => {
  const gate = Promise.withResolvers()
  const first = environment(async function* () {
    await gate.promise
    yield { type: 'text-delta', text: answer('查看原会话的结果') }
  })
  const pending = first.service.predict(request('original'))
  await flush()
  const second = environment(async function* () { yield { type: 'text-delta', text: answer() } })
  const initial = second.service.status()
  second.service.note('new instance')
  await second.service.predict(request('other'))
  gate.resolve()
  await pending
  assert.deepEqual(initial, { active: false, events: [] })
  assert.equal(first.service.status().output, '查看原会话的结果')
  assert.ok(!first.service.status().events.some(event => event.text.includes('new instance')))
  assert.equal(second.service.status().output, '提交一下')
  assert.deepEqual(environment(async function* () {}).service.status(), { active: false, events: [] })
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
  await new Promise(setImmediate)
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

test('Harness notices and context snapshots are not attributed to the human', async () => {
  let input
  const env = environment(async function* (options) {
    input = options.messages[0].content[0].text
    yield { type: 'text-delta', text: answer() }
  })
  env.session.deriveMessages = () => [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '先看验收结果。' }] },
    { role: 'user', source: { kind: 'model-selection' }, content: [{ type: 'text', text: 'model changed' }] },
    { role: 'user', source: { kind: 'environment', form: 'snapshot' }, content: [{ type: 'text', text: 'runtime info' }] },
    { role: 'assistant', content: [{ type: 'text', text: '验收通过。' }] },
  ]
  await env.service.predict(request())
  assert.match(input, /HUMAN: 先看验收结果。\n\nAI: 验收通过。/)
  assert.doesNotMatch(input, /model changed|runtime info/)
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

const automatic = (sessionId = 'a') => ({ sessionId, mode: 'auto', deriveOnly: true, turns: [] })

test('opted-in requests record the exact complete host input and candidate once per fresh prediction', async () => {
  const calls = []
  const env = environment(async function* ({ signal, ...input }) {
    calls.push(input)
    yield { type: 'reasoning-delta', text: 'not part of the model input' }
    yield { type: 'text-delta', text: calls.length === 3 ? silent : answer() }
  })
  const long = '开头不能丢。' + '多轮内容🚀'.repeat(3500) + '结尾也不能丢。'
  env.session.deriveMessages = () => [
    { role: 'user', content: [{ type: 'text', text: long }] },
    { role: 'assistant', content: [{ type: 'text', text: '已经完成。' }] },
  ]
  const req = { ...automatic(), promptOverride: '自定义预测提示词', temperature: 0.32 }
  await env.service.predict(req)
  assert.equal((await env.service.storageUsage()).contextCount, 0)
  const opted = { ...req, captureId: 'attempt-1' }
  assert.equal((await env.service.predict(opted)).usage.cached, true)
  assert.equal((await env.service.storageUsage()).contextCount, 0)
  const result = await env.service.predict({ ...opted, mode: 'manual' })
  const usage = await env.service.storageUsage()
  assert.equal(usage.contextCount, 1)
  const [raw] = disk.contexts.values()
  assert.equal(usage.contextBytes, Buffer.byteLength(raw))
  assert.doesNotMatch(raw, /not part of the model input/)
  const record = JSON.parse(raw)
  assert.deepEqual(record.request, calls[1])
  assert.ok(record.request.messages[0].content[0].text.includes(long))
  assert.equal(record.attemptId, 'attempt-1')
  assert.equal(record.candidate, result.text)
  assert.doesNotMatch(JSON.stringify([result, usage, env.service.status()]), /开头不能丢/)
  assert.equal((await env.service.predict(opted)).usage.cached, true)
  assert.equal((await env.service.storageUsage()).contextCount, 1)
  assert.equal((await env.service.predict({ ...opted, mode: 'manual', captureId: 'attempt-2' })).empty, true)
  assert.equal((await env.service.storageUsage()).contextCount, 2)
  assert.equal(JSON.parse([...disk.contexts.values()].at(-1)).candidate, '')
  await assert.rejects(env.service.clearStorage('unknown'))
  assert.equal((await env.service.clearStorage('contexts')).contextCount, 0)
})

test('a clear during generation excludes the older request, while the next request can save normally', async () => {
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  const env = environment(async function* () {
    started.resolve()
    await pending.promise
    yield { type: 'text-delta', text: answer() }
  })
  const opt = { ...request(), captureId: 'inflight' }
  const run = env.service.predict(opt)
  await started.promise
  await env.service.clearStorage('contexts')
  pending.resolve()
  assert.equal((await run).text, '提交一下')
  assert.equal((await env.service.storageUsage()).contextCount, 0)
  await env.service.predict({ ...opt, captureId: 'later' })
  assert.equal((await env.service.storageUsage()).contextCount, 1)
  await env.service.clearStorage('contexts')
})

test('an invalid result, a cancellation or a missing history handshake never creates a record', async () => {
  const env = environment(async function* () { yield { type: 'text-delta', text: 'text: [' } })
  const opted = { ...automatic(), captureId: 'unsuccessful' }
  assert.equal((await env.service.predict(opted)).text, '')
  await env.service.predict(opted, AbortSignal.abort())
  env.session.deriveMessages = () => undefined
  assert.ok((await env.service.predict(opted)).needsContext)
  assert.equal((await env.service.storageUsage()).contextCount, 0)
})

test('read-only previews match the exact session and reply without changing the live trace', async () => {
  const env = environment(async function* (_options, i) { yield { type: 'text-delta', text: answer('建议' + i) } })
  const { service } = env
  const reply = { role: 'assistant', text: '修复完成，测试通过。' }
  const lookup = { sessionId: 'a', replyId: '42', turns: [reply] }
  assert.equal(service.cachedPrediction(lookup), '')
  await service.predict({ ...automatic(), replyId: '42' })
  await service.predict(automatic('b'))
  const trace = service.status()
  assert.equal(service.cachedPrediction(lookup), '建议1')
  assert.equal(service.cachedPrediction({ ...lookup, sessionId: 'c' }), '')
  assert.equal(service.cachedPrediction({ ...lookup, replyId: '43' }), '')
  assert.equal(service.cachedPrediction({ ...lookup, turns: [{ ...reply, text: '内容变更' }] }), '')
  assert.equal(service.cachedPrediction({ sessionId: 'b', turns: [reply] }), '')
  assert.equal(service.cachedPrediction({ sessionId: 'b', turns: [...request().turns, reply] }), '建议2')
  assert.equal(service.status(), trace)
  assert.deepEqual(env.count, { resolve: 1, stream: 2, derive: 2 })
  await service.predict({ ...automatic(), replyId: '43' })
  assert.equal(service.cachedPrediction(lookup), '')
  assert.equal(service.cachedPrediction({ ...lookup, replyId: '43' }), '建议3')
})

test('read-only previews cannot cancel a refresh or resurrect an earlier suggestion after silence or failure', async () => {
  const wait = Promise.withResolvers()
  const env = environment(async function* (_options, i) {
    if (i === 2) await wait.promise
    if (i === 4) throw new Error('offline')
    yield { type: 'text-delta', text: i === 3 ? silent : answer('建议' + i) }
  })
  const { service } = env
  const refresh = { ...automatic(), mode: 'manual', replyId: '42' }
  const lookup = { sessionId: 'a', replyId: '42', turns: [{ role: 'assistant', text: '修复完成，测试通过。' }] }
  await service.predict(refresh)
  assert.equal(service.cachedPrediction(lookup), '建议1')
  const pending = service.predict(refresh)
  await flush()
  const active = service.status()
  assert.equal(active.active, true)
  assert.equal(service.cachedPrediction(lookup), '')
  assert.equal(service.status(), active)
  wait.resolve()
  assert.equal((await pending).text, '建议2')
  assert.equal(service.cachedPrediction(lookup), '建议2')
  assert.equal((await service.predict(refresh)).empty, true)
  assert.equal(service.cachedPrediction(lookup), '')
  assert.equal((await service.predict(refresh)).text, '')
  assert.equal(service.cachedPrediction(lookup), '')
  assert.equal(env.count.stream, 4)
})

test('automatic host cache deduplicates session switches and pagination using official history', async () => {
  const env = environment(async function* () { yield { type: 'text-delta', text: answer() } })
  const results = []
  for (const id of ['a', 'b', 'a', 'b', 'a', 'b']) results.push(await env.service.predict(automatic(id)))
  assert.equal(env.count.stream, 2)
  assert.equal(results[0].usage.predictionCalls, 1)
  assert.ok(results[0].usage.estimated)
  for (const hit of results.slice(2)) {
    assert.equal(hit.usage.cached, true)
    assert.equal(hit.usage.inputTokens, 0)
    assert.equal(hit.usage.predictionCalls, 0)
    assert.equal(hit.text, '提交一下')
  }
  assert.equal(env.service.status().output, '提交一下')
  assert.equal(env.service.status().usage.cached, true)
  for (let i = 0; i < 5; i++) {
    const hit = await env.service.predict({ ...request(), mode: 'auto', turns: [{ role: 'user', text: `补齐历史 ${i}` }] })
    assert.equal(hit.usage.cached, true)
  }
  assert.equal(env.count.stream, 2)
})

test('stable reply cache hits project only the last visible message; edits and refreshes use complete history', async () => {
  const inputs = []
  const env = environment(async function* (options) {
    inputs.push(options.messages[0].content[0].text)
    yield { type: 'text-delta', text: answer() }
  })
  let reads = 0
  const older = Array.from({ length: 1000 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    get content() { reads++; return [{ type: 'text', text: '历史 ' + i }] },
  }))
  const last = { type: 'text', text: '最新回复' }
  const messages = [...older,
    { role: 'assistant', content: [last] },
    { role: 'user', source: { kind: 'environment' }, content: [{ type: 'text', text: '环境' }] },
    { role: 'assistant', content: [{ type: 'tool', text: '工具' }] },
  ]
  env.session.deriveMessages = () => messages
  const job = { ...automatic(), replyId: 'stable' }
  await env.service.predict(job)
  assert.equal(reads, older.length)
  assert.ok((await env.service.predict(job)).usage.cached)
  assert.equal(reads, older.length, 'no projection of older messages on a cache hit')
  last.text = '修订回复'
  await env.service.predict(job)
  await env.service.predict({ ...job, mode: 'manual' })
  assert.equal(inputs.length, 3)
  for (const input of inputs.slice(1)) {
    assert.match(input, /HUMAN: 历史 0[\s\S]*AI: 历史 999\n\nAI: 修订回复/)
    assert.doesNotMatch(input, /环境|工具/)
  }
  messages.push({ role: 'user', content: [{ type: 'text', text: '新要求' }] })
  assert.equal((await env.service.predict(job)).text, '')
  assert.equal(inputs.length, 3)
})

test('the latest prediction belongs to the reply, both triggers use the same system prompt', async () => {
  const systems = []
  const env = environment(async function* (options) {
    systems.push(options.system)
    yield { type: 'text-delta', text: answer() }
  })
  env.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } })
  const messages = env.session.deriveMessages()
  env.session.deriveMessages = () => messages
  const auto = automatic()
  await env.service.predict(auto)
  for (const extra of [
    { provider: 'p', model: 'm' }, { effort: 'off' }, { effort: 'unsupported' },
    { temperature: 0.5 }, { promptOverride: ' ' },
  ]) assert.equal((await env.service.predict({ ...auto, ...extra })).usage.cached, true)
  messages[0].content[0].text = '复核并验证这个问题'
  await env.service.predict(auto)
  assert.equal(env.count.stream, 2)
  for (const extra of [
    { provider: 'other' }, { model: 'other' }, { effort: 'high' },
    { temperature: 0.8 }, { preference: 'instruction' }, { promptOverride: '自定义' },
  ]) assert.equal((await env.service.predict({ ...auto, ...extra })).usage.cached, true)
  assert.equal(env.count.stream, 2)
  for (let i = 0; i < 2; i++) await env.service.predict({ ...auto, mode: 'manual' })
  assert.equal(env.count.stream, 4)
  assert.equal(systems.at(-1), systems[0])
  await env.service.predict({ ...auto, mode: 'manual', promptOverride: '自定义' })
  assert.equal(systems.at(-1), '自定义')
  assert.equal((await env.service.predict(auto)).usage.cached, true)
  assert.equal(env.count.stream, 5)
})

test('failures wait for explicit refresh and silence persists through switching many sessions', async () => {
  const env = environment(async function* (_options, index) {
    if (index === 1) yield { type: 'finish', reason: { kind: 'error', failure: { message: 'offline' } } }
    else yield { type: 'text-delta', text: silent }
  })
  const auto = automatic()
  const failed = await env.service.predict(auto)
  assert.ok(!failed.empty)
  assert.equal(failed.usage.predictionCalls, 1)
  assert.equal((await env.service.predict(auto)).usage.predictionCalls, 0)
  assert.equal((await env.service.predict({ ...auto, mode: 'manual' })).empty, true)
  const cached = await env.service.predict(auto)
  assert.equal(cached.empty, true)
  assert.equal(cached.usage.cached, true)
  assert.equal(env.service.status().empty, true)
  assert.equal(env.count.stream, 2)
  for (let i = 0; i < 10; i++) await env.service.predict(automatic('other' + i))
  assert.equal((await env.service.predict(auto)).empty, true)
  assert.equal(env.count.stream, 12)
})

test('switching back restores the manual replacement, including an empty one, until the reply changes', async () => {
  const requests = []
  const env = environment(async function* (options, index) {
    requests.push([options.system, options.messages])
    yield { type: 'text-delta', text: index === 4 ? silent : answer('第' + index + '次预测') }
  })
  const auto = { ...automatic(), replyId: '10', includeLearning: true }
  const manual = { ...auto, mode: 'manual' }
  const run = input => env.service.predict(input)
  assert.equal((await run(auto)).text, '第1次预测')
  assert.equal((await run(manual)).text, '第2次预测')
  assert.deepEqual(requests[0], requests[1])
  await run(automatic('b'))
  const restored = await run(auto)
  assert.equal(restored.usage.predictionCalls, 0)
  assert.equal(restored.text, '第2次预测')
  assert.equal(env.service.status().output, restored.text)
  assert.equal((await run(manual)).empty, true)
  await run(automatic('b'))
  assert.equal((await run(auto)).empty, true)
  assert.equal(env.service.status().output, undefined)
  assert.equal((await run(manual)).text, '第5次预测')
  assert.equal((await run(auto)).text, '第5次预测')
  assert.equal((await run({ ...auto, replyId: '11' })).text, '第6次预测')
  assert.equal(env.count.stream, 6)
})

test('derive-only negotiation asks for desktop data only when authoritative history is unavailable', async () => {
  const env = environment(async function* (options) {
    assert.ok(options.messages[0].content[0].text.includes('HUMAN: 修好并验证这个问题'))
    yield { type: 'text-delta', text: answer() }
  })
  env.session.deriveMessages = () => []
  const empty = await env.service.predict(automatic())
  assert.equal(empty.text, '')
  assert.ok(!empty.needsContext)
  env.session.deriveMessages = () => { throw new Error('unavailable') }
  assert.deepEqual(await env.service.predict(automatic()), { text: '', needsContext: true })
  assert.equal(env.count.stream, 0)
  assert.equal(env.count.resolve, 0)
  const fallback = { ...request(), mode: 'auto', turns: [...request().turns, { role: 'assistant', text: '修好了' }] }
  assert.equal((await env.service.predict(fallback)).text, '提交一下')
  assert.equal((await env.service.predict(fallback)).usage.cached, true)
  assert.equal(env.count.stream, 1)
  env.session.deriveMessages = () => []
  assert.equal((await env.service.predict(fallback)).text, '')
})

test('a correction reuses compacted entries and cumulative usage includes all calls and cache tokens', async () => {
  let summaryCalls = 0
  const predictions = []
  const env = environment(async function* (options) {
    if (options.system.startsWith('Condense quoted conversation')) {
      summaryCalls++
      yield { type: 'text-delta', text: '保留行为与早期目标。' }
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
    } else {
      predictions.push(options.messages[0].content[0].text)
      yield { type: 'text-delta', text: predictions.length === 1 ? 'text: [' : answer() }
      yield { type: 'usage', usage: { inputTokens: 1000 * predictions.length, cacheReadTokens: 41, cacheWriteTokens: 9, outputTokens: 80 } }
    }
  }, { tokenMeter: { estimateMessage: m => m.content[0].text.length + 8 } })
  env.llm.resolveModelInfo = async () => ({ context: { contextWindow: 8000 } })
  env.session.deriveMessages = () => [
    { role: 'user', content: [{ type: 'text', text: '保留行为与早期目标。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '详细说明'.repeat(6000) }] },
    { role: 'user', content: [{ type: 'text', text: '继续' }] },
    { role: 'assistant', content: [{ type: 'text', text: '已完成修复。' }] },
  ]
  const result = await env.service.predict({ ...automatic(), captureId: 'corrected', promptOverride: '预测下一句。' })
  assert.equal(result.text, '提交一下')
  assert.ok(summaryCalls > 1)
  assert.equal(predictions.length, 2)
  assert.ok(predictions[1].startsWith(predictions[0]))
  assert.equal((await env.service.storageUsage()).contextCount, 1)
  const saved = JSON.parse([...disk.contexts.values()][0])
  assert.equal(saved.request.messages[0].content[0].text, predictions[1])
  assert.match(predictions[1], /CONTEXT CHECKPOINT/)
  assert.equal(saved.request.system, '预测下一句。')
  await env.service.clearStorage('contexts')
  const status = env.service.status()
  assert.ok(status.events.some(event => event.text.includes('correction fits')))
  assert.equal(status.inputTokens, 2050)
  assert.deepEqual(status.usage, result.usage)
  assert.ok(result.usage.elapsedMs >= 0)
  assert.deepEqual({ ...result.usage, elapsedMs: 0 }, {
    inputTokens: 3100 + summaryCalls * 100, outputTokens: 160 + summaryCalls * 10,
    summaryTokens: summaryCalls * 100, correctionTokens: 2050,
    summaryCalls, predictionCalls: 2, elapsedMs: 0, estimated: false,
    cacheReadTokens: 82, cacheWriteTokens: 18,
  })
})

test('provider enumeration is parallel and the panel resolves capabilities only for the selected route', async () => {
  const env = environment(async function* () {})
  const first = Promise.withResolvers()
  const started = []
  env.llm.listProviders = () => [{ id: 'first' }, { id: 'offline' }, { id: 'last' }]
  env.llm.listModels = async id => {
    started.push(id)
    if (id === 'offline') throw Error('unavailable')
    if (id === 'first') await first.promise
    return [{ id: 'one', name: 'First' }, { id: 'two' }]
  }
  const list = env.service.models()
  await flush()
  assert.deepEqual(started, ['first', 'offline', 'last'])
  first.resolve()
  const choices = await list
  assert.deepEqual(choices.map(item => item.provider + '/' + item.model), ['first/one', 'first/two', 'last/one', 'last/two'])
  assert.equal(env.count.resolve, 0)
  assert.deepEqual((await env.service.routeInfo('last', 'one')).efforts, ['off'])
  assert.equal(env.count.resolve, 1)
})

// Hold one stream open so another window can join, cancel or replace it.
function sharedPrediction(t) {
  const ready = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const env = environment(async function* ({ signal }, index) {
    if (index === 1) {
      ready.resolve(signal)
      await finish.promise
    }
    yield { type: 'text-delta', text: stringify({
      previous: { shape: 'question', intent: 'verify' },
      next: { text: '建议' + index },
    }) }
  })
  t.after(async () => {
    finish.resolve()
    await env.dispose()
    await env.service.clearStorage('contexts')
  })
  return { ...env, ready: ready.promise, finish: finish.resolve }
}

test('auto requests share a live reply without aborting the stream or counting usage twice', { timeout: 2500 }, async t => {
  for (const firstMode of ['auto', 'manual']) {
    const { service, ready, finish, count } = sharedPrediction(t)
    const job = { ...automatic(), replyId: '12' }
    const first = service.predict({ ...job, mode: firstMode, captureId: 'original' })
    const model = await ready
    const same = service.predict({ ...job, captureId: 'joined' })
    const privateWindow = service.predict(job)
    assert.equal(model.aborted, false)
    finish()
    const [owner, other, unrecorded] = await Promise.all([first, same, privateWindow])
    assert.equal(owner.text, '建议1')
    assert.equal(owner.usage.predictionCalls, 1)
    assert.equal(owner.sourceRecordId, undefined)
    assert.equal(other.sourceRecordId, 'original')
    assert.equal(unrecorded.sourceRecordId, undefined)
    for (const hit of [other, unrecorded, await service.predict(job)]) {
      assert.equal(hit.text, owner.text)
      assert.equal(hit.usage.cached, true, 'other windows must not learn the same previous labels twice')
      assert.equal(hit.usage.predictionCalls, 0)
      assert.equal(hit.usage.inputTokens, 0)
    }
    assert.equal(count.stream, 1)
    assert.equal((await service.storageUsage()).contextCount, 1)
    await service.clearStorage('contexts')
  }
})

test('the original context ID survives a cached display only with opt-in and until clearing', { timeout: 2500 }, async t => {
  const env = environment(async function* () { yield { type: 'text-delta', text: answer() } })
  t.after(() => env.service.clearStorage('contexts'))
  const opt = id => env.service.predict({ ...automatic(), captureId: id })
  await opt('original')
  const replay = await opt('new-display')
  assert.equal(replay.sourceRecordId, 'original')
  assert.equal((await env.service.predict(automatic())).sourceRecordId, undefined)
  assert.equal((await opt('invalid id')).sourceRecordId, undefined)
  assert.equal((await env.service.storageUsage()).contextCount, 1)
  await env.service.clearStorage('contexts')
  assert.equal((await opt('after-clear')).sourceRecordId, undefined)
  assert.equal(env.count.stream, 1)
})

test('leaving shared work releases only that window and never transfers consent', { timeout: 2500 }, async t => {
  for (const leave of [0, 1]) {
    const { service, ready, finish, count } = sharedPrediction(t)
    const windows = [new AbortController(), new AbortController()]
    const job = i => i === leave ? { ...automatic(), captureId: 'leaving' } : automatic()
    const first = service.predict(job(0), windows[0].signal)
    const signal = await ready
    const requests = [first, service.predict(job(1), windows[1].signal)]
    windows[leave].abort()
    assert.equal((await requests[leave]).text, '')
    assert.equal(signal.aborted, false)
    finish()
    const owner = await requests[1 - leave]
    assert.equal(owner.text, '建议1')
    assert.equal(owner.usage.predictionCalls, 1)
    assert.ok(!owner.usage.cached)
    assert.equal(count.stream, 1)
    assert.equal((await service.storageUsage()).contextCount, 0)
  }
})

test('a watcher can leave shared work and the last interested caller cancels the model', { timeout: 2500 }, async t => {
  const { service, ready, finish } = sharedPrediction(t)
  const watcher = service.watch(automatic())[Symbol.asyncIterator]()
  const signal = await ready
  const caller = new AbortController()
  const other = service.predict(automatic(), caller.signal)
  await watcher.return()
  assert.equal(signal.aborted, false)
  caller.abort()
  assert.equal((await other).text, '')
  assert.equal(signal.aborted, true)
  finish()
})

test('a manual refresh or a different reply replaces a shared prediction', { timeout: 2500 }, async t => {
  for (const replacement of [{ mode: 'manual' }, { replyId: 'new' }]) {
    const { service, ready, finish, count } = sharedPrediction(t)
    const input = { ...automatic(), replyId: 'old' }
    const one = service.predict(input)
    const signal = await ready
    const two = service.predict(input)
    const latest = await service.predict({ ...input, ...replacement })
    assert.equal(signal.aborted, true)
    finish()
    assert.equal((await one).text, '')
    assert.equal((await two).text, '')
    assert.equal(latest.text, '建议2')
    assert.equal(count.stream, 2)
  }
})

test('desktop history negotiation does not interrupt an identical prediction in progress', { timeout: 2500 }, async t => {
  const { service, session, ready, finish, count } = sharedPrediction(t)
  session.deriveMessages = () => undefined
  const fallback = { ...request(), mode: 'auto', turns: [...request().turns, { role: 'assistant', text: '修好了' }] }
  const one = service.predict(fallback)
  const model = await ready
  assert.equal((await service.predict(automatic())).needsContext, true)
  const two = service.predict(fallback)
  assert.equal(model.aborted, false)
  finish()
  assert.equal((await one).text, '建议1')
  assert.equal((await two).text, '建议1')
  assert.equal(count.stream, 1)
})
