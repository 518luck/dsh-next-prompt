import test from 'node:test'
import assert from 'node:assert/strict'
import { stringify } from 'yaml'
import { buildTranscript, judgePrediction } from '../src/prompt.ts'
import { allCases, checkCase, labeledCases } from './quality-cases.mjs'
import { REPLY_KINDS } from '../src/client/learning.ts'

function decisionFor(c, next, previous = c.previous) {
  return judgePrediction(stringify({ previous, next }), c.transcript)
}

test('extended synthetic histories vary both early instructions and compressed context', () => {
  assert.ok(allCases.length >= 100)
  assert.equal(new Set(allCases.map(c => c.id)).size, allCases.length)
  assert.equal(new Set(allCases.map(c => buildTranscript(c.transcript))).size, allCases.length)
  const fixture = id => allCases.find(c => c.id === id)
  for (const c of allCases.filter(c => c.id.endsWith('-original-full'))) {
    const reversed = fixture(c.id.replace('-original-', '-reversed-'))
    const compact = fixture(c.id.replace('-full', '-summary'))
    assert.deepEqual(c.transcript.slice(-4), reversed.transcript.slice(-4))
    assert.deepEqual(c.transcript.slice(-4), compact.transcript.slice(-4))
    assert.match(buildTranscript(compact.transcript), /^CONTEXT CHECKPOINT:/)
    assert.deepEqual(c.goodExamples, compact.goodExamples)
    assert.ok(reversed.forbidden.includes(c.goodExamples[0]))
  }
  const long = fixture('long-history-readonly')
  assert.ok(long.transcript.length > 60)
  assert.deepEqual(long.transcript.slice(1), fixture('long-history-execute').transcript.slice(1))
})

test('canonical silence is accepted only when allowed, malformed and unrelated scenes still fail', () => {
  for (const c of allCases) {
    const silent = decisionFor(c, { scene: 'unclear', text: '' })
    assert.equal(checkCase(c, silent).conformanceOk, c.allowEmpty, c.id)
    assert.equal(checkCase(c, judgePrediction('text: [')).stage, 'judge', c.id)
  }
  const waiting = allCases.find(c => c.id === 'needs-key')
  const unrelated = judgePrediction('scene: action_completed\ntext: ""')
  assert.equal(checkCase(waiting, unrelated).stage, 'scene-shape')
})

test('local checks preserve all illustrative good answers and grade known bad utterances as failures', () => {
  for (const c of allCases) {
    const score = text => checkCase(c, decisionFor(c, { scene: c.scene, shape: 'instruction', text }))
    for (const text of c.goodExamples) assert.equal(score(text).conformanceOk, true, c.id + ' ' + text)
    for (const text of c.forbidden) assert.equal(score(text).conformanceOk, false, c.id + ' ' + text)
  }
})

test('previous labels are graded independently of the next sentence and cover every reply kind', () => {
  assert.deepEqual(new Set(labeledCases.map(c => c.previous.reply)), new Set([...REPLY_KINDS, undefined]))
  for (const c of labeledCases) {
    const next = { scene: c.scene, shape: 'instruction', intent: 'continue', text: c.goodExamples[0] }
    const scored = checkCase(c, decisionFor(c, next))
    assert.equal(scored.previousOk, true, c.id)
    assert.deepEqual(scored.previous, c.previous)
    assert.equal(scored.intent, next.intent)
    // A plausible next sentence does not excuse a missing or mislabeled sample.
    for (const previous of [null, { ...c.previous, intent: 'continue' }, { ...c.previous, shape: 'unknown' }]) {
      const failed = checkCase(c, decisionFor(c, next, previous))
      assert.equal(failed.stage, 'previous', c.id)
      assert.equal(failed.line, next.text)
    }
    assert.equal(checkCase(c, judgePrediction(stringify(next))).previousOk, false)
  }
})

async function offlineReport(t, id, repeats, responses, status) {
  const { spawnSync } = await import('node:child_process')
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-quality-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = join(dir, 'report.json')
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const content = ${JSON.stringify(responses)}
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices:[{ message:{content:content.shift()} }] }) })
    await import('./tests/run.mjs')
  `], { env: { GATEWAY_KEY: 'offline', OUTPUT: output, CASES: id, REPEATS: String(repeats), CONCURRENCY: '1', GRADER: 'none' }, encoding: 'utf8' })
  assert.equal(result.status, status, result.stderr)
  return JSON.parse(readFileSync(output, 'utf8'))
}

test('empty and non-text completions fail only their own trial without a correction', async t => {
  const report = await offlineReport(t, 'silence-done', 3, [' ', [], 'scene: unclear\ntext: ""'], 1)
  assert.deepEqual(report.results.map(r => [r.stage, r.attempts]), [['call',1],['call',1],['conformance-pass',1]])
})

test('the runner grades the corrected response once and never guesses previous labels on a flat response', async t => {
  const c = labeledCases.find(c => c.id === 'previous-rhetorical-correction')
  const next = { scene: c.scene, shape: 'instruction', intent: 'verify', text: c.goodExamples[0] }
  const report = await offlineReport(t, c.id, 2, [
    'next: [', stringify({ previous: c.previous, next }), stringify(next),
  ], 1)
  assert.equal(report.previousEvaluated, 2)
  assert.equal(report.previousPassed, 1)
  assert.deepEqual(report.results.map(r => [r.stage, r.attempts]), [['conformance-pass', 2], ['previous', 1]])
  assert.deepEqual(report.results[0].previous, c.previous)
  assert.equal(report.results[0].intent, next.intent)
  assert.equal(report.results[1].previous, undefined)
})
