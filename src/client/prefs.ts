/**
 * Browser settings live in localStorage. Learning is a read-only projection of
 * the current host's storageDomain stream and is never saved by this module.
 *
 * @module dsh-next-suggestion/client/prefs
 */

import { DEFAULT_SETTINGS, hintOverride, type PreferenceHints } from '../config.ts'
import type { ReplyKind } from './learning.ts'
import type { PredictBridge } from './predict.ts'
import { sample, summarizeLearning, type LearningChange, type LearningFrame } from '../learningState.ts'

/** The user-facing settings of this plugin. */
export interface PluginPrefs {
  /**
   * Predict the user's next message when the composer is empty and the turn
   * has ended, and ghost it. Long conversations can need extra summary calls.
   */
  enabled: boolean
  /** Show the accept hint next to the ghost until the first acceptance. */
  showHint: boolean
  /** Sampling temperature for the prediction call (0 = repeatable, 1 = varied). */
  temperature: number
  /**
   * Full system prompt replacement. Empty means "use the built-in prompt", so
   * an untouched profile still receives prompt updates from the plugin.
   */
  promptOverride: string
  /** Read-only local backup of an incompatible pre-YAML prompt. */
  legacyPrompt: string
  /** Optional imported wording. Learned values remain in the host's storageDomain. */
  preferenceHints: PreferenceHints | null
  /** Local counters contain no message text by default. */
  metrics: boolean
  /** Separately allow the host to save completed prediction inputs and suggestions. */
  saveContexts: boolean
  /** Host-managed fields. Never restored from browser storage. */
  personalize: boolean
  learningStatus: LearningFrame['status'] | 'failed'
  /** ↑/↓ recall the prompts submitted in this session. */
  promptHistory: boolean
  /** Keep one global prompt-history ring across sessions (localStorage). */
  globalHistory: boolean
}

const STORAGE_KEY = 'dsh-next-suggestion.prefs'
/** Stored shape version. */
const STORE_VERSION = 6
const DEFAULTS: PluginPrefs = {
  enabled: true,
  // The accept hint is opt-in: the ghost should read as the composer's own
  // placeholder, not as plugin chrome.
  showHint: false,
  temperature: DEFAULT_SETTINGS.temperature,
  promptOverride: '',
  legacyPrompt: '',
  preferenceHints: null,
  // On by default because it is the only real signal this feature can be
  // judged by; it stays on this machine.
  metrics: true,
  saveContexts: false,
  personalize: false,
  learningStatus: 'loading',
  promptHistory: true,
  globalHistory: false,
}

/** Current prefs; replaced on every setPref (stable snapshot identity). */
let persisted = readStorage()
let prefs: PluginPrefs = load(persisted)
const listeners = new Set<() => void>()

/** Normalize one stored boolean. */
function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** Normalize one stored number within a sane range. */
function num(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.NaN
  return Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : fallback
}

/** The v3 editor used JSON. Versions 4 and 5 could also copy that template forward. */
function loadPrompt(version: unknown, data: Record<string, unknown>) {
  const prompt = typeof data.promptOverride === 'string' ? data.promptOverride : ''
  const backup = typeof data.legacyPrompt === 'string' ? data.legacyPrompt : ''
  const oldFormat = (typeof version !== 'number' || version < STORE_VERSION) && (
    prompt.includes('OUTPUT STRICT JSON ONLY')
    || (prompt.includes('"candidates"') && prompt.includes('"selected"')))
  if (prompt && !oldFormat) return { promptOverride: prompt, legacyPrompt: backup }

  // Recover only the separate instruction the old migration appended. Keep
  // arbitrary edits available locally without sending the old output contract.
  const marker = '\n\nAdditional instruction from the user:\n'
  const extra = prompt.includes(marker) ? prompt.slice(prompt.indexOf(marker) + marker.length).trim()
    : typeof data.promptExtra === 'string' ? data.promptExtra.trim() : ''
  return {
    promptOverride: extra ? `${DEFAULT_SETTINGS.prompt.trim()}\n\n${extra}` : '',
    legacyPrompt: prompt || backup,
  }
}

function readStorage(): string | null | undefined {
  try { return window.localStorage.getItem(STORAGE_KEY) }
  catch { return undefined }
}

/** Read the stored prefs, falling back to defaults on any problem. */
function load(raw: string | null | undefined): PluginPrefs {
  try {
    if (raw == null) return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as { version?: unknown; data?: Record<string, unknown> }
    const data = parsed?.data ?? {}
    return {
      enabled: bool(data.enabled, DEFAULTS.enabled),
      showHint: bool(data.showHint, DEFAULTS.showHint),
      temperature: num(data.temperature, DEFAULTS.temperature),
      ...loadPrompt(parsed?.version, data),
      preferenceHints: hintOverride(data.preferenceHints),
      metrics: bool(data.metrics, DEFAULTS.metrics),
      // Consent for the old decision excerpts does not cover full prediction records.
      saveContexts: data.metrics !== false && data.saveContexts === true,
      personalize: false,
      learningStatus: 'loading',
      promptHistory: bool(data.promptHistory, DEFAULTS.promptHistory),
      globalHistory: bool(data.globalHistory, DEFAULTS.globalHistory),
    }
  } catch {
    return { ...DEFAULTS }
  }
}

/** Merge only browser-owned fields. The host stream owns learning state. */
function syncStorage(): boolean {
  const raw = readStorage()
  if (raw === undefined || raw === persisted) return false
  persisted = raw
  prefs = { ...load(raw), personalize: prefs.personalize, learningStatus: prefs.learningStatus }
  return true
}

function onStorage(event: StorageEvent): void {
  if ((event.key === STORAGE_KEY || event.key === null) && syncStorage()) notify()
}

/** Persist the current prefs. */
function save(): void {
  try {
    const { personalize: _enabled, learningStatus: _status, ...data } = prefs
    const raw = JSON.stringify({ version: STORE_VERSION, data })
    window.localStorage.setItem(STORAGE_KEY, raw)
    persisted = raw
  } catch {
    // Storage unavailable: settings live for this page only.
  }
}

/** The current prefs (reference-stable between writes). */
export function getPrefs(): PluginPrefs {
  return prefs
}

/** The learning switch changes only after the host confirms persistence. */
export function setPref<K extends Exclude<keyof PluginPrefs, 'learningStatus' | 'legacyPrompt'>>(key: K, value: PluginPrefs[K]): void {
  if (key === 'personalize') {
    if (prefs[key] !== value) sendLearning({ kind: 'enable', enabled: value === true })
    return
  }
  // A sibling window may have revoked capture before its storage event arrives.
  const changed = syncStorage()
  if (prefs[key] === value) {
    if (changed) notify()
    return
  }
  prefs = { ...prefs, [key]: value }
  if (!prefs.metrics) prefs.saveContexts = false
  save()
  notify()
}

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // One faulty listener must not starve the others.
    }
  }
}

/**
 * Subscribe to preference changes.
 * @param listener - invoked after every write.
 * @returns the unsubscribe disposer.
 */
export function subscribePrefs(listener: () => void): () => void {
  if (!listeners.size && typeof window !== 'undefined') {
    window.addEventListener?.('storage', onStorage)
    syncStorage()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size && typeof window !== 'undefined') window.removeEventListener?.('storage', onStorage)
  }
}

type LearningBridge = Pick<PredictBridge, 'observeLearning' | 'updateLearning'>
let active: LearningBridge | undefined
let summary: ReturnType<typeof summarizeLearning> | undefined
const learningListeners = new Set<() => void>()

function receive(frame: LearningFrame): void {
  const state = frame.status === 'ready' ? frame.state : undefined
  const enabled = state?.enabled === true
  summary = state?.enabled ? summarizeLearning(state) : undefined
  if (prefs.personalize !== enabled || prefs.learningStatus !== frame.status) {
    prefs = { ...prefs, personalize: enabled, learningStatus: frame.status }
    notify()
  }
  for (const listener of learningListeners) listener()
}

/** One subscription per plugin instance, independent of panel visibility. */
export function connectLearning(bridge: LearningBridge): () => void {
  const controller = new AbortController()
  active = bridge
  receive({ status: 'loading' })
  void (async () => {
    try {
      for await (const frame of bridge.observeLearning(controller.signal)) {
        if (controller.signal.aborted || active !== bridge) return
        receive(frame)
      }
    } catch { /* A disconnected host cannot confirm learning state. */ }
    if (!controller.signal.aborted && active === bridge) receive({ status: 'unavailable' })
  })()
  return () => {
    controller.abort()
    if (active === bridge) {
      active = undefined
      receive({ status: 'unavailable' })
    }
  }
}

function sendLearning(change: LearningChange): void {
  const bridge = active
  if (!bridge || prefs.learningStatus === 'loading' || prefs.learningStatus === 'unavailable') return
  void bridge.updateLearning(change).catch(() => false).then(saved => {
    if (bridge === active && !saved && prefs.learningStatus !== 'unavailable') {
      prefs = { ...prefs, learningStatus: 'failed' }
      notify()
    }
  })
}

export function learningSummary() { return summary }

export function learnPreferences(shape?: string, intent?: string, reply?: ReplyKind): void {
  if (!prefs.personalize) return
  const change = sample(shape, intent, reply)
  if (change) sendLearning(change)
}

export function subscribeLearning(listener: () => void): () => void {
  learningListeners.add(listener)
  return () => { learningListeners.delete(listener) }
}
