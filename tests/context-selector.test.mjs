import assert from 'node:assert/strict'
import test from 'node:test'
import { createPredictionContextReader, EMPTY_PREDICTION_CONTEXT } from '../src/client/contextSelector.ts'
import { rawNodes } from '../src/client/nodes.ts'

function conversation(count = 80) {
  let reads = 0
  const nodes = new Map(Array.from({ length: count }, (_, index) => [String(index), {
    kind: index % 2 === 0 ? 'user' : 'assistant',
    content: [{ type: 'text', text: `消息 ${index}` }],
    providerMetadata: { provider: 'test-provider', model: 'test-model' },
  }]))
  const order = [...nodes.keys()]
  const store = { get(key) { reads += 1; return nodes.get(key) } }
  return {
    nodes,
    snapshot: () => ({ order, nodes: store }),
    reads: () => reads,
  }
}

test('200 gated streaming revisions enumerate no history; a manual read uses the latest revision once', () => {
  const source = conversation(4000)
  const reader = createPredictionContextReader()
  for (let frame = 0; frame < 200; frame += 1) {
    source.nodes.get('3999').content[0].text = `流式回复 ${frame}`
    assert.equal(reader.select(source.snapshot(), false), EMPTY_PREDICTION_CONTEXT)
  }
  assert.equal(source.reads(), 0)
  const manual = reader.read()
  assert.equal(source.reads(), 4000)
  assert.equal(manual.turns.at(-1).text, '流式回复 199')
  assert.equal(reader.read(), manual)
  assert.equal(source.reads(), 4000, 'repeat event-time reads reuse the projection')
})

test('repeated selection of an identical idle snapshot does not enumerate nodes again', () => {
  const source = conversation()
  const snapshot = source.snapshot()
  const reader = createPredictionContextReader()
  const selected = reader.select(snapshot, true)
  const initialReads = source.reads()
  for (let index = 0; index < 100; index += 1) assert.equal(reader.select(snapshot, true), selected)
  assert.equal(source.reads(), initialReads)
})

test('new idle snapshots with no meaningful context change preserve both projection and turns identity', () => {
  const source = conversation()
  const reader = createPredictionContextReader()
  const first = reader.select(source.snapshot(), true)
  const unchanged = reader.select(source.snapshot(), true)
  assert.equal(unchanged, first)
  assert.equal(unchanged.turns, first.turns)
  source.nodes.get('0').content[0].text = '前面已对齐的意图修正'
  const edited = reader.select(source.snapshot(), true)
  assert.notEqual(edited, first, 'early intent changes must invalidate prediction input')
  assert.equal(edited.turns[0].text, '前面已对齐的意图修正')
})

test('the first usable block shape is read once without evaluating legacy fallbacks', () => {
  const reader = createPredictionContextReader()
  let reads = 0
  const result = reader.select({ nodes: [{
    kind: 'assistant-step', anchorSeq: 10,
    data: {
      get blocks() { reads++; return [{ kind: 'text', text: ' 回答 ' }] },
      get content() { assert.fail('modern blocks already available') },
      providerMetadata: { provider: 'p', model: 'm' },
    },
    get content() { assert.fail('no legacy fallback needed') },
  }, { kind: 'user', content: [{ type: 'text', text: '  ' }] }] }, true)
  assert.deepEqual(result.turns, [{ role: 'assistant', replyId: '10', text: '回答', provider: 'p', model: 'm' }])
  assert.equal(reads, 1)
})

test('a same-node-count edit on reused node objects produces an updated context', () => {
  const source = conversation()
  const reader = createPredictionContextReader()
  const first = reader.select(source.snapshot(), true)
  source.nodes.get('78').content[0].text = '新要求：只读检查，先不要改代码。'
  const edited = reader.select(source.snapshot(), true)
  assert.notEqual(edited, first)
  assert.notEqual(edited.turns, first.turns)
  assert.equal(edited.turns.length, first.turns.length)
  assert.equal(edited.turns.at(-2).text, '新要求：只读检查，先不要改代码。')
  assert.equal(first.turns.at(-2).text, '消息 78')
})

test('a new reply id invalidates identical projected content', () => {
  const reader = createPredictionContextReader()
  const read = anchorSeq => reader.select({ nodes: [
    { kind: 'assistant-step', anchorSeq, data: { blocks: [{ kind: 'text', text: '已完成' }] } },
  ] }, true)
  const first = read(42)
  assert.equal(read(42), first)
  assert.notEqual(read(43).turns, first.turns)
  assert.equal(first.turns[0].replyId, '42')
})

test('opening a gate reads the settled snapshot and keeps the preceding choice context', () => {
  const source = conversation(4)
  const reader = createPredictionContextReader()
  source.nodes.get('1').content[0].text = '第一种保留交互，第二种更换菜单。'
  source.nodes.get('2').content[0].text = '第一种。'
  reader.select(source.snapshot(), false)
  source.nodes.get('3').content[0].text = '好的，保留当前交互。'
  const settled = source.snapshot()
  reader.select(settled, false)
  assert.equal(source.reads(), 0)
  const context = reader.select(settled, true)
  assert.equal(context.turns[1].text, '第一种保留交互，第二种更换菜单。')
  assert.equal(context.turns.at(-1).text, '好的，保留当前交互。')
})

test('route-shape diagnostics are only built when selected assistant metadata is missing', () => {
  const source = conversation(2)
  const reader = createPredictionContextReader()
  const routed = reader.select(source.snapshot(), true)
  assert.equal(routed.assistantShape, undefined)
  delete source.nodes.get('1').providerMetadata
  const missingRoute = reader.select(source.snapshot(), true)
  assert.match(missingRoute.assistantShape, /providerMetadata=none/)
  assert.equal(reader.read(), missingRoute)
})

test('missing snapshot values and separate sessions cannot leak or churn prior context', () => {
  assert.equal(rawNodes(undefined), rawNodes(undefined))
  assert.equal(rawNodes({ order: ['missing'], nodes: null }), rawNodes(undefined))
  const first = createPredictionContextReader()
  const second = createPredictionContextReader()
  first.select({ nodes: [{ kind: 'user', content: [{ type: 'text', text: '会话一' }] }] }, true)
  assert.equal(second.read(), EMPTY_PREDICTION_CONTEXT)
  assert.equal(second.select(undefined, true), EMPTY_PREDICTION_CONTEXT)
})

test('the projection identifies the latest real user node without adding its sequence to wire turns', () => {
  const reader = createPredictionContextReader()
  const snapshot = seq => ({ nodes: [
    { kind: 'user', seq: 1, content: [{ type: 'text', text: '继续' }] },
    { kind: 'steering', anchorSeq: seq, data: { content: [{ type: 'text', text: '继续' }] } },
    { kind: 'assistant', seq: 9, content: [{ type: 'text', text: '已完成' }] },
  ] })
  const first = reader.select(snapshot(5), true)
  assert.equal(first.userSeq, 5)
  const next = reader.select(snapshot(6), true)
  assert.equal(next.userSeq, 6)
  assert.equal(next.turns, first.turns)
  assert.deepEqual(next.turns.at(-2), { role: 'user', text: '继续' })
  assert.equal(reader.select({ nodes: [] }, true).userSeq, undefined)
})
