#!/usr/bin/env node
/**
 * Read the local composer metrics log.
 *
 * The plugin appends one JSON line per event to
 *   ${DSH_HOME:-~/.dsh}/dsh-next-prompt/metrics.jsonl
 *
 *   shown      a suggestion was painted (lightweight counter, no text)
 *   accepted   → (or Tab) inserted it
 *   dismissed  Esc rejected it
 *
 * Deciding events carry the transcript tail and the candidate, so they can be
 * exported as training pairs:
 *
 *   node tests/metrics.mjs                 # rates
 *   node tests/metrics.mjs --export out.jsonl
 *
 * Nothing here touches the network.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const FILE = join(DSH_HOME, 'dsh-next-prompt', 'metrics.jsonl')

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
  .filter((event) => event !== null)

const byKind = { shown: 0, accepted: 0, dismissed: 0 }
for (const event of events) {
  if (event.kind in byKind) byKind[event.kind] += 1
}

const decisions = events.filter((event) => event.kind === 'accepted' || event.kind === 'dismissed')
const decided = decisions.length
const accepted = byKind.accepted
const rate = (part, whole) => (whole === 0 ? '—' : `${Math.round((part / whole) * 100)}%`)

console.log(`日志: ${FILE}`)
console.log(`事件: ${events.length}    展示 ${byKind.shown}    接受 ${accepted}    拒绝 ${byKind.dismissed}`)
console.log('')
console.log(`采纳率（以决策为分母）: ${rate(accepted, decided)}   ${accepted}/${decided}`)
console.log(`采纳率（以展示为分母）: ${rate(accepted, byKind.shown)}   ${accepted}/${byKind.shown}`)

/** Group decisions by one field and print accept rates. */
function breakdown(label, field) {
  const groups = new Map()
  for (const event of decisions) {
    const key = event[field] ?? '(未标注)'
    const row = groups.get(key) ?? { accepted: 0, dismissed: 0 }
    row[event.kind] += 1
    groups.set(key, row)
  }
  if (groups.size === 0) return
  console.log('')
  console.log(`${label}:`)
  for (const [key, row] of [...groups.entries()].sort((a, b) => (b[1].accepted + b[1].dismissed) - (a[1].accepted + a[1].dismissed))) {
    const total = row.accepted + row.dismissed
    console.log(`  ${String(key).padEnd(28)} ${rate(row.accepted, total).padStart(4)}  (${row.accepted}/${total})`)
  }
}

breakdown('按场景', 'scene')
breakdown('按形状', 'shape')
breakdown('按模型', 'model')
breakdown('按接受键', 'key')

// ---- export -------------------------------------------------------------
const exportIndex = process.argv.indexOf('--export')
if (exportIndex !== -1) {
  const target = process.argv[exportIndex + 1]
  if (target === undefined) {
    console.error('用法: node tests/metrics.mjs --export <out.jsonl>')
    process.exit(1)
  }
  // One line per labelled pair: the transcript tail, the candidate, and the
  // user's own decision. That is directly usable as SFT (accepted) or as a
  // negative example (dismissed).
  const rows = decisions
    .filter((event) => typeof event.context === 'string' && typeof event.candidate === 'string')
    .map((event) => JSON.stringify({
      ts: event.ts,
      context: event.context,
      candidates: event.candidates ?? [],
      chosen: event.candidate,
      decision: event.kind,
      label: event.kind === 'accepted' ? 1 : 0,
      scene: event.scene ?? null,
      shape: event.shape ?? null,
      model: event.model ?? null,
    }))
  writeFileSync(target, `${rows.join('\n')}\n`)
  console.log('')
  console.log(`已导出 ${rows.length} 条到 ${target}`)
}
