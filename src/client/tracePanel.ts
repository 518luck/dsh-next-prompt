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
 * @module dsh-next-suggestion/client/tracePanel
 */
import { DEFAULT_SETTINGS } from '../config.ts'
import { getActiveBridge, type ModelChoice, type PredictBridge, type PredictStatus, type RouteInfo } from './predict.ts'
import { subscribeLearning, subscribePrefs } from './prefs.ts'
import { frameTask } from './frameTask.ts'
import { sameEvents } from './traceRows.ts'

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
let settingsDirty = false
let panelDisposers: Array<() => void> = []
const panelFrame = frameTask(() => {
  if (document.hidden) return
  if (panel !== null && render !== null) render(panel)
  if (settingsDirty) {
    settingsDirty = false
    for (const update of settingsViews) update()
  }
})

/** Merge all status/settings changes into one paint of the visible panel. */
export function refreshPanel(): void {
  if ((panel !== null || settingsDirty) && !document.hidden) panelFrame.schedule()
}

/** Composer edits and trace frames don't change the settings controls. */
function refreshControls(): void {
  settingsDirty = settingsViews.size > 0
  refreshPanel()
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

const ROUTE_KEY = 'dsh-next-suggestion.route'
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
    if (!settingsViews.size) settingsDirty = false
    releaseControls()
  }
}

function watchControls(): void {
  if (panelDisposers.length) return
  let previous = getRouteChoice()
  panelDisposers = [subscribePrefs(refreshControls), subscribeLearning(refreshControls), subscribeRouteChoice(() => {
    const route = getRouteChoice()
    if (route.provider !== previous.provider || route.model !== previous.model) void resolveRoute()
    previous = route
    refreshControls()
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

/** Settings can fall back to session/route metadata from the last run. */
function sameRoute(a: PredictStatus | null, b: PredictStatus | null): boolean {
  const x = a?.efforts
  const y = b?.efforts
  return a?.sessionProvider === b?.sessionProvider && a?.sessionModel === b?.sessionModel
    && a?.provider === b?.provider && a?.model === b?.model
    && (x === y || (!!x && x.length === y?.length && x.every((value, i) => value === y[i])))
}

/** Compare just what the compact prediction view displays. */
function sameSummary(a: PredictStatus, b: PredictStatus): boolean {
  return a.active === b.active && a.error === b.error && a.output === b.output && a.empty === b.empty
    && a.provider === b.provider && a.model === b.model
    && a.usage?.elapsedMs === b.usage?.elapsedMs && a.usage?.cached === b.usage?.cached
}

function sameUsage(a: PredictStatus['usage'], b: PredictStatus['usage']): boolean {
  if (a === b) return true
  if (!a || !b) return false
  let key: keyof typeof a
  for (key in a) if (a[key] !== b[key]) return false
  for (key in b) if (b[key] !== a[key]) return false
  return true
}

function sameTrace(a: PredictStatus, b: PredictStatus): boolean {
  return a.reasoning === b.reasoning && a.effort === b.effort && a.startedAt === b.startedAt
    && a.scene === b.scene && a.shape === b.shape && a.intent === b.intent
    && a.learningSamples?.style === b.learningSamples?.style && a.learningSamples?.intent === b.learningSamples?.intent
    && a.inputTokens === b.inputTokens && a.contextWindow === b.contextWindow
    && sameUsage(a.usage, b.usage) && sameEvents(a.events, b.events)
}

/** The host observes runs across sessions. Show only the bound conversation. */
export function updatePanel(next: PredictStatus | null): void {
  if (next?.sessionId && sessionId && next.sessionId !== sessionId) {
    // Only the newest host run publishes frames. Once another session takes
    // over, our pending run won't send a final frame to this observer.
    if (!status?.active) return
    next = null
  }
  const previous = status
  if (previous === next) return
  status = next
  if (settingsViews.size && !sameRoute(previous, next)) return refreshControls()
  if (!panel) return
  if (previous && next && sameSummary(previous, next) && (tab !== 'trace' || sameTrace(previous, next))) return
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
  refreshControls()
  const bridge = getActiveBridge()
  if (bridge === null) return
  const { provider = '', model = '' } = getRouteChoice()
  const info = await bridge.routeInfo(provider, model, sessionId)
  if (revision !== routeRevision || bridge !== getActiveBridge()) return
  routeInfo = info
  refreshControls()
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
    refreshControls()
  })
}
