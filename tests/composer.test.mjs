import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'

// Exercise the actual composer listeners. Only the React mount and the
// prediction result are supplied by the test.
const react = `
  export const useEffect = f => globalThis.cleanup.push(f())
  export const useRef = current => ({current})
  export const useMemo = f => f()
  export const useCallback = f => f
  export const useSyncExternalStore = (_, read) => read()
`
const loader = registerHooks({
  resolve(id, context, next) {
    const source = id === 'react' ? react : id === './usePredict.ts' ? 'export const usePredict = input => { globalThis.predictionInput = input; return globalThis.controls }' : null
    if (source) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) }
    return next(id, context)
  },
  load(url, context, next) {
    // NextPrompt returns null and has no JSX expressions.
    if (url.endsWith('/NextPrompt.tsx')) return { shortCircuit: true, format: 'module-typescript', source: readFileSync(new URL(url), 'utf8') }
    return next(url, context)
  },
})
const { NextPrompt } = await import('../src/client/NextPrompt.tsx')
loader.deregister()

class Element {
  style = {}
  dataset = {}
  children = []
  listeners = new Map()
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(listener)
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener) }
  emit(type, props) {
    const event = { target: this, preventDefault() { this.prevented = true }, stopPropagation() {}, ...props }
    for (const listener of this.listeners.get(type) ?? []) listener(event)
    return !!event.prevented
  }
  appendChild(node) { this.children.push(node); node.parent = this }
  remove() { this.parent.children = this.parent.children.filter(node => node !== this) }
  focus() { document.activeElement = this }
  getBoundingClientRect() { return { left: 100, top: 200, width: 240, height: 40 } }
  getAttribute() { return null }
  closest(selector) { return selector.includes(this.selector) ? this : this.parent?.closest(selector) ?? null }
  querySelector(selector) { return this.children.find(child => child.selector === selector) ?? null }
  querySelectorAll(selector) { return this.children.filter(child => child.selector === selector) }
}
class Textarea extends Element {
  selector = 'textarea'
  selectionStart = 1
  selectionEnd = 3
  value = 'abcd'
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end }
}

function setup({ lexical = false } = {}) {
  const host = lexical ? new Element() : new Textarea()
  if (lexical) host.selector = '[data-composer-input]'
  const card = new Element()
  card.selector = '[data-composer-card]'
  card.appendChild(host)
  const body = new Element()
  Object.assign(globalThis, {
    cleanup: [], Element, HTMLElement: Element, HTMLTextAreaElement: Textarea, requestAnimationFrame: fn => fn(),
    window: new Element(),
    document: Object.assign(new Element(), {
      activeElement: host, body, head: new Element(), createElement: () => new Element(),
      getSelection: () => null,
    }),
  })
  document.appendChild(card)
  const writes = []
  const inputActions = { setDraft: text => { host.value = text; writes.push(text) } }
  return { host, writes, inputActions }
}

function unmount() { for (const off of cleanup.splice(0)) off?.() }
test.afterEach(unmount)

test('native context menus and paste shortcuts remain available on both editor types', () => {
  for (const lexical of [true, false]) {
    const { host, inputActions, writes } = setup({ lexical })
    globalThis.controls = { clear() {}, accept: assert.fail, requestNow: assert.fail }
    NextPrompt({ sessionId: 's', inputActions, useInput: read => read({ phase: 'plain', draft: '' }) })
    assert.equal(document.listeners.has('contextmenu'), false)
    assert.equal(document.emit('contextmenu', { target: host }), false)
    for (const modifier of ['metaKey', 'ctrlKey']) {
      assert.equal(document.emit('keydown', { target: host, key: 'v', code: 'KeyV', [modifier]: true }), false)
    }
    assert.equal(document.emit('paste', { target: host }), false)
    assert.deepEqual(writes, [])
    unmount()
  }
})

test('the IME, trace controls and sending state retain their keys', () => {
  for (const phase of ['plain', 'sending']) {
    const { host, inputActions } = setup()
    const accepted = []
    globalThis.controls = { clear() {}, visible: () => true, accept(key) { accepted.push(key); return true }, dismiss() { accepted.push('dismiss') } }
    NextPrompt({ sessionId: 's', inputActions, useInput: read => read({ phase, draft: '' }) })
    const key = (key, options = {}) => document.emit('keydown', { target: document.activeElement, key, ...options })
    assert.equal(key('Tab', { keyCode: 229 }), false)
    assert.equal(key('ArrowRight', { isComposing: true }), false)
    assert.equal(key('Escape', { keyCode: 229 }), false)
    const panel = new Element()
    panel.selector = '.dsh-np-trace'
    document.appendChild(panel)
    panel.focus()
    assert.equal(key('Tab'), false)
    assert.equal(key('ArrowRight'), false)
    host.focus()
    assert.equal(key('Escape'), false)
    panel.remove()
    assert.deepEqual(accepted, [])
    assert.equal(key('Tab'), phase === 'plain')
    unmount()
  }
})

test('attachments, queues, pending, retry and prompt access gate predictions and manual keys', () => {
  for (const { input, session, projections, access } of [
    { input: { attachmentIds: ['a'] } },
    { input: { queue: [{}] } },
    { session: { pendingSubmissions: [{}] } },
    { session: { openState: 'loading' } },
    { projections: { conversationContinuation: 0 } },
    { projections: { inbox: { 'next-step': [null, { source: { kind: 'user' } }] } } },
    { access: false },
  ]) {
    const { host, inputActions } = setup()
    globalThis.controls = { clear() {}, accept: assert.fail, requestNow: assert.fail }
    NextPrompt({
      sessionId: 's', inputActions, useInput: read => read({ phase: 'plain', draft: '', ...input }),
      useSession: read => read(session ?? {}), useAccess: () => access,
      useProjection: (key, read) => read ? read(projections?.[key]) : projections?.[key],
      useChat: read => read({ nodes: [{ kind: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
    })
    assert.equal(predictionInput.blocked, true)
    assert.equal(predictionInput.liveRef.current.blocked, true)
    assert.equal(predictionInput.turns.length, 0)
    assert.equal(document.emit('keydown', { key: 'Tab', target: host }), false)
    assert.equal(document.emit('keydown', { code: 'Space', ctrlKey: true, shiftKey: true, target: host }), false)
    unmount()
  }
})

test('composer menus and non-editor controls retain keys, unrelated listboxes do not suppress acceptance', () => {
  const { host, inputActions } = setup()
  globalThis.controls = { clear() {}, accept: () => true }
  NextPrompt({ sessionId: 's', inputActions, useInput: read => read({ phase: 'plain', draft: '' }) })
  const key = key => document.emit('keydown', { target: document.activeElement, key })
  const button = new Element()
  button.selector = 'button'
  host.parent.appendChild(button)
  button.focus()
  assert.equal(key('Tab'), false)
  assert.equal(key('ArrowRight'), false)
  host.focus()
  const menu = new Element()
  menu.selector = '[data-trigger-menu]'
  host.parent.appendChild(menu)
  assert.equal(key('ArrowRight'), false)
  menu.remove()
  menu.selector = '[role="listbox"]'
  document.appendChild(menu)
  assert.equal(key('ArrowRight'), true)
  host.readOnly = true
  assert.equal(key('Tab'), false)
})

test('two visible session composers keep history recall in the target session', () => {
  const { host: a } = setup()
  const card = new Element()
  card.selector = '[data-composer-card]'
  const b = new Textarea()
  card.appendChild(b)
  document.appendChild(card)
  const writes = []
  globalThis.controls = { clear() {}, accept: assert.fail }
  for (const [id, host] of [['a', a], ['b', b]]) {
    const owner = new Element()
    owner.selector = '[data-conversation-session]'
    owner.getAttribute = name => name === 'data-conversation-session' ? id : null
    // This stand-in keeps document.querySelectorAll flat.
    host.parent.parent = owner
    host.value = ''
    host.setSelectionRange(0, 0)
    NextPrompt({
      sessionId: id, inputActions: { setDraft: text => writes.push([id, text]) },
      useInput: read => read({ draft: '', phase: 'plain' }),
      useChat: read => read({ nodes: [{ kind: 'user', seq: 1, content: [{ type: 'text', text: id + ' history' }] }] }),
    })
  }
  for (const [id, host] of [['a', a], ['b', b]]) {
    host.focus()
    assert.equal(document.emit('keydown', { key: 'ArrowUp', target: host }), true)
    assert.deepEqual(writes.splice(0), [[id, id + ' history']])
  }
})

test('native navigation skips document scans and history lookup resolves the card only once', () => {
  const { host, inputActions, writes } = setup()
  host.value = 'abc'
  host.setSelectionRange(3, 3)
  globalThis.controls = { clear() {}, accept: assert.fail }
  NextPrompt({
    sessionId: 's', inputActions,
    useInput: read => read({ draft: host.value, phase: 'plain' }),
    useChat: read => read({ nodes: [{ kind: 'user', seq: 1, content: [{ type: 'text', text: 'abcd' }] }] }),
  })
  let scans = 0
  document.querySelectorAll = selector => { scans++; return Element.prototype.querySelectorAll.call(document, selector) }
  for (const event of [
    { key: 'ArrowRight' }, { key: 'Tab' }, { key: 'ArrowDown' },
    { key: 'ArrowUp', shiftKey: true }, { key: 'ArrowUp', metaKey: true },
    { key: 'Escape', repeat: true },
  ]) assert.equal(document.emit('keydown', { target: host, ...event }), false)
  assert.equal(scans, 0)
  assert.equal(document.emit('keydown', { target: host, key: 'ArrowUp' }), true)
  assert.deepEqual(writes, ['abcd'])
  assert.equal(scans, 1)
})

test('the Lexical caret fallback only walks the text once for a collapsed selection', async t => {
  const { editorSelectionOffsets } = await import('../src/client/editor.ts')
  const { host } = setup({ lexical: true })
  globalThis.NodeFilter = { SHOW_TEXT: 4 }
  t.after(() => { delete globalThis.NodeFilter })
  const nodes = [{ textContent: 'abc' }, { textContent: 'def' }]
  host.contains = node => nodes.includes(node)
  const selection = { rangeCount: 1, anchorNode: nodes[1], focusNode: nodes[1], anchorOffset: 2, focusOffset: 2 }
  document.getSelection = () => selection
  let walks = 0
  document.createTreeWalker = () => {
    walks++
    let i = 0
    return { nextNode: () => nodes[i++] ?? null }
  }
  assert.deepEqual(editorSelectionOffsets(host), { start: 5, end: 5 })
  assert.equal(walks, 1)
  selection.focusOffset = 0
  assert.deepEqual(editorSelectionOffsets(host), { start: 3, end: 5 })
})
