import test from 'node:test'
import assert from 'node:assert/strict'
import { learningHost, flushLearning } from './learning-host.mjs'
import { emptyLearning, learningTotals } from '../src/learningState.ts'
import { LearningDomain } from '../src/learningDomain.ts'
import { judgePrediction } from '../src/prompt.ts'

const vote = { kind: 'sample', shape: 'instruction', intent: 'verify', reply: 'implementation' }
const enable = { kind: 'enable', enabled: true }
const disable = { kind: 'enable', enabled: false }

test('two independent windows share one DSH profile, accumulate votes and see the same reset', async t => {
  const host = learningHost()
  const domain = host.open()
  const a = await import('../src/client/prefs.ts?left')
  const b = await import('../src/client/prefs.ts?right')
  const stopA = a.connectLearning(host.bridge(domain))
  const stopB = b.connectLearning(host.bridge(domain))
  t.after(async () => { stopA(); stopB(); await domain.close() })
  await flushLearning()
  assert.deepEqual(host.state, emptyLearning())
  assert.equal(host.writes.length, 1)
  a.setPref('personalize', true)
  await flushLearning()
  assert.equal(b.getPrefs().personalize, true)
  for (const client of [a, b]) client.learnPreferences('instruction', 'verify', 'implementation')
  await flushLearning()
  assert.equal(host.state.intent.verify, 2)
  assert.equal(a.learningSummary().intent.total, 2)
  assert.equal(b.learningSummary().intent.total, 2)
  b.learnPreferences('instruction', 'verify', 'implementation')
  await flushLearning()
  assert.equal(a.learningSummary().byReply.find(r => r.key === 'implementation').total, 3)
  assert.equal(a.learningSummary().byIntent.find(r => r.key === 'verify').total, 3)
  assert.equal(host.changes.length, 5, 'one write per send covers all four groups')
  assert.equal(host.state.byIntent.verify.instruction, 3)
  assert.equal(host.state.byReply.implementation.verify, 3)
  assert.equal(host.writes[2].intent.verify, 1, 'older committed snapshots were not mutated')
  a.setPref('personalize', false)
  await flushLearning()
  assert.equal(b.getPrefs().personalize, false)
  assert.equal(b.learningSummary(), undefined)
  assert.equal(domain.predictionStats(), undefined)
  assert.deepEqual(host.state, emptyLearning())
})

test('concurrent updates survive domain close and reopening, then reset serially', async t => {
  const host = learningHost()
  const domain = host.open()
  await domain.update(enable)
  await Promise.all(Array.from({ length: 65 }, () => domain.update(vote)))
  assert.equal(host.state.intent.verify, 65)
  await domain.close()
  assert.equal(host.closed, 1)
  const reopened = host.open()
  t.after(() => reopened.close())
  const stream = reopened.observe()
  assert.equal((await stream.next()).value.status, 'loading')
  const loaded = (await stream.next()).value.state
  assert.equal(loaded.enabled, true)
  assert.equal(loaded.byReply.implementation.verify, 65)
  assert.equal(loaded.byIntent.verify.instruction, 65)
  await Promise.all([reopened.update(vote), reopened.update(disable), reopened.update(vote)])
  assert.deepEqual(host.state, emptyLearning())
  await reopened.update(enable)
  assert.deepEqual(host.state, emptyLearning(true))
  await stream.return()
})

test('the committed distributions distinguish explicit result and other labels from unknown ones', async t => {
  const host = learningHost()
  const domain = host.open()
  t.after(() => domain.close())
  await domain.update(enable)
  assert.equal(domain.predictionStats(), undefined)
  await domain.update({ kind: 'sample', shape: 'result', intent: 'other' })
  await domain.update({ kind: 'sample', shape: 'question' })
  assert.equal((await domain.update({ kind: 'sample', intent: 'unknown' })).saved, false)
  const { style, intent } = domain.predictionStats()
  assert.equal(style.total, 2)
  assert.equal(intent.total, 1)
  assert.equal(style.entries.find(e => e.key === 'result').percent, '50%')
  assert.equal(intent.entries.find(e => e.key === 'other').percent, '100%')
})

test('the bridge transmits only recognized labels and the next prediction receives overall totals', async t => {
  const host = learningHost()
  const domain = host.open()
  const prefs = await import('../src/client/prefs.ts?observed')
  const stop = prefs.connectLearning(host.bridge(domain))
  t.after(async () => { stop(); await domain.close() })
  await flushLearning()
  await domain.update(enable)
  await flushLearning()
  const { previous } = judgePrediction([
    'previous:', '  shape: question', '  intent: correct', '  reply: implementation', '  text: "私有内容"',
    'next:', '  scene: delivered', '  shape: instruction', '  intent: verify', '  text: "再测一下。"',
  ].join('\n'))
  prefs.learnPreferences(previous.shape, previous.intent, previous.reply)
  prefs.learnPreferences('invalid', 'unknown', 'diagnosis')
  await flushLearning()
  assert.deepEqual(host.requests, [{ kind: 'sample', shape: 'question', intent: 'correct', reply: 'implementation' }])
  assert.deepEqual(host.state.byReply, { implementation: { correct: 1 } })
  assert.deepEqual(host.state.byIntent, { correct: { question: 1 } })
  assert.deepEqual(domain.predictionStats(), learningTotals({ ...emptyLearning(true), style: { question: 1 }, intent: { correct: 1 } }))
})

test('invalid payloads cannot add untrusted keys or message content to the domain', async t => {
  const host = learningHost()
  const domain = host.open()
  t.after(() => domain.close())
  await domain.update(enable)
  const writes = host.writes.length
  for (const change of [null, { kind: 'sample' }, { ...vote, intent: 'custom intent' },
    { ...vote, shape: 'unknown' }, { ...vote, text: 'private text' }, { ...vote, reply: 'other' },
    { ...enable, enabled: 'yes' }]) {
    assert.equal((await domain.update(change)).saved, false)
  }
  assert.equal(host.writes.length, writes)
  assert.deepEqual(host.state, emptyLearning(true))
})

test('write failure preserves the last committed state, permits retry and never reports a false reset', async t => {
  const host = learningHost()
  const domain = host.open()
  const prefs = await import('../src/client/prefs.ts?write-failure')
  const stop = prefs.connectLearning(host.bridge(domain))
  t.after(async () => { stop(); await domain.close() })
  await flushLearning()
  await domain.update(enable)
  await domain.update(vote)
  await flushLearning()
  host.rejectWrites = true
  prefs.setPref('personalize', false)
  await flushLearning()
  assert.equal(prefs.getPrefs().learningStatus, 'failed')
  assert.equal(prefs.getPrefs().personalize, true)
  assert.equal(prefs.learningSummary().style.total, 1)
  host.rejectWrites = false
  prefs.setPref('personalize', false)
  await flushLearning()
  assert.equal(prefs.getPrefs().learningStatus, 'ready')
  assert.deepEqual(host.state, emptyLearning())
})

test('a missing domain leaves learning off, then a new connected host restores its own snapshot', async t => {
  const host = learningHost()
  const missing = new LearningDomain({ get: () => undefined })
  const prefs = await import('../src/client/prefs.ts?unavailable')
  const disconnect = prefs.connectLearning(host.bridge(missing))
  await flushLearning()
  assert.equal(prefs.getPrefs().learningStatus, 'unavailable')
  assert.equal(prefs.getPrefs().personalize, false)
  assert.equal(prefs.learningSummary(), undefined)
  disconnect()
  await missing.close()
  const connected = host.open()
  await connected.update(enable)
  const stop = prefs.connectLearning(host.bridge(connected))
  t.after(async () => { stop(); await connected.close() })
  await flushLearning()
  assert.equal(prefs.getPrefs().learningStatus, 'ready')
  assert.equal(prefs.getPrefs().personalize, true)
})
