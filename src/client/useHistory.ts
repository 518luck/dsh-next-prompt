/**
 * The composer's prompt history: the append-only list built from the session's
 * own user messages, the cross-session ring when that setting is on, and the
 * per-session resets.
 *
 * The refs themselves stay with the composer (the key handlers read them at
 * event time); this hook owns the effects that fill and reset them.
 *
 * @module dsh-next-prompt/client/useHistory
 */
import { useEffect } from 'react'
import type { PromptMessage } from './nodes.ts'
import type { BrowseState } from './browse.ts'
import { RESET_BROWSE } from './browse.ts'
import { foldHistory, loadRing, saveRing } from './historyRing.ts'
import { getPrefs, subscribePrefs } from './prefs.ts'

/** What the composer hands the hook. */
export interface HistoryInput {
  /** Durable session identity: switching it resets the transient state. */
  readonly sessionId: string
  /** User messages to fold in (the session's own log). */
  readonly messages: readonly PromptMessage[]
  /** The history list (oldest → newest); the composer owns the ref. */
  readonly historyRef: { current: string[] }
  /** User-node seqs already folded (append-once dedup). */
  readonly seenRef: { current: Set<number> }
  /** Browse position, reset on a session switch. */
  readonly browseRef: { current: BrowseState }
}

/**
 * Keep the history list fed and session-scoped.
 * @param input - session identity, the message batch, and the owned refs.
 */
export function useHistory(input: HistoryInput): void {
  const { sessionId, messages, historyRef, seenRef, browseRef } = input

  // Seed the ring once on mount when the option is on.
  useEffect(() => {
    if (getPrefs().globalHistory && historyRef.current.length === 0) {
      historyRef.current = loadRing()
    }
  }, [historyRef])

  // Session switch: with global history the ring persists (only the transient
  // browse state resets); otherwise a fresh per-session history.
  useEffect(() => {
    if (!getPrefs().globalHistory) historyRef.current = []
    seenRef.current = new Set()
    browseRef.current = RESET_BROWSE
  }, [sessionId, historyRef, seenRef, browseRef])

  // The cross-session switch is live, but only its own transitions act: every
  // setPref (an accepted prediction flipping showHint, a temperature change in
  // the trace panel) reaches this listener too, and rebuilding the list from
  // `messages` would drop entries whose nodes already slid out of the window.
  useEffect(() => {
    let was = getPrefs().globalHistory
    return subscribePrefs(() => {
      const on = getPrefs().globalHistory
      if (on === was) return
      was = on
      if (!on) return
      // Turning it on: merge the stored ring under this session's own entries.
      // Turning it off keeps the list as-is — which entries came from other
      // sessions is no longer knowable, and the next session switch clears it.
      const ring = loadRing()
      if (ring.length === 0) return
      const merged = [...ring]
      for (const entry of historyRef.current) if (!merged.includes(entry)) merged.push(entry)
      historyRef.current = merged
      saveRing(merged)
    })
  }, [historyRef])

  // Fold newly arrived user messages into the history (the window slides; the
  // append-only list survives it). With global history, dedup against the whole
  // ring and persist it after every append.
  useEffect(() => {
    const globalOn = getPrefs().globalHistory
    foldHistory({ messages, seen: seenRef.current, history: historyRef.current, globalOn })
    if (globalOn) saveRing(historyRef.current)
  }, [messages, historyRef, seenRef])
}
