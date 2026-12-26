import assert from 'node:assert/strict'
import test from 'node:test'
import { traceRows } from '../src/client/traceRows.ts'

test('timed steps separate check groups and never lose their elapsed time or raw payload', () => {
  const skip = { t: 0, text: 'gate: dialog open' }
  const step = 'attempt 2 budget=1024 with correction'
  const events = [skip, skip, { t: 0, text: step }, { t: 1510, text: step }, skip, { t: 1520, text: 'new host event' }]
  const rows = traceRows(events, true)
  assert.deepEqual(rows.map(row => row.count), [2, 1, 1, 1, 1])
  assert.deepEqual(rows.map(row => row.label), ['跳过预测', '0 ms', '1.5 s', '跳过预测', '1.5 s'])
  assert.match(rows[1].text, /第 2 次尝试（修正格式）/)
  assert.equal(rows[2].raw, step)
  assert.equal(rows.at(-1).text, 'new host event')
  assert.deepEqual(traceRows(events, false).map(row => row.text), events.map(event => event.text))
})

test('partial route logs, different configurations and draft lengths remain distinct', () => {
  const events = [
    'routeInfo: efforts=["low","custom"]',
    'routeInfo: resolving p/a', 'routeInfo: raw={"name":', 'routeInfo: efforts=["low"]',
    'routeInfo: resolving p/b', 'routeInfo: raw={"name":"<Flash>"}', 'routeInfo: efforts=[]',
    'gate: draft not empty (1 chars)', 'gate: draft not empty (2 chars)',
    'gate: requesting (8 turns, 4 assistant, 3 routed, manual)',
  ].map(text => ({ t: 0, text }))
  const rows = traceRows(events, true)
  assert.equal(rows.length, 6)
  assert.match(rows[0].text, /低、custom/)
  assert.match(rows[1].text, /p\/a\n可选推理强度　低/)
  assert.match(rows[2].text, /<Flash>\n模型未声明推理强度/)
  assert.equal(rows[5].label, '手动预测')
  assert.deepEqual(rows.flatMap(row => row.raw.split('\n')), events.map(event => event.text))
})

test('a model call shows its route, effort, context, elapsed time and errors in Chinese', () => {
  const events = [
    'route p/m; Harness derived history (20 complete messages)',
    'model context window=1000000; request token counts are estimated by Harness',
    'efforts declared: low(Low) | high(High) | max(Max) default=low',
    'effort=low; at most one format correction',
    'context ready: checkpoint + recent history; estimated 2345 input + 1024 reserved output tokens',
    'attempt done in 830ms, 100 chars, chunks text-delta=17 finish=stop',
    'invalid prediction format (use one complete thought on a single line)',
    'prediction failed: HTTP 429',
  ].map((text, t) => ({ t, text }))
  const rows = traceRows(events, true)
  assert.deepEqual(rows.map(row => row.raw), events.map(event => event.text))
  assert.match(rows[0].text, /p\/m.*会话历史.*20 条消息/)
  assert.match(rows[1].text, /100 万 Token.*DSH/)
  assert.match(rows[2].text, /低、高、最高/)
  assert.match(rows[3].text, /「低」/)
  assert.match(rows[4].text, /摘要.*2345.*1024/)
  assert.match(rows[5].text, /100 个字符.*830 ms/)
  assert.match(rows[6].text, /格式无效.*一行/)
  assert.match(rows[7].text, /预测失败.*HTTP 429/)
})
