/** Local-only event schema shared by the client and the host. */
export interface PredictionUsage {
  /** Total across every prompt, including checkpoints and rejected attempts. */
  readonly inputTokens: number
  readonly summaryTokens: number
  readonly correctionTokens: number
  readonly outputTokens: number
  readonly summaryCalls: number
  readonly predictionCalls: number
  readonly elapsedMs: number
  readonly estimated: boolean
  readonly cached?: boolean
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
}

export interface MetricInput {
  readonly kind: 'attempt' | 'shown' | 'accepted' | 'dismissed' | 'submitted'
  /** A fresh id per display, shared by its decision and eventual submission. */
  readonly id?: string
  readonly attemptId?: string
  /** A reused suggestion can come from a different, already recorded attempt. */
  readonly sourceRecordId?: string
  readonly mode?: 'auto' | 'manual'
  readonly outcome?: 'ready' | 'silent' | 'failed' | 'cancelled' | 'typing'
  readonly delayMs?: number
  readonly usage?: PredictionUsage
  readonly retained?: number
  readonly key?: string
  readonly length?: number
  readonly scene?: string
  readonly shape?: string
}

const kinds = new Set(['attempt', 'shown', 'accepted', 'dismissed', 'submitted'])
const count = (n: unknown): number | undefined =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
export const metricId = (s: unknown): string | undefined =>
  typeof s === 'string' && /^[a-z0-9-]{1,64}$/i.test(s) ? s : undefined
const label = (s: unknown, allowed: readonly string[]): string | undefined =>
  typeof s === 'string' && allowed.includes(s) ? s : undefined
const shape = (s: unknown): string | undefined => label(s, ['instruction', 'question', 'choice', 'result'])

/** Serialize aggregate metrics only, even if an older client includes raw excerpts. */
export function metricLine(event: MetricInput): string | undefined {
  if (!event || !kinds.has(event.kind)) return undefined
  const u = event.kind === 'attempt' ? event.usage : undefined
  const record = {
    ts: Date.now(), v: 3, kind: event.kind,
    id: metricId(event.id), attemptId: metricId(event.attemptId),
    sourceRecordId: event.kind === 'shown' ? metricId(event.sourceRecordId) : undefined,
    mode: label(event.mode, ['auto', 'manual']),
    outcome: label(event.outcome, ['ready', 'silent', 'failed', 'cancelled', 'typing']),
    key: label(event.key, ['Tab', 'ArrowRight']),
    scene: label(event.scene, ['options', 'awaiting_action', 'action_completed', 'delivered', 'unclear']),
    shape: shape(event.shape), length: count(event.length),
    retained: count(event.retained), delayMs: count(event.delayMs),
    usage: u && typeof u === 'object' ? {
      inputTokens: count(u.inputTokens), summaryTokens: count(u.summaryTokens),
      correctionTokens: count(u.correctionTokens), outputTokens: count(u.outputTokens),
      predictionCalls: count(u.predictionCalls), summaryCalls: count(u.summaryCalls),
      cacheReadTokens: count(u.cacheReadTokens), cacheWriteTokens: count(u.cacheWriteTokens),
      elapsedMs: count(u.elapsedMs), estimated: u.estimated === true, cached: u.cached === true,
    } : undefined,
  }
  return JSON.stringify(record) + '\n'
}
