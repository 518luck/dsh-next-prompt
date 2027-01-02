#!/usr/bin/env node
/**
 * Read the local composer metrics log.
 *
 * The plugin appends one JSON line per event to
 *   ${DSH_HOME:-~/.dsh}/dsh-next-suggestion/metrics.jsonl
 *
 * Version 3 ties each decision to a display and measures subsequent retention.
 * Only --export joins decisions to the separately opted-in prediction records.
 *
 *   node tests/metrics.mjs                 # rates
 *   node tests/metrics.mjs --export out.jsonl
 *
 * Nothing here touches the network.
 */

import { closeSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const FILE = join(DSH_HOME, 'dsh-next-suggestion', 'metrics.jsonl')

let text
try {
  text = readFileSync(FILE, 'utf8')
} catch {
  console.log(`还没有数据：${FILE}`)
  console.log('先在输入框里触发几次预测，接受或拒绝几条再来。')
  process.exit(0)
}

const events = text
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => {
    try {
      return JSON.parse(line)
    } catch {
      return null
    }
  })
  .filter((event) => event !== null && typeof event === 'object')

const decisions = events.filter(e => e.kind === 'accepted' || e.kind === 'dismissed')
const rate = (n, total) => total === 0 ? '—' : (n / total * 100).toFixed(1) + '%'
const ratio = (n, total) => total === 0 ? '—' : Math.round(n / total)
const sum = (rows, fn) => rows.reduce((a, e) => a + (fn(e) ?? 0), 0)
const count = (rows, kind) => rows.filter(e => e.kind === kind).length
// Older web clients may keep sending unlinked decisions to an updated host.
const linked = e => e.v === 3 && (e.kind === 'attempt' ? e.attemptId : e.id)
const old = events.filter(e => !linked(e))
console.log('本机预测统计', FILE)
if (old.length) {
  const n = count(old, 'shown'), accepted = count(old, 'accepted')
  console.log(`历史日志（无展示 ID，可能重复计数）  展示 ${n}  插入 ${accepted}  Esc ${count(old, 'dismissed')}  插入/展示 ${rate(accepted, n)}`)
}

const rows = events.filter(linked)
const index = (kind, field = 'id') => new Map(rows.filter(e => e.kind === kind && e[field]).map(e => [e[field], e]))
const attempts = [...index('attempt', 'attemptId').values()]
const displayIndex = index('shown')
const displays = [...displayIndex.values()]
const accepted = index('accepted'), dismissed = index('dismissed'), submitted = index('submitted')
const inserted = displays.filter(e => accepted.has(e.id))
const observed = inserted.filter(e => submitted.has(e.id))
const kept = observed.filter(e => submitted.get(e.id).retained > 0)
const chars = sum(kept, e => Math.min(e.length, submitted.get(e.id).retained))
const byAttempt = new Map()
for (const e of displays) if (!byAttempt.has(e.attemptId)) byAttempt.set(e.attemptId, e)
const ready = attempts.filter(e => byAttempt.has(e.attemptId))
const delays = ready.map(e => byAttempt.get(e.attemptId).delayMs).filter(Number.isFinite).sort((a,b) => a-b)
const percentile = p => delays[Math.ceil(delays.length * p) - 1] ?? '—'
const usage = attempts.filter(e => e.usage)
const tokens = sum(usage, e => e.usage.inputTokens) + sum(usage, e => e.usage.outputTokens)
if (rows.length) {
  console.log(`可预测机会 ${attempts.length}  展示 ${displays.length}  插入 ${inserted.length}  Esc ${displays.filter(e => dismissed.has(e.id)).length}  展示插入率 ${rate(inserted.length, displays.length)}`)
  console.log(`观察到后续发送 ${observed.length}  保留 ${kept.length}  发送保留率 ${rate(kept.length, observed.length)}  估算保留 ${chars} 字符  每百次机会 ${ratio(chars * 100, attempts.length)} 字符`)
  console.log(`首次展示 P50 ${percentile(.5)} ms  P95 ${percentile(.95)} ms  输入前展示率 ${rate(ready.length, attempts.length)}`)
  console.log(['silent', 'failed', 'typing', 'cancelled'].map((k,i) => ['主动静默','失败','输入打断','其他取消'][i] + ' ' + attempts.filter(e => e.outcome === k).length).join('  '))
  console.log(`收到用量 ${usage.length} 次（含估算 ${usage.filter(e => e.usage.estimated).length}）  缓存命中 ${usage.filter(e => e.usage.cached).length}  输入+输出 ${tokens} tokens  每次保留 ${usage.length ? ratio(tokens, kept.length) : '—'} tokens`)
  for (const [field, title] of [['mode','模式'],['scene','场景'],['shape','类型']]) {
    for (const key of new Set(displays.map(e => e[field]).filter(Boolean))) {
      const group = displays.filter(e => e[field] === key)
      const n = group.filter(e => accepted.has(e.id)).length
      console.log(`${title} ${key}  插入/展示 ${n}/${group.length}  ${rate(n, group.length)}`)
    }
  }
  for (const key of ['Tab','ArrowRight']) {
    const n = inserted.filter(e => accepted.get(e.id).key === key).length
    console.log(`${key}  插入占比 ${rate(n, inserted.length)}  (${n}/${inserted.length})`)
  }
}

// ---- export -------------------------------------------------------------
const exportIndex = process.argv.indexOf('--export')
if (exportIndex !== -1) {
  const target = process.argv[exportIndex + 1]
  if (target === undefined) {
    console.error('用法: node tests/metrics.mjs --export <out.jsonl>')
    process.exit(1)
  }
  const directory = join(DSH_HOME, 'dsh-next-suggestion', 'contexts')
  let files = []
  try {
    files = readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^prediction-\d{13}\.json$/.test(entry.name)).map(entry => entry.name).sort()
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  // Index only the small display events. Output one full example at a time.
  const pairs = new Map()
  const fd = openSync(target, 'wx', 0o600)
  let written = 0
  function write(event, context, chosen, request) {
    const display = displayIndex.get(event.id)
    writeFileSync(fd, JSON.stringify({
      ts: event.ts, context, chosen, system: request?.system,
      decision: event.kind,
      label: event.kind === 'accepted' ? 1 : 0,
      scene: event.scene ?? display?.scene ?? null,
      shape: event.shape ?? display?.shape ?? null,
      model: request?.model ?? event.model ?? null,
    }) + '\n')
    written++
  }
  try {
    for (const event of decisions) {
      if (typeof event.context === 'string' && typeof event.candidate === 'string') {
        write(event, event.context, event.candidate)
        continue
      }
      // Fresh predictions and older displays use their own attempt as the record id.
      const display = displayIndex.get(event.id)
      const id = display?.sourceRecordId ?? display?.attemptId
      if (!id) continue
      if (!pairs.has(id)) pairs.set(id, [])
      pairs.get(id).push(event)
    }
    for (const name of files) {
      if (!pairs.size) break
      let row
      try { row = JSON.parse(readFileSync(join(directory, name), 'utf8')) }
      catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) continue
        throw error
      }
      const context = row?.request?.messages?.[0]?.content?.[0]?.text
      if (typeof context !== 'string' || typeof row.candidate !== 'string') continue
      for (const event of pairs.get(row.attemptId) ?? []) write(event, context, row.candidate, row.request)
      pairs.delete(row.attemptId)
    }
  } finally { closeSync(fd) }
  console.log('')
  console.log(`已导出 ${written} 条到 ${target}`)
}
