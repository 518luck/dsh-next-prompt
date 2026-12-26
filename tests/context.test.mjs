import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPredictionContext, predictionText } from '../src/context.ts'
import { buildTurns, toTurn } from '../src/client/nodes.ts'

const user = (text) => ({ role: 'user', text })
const assistant = (text) => ({ role: 'assistant', text })

test('all messages survive without fixed character, message-count or per-message caps', () => {
  const history = [
    user(`最初约定：保留现有交互。${'背景'.repeat(20000)}中间意图：只改善预测。${'材料'.repeat(20000)}`),
    assistant('这条很长的正式答复也应保持完整。'.repeat(800)),
    ...Array.from({ length: 120 }, (_, index) => [user(`追问 ${index}`), assistant(`答复 ${index}`)]).flat(),
    user('继续按前面已经对齐的目标做。'),
    assistant('最新完整回答。'.repeat(1000)),
  ]
  const before = structuredClone(history)
  const context = buildPredictionContext(history)
  assert.deepEqual(context, history)
  assert.deepEqual(history, before)
  assert.equal(context[0].text, history[0].text)
  assert.equal(context.at(-1).text, history.at(-1).text)
})

test('desktop fallback preserves full early intent, text and route metadata for the host', () => {
  const original = `开头${'背景'.repeat(20000)}必须保留的中间约束：先对齐。${'补充'.repeat(20000)}结尾`
  const nodes = [
    { kind: 'user', content: [{ type: 'text', text: original }] },
    { kind: 'assistant', content: [{ type: 'text', text: '旧回答'.repeat(5000) }], providerMetadata: { provider: 'p', model: 'm' } },
    ...Array.from({ length: 80 }, (_, index) => ({ kind: index % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `消息 ${index}` }] })),
  ]
  const turns = buildTurns(nodes)
  assert.equal(turns.length, nodes.length)
  assert.equal(turns[0].text, original)
  assert.equal(turns[1].text, '旧回答'.repeat(5000))
  assert.equal(turns[1].provider, 'p')
  assert.equal(turns[1].model, 'm')
  assert.deepEqual(buildPredictionContext(turns), turns)
})

test('empty text is excluded without shortening or reordering readable entries', () => {
  const history = [user(''), user('  '), user('完整要求'), assistant('完整回答')]
  assert.deepEqual(buildPredictionContext(history), history.slice(2))
  assert.deepEqual(buildPredictionContext([]), [])
})

test('known image blocks receive an unread-image note without invented content or URLs', () => {
  const text = predictionText([
    { type: 'text', text: '看看这张截图。' },
    { type: 'image', url: 'https://example.invalid/private-image' },
    { kind: 'image', data: 'encoded-image-bytes' },
    { type: 'reasoning', text: '不得作为正文' },
    { kind: 'tool-call', text: '不得作为工具结果' },
    { type: 'unknown', text: '未知附件不能认定为图片' },
  ])
  assert.equal(text, '看看这张截图。\n[附件：2 张图片；图片内容未读取]')
  assert.equal(predictionText([{ type: 'unknown', url: 'image.png' }]), '')
})

test('an image-only user message is retained honestly in the desktop fallback', () => {
  assert.deepEqual(toTurn({ kind: 'user', content: [{ type: 'image' }] }), {
    role: 'user',
    text: '[附件：1 张图片；图片内容未读取]',
  })
})

test('0.4.0 assistant-step Chat nodes project to role-tagged assistant turns', () => {
  const node = {
    kind: 'assistant-step',
    anchorSeq: 3,
    data: {
      status: 'settled',
      blocks: [
        { kind: 'reasoning', text: '不算正文' },
        { kind: 'text', text: '新版回答' },
      ],
      finalNode: { providerMetadata: { provider: 'p', model: 'm' } },
    },
  }
  assert.deepEqual(toTurn(node), { role: 'assistant', text: '新版回答', provider: 'p', model: 'm', replyId: '3' })
  assert.deepEqual(buildTurns([node]), [{ role: 'assistant', text: '新版回答', provider: 'p', model: 'm', replyId: '3' }])
  assert.deepEqual(toTurn({ kind: 'assistant-step', data: { blocks: [{ kind: 'text', text: '无路由元数据' }] } }), {
    role: 'assistant',
    text: '无路由元数据',
  })
})
