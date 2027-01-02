import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { metricLine } from '../src/metrics.ts'
import { RecordStorage } from '../src/recordStorage.ts'
import { attachLearning, flushLearning } from './learning-host.mjs'
import { getPrefs, learnPreferences, learningSummary, setPref } from '../src/client/prefs.ts'
import { setActiveBridge } from '../src/client/predict.ts'
import { forgetInsertion, trackInsertion, observeSubmission, retainedCharacters } from '../src/client/outcomes.ts'

test('aggregate events discard all raw text, even with an old client opt-in', () => {
  const data = { context: '敏感内容'.repeat(2500), candidate: '敏感内容'.repeat(100), candidates: Array(4).fill({ text: '敏感内容' }),
    sessionId: 'session-id', shape: '敏感内容', model: 'custom', id: 'msg-10' }
  assert.equal(metricLine(null), undefined)
  assert.equal(metricLine({ kind: 'unknown' }), undefined)
  for (const kind of ['shown','accepted','dismissed','submitted','attempt']) {
    const line = metricLine({ ...data, kind, includeText: true })
    assert.doesNotMatch(line, /敏感内容|session-id|custom|includeText|context|candidate/)
    assert.equal(JSON.parse(line).v, 3)
  }
})

test('legacy excerpts do not opt in to complete contexts and a fresh choice survives reload', async t => {
  let stored = JSON.stringify({ version: 4, data: { metrics: true, metricText: true, temperature: 0.3 } })
  globalThis.window = { localStorage: { getItem: () => stored, setItem: (_, value) => { stored = value } } }
  t.after(() => { delete globalThis.window })
  const upgrade = await import('../src/client/prefs.ts?old-excerpt-consent')
  assert.equal(upgrade.getPrefs().saveContexts, false)
  assert.equal(upgrade.getPrefs().temperature, 0.3)
  upgrade.setPref('saveContexts', true)
  assert.doesNotMatch(stored, /metricText/)
  const reload = await import('../src/client/prefs.ts?full-context-consent')
  assert.equal(reload.getPrefs().saveContexts, true)
  reload.setPref('metrics', false)
  reload.setPref('metrics', true)
  assert.equal(reload.getPrefs().saveContexts, false)
})

test('submission tracking credits retained characters only once and only in the same session', t => {
  const metrics = []
  setActiveBridge({ metric: event => metrics.push(event) })
  t.after(() => setActiveBridge(null))
  trackInsertion('a', { text: '再检查一下', id: 'abc' })
  observeSubmission('b','再检查一下')
  observeSubmission('a','再检查一下，看看有没有遗漏')
  observeSubmission('a','再检查一下')
  trackInsertion('a', { text: '忽略这个', id: 'def' })
  forgetInsertion('a')
  observeSubmission('a','忽略这个')
  assert.deepEqual(metrics, [{ kind: 'submitted', id: 'abc', retained: 5 }])
  assert.equal(retainedCharacters('再看下性能。','再看下缓存性能。'), 6)
  assert.equal(retainedCharacters('查看统计。','新任务。'), 0)
  assert.equal(retainedCharacters('🚀检查','🚀检查'), 3)
})

test('model labels are independent of retention metrics and reset when disabled', async t => {
  await attachLearning(t)
  const data = new Map()
  globalThis.window = { localStorage: { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) } }
  t.after(() => { setPref('personalize', false); setPref('metrics', true); delete globalThis.window })
  assert.equal(getPrefs().personalize, false)
  assert.equal(getPrefs().saveContexts, false)
  setPref('saveContexts', true)
  setPref('metrics', false)
  assert.equal(getPrefs().saveContexts, false)
  setPref('personalize', true)
  await flushLearning()
  for (const text of ['无关内容', '先跑测试', '先跑测试']) {
    trackInsertion('a', { text: '先跑测试', id: 'old' })
    observeSubmission('a', text)
  }
  await flushLearning()
  assert.equal(learningSummary().style.total, 0)
  learnPreferences('instruction')
  await flushLearning()
  assert.equal(learningSummary().style.total, 1)
  trackInsertion('a', { text: '先跑测试', id: 'consent-ended' })
  forgetInsertion('a')
  const events = []
  setActiveBridge({ metric: event => events.push(event) })
  t.after(() => setActiveBridge(null))
  setPref('metrics', true)
  observeSubmission('a', '先跑测试再说')
  await flushLearning()
  assert.deepEqual(events, [])
  assert.equal(learningSummary().style.total, 1)
  assert.doesNotMatch([...data.values()].join(''), /先跑测试/)
  setPref('promptOverride', '完全自定义')
  assert.equal(learningSummary().style.total, 1)
  setPref('promptOverride', '')
  setPref('personalize', false)
  await flushLearning()
  setPref('personalize', true)
  await flushLearning()
  assert.equal(learningSummary().style.total, 0)
})

test('intent and style learn independently, ignore browser counts and reset together', async t => {
  const host = await attachLearning(t)
  const style = 'dsh-next-suggestion.style'
  const intent = 'dsh-next-suggestion.intent'
  const data = new Map([[style, JSON.stringify({ question: 3 })]])
  globalThis.window = { localStorage: { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) } }
  t.after(() => { setPref('promptOverride', ''); setPref('personalize', false); delete globalThis.window })
  setPref('personalize', true)
  await flushLearning()
  assert.equal(learningSummary().style.total, 0)
  for (let i = 0; i < 3; i++) learnPreferences('question')
  await flushLearning()
  assert.equal(learningSummary().style.total, 3)
  const send = purpose => learnPreferences(undefined, purpose)
  for (const invalid of [undefined, 'unknown', 'bad-value']) send(invalid)
  assert.equal(data.has(intent), false)
  send('verify')
  send('verify')
  send('debug')
  await flushLearning()
  assert.equal(learningSummary().intent.total, 3)
  send('verify')
  await flushLearning()
  assert.equal(learningSummary().intent.total, 4)
  assert.equal(learningSummary().style.total, 3)
  setPref('promptOverride', '自定义')
  assert.equal(learningSummary().intent.total, 4)
  setPref('promptOverride', '')
  for (let i = 3; i < 32; i++) send('verify')
  await flushLearning()
  assert.equal(host.state.intent.verify, 32)
  assert.equal(host.state.style.question, 3)
  assert.doesNotMatch(JSON.stringify(host.writes), /再跑测试|bad-value/)
  setPref('personalize', false)
  await flushLearning()
  assert.deepEqual(host.state.intent, {})
  assert.deepEqual(host.state.style, {})
  assert.equal(data.has(intent), false)
  assert.equal(data.get(style), JSON.stringify({ question: 3 }))
})

test('explicit metrics export links full saved inputs to decisions, skipping evicted or undecided records', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pairs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const storage = new RecordStorage(join(dir, 'dsh-next-suggestion'), { maxCount: 2 })
  const input = '初始要求' + '完整上下文'.repeat(3000)
  storage.metric(JSON.stringify({ kind: 'accepted', context: '旧片段', candidate: '旧建议' }) + '\n')
  for (const id of ['evicted', 'saved', 'undecided']) {
    storage.save({ ts: Date.now(), attemptId: id, candidate: id, request: {
      system: '本次提示词', model: 'local', messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
    } })
    storage.metric(metricLine({ kind: 'shown', attemptId: id, id: 'shown-' + id, shape: 'question' }))
    if (id !== 'undecided') storage.metric(metricLine({ kind: 'dismissed', id: 'shown-' + id }))
  }
  assert.equal((await storage.usage()).contextCount, 2)
  const out = join(dir, 'pairs.jsonl')
  const report = execFileSync(process.execPath, ['tests/metrics.mjs', '--export', out],
    { env: { ...process.env, DSH_HOME: dir }, encoding: 'utf8' })
  assert.doesNotMatch(report, /初始要求|本次提示词|旧建议/)
  const rows = readFileSync(out, 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].chosen, '旧建议')
  assert.equal(rows[1].chosen, 'saved')
  assert.equal(rows[1].context, input)
  assert.equal(rows[1].decision, 'dismissed')
  assert.equal(rows[1].system, '本次提示词')
  assert.equal(rows[1].shape, 'question')
})

test('a cached display exports its decision against the original record without merging attempts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cached-pairs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const storage = new RecordStorage(join(dir, 'dsh-next-suggestion'))
  storage.save({ ts: Date.now(), attemptId: 'original', candidate: '先检查一下', request: {
    system: '提示词', model: 'local', messages: [{ role: 'user', content: [{ type: 'text', text: '原始上下文' }] }],
  } })
  for (const attemptId of ['original', 'reopened']) {
    const cached = attemptId === 'reopened'
    storage.metric(metricLine({ kind: 'attempt', attemptId, outcome: 'ready', usage: { cached } }))
    storage.metric(metricLine({ kind: 'shown', attemptId, id: 'shown-' + attemptId,
      ...(cached && { sourceRecordId: 'original' }) }))
  }
  storage.metric(metricLine({ kind: 'accepted', id: 'shown-reopened', key: 'Tab' }))
  assert.equal((await storage.usage()).contextCount, 1)
  const out = join(dir, 'pairs.jsonl')
  const report = execFileSync(process.execPath, ['tests/metrics.mjs', '--export', out],
    { env: { ...process.env, DSH_HOME: dir }, encoding: 'utf8' })
  assert.match(report, /可预测机会 2  展示 2  插入 1/)
  assert.match(report, /缓存命中 1/)
  assert.match(report, /已导出 1 条/)
  const row = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(row.context, '原始上下文')
  assert.equal(row.chosen, '先检查一下')
  assert.equal(row.decision, 'accepted')
})

test('local report deduplicates display decisions, separates older logs and counts observed sends', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-metrics-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'dsh-next-suggestion')
  mkdirSync(path)
  const rows = [
    { kind: 'shown' }, { kind: 'accepted' },
    { kind: 'attempt', attemptId: '1', mode: 'auto', outcome: 'ready', usage: { inputTokens: 120, outputTokens: 20 } },
    { kind: 'shown', attemptId: '1', id: 'a', delayMs: 400, length: 6, shape: 'question' },
    { kind: 'accepted', id: 'a', key: 'Tab' }, { kind: 'accepted', id: 'a', key: 'Tab' },
    { kind: 'submitted', id: 'a', retained: 4 }, { kind: 'attempt', attemptId: '2', outcome: 'typing' },
  ]
  writeFileSync(join(path, 'metrics.jsonl'), '{"kind":"shown","v":2}\n' + rows.map(metricLine).join('') + 'malformed')
  const report = execFileSync(process.execPath, ['tests/metrics.mjs'], { env: { ...process.env, DSH_HOME: dir }, encoding: 'utf8' })
  assert.match(report, /历史日志.*展示 2  插入 1/)
  assert.match(report, /展示插入率 100.0%/)
  assert.match(report, /每百次机会 200 字符/)
  assert.match(report, /每次保留 140 tokens/)
  assert.match(report, /输入前展示率 50.0%/)
})
