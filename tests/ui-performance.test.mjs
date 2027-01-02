import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { attachLearning, flushLearning } from './learning-host.mjs'

// A deterministic DOM boundary counts actual calls made by the production
// overlay/panel modules. It does not implement their scheduling or rendering.
const counts = { created: 0, text: 0, traceReads: 0, controls: 0, rect: 0, overlayRect: 0, computedStyle: 0, minHeight: 0, status: 0, observes: 0, active: 0, aborted: 0, returned: 0 }
const frames = new Map()
const observers = new Set()
let frameId = 0
const resetCounts = () => { for (const key of ['created', 'text', 'traceReads', 'controls', 'rect', 'overlayRect', 'computedStyle', 'minHeight']) counts[key] = 0 }
class Events {
  listeners = new Map()
  addEventListener(type, fn) { const set = this.listeners.get(type) ?? new Set(); set.add(fn); this.listeners.set(type, set) }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) }
  emit(type, event = {}) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ target: this, preventDefault() {}, stopPropagation() {}, ...event }) }
  listenerCount() { return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0) }
}
class Element extends Events {
  constructor(tag = 'div') {
    super()
    counts.created += 1
    this.tagName = tag.toUpperCase()
    this.children = []
    this.parentElement = null
    this.dataset = {}
    this.className = ''
    this._text = ''
    this.value = ''
    this.scrollTop = 0
    this.open = false
    const styles = {}
    this.style = new Proxy(styles, {
      get(target, key) { return target[key] ?? '' },
      set(target, key, value) { if (key === 'minHeight') counts.minHeight += 1; target[key] = value; return true },
    })
    this.classList = {
      contains: value => this.className.split(' ').includes(value),
      add: value => { if (!this.classList.contains(value)) this.className = `${this.className} ${value}`.trim() },
      remove: value => { this.className = this.className.split(' ').filter(item => item !== value).join(' ') },
      toggle: (value, on) => on ? this.classList.add(value) : this.classList.remove(value),
    }
  }
  set textContent(value) { counts.text += 1; this._text = value; for (const child of this.children) child.parentElement = null; this.children = [] }
  get textContent() {
    if (this.className === 'dsh-np-trace-text') counts.traceReads += 1
    return this._text + this.children.map(child => child.textContent).join('')
  }
  appendChild(child) {
    if (child.tagName === '#FRAGMENT') { for (const item of [...child.children]) this.appendChild(item); return child }
    child.remove()
    child.parentElement = this
    this.children.push(child)
    return child
  }
  append(...children) { for (const child of children) this.appendChild(child) }
  replaceChildren(...children) { for (const child of this.children) child.parentElement = null; this.children = []; this._text = ''; this.append(...children) }
  remove() { if (this.parentElement !== null) { const at = this.parentElement.children.indexOf(this); if (at >= 0) this.parentElement.children.splice(at, 1); this.parentElement = null } }
  contains(node) { return this === node || this.children.some(child => child.contains(node)) }
  get isConnected() { return this === document.body || this === document.head || this.parentElement?.isConnected === true }
  setAttribute(name, value) { if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value; else this[name] = value }
  getAttribute(name) { return this[name] ?? null }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()))
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1))
    if (selector.startsWith('[role="')) return selector === `[role="${this.role}"]`
    const tagAndData = /^(\w+)?\[data-([\w-]+)(?:="([^"]*)")?\]$/.exec(selector)
    if (tagAndData) {
      const [, tag, name, value] = tagAndData
      const key = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      return (!tag || this.tagName === tag.toUpperCase()) && key in this.dataset && (value === undefined || this.dataset[key] === value)
    }
    if (selector === '[class*="placeholder"]') return this.className.includes('placeholder')
    return this.tagName === selector.toUpperCase()
  }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null }
  getBoundingClientRect() {
    counts.rect += 1
    if (this.classList.contains('dsh-np-suggest')) {
      counts.overlayRect += 1
      const width = Number.parseFloat(this.style.width) || 500
      const line = Number.parseFloat(this.style.lineHeight) || 20
      const natural = Math.max(1, Math.ceil(this.textContent.length / Math.max(1, Math.floor(width / 7)))) * line
      const height = this.style.height === 'auto' ? natural : Number.parseFloat(this.style.height) || natural
      return { left: Number.parseFloat(this.style.left) || 0, top: Number.parseFloat(this.style.top) || 0, width, height }
    }
    const base = this.rect ?? { left: 100, top: 500, width: 500, height: 40 }
    const height = Math.max(base.height, Number.parseFloat(this.style.minHeight) || 0)
    return { ...base, height, top: base.top - (height - base.height), bottom: base.top + base.height }
  }
  get offsetHeight() { return this.classList.contains('dsh-np-trace') ? 420 : 40 }
}
class Textarea extends Element {
  constructor() { super('textarea') }
  blur() { document.activeElement = document.body; this.emit('blur') }
}
class Document extends Events {
  constructor() { super(); this.head = new Element('head'); this.body = new Element('body'); this.hidden = false; this.activeElement = this.body }
  createElement(tag) { return tag === 'textarea' ? new Textarea() : new Element(tag) }
  createElementNS(_ns, tag) { return new Element(tag) }
  createDocumentFragment() { return new Element('#fragment') }
  querySelectorAll(selector) { return [...this.head.querySelectorAll(selector), ...this.body.querySelectorAll(selector)] }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}
const document = new Document()
const window = new Events()
window.innerWidth = 1400
window.innerHeight = 900
window.requestAnimationFrame = fn => { const id = ++frameId; frames.set(id, fn); return id }
window.cancelAnimationFrame = id => frames.delete(id)
window.getComputedStyle = () => {
  counts.computedStyle += 1
  return { font: '14px sans-serif', fontSize: '14px', lineHeight: '20px', letterSpacing: 'normal', getPropertyValue: () => '0' }
}
const stored = new Map()
window.localStorage = {
  getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value),
  removeItem: key => stored.delete(key),
}
Object.assign(globalThis, { document, window, Node: Element, Element, HTMLElement: Element, HTMLTextAreaElement: Textarea,
  ResizeObserver: class {
    constructor(fn) { this.fn = fn; this.targets = new Set(); observers.add(this) }
    observe(target) { this.targets.add(target) }
    disconnect() { this.targets.clear(); observers.delete(this) }
  },
  MutationObserver: class {
    constructor(fn) { this.fn = fn; observers.add(this) }
    observe() {}
    disconnect() { observers.delete(this) }
  },
})
const card = new Element()
card.dataset.composerCard = ''
const editor = new Textarea()
const placeholder = new Element()
placeholder.dataset.composerPlaceholder = ''
const trigger = new Element('button')
trigger.className = 'dsh-np-trace-trigger'
trigger.rect = { left: 100, top: 600, width: 28, height: 28 }
card.append(editor, placeholder, trigger)
document.body.append(card)
const { setActiveBridge } = await import('../src/client/predict.ts')
const { installStyle, showSuggestion, hideSuggestion, openTrace, disposeOverlay } = await import('../src/client/overlay.ts')
const { bindPanelComposer, updatePanel, setTab, panelNode, setSessionId, getRouteChoice, setRouteChoice, panelStatus } = await import('../src/client/tracePanel.ts')
const { filterOptions, modelOptions } = await import('../src/client/routePickers.ts')
const { DEFAULT_SETTINGS, parseSettings } = await import('../src/config.ts')
const { setTranslator, zh } = await import('../src/client/i18n.ts')
const { getPrefs, setPref, learnPreferences, learningSummary } = await import('../src/client/prefs.ts')
let latest = { active: false, events: [] }
const subscriptions = new Set()
const usage = { contextCount: 12, contextBytes: 1.5 * 1024 ** 2, metricBytes: 512 * 1024,
  maxCount: 100, maxBytes: 100 * 1024 ** 2, maxMetricBytes: 40 * 1024 ** 2 }
const bridge = {
  note() {}, metric() {}, async predict() { throw new Error('no model calls in this test') },
  async storageUsage() { return usage },
  async status() { counts.status += 1; return latest },
  async models() { return [{ provider: 'p', model: 'm', label: 'Model', efforts: ['low', 'high'] }] },
  async routeInfo() { return { provider: 'p', model: 'm', efforts: ['low', 'high'], contextWindow: 100000 } },
  observe(signal) {
    counts.observes += 1
    counts.active += 1
    let done = false
    let pending
    const queue = [latest]
    const subscription = { push(frame) { if (done) return; if (pending) { const resolve = pending; pending = undefined; resolve({ done: false, value: frame }) } else queue.push(frame) } }
    subscriptions.add(subscription)
    const stop = () => {
      if (done) return
      done = true
      counts.active -= 1
      subscriptions.delete(subscription)
      if (pending) pending({ done: true })
      pending = undefined
    }
    signal.addEventListener('abort', () => { counts.aborted += 1; stop() }, { once: true })
    return { [Symbol.asyncIterator]() { return this },
      next() { if (done) return Promise.resolve({ done: true }); if (queue.length) return Promise.resolve({ done: false, value: queue.shift() }); return new Promise(resolve => { pending = resolve }) },
      return() { counts.returned += 1; stop(); return Promise.resolve({ done: true }) },
    }
  },
}
function flushFrame() { const queued = [...frames.values()]; frames.clear(); for (const fn of queued) fn(0) }
async function settle() { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); if (frames.size) flushFrame() } }
function emit(frame) { latest = frame; for (const subscription of subscriptions) subscription.push(frame) }
function setup() { document.hidden = false; document.activeElement = document.body; setActiveBridge(bridge); installStyle(); setTab('prediction') }

// Mount the real composer, prediction hook and panel together for a settled reply.
// Only a single React render is needed. Drive the debounce with the test clock.
const hooks = 'data:text/javascript,' + encodeURIComponent(`
  export const cleanups = []
  export const useEffect = f => cleanups.push(f())
  export const useRef = current => ({ current })
  export const useMemo = f => f()
  export const useCallback = f => f
  export const useSyncExternalStore = (_, read) => read()
`)
const loader = registerHooks({
  resolve(id, context, next) {
    return id === 'react' ? { shortCircuit: true, url: hooks } : next(id, context)
  },
  load(url, context, next) {
    if (url.endsWith('/NextPrompt.tsx')) return { shortCircuit: true, format: 'module-typescript', source: readFileSync(new URL(url), 'utf8') }
    return next(url, context)
  },
})
const { NextPrompt } = await import('../src/client/NextPrompt.tsx')
const { cleanups } = await import(hooks)
loader.deregister()

function mountComposer(t, sessionId, host, predict) {
  window.setTimeout = window.requestAnimationFrame
  window.clearTimeout = window.cancelAnimationFrame
  t.after(() => {
    for (const off of cleanups.splice(0)) off?.()
    delete window.setTimeout
    delete window.clearTimeout
  })
  document.activeElement = host
  setActiveBridge({ ...bridge, predict, async cachedPrediction() {} })
  NextPrompt({
    sessionId, inputActions: { setDraft: assert.fail },
    useInput: read => read({ phase: 'plain', draft: host.value }),
    useChat: read => read({ nodes: [
      { kind: 'user', seq: 1, content: [{ type: 'text', text: '检查服务' }] },
      { kind: 'assistant', seq: 2, blocks: [{ kind: 'text', text: '服务正常' }] },
    ] }),
  })
}

const { mountAssistantSettings } = await import('../src/client/tracePanelView.ts')
let settings
let pickers
let disposeSettings
function openSettings() {
  settings = new Element()
  settings.className = 'dsh-np-settings'
  document.body.appendChild(settings)
  disposeSettings = mountAssistantSettings(settings, next => { counts.controls += 1; pickers = next })
  return settings
}
function closeSettings() {
  disposeSettings?.()
  settings?.remove()
  settings = disposeSettings = pickers = undefined
}
test.afterEach(async () => {
  closeSettings()
  disposeOverlay()
  setSessionId('')
  setRouteChoice({})
  setPref('promptOverride', '')
  setPref('personalize', false)
  await settle()
  assert.equal(counts.active, 0)
  assert.equal(frames.size, 0)
})

test('100 scroll events coalesce to one rect read and zero text reconstruction', () => {
  setup()
  assert.equal(showSuggestion('从另一个角度考虑这个问题。'.repeat(18), editor), true)
  const ghost = document.querySelector('.dsh-np-suggest')
  const text = ghost.querySelector('.dsh-np-text')
  resetCounts()
  for (let i = 0; i < 100; i += 1) window.emit('scroll', { target: document.body })
  assert.equal(frames.size, 1)
  flushFrame()
  assert.equal(counts.rect, 1)
  assert.equal(counts.overlayRect, 0)
  assert.equal(counts.computedStyle, 0)
  assert.equal(counts.created, 0)
  assert.equal(counts.minHeight, 0)
  assert.equal(ghost.querySelector('.dsh-np-text'), text)
  resetCounts()
  for (let i = 0; i < 100; i += 1) {
    window.emit('resize')
    for (const observer of observers) observer.fn([])
  }
  assert.equal(frames.size, 1)
  flushFrame()
  assert.equal(counts.rect, 1, 'unchanged size needs only the host rect')
  assert.equal(counts.overlayRect, 0, 'unchanged width/font does not remeasure text')
  assert.equal(counts.created, 0)
  assert.equal(counts.minHeight, 0, 'observer feedback cannot rewrite identical minHeight')
})

test('a layout shift that moves the composer without resizing it repaints the ghost', t => {
  setup()
  const column = new Element()
  column.dataset.conversationScroll = ''
  document.body.append(column)
  column.append(card)
  const previousRect = editor.rect
  t.after(() => {
    editor.rect = previousRect
    document.body.append(card)
    column.remove()
  })
  assert.equal(showSuggestion('检查一下当前改动。', editor), true)
  const ghost = document.querySelector('.dsh-np-suggest')
  const observer = [...observers].find(item => item instanceof ResizeObserver && item.targets.has(editor))
  assert.ok(observer, 'the overlay observes the composer host')
  assert.ok(observer.targets.has(column), 'and the layout ancestor whose resize moves the composer')
  const left = ghost.style.left
  editor.rect = { ...(previousRect ?? { left: 100, top: 500, width: 500, height: 40 }), left: 40 }
  observer.fn([{ target: column }])
  flushFrame()
  assert.notEqual(ghost.style.left, left)
  assert.equal(ghost.style.left, '40px')
})

test('closing a dialog and opening the gear previews the cached reply without enabling hidden acceptance', async t => {
  setup()
  let calls = 0
  const text = '再核对一下接口返回。'
  mountComposer(t, 'main', editor, async () => { calls++; return { text } })
  await settle()
  assert.equal(document.querySelector('.dsh-np-text').textContent, text)
  const dialog = new Element('dialog')
  document.body.append(dialog)
  for (const observer of observers) observer.fn([{ type: 'childList', target: document.body, addedNodes: [dialog] }])
  dialog.remove()
  document.activeElement = document.body
  assert.equal(document.querySelector('.dsh-np-suggest'), null)
  openTrace()
  await settle()
  assert.equal(panelNode().querySelector('.dsh-np-prediction-text').textContent, text)
  document.emit('keydown', { key: 'Tab', target: document.body })
  document.emit('keydown', { key: 'Escape' }) // close the panel
  document.activeElement = editor
  card.emit('focusin', { target: editor })
  assert.equal(document.querySelector('.dsh-np-text').textContent, text)
  document.emit('keydown', { key: 'Escape', target: editor }) // explicitly dismiss the suggestion
  openTrace()
  await settle()
  assert.equal(panelNode().querySelector('.dsh-np-prediction-text').textContent, '暂无建议')
  assert.equal(calls, 1)
})

function embeddedComposer(t) {
  const other = new Element()
  other.dataset.composerCard = ''
  other.dataset.conversationSession = 'embedded'
  other.getAttribute = name => name === 'data-conversation-session' ? 'embedded' : null
  const otherEditor = new Textarea()
  const gear = new Element('button')
  gear.className = 'dsh-np-trace-trigger'
  gear.rect = { left: 450, top: 580, width: 28, height: 28 }
  other.append(otherEditor, gear)
  document.body.appendChild(other)
  t.after(() => { other.remove(); document.activeElement = document.body })
  return otherEditor
}

test('panel focus and placement follow the selected composer when two sessions are open', async t => {
  setup()
  const { editorHost } = await import('../src/client/editor.ts')
  const otherEditor = embeddedComposer(t)
  setSessionId('embedded')
  openTrace()
  await settle()
  assert.equal(panelNode().style.left, '450px')
  document.activeElement = panelNode().querySelector('.dsh-np-retry')
  assert.equal(editorHost('embedded'), otherEditor)
  assert.equal(editorHost('other'), null)
})

async function refreshWhileUnfocused(t, draft) {
  setup()
  const second = embeddedComposer(t)
  second.value = draft
  const response = Promise.withResolvers()
  let signal
  mountComposer(t, 'embedded', second, (request, abort) => {
    if (request.mode === 'auto') return Promise.resolve({ text: '原来的建议' })
    signal = abort
    return response.promise
  })
  openTrace()
  await settle()
  panelNode().querySelector('.dsh-np-retry').emit('click')
  assert.equal(signal.aborted, false)
  document.activeElement = editor
  document.emit('pointerdown', { target: editor })
  showSuggestion('主会话的建议', editor)
  response.resolve({ text: '嵌入会话的新建议' })
  await settle()
  assert.equal(signal.aborted, false)
  assert.equal(document.querySelector('.dsh-np-text').textContent, '主会话的建议')
  document.activeElement = second
  second.parentElement.emit('focusin', { target: second })
  openTrace()
  await settle()
  assert.equal(panelNode().querySelector('.dsh-np-prediction-text').textContent, '嵌入会话的新建议')
  assert.equal(second.value, draft)
  if (!draft) assert.equal(document.querySelector('.dsh-np-text').textContent, '嵌入会话的新建议')
}

test('switching focus during manual refresh retains the result without touching a draft', t => refreshWhileUnfocused(t, '我的草稿'))
test('switching focus during manual refresh delays painting until the empty editor regains focus', t => refreshWhileUnfocused(t, ''))

test('settings combines input and learning in one of three pages without opening a trace stream', async () => {
  setup()
  const panel = openSettings()
  await settle()
  const tabs = panel.querySelectorAll('.dsh-np-tab')
  const panes = panel.querySelectorAll('.dsh-np-pane')
  assert.deepEqual(tabs.map(tab => tab.textContent), ['预测设置', '输入与偏好', '数据与隐私'])
  assert.deepEqual(tabs.map(tab => tab.dataset.tab), ['model', 'input', 'privacy'])
  assert.equal(panes.length, tabs.length)
  for (const tab of tabs) assert.equal(tab.querySelector('svg').getAttribute('stroke'), 'currentColor')
  assert.equal(panes[0].querySelector('select'), null)
  assert.deepEqual(panes[0].querySelectorAll('.dsh-np-picker'), [pickers.model.host, pickers.effort.host])
  assert.equal(panes[0].querySelector('.dsh-np-temperature').type, 'range')
  assert.equal(panes[1].children.length, 0, 'input settings wait for the first visit')
  assert.equal(panes[2].children.length, 0, 'privacy settings wait for the first visit')
  tabs[1].emit('click')
  assert.deepEqual(panes[1].querySelectorAll('h3').map(h => h.textContent), ['输入辅助', '偏好学习'])
  const helpers = panes[1].querySelector('.dsh-np-assistance').querySelectorAll('.dsh-np-helper-switch')
  assert.deepEqual(helpers.map(button => button.getAttribute('aria-label')),
    ['显示按键提示', '方向键召回历史', '跨会话历史记忆'])
  assert.ok(panes[1].querySelector('.dsh-np-learning').querySelector('.dsh-np-learning-switch'))
  assert.equal(panes[1].querySelectorAll('.dsh-np-toggle').length, 4)
  assert.equal(panel.querySelector('.dsh-np-preview'), null)
  for (const index of [2, 1, 0]) {
    tabs[index].emit('click')
    await settle()
    assert.equal(tabs[index].getAttribute('aria-pressed'), 'true')
    assert.deepEqual(panes.filter(p => p.style.display !== 'none'), [panes[index]])
    assert.equal(pickers === null, index !== 0)
  }
  assert.equal(panes[1].querySelector('.dsh-np-helper-switch'), helpers[0], 'returning to a page reuses its controls')
  assert.equal(panel.querySelectorAll('.dsh-np-setting-tip').length, 1)
  tabs[2].emit('click')
  const metrics = panes[2].querySelector('.dsh-np-metrics-toggle')
  const capture = panes[2].querySelector('.dsh-np-contexts-toggle')
  assert.equal(capture.getAttribute('aria-checked'), 'false')
  capture.emit('click')
  await settle()
  assert.equal(getPrefs().saveContexts, true)
  metrics.emit('click')
  await settle()
  assert.equal(getPrefs().saveContexts, false)
  assert.equal(capture.parentElement.style.display, 'none')
  metrics.emit('click')
  assert.equal(counts.active, 0)
  assert.equal(panelNode(), null)
})

test('privacy loads sizes only on entry and refresh, and clears each category only after confirmation', async t => {
  setup()
  setTranslator(key => zh[key])
  t.after(() => { setTranslator(key => key); setPref('metrics', true) })
  let current = usage
  let reads = 0
  const clears = []
  setActiveBridge({
    ...bridge,
    async storageUsage() { reads++; return current },
    async clearStorage(target) {
      clears.push(target)
      current = { ...current, ...(target === 'contexts' ? { contextBytes: 0, contextCount: 0 } : { metricBytes: 0 }) }
      return current
    },
  })
  const panel = openSettings()
  await settle()
  assert.equal(reads, 0)
  const privacy = panel.querySelector('button[data-tab="privacy"]')
  privacy.emit('click')
  await settle()
  const section = panel.querySelector('.dsh-np-storage')
  const total = section.querySelector('.dsh-np-storage-total')
  const contexts = section.querySelector('button[data-clear="contexts"]')
  const metrics = section.querySelector('button[data-clear="metrics"]')
  const warning = section.querySelector('.dsh-np-confirm')
  const [cancel, confirm] = warning.querySelectorAll('button')
  assert.equal(total.textContent, '2 MiB')
  assert.match(section.textContent, /12 \/ 100 条 · 1.5 MiB \/ 100 MiB/)
  assert.match(section.textContent, /采纳统计（含旧日志）512 KiB \/ 40 MiB/)
  assert.match(panel.textContent, /完整预测上下文/)
  assert.doesNotMatch(panel.textContent, /8,?000 个字符|按接受键/)
  setPref('metrics', false)
  for (let i = 0; i < 5; i++) {
    updatePanel({ active: true, reasoning: String(i), events: [] })
    await settle()
  }
  assert.equal(reads, 1)
  assert.equal(contexts.disabled, false, 'existing data stays manageable with tracking off')
  current = { ...usage, contextCount: 16 }
  section.querySelector('.dsh-np-storage-refresh').emit('click')
  await settle()
  assert.equal(reads, 2)
  assert.match(section.textContent, /16 \/ 100 条/)
  metrics.emit('click')
  assert.match(warning.textContent, /清空本机采纳统计/)
  cancel.emit('click')
  assert.equal(warning.style.display, 'none')
  assert.deepEqual(clears, [])
  contexts.emit('click')
  assert.match(warning.textContent, /清空本机所有预测记录/)
  assert.notEqual(warning.style.display, 'none')
  assert.deepEqual(clears, [])
  confirm.emit('click')
  assert.equal(contexts.disabled, true)
  await settle()
  assert.deepEqual(clears, ['contexts'])
  assert.equal(total.textContent, '512 KiB')
  assert.equal(contexts.disabled, true)
  assert.equal(metrics.disabled, false)
  metrics.emit('click')
  panel.querySelector('button[data-tab="model"]').emit('click')
  privacy.emit('click')
  await settle()
  assert.equal(warning.style.display, 'none')
  assert.equal(reads, 3)
  metrics.emit('click')
  confirm.emit('click')
  await settle()
  assert.deepEqual(clears, ['contexts', 'metrics'])
  assert.equal(total.textContent, '0 B')
  assert.equal(metrics.disabled, true)
  assert.equal(getPrefs().metrics, false)
  assert.equal(counts.active, 0)
})

test('privacy reports read and clear failures, recovers on refresh and ignores a stale host response', async () => {
  setup()
  const old = Promise.withResolvers()
  setActiveBridge({ ...bridge, storageUsage: () => old.promise })
  const panel = openSettings()
  panel.querySelector('button[data-tab="privacy"]').emit('click')
  const section = panel.querySelector('.dsh-np-storage')
  const refresh = section.querySelector('.dsh-np-storage-refresh')
  const clear = section.querySelector('button[data-clear="contexts"]')
  assert.equal(refresh.disabled, true)
  let fail = true
  setActiveBridge({
    ...bridge,
    async storageUsage() { if (fail) throw new Error('host down'); return usage },
    async clearStorage() { throw new Error('permission denied') },
  })
  await settle()
  old.resolve(usage)
  await settle()
  assert.match(section.textContent, /storage.loadError/)
  assert.equal(clear.disabled, true)
  assert.equal(refresh.disabled, false)
  fail = false
  refresh.emit('click')
  await settle()
  assert.equal(clear.disabled, false)
  clear.emit('click')
  section.querySelector('.dsh-np-confirm').querySelectorAll('button')[1].emit('click')
  await settle()
  assert.match(section.textContent, /storage.clearError/)
  assert.equal(refresh.disabled, false)
  assert.equal(clear.disabled, true)
})

test('accepting a suggestion returns to the composer and releases the quick view', async () => {
  setup()
  const { markAccepted } = await import('../src/client/overlay.ts')
  openTrace()
  await settle()
  markAccepted()
  await settle()
  assert.equal(panelNode(), null)
  assert.equal(counts.active, 0)
})

test('settings link closes the quick view and both surfaces share one switch', async () => {
  setup()
  installStyle(() => { openSettings(); return true })
  openTrace()
  await settle()
  const quick = panelNode()
  quick.querySelector('.dsh-np-enable').emit('click')
  await settle()
  quick.querySelector('.dsh-np-open-settings').emit('click')
  await settle()
  assert.equal(panelNode(), null)
  assert.equal(counts.active, 0)
  const enable = settings.querySelector('.dsh-np-settings-enable')
  assert.equal(enable.getAttribute('aria-checked'), 'false')
  enable.emit('click')
  await settle()
  assert.equal(getPrefs().enabled, true)
  closeSettings()
  openTrace()
  await settle()
  assert.equal(panelNode().querySelector('.dsh-np-enable').getAttribute('aria-checked'), 'true')
})

test('quick view shows the current suggestion with retry as its only action and links to trace details', async () => {
  setup()
  setSessionId('active')
  let ghost
  const calls = []
  const unbind = bindPanelComposer('active', {
    canRequest: true, draft: '', suggestion: () => ghost, refreshing: () => false,
    requestNow() { calls.push('retry') },
  })
  try {
    openTrace()
    await settle()
    const panel = panelNode()
    assert.equal(panel.querySelector('.dsh-np-tab'), null)
    assert.equal(panel.querySelector('select'), null)
    assert.equal(panel.querySelector('textarea'), null)
    const home = panel.querySelector('.dsh-np-quick')
    updatePanel({ active: false, events: [], empty: true, inputTokens: 1140, contextWindow: 1000000,
      usage: { elapsedMs: 2, cached: true } })
    await settle()
    assert.match(home.textContent, /暂无建议/)
    assert.doesNotMatch(home.textContent, /1,140/)
    panel.querySelector('.dsh-np-inspect').emit('click')
    await settle()
    assert.equal(home.style.display, 'none')
    assert.match(panel.querySelector('.dsh-np-run-meta').textContent, /1,140 \/ 1,000,000/)
    panel.querySelector('.dsh-np-back').emit('click')
    await settle()
    assert.notEqual(home.style.display, 'none')
    assert.match(home.textContent, /缓存命中 · 2 ms/)
    const retry = panel.querySelector('.dsh-np-retry')
    assert.equal(retry.disabled, false)
    retry.emit('click')
    ghost = '帮我跑一下测试'
    showSuggestion(ghost, editor)
    await settle()
    assert.equal(panel.querySelector('.dsh-np-prediction-text').textContent, ghost)
    assert.notEqual(retry.style.display, 'none')
    const preview = panel.querySelector('.dsh-np-preview')
    assert.deepEqual(preview.querySelectorAll('button'), [retry])
    assert.equal(preview.textContent, ghost + '重新预测')
    retry.emit('click')
    ghost = undefined
    hideSuggestion()
    await settle()
    assert.doesNotMatch(preview.textContent, /帮我跑一下测试/)
    ghost = '请验证'
    showSuggestion(ghost, editor)
    await settle()
    assert.equal(preview.textContent, ghost + '重新预测')
    setSessionId('other')
    await settle()
    assert.equal(retry.disabled, true)
    assert.doesNotMatch(preview.textContent, /请验证/)
    assert.deepEqual(calls, ['retry', 'retry'])
  } finally {
    unbind()
  }
})

test('the panel keeps the original prediction and refresh control while a draft is edited or restored', async t => {
  setup()
  setSessionId('active')
  const original = '那这个接口现在具体返回什么？'
  let retries = 0
  let result = original
  let busy = false
  const controls = {
    canRequest: true, draft: original, suggestion: () => result, refreshing: () => busy,
    acceptedSuggestion: () => controls.draft === original ? original : undefined,
    requestNow() { retries++; busy = true },
  }
  t.after(bindPanelComposer('active', controls))
  openTrace()
  await settle()
  const home = panelNode().querySelector('.dsh-np-quick')
  const preview = home.querySelector('.dsh-np-prediction-text')
  const retry = home.querySelector('.dsh-np-retry')
  const badge = home.querySelector('.dsh-np-badge')
  updatePanel(null)
  await settle()
  assert.equal(preview.textContent, original)
  assert.equal(badge.textContent, '已采纳')
  assert.notEqual(badge.style.display, 'none')
  assert.notEqual(retry.style.display, 'none')
  assert.equal(retry.disabled, false)
  const stale = { active: false, sessionId: 'active', events: [], output: '上轮建议' }
  updatePanel({ ...stale, error: '上轮失败' })
  await settle()
  assert.equal(preview.textContent, original)
  assert.doesNotMatch(home.textContent, /上轮|等待回复/)
  controls.draft = '我改过的草稿'
  updatePanel(stale)
  await settle()
  assert.equal(preview.textContent, original)
  assert.equal(badge.style.display, 'none')
  assert.doesNotMatch(home.textContent, /上轮|暂停预测|我改过的草稿/)
  assert.equal(retry.disabled, false)
  retry.emit('click')
  updatePanel({ active: true, events: [] })
  await settle()
  assert.equal(retry.disabled, true)
  assert.equal(preview.textContent, original)
  retry.emit('click')
  assert.equal(retries, 1)
  busy = false
  result = '新的建议'
  updatePanel({ active: false, output: result, events: [] })
  await settle()
  assert.equal(preview.textContent, result)
  assert.equal(controls.draft, '我改过的草稿')
  assert.equal(retry.disabled, false)

  result = undefined
  updatePanel(stale)
  await settle()
  assert.equal(preview.textContent, controls.draft)
  assert.equal(badge.textContent, '当前草稿')
  assert.doesNotMatch(home.textContent, /上轮|暂停预测/)
  result = ''
  updatePanel({ active: false, empty: true, events: [] })
  await settle()
  assert.equal(preview.textContent, controls.draft)
  assert.equal(home.querySelector('.dsh-np-response').textContent, '暂无新建议')
  assert.notEqual(retry.style.display, 'none')
  assert.equal(retry.disabled, false)
  retry.emit('click')
  assert.equal(retries, 2)
})

test('prediction shows classified output separately from applied hints, clearing stale labels on silence', async t => {
  await attachLearning(t)
  setup()
  setPref('personalize', true)
  await flushLearning()
  openTrace()
  setTab('trace')
  await settle()
  const panel = panelNode()
  const labels = panel.querySelector('.dsh-np-labels')
  const hint = panel.querySelector('.dsh-np-hint-summary')
  const run = { active: false, events: [], output: '帮我复测一下', scene: 'delivered' }
  updatePanel({ ...run, shape: 'instruction', intent: 'verify', learningSamples: { style: 11, intent: 7 } })
  await settle()
  assert.match(labels.textContent, /场景助手已交付表达指令意图验证/)
  assert.match(hint.textContent, /本次提供的统计 · 表达 11 条 \/ 意图 7 条/)
  assert.equal(panel.querySelector('.dsh-np-assistance'), null)
  updatePanel(run)
  await settle()
  assert.match(labels.textContent, /表达未分类意图未分类/)
  assert.doesNotMatch(hint.textContent, /本次提供的统计/)
  updatePanel({ active: false, events: [], empty: true })
  await settle()
  assert.equal(labels.style.display, 'none')
})

test('Chinese trace groups interleaved checks and updates raw hover text when reusing rows', async t => {
  setTranslator(key => zh[key])
  t.after(() => setTranslator(key => key))
  setup()
  openTrace()
  setTab('trace')
  await settle()
  const log = panelNode().querySelector('.dsh-np-log')
  const model = [
    'routeInfo: resolving vendor/model',
    'routeInfo: raw={"name":"Flash","context":{"contextWindow":1000000}}',
    'routeInfo: efforts=["low","high","max"]',
  ]
  const dialog = 'gate: dialog open'
  const draft = 'gate: draft not empty (14 chars)'
  const checks = [...model, ...model, ...model, dialog, dialog, draft, draft, ...model, draft, ...model, ...model, draft, ...model, draft]
  const events = checks.map(text => ({ t: 0, text }))
  updatePanel({ active: false, events })
  await settle()
  const rows = log.querySelectorAll('.dsh-np-trace-line')
  assert.equal(rows.length, 3)
  assert.match(log.textContent, /预测触发检查/)
  assert.doesNotMatch(log.textContent, /0 ms|routeInfo:|gate:/)
  assert.deepEqual(rows.map(row => row.title), [model.join('\n'), dialog, draft])
  assert.deepEqual(rows.map(row => row.querySelector('.dsh-np-trace-count').textContent), ['7 次', '2 次', '5 次'])
  assert.match(rows[0].textContent, /Flash\n上下文 100 万 Token\n可选推理强度　低、高、最高/)
  assert.match(rows[1].textContent, /弹窗处于打开状态/)
  assert.match(rows[2].textContent, /输入框已有 14 个字符/)
  assert.equal(events.length, 28)
  const raw = 'restored prediction for this reply; no model calls'
  updatePanel({ active: false, startedAt: 100, events: [{ t: 0, text: raw }] })
  await settle()
  assert.equal(log.querySelectorAll('.dsh-np-trace-line').length, 1)
  assert.equal(rows[0].title, raw)
  assert.match(rows[0].textContent, /0 ms已复用本轮预测/)
  assert.doesNotMatch(log.textContent, /7 次|预测触发检查/)
  const replacement = { active: false, startedAt: 100, events: [{ t: 0, text: 'prediction cancelled' }] }
  updatePanel(replacement)
  flushFrame()
  assert.match(rows[0].textContent, /0 ms预测已取消/, 'a rolling log may replace events without changing length')
  updatePanel({ ...replacement, events: [{ t: 42, text: 'prediction cancelled' }] })
  flushFrame()
  assert.match(rows[0].textContent, /42 ms预测已取消/)
  setTranslator(key => key === 'trace.locale' ? 'en' : key)
  const translated = { ...panelStatus(), reasoning: 'updated' }
  updatePanel(translated)
  flushFrame()
  assert.match(rows[0].textContent, /42 msprediction cancelled/)
  updatePanel(null)
  flushFrame()
  assert.equal(log.querySelectorAll('.dsh-np-trace-line').length, 0)
  updatePanel(translated)
  flushFrame()
  assert.equal(log.querySelectorAll('.dsh-np-trace-line').length, 1)
})

test('input options and learning stay independent and switching tabs cancels a pending learning reset', async t => {
  const host = await attachLearning(t)
  setup()
  const original = getPrefs().globalHistory
  t.after(() => setPref('globalHistory', original))
  const panel = openSettings()
  const input = panel.querySelector('button[data-tab="input"]')
  input.emit('click')
  await settle()
  const history = panel.querySelectorAll('.dsh-np-helper-switch')[2]
  const learning = panel.querySelector('.dsh-np-learning')
  const toggle = learning.querySelector('.dsh-np-learning-switch')
  const warning = learning.querySelector('.dsh-np-confirm')
  toggle.emit('click')
  await flushLearning()
  await settle()
  assert.equal(getPrefs().globalHistory, original)
  learnPreferences('instruction', 'verify', 'implementation')
  await flushLearning()
  await settle()
  const changes = host.requests.length
  history.emit('click')
  await settle()
  assert.equal(getPrefs().globalHistory, !original)
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.equal(learningSummary().intent.total, 1)
  toggle.emit('click')
  assert.notEqual(warning.style.display, 'none')
  panel.querySelector('button[data-tab="model"]').emit('click')
  input.emit('click')
  await settle()
  assert.equal(warning.style.display, 'none')
  assert.equal(history.getAttribute('aria-checked'), String(!original))
  assert.equal(learningSummary().intent.total, 1)
  assert.equal(host.requests.length, changes)
})

test('learning section reflects new samples, switches dimensions and confirms before clearing host data', async t => {
  await attachLearning(t)
  setup()
  const panel = openSettings()
  await settle()
  panel.querySelector('button[data-tab="input"]').emit('click')
  await settle()
  const toggle = panel.querySelector('.dsh-np-learning-switch')
  const table = panel.querySelector('.dsh-np-counts')
  const body = table.querySelector('tbody')
  assert.equal(body.children.length, 0, 'disabled learning allocates no sample rows')
  const warning = panel.querySelector('.dsh-np-learning').querySelector('.dsh-np-confirm')
  const [cancel, confirm] = warning.querySelectorAll('button')
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.doesNotMatch(panel.textContent, /学习方式|帮我跑一下测试/)
  assert.equal(panel.querySelector('.dsh-np-learning-data').style.display, 'none')
  toggle.emit('click')
  await flushLearning()
  await settle()
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.notEqual(panel.querySelector('.dsh-np-learning-data').style.display, 'none')
  assert.match(table.textContent, /所有场景暂无记录0/)
  assert.equal(body.children.length, 1, 'the empty distribution only needs its total')
  assert.equal(panel.querySelector('.dsh-np-learning-data').querySelector('.dsh-np-note'), null)
  for (let i = 0; i < 3; i++) learnPreferences('instruction', 'verify', 'implementation')
  await flushLearning()
  await settle()
  assert.match(table.textContent, /完成修改验证 3 条（100%）3/)
  assert.equal(body.children.length, 2, 'only populated categories allocate rows')
  panel.querySelectorAll('.dsh-np-segment')[1].emit('click')
  await settle()
  assert.match(table.textContent, /验证指令 3 条（100%）3/)
  learnPreferences('question')
  await flushLearning()
  await settle()
  assert.match(table.textContent, /所有意图指令 3 条（75%）\n提问 1 条（25%）4/)
  toggle.emit('click')
  assert.notEqual(warning.style.display, 'none')
  cancel.emit('click')
  assert.equal(warning.style.display, 'none')
  assert.equal(learningSummary().intent.total, 3)
  toggle.emit('click')
  confirm.emit('click')
  await flushLearning()
  await settle()
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(panel.querySelector('.dsh-np-learning-data').style.display, 'none')
  assert.equal(body.children.length, 0)
  toggle.emit('click')
  await flushLearning()
  await settle()
  assert.equal(learningSummary().intent.total, 0)
  assert.doesNotMatch(table.textContent, /3 条（100%）/)
})

test('status bursts preserve controls, unsaved prompt, focus, details and scroll', async () => {
  setup()
  openTrace()
  await settle()
  const panel = panelNode()
  updatePanel({ active: false, events: [] })
  await settle()
  assert.ok(!panel.textContent.includes('是否思考'))
  assert.equal(panel.querySelector('.dsh-np-details'), null, 'the compact view defers trace DOM until first inspection')
  setTab('trace')
  flushFrame()
  assert.equal(panel.querySelector('.dsh-np-details').style.display, 'none')
  const settingsPage = openSettings()
  await settle()
  setTab('prediction')
  flushFrame()
  const prompt = settingsPage.querySelector('textarea')
  const details = panel.querySelector('.dsh-np-details')
  const advanced = settingsPage.querySelector('.dsh-np-advanced')
  advanced.open = true
  prompt.value = '尚未保存的编辑内容'
  prompt.scrollTop = 87
  details.open = true
  document.activeElement = prompt
  const status = { active: true, provider: 'p', model: 'm', thinking: true, reasoning: 'a', events: [{ t: 1, text: 'started' }] }
  updatePanel(status)
  await settle()
  resetCounts()
  for (let i = 0; i < 100; i += 1) updatePanel({ ...status, events: status.events.map(event => ({ ...event })) })
  assert.equal(frames.size, 0, 'identical wire snapshots schedule no render')
  for (let i = 0; i < 100; i += 1) updatePanel({ ...status, reasoning: `reasoning ${i}` })
  assert.equal(frames.size, 0, 'the compact view ignores reasoning updates')
  assert.equal(counts.created, 0, 'status updates create no settings DOM')
  assert.equal(settingsPage.querySelector('textarea'), prompt)
  assert.equal(prompt.value, '尚未保存的编辑内容')
  assert.equal(document.activeElement, prompt)
  assert.equal(prompt.scrollTop, 87)
  assert.equal(details.open, true)
  assert.equal(advanced.open, true, 'stream updates preserve the advanced editor disclosure')
  setTab('trace')
  flushFrame()
  assert.equal(details.querySelector('pre').textContent, 'reasoning 99', 'opening the trace paints the latest hidden update')
  const first = panel.querySelector('.dsh-np-trace-line')
  resetCounts()
  for (let i = 0; i < 100; i += 1) updatePanel({ ...status, events: structuredClone(status.events), reasoning: `next ${i}` })
  assert.equal(frames.size, 1, 'visible trace updates still coalesce')
  flushFrame()
  assert.equal(details.querySelector('pre').textContent, 'next 99')
  assert.equal(counts.traceReads, 0, 'cloned logs leave existing rows alone')
  assert.equal(counts.controls, 0, 'reasoning updates do not call into React settings')
  updatePanel({ ...status, events: [...status.events, { t: 2, text: 'next' }] })
  flushFrame()
  assert.equal(panel.querySelector('.dsh-np-trace-line'), first)
  assert.equal(counts.created, 3, 'one new log row creates exactly its div and two spans')
  setTab('prediction')
  flushFrame()
  const toggle = panel.querySelector('.dsh-np-enable')
  const enabled = getPrefs().enabled
  assert.equal(toggle.getAttribute('aria-checked'), String(enabled))
  toggle.emit('click')
  flushFrame()
  assert.equal(getPrefs().enabled, !enabled, 'panel control changes the existing prediction preference')
  assert.equal(toggle.getAttribute('aria-checked'), String(!enabled))
  setTab('trace')
  flushFrame()
  setTab('prediction')
  flushFrame()
  assert.equal(panel.querySelector('.dsh-np-enable'), toggle, 'switching pages preserves the control')
  setPref('enabled', enabled)
  flushFrame()
  assert.equal(toggle.getAttribute('aria-checked'), String(enabled), 'changes from another settings surface stay in sync')
})

test('visible panel owns one cancellable stream; hidden pages do no layout or background polling', async () => {
  setup()
  const statusBefore = counts.status
  openTrace()
  await settle()
  assert.equal(counts.active, 1)
  assert.equal(counts.status, statusBefore, 'observe opening frame replaces duplicate status RPCs')
  hideSuggestion()
  await settle()
  assert.equal(counts.active, 1, 'hiding a ghost does not disconnect an open panel')
  document.hidden = true
  document.emit('visibilitychange')
  await settle()
  assert.equal(counts.active, 0)
  resetCounts()
  for (let i = 0; i < 100; i += 1) { window.emit('scroll'); window.emit('resize') }
  emit({ active: true, events: [{ t: 10, text: 'hidden update' }] })
  await settle()
  assert.equal(frames.size, 0)
  assert.equal(counts.rect, 0)
  assert.equal(counts.created, 0)
  document.hidden = false
  document.emit('visibilitychange')
  await settle()
  assert.equal(counts.active, 1)
  document.emit('keydown', { key: 'Escape', keyCode: 229 })
  assert.ok(panelNode(), 'cancelling an IME composition leaves the panel open')
  document.emit('keydown', { key: 'Escape' })
  await settle()
  assert.equal(counts.active, 0)
  assert.equal(panelNode(), null)
})

test('an open panel recovers from late bridge setup and ignores old model lists', async () => {
  setup()
  setActiveBridge(null)
  openSettings()
  await settle()
  const pending = Promise.withResolvers()
  setActiveBridge({ ...bridge, models: () => pending.promise })
  await settle()
  let loads = 0
  let routes = 0
  setActiveBridge({
    ...bridge,
    async models() {
      loads++
      return loads === 1 ? [] : [{ provider: 'p', model: 'current', efforts: [] }]
    },
    async routeInfo() { routes++; return { provider: 'p', model: 'current', efforts: ['medium'] } },
  })
  await settle()
  assert.equal(loads, 1)
  assert.equal(routes, 1)
  assert.match(settings.querySelector('.dsh-np-model-name').textContent, /current/, 'a known route remains visible without a model list')
  closeSettings()
  openSettings()
  await settle()
  assert.equal(loads, 2, 'a temporary failure can be retried on reopen')
  pending.resolve([{ provider: 'p', model: 'obsolete', efforts: [] }])
  await settle()
  assert.deepEqual(pickers.model.options.map(option => option.label), ['跟随会话', 'current'])
  assert.deepEqual(pickers.effort.options.map(option => option.id), ['', 'medium'])
})

test('all three settings pages put help directly on label text without permanent icons or explanations', async t => {
  await attachLearning(t)
  setup()
  setTranslator(key => zh[key])
  t.after(() => setTranslator(key => key))
  const panel = openSettings()
  await settle()
  assert.ok(!panel.querySelector('.dsh-np-shortcuts'), 'shortcut instructions belong in help')
  assert.equal(panel.listenerCount(), 5, 'all labels share one set of host listeners')
  assert.match(document.head.textContent, /\.dsh-np-help\s*\{[^}]*cursor:\s*help\b/)
  const [model, combined, privacy] = panel.querySelectorAll('.dsh-np-pane')
  function checkHelp(pane, labels) {
    const targets = pane.querySelectorAll('.dsh-np-help')
    assert.equal(panel.listenerCount(), 5, 'visiting new pages adds no listeners')
    assert.ok(targets.every(target => target.listenerCount() === 0))
    assert.ok(targets.every(target => target.textContent && target.tagName !== 'BUTTON' && !target.querySelector('svg')))
    assert.ok(!pane.querySelectorAll('button').some(button => button.getAttribute('aria-label')?.endsWith('说明')))
    for (const label of labels) {
      const matches = targets.filter(target => target.textContent === label)
      assert.equal(matches.length, 1, label)
      const [target] = matches
      const help = target.getAttribute('aria-description')
      assert.ok(help?.trim(), label)
      assert.ok(!pane.textContent.includes(help), label + ' should not have an inline copy of its help')
    }
  }
  checkHelp(model, ['启用预测', '预测模型', '生成参数', '推理强度', '温度', '系统提示词'])
  assert.doesNotMatch(model.textContent, /自动预测和手动刷新共用|YAML 中的 previous/)
  panel.querySelector('button[data-tab="input"]').emit('click')
  const input = combined.querySelector('.dsh-np-assistance')
  const learning = combined.querySelector('.dsh-np-learning')
  checkHelp(input, ['输入辅助', '显示按键提示', '方向键召回历史', '跨会话历史记忆'])
  assert.match(input.querySelector('.dsh-np-switch-row').querySelector('.dsh-np-help').getAttribute('aria-description'), /Tab.*Esc.*Shift\+Space/s)
  assert.doesNotMatch(input.textContent, /首次接受预测后|输入前缀后|上限 200 条/)
  learning.querySelector('.dsh-np-learning-switch').emit('click')
  await flushLearning()
  await settle()
  checkHelp(learning, ['偏好学习', '跨会话学习', '场景与意图', '意图与表达', '上一条回复', '意图分布', '样本数'])
  assert.doesNotMatch(learning.textContent, /共享分类计数|不保存消息原文/)
  const sourceHelp = () => learning.querySelector('.dsh-np-source').querySelector('.dsh-np-help').getAttribute('aria-description')
  const byScene = sourceHelp()
  const dimension = learning.querySelectorAll('.dsh-np-segment')[1]
  const text = dimension.querySelector('.dsh-np-help')
  focusWithKeyboard(dimension)
  assert.equal(panel.querySelector('.dsh-np-setting-tip').textContent, text.getAttribute('aria-description'))
  helpEvent(dimension, 'blur')
  // The mock DOM dispatches to one element at a time. Simulate propagation to the button.
  const click = { preventDefault: assert.fail, stopPropagation: assert.fail }
  helpEvent(text, 'click', click)
  dimension.emit('click', click)
  checkHelp(learning, ['消息意图', '表达分布', '样本数'])
  assert.notEqual(sourceHelp(), byScene, 'changing the dimension must also update the header help')
  focusWithKeyboard(learning.querySelector('.dsh-np-source').querySelector('.dsh-np-help'))
  assert.equal(panel.querySelector('.dsh-np-setting-tip').textContent, sourceHelp())
  panel.querySelector('button[data-tab="privacy"]').emit('click')
  await settle()
  checkHelp(privacy, ['记录采纳数据', '保存完整预测上下文和建议', '本机磁盘占用', '预测记录', '采纳统计（含旧日志）'])
  const details = privacy.querySelectorAll('.dsh-np-help').map(target => target.getAttribute('aria-description')).join('\n')
  assert.match(details, /敏感/)
  assert.match(details, /~\/\.dsh\/dsh-next-suggestion\//)
  assert.doesNotMatch(privacy.textContent, /本机统计展示|在本机保存每次预测|自动删除最旧的记录/)
})

// The mock dispatches to one node at a time. Deliver capture events to the
// settings root with the actual descendant as the target.
function helpEvent(target, type, event = {}) {
  target.closest('.dsh-np-settings').emit(type, { target, ...event })
}
function focusWithKeyboard(element) {
  element.matches = selector => selector === ':focus-visible' || Element.prototype.matches.call(element, selector)
  helpEvent(element, 'focus')
  delete element.matches
}

test('root help listeners use capture for non-bubbling events and clean up on remount', () => {
  setup()
  const host = new Element()
  const listeners = new Map()
  host.addEventListener = (type, fn, capture) => {
    assert.equal(capture, true, type)
    assert.ok(!listeners.has(type))
    listeners.set(type, fn)
  }
  host.removeEventListener = (type, fn, capture) => {
    assert.equal(capture, true, type)
    assert.equal(listeners.get(type), fn)
    listeners.delete(type)
  }
  for (let i = 0; i < 2; i++) {
    const dispose = mountAssistantSettings(host, () => {})
    assert.deepEqual([...listeners.keys()].sort(), ['blur', 'click', 'focus', 'mouseenter', 'mouseleave'])
    dispose()
    assert.equal(listeners.size, 0)
  }
})

test('hovering text shows one tooltip until mouseleave, with keyboard and disclosure support', async t => {
  setup()
  setTranslator(key => zh[key])
  let pending
  window.setTimeout = fn => { pending = fn; return 1 }
  window.clearTimeout = () => { pending = undefined }
  Element.prototype.showPopover = function () { this.open = true }
  Element.prototype.hidePopover = function () { this.open = false }
  t.after(() => {
    setTranslator(key => key)
    delete window.setTimeout
    delete window.clearTimeout
    delete Element.prototype.showPopover
    delete Element.prototype.hidePopover
  })
  const panel = openSettings()
  await settle()
  const pane = panel.querySelector('.dsh-np-pane')
  const labels = pane.querySelectorAll('.dsh-np-help')
  assert.ok(labels.length > 0)
  const tips = panel.querySelectorAll('.dsh-np-setting-tip')
  assert.equal(tips.length, 1)
  const [tip] = tips
  assert.equal(tip.getAttribute('role'), 'tooltip')
  const hover = label => helpEvent(label, 'mouseenter', { clientX: 100, clientY: 130 })
  hover(pane.querySelector('.dsh-np-settings-enable'))
  hover(pane.querySelector('.dsh-np-temperature'))
  hover(pickers.effort.host)
  assert.equal(pending, undefined)
  const [first] = labels
  hover(first)
  helpEvent(first, 'mouseleave')
  assert.equal(pending, undefined)
  for (const label of labels) {
    hover(label)
    assert.equal(tip.open, false)
    pending()
    assert.equal(tip.open, true)
    assert.equal(tip.textContent, label.getAttribute('aria-description'))
    helpEvent(label, 'mouseleave')
    assert.equal(tip.open, false)
  }
  assert.equal(first.tabIndex, 0)
  helpEvent(first, 'focus')
  assert.equal(tip.open, false, 'mouse focus does not open keyboard help')
  focusWithKeyboard(first)
  assert.equal(tip.open, true)
  document.emit('keydown', { key: 'Escape', target: first })
  assert.equal(tip.open, false)
  helpEvent(first, 'blur')
  const promptHelp = labels.find(label => label.textContent === '系统提示词')
  const summary = promptHelp.closest('summary')
  assert.ok(summary)
  hover(summary)
  assert.equal(pending, undefined, 'the surrounding disclosure is not a hover target')
  focusWithKeyboard(summary)
  assert.equal(tip.textContent, promptHelp.getAttribute('aria-description'))
  helpEvent(promptHelp, 'click', { preventDefault: assert.fail, stopPropagation: assert.fail })
  assert.equal(tip.open, false, 'click dismisses help without canceling the native disclosure')
  hover(first)
  pending()
  assert.equal(tip.open, true)
  panel.querySelector('button[data-tab="input"]').emit('click')
  assert.equal(tip.open, false)
  const inputHelp = panel.querySelectorAll('.dsh-np-pane')[1].querySelector('.dsh-np-help')
  focusWithKeyboard(inputHelp)
  assert.equal(tip.textContent, inputHelp.getAttribute('aria-description'))
  helpEvent(inputHelp, 'blur')
  assert.equal(tip.open, false)
  hover(inputHelp)
  assert.ok(pending)
  panel.querySelector('button[data-tab="model"]').emit('click')
  assert.equal(pending, undefined, 'switching pages cancels pending hover')
  hover(first)
  closeSettings()
  assert.equal(pending, undefined)
  assert.equal(panel.listenerCount(), 0)
})

test('settings help remains available without the Popover API and is released on close', async () => {
  setup()
  const panel = openSettings()
  await settle()
  const tip = panel.querySelector('.dsh-np-setting-tip')
  const label = panel.querySelector('.dsh-np-help')
  assert.ok(tip && label)
  assert.equal(tip.style.display, 'none')
  focusWithKeyboard(label)
  assert.notEqual(tip.style.display, 'none')
  assert.equal(tip.textContent, label.getAttribute('aria-description'))
  helpEvent(label, 'blur')
  assert.equal(tip.style.display, 'none')
  focusWithKeyboard(label)
  closeSettings()
  assert.equal(tip.style.display, 'none')
  assert.equal(tip.isConnected, false)
  assert.equal(panel.listenerCount(), 0)
})

test('prediction settings group the current model separately from generation parameters and the system prompt', async () => {
  setup()
  const flash = { provider: 'magpie', providerLabel: 'Magpie', model: 'go/flash', modelLabel: 'DeepSeek Flash', efforts: [] }
  setActiveBridge({
    ...bridge,
    async models() { return [flash] },
    async routeInfo(provider, model) { return { provider: provider || flash.provider, model: model || flash.model, efforts: [] } },
  })
  const panel = openSettings()
  await settle()
  const model = panel.querySelector('.dsh-np-model-group')
  const generation = panel.querySelector('.dsh-np-generation-group')
  const prompt = panel.querySelector('.dsh-np-advanced')
  assert.ok(model.parentElement === generation.parentElement)
  assert.deepEqual([model, generation].map(section => section.querySelector('h3').textContent), ['预测模型', '生成参数'])
  assert.ok(model.contains(pickers.model.host))
  assert.equal(pickers.model.buttonLabel, '跟随会话')
  assert.match(model.querySelector('.dsh-np-model-name').textContent, /DeepSeek Flash/)
  assert.match(model.querySelector('.dsh-np-model-provider').textContent, /Magpie/)
  assert.ok(generation.contains(pickers.effort.host))
  assert.ok(generation.querySelector('.dsh-np-temperature'))
  assert.match(generation.textContent, /推理强度.*温度/s)
  assert.match(prompt.querySelector('summary').textContent, /系统提示词/)
  assert.ok(!model.contains(prompt) && !generation.contains(prompt))
  assert.ok([model, generation, prompt].every(section => !section.contains(pickers.config.host)))

  // A saved model can be absent from the catalog. Both IDs may contain slashes.
  setRouteChoice({ provider: 'team/private', model: 'custom/reasoner' })
  await settle()
  assert.equal(pickers.model.buttonLabel, '指定模型')
  assert.equal(pickers.effort.buttonLabel, undefined, 'the effort button always uses the selected tier')
  assert.match(model.querySelector('.dsh-np-model-name').textContent, /custom\/reasoner/)
  assert.match(model.querySelector('.dsh-np-model-provider').textContent, /team\/private/)
})

test('model menu distinguishes routes with the same name and filters by vendor, label or route ID', () => {
  const first = { provider: 'magpie', providerLabel: 'Magpie', modelLabel: 'Flash · routing group', model: 'go/flash' }
  const other = { ...first, model: 'cn/flash' }
  const options = modelOptions([first, first, other, { ...first, provider: 'ds', providerLabel: 'DeepSeek' }], '跟随会话', {})
  assert.equal(options.length, 4)
  assert.equal(options[1].detail, undefined)
  assert.deepEqual(filterOptions(options, 'MAGPIE  Flash').map(option => option.detail), ['magpie/go/flash', 'magpie/cn/flash'])
  assert.deepEqual(filterOptions(options, 'magpie/cn/')[0].route, { provider: 'magpie', model: 'cn/flash' })
  assert.equal(filterOptions(options, 'unknown').length, 0)
})

test('model and effort menus update only the prediction route and clear effort on a model change', async () => {
  setup()
  openSettings()
  await settle()
  pickers.select(pickers.model.options[1].route)
  await settle()
  pickers.select(pickers.effort.options.find(option => option.id === 'high').route)
  await settle()
  assert.deepEqual(getRouteChoice(), { provider: 'p', model: 'm', effort: 'high' })
  assert.equal(pickers.effort.selectedId, 'high')
  pickers.select(pickers.effort.options[0].route)
  await settle()
  assert.deepEqual(getRouteChoice(), { provider: 'p', model: 'm' })
  pickers.select(pickers.effort.options[1].route)
  await settle()
  pickers.select(pickers.model.options[0].route)
  await settle()
  assert.deepEqual(getRouteChoice(), {})
})

test('settings describe the selected route without changing the last run or another session', async () => {
  setup()
  setSessionId('first')
  const routes = []
  setActiveBridge({
    ...bridge,
    async routeInfo(provider, model, sessionId) {
      routes.push([model, sessionId])
      return { provider: 'p', model: model || sessionId, sessionProvider: 'p', sessionModel: sessionId,
        efforts: model ? [] : ['low'] }
    },
  })
  openSettings()
  openTrace()
  await settle()
  const run = { active: false, sessionId: 'first', provider: 'p', model: 'first',
    inputTokens: 1000, contextWindow: 2000, efforts: ['low'], output: '旧会话建议', events: [] }
  updatePanel(run)
  setRouteChoice({ provider: 'p', model: 'override' })
  await settle()
  assert.equal(pickers.model.options[0].label, '跟随会话 · first')
  assert.ok(pickers.model.options.some(option => option.id === pickers.model.selectedId && option.route.model === 'override'),
    'a saved override remains visible even when the host model list omits it')
  assert.deepEqual(pickers.effort.options.map(option => option.id), [''], 'no effort tiers for the override')
  assert.equal(panelStatus().model, 'first')
  setTab('trace')
  await settle()
  assert.match(panelNode().querySelector('.dsh-np-run-meta').textContent, /50%/)
  setSessionId('second')
  await settle()
  updatePanel(run)
  await settle()
  assert.doesNotMatch(panelNode().textContent, /旧会话建议/)
  await settle()
  assert.equal(pickers.model.options[0].label, '跟随会话 · second')
  assert.match(settings.querySelector('.dsh-np-model-name').textContent, /override/, 'a fixed model survives the session change')
  assert.deepEqual(routes.at(-1), ['override', 'second'])
  setRouteChoice({ effort: 'unsupported' })
  await settle()
  assert.equal(pickers.effort.selectedId, '', 'an unavailable effort follows the host automatic fallback')
  assert.equal(pickers.model.options.some(option => option.route.model === 'override'), false)
  assert.match(settings.querySelector('.dsh-np-model-name').textContent, /second/, 'following the session shows its current model')
})

test('a failed route lookup can reuse tiers from the matching model list', async () => {
  setup()
  setActiveBridge({
    ...bridge,
    async routeInfo() { return { provider: 'p', model: 'm', efforts: [], error: 'lookup failed' } },
  })
  openSettings()
  await settle()
  assert.ok(pickers.effort.options.some(option => option.id === 'high'))
})

test('settings refresh for fallback route metadata but ignore unrelated stream updates', async () => {
  setup()
  setActiveBridge({
    ...bridge,
    async models() { return [] },
    async routeInfo() { return { efforts: [], error: 'lookup failed' } },
  })
  openSettings()
  await settle()
  const run = { active: true, sessionProvider: 'a', sessionModel: 'flash', provider: 'a', model: 'flash', efforts: ['low'], events: [] }
  updatePanel(run)
  await settle()
  assert.equal(pickers.effort.options[1].id, 'low')
  updatePanel({ ...structuredClone(run), reasoning: 'new token' })
  assert.equal(frames.size, 0)
  document.hidden = true
  document.emit('visibilitychange')
  updatePanel({ ...run, efforts: ['high'] })
  assert.equal(frames.size, 0)
  document.hidden = false
  document.emit('visibilitychange')
  await settle()
  assert.equal(pickers.effort.options[1].id, 'high')
})

test('another session taking over the status stream cannot strand a running trace', async () => {
  setup()
  setSessionId('a')
  openTrace()
  await settle()
  const own = { active: true, sessionId: 'a', events: [] }
  const other = { active: false, sessionId: 'b', output: '其他会话', events: [] }
  updatePanel(own)
  updatePanel(other)
  assert.ok(!panelStatus()?.active)
  assert.equal(panelStatus()?.output, undefined)
  updatePanel({ ...own, active: false, output: '本会话' })
  updatePanel(other)
  assert.equal(panelStatus().output, '本会话')
})

test('configuration preview reads live prediction settings without pinning the session or changing preferences', async () => {
  setup()
  const panel = openSettings()
  await settle()
  assert.equal(panel.querySelector('.dsh-np-config-host'), pickers.config.host)
  assert.equal(panel.querySelector('.dsh-np-advanced').open, false)
  assert.equal(pickers.config.followModel, 'p/m')
  const initialPrefs = getPrefs()
  const initialRoute = getRouteChoice()
  const yaml = parseSettings(pickers.config.read())
  assert.equal(yaml.provider, '')
  assert.equal(yaml.model, '')
  assert.equal(yaml.prompt, panel.querySelector('textarea').value)
  assert.equal(getPrefs(), initialPrefs)
  assert.equal(getRouteChoice(), initialRoute)
  setRouteChoice({ provider: 'other', model: 'custom/flash', effort: 'high' })
  await settle()
  assert.equal(pickers.config.followModel, '')
  const saved = parseSettings(pickers.config.read())
  assert.equal(saved.provider, 'other')
  assert.equal(saved.model, 'custom/flash')
  assert.equal(saved.effort, 'high')
})

test('advanced settings keep the prompt editor and configuration viewer without file controls', async () => {
  setup()
  const panel = openSettings()
  await settle()
  const advanced = panel.querySelector('.dsh-np-advanced')
  advanced.open = true
  assert.doesNotMatch(panel.textContent, /预测配置|导入\s*YAML|导出\s*YAML|重新导入/)
  assert.equal(panel.querySelectorAll('input').some(input => input.type === 'file'), false)
  assert.equal(panel.querySelector('.dsh-np-yaml-actions'), null)
  assert.ok(advanced.querySelector('textarea'))
  assert.equal(advanced.querySelector('.dsh-np-prompt-block').querySelector('button').textContent, '恢复默认')
  assert.ok(panel.contains(pickers.config.host))
  assert.ok(panel.contains(pickers.model.host))
  assert.ok(panel.contains(pickers.effort.host))
})

test('the old JSON template stays in the local backup and a focused editor respects changes from another window', async () => {
  setup()
  const key = 'dsh-next-suggestion.prefs'
  const initial = stored.get(key)
  const old = 'OUTPUT STRICT JSON ONLY:\n{"candidates":[],"selected":0}'
  const replace = value => {
    if (value === undefined) stored.delete(key)
    else stored.set(key, value)
    window.emit('storage', { key })
  }
  try {
    replace(JSON.stringify({ version: 3, data: { promptOverride: old } }))
    const panel = openSettings()
    await settle()
    const prompt = panel.querySelector('.dsh-np-prompt-block')
    const field = prompt.querySelector('textarea')
    assert.equal(field.value, DEFAULT_SETTINGS.prompt)
    assert.equal(prompt.querySelector('.dsh-np-pre').textContent, old)
    assert.equal(prompt.querySelector('.dsh-np-help').textContent, '查看旧版提示词备份（仅本机）')
    assert.doesNotMatch(pickers.config.read(), /OUTPUT STRICT JSON ONLY/)
    document.activeElement = field
    replace(JSON.stringify({ version: 6, data: { promptOverride: '另一个窗口的提示词', legacyPrompt: old } }))
    await settle()
    field.blur()
    assert.equal(field.value, '另一个窗口的提示词')
    assert.equal(getPrefs().promptOverride, field.value)
  } finally {
    closeSettings()
    replace(initial)
  }
})

test('the preview reflects saved temperature and prompt edits, and reset restores only the prompt', async () => {
  setup()
  const previous = getPrefs()
  try {
    setPref('temperature', 0.67)
    const panel = openSettings()
    await settle()
    const advanced = panel.querySelector('.dsh-np-advanced')
    advanced.open = true
    const field = advanced.querySelector('textarea')
    assert.equal(field.value, DEFAULT_SETTINGS.prompt)
    document.activeElement = field
    field.value = '只给一句话'
    field.blur()
    assert.equal(getPrefs().promptOverride, field.value)
    await settle()
    assert.equal(advanced.querySelector('.dsh-np-prompt-state').textContent, '已自定义')
    const slider = panel.querySelector('.dsh-np-temperature')
    assert.equal(slider.value, '0.67')
    slider.value = '0.8'
    slider.emit('input')
    assert.equal(panel.querySelector('.dsh-np-temperature-value').textContent, '0.8')
    slider.emit('change')
    assert.equal(getPrefs().temperature, 0.8)
    const preview = parseSettings(pickers.config.read())
    assert.equal(preview.temperature, 0.8)
    assert.equal(preview.prompt, '只给一句话')
    advanced.querySelector('.dsh-np-prompt-block').querySelector('button').emit('click')
    await settle()
    assert.equal(advanced.querySelector('.dsh-np-prompt-state').textContent, '使用默认')
    assert.equal(getPrefs().promptOverride, '')
    assert.equal(field.value, DEFAULT_SETTINGS.prompt)
    assert.deepEqual(parseSettings(pickers.config.read()), { ...preview, prompt: DEFAULT_SETTINGS.prompt })
  } finally {
    setPref('temperature', previous.temperature)
  }
})

test('closing a panel while editing commits the prompt before removing the field', async () => {
  setup()
  openSettings()
  await settle()
  const field = settings.querySelector('textarea')
  field.value = '尚未失焦的提示词'
  document.activeElement = field
  closeSettings()
  assert.equal(getPrefs().promptOverride, field.value)
})

test('teardown cancels queued geometry work and releases all owned listeners', () => {
  setup()
  showSuggestion('可以换个角度想想。', editor)
  window.emit('scroll')
  assert.equal(frames.size, 1)
  disposeOverlay()
  resetCounts()
  flushFrame()
  assert.equal(counts.rect, 0)
  assert.equal(observers.size, 0)
  assert.equal(window.listenerCount(), 0)
  assert.equal(document.listenerCount(), 0)
})

test('timeout status displays the failure and retry shortcut in both tabs without rebuilding controls', async () => {
  setup()
  openTrace()
  await settle()
  const panel = panelNode()
  const prompt = panel.querySelector('.dsh-np-retry')
  resetCounts()
  updatePanel({ active: false, error: '预测超时：等待模型首个内容超过 60 秒。', events: [] })
  flushFrame()
  assert.equal(counts.created, 0)
  assert.equal(panel.querySelector('.dsh-np-retry'), prompt)
  const settingsError = panel.querySelector('[data-prediction-error]')
  assert.match(settingsError.textContent, /60 秒/)
  assert.match(settingsError.textContent, /Ctrl\/Cmd\+Shift\+Space/)
  setTab('trace')
  flushFrame()
  const errors = panel.querySelectorAll('[data-prediction-error]')
  assert.match(errors.at(-1).textContent, /60 秒/)
  updatePanel({ active: false, empty: true, scene: 'unclear', events: [] })
  flushFrame()
  assert.equal(errors.at(-1).style.display, 'none', 'intentional silence is distinct from a failure')
})

test('panel distinguishes context window usage from total work and result cache hits', async () => {
  setup()
  openTrace()
  setTab('trace')
  await settle()
  const panel = panelNode()
  const status = { active: false, events: [], inputTokens: 250, contextWindow: 500,
    usage: { inputTokens: 999, outputTokens: 80, correctionTokens: 250, summaryTokens: 500,
      predictionCalls: 2, summaryCalls: 1, elapsedMs: 784, estimated: true } }
  updatePanel(status)
  await settle()
  assert.match(panel.textContent, /累计输入 999，输出 80/)
  assert.match(panel.textContent, /预测 2 次，摘要 1 次/)
  assert.match(panel.textContent, /摘要输入 500/)
  assert.match(panel.textContent, /纠正输入 250/)
  assert.match(panel.textContent, /含估算/)
  assert.match(panel.textContent, /50%/)
  updatePanel({ ...status, usage: { ...status.usage, cached: true } })
  await settle()
  assert.match(panel.textContent, /无新增模型调用/)
  assert.doesNotMatch(panel.textContent, /累计输入 999/)
})

test('page mutation observation lives only as long as a visible suggestion', async t => {
  setup()
  const { showPending } = await import('../src/client/overlay.ts')
  const watchers = () => [...observers].filter(observer => observer instanceof MutationObserver)
  assert.equal(watchers().length, 0)
  assert.equal(showPending(editor), true)
  assert.equal(watchers().length, 0, 'a pending request needs no page mutation callbacks')
  assert.equal(showSuggestion('继续核对', editor), true)
  assert.equal(watchers().length, 1)
  document.hidden = true
  document.emit('visibilitychange')
  assert.equal(watchers().length, 0)
  document.hidden = false
  document.emit('visibilitychange')
  assert.equal(watchers().length, 1)
  hideSuggestion()
  assert.equal(watchers().length, 0)
  const other = new Textarea()
  card.append(other)
  t.after(() => other.remove())
  assert.equal(showSuggestion('换个编辑器', other), true)
  other.remove()
  for (const observer of watchers()) observer.fn([])
  assert.equal(document.querySelector('.dsh-np-suggest'), null)
  assert.equal(watchers().length, 0)
})

test('scroll and resize listeners belong to visible surfaces, shared across panel and suggestion', async () => {
  setup()
  const listeners = () => ['scroll', 'resize'].map(type => window.listeners.get(type)?.size ?? 0)
  assert.deepEqual(listeners(), [0, 0])
  showSuggestion('看一下', editor)
  assert.deepEqual(listeners(), [1, 1])
  openTrace()
  await settle()
  assert.deepEqual(listeners(), [1, 1])
  hideSuggestion()
  assert.deepEqual(listeners(), [1, 1])
  document.hidden = true
  document.emit('visibilitychange')
  assert.deepEqual(listeners(), [0, 0])
  document.hidden = false
  document.emit('visibilitychange')
  await settle()
  assert.deepEqual(listeners(), [1, 1])
  showSuggestion('再看一下', editor)
  document.emit('keydown', { key: 'Escape' })
  assert.deepEqual(listeners(), [1, 1])
  hideSuggestion()
  assert.deepEqual(listeners(), [0, 0])
})

test('sibling scrolling and unrelated DOM updates do not trigger document searches or layout', async t => {
  setup()
  const sidebar = new Element()
  document.body.append(sidebar)
  t.after(() => sidebar.remove())
  showSuggestion('对照一下', editor)
  openTrace()
  await settle()
  const watcher = [...observers].find(observer => observer instanceof MutationObserver)
  const query = t.mock.method(document, 'querySelector')
  resetCounts()
  for (let n = 0; n < 100; n++) {
    window.emit('scroll', { target: sidebar })
    watcher.fn([{ type: 'childList', target: sidebar, addedNodes: [{ nodeType: 3 }] }])
  }
  assert.equal(frames.size, 0)
  assert.equal(counts.rect, 0)
  assert.equal(query.mock.callCount(), 0)
  window.emit('scroll', { target: document.body })
  assert.equal(frames.size, 1)
  flushFrame()
  assert.ok(counts.rect > 0)
  assert.equal(query.mock.calls.filter(c => c.arguments[0].includes('dialog')).length, 0)
  const wrapper = new Element()
  wrapper.append(new Element('dialog'))
  document.body.append(wrapper)
  t.after(() => wrapper.remove())
  watcher.fn([{ type: 'childList', target: document.body, addedNodes: [wrapper] }])
  assert.equal(document.querySelector('.dsh-np-suggest'), null)
})

test('a newly assigned dialog role and dialogs mounted in the background both retire suggestions', t => {
  setup()
  const modal = new Element()
  document.body.append(modal)
  t.after(() => modal.remove())
  assert.ok(showSuggestion('检查一下', editor))
  modal.setAttribute('role', 'alertdialog')
  const watcher = [...observers].find(observer => observer instanceof MutationObserver)
  watcher.fn([{ type: 'attributes', attributeName: 'role', target: modal }])
  assert.equal(document.querySelector('.dsh-np-suggest'), null)
  modal.setAttribute('role', 'region')
  assert.ok(showSuggestion('继续', editor))
  document.hidden = true
  document.emit('visibilitychange')
  modal.setAttribute('role', 'dialog')
  document.hidden = false
  document.emit('visibilitychange')
  assert.equal(document.querySelector('.dsh-np-suggest'), null)
  assert.equal(window.listeners.get('scroll')?.size, 0)
})
