/** The only data exchanged for learning: fixed labels, aggregate counts and opt-in. */
import { LEARNABLE_INTENTS, SHAPES, isKnownIntent, type KnownIntent } from './prompt.ts'
import { REPLY_KINDS, type ReplyKind } from './client/learning.ts'

export type Style = typeof SHAPES[number]
type Counts<T extends string> = Partial<Record<T, number>>

export interface LearningState {
  readonly enabled: boolean
  readonly style: Counts<Style>
  readonly intent: Counts<KnownIntent>
  readonly byIntent: Partial<Record<KnownIntent, Counts<Style>>>
  readonly byReply: Partial<Record<ReplyKind, Counts<KnownIntent>>>
}

export type LearningChange =
  | { kind: 'enable'; enabled: boolean }
  | { kind: 'sample'; shape?: Style; intent?: KnownIntent; reply?: ReplyKind }

export type LearningFrame =
  | { status: 'ready'; state: LearningState }
  | { status: 'loading' | 'unavailable' }

export function emptyLearning(enabled = false): LearningState {
  return { enabled, style: {}, intent: {}, byIntent: {}, byReply: {} }
}

/** Never put a snippet, a session identifier or an unrecognised label on the wire. */
export function sample(shape?: string, intent?: string, reply?: ReplyKind): LearningChange | undefined {
  const style = SHAPES.find(label => label === shape)
  const purpose = isKnownIntent(intent) ? intent : undefined
  if (!style && !purpose) return undefined
  return {
    kind: 'sample',
    ...(style ? { shape: style } : {}),
    ...(purpose ? { intent: purpose } : {}),
    ...(purpose && reply && REPLY_KINDS.includes(reply) ? { reply } : {}),
  }
}

function increment<T extends string>(counts: Counts<T> = {}, key: T): Counts<T> {
  return { ...counts, [key]: (counts[key] ?? 0) + 1 }
}

/** Pure transform run inside one storageDomain table.update, including all subgroups. */
export function applyLearning(current: LearningState, change: LearningChange): LearningState {
  if (change.kind === 'enable') return change.enabled && current.enabled ? current : emptyLearning(change.enabled)
  if (!current.enabled) return current
  const { shape, intent, reply } = change
  return {
    enabled: true,
    style: shape ? increment(current.style, shape) : current.style,
    intent: intent ? increment(current.intent, intent) : current.intent,
    byIntent: intent && shape
      ? { ...current.byIntent, [intent]: increment(current.byIntent[intent], shape) } : current.byIntent,
    byReply: reply && intent
      ? { ...current.byReply, [reply]: increment(current.byReply[reply], intent) } : current.byReply,
  }
}

/** A label can be missing on either axis, so each distribution has its own denominator. */
function distribution<T extends string>(labels: readonly T[], counts: Counts<T> = {}) {
  const total = labels.reduce((sum, key) => sum + (counts[key] ?? 0), 0)
  const entries = labels.map(key => {
    const count = counts[key] ?? 0
    const rounded = total ? Math.round(count * 1000 / total) / 10 : 0
    const percent = count && !rounded ? '<0.1%' : count < total && rounded === 100 ? '>99.9%' : rounded + '%'
    return { key, count, percent }
  })
  return { total, entries }
}

/** Predictions only receive the two overall distributions. */
export function learningTotals(state: LearningState) {
  return { style: distribution(SHAPES, state.style), intent: distribution(LEARNABLE_INTENTS, state.intent) }
}
export type LearningTotals = ReturnType<typeof learningTotals>

/** The settings page also shows the local breakdowns. */
export function summarizeLearning(state: LearningState) {
  return {
    ...learningTotals(state),
    byIntent: LEARNABLE_INTENTS.map(key => ({ key, ...distribution(SHAPES, state.byIntent[key]) })),
    byReply: REPLY_KINDS.map(key => ({ key, ...distribution(LEARNABLE_INTENTS, state.byReply[key]) })),
  }
}
