/**
 * The history list's append rule: which user nodes become recallable prompts,
 * and how duplicates collapse in each memory mode.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { foldHistory, RING_CAP } from '../src/client/historyRing.ts'
import { promptMessage, rawNodes } from '../src/client/nodes.ts'

const user = (seq, text) => ({ kind: 'user', seq, content: [{ type: 'text', text }] })

test('only the user\'s own turns become history', () => {
  const nodes = [
    user(1, '改一下登录逻辑'),
    { kind: 'assistant', seq: 2, content: [{ type: 'text', text: '好的，我来改。' }] },
    { kind: 'steering', seq: 3, content: [{ type: 'text', text: '顺便看看支付' }] },
    { kind: 'tool', seq: 4, content: [{ type: 'text', text: '工具输出' }] },
  ]
  const prompts = nodes.map(promptMessage).filter((message) => message !== null)
  assert.deepEqual(prompts.map((message) => message.text), ['改一下登录逻辑', '顺便看看支付'])
})

test('older and newer node shapes both yield a recallable prompt', () => {
  // ≤ 0.1.1: content on the node. 2.0.x: blocks under data.content.
  const oldShape = { kind: 'user', seq: 7, content: [{ type: 'text', text: '旧形状' }] }
  const newShape = { kind: 'user', anchorSeq: 9, data: { content: [{ type: 'text', text: '新形状' }] } }
  assert.deepEqual(promptMessage(oldShape), { seq: 7, text: '旧形状' })
  assert.deepEqual(promptMessage(newShape), { seq: 9, text: '新形状' })
})

test('image-only and empty prompts are not recallable', () => {
  assert.equal(promptMessage({ kind: 'user', seq: 1, content: [{ type: 'image', url: 'x' }] }), null)
  assert.equal(promptMessage({ kind: 'user', seq: 2, content: [{ type: 'text', text: '   ' }] }), null)
  assert.equal(promptMessage({ kind: 'user', seq: 3 }), null)
})

test('a prompt is folded once even when its node lands again', () => {
  const seen = new Set()
  const history = []
  const batch = [user(1, '第一句'), user(2, '第二句')]
  assert.equal(foldHistory({ messages: batch.map(promptMessage), seen, history, globalOn: false }), true)
  assert.deepEqual(history, ['第一句', '第二句'])
  // The same nodes re-arriving (a re-render, a window slide) append nothing.
  assert.equal(foldHistory({ messages: batch.map(promptMessage), seen, history, globalOn: false }), false)
  assert.deepEqual(history, ['第一句', '第二句'])
})

test('per-session mode collapses only consecutive duplicates', () => {
  const history = []
  const seen = new Set()
  const messages = [
    { seq: 1, text: '重复' },
    { seq: 2, text: '重复' },
    { seq: 3, text: '别的' },
    { seq: 4, text: '重复' },
  ]
  foldHistory({ messages, seen, history, globalOn: false })
  // '重复' comes back after '别的': a real second use, worth recalling.
  assert.deepEqual(history, ['重复', '别的', '重复'])
})

test('global mode dedups against the whole ring', () => {
  const history = []
  const seen = new Set()
  const messages = [
    { seq: 1, text: '重复' },
    { seq: 2, text: '别的' },
    { seq: 3, text: '重复' },
  ]
  foldHistory({ messages, seen, history, globalOn: true })
  // The ring outlives the session, so one entry per distinct prompt.
  assert.deepEqual(history, ['重复', '别的'])
})

test('bulk global recall indexes existing prompts once and caps after whole-batch deduplication', () => {
  const messages = Array.from({ length: 1000 }, (_, seq) => ({ seq, text: String(seq) }))
  const expected = messages.slice(-RING_CAP).map(message => message.text)
  messages.push({ seq: 1000, text: '0' }, { seq: 1001, text: 'stored' }, { seq: 1002, text: null })
  let reads = 0
  const history = new Proxy(['stored'], { get(target, key) {
    if (/^\d+$/.test(String(key))) reads++
    return target[key]
  } })
  const seen = new Set()
  assert.equal(foldHistory({ messages, history, globalOn: true, seen }), true)
  assert.ok(reads <= 2 * messages.length, `expected linear reads, got ${reads}`)
  assert.deepEqual(history, expected)
  assert.equal(seen.size, messages.length)
})

test('rawNodes reads every snapshot shape the harness has shipped', () => {
  const a = { kind: 'user', seq: 1 }
  const b = { kind: 'user', seq: 2 }
  assert.deepEqual(rawNodes({ nodes: [a, b] }), [a, b])
  assert.deepEqual(rawNodes({ legacy: { nodes: [a, b] } }), [a, b])
  const store = new Map([['k1', a], ['k2', b]])
  assert.deepEqual(rawNodes({ order: ['k1', 'k2'], nodes: store }), [a, b])
  assert.deepEqual(rawNodes(null), [])
  assert.deepEqual(rawNodes({}), [])
})
