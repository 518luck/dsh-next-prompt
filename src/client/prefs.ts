/**
 * Client-side preferences for dsh-next-prompt (minimal copy).
 *
 * A tiny observable store backed by localStorage: listeners subscribe via
 * {@link subscribePrefs}, snapshots stay reference-stable until {@link setPref}
 * replaces the object.
 *
 * @module dsh-next-prompt/client/prefs
 */

import { DEFAULT_PROMPT } from '../prompt.ts'

/** Copy behavior on text selection. */
export type CopyMode = 'toolbar' | 'auto'

/** The user-facing settings of this plugin. */
export interface PluginPrefs {
  /**
   * Predict the user's next message when the composer is empty and the turn
   * has ended, and ghost it. Costs one small model call per prediction.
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
  /**
   * Append →/Esc decisions (with the transcript tail and the candidate) to
   * the local log at ~/.dsh/dsh-next-prompt/metrics.jsonl. Local only, never
   * uploaded; off means nothing is written.
   */
  metrics: boolean
  /** ↑/↓ recall the prompts submitted in this session. */
  promptHistory: boolean
  /** Keep one global prompt-history ring across sessions (localStorage). */
  globalHistory: boolean
  /** Right-click on the composer editor pastes the clipboard directly. */
  rightClickPaste: boolean
  /**
   * How a selection copies: 'toolbar' shows an explicit copy button above the
   * selection (the safe default — nothing writes the system clipboard until
   * the user clicks); 'auto' copies the selection directly (terminal-style,
   * floods clipboard history).
   */
  copyMode: CopyMode
}

const STORAGE_KEY = 'dsh-next-prompt.prefs'
/** Stored shape version. */
const STORE_VERSION = 3
const DEFAULTS: PluginPrefs = {
  enabled: true,
  // The accept hint is opt-in: the ghost should read as the composer's own
  // placeholder, not as plugin chrome.
  showHint: false,
  temperature: 0.5,
  promptOverride: '',
  // On by default because it is the only real signal this feature can be
  // judged by; it stays on this machine.
  metrics: true,
  promptHistory: true,
  globalHistory: false,
  rightClickPaste: true,
  copyMode: 'toolbar',
}

/** Current prefs; replaced on every setPref (stable snapshot identity). */
let prefs: PluginPrefs = load()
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

/** Normalize one stored string. */
function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

/** Normalize one stored copy mode. */
function copyModeOf(value: unknown, fallback: CopyMode): CopyMode {
  return value === 'auto' || value === 'toolbar' ? value : fallback
}

/**
 * Carry an old "extra instruction" value into the full-override model.
 *
 * The old setting was appended to the built-in prompt; it is now a full
 * replacement, so the migrated value is the built-in prompt plus that text.
 * @param data - the stored preference object.
 * @returns the migrated override, or '' for the built-in prompt.
 */
function migrateExtra(data: Record<string, unknown>): string {
  const legacy = str(data.promptExtra, '').trim()
  return legacy === '' ? '' : `${DEFAULT_PROMPT}\n\nAdditional instruction from the user:\n${legacy}`
}

/** Read the stored prefs, falling back to defaults on any problem. */
function load(): PluginPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as { version?: unknown; data?: Record<string, unknown> }
    const data = parsed?.data ?? {}
    return {
      enabled: bool(data.enabled, DEFAULTS.enabled),
      showHint: bool(data.showHint, DEFAULTS.showHint),
      temperature: num(data.temperature, DEFAULTS.temperature),
      promptOverride: str(data.promptOverride, migrateExtra(data)),
      metrics: bool(data.metrics, DEFAULTS.metrics),
      promptHistory: bool(data.promptHistory, DEFAULTS.promptHistory),
      globalHistory: bool(data.globalHistory, DEFAULTS.globalHistory),
      rightClickPaste: bool(data.rightClickPaste, DEFAULTS.rightClickPaste),
      copyMode: copyModeOf(data.copyMode, DEFAULTS.copyMode),
    }
  } catch {
    return { ...DEFAULTS }
  }
}

/** Persist the current prefs. */
function save(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STORE_VERSION, data: prefs }))
  } catch {
    // Storage unavailable: settings live for this page only.
  }
}

/** The current prefs (reference-stable between writes). */
export function getPrefs(): PluginPrefs {
  return prefs
}

/**
 * Replace one preference and notify subscribers.
 * @param patch - the fields to change.
 */
export function setPref<K extends keyof PluginPrefs>(key: K, value: PluginPrefs[K]): void {
  if (prefs[key] === value) return
  prefs = { ...prefs, [key]: value }
  save()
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
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
