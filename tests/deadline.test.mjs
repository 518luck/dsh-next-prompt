import assert from 'node:assert/strict'
import test from 'node:test'
import { abortable, PredictionTimeoutError, streamDeadline } from '../src/hostRuntime.ts'
import { fakeClock } from './fake-clock.mjs'

test('first content after 9.4 seconds survives, then only a real output gap triggers idle timeout', () => {
  const clock = fakeClock()
  try {
    let error
    const deadline = streamDeadline(value => { error = value })
    clock.advance(9400)
    assert.equal(error, undefined, 'a normal provider first-token delay must not be cut at 6s')
    deadline.progress()
    clock.advance(29999)
    assert.equal(error, undefined)
    clock.advance(1)
    assert.ok(error instanceof PredictionTimeoutError)
    assert.match(error.message, /30 秒/)
    deadline.dispose()
    assert.equal(clock.timers.size, 0)
  } finally { clock.restore() }
})

test('a provider with no content has a clear first-token timeout and no timer leak', () => {
  const clock = fakeClock()
  try {
    let error
    const deadline = streamDeadline(value => { error = value })
    clock.advance(59999)
    assert.equal(error, undefined)
    clock.advance(1)
    assert.match(error.message, /首个内容超过 60 秒/)
    assert.equal(clock.timers.size, 0)
    deadline.dispose()
  } finally { clock.restore() }
})

test('ongoing reasoning survives beyond old total limits but cannot extend the absolute deadline forever', () => {
  const clock = fakeClock()
  try {
    let error
    const deadline = streamDeadline(value => { error = value })
    for (let i = 0; i < 8; i++) {
      clock.advance(20000)
      assert.equal(error, undefined)
      deadline.progress()
    }
    clock.advance(20000)
    assert.match(error.message, /180 秒/)
    assert.equal(clock.timers.size, 0)
  } finally { clock.restore() }
})

test('1000 token events do not create 1000 timers; disposal cancels all work', () => {
  const clock = fakeClock()
  try {
    const deadline = streamDeadline(() => { throw new Error('disposed timer fired') })
    for (let i = 0; i < 1000; i++) deadline.progress()
    assert.equal(clock.created(), 2, 'one initial deadline and one transition to streaming')
    assert.equal(clock.timers.size, 1)
    deadline.dispose()
    clock.advance(300000)
    assert.equal(clock.timers.size, 0)
  } finally { clock.restore() }
})

test('abortable preserves timeout details rather than rewriting them as generic cancellation', async () => {
  const controller = new AbortController()
  const pending = abortable(new Promise(() => {}), controller.signal)
  controller.abort(new PredictionTimeoutError('预测超时：60 秒未响应。'))
  await assert.rejects(pending, /60 秒未响应/)
})
