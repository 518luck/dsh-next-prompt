/**
 * The composer's prompt history, with a separately retained session log so
 * turning off cross-session recall never depends on the visible node window.
 *
 * @module dsh-next-suggestion/client/useHistory
 */
import { useEffect, useRef } from 'react'
import { observeSubmission } from './outcomes.ts'
import type { PromptMessage } from './nodes.ts'
import { RESET_BROWSE, type BrowseState } from './browse.ts'
import { foldHistory, loadRing, RING_CAP, saveRing } from './historyRing.ts'
import { getPrefs, subscribePrefs } from './prefs.ts'

/** What the composer hands the hook. */
export interface HistoryInput {
  /** Durable session identity: switching it resets the transient state. */
  readonly sessionId: string
  /** User messages to fold in (the session's own log). */
  readonly messages: readonly PromptMessage[]
  /** Only a confirmed empty session can treat its first loaded message as a send. */
  readonly newSession: boolean
  /** The history list (oldest → newest); the composer owns the ref. */
  readonly historyRef: { current: string[] }
  /** User-node seqs already folded (append-once dedup). */
  readonly seenRef: { current: Set<number> }
  /** Browse position, reset on a session switch. */
  readonly browseRef: { current: BrowseState }
}

/** Rebuild after a mode change or a history backfill, keeping prior ring order. */
function rebuild(messages: readonly PromptMessage[], seen: Set<number>, ring?: string[]): string[] {
  const history: string[] = []
  seen.clear()
  foldHistory({ messages, seen, history, globalOn: ring !== undefined })
  if (ring === undefined) return history

  // A newly loaded older page belongs before the next known prompt, even
  // when that prompt came from storage. Both inputs are capped at 200.
  const merged = ring.slice()
  let before = merged.length
  for (const text of history.reverse()) {
    const index = merged.indexOf(text)
    if (index >= 0) before = index
    else merged.splice(before, 0, text)
  }
  const next = merged.slice(-RING_CAP)
  if (next.length === ring.length && next.every((text, index) => text === ring[index])) return ring
  saveRing(next)
  return next
}

/** Map the selected occurrence through inserted pages. Session history
 * collapses consecutive duplicates, so looking up the text alone is ambiguous. */
function pagedIndex(messages: readonly PromptMessage[], seen: ReadonlySet<number>, selected: number): number {
  let oldIndex = -1
  let newIndex = -1
  let oldText: string | undefined
  let newText: string | undefined
  for (const { seq, text } of messages) {
    if (text === null) continue
    if (text !== newText) { newIndex++; newText = text }
    if (!seen.has(seq)) continue
    if (text !== oldText) { oldIndex++; oldText = text }
    if (oldIndex === selected) return newIndex
  }
  return -1
}

/** Keep the history list fed and session-scoped. */
export function useHistory(input: HistoryInput): { current: number | undefined } {
  const { sessionId, messages, newSession, historyRef, seenRef, browseRef } = input
  const session = useRef<PromptMessage[]>([])
  const startedEmpty = useRef(false)
  const pendingLearning = useRef<number | undefined>(undefined)

  useEffect(() => {
    let globalOn = getPrefs().globalHistory
    if (globalOn) historyRef.current = loadRing()
    return subscribePrefs(() => {
      if (!getPrefs().personalize) pendingLearning.current = undefined
      const next = getPrefs().globalHistory
      if (globalOn === next) return
      globalOn = next
      browseRef.current = RESET_BROWSE
      historyRef.current = rebuild(session.current, seenRef.current, globalOn ? loadRing() : undefined)
    })
  }, [historyRef, seenRef, browseRef])

  useEffect(() => {
    session.current = []
    startedEmpty.current = false
    pendingLearning.current = undefined
    if (!getPrefs().globalHistory) historyRef.current = []
    seenRef.current = new Set()
    browseRef.current = RESET_BROWSE
  }, [sessionId, historyRef, seenRef, browseRef])

  useEffect(() => {
    if (newSession && messages.length === 0) startedEmpty.current = true
    const seen = seenRef.current
    const fresh = messages.filter(message => !seen.has(message.seq))
    if (fresh.length === 0) return
    const globalOn = getPrefs().globalHistory
    const previous = historyRef.current
    const lastSeq = session.current.at(-1)?.seq
    // Backfills never count. Retention describes the first send after insertion,
    // while the model can label only the latest send before the next reply.
    if (lastSeq !== undefined || startedEmpty.current) {
      let first: PromptMessage | undefined
      let last: PromptMessage | undefined
      for (const message of fresh) {
        if (lastSeq !== undefined && message.seq <= lastSeq) continue
        if (!first || message.seq < first.seq) first = message
        if (!last || message.seq > last.seq) last = message
      }
      if (first && last) {
        observeSubmission(sessionId, first.text ?? '')
        pendingLearning.current = getPrefs().personalize && last.text ? last.seq : undefined
      }
    }
    session.current.push(...fresh)
    if (lastSeq === undefined || fresh.some(message => message.seq < lastSeq)) {
      session.current.sort((a, b) => a.seq - b.seq)
      const browse = browseRef.current
      // Capture the old sequence membership before rebuild updates it.
      const localIndex = !globalOn && browse.index !== -1 ? pagedIndex(session.current, seen, browse.index) : -1
      const next = rebuild(session.current, seen, globalOn ? previous : undefined)
      historyRef.current = next
      if (browse.lastSet !== null) {
        const index = globalOn ? next.indexOf(browse.lastSet) : localIndex
        // If the ring evicted this entry, ↓ must still restore the saved line.
        browseRef.current = { ...browse, index: index < 0 ? next.length : index }
      }
      return
    }
    const changed = foldHistory({ messages: fresh, seen, history: previous, globalOn })
    if (globalOn && changed) saveRing(previous)
  }, [sessionId, messages, newSession, historyRef, seenRef, browseRef])
  return pendingLearning
}
