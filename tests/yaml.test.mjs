import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, hintOverride, parseSettings, settingsYaml } from '../src/config.ts'
import { CONFIG_SOURCE } from '../src/configSource.ts'
import { compileConfig } from '../src/configSchema.ts'
import { learningTotals, emptyLearning } from '../src/learningState.ts'
import { REPLY_KINDS } from '../src/client/learning.ts'
import { DEFAULT_PROMPT, LEARNABLE_INTENTS, SHAPES, judgePrediction, buildMessage, buildSystem, formatCorrection } from '../src/prompt.ts'

test('the built-in labels match the parser and the example projects only next.text', () => {
  assert.equal(DEFAULT_PROMPT, DEFAULT_SETTINGS.prompt)
  const labels = { shape: SHAPES, intent: LEARNABLE_INTENTS, reply: REPLY_KINDS,
    scene: ['options', 'awaiting_action', 'action_completed', 'delivered', 'unclear'] }
  for (const [key, choices] of Object.entries(labels)) {
    const line = DEFAULT_PROMPT.split('\n').find(line => line.startsWith(key + ': '))
    assert.deepEqual(line.split(/\s+/).slice(1).sort(), [...choices].sort(), key)
  }
  const example = DEFAULT_PROMPT.split('\n\n').at(-1)
  const result = judgePrediction(example)
  assert.equal('candidates' in result, false)
  assert.ok(result.previous?.shape && result.previous.intent && result.previous.reply)
  assert.notEqual(result.scene, 'unknown')
  assert.ok(result.verdict.text.length)
  assert.notEqual(result.verdict.shape, 'unknown')
  assert.notEqual(result.verdict.intent, 'unknown')
  assert.equal(judgePrediction('next:\n  scene: unclear\n  text: ""').verdict.empty, true)
})

test('readable YAML, Markdown wrappers, comments and unknown labels do not change text', () => {
  const yaml = 'intent: verify\nshape: unlisted\ntext: "请查一下 status: 500 和 #42。"'
  for (const raw of [yaml, '```yaml\n' + yaml + '\n```', 'NEXT:\n' + yaml, '---\n# 提示\n' + yaml]) {
    const { verdict } = judgePrediction(raw)
    assert.deepEqual(verdict, { text: '请查一下 status: 500 和 #42。', intent: 'verify', shape: 'unknown', reason: '' })
  }
  assert.equal(judgePrediction('text: 先验证一下').verdict.text, '先验证一下')
  assert.equal(judgePrediction('text: "重试 {id} 接口"').verdict.text, '重试 {id} 接口')
  assert.equal(judgePrediction('text: "true"').verdict.text, 'true')
  assert.equal(judgePrediction('text: ' + '好'.repeat(200)).verdict.text.length, 200)
  assert.match(buildMessage([], formatCorrection('错了', 'malformed')), /one block-style YAML mapping/)
  const repaired = buildMessage([], formatCorrection('next: [', 'malformed'))
  assert.match(repaired, /previous.*next/)
  assert.match(repaired, /malformed/)
})

test('nested output accepts wrappers, but never reads another section as the suggestion', () => {
  const raw = 'previous:\n  intent: modify\n  text: "精简一下。"\nnext:\n  text: "精简完发我看看。"'
  for (const input of [raw, 'NEXT:\n' + raw, '```yaml\n' + raw + '\n```']) {
    const result = judgePrediction(input)
    assert.equal(result.verdict.text, '精简完发我看看。')
    assert.deepEqual(result.previous, { intent: 'modify' })
  }
  assert.equal(judgePrediction('next:\n  text: "true"').verdict.text, 'true')
  assert.equal(judgePrediction('next:\n  text: ' + '好'.repeat(200)).verdict.text.length, 200)
})

test('broken YAML is repairable and never pasted as a prediction', () => {
  for (const raw of ['text: "缺引号', 'text: 42', 'text: ', 'text: [a,b]', 'text: a\ntext: b',
    'scene: delivered', 'text: |\n  第一行\n  第二行', 'text: ' + '好'.repeat(201),
    'text: a\n---\ntext: b', 'scene: &ref delivered\ntext: *ref', 'candidates: []',
    'previous:\n  text: "不是下一句"', 'next: [a, b]', 'next: {text: A}', 'next:\n  text: true',
    'next:\n  text: a\n  text: b', 'next:\n  text: |\n    第一行\n    第二行',
    'next:\n  text: ' + '好'.repeat(201), 'text: fallback\nnext:\n  shape: question']) {
    const { verdict } = judgePrediction(raw)
    assert.ok(verdict.reason, raw)
    assert.notEqual(verdict.empty, true)
    assert.equal(verdict.text, '')
  }
})

test('the read-only preview preserves multi-line prompts, model and exact temperature', () => {
  for (const prompt of [DEFAULT_PROMPT, '统一使用中文。\n示例 #1\ntext: "这里有冒号: 和 # 号"']) {
    const config = { ...DEFAULT_SETTINGS, provider: 'test', model: 'v2.4/model', temperature: 0.67, effort: 'high', prompt }
    const output = settingsYaml({ ...config, apiKey: 'not-for-export', history: ['sensitive'], personalize: true })
    assert.match(output, /prompt: \|-/)
    assert.doesNotMatch(output, /not-for-export|sensitive|personalize/)
    assert.deepEqual(parseSettings(output), config)
  }
})

test('the preview includes saved preference templates without learning data', () => {
  const config = parseSettings('preferenceHints:\n  shape: "样本共{{total}}条，{{shape}}。"', DEFAULT_SETTINGS)
  const { preferenceHints: hints } = config
  assert.equal(hints.intent, DEFAULT_SETTINGS.preferenceHints.intent)
  assert.equal(hintOverride(DEFAULT_SETTINGS.preferenceHints), null)
  assert.deepEqual(hintOverride(hints), hints)
  assert.deepEqual(parseSettings(settingsYaml(config)), config)
  assert.deepEqual(parseSettings('temperature: 0.4', config).preferenceHints, hints)
  const stats = learningTotals({ ...emptyLearning(true), style: { question: 1 } })
  assert.equal(buildSystem('', undefined, hints), DEFAULT_PROMPT)
  assert.equal(buildSystem('', stats, hints),
    [DEFAULT_PROMPT, '', hints.intro, '样本共1条，指令 0（0%）、提问 1（100%）、选择 0（0%）、结果反馈 0（0%）。', hints.boundary].join('\n'))
  assert.equal(buildSystem('只使用自定义内容', stats, hints), '只使用自定义内容')
})

test('invalid preference templates cannot introduce unresolved placeholders', () => {
  for (const line of ['intro: ""', 'shape: 缺少占位符', 'intent: "{{shape}}"', 'boundary: "{{abc}}"',
    'shape: "{{shape}} {{total}} {{intent}}"', 'shape: "{{shape}}"', 'intent: "{{total}}"', 'typo: 其他']) {
    assert.throws(() => parseSettings('preferenceHints:\n  ' + line, DEFAULT_SETTINGS))
  }
  const stats = learningTotals({ ...emptyLearning(true), style: { choice: 1 } })
  assert.equal(buildSystem('', stats, { shape: '错误' }), buildSystem('', stats))
})

test('partial settings preserve the rest, invalid settings fail before applying changes', () => {
  const existing = { ...DEFAULT_SETTINGS, model: 'v1', provider: 'current' }
  assert.deepEqual(parseSettings('temperature: 0', existing), { ...existing, temperature: 0 })
  assert.deepEqual(parseSettings('provider: ""\nmodel: ""', existing), DEFAULT_SETTINGS)
  for (const raw of ['', 'bad: key', 'temperature: 1.1', 'temperature: .nan', 'temperature: "0.5"',
    'model: "v2"', 'provider: ""\nmodel: v2', 'prompt: {}', 'prompt: test\nprompt: other',
    'prompt: [', 'prompt: !invalid test', 'temperature: false', 'metrics: true']) {
    assert.throws(() => parseSettings(raw, existing), undefined, raw)
  }
})

test('the build validates the same file as source consumers and keeps inline comments outside the prompt', () => {
  const source = CONFIG_SOURCE.replaceAll('\r\n', '\n')
  assert.deepEqual(parseSettings(source), DEFAULT_SETTINGS)
  assert.deepEqual(compileConfig(source.replaceAll('\n', '\r\n')), compileConfig(source))
  const custom = compileConfig(source.replace(/^prompt:[\s\S]*$/m, 'prompt: "hello" # note\n'))
  assert.equal(custom.settings.prompt, 'hello')
  assert.equal(custom.preview.parts.at(-1).literal, false)
  assert.equal(custom.preview.suffix, ' # note\n')
  assert.throws(() => compileConfig(source.replace(/^prompt:[\s\S]*$/m, 'prompt: ""')), /不能为空/)
})

test('compiled preview keeps comments and round-trips YAML punctuation, multiline and empty values', () => {
  for (const prompt of ['', '  先保留缩进\n下一行', 'a\r\nb\n', '末尾换行\n\n', 'a\n\n---\n# 备注\n...\n  text: "是"']) {
    const config = {
      ...DEFAULT_SETTINGS, provider: 'null', model: '123: # "模型"', effort: 'true', prompt,
      preferenceHints: { ...DEFAULT_SETTINGS.preferenceHints, intro: '首行\n  # 保留换行与 "引号"' },
    }
    const output = settingsYaml(config)
    assert.match(output, /# provider 和 model/)
    assert.deepEqual(parseSettings(output), config)
  }
})
