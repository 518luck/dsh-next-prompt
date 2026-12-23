import test from 'node:test'
import assert from 'node:assert/strict'
import { judgeLine, judgePrediction, parsePrediction, validatePrediction } from '../src/prompt.ts'

const user = (text) => ({ role: 'user', text })
const assistant = (text) => ({ role: 'assistant', text })
const candidate = (text, shape = 'question') => ({ text, shape })

test('natural goals, concerns and clarification requests survive speaker filtering', () => {
  for (const text of [
    '我的意思是先把效果对齐，再考虑怎么实现',
    '我更关心长对话里能不能一直跟得上思路',
    '我希望先验证修复，再考虑重构',
    '我能不能先只重启服务？',
    '我看不到截图里的错误，能把文字解释一下吗？',
    '请补充一下这次失败的具体细节',
    '现在能用了吗，还是需要先配置什么？',
    'I think we should check the shared assumption first.',
    'Okay, can we compare the migration cost first?',
  ]) assert.equal(judgeLine(text).text, text)
})

test('empty acknowledgements and bare announcements still do not become suggestions', () => {
  for (const text of ['好的，谢谢。', '明白了', '我去试试', '作为一个AI，我建议重启']) {
    assert.equal(judgeLine(text).text, '')
  }
})

test('a focus clarification can redirect an options or pending-action scene', () => {
  for (const scene of ['options', 'awaiting_action', 'action_completed', 'delivered']) {
    const text = '我的意思是先把效果对齐，再考虑怎么实现'
    const decision = validatePrediction({ scene, candidates: [candidate(text, 'instruction')] }, [
      user('先讨论效果，不要改代码'), assistant('你先重启应用再试。'),
    ])
    assert.equal(decision.verdict.text, text)
  }
})

test('the model-selected useful angle is displayed even when it is not first', () => {
  const candidates = [
    candidate('两种方案有什么区别？'),
    candidate('B 虽然代码少，但改四个文件会不会更容易出问题？'),
    candidate('以后迁移的成本怎么样？'),
  ]
  const result = judgePrediction(JSON.stringify({ scene: 'options', candidates, selected: 1 }))
  assert.equal(result.verdict.text, candidates[1].text)
  assert.deepEqual(result.remaining, [candidates[0], candidates[2]])
})

test('invalid preferred candidate falls back without returning it again as remaining', () => {
  const candidates = [candidate('我更关心能不能保留现在的交互', 'instruction'), candidate('好的')]
  const result = validatePrediction({ scene: 'delivered', candidates, selected: 1 })
  assert.equal(result.verdict.text, candidates[0].text)
  assert.deepEqual(result.remaining, [candidates[1]])
})

test('legacy custom responses without selected remain compatible', () => {
  const result = judgePrediction(JSON.stringify({
    scene: 'delivered', candidates: [candidate('提交一下。', 'instruction')],
  }), [user('修复这个错误'), assistant('修复完成，测试通过，改动未提交。')])
  assert.equal(result.verdict.text, '提交一下。')
})

test('result reports cannot add observations, reverse a negation or invent a new outcome', () => {
  const entries = [user('我重启过了，还是打不开，没有成功。'), assistant('我先检查锁。')]
  for (const text of ['还是不行，lock 文件里现在是空的', '成功', '好了']) {
    const result = validatePrediction({ scene: 'action_completed', candidates: [candidate(text, 'result')] }, entries)
    assert.equal(result.verdict.text, '')
  }
  assert.equal(validatePrediction({
    scene: 'action_completed', candidates: [candidate('还是打不开', 'result')],
  }, entries).verdict.text, '还是打不开')
})

test('a question about an unverified hypothesis is allowed after a failed attempt', () => {
  const text = '如果没有残留锁，下一步该排查什么？'
  const result = validatePrediction({
    scene: 'action_completed', candidates: [candidate(text)],
  }, [user('重启过了还是没用'), assistant('请你重新打开应用再试。')])
  assert.equal(result.verdict.text, text)
})

test('an outcome mentioned in a question or hypothesis is not an observed result', () => {
  for (const text of ['成功？', '成功了吗', '如果这次修好，成功，就可以提交了。', 'Maybe it worked.']) {
    const result = validatePrediction({
      scene: 'action_completed', candidates: [candidate(text === 'Maybe it worked.' ? 'Maybe it worked' : '成功', 'result')],
    }, [user(text), assistant('还需要确认。')])
    assert.equal(result.verdict.text, '')
  }
})

test('malformed candidates and invalid selected indices are errors, never silence', () => {
  for (const draft of [
    { scene: 'delivered' },
    { scene: 'delivered', candidates: [{ shape: 'question' }] },
    { scene: 'delivered', candidates: [candidate('下一步呢？')], selected: 9 },
    { scene: 'delivered', candidates: [candidate('下一步呢？')], selected: -1 },
    { scene: 'delivered', candidates: [candidate('下一步呢？')], selected: '0' },
    { scene: 'delivered', candidates: [{ shape: 'invalid', text: 'x' }, candidate('下一步呢？')], selected: 1 },
  ]) {
    assert.equal(parsePrediction(JSON.stringify(draft)), null)
    assert.notEqual(judgePrediction(JSON.stringify(draft)).verdict.empty, true)
  }
  assert.equal(judgePrediction('{"scene":"unclear","candidates":[]}').verdict.empty, true)
})

test('multiline suggestions are rejected intact instead of silently losing the thought', () => {
  assert.equal(judgeLine('先比较影响面。\n再决定选哪个。').text, '')
})
