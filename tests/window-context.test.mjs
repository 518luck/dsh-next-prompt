import assert from 'node:assert/strict'
import test from 'node:test'
import { ContextSummaries, conservativeRequestMeter, prepareWindowContext, requestMeter } from '../src/windowContext.ts'
import { buildMessage, buildTranscript } from '../src/prompt.ts'

// Deterministic request prices make capacity behavior observable without
// claiming these test units are an exact tokenizer for any provider.
const measure = (system, message) => system.length + message.length
const user = text => ({ role: 'user', text })
const assistant = text => ({ role: 'assistant', text })
function environment(patch = {}) {
  const calls = []
  const trace = []
  const options = {
    system: 'Prediction instructions', outputTokens: 1024,
    contextWindow: 8000, measure, signal: new AbortController().signal,
    cache: new ContextSummaries(), routeKey: 'session/p/m',
    trace: value => trace.push(value),
    summarize: async (system, message, outputTokens) => {
      calls.push({ system, message, outputTokens })
      return '既定目标：保留现有交互，只改预测质量，先看样例验收。'
    },
    ...patch,
  }
  return { options, calls, trace }
}
const longHistory = () => [
  user('最初约定：保留现有交互，只改预测质量，先看样例验收。'),
  assistant('已有完整分析。'.repeat(5000)),
  user('继续。'), assistant('近期完整回答，需要回看之前的约定。'),
]

test('a large real window keeps the complete history, including early intent beyond former caps', async () => {
  const history = [...longHistory(), ...Array.from({ length: 80 }, (_, i) => [user(`问 ${i}`), assistant(`答 ${i}`)]).flat()]
  const env = environment({ contextWindow: 128000 })
  const result = await prepareWindowContext(history, env.options)
  assert.equal(result.entries, history)
  assert.equal(result.message, buildMessage(history))
  assert.equal(result.compacted, false)
  assert.equal(env.calls.length, 0)
  assert.ok(result.inputTokens + env.options.outputTokens < env.options.contextWindow)
})

test('an unknown window preserves all input without inventing a fallback ceiling', async () => {
  const env = environment({ contextWindow: undefined })
  const history = longHistory()
  const result = await prepareWindowContext(history, env.options)
  assert.equal(result.entries, history)
  assert.equal(env.calls.length, 0)
})

test('true overflow consumes every earlier character and keeps recent messages intact', async () => {
  const env = environment()
  const history = longHistory()
  const before = structuredClone(history)
  const result = await prepareWindowContext(history, env.options)
  assert.equal(result.compacted, true)
  assert.ok(env.calls.length > 1, 'oversized messages are processed in multiple chunks')
  const fragments = env.calls.map(call => call.message.split('Next chronological transcript fragment:\n')[1]).join('')
  assert.equal(fragments, buildTranscript(history.slice(0, 2)), 'no middle section can silently disappear')
  for (const call of env.calls) assert.ok(measure(call.system, call.message) + call.outputTokens <= env.options.contextWindow)
  assert.equal(result.entries[0].checkpoint, true)
  assert.match(result.entries[0].text, /保留现有交互/)
  assert.deepEqual(result.entries.slice(-2), history.slice(-2))
  assert.deepEqual(history, before, 'prediction compaction must never change the real session history')
  assert.ok(result.inputTokens + env.options.outputTokens <= env.options.contextWindow)
})

test('request budget includes the actual system prompt, correction, framing and output reservation', async () => {
  const history = [user('要求'), assistant('回答'.repeat(2000)), user('继续'), assistant('完整尾部')]
  const short = environment({ contextWindow: 10000 })
  assert.equal((await prepareWindowContext(history, short.options)).compacted, false)
  const long = environment({ contextWindow: 10000, system: '完整自定义提示词。'.repeat(650), correction: '请修正格式。'.repeat(30) })
  const result = await prepareWindowContext(history, long.options)
  assert.equal(result.compacted, true)
  assert.equal(result.message, buildMessage(result.entries, long.options.correction))
  assert.equal(result.inputTokens, measure(long.options.system, buildMessage(result.entries, long.options.correction)))
  assert.ok(result.inputTokens + long.options.outputTokens <= long.options.contextWindow)
})

test('a latest exchange that cannot fit is refused rather than clipped', async () => {
  const env = environment()
  const history = [user('早先约定'), assistant('已对齐'), user('最新完整要求'.repeat(3000)), assistant('回答')]
  await assert.rejects(prepareWindowContext(history, env.options), /latest complete exchange/)
  assert.equal(env.calls.length, 0)
})

test('empty or failed compaction cannot produce a truncated prediction input', async () => {
  for (const summarize of [async () => '', async () => { throw new Error('provider refused summary') }]) {
    const env = environment({ summarize })
    await assert.rejects(prepareWindowContext(longHistory(), env.options), /empty|refused/)
  }
})

test('completed checkpoints are reused and edited earlier intent invalidates them', async () => {
  const env = environment()
  const history = longHistory()
  const first = await prepareWindowContext(history, env.options)
  const calls = env.calls.length
  assert.deepEqual(await prepareWindowContext(history, env.options), first)
  assert.equal(env.calls.length, calls)
  history[0] = user('更正约定：可以调整交互，先看效果。')
  await prepareWindowContext(history, env.options)
  assert.ok(env.calls.length > calls)
  assert.ok(env.calls.slice(calls).some(call => call.message.includes('更正约定')))
})

test('cancellation stops remaining compaction chunks and cannot publish a checkpoint', async () => {
  const controller = new AbortController()
  let calls = 0
  const env = environment({ signal: controller.signal, summarize: async () => { calls++; controller.abort(); return '旧摘要' } })
  await assert.rejects(prepareWindowContext(longHistory(), env.options), /cancelled/)
  assert.equal(calls, 1)
})

test('Harness request meter prices both actual messages and safely falls back on unavailable meters', () => {
  const seen = []
  const meter = requestMeter({ estimateMessage(message) { seen.push(message); return message.content[0].text.length + 8 } })
  assert.equal(meter('system', 'request'), 29)
  assert.equal(meter('system', 'next'), 26)
  assert.equal(meter('summary', 'next'), 27)
  assert.deepEqual(seen.map(message => message.role), ['system', 'user', 'user', 'system', 'user'])
  assert.ok(Number.isFinite(requestMeter({ estimateMessage() { throw new Error('unavailable') } })('指令', '对话')))
})

test('both fallback prices preserve UTF-8 accounting without copying the encoded transcript', () => {
  const estimate = requestMeter()
  const conservative = conservativeRequestMeter(estimate)
  for (const text of ['中文😀', 'a'.repeat(90_000), 'unpaired\ud800']) {
    const bytes = new TextEncoder().encode('系统' + text).length
    assert.equal(estimate('系统', text), Math.ceil(bytes / 3) + 16)
    assert.equal(conservative('系统', text), bytes + 16)
  }
})

test('long compaction probes stay local and still find maximal chunks as text density changes', async () => {
  const history = [user('a'.repeat(120_000) + '中文'.repeat(60_000) + '😀'.repeat(20_000)), assistant('ok'),
    user('继续'), assistant('完成')]
  const source = buildTranscript(history.slice(0, 2))
  const estimate = requestMeter()
  let probeChars = 0
  const env = environment({ contextWindow: 4096, measure(system, message) {
    if (system !== 'Prediction instructions') probeChars += message.length
    return estimate(system, message)
  } })
  const result = await prepareWindowContext(history, env.options)
  assert.equal(result.message, buildMessage(result.entries))
  const fragments = env.calls.map(call => call.message.split('Next chronological transcript fragment:\n')[1])
  assert.equal(fragments.join(''), source)
  for (const [i, call] of env.calls.entries()) {
    const fits = message => estimate(call.system, message) + call.outputTokens <= env.options.contextWindow
    assert.ok(fits(call.message))
    assert.ok(!/[\uD800-\uDBFF]$/u.test(fragments[i]))
    const next = fragments[i + 1]
    if (next) assert.ok(!fits(call.message + String.fromCodePoint(next.codePointAt(0))))
  }
  assert.ok(probeChars < source.length * 10, `characters priced in summary probes: ${probeChars}`)
})

const rounds = count => Array.from({ length: count }, (_, i) => [
  user(`第${i}轮：保留约束`), assistant(`第${i}轮：${'答'.repeat(600)}`),
]).flat()

test('appends reuse a verified checkpoint, and merge only newly displaced history as the tail fills', async () => {
  const env = environment()
  const history = rounds(50)
  const first = await prepareWindowContext(history, env.options)
  const calls = env.calls.length
  assert.ok(calls > 2)
  const correction = await prepareWindowContext(history, { ...env.options, correction: '返回合规格式' })
  assert.deepEqual(correction.entries, first.entries)
  assert.ok(correction.inputTokens > first.inputTokens)
  const append = await prepareWindowContext(rounds(51), env.options)
  assert.equal(env.calls.length, calls)
  assert.deepEqual(append.entries.slice(-2), rounds(51).slice(-2))
  const next = rounds(55)
  const merged = await prepareWindowContext(next, env.options)
  assert.equal(env.calls.length, calls + 1)
  const fragment = env.calls.at(-1).message.split('Next chronological transcript fragment:\n')[1]
  const older = history.slice(0, history.length - (first.entries.length - 1))
  const displaced = next.slice(0, next.length - (merged.entries.length - 1))
  assert.equal(buildTranscript(older) + fragment, buildTranscript(displaced))
  assert.ok(env.calls.at(-1).message.includes(first.entries[0].text))
  assert.ok(merged.inputTokens + env.options.outputTokens <= env.options.contextWindow)
})

test('late same-length edits restart from the last valid chunk and never inherit a different route', async () => {
  const env = environment()
  const history = rounds(50)
  await prepareWindowContext(history, env.options)
  const initial = env.calls.length
  // In-place mutation must not change the saved input.
  history[68].text = '第34轮：取消约束'
  await prepareWindowContext(history, env.options)
  const retries = env.calls.slice(initial)
  assert.ok(retries.length > 0 && retries.length < initial)
  assert.ok(retries.some(call => call.message.includes('第34轮：取消约束')))
  assert.ok(!retries.some(call => call.message.includes('第0轮')))
  const beforeSwitch = env.calls.length
  await prepareWindowContext(history, { ...env.options, routeKey: 'other/p/m' })
  assert.ok(env.calls.slice(beforeSwitch).some(call => call.message.includes('第0轮')))
  env.options.cache.clear()
  const beforeClear = env.calls.length
  await prepareWindowContext(history, env.options)
  assert.ok(env.calls.slice(beforeClear).some(call => call.message.includes('第0轮')))
})

test('many short turns retain the same maximal recent suffix with logarithmic whole-tail probes', async () => {
  const history = Array.from({ length: 2000 }, (_, i) => [
    user(`问 ${i}`), assistant('a'.repeat(95)),
  ]).flat()
  let probes = 0
  const env = environment({ contextWindow: 128000, measure(system, message) {
    if (system === 'Prediction instructions') probes++
    return measure(system, message)
  } })
  const result = await prepareWindowContext(history, env.options)
  assert.ok(result.compacted)
  assert.ok(probes < 32, `whole-tail probes: ${probes}`)
  const tail = result.entries.slice(1)
  assert.equal(tail[0].role, 'user')
  assert.deepEqual(tail, history.slice(-tail.length))
  const empty = { role: 'user', checkpoint: true, text: '' }
  const reservation = env.calls[0].outputTokens + env.options.outputTokens
  const price = entries => measure(env.options.system, buildMessage([empty, ...entries])) + reservation
  assert.ok(price(tail) <= env.options.contextWindow)
  assert.ok(price(history.slice(-tail.length - 2)) > env.options.contextWindow)
})

test('a cancelled chain resumes only verified earlier fragments', async () => {
  const env = environment()
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(prepareWindowContext(rounds(50), { ...env.options, signal: controller.signal,
    summarize: async () => {
      if (++calls === 2) controller.abort()
      return calls === 1 ? '第一段已验证' : '取消后内容'
    },
  }), /cancelled/)
  const result = await prepareWindowContext(rounds(50), env.options)
  assert.match(env.calls[0].message, /第一段已验证/)
  assert.doesNotMatch(env.calls[0].message, /取消后内容|第0轮/)
  assert.deepEqual(result.entries.slice(-2), rounds(50).slice(-2))
})
