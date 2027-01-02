import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RecordStorage } from '../src/recordStorage.ts'

function setup(t, limits) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-records-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'dsh-next-suggestion')
  const contexts = join(dir, 'contexts')
  const records = () => readdirSync(contexts).sort().map(file => JSON.parse(readFileSync(join(contexts, file), 'utf8')))
  return { dir, contexts, records, storage: new RecordStorage(dir, limits) }
}

const record = (attemptId, text = '再验证一下') => ({
  attemptId, ts: 1234, candidate: '测试结果呢？',
  request: {
    provider: 'p', model: 'm', system: '预测下一句', temperature: 0.5, maxTokens: 1024,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  },
})
const bytes = value => Buffer.byteLength(JSON.stringify(value))

test('opening settings creates nothing, then a full private UTF-8 record survives a restart', async t => {
  const { storage, dir, contexts, records } = setup(t)
  const empty = { maxCount: 100, maxBytes: 100 * 1024 ** 2, maxMetricBytes: 40 * 1024 ** 2,
    metricBytes: 0, contextBytes: 0, contextCount: 0 }
  assert.deepEqual(await storage.usage(), empty)
  assert.deepEqual(await storage.clear('contexts'), empty)
  assert.deepEqual(await storage.clear('metrics'), empty)
  assert.equal(existsSync(dir), false)
  const value = record('1', '开始\n' + '「对话」🚀'.repeat(10000) + '\n结束')
  storage.save(value)
  const stats = { ...empty, contextCount: 1, contextBytes: bytes(value) }
  assert.deepEqual(await storage.usage(), stats)
  assert.deepEqual(await new RecordStorage(dir).usage(), stats)
  assert.deepEqual(records(), [value])
  const file = join(contexts, readdirSync(contexts)[0])
  assert.equal(statSync(file).size, stats.contextBytes)
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(contexts).mode & 0o777, 0o700)
  }
})

test('count retention keeps the newest predictions in a burst and after reopening', async t => {
  const { storage, dir, records } = setup(t, { maxCount: 2 })
  for (const id of ['a', 'b', 'c', 'd']) storage.save(record(id))
  assert.equal((await storage.usage()).contextCount, 2)
  assert.deepEqual(records(), [record('c'), record('d')])
  const reopened = new RecordStorage(dir, { maxCount: 2 })
  reopened.save(record('e'))
  await reopened.usage()
  assert.deepEqual(records(), [record('d'), record('e')])
})

test('byte budget uses encoded JSON size, evicts whole files and skips oversized records without wiping history', async t => {
  const maxBytes = 3 * bytes(record('a'))
  const { storage, records } = setup(t, { maxBytes })
  for (const id of ['a', 'b', 'c']) storage.save(record(id))
  assert.equal((await storage.usage()).contextBytes, maxBytes)
  const large = record('d', '文'.repeat(Math.floor(bytes(record('a')) / 2)))
  assert.ok(bytes(large) > maxBytes * 2 / 3 && bytes(large) <= maxBytes)
  storage.save(large)
  storage.save(record('e', '文'.repeat(maxBytes)))
  const stats = await storage.usage()
  assert.equal(stats.contextBytes, bytes(large))
  assert.equal(stats.contextCount, 1)
  assert.deepEqual(records(), [large])
})

test('metric rotation respects each file limit in a single burst, counting both files', async t => {
  const lines = ['甲', '乙', '丙', '丁', '戊'].map(a => JSON.stringify({ a }) + '\n')
  const limit = Buffer.byteLength(lines[0]) * 2
  const { storage, dir } = setup(t, { metricFileBytes: limit })
  for (const line of lines) storage.metric(line)
  const stats = await storage.usage()
  assert.equal(stats.maxMetricBytes, limit * 2)
  assert.equal(stats.metricBytes, limit * 1.5)
  const file = join(dir, 'metrics.jsonl')
  assert.equal(readFileSync(file, 'utf8'), lines[4])
  assert.equal(readFileSync(join(dir, 'metrics.1.jsonl'), 'utf8'), lines[2] + lines[3])
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('clear is ordered with queued saves and metric batches, preserving later writes and the other category', async t => {
  const { storage, dir, records } = setup(t)
  const before = '{"event":1}\n'
  const after = '{"event":2}\n'
  storage.save(record('a'))
  storage.metric(before)
  const cleared = storage.clear('contexts')
  storage.save(record('b'))
  const logged = storage.clear('metrics')
  storage.metric(after)
  const contexts = await cleared
  assert.equal(contexts.contextCount, 0)
  assert.equal(contexts.metricBytes, Buffer.byteLength(before))
  const metrics = await logged
  assert.equal(metrics.contextCount, 1)
  assert.equal(metrics.metricBytes, 0)
  assert.equal((await storage.usage()).metricBytes, Buffer.byteLength(after))
  assert.equal(readFileSync(join(dir, 'metrics.jsonl'), 'utf8'), after)
  assert.deepEqual(records(), [record('b')])
})

test('clear only removes managed files, including both legacy logs, and rejects unknown targets', async t => {
  const { storage, dir, contexts } = setup(t)
  mkdirSync(contexts, { recursive: true })
  const other = [join(dir, 'metrics.2.jsonl'), join(dir, 'preferences.json'), join(contexts, 'prediction-draft.json')]
  for (const file of other) writeFileSync(file, 'keep')
  const logs = [join(dir, 'metrics.1.jsonl'), join(dir, 'metrics.jsonl')]
  for (const file of logs) writeFileSync(file, 'legacy')
  storage.save(record('a'))
  await assert.rejects(storage.clear('all'), /Unknown storage target/)
  assert.equal((await storage.usage()).contextCount, 1)
  assert.equal((await storage.clear('contexts')).metricBytes, 12)
  assert.equal((await storage.clear('metrics')).metricBytes, 0)
  for (const file of logs) assert.equal(existsSync(file), false)
  for (const file of other) assert.equal(readFileSync(file, 'utf8'), 'keep')
})

test('adjacent context saves share one scan, then recheck externally changed files in the next burst', async t => {
  const maxBytes = 3 * bytes(record('1'))
  const { storage, contexts, records } = setup(t, { maxBytes })
  const scan = t.mock.method(storage, 'contextFiles')
  for (const id of ['1', '2', '3', '4']) storage.save(record(id))
  const usage = await storage.usage()
  assert.equal(scan.mock.callCount(), 2) // One per burst, plus the explicit usage read.
  assert.equal(usage.contextBytes, maxBytes)
  assert.deepEqual(records().map(r => r.attemptId), ['2', '3', '4'])
  const latest = record('4', '字'.repeat(50))
  writeFileSync(join(contexts, readdirSync(contexts).sort().at(-1)), JSON.stringify(latest))
  storage.save(record('5'))
  assert.equal((await storage.usage()).contextBytes, bytes(latest) + bytes(record('5')))
  assert.deepEqual(records(), [latest, record('5')])
})

test('record limits include JSON escape bytes and accept the exact UTF-8 byte boundary', async t => {
  const fit = record('a', '🍎\n"'.repeat(100))
  const tooLarge = record('b', '\0'.repeat(180))
  const { storage, records } = setup(t, { maxBytes: bytes(fit) })
  assert.ok(bytes(tooLarge) > bytes(fit))
  storage.save(fit)
  storage.save(tooLarge)
  assert.equal((await storage.usage()).contextBytes, bytes(fit))
  assert.deepEqual(records(), [fit])
})
