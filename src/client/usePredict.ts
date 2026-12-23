/**
 * Prediction orchestration for the composer.
 *
 * Owns everything about one composer's predictions: the cache keyed by session
 * plus context, the dismissal, the debounce, request cancellation, the
 * pending line and accepting the text into the editor. The entry component
 * keeps only its key bindings and calls into this hook.
 *
 * Triggers are event driven: the empty composer gaining focus, the turn-end
 * edge of the session's running flag, and every conversation mutation. There is
 * no polling — a module-level interval would survive module reloads.
 *
 * @module dsh-next-prompt/client/usePredict
 */
import { useCallback, useEffect, useRef } from 'react'
import { COMPOSER_CARD, editorHost, focusEditor, isEditorTarget, setEditorCaret } from './editor.ts'
import { DEFAULT_PROMPT } from '../prompt.ts'
import { getActiveBridge, subscribeActiveBridge, type PredictBridge, type PredictRequest, type WireTurn } from './predict.ts'
import { getRouteChoice, subscribeRouteChoice } from './tracePanel.ts'
import { setActivity } from './activity.ts'
import { getPrefs, subscribePrefs } from './prefs.ts'
import { flatten } from './nodes.ts'
import { PredictionCache, predictionKey } from './predictionCache.ts'
import {
  dialogOpen, hideSuggestion, markAccepted, showPending, showSuggestion, suggestionVisible,
} from './overlay.ts'

/** The composer actions this hook may call (all optional: hosts differ). */
export interface ComposerActions {
  captureInsertion?: () => unknown
  insertText?: (text: string, span: never) => boolean
  setDraft?: (text: string) => void
}

/** The composer state read at event time. */
export interface LiveComposer {
  readonly draft: string
  readonly phase: string
  readonly removed: boolean
  readonly inputActions: ComposerActions
}

/** What the composer hands the hook. */
export interface PredictInput {
  /** Durable session identity: part of every cache key. */
  readonly sessionId: string
  /** Live composer state, read at event time. */
  readonly liveRef: { readonly current: LiveComposer }
  /** Current draft (effect dependency). */
  readonly draft: string
  /** Current phase (effect dependency). */
  readonly phase: string
  /** Conversation node count: the precondition re-runs as nodes arrive. */
  readonly turnsLength: number
  /** The conversation turns, role-tagged, oldest → newest. */
  readonly turns: readonly WireTurn[]
  /** Read the latest projection on demand, including manual requests mid-turn. */
  readonly readContext?: () => { readonly turns: readonly WireTurn[]; readonly assistantShape?: string }
  /** Whether the session's agent turn is running right now. */
  readonly sessionRunning: boolean
  /** Raw assistant-node shape, reported in the trace when roled messages fall back. */
  readonly assistantShape?: string
}

/** The keys that accept a suggestion, recorded so the log shows the real habit. */
export type AcceptKey = 'ArrowRight' | 'Tab'

/** The controls the composer binds to keys and clicks. */
export interface PredictControls {
  /** Predict for the current context, respecting a dismissal and the cache. */
  request(): void
  /** Predict now, ignoring a dismissal (the manual shortcut). */
  requestNow(): void
  /** Cancel any scheduled or in-flight request and drop the overlay. */
  clear(): void
  /** Accept the visible prediction into the composer. */
  accept(key?: AcceptKey): boolean
  /** A prediction (not just the pending line) is on screen. */
  visible(): boolean
  /** The user dismissed this context with Esc. */
  dismiss(): void
}

/** Coalesce eligible composer events before starting a model request. */
const SETTLE_MS = 300
/** How much of the transcript to keep with a decision, for later training use. */
const METRIC_CONTEXT_CHARS = 8000

/** One suggestion on screen, captured so a later decision can be recorded. */
interface Shown {
  readonly sessionId: string
  readonly forced?: boolean
  readonly key: string
  readonly text: string
  readonly context: string
  readonly scene?: string
  readonly shape?: string
  readonly candidates?: readonly { readonly text: string; readonly shape: string }[]
  readonly provider?: string
  readonly model?: string
}

/**
 * 32-bit FNV-1a, hex.
 *
 * Only used to tell "the same suggestion" from "a different one" in the log;
 * it is not a security hash.
 * @param text - the suggestion text.
 * @returns an 8-character hex digest.
 */
function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
interface RequestSnapshot {
  readonly request: PredictRequest & {
    readonly sessionId: string
    readonly temperature: number
    readonly promptOverride: string
  }
  readonly context: string
  readonly route: ReturnType<typeof getRouteChoice>
  readonly key: string
  readonly assistantShape?: string
}

/**
 * Own the prediction lifecycle for one composer.
 * @param input - session identity, live state, and the effect dependencies.
 * @returns the controls, plus the effects that trigger predictions.
 */
export function usePredict(input: PredictInput): PredictControls {
  const { liveRef } = input
  const inputRef = useRef(input)
  inputRef.current = input
  const snapshotRef = useRef<RequestSnapshot | null>(null)
  const cacheRef = useRef(new PredictionCache<Shown>())
  const shownRef = useRef<Shown | null>(null)
  const shownKeyRef = useRef('')
  const dismissedKeyRef = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const timerRef = useRef<number | null>(null)
  const noteRef = useRef<{ text: string; at: number } | null>(null)

  /** Capture one internally consistent request and its complete identity. */
  const snapshot = useCallback(() => {
    const current = inputRef.current
    const projection = current.readContext?.() ?? current
    const route = getRouteChoice()
    const prefs = getPrefs()
    const previous = snapshotRef.current
    // Reuse the bounded transcript and identity on focus and ownership checks.
    if (previous !== null
      && previous.request.turns === projection.turns
      && previous.request.sessionId === current.sessionId
      && previous.request.temperature === prefs.temperature
      && previous.request.promptOverride === prefs.promptOverride
      && previous.route.provider === route.provider
      && previous.route.model === route.model
      && previous.route.effort === route.effort) return previous
    const context = flatten(projection.turns)
    const request = {
      turns: projection.turns,
      context,
      sessionId: current.sessionId,
      temperature: prefs.temperature,
      promptOverride: prefs.promptOverride,
      ...route,
    }
    const captured: RequestSnapshot = {
      request, context, route,
      key: predictionKey({ ...request, prompt: prefs.promptOverride || DEFAULT_PROMPT }),
      ...(projection.assistantShape === undefined ? {} : { assistantShape: projection.assistantShape }),
    }
    snapshotRef.current = captured
    return captured
  }, [])

  /** Invalidate ownership before aborting: a late RPC cannot touch new work. */
  const clear = useCallback((): void => {
    cacheRef.current.cancel()
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    abortRef.current?.abort()
    abortRef.current = null
    shownRef.current = null
    setActivity('idle')
    hideSuggestion()
  }, [])

  const request = useCallback((forced = false): void => {
    const bridge: PredictBridge | null = getActiveBridge()
    const now = Date.now()
    const note = (text: string): void => {
      const last = noteRef.current
      if (last !== null && last.text === text && now - last.at < 1000) return
      noteRef.current = { text, at: now }
      bridge?.note(text)
    }
    if (!getPrefs().enabled) { note('disabled by preference'); clear(); return }
    if (document.visibilityState === 'hidden') { clear(); return }
    if (dialogOpen()) { note('dialog open'); clear(); return }
    if (!forced && inputRef.current.sessionRunning) { note('session running'); clear(); return }
    const live = liveRef.current
    if (live.draft !== '') { note(`draft not empty (${live.draft.length} chars)`); clear(); return }
    if (live.phase !== 'plain') { note(`phase=${live.phase}`); clear(); return }
    if (live.removed) { note('session removed'); clear(); return }

    const captured = snapshot()
    const { key, context, route } = captured
    // Context and bridge readiness events retry when data actually arrives.
    if (context.trim() === '') { clear(); return }
    const cache = cacheRef.current
    if (cache.sync(key)) {
      dismissedKeyRef.current = null
      clear()
    }
    if (dismissedKeyRef.current === key) return
    if (cache.pending) { note('already pending'); return }
    if (suggestionVisible() && shownRef.current?.key === key) return
    if (bridge === null) return
    const host = editorHost()
    if (host === null) { note('composer editor host not found'); return }
    const reusable = cache.read(key)
    if (reusable !== undefined) {
      if (reusable.text !== '') {
        shownRef.current = reusable
        showSuggestion(reusable.text, host)
      }
      return
    }

    const turns = captured.request.turns
    const assistants = turns.filter((turn) => turn.role === 'assistant')
    const routed = assistants.filter((turn) => turn.provider !== undefined && turn.model !== undefined).length
    note(`requesting (${turns.length} turns, ${assistants.length} assistant, ${routed} routed, ${forced ? 'forced' : 'auto'})`)
    if (assistants.length > 0 && routed < assistants.length && captured.assistantShape !== undefined) {
      note(`shape: ${captured.assistantShape}`)
    }

    const ticket = cache.begin(key)
    const controller = new AbortController()
    abortRef.current = controller
    // Cancellation reaches the model stream; ownership also rejects late replies.
    const owns = (): boolean => !controller.signal.aborted && cache.owns(ticket, snapshot().key)
    const eligible = (): boolean => {
      const current = liveRef.current
      return document.visibilityState !== 'hidden' && !dialogOpen() && getPrefs().enabled && current.draft === '' && current.phase === 'plain'
        && !current.removed && (forced || !inputRef.current.sessionRunning)
    }
    const settle = (value?: Shown): boolean => {
      if (!owns() || !cache.finish(ticket, value)) return false
      abortRef.current = null
      setActivity('idle')
      return true
    }
    const show = (value: Shown): void => {
      shownRef.current = value.text === '' ? null : value
      if (value.text === '') { hideSuggestion(); return }
      showSuggestion(value.text, host)
      if (getPrefs().metrics && shownKeyRef.current !== key) {
        shownKeyRef.current = key
        bridge.metric({
          kind: 'shown', sessionId: value.sessionId,
          length: value.text.length, hash: hashText(value.text),
          ...(value.scene === undefined ? {} : { scene: value.scene }),
          ...(value.shape === undefined ? {} : { shape: value.shape }),
          ...(route.provider === undefined ? {} : { provider: route.provider }),
          ...(route.model === undefined ? {} : { model: route.model }),
        })
      }
    }
    const attempt = (): void => {
      // Do not clear timers, spinners or pending state belonging to a newer run.
      if (!owns()) return
      timerRef.current = null
      if (!eligible()) { clear(); return }
      showPending(host)
      setActivity('running')
      void bridge.predict(captured.request, controller.signal).then(({ text, scene, shape, candidates }) => {
        if (!owns()) return
        if (!eligible()) { clear(); return }
        const value: Shown = {
          key, text, forced, sessionId: captured.request.sessionId,
          context: context.slice(-METRIC_CONTEXT_CHARS),
          ...(scene === undefined ? {} : { scene }),
          ...(shape === undefined ? {} : { shape }),
          ...(candidates === undefined ? {} : { candidates }),
          ...(route.provider === undefined ? {} : { provider: route.provider }),
          ...(route.model === undefined ? {} : { model: route.model }),
        }
        if (settle(value)) show(value)
      }).catch(() => {
        // Cache a failed attempt until context/settings change or a manual retry.
        // The host already owns the one permitted conformance retry.
        const failed: Shown = {
          key, text: '', forced, sessionId: captured.request.sessionId, context: '',
        }
        if (settle(failed)) hideSuggestion()
      })
    }
    timerRef.current = window.setTimeout(attempt, SETTLE_MS)
  }, [clear, liveRef, snapshot])

  /** Cancel the old attempt and bypass both cached text and cached silence. */
  const requestNow = useCallback((): void => {
    clear()
    cacheRef.current.restart()
    dismissedKeyRef.current = null
    shownKeyRef.current = ''
    request(true)
  }, [clear, request])

  const visible = useCallback((): boolean => {
    const live = liveRef.current
    return document.visibilityState !== 'hidden' && getPrefs().enabled && live.draft === '' && live.phase === 'plain' && !live.removed
      && (!inputRef.current.sessionRunning || shownRef.current?.forced === true)
      && suggestionVisible() && shownRef.current?.key === snapshot().key
  }, [liveRef, snapshot])

  const recordDecision = useCallback((kind: 'accepted' | 'dismissed', key?: AcceptKey): void => {
    const shown = shownRef.current
    if (shown === null || shown.key !== snapshot().key || !getPrefs().metrics) return
    shownRef.current = null
    getActiveBridge()?.metric({
      kind,
      ...(key === undefined ? {} : { key }),
      sessionId: shown.sessionId,
      length: shown.text.length, hash: hashText(shown.text),
      context: shown.context, candidate: shown.text,
      ...(shown.scene === undefined ? {} : { scene: shown.scene }),
      ...(shown.shape === undefined ? {} : { shape: shown.shape }),
      ...(shown.candidates === undefined ? {} : { candidates: shown.candidates }),
      ...(shown.provider === undefined ? {} : { provider: shown.provider }),
      ...(shown.model === undefined ? {} : { model: shown.model }),
    })
  }, [snapshot])

  const dismiss = useCallback((): void => {
    recordDecision('dismissed')
    dismissedKeyRef.current = snapshot().key
    clear()
  }, [clear, recordDecision, snapshot])

  const accept = useCallback((key?: AcceptKey): boolean => {
    // Check at keydown time too: effects may not have processed the latest
    // conversation or settings change yet, and hidden cached text is not UI.
    if (!visible()) return false
    const shown = shownRef.current
    if (shown === null || shown.text === '') return false
    const host = editorHost()
    if (host === null) return false
    const actions = liveRef.current.inputActions
    focusEditor(host)
    let inserted = false
    if (typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') {
      try {
        inserted = actions.insertText(shown.text, actions.captureInsertion() as never) === true
      } catch { inserted = false }
    }
    if (!inserted) {
      if (typeof actions.setDraft !== 'function') return false
      actions.setDraft(shown.text)
      setEditorCaret(host, shown.text.length)
    }
    recordDecision('accepted', key)
    markAccepted()
    clear()
    dismissedKeyRef.current = null
    return true
  }, [clear, liveRef, recordDecision, visible])

  // Settings changes happen outside React. Only prediction-relevant settings
  // invalidate work; metrics and hint toggles do not cause another model call.
  useEffect(() => {
    const settingsKey = (): string => {
      const prefs = getPrefs()
      return JSON.stringify([prefs.enabled, prefs.temperature, prefs.promptOverride, getRouteChoice()])
    }
    let lastKey = settingsKey()
    const changed = (): void => {
      const key = settingsKey()
      if (key === lastKey) return
      lastKey = key
      clear()
      cacheRef.current.restart()
      dismissedKeyRef.current = null
      request()
    }
    const stopPrefs = subscribePrefs(changed)
    const stopRoute = subscribeRouteChoice(changed)
    return () => { stopPrefs(); stopRoute() }
  }, [clear, request, snapshot])

  useEffect(() => {
    const card = document.querySelector(COMPOSER_CARD)
    if (card === null) return
    const onFocusIn = (event: Event): void => {
      if (isEditorTarget(event.target)) request()
    }
    const onEdit = (): void => { clear() }
    card.addEventListener('focusin', onFocusIn)
    card.addEventListener('beforeinput', onEdit, true)
    card.addEventListener('input', onEdit, true)
    card.addEventListener('paste', onEdit, true)
    return () => {
      card.removeEventListener('focusin', onFocusIn)
      card.removeEventListener('beforeinput', onEdit, true)
      card.removeEventListener('input', onEdit, true)
      card.removeEventListener('paste', onEdit, true)
    }
  }, [request, clear])

  // Observe the actual turns, not only their count: edits and final node updates
  // can change the context without adding a node. Running turns are gated before
  // snapshot construction, so streaming updates never schedule model requests.
  useEffect(() => {
    if (input.draft === '' && input.phase === 'plain' && !input.sessionRunning) request()
    else clear()
  }, [input.sessionId, input.draft, input.phase, input.turns, input.sessionRunning, clear, request])

  // Readiness and foreground transitions replace startup probes and polling.
  useEffect(() => {
    const stop = subscribeActiveBridge(() => {
      clear()
      cacheRef.current.restart()
      request()
    })
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') clear()
      else request()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
      clear()
    }
  }, [clear, request])

  return { request, requestNow, clear, accept, visible, dismiss }
}
