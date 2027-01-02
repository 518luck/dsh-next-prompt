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
 * @module dsh-next-suggestion/client/useBrowse
 */
import { useCallback } from 'react'
import { editorHost, editorSelectionOffsets } from './editor.ts'
import type { BrowseState } from './browse.ts'
import { RESET_BROWSE, stepPrefix } from './browse.ts'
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
  handleArrow(event: KeyboardEvent, host?: HTMLElement): boolean
}

/**
 * Own history browsing for one composer.
 * @param input - the live composer state and the two refs.
 * @returns the key handlers.
 */
export function useBrowse(input: BrowseInput): BrowseControls {
  const { liveRef, historyRef, browseRef } = input

  const handleArrow = useCallback((event: KeyboardEvent, editor?: HTMLElement): boolean => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
    const history = historyRef.current
    if (history.length === 0) return false
    const browse = browseRef.current
    // Native caret-down on the live line.
    if (event.key === 'ArrowDown' && browse.index === -1) return false
    const { draft, inputActions } = liveRef.current
    const host = editor ?? editorHost(liveRef.current.sessionId)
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

    const older = event.key === 'ArrowUp'
    const search = browse.index === -1 && draft !== ''
      ? { ...RESET_BROWSE, saved: draft, prefix: draft } : browse
    if (search.prefix !== undefined) {
      const next = stepPrefix(history, search, older ? -1 : 1)
      if (next) {
        browseRef.current = next.state
        setDraft(next.text)
      } else if (browse.index === -1) return false
      else if (!older) {
        // Bottom edge of the prefix matches: restore the typed prefix.
        browseRef.current = RESET_BROWSE
        setDraft(browse.saved)
      }
    } else if (!older && browse.index + 1 >= history.length) {
      // Bottom edge: restore the pending line and stop browsing.
      browseRef.current = RESET_BROWSE
      setDraft(browse.saved)
    } else {
      const from = browse.index === -1 ? history.length : browse.index
      const index = older ? Math.max(0, from - 1) : from + 1
      const text = history[index] ?? ''
      browseRef.current = { ...browse, index, lastSet: text }
      setDraft(text)
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  }, [browseRef, historyRef, liveRef])

  return { handleArrow }
}
