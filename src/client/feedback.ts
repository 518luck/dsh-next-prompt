/**
 * Transient DOM feedback: the copied pill and the floating copy toolbar shown
 * above a selection in 'toolbar' copy mode. Vanilla DOM (no React) so both can
 * be driven from event handlers.
 *
 * @module dsh-next-prompt/client/feedback
 */
import { T } from './i18n.ts'

/** The toolbar's class name, also the pointer-down dismissal's escape hatch. */
export const TOOLBAR_CLASS = 'dsh-np-toolbar'

/** Copy the current document selection via execCommand, clipboard API fallback. */
function copyDocumentSelection(): boolean {
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  if (ok) return true
  const sel = document.getSelection()
  const text = sel !== null && !sel.isCollapsed ? sel.toString() : ''
  if (text === '') return false
  navigator.clipboard.writeText(text).catch((error: unknown) => {
    console.warn('[dsh-next-prompt] clipboard copy failed:', error)
  })
  return true
}

/**
 * A brief feedback pill (已复制 / 已引用 …) above the given rect.
 * @param rect - where the action happened; the pill sits above it.
 * @param text - override label; defaults to the "copied" string.
 */
export function flashCopied(rect?: DOMRect | null, text?: string): void {
  const label = text ?? T('pill.copied')
  let x = 8
  let y = 8
  if (rect !== undefined && rect !== null && (rect.width > 0 || rect.height > 0)) {
    x = Math.max(4, Math.min(rect.left, window.innerWidth - 90))
    y = Math.max(4, rect.top - 26)
  }
  const pill = document.createElement('div')
  pill.textContent = label
  pill.style.cssText = `position:fixed;left:${x}px;top:${y}px;z-index:2147483000;` +
    'padding:3px 8px;border-radius:6px;pointer-events:none;' +
    'background:var(--dsw-specific-tip);border:1px solid var(--dsw-alias-border-l1);' +
    'color:var(--dsw-alias-label-primary);font:12px system-ui,sans-serif;' +
    'box-shadow:0 2px 8px rgba(0,0,0,.2);'
  document.body.appendChild(pill)
  window.setTimeout(() => { pill.remove() }, 800)
}

let bar: HTMLDivElement | null = null

/** Install the toolbar's stylesheet once. */
function ensureToolbarStyle(): void {
  if (document.querySelector('style[data-plugin-css="dsh-np-toolbar"]') !== null) return
  const tag = document.createElement('style')
  tag.dataset.pluginCss = 'dsh-np-toolbar'
  tag.textContent = [
    `.${TOOLBAR_CLASS}{position:fixed;z-index:2147483000;display:flex;align-items:center;padding:4px;`,
    'border-radius:8px;background:var(--dsw-specific-menu);',
    'border:1px solid var(--dsw-alias-border-l1);box-shadow:0 4px 16px rgba(0,0,0,.25);}',
    `.${TOOLBAR_CLASS} button{border:0;border-radius:6px;padding:4px 12px;font-size:12px;line-height:1.4;cursor:pointer;`,
    'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
    `.${TOOLBAR_CLASS} button:hover{background:var(--dsw-alias-bg-layer-3);}`,
  ].join('')
  document.head.appendChild(tag)
}

/**
 * Drop every module-level DOM singleton this module owns.
 *
 * The toolbar is created on demand and normally hidden after each use, but a
 * plugin reload or a closed window can strand one on document.body: the handle
 * is module state, so nothing else can reach it.
 */
export function disposeFeedback(): void {
  hideSelectionToolbar()
}

/** Hide the copy toolbar (idempotent). */
export function hideSelectionToolbar(): void {
  if (bar !== null) {
    bar.remove()
    bar = null
  }
}

/**
 * Show the floating selection toolbar above the selection rect: 复制 copies the
 * current document selection; 引用 hands the selection to the caller for
 * insertion into the composer as a quote. Mousedown is suppressed so the
 * selection survives the click.
 * @param rect - the selection's bounding rect (toolbar sits above it).
 * @param onQuote - quote handler; renders the 引用 button only when provided.
 */
export function showSelectionToolbar(rect: DOMRect, onQuote?: () => void): void {
  ensureToolbarStyle()
  hideSelectionToolbar()
  const copyButton = document.createElement('button')
  copyButton.type = 'button'
  copyButton.textContent = T('toolbar.copy')
  copyButton.addEventListener('mousedown', (e) => { e.preventDefault() }) // keep the selection
  copyButton.addEventListener('click', () => {
    const copied = copyDocumentSelection()
    hideSelectionToolbar()
    if (copied) flashCopied(rect)
  })
  const el = document.createElement('div')
  el.className = TOOLBAR_CLASS
  el.appendChild(copyButton)
  if (onQuote !== undefined) {
    const quoteButton = document.createElement('button')
    quoteButton.type = 'button'
    quoteButton.textContent = T('toolbar.quote')
    quoteButton.addEventListener('mousedown', (e) => { e.preventDefault() }) // keep the selection
    quoteButton.addEventListener('click', () => {
      hideSelectionToolbar()
      onQuote()
    })
    el.appendChild(quoteButton)
  }
  const W = 56 + (onQuote !== undefined ? 52 : 0)
  const H = 30
  const x = Math.max(4, Math.min(rect.left + rect.width / 2 - W / 2, window.innerWidth - W - 4))
  const y = Math.max(4, rect.top - H - 4)
  el.style.left = `${x}px`
  el.style.top = `${y}px`
  document.body.appendChild(el)
  bar = el
}
