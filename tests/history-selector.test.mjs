import assert from 'node:assert/strict'
import test from 'node:test'
import { createHistoryReader } from '../src/client/historySelector.ts'

const prompt = (seq, kind = 'user') => ({ seq, kind, content: [{ type: 'text', text: String(seq) }] })

test('200 streaming frames do not walk existing history; appends read only new keys', () => {
  const read = createHistoryReader()
  const order = Array.from({ length: 4000 }, (_, i) => String(i))
  let reads = 0
  const nodes = { get(key) { reads++; return prompt(+key, +key % 10 ? 'assistant-step' : 'user') } }
  const initial = read({ order, nodes })
  assert.equal(initial.length, 400)
  for (let frame = 0; frame < 200; frame++) assert.equal(read({ order, nodes }), initial)
  assert.equal(reads, order.length)
  const appended = read({ order: [...order, '4000'], nodes })
  assert.deepEqual(appended.at(-1), { seq: 4000, text: '4000' })
  assert.equal(reads, order.length + 1)
  assert.equal(initial.length, 400)
})

test('assistant and tool appends do not copy or compare the existing user projection', () => {
  const read = createHistoryReader()
  const nodes = new Map([['u', prompt(1)], ['a', prompt(2, 'assistant')], ['t', prompt(3, 'tool')], ['v', prompt(4)]])
  const initial = read({ order: ['u'], nodes })
  let reads = 0
  const entry = initial[0]
  Object.defineProperty(initial, 0, { get() { reads++; return entry } })
  assert.equal(read({ order: ['u', 'a', 't'], nodes }), initial)
  assert.equal(reads, 0)
  assert.deepEqual(read({ order: ['u', 'a', 't', 'v'], nodes }), [entry, { seq: 4, text: '4' }])
  assert.equal(initial.length, 1)
})

test('sliding windows, backfill, legacy arrays and incomplete snapshots retain true user inputs', () => {
  const read = createHistoryReader()
  const order = ['a', 'b']
  const nodes = new Map([['a', prompt(2)]])
  assert.equal(read({ order, nodes }).length, 1)
  nodes.set('b', prompt(3, 'steering'))
  const expected = [{ seq: 2, text: '2' }, { seq: 3, text: '3' }]
  assert.deepEqual(read({ order, nodes }), expected)
  nodes.set('old', prompt(1))
  assert.equal(read({ order: ['old', ...order], nodes }).length, 3)
  assert.deepEqual(read({ order: ['b'], nodes }), expected.slice(1))
  const legacy = read({ legacy: { nodes: [prompt(2), prompt(3)] } })
  assert.deepEqual(legacy, expected)
  assert.equal(read({ nodes: [prompt(2), prompt(3), prompt(4, 'assistant')] }), legacy)
})

test('image-only user turns carry their sequence without retaining attachment data', () => {
  const read = createHistoryReader()
  assert.deepEqual(read({ nodes: [{ kind: 'user', anchorSeq: 10,
    data: { content: [{ type: 'image', url: 'not recorded' }] } }] }), [{ seq: 10, text: null }])
})
