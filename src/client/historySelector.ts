/** History follows finalized user/steering events. Prediction reads live edits separately. */
import { nodeSeq, promptMessage, rawNodes, type PromptMessage } from './nodes.ts'

export const EMPTY_HISTORY: readonly PromptMessage[] = Object.freeze([])

interface HistorySnapshot {
  readonly legacy?: { nodes?: unknown }
  readonly order?: readonly string[]
  readonly nodes?: unknown
}

/** Image-only submissions advance the send boundary without entering recall. */
function submission(node: unknown): PromptMessage | null {
  if (!node || typeof node !== 'object' || !('kind' in node) || (node.kind !== 'user' && node.kind !== 'steering')) return null
  return promptMessage(node) ?? { seq: nodeSeq(node), text: null }
}

/**
 * Chat publishes a new snapshot on every streamed token, retaining an immutable
 * key order and live node store. A user message is finalized when its key lands.
 * Reuse the prompt projection across content-only updates and read just the
 * suffix on appends. Replacement, paging and the legacy arrays use a full fold.
 */
export function createHistoryReader() {
  let order: readonly string[] | undefined
  let store: unknown
  let prompts = EMPTY_HISTORY
  return function read(snapshot: HistorySnapshot): readonly PromptMessage[] {
    const keys = snapshot.order
    const nodes = snapshot.nodes as { get?(key: string): unknown } | null | undefined
    let next: PromptMessage[] | undefined
    if (!Array.isArray(snapshot.legacy?.nodes) && Array.isArray(keys) && typeof nodes?.get === 'function') {
      if (nodes === store && keys === order) return prompts
      const offset = nodes === store && order && order.length < keys.length
        && order.every((key, i) => key === keys[i]) ? order.length : 0
      // Most new keys describe assistant or tool activity. Keep the prompt
      // projection untouched until an actual submission arrives.
      if (!offset) next = []
      let complete = true
      for (let i = offset; i < keys.length; i++) {
        const node = nodes.get(keys[i])
        if (node == null) complete = false
        const message = submission(node)
        if (message) (next ??= prompts.slice()).push(message)
      }
      order = complete ? keys : undefined
      store = nodes
      if (!next) return prompts
    } else {
      order = undefined
      store = undefined
      next = []
      for (const node of rawNodes(snapshot)) {
        const message = submission(node)
        if (message) next.push(message)
      }
    }
    if (next.length !== prompts.length || next.some((entry, i) =>
      entry.seq !== prompts[i]?.seq || entry.text !== prompts[i]?.text)) prompts = next
    return prompts
  }
}
