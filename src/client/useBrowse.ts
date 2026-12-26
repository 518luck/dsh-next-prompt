/**
 * History browsing, as key handlers.
 *
 * ↑/↓ browse: a plain walk over the list (Down at the live line stays native),
 * or a bash-style prefix search when the draft is non-empty; the bottom edge
 * restores the pending line, and an edit ends the browse session.
 *
 * Each handler returns whether it consumed the event, so the composer keeps the
 * original key order (this module never reorders the caller's chain).
 *
 * @module dsh-next-prompt/client/useBrowse
 */
import { useCallback } from 'react'
import { editorHost, editorSelectionOffsets } from './editor.ts'
import type { BrowseState } from './browse.ts'
import { prefixMatches, RESET_BROWSE } from './browse.ts'
import type { LiveComposer } from './usePredict.ts'

/** What the composer hands the hook. */
export interface BrowseInput {
  readonly liveRef: { readonly current: LiveComposer }
  readonly historyRef: { readonly current: readonly string[] }
  readonly browseRef: { current: BrowseState }
}

/** The key handlers. */
export interface BrowseControls {
  /** ↑/↓ browse or prefix search. */
  handleArrow(event: KeyboardEvent): boolean
}

/**
 * Own history browsing for one composer.
 * @param input - the live composer state and the two refs.
 * @returns the key handlers.
 */
export function useBrowse(input: BrowseInput): BrowseControls {
  const { liveRef, historyRef, browseRef } = input

  const recall = useCallback((index: number): string => historyRef.current[index] ?? '', [historyRef])

  const handleArrow = useCallback((event: KeyboardEvent): boolean => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
    const history = historyRef.current
    if (history.length === 0) return false
    const browse = browseRef.current
    // Native caret-down on the live line.
    if (event.key === 'ArrowDown' && browse.index === -1) return false
    const { draft, inputActions } = liveRef.current
    const host = editorHost(liveRef.current.sessionId)
    if (!host || !inputActions.setDraft || document.activeElement !== host) return false
    // Lexical's insertion span accounts for paragraph breaks and chip nodes.
    // Never replace an active selection or hijack navigation inside a draft.
    if (host instanceof HTMLTextAreaElement) {
      if (host.selectionStart !== host.selectionEnd || host.selectionEnd !== draft.length) return false
    } else {
      // The host's cached Lexical span can lag behind native selection changes.
      const selection = document.getSelection()
      if (!selection?.isCollapsed || !selection.anchorNode || !host.contains(selection.anchorNode)) return false
      if (draft && selection.rangeCount > 0) {
        const remaining = selection.getRangeAt(0).cloneRange()
        remaining.setEnd(host, host.childNodes.length)
        if (remaining.toString().length > 0) return false
      }
    }
    const span = inputActions.captureInsertion?.() ?? editorSelectionOffsets(host)
    if (!span || span.start !== span.end || span.end !== draft.length) return false
    const setDraft = (text: string): void => { inputActions.setDraft?.(text) }

    if (event.key === 'ArrowUp') {
      if (browse.index === -1) {
        if (draft !== '') {
          // Prefix search: the typed line is the prefix; recall the most recent
          // entry starting with it (bash history-search-backward).
          const matches = prefixMatches(history, draft)
          if (matches.length === 0) return false
          const index = matches[matches.length - 1] ?? 0
          browseRef.current = { index, saved: draft, lastSet: recall(index), prefix: draft }
          setDraft(recall(index))
        } else {
          // Plain recall: save the live line, recall the newest prompt.
          const index = history.length - 1
          browseRef.current = { index, saved: '', lastSet: recall(index) }
          setDraft(recall(index))
        }
      } else if (browse.prefix !== undefined) {
        // Walk further back through prefix matches.
        const matches = prefixMatches(history, browse.prefix)
        const position = matches.indexOf(browse.index)
        if (position > 0) {
          const index = matches[position - 1] ?? 0
          browseRef.current = { ...browse, index, lastSet: recall(index) }
          setDraft(recall(index))
        }
      } else {
        const index = Math.max(0, browse.index - 1)
        browseRef.current = { ...browse, index, lastSet: recall(index) }
        setDraft(recall(index))
      }
    } else if (browse.prefix !== undefined) {
      const matches = prefixMatches(history, browse.prefix)
      const position = matches.indexOf(browse.index)
      if (position < matches.length - 1) {
        const index = matches[position + 1] ?? 0
        browseRef.current = { ...browse, index, lastSet: recall(index) }
        setDraft(recall(index))
      } else {
        // Bottom edge of the prefix matches: restore the typed prefix.
        browseRef.current = RESET_BROWSE
        setDraft(browse.saved)
      }
    } else if (browse.index + 1 >= history.length) {
      // Bottom edge: restore the pending line and stop browsing.
      browseRef.current = RESET_BROWSE
      setDraft(browse.saved)
    } else {
      const index = browse.index + 1
      browseRef.current = { ...browse, index, lastSet: recall(index) }
      setDraft(recall(index))
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  }, [browseRef, historyRef, liveRef, recall])

  return { handleArrow }
}
