/**
 * Composer editor abstraction for dsh-next-prompt (minimal copy).
 *
 * DSH ≤ 0.1.1: the composer input is a <textarea> inside `[data-composer-card]`.
 * DSH ≥ 0.1.2: it is a Lexical contenteditable host (`[data-composer-input]`).
 * Draft writes always flow through `inputActions.setDraft`, so this module only
 * needs to locate the host, read its text and place the caret.
 *
 * @module dsh-next-prompt/client/editor
 */

export const COMPOSER_CARD = '[data-composer-card]'
/** The rc.1 Lexical contenteditable host attribute. */
const EDITOR_HOST = '[data-composer-input]'

/** The composer editor host (textarea on old DSH, contenteditable on new), if any. */
export function editorHost(): HTMLTextAreaElement | HTMLElement | null {
  const card = document.querySelector<HTMLElement>(COMPOSER_CARD)
  if (card === null) return null
  const textarea = card.querySelector<HTMLTextAreaElement>('textarea')
  if (textarea !== null) return textarea
  return card.querySelector<HTMLElement>(EDITOR_HOST)
}

/** Is the event target the composer editor (the host or a node inside it)? */
export function isEditorTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest(COMPOSER_CARD) === null) return false
  if (target instanceof HTMLTextAreaElement) return true
  return target.closest(EDITOR_HOST) !== null
}

/** The editor host's current plain text (its own content, not the draft mirror). */
export function editorText(host: HTMLTextAreaElement | HTMLElement): string {
  if (host instanceof HTMLTextAreaElement) return host.value
  return host.textContent ?? ''
}

/** Focus the editor host without scrolling the page. */
export function focusEditor(host: HTMLTextAreaElement | HTMLElement): void {
  try {
    host.focus({ preventScroll: true })
  } catch {
    host.focus()
  }
}

/**
 * Text offset of a DOM Selection endpoint within a contenteditable host's
 * textContent (document-order text-node walk). Lexical decorations (chips)
 * are stripped by using the node's text; plain drafts map 1:1 to draft text.
 * @param host - the contenteditable host.
 * @param node - the selection endpoint node.
 * @param offset - the endpoint's offset inside `node`.
 * @returns the draft-text offset, or -1 when the node is not inside the host.
 */
function hostOffsetOf(host: HTMLElement, node: Node, offset: number): number {
  if (node === host) return offset // collapsed at the host boundary
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
  let acc = 0
  let current: Node | null = walker.nextNode()
  while (current !== null) {
    if (current === node) return acc + Math.min(offset, (current.textContent ?? '').length)
    acc += (current.textContent ?? '').length
    current = walker.nextNode()
  }
  return -1
}

/**
 * The editor's selection as draft-text offsets [start, end), or null when the
 * editor is not the active selection owner. Exact on a textarea; best-effort
 * on the contenteditable (maps the DOM Selection through its text content).
 * @param host - the composer editor host.
 * @returns the offsets, or null when there is no selection to read.
 */
export function editorSelectionOffsets(
  host: HTMLTextAreaElement | HTMLElement,
): { start: number; end: number } | null {
  if (host instanceof HTMLTextAreaElement) {
    if (document.activeElement !== host) return null
    const start = host.selectionStart ?? 0
    const end = host.selectionEnd ?? start
    return { start, end }
  }
  if (document.activeElement !== host) {
    const hostNode = host.contains(document.activeElement) ? document.activeElement : null
    if (hostNode === null) return null
  }
  const sel = document.getSelection()
  if (sel === null || sel.rangeCount === 0) return null
  const { anchorNode, anchorOffset, focusNode, focusOffset } = sel
  if (anchorNode === null || focusNode === null) return null
  const inHost = (n: Node): boolean => n === host || host.contains(n)
  if (!inHost(anchorNode) || !inHost(focusNode)) return null
  const start = hostOffsetOf(host, anchorNode, anchorOffset)
  const end = hostOffsetOf(host, focusNode, focusOffset)
  if (start < 0 || end < 0) return null
  return { start: Math.min(start, end), end: Math.max(start, end) }
}

/**
 * The editor's selected text ('' when there is no selection inside it).
 * @param host - the composer editor host.
 * @returns the selected draft text.
 */
export function editorSelectedText(host: HTMLTextAreaElement | HTMLElement): string {
  if (host instanceof HTMLTextAreaElement) {
    if (document.activeElement !== host) return ''
    const start = host.selectionStart ?? 0
    const end = host.selectionEnd ?? start
    return end > start ? host.value.slice(start, end) : ''
  }
  const sel = document.getSelection()
  if (sel === null || sel.isCollapsed || sel.rangeCount === 0) return ''
  const anchorNode = sel.anchorNode
  if (anchorNode === null || !host.contains(anchorNode)) return ''
  return sel.toString()
}

/**
 * Place the caret at the end of the host's text.
 * @param host - the composer editor host.
 * @param offset - character offset to place the caret at.
 */
export function setEditorCaret(host: HTMLTextAreaElement | HTMLElement, offset: number): void {
  if (host instanceof HTMLTextAreaElement) {
    const position = Math.max(0, Math.min(offset, host.value.length))
    host.setSelectionRange(position, position)
    return
  }
  const selection = document.getSelection()
  if (selection === null) return
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
  let remaining = offset
  let node: Node | null = walker.nextNode()
  while (node !== null) {
    const length = (node.textContent ?? '').length
    if (remaining <= length) {
      try {
        selection.collapse(node, remaining)
      } catch {
        selection.collapse(host, host.childNodes.length)
      }
      return
    }
    remaining -= length
    node = walker.nextNode()
  }
  selection.collapse(host, host.childNodes.length)
}
