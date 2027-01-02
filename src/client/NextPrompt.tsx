/**
 * The composer entry: an invisible slot occupant that owns the prediction
 * lifecycle and the key bindings.
 *
 * Renders nothing; all visible output is the vanilla-DOM overlay.
 *
 * @module dsh-next-suggestion/client/NextPrompt
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the ui-conversation SlotMap merge (the input.right entry) and the
// session standard kit members (useInput/inputActions).
import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: the ui-session merge (useSession/sessionId) on DSH >= 0.2 layouts.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { COMPOSER_CARD, composerLocked, editorHost, isEditorTarget } from './editor.ts'
import { DIALOG_SURFACE, openTrace } from './overlay.ts'
import { getActiveBridge } from './predict.ts'
import { createPredictionContextReader, EMPTY_PREDICTION_CONTEXT } from './contextSelector.ts'
import { getPrefs, subscribePrefs } from './prefs.ts'
import { usePredict, type LiveComposer } from './usePredict.ts'
import { bindPanelComposer, setSessionId } from './tracePanel.ts'
import { createHistoryReader, EMPTY_HISTORY } from './historySelector.ts'
import { RESET_BROWSE, type BrowseState } from './browse.ts'
import { useBrowse } from './useBrowse.ts'
import { useHistory } from './useHistory.ts'

/** Full props of the composer entry: framework standard kit. */
export type NextPromptProps = PropsRuntime<'conversation.input.right'>

/** A snapshot shape any DSH generation may hand over. */
interface ChatLike {
  legacy?: { nodes?: unknown }
  order?: readonly string[]
  nodes?: unknown
  removed?: boolean
  running?: boolean
  pendingSubmissions?: readonly unknown[]
  openState?: string
  blank?: boolean
  awaitingFirstTurn?: boolean
}

/** A selector hook shape. */
type SelectorHook = <Selected>(select: (snapshot: ChatLike) => Selected) => Selected

const selectDraft = (snapshot: InputState): string => snapshot.draft
const selectPhase = (snapshot: InputState): string => snapshot.phase
const selectRemoved = (snapshot: ChatLike): boolean => snapshot.removed ?? false
const selectNewSession = (snapshot: ChatLike): boolean =>
  snapshot.awaitingFirstTurn === true || (snapshot.openState === 'open' && snapshot.blank === true)
const selectRunning = (snapshot: ChatLike): boolean => snapshot.running ?? false
const selectBusyInput = (snapshot: InputState): boolean =>
  !!snapshot.attachmentIds?.length || !!snapshot.queue?.length
const selectBusySession = (snapshot: ChatLike): boolean =>
  !!snapshot.pendingSubmissions?.length || (snapshot.openState !== undefined && snapshot.openState !== 'open')
const getEnabled = (): boolean => getPrefs().enabled
const getVisible = (): boolean => typeof document === 'undefined' || !document.hidden
const subscribeVisibility = (listener: () => void): (() => void) => {
  if (typeof document === 'undefined') return () => {}
  document.addEventListener('visibilitychange', listener)
  return () => { document.removeEventListener('visibilitychange', listener) }
}

/**
 * The prediction entry.
 * @param props - framework standard kit (useInput/useSession/inputActions/sessionId).
 * @returns null (the entry is invisible chrome).
 */
export function NextPrompt(props: NextPromptProps): null {
  const { useInput, useSession, inputActions, sessionId } = props
  // rc.1 merges useChat into the same session standard props (nodes source).
  const useChat = (props as NextPromptProps & { useChat?: unknown }).useChat
  const nodesHook = (typeof useChat === 'function' ? useChat : useSession) as SelectorHook | undefined
  const sessionHook = useSession as SelectorHook | undefined

  const draft = useInput(selectDraft)
  const phase = useInput(selectPhase)
  const removed = sessionHook?.(selectRemoved) ?? false
  const newSession = sessionHook?.(selectNewSession) ?? false
  const running = sessionHook?.(selectRunning) ?? false
  const sessionRoute = props.useProjection?.('modelSelection')?.next ?? null
  // The host can reserve an empty composer for a retry, queue or attachment.
  // Keep each selector unconditional so blocked-state changes preserve hook order.
  const busyInput = useInput(selectBusyInput)
  const busySession = sessionHook?.(selectBusySession) ?? false
  const denied = props.useAccess?.('session/prompt') === false
  const continuation = props.useProjection?.('conversationContinuation')
  const pendingHuman = props.useProjection?.('inbox', inbox =>
    inbox?.['next-step']?.some(message =>
      typeof message === 'object' && message !== null && 'source' in message
      && typeof message.source === 'object' && message.source !== null && 'kind' in message.source
      && message.source.kind === 'user') ?? false)
  const blocked = busyInput || busySession || denied || continuation != null || pendingHuman === true
  const enabled = useSyncExternalStore(subscribePrefs, getEnabled, getEnabled)
  const visible = useSyncExternalStore(subscribeVisibility, getVisible, getVisible)
  const reader = useMemo(() => createPredictionContextReader(), [sessionId])
  const available = enabled && visible && phase === 'plain' && !removed && !running && !blocked
  const active = available && draft === ''
  // The selector remains installed while gated, but only remembers the newest
  // snapshot. Streamed tokens then select the same EMPTY object without walking
  // history. The selector changes when a gate opens and reads the settled state.
  const selectContext = useCallback((snapshot: ChatLike) => reader.select(snapshot, active), [reader, active])
  const context = nodesHook?.(selectContext) ?? EMPTY_PREDICTION_CONTEXT
  const turns = context.turns

  const liveRef = useRef<LiveComposer>({ sessionId, draft, phase, removed, blocked, inputActions })
  liveRef.current = { sessionId, draft, phase, removed, blocked, inputActions }
  // The panel is a body-level popover and cannot read slot props; it needs this
  // id to resolve the session route for its effort dropdown.
  useEffect(() => {
    if (editorHost(sessionId)) setSessionId(sessionId)
  }, [sessionId, sessionRoute?.provider, sessionRoute?.model])

  // ---- ↑/↓ prompt history ----
  /** Submitted prompt texts, oldest → newest (per session; append-only). */
  const historyRef = useRef<string[]>([])
  /** User-node seqs already folded into historyRef (append-once dedup). */
  const seenRef = useRef<Set<number>>(new Set())
  const browseRef = useRef<BrowseState>(RESET_BROWSE)
  // The history follows the user's own nodes. This is a separate selector from
  // the prediction one: the predictor deliberately remembers the snapshot
  // without walking it while gated, whereas the history list has to be
  // materialized to be recallable at all.
  const readHistory = useMemo(() => createHistoryReader(), [sessionId])
  const historyMessages = nodesHook?.(readHistory) ?? EMPTY_HISTORY
  const pendingLearning = useHistory({ sessionId, messages: historyMessages, newSession, historyRef, seenRef, browseRef })
  const browsing = useBrowse({ liveRef, historyRef, browseRef })

  // Any draft change that is not our own history write ends the browse session
  // (bash drops the recalled line when you edit it).
  useEffect(() => {
    const browse = browseRef.current
    if (browse.index !== -1 && draft !== browse.lastSet) browseRef.current = RESET_BROWSE
  }, [draft])

  const predict = usePredict({
    sessionId,
    sessionRoute,
    liveRef,
    draft,
    phase,
    blocked,
    turnsLength: turns.length,
    turns,
    readContext: reader.read,
    pendingLearning,
    sessionRunning: running,
    ...(context.assistantShape === undefined ? {} : { assistantShape: context.assistantShape }),
  })

  // The editor and an unfocused page may accept suggestions. Other controls
  // keep native Tab, arrow and Escape handling, even inside the composer card.
  const apiRef = useRef({ predict, liveRef, browsing, running })
  apiRef.current = { predict, liveRef, browsing, running }
  const hasDraft = draft !== ''
  useEffect(() => bindPanelComposer(sessionId, {
    // Read the settled reply lazily. A draft suspends the automatic selector
    // but it must not disable an explicit refresh in the panel.
    get canRequest() { return available && reader.read().turns.at(-1)?.role === 'assistant' },
    get draft() { return apiRef.current.liveRef.current.draft },
    running,
    // A dialog can hide the ghost without invalidating this reply's preview.
    suggestion: () => apiRef.current.predict.panelSuggestion(),
    refreshing: () => apiRef.current.predict.refreshing(),
    acceptedSuggestion: () => apiRef.current.predict.acceptedSuggestion(),
    requestNow: () => apiRef.current.predict.requestNow(),
  }), [sessionId, available, hasDraft, running, reader, turns])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const acceptKey = event.key === 'ArrowRight' || event.key === 'Tab'
      const verdictKey = acceptKey || event.key === 'Escape'
      const manualKey = (event.ctrlKey || event.metaKey) && event.shiftKey
        && (event.code === 'Space' || event.key === ' ')
      // ↑/↓ belong to the history, not to the prediction: they are caret keys,
      // so they only ever get a say after the prediction chain declined them.
      const arrowKey = event.key === 'ArrowUp' || event.key === 'ArrowDown'
      // Normal typing never needs menu, focus or editor DOM inspection.
      if (!verdictKey && !manualKey && !arrowKey) return
      // Some IMEs send their final key with isComposing=false and keyCode=229.
      if (event.isComposing || event.keyCode === 229) return
      const { predict: controls, liveRef: live, browsing: browse } = apiRef.current
      if (composerLocked(live.current)) return

      // Reject native navigation before looking up cards and menus. Holding
      // an arrow can otherwise trigger document-wide queries on every repeat.
      if (arrowKey) {
        if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
        if (!getPrefs().promptHistory || !historyRef.current.length) return
        if (event.key === 'ArrowDown' && browseRef.current.index === -1) return
      } else {
        if (!getPrefs().enabled || live.current.blocked || event.repeat) return
        if (verdictKey && (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey)) return
        if (acceptKey && live.current.draft !== '') return
        if (manualKey && (apiRef.current.running || live.current.phase !== 'plain')) return
      }
      const host = editorHost(live.current.sessionId)
      if (host === null) return
      const card = host.closest(COMPOSER_CARD)
      if (!card || card.querySelector('[data-trigger-menu]') || card.querySelector('[role="listbox"]')) return
      if (verdictKey) {
        // Opening the trace can leave focus in the composer. Its Escape closes
        // just the panel, and its controls own their Tab and arrow keys.
        if (event.key === 'Escape' && document.querySelector('.dsh-np-trace') !== null) return
        const active = document.activeElement
        if (active?.closest(`${DIALOG_SURFACE}, .dsh-np-trace`)) return
        if (active && active !== document.body && active !== host) return
        if (acceptKey) {
          if (!controls.accept(event.key, host)) return
        } else {
          if (!controls.visible(host)) return
          controls.dismiss()
        }
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (!isEditorTarget(event.target) || document.activeElement !== host) return

      // ↑/↓: prefix search (non-empty draft) or plain browse, restoring the
      // pending line at the bottom edge.
      if (arrowKey) {
        browse.handleArrow(event, host)
        return
      }

      // Ctrl/Cmd+Shift+Space: predict now.
      if (manualKey) {
        if (live.current.draft !== '' && live.current.sessionId) {
          setSessionId(live.current.sessionId)
          openTrace()
        }
        event.preventDefault()
        event.stopPropagation()
        controls.requestNow()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [])

  // A dead bridge (host half absent) means no predictions at all; drop any ghost.
  useEffect(() => {
    if (getActiveBridge() === null) predict.clear()
  }, [predict.clear])

  return null
}
