/** Offline measurements only. No profile, model or external storage is opened. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { gzipSync } from 'node:zlib'
import { foldHistory, RING_CAP } from '../src/client/historyRing.ts'
import { RecordStorage } from '../src/recordStorage.ts'
import { ContextSummaries, prepareWindowContext, requestMeter } from '../src/windowContext.ts'

// Report medians, never use a machine-dependent duration as a pass/fail gate.
async function median(label, run) {
  const samples = []
  for (let i = -3; i < 11; i++) {
    const start = performance.now()
    await run(i)
    if (i >= 0) samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  console.log(label, samples[5].toFixed(2), 'ms')
}

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
console.log('客户端脚本', Buffer.byteLength(source), 'B，gzip', gzipSync(source).length, 'B')
const peers = new Set(['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives/client'])
await median('Node 编译并初始化客户端模块（模拟宿主依赖）', i => {
  // Vary the source to prevent reuse of V8's compilation cache between runs.
  const init = new Script(`(window => { ${source}\n}) /* ${i} */`).runInThisContext()
  let entry
  init({ __ModuleLoader__: { load: descriptor => { entry = descriptor } } })
  assert.equal(entry.id, 'dsh-next-suggestion')
  const plugin = entry.factory(id => { assert.ok(peers.has(id), id); return {} })
  assert.equal(typeof plugin.apply, 'function')
})

const messages = Array.from({ length: 10_000 }, (_, seq) => ({ seq, text: 'prompt ' + seq }))
await median('跨会话历史载入 10,000 条短消息', () => {
  const history = []
  foldHistory({ messages, seen: new Set(), history, globalOn: true })
  assert.equal(history.length, RING_CAP)
  assert.equal(history.at(-1), messages.at(-1).text)
})

const turns = [
  { role: 'user', text: '请检查' }, { role: 'assistant', text: '答'.repeat(300_000) },
  { role: 'user', text: '继续' }, { role: 'assistant', text: '已检查' },
]
let probes, chars, calls
await median('30 万汉字，4096 窗口（固定模拟摘要）', async () => {
  probes = chars = calls = 0
  const estimate = requestMeter()
  const result = await prepareWindowContext(turns, {
    routeKey: 'offline', cache: new ContextSummaries(), signal: new AbortController().signal,
    system: '预测', contextWindow: 4096, outputTokens: 1024, trace() {},
    measure(system, text) {
      if (system !== '预测') { probes++; chars += text.length }
      return estimate(system, text)
    },
    async summarize() { calls++; return '保留检查结果。' },
  })
  assert.equal(result.compacted, true)
  assert.ok(result.inputTokens + 1024 <= 4096)
})
console.log('摘要调用', calls, '次，预算估算', probes, '次，累计处理', chars, '字符')

const dir = mkdtempSync(join(tmpdir(), 'next-suggestion-bench-'))
try {
  const text = '测试123\n'.repeat(128)
  await median('连续写入 120 条预测记录并读取占用', async i => {
    const storage = new RecordStorage(join(dir, String(i)))
    for (let n = 0; n < 120; n++) {
      storage.save({ attemptId: String(n), ts: 0, candidate: '好的',
        request: { messages: [{ role: 'user', content: [{ type: 'text', text }] }] } })
    }
    assert.equal((await storage.usage()).contextCount, 100)
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
