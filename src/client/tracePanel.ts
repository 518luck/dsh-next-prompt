/**
 * The prediction panel: settings, learned preferences and call trace.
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
import { DEFAULT_SETTINGS } from '../config.ts'
import { getActiveBridge, type ModelChoice, type PredictBridge, type PredictStatus, type RouteInfo } from './predict.ts'
import { subscribeLearning, subscribePrefs } from './prefs.ts'
import { frameTask } from './frameTask.ts'

/** Which tab is showing. */
export type PanelTab = 'prediction' | 'trace'
let tab: PanelTab = 'prediction'
/** The latest prediction and the settings for the next one are independent. */
let status: PredictStatus | null = null
let routeInfo: RouteInfo | null = null
let routeRevision = 0
let sessionId = ''
let choices: readonly ModelChoice[] = []
const modelLists = new WeakMap<PredictBridge, Promise<readonly ModelChoice[]>>()

/** The observation stream describes past runs. Only the composer owns live edits. */
interface PanelComposer {
  canRequest: boolean
  readonly draft: string
  running: boolean
  suggestion(): string | undefined
  refreshing(): boolean
  acceptedSuggestion(): string | undefined
  requestNow(): void
}
const composers = new Map<string, PanelComposer>()

export function bindPanelComposer(id: string, controls: PanelComposer): () => void {
  composers.set(id, controls)
  if (id === sessionId) refreshPanel()
  return () => {
    if (composers.get(id) !== controls) return
    composers.delete(id)
    if (id === sessionId) refreshPanel()
  }
}

export function panelComposer(): PanelComposer | undefined {
  return composers.get(sessionId)
}

/** Called when the composer switches session or selects another session model. */
export function setSessionId(id: string): void {
  if (sessionId !== id) status = null
  sessionId = id
  if (panel !== null) panel.dataset.npSession = id
  if (panel || settingsViews.size) void resolveRoute()
}

/** The panel element while open. */
let panel: HTMLDivElement | null = null
/** Repaint callback registered by the overlay (keeps DOM concerns there). */
let render: ((host: HTMLDivElement) => void) | null = null
const settingsViews = new Set<() => void>()
let panelDisposers: Array<() => void> = []
const panelFrame = frameTask(() => {
  if (document.hidden) return
  if (panel !== null && render !== null) render(panel)
  for (const update of settingsViews) update()
})

/** Merge all status/settings changes into one paint of the visible panel. */
export function refreshPanel(): void {
  if ((panel !== null || settingsViews.size) && !document.hidden) panelFrame.schedule()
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
    const parsed: RouteChoice = raw === null ? DEFAULT_SETTINGS : JSON.parse(raw)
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
  el.dataset.npSession = sessionId
  panel = el
  tab = 'prediction'
  watchControls()
  void resolveRoute()
  return el
}

/** DSH can mount settings without an active conversation or an open popup. */
export function watchSettings(update: () => void): () => void {
  settingsViews.add(update)
  watchControls()
  loadPanelRoutes()
  update()
  return () => {
    settingsViews.delete(update)
    releaseControls()
  }
}

function watchControls(): void {
  if (panelDisposers.length) return
  let previous = getRouteChoice()
  panelDisposers = [subscribePrefs(refreshPanel), subscribeLearning(refreshPanel), subscribeRouteChoice(() => {
    const route = getRouteChoice()
    if (route.provider !== previous.provider || route.model !== previous.model) void resolveRoute()
    previous = route
    refreshPanel()
  })]
}

/** The open panel element, or null. */
export function panelNode(): HTMLDivElement | null {
  return panel
}

/** Drop the panel reference (the overlay owns removal). */
export function forgetPanel(): void {
  panel = null
  releaseControls()
}

function releaseControls(): void {
  if (panel || settingsViews.size) return
  panelFrame.cancel()
  routeRevision++
  for (const dispose of panelDisposers) dispose()
  panelDisposers = []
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
    if (key === 'usage' && left.usage && right.usage) {
      const fields = new Set([...Object.keys(left.usage), ...Object.keys(right.usage)]) as Set<keyof typeof left.usage>
      for (const field of fields) if (left.usage[field] !== right.usage[field]) return false
    } else if (a[key] !== b[key]) return false
  }
  if (left.events.length !== right.events.length) return false
  if (!left.events.every((event, index) => event.t === right.events[index]?.t && event.text === right.events[index]?.text)) return false
  const efforts = left.efforts ?? []
  const otherEfforts = right.efforts ?? []
  return efforts.length === otherEfforts.length && efforts.every((effort, index) => effort === otherEfforts[index])
}

/** The host observes runs across sessions. Show only the bound conversation. */
export function updatePanel(next: PredictStatus | null): void {
  if (next?.sessionId && sessionId && next.sessionId !== sessionId) {
    // Only the newest host run publishes frames. Once another session takes
    // over, our pending run won't send a final frame to this observer.
    if (!status?.active) return
    next = null
  }
  if (sameStatus(status, next)) return
  status = next
  refreshPanel()
}

/** The current tab. */
export function currentTab(): PanelTab {
  return tab
}

/**
 * Switch tabs and repaint.
 * @param next - the tab to show.
 */
export function setTab(next: PanelTab): void {
  if (tab === next) return
  tab = next
  refreshPanel()
}

/** The route list already loaded (empty until the first open). */
export function routeChoices(): readonly ModelChoice[] {
  return choices
}

/** Route metadata for the settings controls, independent of the last run. */
export function panelRoute(): RouteInfo | null {
  return routeInfo
}

/** Resolve on open and on model changes, including storage events from other tabs. */
async function resolveRoute(): Promise<void> {
  const revision = ++routeRevision
  routeInfo = null
  refreshPanel()
  const bridge = getActiveBridge()
  if (bridge === null) return
  const { provider = '', model = '' } = getRouteChoice()
  const info = await bridge.routeInfo(provider, model, sessionId)
  if (revision !== routeRevision || bridge !== getActiveBridge()) return
  routeInfo = info
  refreshPanel()
}

/** The latest status the panel has seen. */
export function panelStatus(): PredictStatus | null {
  return status
}

/** Share expensive enumeration per bridge, and retry empty/failed loads on reopen. */
export function loadPanelRoutes(): void {
  if (!panel && !settingsViews.size) return
  choices = []
  void resolveRoute()
  const bridge = getActiveBridge()
  if (bridge === null || !settingsViews.size) return
  let pending = modelLists.get(bridge)
  if (pending === undefined) {
    pending = bridge.models().catch(() => [])
    modelLists.set(bridge, pending)
  }
  void pending.then((list) => {
    if (list.length === 0) modelLists.delete(bridge)
    if (bridge !== getActiveBridge() || !settingsViews.size) return
    choices = list
    refreshPanel()
  })
}
