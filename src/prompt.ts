/**
 * Prediction prompts, transcript rendering and response parsing.
 * The model classifies the last HUMAN and predicts the next one in a single
 * YAML response. A missing classification never blocks a valid suggestion.
 *
 * @module dsh-next-suggestion/prompt
 */

import { isMap, parseDocument } from 'yaml'
import { REPLY_KINDS, type ReplyKind } from './client/learning.ts'
import { DEFAULT_SETTINGS, hintOverride, type PreferenceHints } from './config.ts'
import type { LearningTotals } from './learningState.ts'

/** Bound a single suggestion in the composer without truncating it. */
export const MAX_TEXT = 200
/** Limit streamed output independently of the displayed text. */
export const MAX_RESPONSE_CHARS = 1400

const SCENES = ['options', 'awaiting_action', 'action_completed', 'delivered', 'unclear'] as const
export type Scene = typeof SCENES[number] | 'unknown'
/** Expression and purpose are independent. Unknown labels never become preferences. */
export const SHAPES = ['instruction', 'question', 'choice', 'result'] as const
export type Shape = typeof SHAPES[number] | 'unknown'
export const LEARNABLE_INTENTS = [
  'explain', 'analyze', 'implement', 'modify', 'optimize', 'debug', 'verify',
  'compare', 'clarify', 'correct', 'continue', 'confirm', 'summarize', 'other',
] as const
export type KnownIntent = typeof LEARNABLE_INTENTS[number]
export type Intent = KnownIntent | 'unknown'

/** Keep the words in the preference hints consistent with the panel. */
export const SHAPE_LABELS: Readonly<Record<Shape, string>> = {
  question: '提问', instruction: '指令', choice: '选择', result: '结果反馈', unknown: '未分类',
}
export const INTENT_LABELS: Readonly<Record<Intent, string>> = {
  explain: '解释', analyze: '分析', implement: '实现', modify: '修改', optimize: '优化', debug: '排查',
  verify: '验证', compare: '比较', clarify: '澄清', correct: '纠正', continue: '继续', confirm: '确认',
  summarize: '总结', other: '其他', unknown: '未分类',
}

export function isKnownIntent(value: unknown): value is KnownIntent {
  return LEARNABLE_INTENTS.some(intent => intent === value)
}

/** One line of quoted history. */
export interface HistoryEntry {
  readonly role: 'user' | 'assistant'
  readonly text: string
  /** A Harness or prediction-only summary, quoted as background rather than a new user request. */
  readonly checkpoint?: boolean
}

/** One displayable line, an explicit empty result or a response format error. */
export interface Verdict {
  readonly text: string
  readonly reason: string
  readonly shape?: Shape
  readonly intent?: Intent
  /** True when the model explicitly leaves the YAML text field empty. */
  readonly empty?: boolean
}

/** Observed input only. Never substitute the proposed message's labels. */
export interface PreviousLabels {
  readonly shape?: Shape
  readonly intent?: Intent
  readonly reply?: ReplyKind
}

export interface PredictionDecision {
  readonly previous?: PreviousLabels
  readonly scene: Scene
  readonly verdict: Verdict
}

/** The trigger changes when a prediction runs, never what the model is asked. */
export const DEFAULT_PROMPT = DEFAULT_SETTINGS.prompt.trim()

const ASK = 'Return one block-style YAML mapping. previous 标注最后一条 HUMAN，next 预测下一句。系统指定平铺格式时按其要求输出。'

export function buildSystem(
  promptOverride?: string,
  stats?: LearningTotals,
  preferenceHints?: PreferenceHints,
): string {
  const override = typeof promptOverride === 'string' ? promptOverride.trim() : ''
  if (override !== '') return override
  if (!stats || (!stats.style.total && !stats.intent.total)) return DEFAULT_PROMPT
  const templates = hintOverride(preferenceHints) ?? DEFAULT_SETTINGS.preferenceHints
  const hints: string[] = []
  const labels = { ...SHAPE_LABELS, ...INTENT_LABELS }
  for (const key of ['shape', 'intent'] as const) {
    const group = key === 'shape' ? stats.style : stats.intent
    if (!group.total) continue
    const values = group.entries.map(item => `${labels[item.key]} ${item.count}（${item.percent}）`)
    hints.push(templates[key].replaceAll('{{total}}', String(group.total))
      .replaceAll(`{{${key}}}`, values.join('、')))
  }
  return `${DEFAULT_PROMPT}\n\n${[templates.intro, ...hints, templates.boundary].join('\n')}`
}

/**
 * Render history as a labelled transcript.
 * @param entries - the conversation tail, oldest first.
 * @returns the transcript block.
 */
export function buildTranscript(entries: readonly HistoryEntry[]): string {
  return entries
    .map((entry) => `${entry.checkpoint ? 'CONTEXT CHECKPOINT' : entry.role === 'user' ? 'HUMAN' : 'AI'}: ${entry.text}`)
    .join('\n\n')
}

/**
 * Render the single request message: transcript, then the question.
 * @param entries - the conversation tail, oldest first.
 * @param correction - what was wrong with the previous answer, if any.
 * @returns the message text.
 */
export function buildMessage(entries: readonly HistoryEntry[], correction?: string): string {
  return `Transcript:\n\n${buildTranscript(entries)}\n\n${ASK}${correction === undefined ? '' : `\n\n${correction}`}`
}

const CLOSING_QUOTES: Readonly<Record<string, string>> = { '“': '”', '「': '」', '"': '"', "'": "'" }

/** Strip one enclosing pair without damaging nested quotes or “A” and “B”. */
function unwrapQuotes(line: string): string {
  const open = line.charAt(0)
  const close = CLOSING_QUOTES[open]
  if (close === undefined || line.length < 2 || !line.endsWith(close)) return line
  const body = line.slice(1, -1)
  let depth = 0
  for (const char of body) {
    if (char === close) {
      if (depth === 0) return line
      depth -= 1
    } else if (char === open) depth += 1
  }
  return depth === 0 ? body.trim() : line
}

/** Remove output wrappers and check only the composer's line format. */
export function judgeLine(text: string): Verdict {
  let line = text.trim()
  if (line.startsWith('```')) line = line.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '').trim()
  line = unwrapQuotes(line)
  if (/\r|\n/.test(line)) return { text: '', reason: 'use one complete thought on a single line' }
  // A model occasionally keeps the transcript's label.
  const unlabelled = line.replace(/^(NEXT|next|HUMAN|human|用户)\s*[:：]\s*/, '')
  if (unlabelled !== line) line = unwrapQuotes(unlabelled)
  if (/^[\s"'“”「」]*$/.test(line)) return { text: '', reason: 'empty' }
  if (line.length > MAX_TEXT) return { text: '', reason: 'runaway length (guard only)' }
  return { text: line, reason: '' }
}

/** A reply refers to the AI before the latest HUMAN, never the final AI turn.
 * A checkpoint alone is not evidence of either turn. */
function previousLabels(value: Record<string, unknown>, entries?: readonly HistoryEntry[]): PreviousLabels | undefined {
  let hasHuman = entries === undefined
  let hasReply = entries === undefined
  if (entries) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]
      if (!entry || entry.checkpoint) continue
      if (entry.role === 'user') hasHuman = true
      else if (hasHuman) { hasReply = true; break }
    }
  }
  if (!hasHuman) return undefined
  const shape = SHAPES.find(name => name === value.shape)
  const intent = isKnownIntent(value.intent) ? value.intent : undefined
  const reply = hasReply && REPLY_KINDS.find(name => name === value.reply)
  if (!shape && !intent && !reply) return undefined
  return { ...(shape && { shape }), ...(intent && { intent }), ...(reply && { reply }) }
}

/** Accept legacy flat YAML as a suggestion only. Never learn from its labels. */
export function judgePrediction(raw: string, entries?: readonly HistoryEntry[]): PredictionDecision {
  const malformed: PredictionDecision = {
    scene: 'unknown',
    verdict: { text: '', reason: 'expected a block-style YAML mapping with a string next.text (legacy: text)' },
  }
  // The old uppercase example header is distinct from the new lowercase key.
  const body = raw.trim().replace(/^```(?:ya?ml)?\s*/i, '').replace(/\s*```$/, '').replace(/^NEXT:\s*\n/, '').trim()
  try {
    const doc = parseDocument(body, { resolveKnownTags: false })
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents) || doc.contents.flow) return malformed
    const root = doc.toJS({ maxAliasCount: 0 }) as Record<string, unknown>
    const nested = doc.contents.has('next')
    const next = doc.contents.get('next')
    if (nested && (!isMap(next) || next.flow)) return malformed
    const data = nested ? root.next as Record<string, unknown> : root
    if (typeof data.text !== 'string') return malformed
    const observed = doc.contents.get('previous')
    const previous = nested && isMap(observed) && !observed.flow
      ? previousLabels(root.previous as Record<string, unknown>, entries) : undefined
    const scene = SCENES.find(name => name === data.scene) ?? 'unknown'
    const labels = { scene, ...(previous && { previous }) } as const
    if (data.text === '') return { ...labels, verdict: { text: '', reason: '', empty: true } }
    const shape = SHAPES.find(name => name === data.shape) ?? 'unknown'
    const intent = isKnownIntent(data.intent) ? data.intent : 'unknown'
    return { ...labels, verdict: { ...judgeLine(data.text), shape, intent } }
  } catch {
    return malformed
  }
}

/** Repair the same format for both built-in and custom prompts. */
export function formatCorrection(raw: string, reason: string): string {
  const previous = raw.trim().replace(/\s+/g, ' ').slice(0, 240)
  return `修正格式（${reason}），保留原意。按系统要求区分 previous 和 next，text 用双引号，单行最多 ${MAX_TEXT} 字符。原输出：${JSON.stringify(previous)}`
}
