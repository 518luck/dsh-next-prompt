/** Lazy, reference-stable conversation projection for the composer selector. */
import { buildTurns, describeAssistantShape, rawNodes, type Turn } from './nodes.ts'

export interface PredictionContext {
  readonly turns: readonly Turn[]
  readonly assistantShape?: string
}

const EMPTY_TURNS: readonly Turn[] = Object.freeze([])
export const EMPTY_PREDICTION_CONTEXT: PredictionContext = Object.freeze({ turns: EMPTY_TURNS })

/** Compare the complete text projection, including earlier intent and corrections. */
function sameTurns(left: readonly Turn[], right: readonly Turn[]): boolean {
  return left.length === right.length && left.every((turn, index) => {
    const other = right[index]
    return other !== undefined && turn.role === other.role && turn.text === other.text
      && turn.provider === other.provider && turn.model === other.model
  })
}

/**
 * One reader per mounted session. Passive selectors only remember the latest
 * source snapshot and return a shared empty value: no node enumeration, text
 * concatenation or diagnostic scan runs for streamed tokens. The manual action
 * can still read that latest snapshot explicitly while auto-prediction is gated.
 *
 * DSH's external-store selector uses snapshot identity to detect revisions.
 * Cache only an identical snapshot; a new snapshot is inspected even if it
 * reuses node arrays or objects, so same-count edits are not hidden by caching.
 */
export function createPredictionContextReader(): {
  select(snapshot: unknown, active: boolean): PredictionContext
  read(): PredictionContext
} {
  let latestSnapshot: unknown
  let hasSnapshot = false
  let cachedSnapshot: unknown
  let hasCachedSnapshot = false
  let cached = EMPTY_PREDICTION_CONTEXT

  const read = (): PredictionContext => {
    if (!hasSnapshot) return EMPTY_PREDICTION_CONTEXT
    if (hasCachedSnapshot && Object.is(latestSnapshot, cachedSnapshot)) return cached
    const nodes = rawNodes(latestSnapshot)
    const nextTurns = buildTurns(nodes)
    const turns = sameTurns(cached.turns, nextTurns) ? cached.turns : nextTurns
    // This diagnostic is only consumed when assistant route metadata is absent.
    const needsShape = turns.some((turn) => turn.role === 'assistant'
      && (turn.provider === undefined || turn.model === undefined))
    const assistantShape = needsShape ? describeAssistantShape(nodes) : undefined
    if (turns !== cached.turns || assistantShape !== cached.assistantShape) {
      cached = { turns, ...(assistantShape === undefined ? {} : { assistantShape }) }
    }
    cachedSnapshot = latestSnapshot
    hasCachedSnapshot = true
    return cached
  }

  return {
    select(snapshot, active) {
      latestSnapshot = snapshot
      hasSnapshot = true
      return active ? read() : EMPTY_PREDICTION_CONTEXT
    },
    read,
  }
}
