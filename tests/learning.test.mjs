import assert from 'node:assert/strict'
import test from 'node:test'
import { getPrefs, learnPreferences, learningSummary, setPref } from '../src/client/prefs.ts'
import { observeSubmission, trackInsertion } from '../src/client/outcomes.ts'
import { buildSystem } from '../src/prompt.ts'
import { attachLearning, flushLearning } from './learning-host.mjs'

function storage(t) {
  const data = new Map()
  globalThis.window = { localStorage: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  } }
  t.after(() => {
    setPref('promptOverride', '')
    setPref('personalize', false)
    setPref('metrics', true)
    delete globalThis.window
  })
  setPref('metrics', false)
  return data
}

test('global distributions include all labels while local breakdowns remain independent', async t => {
  const data = storage(t)
  const host = await attachLearning(t)
  assert.equal(getPrefs().personalize, false)
  learnPreferences('instruction', 'verify', 'implementation')
  assert.equal(data.has('dsh-next-suggestion.intent'), false)
  setPref('personalize', true)
  await flushLearning()
  for (let i = 0; i < 8; i++) learnPreferences('question', 'explain', 'explanation')
  for (let i = 0; i < 2; i++) learnPreferences('instruction', 'verify', 'implementation')
  await flushLearning()
  assert.equal(learningSummary().intent.total, 10)
  assert.deepEqual(learningSummary().intent.entries.find(e => e.key === 'verify'),
    { key: 'verify', count: 2, percent: '20%' })
  learnPreferences('instruction', 'verify', 'implementation')
  await flushLearning()
  assert.equal(learningSummary().byReply.find(row => row.key === 'implementation').total, 3)
  assert.equal(learningSummary().byIntent.find(row => row.key === 'verify').total, 3)
  assert.equal(learningSummary().byIntent.find(row => row.key === 'explain').total, 8)
  for (let i = 0; i < 3; i++) {
    learnPreferences('question', 'compare', 'options')
    learnPreferences('choice', 'confirm', 'comparison')
  }
  await flushLearning()
  assert.deepEqual(host.state.byReply.options, { compare: 3 })
  assert.deepEqual(host.state.byReply.comparison, { confirm: 3 })
  assert.deepEqual(host.state.byIntent.confirm, { choice: 3 })
  const prompt = buildSystem('', learningSummary())
  assert.match(prompt, /指令 3（17.6%）.*提问 11（64.7%）.*选择 3（17.6%）/)
  assert.match(prompt, /解释 8（47.1%）.*验证 3（17.6%）.*比较 3（17.6%）/)
  assert.doesNotMatch(prompt, /帮我跑一下测试/)
  assert.doesNotMatch(JSON.stringify([...data, ...host.writes]), /这个是什么原理|帮我跑|我选 A|两个方案有什么区别/)
  setPref('promptOverride', '完全自定义')
  assert.doesNotMatch(JSON.stringify([...data]), /personalize|learningStatus|dsh-next-suggestion\.(style|intent)/)
  assert.equal(buildSystem(getPrefs().promptOverride, learningSummary()), '完全自定义')
  setPref('promptOverride', '')
  setPref('personalize', false)
  await flushLearning()
  assert.deepEqual([...data.keys()], ['dsh-next-suggestion.prefs'])
  setPref('personalize', true)
  await flushLearning()
  assert.equal(learningSummary().style.total, 0)
  assert.equal(learningSummary().intent.total, 0)
})

test('typed messages, accepted suggestions and edits do not infer their own labels', async t => {
  storage(t)
  const host = await attachLearning(t)
  setPref('personalize', true)
  await flushLearning()
  observeSubmission('s', '这个是怎么实现的呀？')
  for (const sent of ['帮我跑测试', '能帮我跑测试吗？', '帮我优化性能', '先不要帮我跑测试']) {
    trackInsertion('s', { text: '帮我跑测试', id: 'example' })
    observeSubmission('s', sent)
  }
  await flushLearning()
  assert.deepEqual(host.state.style, {})
  assert.deepEqual(host.state.intent, {})
  assert.deepEqual(host.state.byIntent, {})
  assert.deepEqual(host.state.byReply, {})
})
