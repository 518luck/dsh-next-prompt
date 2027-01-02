import test from 'node:test'
import assert from 'node:assert/strict'
import { stringify } from 'yaml'
import { DEFAULT_PROMPT, buildSystem, judgeLine, judgePrediction } from '../src/prompt.ts'
import { learningTotals, emptyLearning } from '../src/learningState.ts'

test('the built-in prompt accepts a single sample and never adds empty dimensions or overrides', () => {
  assert.equal(buildSystem(), DEFAULT_PROMPT)
  assert.equal(buildSystem('  ', learningTotals(emptyLearning(true))), DEFAULT_PROMPT)
  assert.match(buildSystem(), /previous.*最后一条 HUMAN.*reply.*之前.*AI/)
  assert.match(buildSystem(), /next.*用户.*预测.*一句/)
  assert.match(buildSystem(), /只输出.*YAML/)
  assert.doesNotMatch(buildSystem(), /JSON|candidates|selected/)
  const stats = learningTotals({ ...emptyLearning(true), style: { instruction: 1 } })
  const suffix = buildSystem('', stats).slice(DEFAULT_PROMPT.length)
  assert.match(suffix, /表达方式（共 1 条）.*指令 1（100%）.*提问 0（0%）/)
  assert.match(suffix, /以当前对话为准/)
  assert.doesNotMatch(suffix, /消息意图|[a-zA-Z]|[{}]/)
  assert.equal(buildSystem('  完全自定义  ', stats), '完全自定义')
})

test('the default next instruction predicts the most likely message and permits silence', () => {
  assert.equal(DEFAULT_PROMPT.split('\n').find(line => line.startsWith('next ')),
    'next 根据最新对话内容和用户的表达习惯，预测用户最可能发送的下一句话。text 必须按当前对话重新生成；示例只示意格式，不要照抄示例句。无合理续写时 text 写 ""。')
  assert.match(DEFAULT_PROMPT, /示例（只示意标注口径，不是固定回答）/)
  const response = { next: { scene: 'unclear', shape: 'instruction', intent: 'verify', text: '再帮我核对一下页面状态。' } }
  assert.equal(judgePrediction(stringify(response)).verdict.text, response.next.text)
})

test('natural goals, concerns and clarification requests are preserved', () => {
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

test('brief replies, first-person actions and assistant wording pass through', () => {
  for (const text of ['好的，谢谢。', '明白了', '好的我知道了', '我去试试', '我去填一下', '我再想想', '作为一个AI，我建议重启']) {
    assert.equal(judgeLine(text).text, text)
  }
})


test('only a quote pair wrapping the whole suggestion is removed', () => {
  for (const text of [
    '把标题改成“重新试试”',
    '「重新试试」这个标题能再短一点吗？',
    '“A” 和 “B”',
    '"A" instead of "B"',
    'Please run git log --format="%s"',
  ]) assert.equal(judgeLine(text).text, text)
  assert.equal(judgeLine('“把标题改成“重新试试””').text, '把标题改成“重新试试”')
  assert.equal(judgeLine('NEXT: 「把标题改成“重新试试”」').text, '把标题改成“重新试试”')
  assert.equal(judgeLine('"下一步呢？"').text, '下一步呢？')
})

test('all scene and expression combinations may carry a suggestion', () => {
  for (const scene of ['options', 'awaiting_action', 'action_completed', 'delivered', 'unclear']) {
    for (const shape of ['question', 'instruction', 'result', 'choice', 'unknown']) {
      const text = '我已经重启了，还是不行。'
      const next = { scene, text, shape, intent: 'debug' }
      for (const response of [next, { next }]) {
        const result = judgePrediction(stringify(response))
        assert.equal(result.scene, scene)
        assert.deepEqual(result.verdict, { text, shape, intent: 'debug', reason: '' })
        assert.equal(result.previous, undefined)
      }
    }
  }
})


test('previous is about the last HUMAN and its preceding AI, never a checkpoint or the final AI', () => {
  const previous = { shape: 'question', intent: 'correct', reply: 'implementation' }
  const next = { scene: 'delivered', shape: 'instruction', intent: 'verify', text: '核对一下变更范围。' }
  const raw = stringify({ previous, next })
  const background = { role: 'user', checkpoint: true, text: '用户先前要求只分析。' }
  const changed = { role: 'assistant', text: '已经改好了。' }
  const correction = { role: 'user', text: '我不是说了只分析吗？' }
  const answer = { role: 'assistant', text: '抱歉，我理解错了。' }
  const decision = judgePrediction(raw, [background, changed, correction, answer])
  assert.deepEqual(decision.previous, previous)
  assert.equal(decision.scene, next.scene)
  assert.equal(decision.verdict.text, next.text)
  assert.equal(decision.verdict.intent, next.intent)
  assert.equal(decision.verdict.shape, next.shape)
  assert.deepEqual(judgePrediction(raw, [background, correction, answer]).previous, { shape: 'question', intent: 'correct' })
  assert.equal(judgePrediction(raw, [background, answer]).previous, undefined)
  assert.equal(judgePrediction(raw, []).previous, undefined)
})

test('unknown previous labels never borrow from next, and silent predictions can still label real history', () => {
  const next = { scene: 'delivered', shape: 'question', intent: 'verify', text: '结果呢？' }
  for (const [previous, expected] of [
    [{ shape: 'invalid', intent: 'modify', reply: 'unlisted' }, { intent: 'modify' }],
    [{ shape: 'choice', intent: 4 }, { shape: 'choice' }],
    [{ shape: 'invalid', intent: 'unknown' }, undefined],
    [null, undefined], [[], undefined], ['invalid', undefined],
  ]) {
    const result = judgePrediction(stringify({ previous, next }))
    assert.deepEqual(result.previous, expected)
    assert.equal(result.verdict.text, next.text)
  }
  const previous = { shape: 'instruction', intent: 'modify' }
  const silent = judgePrediction(stringify({ previous, next: { scene: 'unclear', text: '' } }))
  assert.deepEqual(silent.previous, previous)
  assert.equal(silent.verdict.empty, true)
  assert.equal(judgePrediction(stringify({ previous, ...next })).previous, undefined)
})

test('one YAML message can omit either label without affecting the other', () => {
  for (const [fields, shape, intent] of [
    [{ shape: 'invalid', intent: 'verify' }, 'unknown', 'verify'],
    [{ shape: 'question', intent: 4 }, 'question', 'unknown'],
    [{}, 'unknown', 'unknown'],
  ]) {
    const text = '帮我确认一下'
    const next = { ...fields, text }
    for (const response of [next, { next }]) {
      const result = judgePrediction(stringify(response))
      assert.equal(result.scene, 'unknown')
      assert.deepEqual(result.verdict, { text, shape, intent, reason: '' })
    }
  }
})

test('plain text, JSON and multiple suggestions are never used as predictions', () => {
  for (const raw of [
    '继续', '{"text":"继续"}', '{"scene":"unclear","candidates":[]}',
    '{"scene":"options","candidates":[{"text":"A"},{"text":"B"}],"selected":1}',
    'NEXT: {"text":"继续"}', 'text: [A, B]', 'candidates:\n  - text: A\n  - text: B',
    'text: A\n---\ntext: B', 'text: A\ntext: B', '- text: A\n- text: B',
  ]) {
    const { verdict } = judgePrediction(raw)
    assert.equal(verdict.text, '', raw)
    assert.ok(verdict.reason, raw)
    assert.notEqual(verdict.empty, true)
  }
})

test('empty YAML text is explicit silence, while missing or invalid text needs repair', () => {
  assert.equal(judgePrediction('scene: unclear\ntext: ""').verdict.empty, true)
  assert.equal(judgePrediction('text: ""').verdict.empty, true)
  for (const raw of ['   ', '[]', 'text: "帮我看看？', 'shape: question', 'text: ' + '好'.repeat(201)]) {
    const decision = judgePrediction(raw)
    assert.equal(decision.verdict.text, '')
    assert.ok(decision.verdict.reason)
    assert.notEqual(decision.verdict.empty, true)
  }
})

test('code and JSON inside the actual suggestion remain intact', () => {
  for (const text of ['把 {id} 改成 {name}', '试试 {"timeout":30} 这个配置。']) {
    assert.equal(judgePrediction(stringify({ text })).verdict.text, text)
  }
})

test('ties, zero counts and small samples are passed without a preferred class or untrusted labels', () => {
  const intent = { verify: 2, debug: 2, other: 1, arbitrary: 1000 }
  const stats = learningTotals({ ...emptyLearning(true), intent })
  const suffix = buildSystem('', stats).slice(DEFAULT_PROMPT.length)
  assert.match(suffix, /消息意图（共 5 条）.*排查 2（40%）.*验证 2（40%）.*其他 1（20%）/)
  assert.doesNotMatch(suffix, /表达方式（共|arbitrary|1000|[{}]|用户通常喜欢/)
  const both = learningTotals({ ...emptyLearning(true), intent, style: { question: 1, result: 2 } })
  const extra = buildSystem('', both).slice(DEFAULT_PROMPT.length)
  assert.match(extra, /表达方式（共 3 条）.*提问 1（33.3%）.*结果反馈 2（66.7%）/)
  assert.match(extra, /消息意图（共 5 条）/)
  assert.equal((extra.match(/\d+（[\d.]+%）/g) ?? []).length, 18)
  assert.equal(buildSystem('自定义', both), '自定义')
})

test('multiline suggestions are rejected intact instead of silently losing the thought', () => {
  assert.equal(judgeLine('先比较影响面。\n再决定选哪个。').text, '')
})

test('observations and measurements are left to the model, even under different labels', () => {
  for (const text of [
    '实际耗时300ms。', '成功了', '我刚重启了，还是闪退。', '我已经执行 pnpm test，全部通过。',
    '耗时 1,200ms，请分析瓶颈。', 'I tested it again. It took 300 ms.',
  ]) {
    for (const shape of ['instruction', 'question', 'result', 'choice', 'unknown']) {
      const result = judgePrediction(stringify({ scene: 'unclear', shape, text }))
      assert.equal(result.verdict.text, text)
    }
  }
})

test('targets, exploratory questions and quotes of a known metric remain legal', () => {
  for (const text of [
    '请求耗时 615ms，其他阶段呢？',
    '如果重启了还是打不开，怎么排查？',
    '能把这 2 秒压到 300ms 吗？',
    '目标是加载耗时 300 毫秒',
    '这次只用了 300 毫秒吗？',
    '测试过期的令牌能不能正常失效。',
    '检查过滤逻辑。',
    '延迟 300ms 再试。',
    '延迟 300ms，再重试。',
    '延迟 1,200ms，然后再请求。',
    '测试过的系统列一下。',
    '检查过的文件列一下。',
    '测试过哪些版本，列一下。',
    '检查了哪些文件，发我看看。',
    '我测完再告诉你，先给我复现步骤。',
    '如果我按你说的重启了，还是闪退，怎么办？',
    '测试完，告诉我结果。',
    '能把打开列表的时间压到 1,200ms 吗？',
    'If I tried it again, would it take 300ms?',
    '请测一下列表加载耗时。',
  ]) {
    assert.equal(judgePrediction(stringify({ scene: 'delivered', text })).verdict.text, text)
  }
})
