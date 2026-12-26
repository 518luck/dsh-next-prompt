import assert from 'node:assert/strict'
import test from 'node:test'
import { createBridge, mountContribution, setActiveBridge, subscribeActiveBridge } from '../src/client/predict.ts'

const make = (api) => createBridge({ get: () => ({ predict: async () => ({ text: '' }), ...api }) })
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

test('bridge descriptors separate cancellation from JSON business arguments', async () => {
  let contribution
  assert.equal(await mountContribution({ remote: { $mount: async (value) => { contribution = value } } }), true)
  for (const name of ['predict', 'watch', 'observe', 'observeLearning']) {
    const descriptor = contribution.descriptors.find((entry) => entry.method === name)
    assert.deepEqual(descriptor.cancellation, { parameter: 'signal' })
    assert.equal(descriptor.parameters.some((parameter) => parameter.name === 'signal'), false)
  }
  const update = contribution.descriptors.find(entry => entry.method === 'updateLearning')
  assert.deepEqual(update.parameters.map(p => p.name), ['change'])
  assert.deepEqual(contribution.descriptors.find(e => e.method === 'storageUsage').parameters, [])
  assert.deepEqual(contribution.descriptors.find(e => e.method === 'clearStorage').parameters.map(p => p.name), ['target'])
  assert.deepEqual(contribution.descriptors.find(e => e.method === 'cachedPrediction').parameters.map(p => p.name), ['request'])
})

test('cache lookup sends only reply identity and unwraps both carrier forms without predicting', async () => {
  const payloads = []
  const bridge = make({ predict: assert.fail, async cachedPrediction(request) {
    payloads.push(request)
    return request.replyId ? '建议一' : { ok: true, value: '建议二' }
  } })
  const first = { role: 'user', text: '之前的问题' }
  const last = { role: 'assistant', text: '已回答' }
  const request = { sessionId: 's', turns: [first, { ...last, provider: 'p' }], promptOverride: 'private', draft: 'private' }
  assert.equal(await bridge.cachedPrediction({ ...request, replyId: 'r' }), '建议一')
  assert.equal(await bridge.cachedPrediction(request), '建议二')
  assert.equal(await bridge.cachedPrediction({ sessionId: 's', turns: [first] }), undefined)
  assert.equal(await bridge.cachedPrediction({ turns: [last] }), undefined)
  assert.deepEqual(payloads, [
    { sessionId: 's', replyId: 'r', turns: [last] },
    { sessionId: 's', turns: [first, last] },
  ])
})

test('a missing, empty or failed cache read never falls back to prediction', async () => {
  const request = { sessionId: 's', turns: [{ role: 'assistant', text: '已回答' }] }
  let calls = 0
  for (const cachedPrediction of [undefined, () => '', () => ({ ok: true, value: ' ' }),
    () => ({ ok: false, value: '旧建议' }), () => { throw new Error('offline') }]) {
    const bridge = make({ cachedPrediction, predict() { calls++ } })
    assert.equal(await bridge.cachedPrediction(request), undefined)
  }
  assert.equal(calls, 0)
})

test('usage and scoped clear unwrap the host result and surface unavailable storage', async () => {
  const usage = { contextCount: 2, contextBytes: 1234, metricBytes: 123, maxCount: 100, maxBytes: 10000, maxMetricBytes: 1000 }
  const bridge = make({
    storageUsage: async () => ({ ok: true, value: usage }),
    clearStorage: async target => {
      assert.equal(target, 'metrics')
      return { ...usage, metricBytes: 0 }
    },
  })
  assert.deepEqual(await bridge.storageUsage(), usage)
  assert.deepEqual(await bridge.clearStorage('metrics'), { ...usage, metricBytes: 0 })
  await assert.rejects(make({}).storageUsage())
  await assert.rejects(make({ clearStorage: async () => ({ ok: false }) }).clearStorage('contexts'))
})

test('the bridge preserves suggestion text that mentions acceptance keys', async () => {
  for (const text of ['请改成按 Tab 接受。', '按 → 键采纳', '按 Tab 确认']) {
    const bridge = make({ predict: async () => ({ text }) })
    assert.equal((await bridge.predict({ turns: [] })).text, text)
  }
})

test('both transport paths keep the previous labels and the cache flag even for an empty next', async () => {
  const previous = { shape: 'choice', intent: 'confirm', reply: 'comparison' }
  for (const text of ['', '检查一下测试结果。']) {
    const result = { previous, text, empty: !text, usage: { cached: true } }
    const snapshot = { active: false, previous, empty: !text, usage: result.usage }
    const bridge = make({
      predict: async () => ({ ok: true, value: result }),
      status: async () => ({ ok: true, value: snapshot }),
      async *watch() { yield { ok: true, value: snapshot } },
    })
    const request = { sessionId: 'a', mode: 'auto', turns: [{ role: 'user', text: '采用第一个方案。' }] }
    assert.deepEqual(await bridge.predict(request), result)
    assert.deepEqual(await bridge.status(), snapshot)
    assert.deepEqual(await Array.fromAsync(bridge.watch(request)), [snapshot])
  }
})

test('prediction passes cancellation to the transport and releases a blocked caller', async () => {
  let received
  const bridge = make({ predict(_request, signal) { received = signal; return new Promise(() => {}) } })
  const controller = new AbortController()
  const result = bridge.predict({ turns: [] }, controller.signal)
  assert.equal(received, controller.signal)
  controller.abort()
  assert.deepEqual(await result, { text: '' })
})

test('observe return disposes transport and releases a pending next without waiting', async () => {
  let disposed = 0
  let returned = 0
  let received
  const bridge = make({ observe(signal) {
    received = signal
    return { dispose() { disposed++ }, [Symbol.asyncIterator]() { return this },
      next: () => new Promise(() => {}), return: async () => { returned++; return { done: true } } }
  } })
  const iterator = bridge.observe()[Symbol.asyncIterator]()
  const pending = iterator.next()
  await flush()
  assert.ok(received)
  assert.equal((await iterator.return()).done, true)
  assert.equal((await pending).done, true)
  assert.equal(received.aborted, true)
  assert.equal(disposed, 1)
  assert.equal(returned, 1)
})

test('aborting while a stream opens disposes a late transport handle', async () => {
  const deferred = Promise.withResolvers()
  let disposed = 0
  const bridge = make({ observe: () => deferred.promise })
  const controller = new AbortController()
  const iterator = bridge.observe(controller.signal)[Symbol.asyncIterator]()
  const pending = iterator.next()
  await flush()
  controller.abort()
  assert.equal((await pending).done, true)
  deferred.resolve({ dispose() { disposed++ }, [Symbol.asyncIterator]() { return this }, next: async () => ({ done: true }) })
  await flush()
  assert.equal(disposed, 1)
})

test('already-aborted observers never open a remote stream', async () => {
  let opened = 0
  const bridge = make({ observe() { opened++; throw new Error('must not open') } })
  const controller = new AbortController(); controller.abort()
  assert.equal((await bridge.observe(controller.signal)[Symbol.asyncIterator]().next()).done, true)
  assert.equal(opened, 0)
})

test('active bridge subscribers see availability changes, not same-value writes', () => {
  setActiveBridge(null)
  let notifications = 0
  const stop = subscribeActiveBridge(() => { notifications++ })
  const bridge = make({})
  setActiveBridge(bridge); setActiveBridge(bridge); setActiveBridge(null)
  assert.equal(notifications, 2)
  stop()
  setActiveBridge(bridge)
  assert.equal(notifications, 2)
  setActiveBridge(null)
})

test('transport sends no transcript unless the host explicitly asks for it', async () => {
  const turns = [{ role: 'user', text: '完整历史' }]
  const request = { sessionId: 'a', turns, mode: 'auto', temperature: 0.2, includeLearning: true, captureId: 'abcdef' }
  for (const first of [{ text: '模型建议', intent: 'debug', usage: { inputTokens: 500 } }, { text: '', empty: true }, { text: '' }, { text: '', needsContext: true }]) {
    const payloads = []
    const bridge = make({ async predict(data) {
      payloads.push(data)
      return payloads.length === 1 ? first : { text: '使用界面历史' }
    } })
    const response = await bridge.predict({ ...request, context: '重复的完整历史', deriveOnly: true })
    assert.deepEqual(payloads[0], { ...request, turns: [], deriveOnly: true })
    assert.equal(payloads.length, first.needsContext ? 2 : 1)
    if (first.needsContext) assert.deepEqual(payloads[1], request)
    assert.equal(response.text, first.needsContext ? '使用界面历史' : first.text)
    assert.equal(response.intent, first.intent)
    assert.deepEqual(response.usage, first.usage)
  }
})

test('cancelling a compact request prevents the fallback RPC', async () => {
  const c = new AbortController()
  let calls = 0
  const bridge = make({ async predict() { calls++; c.abort(); return { text: '', needsContext: true } } })
  await bridge.predict({ sessionId: 'a', mode: 'auto', turns: [{ role: 'user', text: '私有内容' }] }, c.signal)
  assert.equal(calls, 1)
})

test('cached predictions keep a valid source record ID only for opted-in callers', async () => {
  const bridge = make({ predict: async () => ({ ok: true, value: {
    text: '采纳缓存建议', sourceRecordId: 'first-capture', usage: { cached: true },
  } }) })
  const request = { turns: [], mode: 'auto', sessionId: 'a' }
  assert.equal((await bridge.predict({ ...request, captureId: 'another-id' })).sourceRecordId, 'first-capture')
  assert.equal((await bridge.predict(request)).sourceRecordId, undefined)
  const invalid = make({ predict: async () => ({ text: 'ok', sourceRecordId: 'not a record ID' }) })
  assert.equal((await invalid.predict({ ...request, captureId: 'another-id' })).sourceRecordId, undefined)
})

test('an open status stream reads subsequent frames directly and remains cancellable', async () => {
  let reads = 0
  const bridge = make({ observe() {
    return {
      [Symbol.asyncIterator]() { return this },
      next() {
        reads++
        if (reads > 2) return new Promise(() => {})
        return Promise.resolve({ done: false, value: { ok: true, value: { output: String(reads) } } })
      },
    }
  } })
  const controller = new AbortController()
  const stream = bridge.observe(controller.signal)[Symbol.asyncIterator]()
  assert.equal((await stream.next()).value.output, '1')
  const second = stream.next()
  assert.equal(reads, 2)
  assert.equal((await second).value.output, '2')
  const blocked = stream.next()
  controller.abort()
  assert.equal((await blocked).done, true)
  assert.equal((await stream.next()).done, true)
  assert.equal(reads, 3)
})

test('status frames reuse the stream cancellation handler and close releases all pending reads', async t => {
  let registrations
  let reads = 0
  const late = Promise.withResolvers()
  const bridge = make({ observe(signal) {
    registrations = t.mock.method(signal, 'addEventListener')
    return {
      [Symbol.asyncIterator]() { return this },
      next() {
        if (++reads > 1000) return late.promise
        return Promise.resolve({ done: false, value: { output: String(reads) } })
      },
    }
  } })
  const stream = bridge.observe()[Symbol.asyncIterator]()
  for (let i = 1; i <= 1000; i++) assert.equal((await stream.next()).value.output, String(i))
  assert.equal(registrations.mock.callCount(), 0)
  const pending = [stream.next(), stream.next()]
  await stream.return()
  assert.deepEqual((await Promise.all(pending)).map(result => result.done), [true, true])
  late.resolve({ done: false, value: { output: '迟到的结果' } })
  assert.equal((await stream.next()).done, true)
})
