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
 * @module dsh-next-suggestion/client/usePredict
 */
import { useCallback, useEffect, useRef } from 'react'
import type { InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { composerCard, editorHost, focusEditor, isEditorTarget, setEditorCaret } from './editor.ts'
import { getActiveBridge, subscribeActiveBridge, type PredictBridge, type PredictRequest, type WireTurn } from './predict.ts'
import { getRouteChoice, refreshPanel, setSessionId, subscribeRouteChoice } from './tracePanel.ts'
import { setActivity } from './activity.ts'
import { getPrefs, learnPreferences, subscribePrefs } from './prefs.ts'
import type { MetricInput, PredictionUsage } from '../metrics.ts'
import { forgetInsertion, trackInsertion } from './outcomes.ts'
import { PredictionCache, predictionKey } from './predictionCache.ts'
import {
  dialogOpen, hideSuggestion, markAccepted, showPending, showSuggestion, suggestionVisible,
} from './overlay.ts'

/** The composer actions this hook may call (all optional: hosts differ). */
export type ComposerActions = Partial<Pick<InputActions, 'captureInsertion' | 'insertText' | 'setDraft'>>

/** The composer state read at event time. */
export interface LiveComposer {
  readonly sessionId?: string
  readonly draft: string
  readonly phase: string
  readonly removed: boolean
  readonly blocked?: boolean
  readonly inputActions: ComposerActions
}

/** What the composer hands the hook. */
export interface PredictInput {
  /** Durable session identity: part of every cache key. */
  readonly sessionId: string
  /** The next session model can change without adding a conversation turn. */
  readonly sessionRoute?: { readonly provider: string; readonly model: string } | null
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
  /** Read the latest settled projection at event time. */
  readonly readContext?: () => { readonly turns: readonly WireTurn[]; readonly assistantShape?: string; readonly userSeq?: number }
  /** One observed send can contribute at most one vote, regardless of refreshes. */
  readonly pendingLearning: { current: number | undefined }
  /** Whether the session's agent turn is running right now. */
  readonly sessionRunning: boolean
  readonly blocked?: boolean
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
  /** Key handlers can reuse the editor they just resolved for this session. */
  accept(key?: AcceptKey, editor?: HTMLElement): boolean
  /** A prediction (not just the pending line) is on screen. */
  visible(editor?: HTMLElement): boolean
  /** The currently actionable ghost, excluding dismissed or outdated results. */
  suggestion(): string | undefined
  /** The last prediction for this reply, independent of editor content. */
  panelSuggestion(): string | undefined
  refreshing(): boolean
  /** Read-only preview of a suggestion inserted into this exact draft. */
  acceptedSuggestion(): string | undefined
  /** The user dismissed this context with Esc. */
  dismiss(): void
}

/** Coalesce eligible composer events before starting a model request. */
const SETTLE_MS = 150

/** One suggestion on screen, captured so a later decision can be recorded. */
interface Shown {
  readonly sessionId: string
  readonly mode: 'auto' | 'manual'
  readonly key: string
  readonly text: string
  readonly startedAt: number
  readonly attemptId: string
  readonly sourceRecordId?: string
  readonly scene?: string
  readonly shape?: string
}

/** Random local event identities never encode session ids or suggestion text. */
function eventId(): string {
  return globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
}

interface RequestSnapshot {
  readonly request: PredictRequest & {
    readonly sessionId: string
    readonly temperature: number
    readonly promptOverride: string
  }
  readonly route: ReturnType<typeof getRouteChoice>
  readonly key: string
  readonly assistantShape?: string
  /** Populated on dispatch only. Reuse the counts on a manual refresh. */
  counts?: { assistants: number; routed: number }
}

function routeCounts(turns: readonly WireTurn[]): { assistants: number; routed: number } {
  let assistants = 0
  let routed = 0
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue
    assistants++
    if (turn.provider !== undefined && turn.model !== undefined) routed++
  }
  return { assistants, routed }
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
  const cacheRef = useRef<PredictionCache<Shown> | null>(null)
  const cache = cacheRef.current ??= new PredictionCache<Shown>()
  const overlayHostRef = useRef<HTMLElement | null>(null)
  const shownRef = useRef<Shown | null>(null)
  const acceptedRef = useRef<Shown | null>(null)
  // A remounted composer can have a restored draft and no local prediction.
  // This read-only preview never participates in acceptance or metrics.
  const previewRef = useRef<{ key: string; text?: string } | null>(null)
  const manualSession = useRef<string | null>(null)
  const displayRef = useRef<{ value: Shown; id: string } | null>(null)
  const cancelMetricRef = useRef<((reason: 'typing' | 'cancelled') => void) | null>(null)
  const dismissedKeyRef = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const timerRef = useRef<number | null>(null)
  const noteRef = useRef<{ text: string; at: number } | null>(null)

  /** Capture one internally consistent request and its complete identity. */
  const snapshot = useCallback(() => {
    const current = inputRef.current
    const projection = current.readContext?.() ?? current
    const choice = getRouteChoice()
    const route = choice.provider === undefined && current.sessionRoute
      ? { ...choice, provider: current.sessionRoute.provider, model: current.sessionRoute.model }
      : choice
    const prefs = getPrefs()
    const latest = projection.turns.at(-1)
    const includeLearning = prefs.personalize && !prefs.promptOverride.trim() ? true : undefined
    const preferenceHints = includeLearning ? prefs.preferenceHints ?? undefined : undefined
    const previous = snapshotRef.current
    // Reuse the bounded transcript and identity on focus and ownership checks.
    if (previous !== null
      && previous.request.turns === projection.turns
      && previous.request.sessionId === current.sessionId
      && previous.request.includeLearning === includeLearning
      && previous.request.preferenceHints === preferenceHints
      && previous.request.temperature === prefs.temperature
      && previous.request.promptOverride === prefs.promptOverride
      && previous.request.provider === choice.provider
      && previous.request.model === choice.model
      && previous.route.provider === route.provider
      && previous.route.model === route.model
      && previous.route.effort === route.effort) return previous
    const request = {
      turns: projection.turns,
      ...(latest?.replyId ? { replyId: latest.replyId } : {}),
      ...(includeLearning ? { includeLearning } : {}),
      ...(preferenceHints === undefined ? {} : { preferenceHints }),
      sessionId: current.sessionId,
      temperature: prefs.temperature,
      promptOverride: prefs.promptOverride,
      // Only send an explicit override. The host owns session/default resolution.
      ...choice,
    }
    const captured: RequestSnapshot = {
      request, route,
      key: predictionKey(request),
      ...(projection.assistantShape === undefined ? {} : { assistantShape: projection.assistantShape }),
    }
    snapshotRef.current = captured
    return captured
  }, [])

  /** Invalidate ownership before aborting: a late RPC cannot touch new work. */
  const clear = useCallback((reason: 'typing' | 'cancelled' = 'cancelled'): void => {
    // Manual refresh is based on the conversation, so editing the draft does
    // not invalidate it. Session, turn, visibility and permission changes do.
    if (reason === 'typing') {
      if (manualSession.current === inputRef.current.sessionId) return
      // One edit can emit paste, beforeinput, input and a React draft update.
      // Only its first signal has an active ticket or ghost to retire.
      if (!cache.pending && !overlayHostRef.current && !shownRef.current) return
    }
    if (manualSession.current !== null) {
      manualSession.current = null
      refreshPanel()
    }
    cancelMetricRef.current?.(reason)
    cancelMetricRef.current = null
    cache.cancel()
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    abortRef.current?.abort()
    abortRef.current = null
    shownRef.current = null
    if (overlayHostRef.current) {
      hideSuggestion(overlayHostRef.current)
      overlayHostRef.current = null
      setActivity('idle')
    }
  }, [cache])

  const request = useCallback((mode: 'auto' | 'manual' = 'auto'): void => {
    const bridge: PredictBridge | null = getActiveBridge()
    const now = Date.now()
    const note = (text: string): void => {
      const last = noteRef.current
      const at = Date.now()
      if (last !== null && last.text === text && at - last.at < 1000) return
      noteRef.current = { text, at }
      bridge?.note(text)
    }
    if (!getPrefs().enabled) { note('disabled by preference'); clear(); return }
    if (document.visibilityState === 'hidden') { clear(); return }
    if (inputRef.current.sessionRunning) { note('session running'); clear(); return }
    const live = liveRef.current
    if (live.phase !== 'plain') { note(`phase=${live.phase}`); clear(); return }
    if (live.blocked || inputRef.current.blocked) { clear(); return }
    if (live.removed) { note('session removed'); clear(); return }
    const hasDraft = mode === 'auto' && live.draft !== ''
    // Idle draft focus needs no DOM scan. An existing prediction still
    // respects a dialog cancellation, including during a manual refresh.
    if (hasDraft && !cache.pending && !overlayHostRef.current) return
    if (dialogOpen()) { note('dialog open'); clear(); return }
    if (hasDraft) { clear('typing'); return }

    const captured = snapshot()
    const { key } = captured
    // Context and bridge readiness events retry when data actually arrives.
    if (captured.request.turns.at(-1)?.role !== 'assistant') { clear(); return }
    const changed = cache.sync(key)
    if (changed || mode === 'manual') {
      if (mode === 'manual') {
        // Keep the previous text visible while the replacement is in flight.
        const prior = dismissedKeyRef.current === key ? undefined
          : cache.read(key)?.text ?? (previewRef.current?.key === key ? previewRef.current.text : undefined)
        previewRef.current = { key, ...(prior && { text: prior }) }
        acceptedRef.current = null
      } else previewRef.current = null
      clear()
      if (!changed) cache.restart()
      dismissedKeyRef.current = null
    }
    if (dismissedKeyRef.current === key) return
    if (cache.pending) { note('already pending'); return }
    if (bridge === null) return
    const host = editorHost(inputRef.current.sessionId)
    if (suggestionVisible(host) && shownRef.current?.key === key) return
    if (host === null) { note('composer editor host not found'); return }
    // Repaints are one display until the user makes a decision. Inserting a
    // cached suggestion again after clearing the draft starts a new display.
    const show = (value: Shown): void => {
      shownRef.current = null
      if (liveRef.current.draft !== '' || value.text === '') { hideSuggestion(host); return }
      if (!showSuggestion(value.text, host)) return
      overlayHostRef.current = host
      shownRef.current = value
      if (!getPrefs().metrics || displayRef.current?.value === value) return
      const id = eventId()
      displayRef.current = { value, id }
      bridge.metric({
        kind: 'shown', id, attemptId: value.attemptId, mode: value.mode,
        ...(value.sourceRecordId && getPrefs().saveContexts && { sourceRecordId: value.sourceRecordId }),
        length: Array.from(value.text).length, delayMs: Math.max(0, Date.now() - value.startedAt),
        ...(value.scene === undefined ? {} : { scene: value.scene }),
        ...(value.shape === undefined ? {} : { shape: value.shape }),
      })
    }
    if (cache.attempted) {
      const reusable = cache.read(key)
      if (reusable) show(reusable)
      return
    }

    const attemptId = eventId()
    const log = (outcome: NonNullable<MetricInput['outcome']>, usage?: PredictionUsage): void => {
      if (!getPrefs().metrics) return
      bridge.metric({ kind: 'attempt', attemptId, mode, outcome, delayMs: Math.max(0, Date.now() - now),
        ...(usage === undefined ? {} : { usage }) })
    }
    cancelMetricRef.current = log
    const ticket = cache.begin(key)
    const isCurrent = (): boolean => {
      // clear() always retires the ticket before aborting its transport.
      if (!cache.owns(ticket)) return false
      if (snapshot().key === ticket.key) return true
      // A newer reply may already be visible before its effect runs.
      clear()
      return false
    }
    const eligible = (): boolean => {
      const current = liveRef.current
      return document.visibilityState !== 'hidden' && getPrefs().enabled
        && (mode === 'manual' || current.draft === '') && current.phase === 'plain'
        && !current.removed && !current.blocked && !inputRef.current.blocked
        && !inputRef.current.sessionRunning && !dialogOpen()
    }
    const settle = (value?: Shown): boolean => {
      if (!isCurrent() || !cache.finish(ticket, value)) return false
      cancelMetricRef.current = null
      abortRef.current = null
      manualSession.current = null
      if (value) previewRef.current = null
      setActivity('idle')
      refreshPanel()
      return true
    }
    const attempt = (): void => {
      // Do not clear timers, spinners or pending state belonging to a newer run.
      if (!isCurrent()) return
      timerRef.current = null
      if (!eligible() || editorHost(inputRef.current.sessionId) !== host) { clear(); return }
      // A cancelled debounce has no transport and needs no diagnostic scan.
      const dispatched = snapshot()
      const { assistants, routed } = dispatched.counts ??= routeCounts(dispatched.request.turns)
      note(`requesting (${dispatched.request.turns.length} turns, ${assistants} assistant, ${routed} routed, ${mode})`)
      if (routed < assistants && dispatched.assistantShape !== undefined) note(`shape: ${dispatched.assistantShape}`)
      const controller = new AbortController()
      abortRef.current = controller
      overlayHostRef.current = host
      if (liveRef.current.draft === '') showPending(host)
      if (mode === 'manual') {
        manualSession.current = captured.request.sessionId
        refreshPanel()
      }
      setActivity('running')
      cache.markDispatched(ticket)
      const base = { key, mode, sessionId: captured.request.sessionId, startedAt: now, attemptId }
      const pending = inputRef.current.pendingLearning
      const seq = pending.current
      const matches = () => seq !== undefined && pending.current === seq && inputRef.current.readContext?.().userSeq === seq
      const learning = matches()
      // Read consent at dispatch, outside the reusable snapshot and its cache key.
      const prefs = getPrefs()
      void bridge.predict({
        ...dispatched.request, mode,
        ...(prefs.metrics && prefs.saveContexts ? { captureId: attemptId } : {}),
      }, controller.signal).then(({ text, empty, scene, shape, previous, usage, sourceRecordId }) => {
        if (!isCurrent()) return
        if (!eligible()) { clear(); return }
        const value: Shown = {
          ...base, text,
          ...(prefs.saveContexts && sourceRecordId && { sourceRecordId }),
          ...(scene === undefined ? {} : { scene }),
          ...(shape === undefined ? {} : { shape }),
        }
        if (settle(value)) {
          // A silent prediction can still label the last send. Never replay cached labels.
          const outcome = text !== '' ? 'ready' : empty ? 'silent' : 'failed'
          if (learning && outcome !== 'failed' && matches()) {
            pending.current = undefined
            if (previous && !usage?.cached) learnPreferences(previous.shape, previous.intent, previous.reply)
          }
          log(outcome, usage)
          // A change of focus affects the shared overlay, not the completed
          // prediction for this session. Refocusing can paint the cached result.
          if (editorHost(inputRef.current.sessionId) === host) show(value)
          else hideSuggestion(host)
        }
      }).catch(() => {
        if (settle()) {
          log('failed')
          hideSuggestion(host)
        }
      })
    }
    if (mode === 'manual') attempt()
    else timerRef.current = window.setTimeout(attempt, SETTLE_MS)
  }, [cache, clear, liveRef, snapshot])

  const requestNow = useCallback((): void => request('manual'), [request])

  const visible = useCallback((editor?: HTMLElement): boolean => {
    const live = liveRef.current
    return document.visibilityState !== 'hidden' && getPrefs().enabled && live.draft === '' && live.phase === 'plain' && !live.removed && !live.blocked && !inputRef.current.blocked
      && !inputRef.current.sessionRunning
      && shownRef.current !== null && suggestionVisible(editor ?? editorHost(inputRef.current.sessionId))
      && shownRef.current.key === snapshot().key
  }, [liveRef, snapshot])

  const recordDecision = useCallback((kind: 'accepted' | 'dismissed', key?: AcceptKey): void => {
    const shown = shownRef.current
    if (shown === null || shown.key !== snapshot().key) return
    shownRef.current = null
    const id = getPrefs().metrics && displayRef.current?.value === shown ? displayRef.current.id : undefined
    displayRef.current = null
    if (!id) return
    if (kind === 'accepted') trackInsertion(shown.sessionId, { text: shown.text, id })
    getActiveBridge()?.metric({ kind, id, ...(key === undefined ? {} : { key }) })
  }, [snapshot])

  const dismiss = useCallback((): void => {
    recordDecision('dismissed')
    dismissedKeyRef.current = snapshot().key
    clear()
  }, [clear, recordDecision, snapshot])

  const accept = useCallback((key?: AcceptKey, editor?: HTMLElement): boolean => {
    // Check at keydown time too: effects may not have processed the latest
    // conversation or settings change yet, and hidden cached text is not UI.
    const shown = shownRef.current
    if (shown === null || shown.text === '') return false
    const host = editor ?? editorHost(inputRef.current.sessionId)
    if (host === null || host !== overlayHostRef.current || !visible(host)) return false
    const actions = liveRef.current.inputActions
    focusEditor(host)
    if (typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') {
      try {
        if (!actions.insertText(shown.text, actions.captureInsertion())) return false
      } catch { return false }
    } else {
      // Legacy editors only. Respect a modern editor's refusal to edit.
      if (typeof actions.setDraft !== 'function') return false
      actions.setDraft(shown.text)
      setEditorCaret(host, shown.text.length)
    }
    // Keep the preview separate from both the actionable ghost and optional metrics.
    acceptedRef.current = shown
    recordDecision('accepted', key)
    markAccepted()
    clear()
    dismissedKeyRef.current = null
    return true
  }, [clear, liveRef, recordDecision, visible])

  useEffect(() => () => {
    forgetInsertion(input.sessionId)
    displayRef.current = null
    acceptedRef.current = null
    previewRef.current = null
  }, [input.sessionId])

  // The next reply or explicit refresh reads the latest settings. Changing
  // them must not generate another suggestion for a completed turn.
  useEffect(() => {
    let enabled = getPrefs().enabled
    const changed = (): void => {
      const prefs = getPrefs()
      if (!prefs.metrics) {
        displayRef.current = null
        forgetInsertion(inputRef.current.sessionId)
      }
      if (prefs.enabled === enabled) return
      enabled = prefs.enabled
      if (enabled) request()
      else clear()
    }
    const stopPrefs = subscribePrefs(changed)
    const stopRoute = subscribeRouteChoice(() => { snapshotRef.current = null })
    return () => { stopPrefs(); stopRoute() }
  }, [clear, request])

  useEffect(() => {
    const card = composerCard(input.sessionId)
    if (card === null) return
    const onFocusIn = (event: Event): void => {
      if (!isEditorTarget(event.target)) return
      setSessionId(inputRef.current.sessionId)
      if (!inputRef.current.sessionRunning) request()
    }
    const onEdit = (): void => { clear('typing') }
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
  }, [input.sessionId, request, clear])

  // Observe the actual turns, not only their count: edits and final node updates
  // can change the context without adding a node. Running turns are gated before
  // snapshot construction, so streaming updates never schedule model requests.
  useEffect(() => {
    const accepted = acceptedRef.current
    if (accepted && (input.draft !== accepted.text || input.sessionRunning || input.phase !== 'plain')) acceptedRef.current = null
    if (input.phase !== 'plain' || input.sessionRunning || input.blocked || liveRef.current.removed) clear()
    else if (input.draft === '') request()
    else {
      clear('typing')
      refreshPanel()
    }
  }, [input.sessionId, input.draft, input.phase,
    input.turns, input.sessionRunning, input.blocked, clear, request])

  // Readiness and foreground transitions replace startup probes and polling.
  useEffect(() => {
    const stop = subscribeActiveBridge(() => {
      previewRef.current = null
      clear()
      request()
      refreshPanel()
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

  const suggestion = (): string | undefined => visible() ? shownRef.current?.text : undefined
  const panelSuggestion = (): string | undefined => {
    const live = liveRef.current
    if (!getPrefs().enabled || live.removed || inputRef.current.sessionRunning) return
    const { key, request } = snapshot()
    if (dismissedKeyRef.current === key || request.turns.at(-1)?.role !== 'assistant') return
    const local = cache.read(key)
    if (local) return local.text
    if (previewRef.current?.key === key) return previewRef.current.text
    // Only an open panel with a draft needs this lookup. Never probe with
    // predict(): a cache miss there could invoke a model without a click.
    const bridge = getActiveBridge()
    if (!bridge || live.draft === '' || live.blocked || inputRef.current.blocked || live.phase !== 'plain') return
    const slot: { key: string; text?: string } = { key }
    previewRef.current = slot
    void bridge.cachedPrediction(request).then(text => {
      if (text && previewRef.current === slot && getActiveBridge() === bridge) {
        slot.text = text
        refreshPanel()
      }
    })
  }
  const refreshing = (): boolean => manualSession.current === inputRef.current.sessionId
  const acceptedSuggestion = (): string | undefined => {
    const accepted = acceptedRef.current
    const live = liveRef.current
    if (!accepted || live.removed || live.phase !== 'plain' || live.draft !== accepted.text
      || inputRef.current.sessionRunning || inputRef.current.sessionId !== accepted.sessionId) return
    return accepted.key === snapshot().key ? accepted.text : undefined
  }
  return { request, requestNow, clear, accept, visible, dismiss, suggestion, panelSuggestion, refreshing, acceptedSuggestion }
}
