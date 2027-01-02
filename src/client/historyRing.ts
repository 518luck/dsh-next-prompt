/**
 * The cross-session history ring: the localStorage-backed prompt list used when
 * "cross-session history memory" is on, plus the folding rule that turns
 * newly-arrived conversation messages into history entries.
 *
 * Pure apart from the storage reads/writes, so the composer keeps only the thin
 * effects that call it.
 *
 * @module dsh-next-suggestion/client/historyRing
 */
import type { PromptMessage } from './nodes.ts'

/** Storage key for the persisted ring. */
export const RING_KEY = 'dsh-next-suggestion.global'
/** Maximum entries kept (oldest dropped). */
export const RING_CAP = 200

/**
 * Read the persisted ring.
 * @returns the stored prompts, oldest first (empty when unreadable).
 */
export function loadRing(): string[] {
  try {
    const raw = localStorage.getItem(RING_KEY)
    if (raw === null) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string').slice(-RING_CAP) : []
  } catch {
    return []
  }
}

/**
 * Persist the ring, capped.
 * @param history - the full ring, oldest first.
 */
export function saveRing(history: readonly string[]): void {
  try {
    localStorage.setItem(RING_KEY, JSON.stringify(history.slice(-RING_CAP)))
  } catch { /* storage unavailable */ }
}

/**
 * Fold newly-arrived user messages into the history list.
 *
 * The history is the session's own message log, so every submit becomes
 * recallable as its node lands. Dedup is consecutive duplicates for the
 * per-session list, and "already anywhere in the ring" when the cross-session
 * ring is on (that list outlives the session, so a prompt may come back).
 *
 * @param params - the message batch, the seen-seq set, the list, and the mode.
 * @returns whether anything was appended.
 */
export function foldHistory(params: {
  readonly messages: readonly PromptMessage[]
  readonly seen: Set<number>
  readonly history: string[]
  readonly globalOn: boolean
}): boolean {
  const { messages, seen, history, globalOn } = params
  // The cap applies after the entire batch. Index bulk loads once instead
  // of searching the growing list again for every prompt. An ordinary send
  // only searches the existing, bounded ring.
  const distinct = globalOn && messages.length > 1 ? new Set(history) : undefined
  let appended = false
  for (const message of messages) {
    if (seen.has(message.seq)) continue
    seen.add(message.seq)
    if (message.text === null) continue
    if (globalOn) {
      if (distinct ? distinct.has(message.text) : history.includes(message.text)) continue
      distinct?.add(message.text)
    } else if (history[history.length - 1] === message.text) continue
    history.push(message.text)
    appended = true
  }
  if (globalOn && history.length > RING_CAP) history.splice(0, history.length - RING_CAP)
  return appended
}
