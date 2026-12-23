/**
 * The composer entry: an invisible slot occupant that owns the prediction
 * lifecycle and the key bindings.
 *
 * Renders nothing; all visible output is the vanilla-DOM overlay.
 *
 * @module dsh-next-prompt/client/NextPrompt
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the ui-conversation SlotMap merge (the input.right entry) and the
// session standard kit members (useInput/inputActions).
import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: the ui-session merge (useSession/sessionId) on DSH >= 0.2 layouts.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { COMPOSER_CARD, isEditorTarget } from './editor.ts'
import { DIALOG_SURFACE } from './overlay.ts'
import { getActiveBridge } from './predict.ts'
import { createPredictionContextReader, EMPTY_PREDICTION_CONTEXT } from './contextSelector.ts'
import { getPrefs, subscribePrefs } from './prefs.ts'
import { usePredict, type LiveComposer } from './usePredict.ts'
import { setSessionId } from './tracePanel.ts'
import { promptMessage, rawNodes, type PromptMessage } from './nodes.ts'
import { RESET_BROWSE, type BrowseState } from './browse.ts'
import { useBrowse } from './useBrowse.ts'
import { useHistory } from './useHistory.ts'
import { useClipboard } from './useClipboard.ts'

/** Full props of the composer entry: framework standard kit. */
export type NextPromptProps = PropsRuntime<'conversation.input.right'>

/** The suggestion menu (slash/at) renders a listbox inside the card while open. */
const OPEN_MENU = '[role="listbox"]'


/** A snapshot shape any DSH generation may hand over. */
interface ChatLike {
  legacy?: { nodes?: unknown }
  order?: readonly string[]
  nodes?: unknown
  removed?: boolean
  running?: boolean
}

/** A selector hook shape. */
type SelectorHook = <Selected>(select: (snapshot: ChatLike) => Selected) => Selected

const selectDraft = (snapshot: InputState): string => snapshot.draft
const selectPhase = (snapshot: InputState): string => snapshot.phase
const selectRemoved = (snapshot: ChatLike): boolean => snapshot.removed ?? false
const selectRunning = (snapshot: ChatLike): boolean => snapshot.running ?? false
const getEnabled = (): boolean => getPrefs().enabled
const getVisible = (): boolean => typeof document === 'undefined' || !document.hidden
const subscribeVisibility = (listener: () => void): (() => void) => {
  if (typeof document === 'undefined') return () => {}
  document.addEventListener('visibilitychange', listener)
  return () => { document.removeEventListener('visibilitychange', listener) }
}

/**
 * Map the ordered nodes onto the prompts ↑/↓ can recall.
 *
 * Only the user's own turns are history: the composer recalls what was typed,
 * never what the model answered. `promptMessage` normalizes every node
 * generation (old `{kind,seq,content}` and 2.0.x `data.content`) and drops the
 * ones that carry no text.
 * @param nodes - conversation nodes in order.
 * @returns the recallable prompts, oldest → newest.
 */
function historyMessagesOf(nodes: readonly unknown[]): readonly PromptMessage[] {
  const out: PromptMessage[] = []
  for (const node of nodes) {
    const message = promptMessage(node)
    if (message !== null) out.push(message)
  }
  return out
}

/** Shared empty value: no history nodes in this snapshot. */
const EMPTY_HISTORY_NODES: readonly unknown[] = Object.freeze([])

/**
 * One reference-stable node reader per mounted composer.
 *
 * The composer re-renders on every streamed token, so a selector that built a
 * fresh array each call would re-run the history fold effects for nothing.
 * This keeps the previous array while the node identities are unchanged. The
 * state lives on the instance, not the module: two composers (a future side
 * chat, for instance) must not thrash each other's memo.
 * @returns the selector plus its stable identity.
 */
function createHistoryNodeReader(): (snapshot: ChatLike) => readonly unknown[] {
  let last: readonly unknown[] = EMPTY_HISTORY_NODES
  return (snapshot) => {
    const nodes = rawNodes(snapshot)
    if (nodes.length === last.length && nodes.every((node, index) => node === last[index])) return last
    last = nodes
    return nodes
  }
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
  const running = sessionHook?.(selectRunning) ?? false
  const enabled = useSyncExternalStore(subscribePrefs, getEnabled, getEnabled)
  const visible = useSyncExternalStore(subscribeVisibility, getVisible, getVisible)
  const reader = useMemo(() => createPredictionContextReader(), [sessionId])
  const active = enabled && visible && draft === '' && phase === 'plain' && !removed && !running
  // The selector remains installed while gated, but only remembers the newest
  // snapshot. Streamed tokens then select the same EMPTY object without walking
  // history. The selector changes when a gate opens and reads the settled state.
  const selectContext = useCallback((snapshot: ChatLike) => reader.select(snapshot, active), [reader, active])
  const context = nodesHook?.(selectContext) ?? EMPTY_PREDICTION_CONTEXT
  const turns = context.turns

  const liveRef = useRef<LiveComposer>({ draft, phase, removed, inputActions })
  liveRef.current = { draft, phase, removed, inputActions }
  // The panel is a body-level popover and cannot read slot props; it needs this
  // id to resolve the session route for its effort dropdown.
  setSessionId(sessionId)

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
  const readHistoryNodes = useMemo(() => createHistoryNodeReader(), [sessionId])
  const historyNodes = nodesHook?.(readHistoryNodes) ?? EMPTY_HISTORY_NODES
  const historyMessages = useMemo(() => historyMessagesOf(historyNodes), [historyNodes])
  useHistory({ sessionId, messages: historyMessages, historyRef, seenRef, browseRef })
  const browsing = useBrowse({ liveRef, historyRef, browseRef })
  // Clipboard: right-click paste, the two copy-on-select modes, the selection
  // toolbar with 复制 / 引用.
  useClipboard({ liveRef })

  // Any draft change that is not our own history write ends the browse session
  // (bash drops the recalled line when you edit it).
  useEffect(() => {
    const browse = browseRef.current
    if (browse.index !== -1 && draft !== browse.lastSet) browseRef.current = RESET_BROWSE
  }, [draft])

  const predict = usePredict({
    sessionId,
    liveRef,
    draft,
    phase,
    turnsLength: turns.length,
    turns,
    readContext: reader.read,
    sessionRunning: running,
    ...(context.assistantShape === undefined ? {} : { assistantShape: context.assistantShape }),
  })

  // The key chain: →/Tab accepts from anywhere except another text field, Esc
  // dismisses just as widely, Ctrl/Cmd+Shift+Space predicts now, and ↑/↓ recall
  // prompts (last, so prediction and completion always win the key). Capture
  // phase, installed once. The right arrow is the key people actually reach
  // for, so both verdicts hang off it and neither may depend on where focus
  // wandered.
  const apiRef = useRef({ predict, liveRef, browsing })
  apiRef.current = { predict, liveRef, browsing }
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
      const { predict: controls, liveRef: live, browsing: browse } = apiRef.current

      if (!arrowKey) {
        if (!getPrefs().enabled) return
        // The prediction belongs to the composer even when the caret wandered
        // off (clicking around the page is normal while reading a suggestion).
        // Both verdicts are decided here, before the composer-target gate below:
        // a dismissal that only works while the caret happens to sit in the
        // editor is a dismissal that silently never gets recorded.
        //
        // The suggestion menu owns ←/→ and Esc while it is open, wherever focus
        // is.
        const menuOpen = document.querySelector(OPEN_MENU) !== null
        if (verdictKey && !menuOpen
          && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
          && !event.isComposing && !event.repeat
          && controls.visible() && (event.key === 'Escape' || live.current.draft === '')) {
          const active = document.activeElement
          const otherField = active instanceof HTMLElement
            && active !== document.body
            && active.closest(COMPOSER_CARD) === null
            && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
          // A modal owns Esc and the arrows while it has the focus; a stray
          // ghost must not eat the key that closes it.
          const inDialog = active instanceof Element
            && active.closest(DIALOG_SURFACE) !== null
          if (!otherField && !inDialog) {
            event.preventDefault()
            event.stopPropagation()
            if (acceptKey) controls.accept(event.key)
            else controls.dismiss()
            return
          }
        }
      }
      if (!isEditorTarget(event.target)) return
      const card = (event.target as Element).closest(COMPOSER_CARD)
      if (card === null) return
      // IME composition stays native; the suggestion menu owns the keys.
      if (event.isComposing || event.keyCode === 229) return
      if (card.querySelector(OPEN_MENU) !== null) return
      if (live.current.phase === 'adjudicating' || live.current.phase === 'submitting' || live.current.removed) return

      // ↑/↓: prefix search (non-empty draft) or plain browse, restoring the
      // pending line at the bottom edge.
      if (arrowKey) {
        if (!getPrefs().promptHistory) return
        browse.handleArrow(event)
        return
      }

      // Ctrl/Cmd+Shift+Space: predict now.
      if (manualKey) {
        if (live.current.draft !== '' || live.current.phase !== 'plain' || live.current.removed) return
        event.preventDefault()
        event.stopPropagation()
        controls.requestNow()
        return
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        // Escape is already decided above, for every focus location at once.
        if ((event.key === 'ArrowRight' || event.key === 'Tab') && live.current.draft === '' && controls.accept(event.key)) {
          event.preventDefault()
          event.stopPropagation()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [])

  // A dead bridge (host half absent) means no predictions at all; drop any ghost.
  useEffect(() => {
    if (getActiveBridge() === null) predict.clear()
  }, [predict])

  return null
}
