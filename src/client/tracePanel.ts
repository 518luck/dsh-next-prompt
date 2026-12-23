/**
 * The trace panel: two tabs over the predictor's state.
 *
 *  - Settings: which model predicts, its reasoning tier, whether thinking is
 *    on, and how much of the context window the last call used. The model list
 *    and tiers are the user's own configuration, read from the host — a choice
 *    the route cannot honour is never offered.
 *  - Trace: the raw event log of the last (or in-flight) prediction.
 *
 * Vanilla DOM, like the plugin's other overlays: it is opened from a button and
 * updated by host events while it is visible.
 *
 * @module dsh-next-prompt/client/tracePanel
 */
import { getActiveBridge, type ModelChoice, type PredictStatus } from './predict.ts'
import { subscribePrefs } from './prefs.ts'
import { frameTask } from './frameTask.ts'

/** Which tab is showing. */
let tab: 'settings' | 'trace' = 'settings'
/** The route list, loaded once per open. */
let choices: readonly ModelChoice[] = []
/** The latest status. */
let status: PredictStatus | null = null
/** The session the composer is bound to (published by the entry component). */
let sessionId = ''

/**
 * Publish the current session id for panel-side lookups.
 *
 * The panel lives outside the slot component (it is a body-level popover), so
 * it cannot read the slot props; the entry publishes the id instead. Without
 * this the panel's routeInfo call carried an empty id and reported "no route
 * resolved" even though the predictor itself had resolved the route.
 * @param id - the session id, or '' when none is bound.
 */
export function setSessionId(id: string): void {
  if (sessionId !== id) resolvedKey = ''
  sessionId = id
}

/** The published session id ('' before the entry mounts). */
export function currentSessionId(): string {
  return sessionId
}

/** The active route's resolved capabilities (efforts / window). */
let routeEfforts: readonly string[] = []
let routeWindow: number | undefined
/** The panel element while open. */
let panel: HTMLDivElement | null = null
/** Repaint callback registered by the overlay (keeps DOM concerns there). */
let render: ((host: HTMLDivElement) => void) | null = null
let panelDisposers: Array<() => void> = []
const panelFrame = frameTask(() => {
  if (panel !== null && render !== null && !document.hidden) render(panel)
})

/** Merge all status/settings changes into one paint of the visible panel. */
export function refreshPanel(): void {
  if (panel !== null && !document.hidden) panelFrame.schedule()
}

/** Visibility changes suspend queued DOM work without discarding state. */
export function suspendPanel(): void {
  panelFrame.cancel()
}

/** The user's chosen prediction route (empty = follow the session). */
export interface RouteChoice {
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
}

const ROUTE_KEY = 'dsh-next-prompt.route'
let routeChoice: RouteChoice | undefined
const routeListeners = new Set<() => void>()

/** Read the persisted route override. */
export function getRouteChoice(): RouteChoice {
  if (routeChoice !== undefined) return routeChoice
  try {
    const raw = window.localStorage.getItem(ROUTE_KEY)
    if (raw === null) return (routeChoice = {})
    const parsed = JSON.parse(raw) as RouteChoice
    return (routeChoice = {
      ...(typeof parsed.provider === 'string' && parsed.provider !== '' ? { provider: parsed.provider } : {}),
      ...(typeof parsed.model === 'string' && parsed.model !== '' ? { model: parsed.model } : {}),
      ...(typeof parsed.effort === 'string' && parsed.effort !== '' ? { effort: parsed.effort } : {}),
    })
  } catch {
    return (routeChoice = {})
  }
}

/**
 * Persist a route override.
 * @param choice - the fields to store (empty string clears one).
 */
export function setRouteChoice(choice: RouteChoice): void {
  const next: RouteChoice = {
    ...(choice.provider === undefined || choice.provider === '' ? {} : { provider: choice.provider }),
    ...(choice.model === undefined || choice.model === '' ? {} : { model: choice.model }),
    ...(choice.effort === undefined || choice.effort === '' ? {} : { effort: choice.effort }),
  }
  if (JSON.stringify(getRouteChoice()) === JSON.stringify(next)) return
  routeChoice = next
  resolvedKey = ''
  try {
    window.localStorage.setItem(ROUTE_KEY, JSON.stringify(next))
  } catch {
    // Storage unavailable: the override lives for this page only.
  }
  for (const listener of [...routeListeners]) {
    try { listener() } catch { /* One subscriber must not prevent the others. */ }
  }
}

/** Notify the composer immediately when its model or reasoning tier changes. */
export function subscribeRouteChoice(listener: () => void): () => void {
  routeListeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== ROUTE_KEY && event.key !== null) return
    routeChoice = undefined
    resolvedKey = ''
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    routeListeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** The panel's root element, creating it on first use. */
export function ensurePanel(): HTMLDivElement {
  if (panel !== null) return panel
  const el = document.createElement('div')
  el.className = 'dsh-np-panel'
  panel = el
  panelDisposers = [subscribePrefs(refreshPanel), subscribeRouteChoice(refreshPanel)]
  return el
}

/** The open panel element, or null. */
export function panelNode(): HTMLDivElement | null {
  return panel
}

/** Drop the panel reference (the overlay owns removal). */
export function forgetPanel(): void {
  panelFrame.cancel()
  for (const dispose of panelDisposers) dispose()
  panelDisposers = []
  panel = null
}

/**
 * Register the renderer that owns DOM construction.
 * @param fn - paints the panel body for the current state.
 */
export function setPanelRenderer(fn: (host: HTMLDivElement) => void): void {
  render = fn
}

/** Compare wire snapshots without serializing the growing text/log payload. */
function sameStatus(left: PredictStatus | null, right: PredictStatus | null): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  const a = left as unknown as Record<string, unknown>
  const b = right as unknown as Record<string, unknown>
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'events' || key === 'efforts') continue
    if (a[key] !== b[key]) return false
  }
  if (left.events.length !== right.events.length) return false
  if (!left.events.every((event, index) => event.t === right.events[index]?.t && event.text === right.events[index]?.text)) return false
  const efforts = left.efforts ?? []
  const otherEfforts = right.efforts ?? []
  return efforts.length === otherEfforts.length && efforts.every((effort, index) => effort === otherEfforts[index])
}

/**
 * Feed new state and repaint.
 * @param next - the latest status.
 * @param list - the route list, when it just loaded.
 */
export function updatePanel(next: PredictStatus | null, list?: readonly ModelChoice[]): void {
  const previous = status
  // Merge rather than replace: the host's snapshot does not carry the route
  // facts this panel resolved on its own (efforts, window, provider/model when
  // no run has happened), and overwriting dropped them on every poll.
  if (next !== null) {
    status = {
      ...next,
      ...(routeEfforts.length > 0 ? { efforts: routeEfforts } : {}),
      ...(routeWindow === undefined ? {} : { contextWindow: routeWindow }),
      ...(next.provider === undefined && status?.provider !== undefined ? { provider: status.provider } : {}),
      ...(next.model === undefined && status?.model !== undefined ? { model: status.model } : {}),
    }
  } else if (status === null) {
    status = null
  }
  const choicesChanged = list !== undefined && choices !== list
  if (list !== undefined) choices = list
  if (!sameStatus(previous, status) || choicesChanged) refreshPanel()
}

/** The current tab. */
export function currentTab(): 'settings' | 'trace' {
  return tab
}

/**
 * Switch tabs and repaint.
 * @param next - the tab to show.
 */
export function setTab(next: 'settings' | 'trace'): void {
  if (tab === next) return
  tab = next
  refreshPanel()
}

/** The route list already loaded (empty until the first open). */
export function routeChoices(): readonly ModelChoice[] {
  return choices
}

/** The route whose capabilities are already resolved (skip repeat calls). */
let resolvedKey = ''

/** The active route's declared tiers (from routeInfo or the last prediction). */
export function activeEfforts(): readonly string[] {
  if (routeEfforts.length > 0) return routeEfforts
  return status?.efforts ?? []
}

/** The active route's context window, when known. */
export function activeWindow(): number | undefined {
  return routeWindow ?? status?.contextWindow
}

/**
 * Resolve the active route's capabilities (no prediction needed).
 * @param provider - route id; empty follows the session.
 * @param model - model id; empty follows the session.
 * @param sessionId - the session whose route answers an empty provider/model.
 */
export async function resolveRoute(provider: string, model: string, sessionId: string): Promise<void> {
  const bridge = getActiveBridge()
  if (bridge === null) {
    routeEfforts = []
    routeWindow = undefined
    return
  }
  // Reuse an already resolved route instead of repeating the host round trip.
  const key = `${provider}\u0000${model}\u0000${sessionId}`
  if (key === resolvedKey) return
  resolvedKey = key
  const info = await bridge.routeInfo(provider, model, sessionId)
  if (resolvedKey !== key) return
  routeEfforts = info?.efforts ?? []
  routeWindow = info?.contextWindow
  // Merge what the route told us into the status the panel reads: without this
  // the panel showed "未知路由 / 未指定思考档" until a full prediction ran.
  status = {
    ...(status ?? { active: false, events: [] }),
    ...(info?.provider === undefined ? {} : { provider: info.provider, sessionProvider: info.provider }),
    ...(info?.model === undefined ? {} : { model: info.model, sessionModel: info.model }),
    ...(info?.contextWindow === undefined ? {} : { contextWindow: info.contextWindow }),
    efforts: routeEfforts,
  }
  refreshPanel()
}

/** The latest status the panel has seen. */
export function panelStatus(): PredictStatus | null {
  return status
}

/** Whether the route list has been loaded (the enumeration is not free). */
let choicesLoaded = false
/** Whether a load is already in flight. */
let choicesLoading = false

/**
 * Load the route list once, then repaint.
 *
 * Enumeration walks every provider and resolves each model, so it runs at most
 * once per page: reopening the panel reuses the list instead of re-asking the
 * host (which also kept appending diagnostic events to the trace).
 * @param force - reload even when a list is already cached.
 */
export async function loadChoices(force = false): Promise<void> {
  if (choicesLoading) return
  if (choicesLoaded && !force) return
  choicesLoading = true
  try {
    const list = await (getActiveBridge()?.models() ?? Promise.resolve([]))
    choicesLoaded = true
    updatePanel(status, list)
  } finally {
    choicesLoading = false
  }
}
