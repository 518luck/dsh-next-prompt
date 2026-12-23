import assert from 'node:assert/strict'
import test from 'node:test'
import { createBridge, mountContribution, setActiveBridge, subscribeActiveBridge } from '../src/client/predict.ts'

const make = (api) => createBridge({ get: () => ({ predict: async () => ({ text: '' }), ...api }) })
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

test('bridge descriptors separate cancellation from JSON business arguments', async () => {
  let contribution
  assert.equal(await mountContribution({ remote: { $mount: async (value) => { contribution = value } } }), true)
  for (const name of ['predict', 'watch', 'observe']) {
    const descriptor = contribution.descriptors.find((entry) => entry.method === name)
    assert.deepEqual(descriptor.cancellation, { parameter: 'signal' })
    assert.equal(descriptor.parameters.some((parameter) => parameter.name === 'signal'), false)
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
