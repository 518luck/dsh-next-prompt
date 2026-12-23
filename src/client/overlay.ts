/**
 * The prediction overlay: the predicted next message, ghosted in the empty
 * composer with an accept hint, plus the trace popover.
 *
 * Vanilla DOM (like the plugin's other overlays) so it can be driven from event
 * handlers without re-rendering the composer. Everything here is event driven:
 * a ResizeObserver plus window/document events replace the 250ms polling the
 * previous implementation used (a module-level interval survives module
 * reloads and stacks across windows — the leak this design avoids).
 *
 * @module dsh-next-prompt/client/overlay
 */
import { COMPOSER_CARD, editorHost, editorText } from './editor.ts'
import { getActiveBridge, subscribeActiveBridge, type PredictStatus } from './predict.ts'
import {
  currentSessionId, ensurePanel, forgetPanel, getRouteChoice, loadChoices, resolveRoute,
  refreshPanel, setPanelRenderer, suspendPanel, updatePanel,
} from './tracePanel.ts'
import { paintPanel } from './tracePanelView.ts'
import { getPrefs, setPref, subscribePrefs } from './prefs.ts'
import { T } from './i18n.ts'
import { frameTask } from './frameTask.ts'

const CLASS = 'dsh-np-suggest'
/** The composer's own placeholder ("描述你想要构建的内容…"). */
const PLACEHOLDER = '[data-composer-placeholder], [class*="placeholder"]'

/** A focused modal: while one is open the composer is covered and the ghost must not float over it. */
export const DIALOG_SURFACE = '[role="dialog"], [role="alertdialog"], dialog'

/** Is a modal dialog currently mounted in the page? */
export function dialogOpen(): boolean {
  return document.querySelector(DIALOG_SURFACE) !== null
}
let node: HTMLDivElement | null = null
let textNode: HTMLSpanElement | null = null
let hintNode: HTMLSpanElement | null = null
let placeholderCard: HTMLElement | null = null
let bridgeDisposer: (() => void) | null = null
let prefsDisposer: (() => void) | null = null
/** Watches for a dialog mounting over the composer; released in disposeOverlay. */
let dialogObserver: MutationObserver | null = null
let layoutNeedsMeasure = false
const layoutFrame = frameTask(() => {
  if (document.hidden) return
  const measure = layoutNeedsMeasure
  layoutNeedsMeasure = false
  if (traceNode !== null) placeTrace(traceNode)
  repaint(measure)
})
interface Geometry {
  readonly host: HTMLElement
  readonly rawWidth: number
  readonly width: number
  readonly padLeft: number
  readonly padTop: number
  readonly line: number
  readonly font: string
  readonly spacing: string
  readonly hint: string
  readonly text: string
  readonly needed: number
}
let geometry: Geometry | null = null
function styleValue(el: HTMLElement, property: 'left' | 'top' | 'width' | 'height' | 'font' | 'letterSpacing' | 'lineHeight' | 'fontSize' | 'minHeight', value: string): boolean {
  if (el.style[property] === value) return false
  el.style[property] = value
  return true
}
/** Placeholders hidden for the current overlay, with their previous inline value. */
let hiddenPlaceholders: Array<{ el: HTMLElement; prev: string }> = []
/** What is on screen right now, so a layout change can repaint it. */
let current: Painted | null = null
/** Host currently grown by the ghost, with its previous inline min-height. */
let grown: { host: HTMLElement; prev: string; resting: number } | null = null
/** Layout observer for the overlay's lifetime. */
let layoutObserver: ResizeObserver | null = null
/** Document-level listeners registered by {@link installStyle}, for disposal. */
let installed = false

/** One painted suggestion. */
interface Painted {
  readonly text: string
  readonly hint: string
  readonly host: HTMLElement
  readonly hidePlaceholder: boolean
  /** Informational copy (a request is in flight): dimmed, never hints a key. */
  readonly pending?: boolean
  /** When the pending line went up; drives the elapsed counter. */
  readonly startedAt?: number
}

// ---- trace popover ----

/** The popover element, or null when closed. */
let traceNode: HTMLDivElement | null = null
/** The latest host status, retained while the panel is closed. */
let traceStatus: PredictStatus | null = null
let traceIterator: AsyncIterator<PredictStatus> | null = null
/** Cancels the in-flight subscription when the panel closes. */
let traceAbort: AbortController | null = null
/** Listeners owned by the open popover, released when it closes. */
let traceDisposers: Array<() => void> = []

/**
 * Record the first acceptance by turning the hint switch off.
 *
 * The switch itself is the only source of truth for the hint: an invisible
 * "already accepted" flag made re-enabling it a no-op, which reads as a dead
 * setting. Writing the pref means the settings page shows what the composer
 * actually does.
 */
export function markAccepted(): void {
  if (!getPrefs().showHint) return
  setPref('showHint', false)
}

/** Repaint the trace popover from the latest status. */
function paintTrace(): void {
  if (traceNode === null) return
  updatePanel(traceStatus)
  // The panel has a fixed size, so its position is settled at open time; only
  // a viewport change needs to move it (handled by onViewportChange).
}

/** Toggle the trace popover next to the composer. */
function toggleTrace(): void {
  if (traceNode !== null) {
    // Closing the popover releases its observation stream.
    closeTrace()
    return
  }
  const el = ensurePanel()
  setPanelRenderer(paintPanel)
  el.className = 'dsh-np-trace'
  document.body.appendChild(el)
  traceNode = el
  placeTrace(el)
  // The panel needs the route's tiers before any prediction has run: resolve
  // them now (and again whenever the model dropdown changes).
  const route = getRouteChoice()
  // Empty provider/model means "follow the session": the host resolves it from
  // the session id, so the panel still shows the real tiers before any run.
  void resolveRoute(
    route.provider ?? '',
    route.model ?? '',
    currentSessionId() || (traceStatus?.sessionId ?? ''),
  )
  void loadChoices()
  refreshPanel()
  // Outside click and Escape both close the popover and its subscription.
  // Registered here (not at module load) so it lives exactly as
  // long as the popover does.
  const onPointerDown = (event: Event): void => {
    if (traceNode === null) return
    if (event.target instanceof Node && traceNode.contains(event.target)) return
    closeTrace()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    closeTrace()
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('keydown', onKeyDown, true)
  traceDisposers = [
    () => { document.removeEventListener('pointerdown', onPointerDown, true) },
    () => { document.removeEventListener('keydown', onKeyDown, true) },
  ]
}

/**
 * Position the popover against its trigger button.
 *
 * Anchored like the harness's own panels: left edges line up with the button
 * and the panel opens upward (the composer sits at the bottom, so up is the
 * direction with room). Taller than the space above, it opens downward rather
 * than being clipped.
 * @param el - the popover element, already in the document.
 */
function placeTrace(el: HTMLDivElement): void {
  const GAP = 8
  const button = document.querySelector<HTMLElement>('.dsh-np-trace-trigger')
  const anchor = button?.getBoundingClientRect()
  const width = Math.min(480, window.innerWidth - 16)
  styleValue(el, 'width', `${width}px`)
  const height = el.offsetHeight || 240
  const left = anchor === undefined
    ? 16
    : Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))
  const above = anchor === undefined ? window.innerHeight - height - GAP : anchor.top - height - GAP
  const below = anchor === undefined ? 16 : anchor.bottom + GAP
  const top = above >= 8 ? above : Math.min(below, window.innerHeight - height - 8)
  styleValue(el, 'left', `${left}px`)
  styleValue(el, 'top', `${Math.max(8, top)}px`)
}

/** Close the popover and end its subscription (idempotent). */
function closeTrace(): void {
  for (const dispose of traceDisposers) dispose()
  traceDisposers = []
  if (traceNode !== null) {
    traceNode.remove()
    traceNode = null
  }
  forgetPanel()
  stopTraceStream()
  if (node === null) {
    layoutFrame.cancel()
    layoutNeedsMeasure = false
  }
}

/** Observe only while the panel is visible; the opening frame is its snapshot. */
function startTraceStream(): void {
  if (traceAbort !== null || traceNode === null || document.hidden) return
  const bridge = getActiveBridge()
  if (bridge === null) return
  const owner = traceNode
  const abort = new AbortController()
  const iterator = bridge.observe(abort.signal)[Symbol.asyncIterator]()
  traceAbort = abort
  traceIterator = iterator
  void (async () => {
    try {
      while (!abort.signal.aborted) {
        const frame = await iterator.next()
        if (frame.done || abort.signal.aborted || traceAbort !== abort || traceNode !== owner || document.hidden) break
        traceStatus = frame.value
        paintTrace()
      }
    } catch {
      // A broken stream leaves the last frame visible; opening again retries.
    } finally {
      if (traceAbort === abort) {
        traceAbort = null
        traceIterator = null
      }
    }
  })()
}

/** Abort the Remote subscription immediately, including an idle pending next(). */
function stopTraceStream(): void {
  const abort = traceAbort
  const iterator = traceIterator
  traceAbort = null
  traceIterator = null
  abort?.abort()
  if (iterator?.return !== undefined) void iterator.return().catch(() => {})
}

// ---- geometry ----

/** The editor's content box plus its line height, or null when unmeasurable. */
function editorBox(host: HTMLElement): { left: number; top: number; width: number; rawWidth: number; height: number; line: number; pads: number; padLeft: number; padTop: number } | null {
  const rect = host.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const style = window.getComputedStyle(host)
  const pad = (side: string): number => Number.parseFloat(style.getPropertyValue(side)) || 0
  const fontSize = Number.parseFloat(style.fontSize) || 14
  const rawLine = Number.parseFloat(style.lineHeight)
  const line = Number.isFinite(rawLine) && rawLine > 0 ? rawLine : fontSize * 1.5
  const padY = pad('padding-top') + pad('padding-bottom')
  return {
    rawWidth: rect.width, padLeft: pad('padding-left'), padTop: pad('padding-top'),
    left: rect.left + pad('padding-left'),
    top: rect.top + pad('padding-top'),
    width: Math.max(40, rect.width - pad('padding-left') - pad('padding-right')),
    height: Math.max(line, rect.height - padY),
    line,
    pads: padY,
  }
}

/**
 * Enlarge (or keep) the host editor so its content box fits `contentHeight`.
 *
 * The resting content height is captured once per growth episode: re-measuring
 * it requires collapsing the editor, which a repaint would do repeatedly.
 * @param host - the editor element to grow.
 * @param contentHeight - the content-box height needed, in px.
 * @param resting - the ungrown content-box height.
 */
function growHost(host: HTMLElement, contentHeight: number, resting: number): boolean {
  if (grown === null || grown.host !== host) {
    if (grown !== null && grown.host.isConnected) grown.host.style.minHeight = grown.prev
    grown = { host, prev: host.style.minHeight, resting }
  }
  return styleValue(host, 'minHeight', `${Math.ceil(contentHeight)}px`)
}

/** Undo any growth. */
function ungrowHost(): boolean {
  if (grown === null) return false
  const changed = grown.host.isConnected && styleValue(grown.host, 'minHeight', grown.prev)
  grown = null
  return changed
}

/** Hide the composer placeholder (inline + via the card class for re-renders). */
function hidePlaceholders(host: HTMLElement): void {
  const card = host.closest<HTMLElement>(COMPOSER_CARD)
  if (placeholderCard !== null && placeholderCard !== card) restorePlaceholders()
  placeholderCard = card
  card?.classList.add(`${CLASS}-active`)
  for (const el of card?.querySelectorAll<HTMLElement>(PLACEHOLDER) ?? []) {
    if (el.style.visibility === 'hidden') continue
    hiddenPlaceholders.push({ el, prev: el.style.visibility })
    el.style.visibility = 'hidden'
  }
}

/** Restore every placeholder this overlay hid. */
function restorePlaceholders(): void {
  placeholderCard?.classList.remove(`${CLASS}-active`)
  placeholderCard = null
  for (const { el, prev } of hiddenPlaceholders) el.style.visibility = prev
  hiddenPlaceholders = []
}

/** Create the overlay style tag once. */
function ensureStyle(): void {
  const css = [
    // Layer budget: above the composer (z-index 7–9) but below the harness's
    // floating surfaces (menus 1100, modal overlays 1000, toasts/dialogs 2000+).
    // A "near-max" z-index here used to paint the ghost over the model/effort
    // menu whenever a long prediction wrapped beneath it, which read as the
    // menu turning translucent.
    `.${CLASS}{position:fixed;z-index:800;pointer-events:none;overflow:hidden;`,
    'white-space:pre-wrap;word-break:break-word;}',
    `.${CLASS} .dsh-np-text{color:var(--dsw-alias-label-primary);opacity:.42;}`,
    `.${CLASS} .dsh-np-hint{color:var(--dsw-alias-label-primary);opacity:.3;}`,
    `.${CLASS}--clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;}`,
    `.dsh-np-trace-button{position:fixed;z-index:2147483002;cursor:pointer;`,
    'border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:0 6px;',
    'font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);',
    'background:var(--dsw-alias-bg-layer-2);}',
    '.dsh-np-trace-button:hover{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);}',
    // A FIXED box: the panel must never resize with its content, or opening it
    // shoves the composer around while the trace streams in.
    // One surface, like the harness's own panels: a solid menu background on
    // the popover itself, and rows that differ only by spacing. Nesting a card
    // inside a card on a translucent layer is what made the text unreadable.
    '.dsh-np-trace{position:fixed;z-index:2147483001;box-sizing:border-box;',
    'width:min(580px,calc(100vw - 24px));height:420px;display:flex;flex-direction:column;',
    'padding:0;border-radius:12px;overflow:hidden;',
    'background-color:var(--dsw-alias-bg-layer-2,#fff);',
    'background-image:linear-gradient(var(--dsw-specific-menu,transparent),var(--dsw-specific-menu,transparent));',
    'border:1px solid var(--dsw-alias-border-l1);',
    'box-shadow:0 12px 32px rgba(0,0,0,.28);',
    'color:var(--dsw-alias-label-primary);font:13px/1.6 system-ui,-apple-system,sans-serif;}',
    '.dsh-np-tabs{display:flex;gap:20px;flex:0 0 auto;padding:0 16px;',
    'border-bottom:1px solid var(--dsw-alias-border-l1);}',
    '.dsh-np-tab{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;',
    'font:inherit;font-size:13px;line-height:1.5;padding:11px 0;position:relative;}',
    '.dsh-np-tab:hover{color:var(--dsw-alias-label-primary);}',
    '.dsh-np-tab--on{color:var(--dsw-alias-label-primary);font-weight:600;}',
    '.dsh-np-tab--on::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;',
    'background:var(--dsw-alias-label-primary);border-radius:2px 2px 0 0;}',
    '.dsh-np-enable{margin-left:auto;align-self:center;}',
    '.dsh-np-toggle{display:inline-flex;align-items:center;gap:6px;',
    'flex-shrink:0;padding:4px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;',
    'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.5;cursor:pointer;}',
    '.dsh-np-toggle::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary);}',
    '.dsh-np-toggle[aria-checked="true"]::before{background:#22c55e;}',
    '.dsh-np-toggle:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-tertiary);}',
    '.dsh-np-toggle:focus-visible{outline:2px solid var(--dsw-alias-label-tertiary);outline-offset:2px;}',
    '.dsh-np-panel-body{flex:1 1 auto;min-height:0;overflow-y:auto;',
    'padding:14px 16px 16px;display:flex;flex-direction:column;gap:14px;}',
    '.dsh-np-panel-body>*{flex-shrink:0;}',
    '.dsh-np-group{display:flex;flex-direction:column;gap:8px;}',
    '.dsh-np-preference{display:flex;flex-direction:column;gap:6px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1);}',
    '.dsh-np-preference-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:28px;}',
    '.dsh-np-preference-title{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);}',
    '.dsh-np-group-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0;}',
    '.dsh-np-trace .dsh-np-row{display:flex;align-items:center;gap:12px;margin:0;font-size:13px;line-height:1.5;min-height:28px;}',
    '.dsh-np-row-name{flex:0 0 84px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}',
    '.dsh-np-value{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-primary);',
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums;}',
    '.dsh-np-select{flex:1 1 auto;min-width:0;height:30px;border:1px solid var(--dsw-alias-border-l1);',
    'border-radius:7px;padding:0 8px;font:13px/1.4 inherit;cursor:pointer;',
    'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
    '.dsh-np-select:hover{border-color:var(--dsw-alias-label-tertiary);}',
    '.dsh-np-badge{display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;',
    'font-size:12px;line-height:1.6;font-weight:500;}',
    '.dsh-np-badge--on{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);}',
    '.dsh-np-badge--off{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);}',
    '.dsh-np-badge--idle{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);}',
    '.dsh-np-details{font-size:12px;color:var(--dsw-alias-label-secondary);}',
    '.dsh-np-details summary{cursor:pointer;padding:4px 0;color:var(--dsw-alias-label-secondary);}',
    '.dsh-np-details summary:hover{color:var(--dsw-alias-label-primary);}',
    '.dsh-np-pre{margin:6px 0 0;padding:10px 12px;max-height:200px;overflow:auto;white-space:pre-wrap;',
    'word-break:break-word;background:var(--dsw-alias-bg-layer-2);border-radius:7px;',
    'font:12px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--dsw-alias-label-primary);}',
    '.dsh-np-trace .dsh-np-note{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary);}',
    '.dsh-np-run{padding-top:14px;border-top:1px solid var(--dsw-alias-border-l1);}',
    '.dsh-np-run-head{display:flex;align-items:center;justify-content:space-between;gap:12px;}',
    '.dsh-np-trace .dsh-np-prediction-text{margin:0;padding:10px 12px;border-radius:8px;',
    'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);',
    'font-size:13px;line-height:1.65;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;}',
    '.dsh-np-trace .dsh-np-prediction-text--ready{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary);}',
    '.dsh-np-run-meta{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;',
    'font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;}',
    '.dsh-np-advanced{border-top:1px solid var(--dsw-alias-border-l1);padding-top:12px;}',
    '.dsh-np-advanced>summary{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);cursor:pointer;}',
    '.dsh-np-advanced>summary:hover{color:var(--dsw-alias-label-primary);}',
    '.dsh-np-advanced-body{display:flex;flex-direction:column;gap:14px;padding-top:12px;}',
    '.dsh-np-advanced-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;}',
    '.dsh-np-trace .dsh-np-advanced-options .dsh-np-row{flex-direction:column;align-items:stretch;gap:5px;}',
    '.dsh-np-advanced-options .dsh-np-row-name{flex:0 0 auto;font-size:12px;}',
    '.dsh-np-advanced-options .dsh-np-select{flex:none;width:100%;}',
    '.dsh-np-row--stack{align-items:flex-start;}',
    '.dsh-np-row--stack .dsh-np-row-name{padding-top:7px;}',
    '.dsh-np-prompt-block{display:flex;flex-direction:column;gap:6px;margin-top:4px;align-self:stretch;width:100%;}',
    '.dsh-np-prompt-head{display:flex;align-items:center;gap:8px;}',
    '.dsh-np-prompt{width:100%;box-sizing:border-box;min-height:190px;resize:vertical;',
    'border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;',
    'font:11.5px/1.7 ui-monospace,SFMono-Regular,Consolas,monospace;',
    'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);',
    'white-space:pre-wrap;overflow-wrap:break-word;overflow:auto;tab-size:2;}',
    '.dsh-np-prompt:focus{outline:none;border-color:var(--dsw-alias-label-tertiary);}',
    '.dsh-np-reset{margin-left:auto;padding:3px 10px;border:1px solid var(--dsw-alias-border-l1);',
    'border-radius:6px;background:transparent;cursor:pointer;font:inherit;font-size:12px;line-height:1.5;',
    'color:var(--dsw-alias-label-secondary);}',
    '.dsh-np-reset:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-tertiary);}',
    // The trace trigger: an icon button in the composer's tool row. It turns for
    // exactly as long as a prediction is running.
    '.dsh-np-trace-trigger{display:inline-flex;align-items:center;justify-content:center;',
    'width:28px;height:28px;padding:0;border:0 !important;border-radius:7px;',
    'background:transparent !important;box-shadow:none !important;',
    'cursor:pointer;color:var(--dsw-alias-label-secondary);}',
    '.dsh-np-trace-trigger:hover{color:var(--dsw-alias-label-primary);background:transparent !important;}',
    '.dsh-np-trace-trigger:focus{outline:none;}',
    '.dsh-np-trace-trigger:focus-visible{outline:2px solid var(--dsw-alias-label-tertiary);outline-offset:1px;}',
    '.dsh-np-gear{display:block;width:22px;height:22px;overflow:visible;transform:rotate(20deg);}',
    '.dsh-np-gear g{transform-box:fill-box;transform-origin:center;}',
    '.dsh-np-gear path,.dsh-np-gear circle{fill:none;stroke:currentColor;stroke-width:1.3;stroke-linejoin:round;}',
    // Equal tooth counts mean equal angular speed; the upper gear drives, so
    // it turns clockwise and both lowers counter-clockwise — a consistent gear
    // train. Hover runs the same animation, so motion can be inspected on demand.
    '.dsh-np-trace-trigger:hover .dsh-np-gear__top,',
    '.dsh-np-trace-trigger[data-activity="running"] .dsh-np-gear__top{animation:dsh-np-gear-cw 1.2s linear infinite;}',
    '.dsh-np-trace-trigger:hover .dsh-np-gear__left,',
    '.dsh-np-trace-trigger[data-activity="running"] .dsh-np-gear__left{animation:dsh-np-gear-ccw 1.2s linear infinite;}',
    '.dsh-np-trace-trigger:hover .dsh-np-gear__right,',
    '.dsh-np-trace-trigger[data-activity="running"] .dsh-np-gear__right{animation:dsh-np-gear-ccw 1.2s linear infinite;}',
    '.dsh-np-trace-trigger[data-activity="running"]{color:var(--dsw-alias-label-primary);}',
    '@keyframes dsh-np-gear-cw{to{transform:rotate(360deg)}}',
    '@keyframes dsh-np-gear-ccw{to{transform:rotate(-360deg)}}',
    '@media (prefers-reduced-motion:reduce){',
    '.dsh-np-trace-trigger .dsh-np-gear,.dsh-np-trace-trigger .dsh-np-gear *{animation:none !important;}}',
    '.dsh-np-trace-head{display:flex;align-items:center;gap:8px;flex:0 0 auto;',
    'font-size:12px;color:var(--dsw-alias-label-tertiary);margin-bottom:10px;',
    'padding-bottom:8px;border-bottom:1px solid var(--dsw-alias-border-l1);',
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.dsh-np-trace-line{display:flex;gap:10px;padding:3px 0;',
    'font:12px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace;}',
    '.dsh-np-trace-time{flex:0 0 42px;text-align:right;color:var(--dsw-alias-label-tertiary);',
    'font-variant-numeric:tabular-nums;}',
    '.dsh-np-trace-text{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-primary);',
    'white-space:pre-wrap;word-break:break-word;}',
    `[data-composer-card].${CLASS}-active [data-composer-placeholder],`,
    `[data-composer-card].${CLASS}-active [class*="placeholder"]{visibility:hidden !important;}`,
  ].join('')
  const existing = document.querySelector<HTMLStyleElement>('style[data-plugin-css="dsh-np-suggest"]')
  if (existing !== null) {
    // Client reloads reuse this tag; updating it in place is what makes a new
    // bundle's CSS actually take effect without a full page reload.
    if (existing.textContent !== css) existing.textContent = css
    return
  }
  const tag = document.createElement('style')
  tag.dataset.pluginCss = 'dsh-np-suggest'
  tag.textContent = css
  document.head.appendChild(tag)
}

/**
 * Install the overlay stylesheet and the layout listeners. Called once from the
 * plugin body so the placeholder rule exists before the first prediction.
 */
export function installStyle(): void {
  ensureStyle()
  if (installed) return
  installed = true
  window.addEventListener('resize', onViewportChange, { passive: true })
  window.addEventListener('scroll', onViewportScroll, { passive: true, capture: true })
  document.addEventListener('visibilitychange', onVisibilityChange)
  bridgeDisposer = subscribeActiveBridge(() => {
    stopTraceStream()
    startTraceStream()
  })
  // A visible suggestion must re-evaluate the hint the moment showHint flips:
  // the cheap repaint path only repositions, so force one measuring pass.
  prefsDisposer = subscribePrefs(() => { scheduleLayout(true) })
  // A dialog opening does not move or resize the composer, so no layout event
  // fires; the observer is what retires a visible ghost the moment a modal
  // mounts. The callback is free while nothing is showing.
  dialogObserver = new MutationObserver(() => {
    if (current !== null && dialogOpen()) hideSuggestion()
  })
  dialogObserver.observe(document.body, { childList: true, subtree: true })
  // Older builds left this never-cleared flag behind; nothing reads it now.
  try { window.localStorage.removeItem('dsh-next-prompt.accepted') } catch { /* storage unavailable */ }
}

/** One layout pass for an entire scroll/resize/observer burst. */
function scheduleLayout(measure: boolean): void {
  if (document.hidden || (node === null && traceNode === null)) return
  layoutNeedsMeasure ||= measure
  layoutFrame.schedule()
}
function onViewportChange(): void { scheduleLayout(true) }
function onViewportScroll(event: Event): void {
  // Scrolling the panel's own contents cannot move its anchor or the composer.
  if (traceNode !== null && event.target instanceof Node && traceNode.contains(event.target)) return
  scheduleLayout(false)
}
function onVisibilityChange(): void {
  if (document.hidden) {
    layoutFrame.cancel()
    suspendPanel()
    stopTraceStream()
    stopTick()
    return
  }
  if (node !== null) startTick()
  scheduleLayout(true)
  refreshPanel()
  startTraceStream()
}

/** Is a suggestion currently on screen? */
export function suggestionVisible(): boolean {
  return node !== null
}

/** Remove the overlay (idempotent). */
export function hideSuggestion(): void {
  stopTick()
  if (traceNode === null) layoutFrame.cancel()
  layoutNeedsMeasure = false
  // The open panel owns its subscription independently of the suggestion.
  current = null
  geometry = null
  const resized = ungrowHost()
  restorePlaceholders()
  if (node !== null) {
    node.remove()
    node = null
  }
  textNode = null
  hintNode = null
  if (traceNode !== null && resized) scheduleLayout(false)
}

/**
 * Start observing layout while the overlay is on screen.
 *
 * No polling: the card and the host are observed, so a sidebar toggle, a
 * remount or a resize all repaint. This is the only correct way to follow
 * geometry that changes without an event of its own.
 */
function startTick(): void {
  if (layoutObserver !== null || document.hidden) return
  const observer = new ResizeObserver(() => { scheduleLayout(true) })
  const card = document.querySelector<HTMLElement>(COMPOSER_CARD)
  if (card !== null) observer.observe(card)
  if (current !== null) observer.observe(current.host)
  layoutObserver = observer
}

/** Stop observing layout. */
function stopTick(): void {
  layoutObserver?.disconnect()
  layoutObserver = null
}

/** Repaint if the overlay is still valid; drop it when its host died. */
function repaint(measure: boolean): void {
  if (node === null || current === null) return
  if (!current.host.isConnected) {
    hideSuggestion()
    return
  }
  if (!paint(measure)) hideSuggestion()
}

/**
 * Re-measure the host and rewrite the overlay's geometry and content.
 * @returns whether the overlay was painted.
 */
function paint(measure = true): boolean {
  const painted = current
  const el = node
  if (painted === null || el === null || textNode === null || hintNode === null || document.hidden) return false
  if (!painted.host.isConnected || editorText(painted.host).trim() !== '' || dialogOpen()) {
    hideSuggestion()
    return false
  }
  const previous = geometry
  if (!measure && previous?.host === painted.host) {
    const rect = painted.host.getBoundingClientRect()
    if (rect.width === previous.rawWidth) {
      styleValue(el, 'left', `${rect.left + previous.padLeft}px`)
      styleValue(el, 'top', `${rect.top + previous.padTop}px`)
      return true
    }
  }
  let box = editorBox(painted.host)
  if (box === null) return false
  const resting = grown?.host === painted.host ? grown.resting : box.height
  const card = painted.host.closest<HTMLElement>(COMPOSER_CARD)
  const style = window.getComputedStyle(card ?? painted.host)
  const font = style.font === '' ? 'inherit' : style.font
  const hint = painted.hint !== '' && !/tab/i.test(painted.text) && getPrefs().showHint ? ` ${painted.hint}` : ''
  const needsMeasure = previous === null || previous.host !== painted.host
    || previous.width !== box.width || previous.line !== box.line || previous.font !== font
    || previous.spacing !== style.letterSpacing || previous.text !== painted.text || previous.hint !== hint
  if (textNode.textContent !== painted.text) textNode.textContent = painted.text
  if (hintNode.textContent !== hint) hintNode.textContent = hint
  styleValue(el, 'font', font)
  styleValue(el, 'letterSpacing', style.letterSpacing)
  styleValue(el, 'left', `${box.left}px`)
  styleValue(el, 'width', `${box.width}px`)
  styleValue(el, 'lineHeight', `${box.line}px`)
  styleValue(hintNode, 'fontSize', `${Math.max(10, (Number.parseFloat(style.fontSize) || 14) - 2)}px`)
  let needed = previous?.needed ?? 0
  if (needsMeasure) {
    el.classList.remove(`${CLASS}--clamp`)
    styleValue(el, 'height', 'auto')
    needed = Math.ceil(el.getBoundingClientRect().height)
  }
  const cap = Math.ceil(box.line * 4)
  const height = needed <= resting ? resting : Math.min(needed, cap)
  const resized = needed <= resting ? ungrowHost() : growHost(painted.host, height + box.pads, resting)
  if (resized) {
    // Host growth can move an anchored composer. Read its new rect once; its
    // unchanged padding/font metrics need no second computed-style query.
    const rect = painted.host.getBoundingClientRect()
    box = { ...box, left: rect.left + box.padLeft, top: rect.top + box.padTop,
      width: Math.max(40, box.width + rect.width - box.rawWidth), rawWidth: rect.width,
      height: Math.max(box.line, rect.height - box.pads) }
  }
  const clamped = needed > cap && needed > resting
  if (el.classList.contains(`${CLASS}--clamp`) !== clamped) el.classList.toggle(`${CLASS}--clamp`, clamped)
  styleValue(el, 'height', `${needed <= resting ? box.height : height}px`)
  styleValue(el, 'top', `${box.top}px`)
  styleValue(el, 'left', `${box.left}px`)
  styleValue(el, 'width', `${box.width}px`)
  geometry = { host: painted.host, rawWidth: box.rawWidth, width: box.width,
    padLeft: box.padLeft, padTop: box.padTop, line: box.line, font,
    spacing: style.letterSpacing, text: painted.text, hint, needed }
  return true
}

/** Show progress in the composer while a request is in flight. */
/**
 * Mark a request as in flight without drawing anything.
 *
 * The composer keeps its own placeholder ("发消息或创建任务…") while the model
 * works: no pending line, no elapsed counter, no animation. An open trace
 * panel independently observes progress.
 * @param host - the composer editor host.
 * @returns whether the in-flight state was recorded.
 */
export function showPending(host: HTMLElement): boolean {
  if (editorText(host).trim() !== '') return false
  // Nothing is painted: the host's placeholder stays visible untouched.
  current = { text: '', hint: '', host, hidePlaceholder: false, pending: true }
  return true
}

/** Options for {@link showSuggestion}. */
export interface ShowOptions {
  /** Hide the composer's own placeholder under the ghost (off for panel fields). */
  readonly hidePlaceholder?: boolean
}

/**
 * Draw the predicted message inside the empty composer.
 * @param text - the predicted next message.
 * @param host - the composer editor host to align against.
 * @param options - placeholder behaviour.
 * @returns whether the overlay is on screen.
 */
export function showSuggestion(text: string, host: HTMLElement, options: ShowOptions = {}): boolean {
  if (text === '') {
    hideSuggestion()
    return false
  }
  // A modal covers the composer: the ghost (fixed, near-top z-index) would
  // float over the dialog and its backdrop.
  if (dialogOpen()) return false
  if (editorText(host).trim() !== '') {
    hideSuggestion()
    return false
  }
  if (document.hidden) return false
  ensureStyle()
  const hidePlaceholder = options.hidePlaceholder !== false
  if (hidePlaceholder) hidePlaceholders(host)
  if (node === null) {
    node = document.createElement('div')
    node.className = CLASS
    node.setAttribute('aria-hidden', 'true')
    textNode = document.createElement('span')
    textNode.className = 'dsh-np-text'
    hintNode = document.createElement('span')
    hintNode.className = 'dsh-np-hint'
    node.append(textNode, hintNode)
    document.body.appendChild(node)
  }
  current = { text, hint: T('suggest.accept'), host, hidePlaceholder }
  if (!paint()) {
    hideSuggestion()
    return false
  }
  startTick()
  return true
}

/**
 * Tear down every module-level resource this module owns.
 *
 * Called from the plugin's apply cleanup: a reload or a second window must not
 * leave listeners, observers, intervals or overlays behind.
 */
export function disposeOverlay(): void {
  closeTrace()
  hideSuggestion()
  if (installed) {
    installed = false
    window.removeEventListener('resize', onViewportChange)
    window.removeEventListener('scroll', onViewportScroll, true)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    bridgeDisposer?.()
    bridgeDisposer = null
    prefsDisposer?.()
    prefsDisposer = null
    dialogObserver?.disconnect()
    dialogObserver = null
  }
}

/** Show the trace popover next to the composer (called by the toolbar button). */
export function openTrace(): void {
  // The observation's opening frame fills a newly opened panel.
  if (traceNode === null) toggleTrace()
  if (traceNode !== null) startTraceStream()
}

export { editorHost }
