import assert from 'node:assert/strict'
import test from 'node:test'

// A deterministic DOM boundary counts actual calls made by the production
// overlay/panel modules. It does not implement their scheduling or rendering.
const counts = { created: 0, text: 0, rect: 0, overlayRect: 0, computedStyle: 0, minHeight: 0, status: 0, observes: 0, active: 0, aborted: 0, returned: 0 }
const frames = new Map()
const observers = new Set()
let frameId = 0
const resetCounts = () => { for (const key of ['created', 'text', 'rect', 'overlayRect', 'computedStyle', 'minHeight']) counts[key] = 0 }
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
  get textContent() { return this._text + this.children.map(child => child.textContent).join('') }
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
class Textarea extends Element { constructor() { super('textarea') } }
class Document extends Events {
  constructor() { super(); this.head = new Element('head'); this.body = new Element('body'); this.hidden = false; this.activeElement = this.body }
  createElement(tag) { return tag === 'textarea' ? new Textarea() : new Element(tag) }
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
window.localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) }
Object.assign(globalThis, { document, window, Node: Element, Element, HTMLElement: Element, HTMLTextAreaElement: Textarea,
  ResizeObserver: class {
    constructor(fn) { this.fn = fn; observers.add(this) }
    observe() {}
    disconnect() { observers.delete(this) }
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
const { updatePanel, setTab, panelNode } = await import('../src/client/tracePanel.ts')
const { getPrefs, setPref } = await import('../src/client/prefs.ts')
let latest = { active: false, events: [] }
const subscriptions = new Set()
const bridge = {
  note() {}, metric() {}, async predict() { throw new Error('no model calls in this test') },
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
function setup() { document.hidden = false; document.activeElement = document.body; setActiveBridge(bridge); installStyle(); setTab('settings') }
test.afterEach(async () => { disposeOverlay(); await settle(); assert.equal(counts.active, 0); assert.equal(frames.size, 0) })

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

test('status bursts preserve controls, unsaved prompt, focus, details and scroll', async () => {
  setup()
  openTrace()
  await settle()
  const panel = panelNode()
  updatePanel({ active: false, events: [] })
  await settle()
  assert.ok(!panel.textContent.includes('是否思考'))
  assert.ok(panel.textContent.includes('思考内容：当前没有思考'))
  const prompt = panel.querySelector('textarea')
  const details = panel.querySelector('details')
  const advanced = panel.querySelector('.dsh-np-advanced')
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
  assert.equal(frames.size, 1)
  flushFrame()
  assert.equal(counts.created, 0, 'status updates create no settings DOM')
  assert.equal(panel.querySelector('textarea'), prompt)
  assert.equal(prompt.value, '尚未保存的编辑内容')
  assert.equal(document.activeElement, prompt)
  assert.equal(prompt.scrollTop, 87)
  assert.equal(details.open, true)
  assert.equal(advanced.open, true, 'stream updates preserve the advanced editor disclosure')
  setTab('trace')
  flushFrame()
  const first = panel.querySelector('.dsh-np-trace-line')
  resetCounts()
  updatePanel({ ...status, events: [...status.events, { t: 2, text: 'next' }] })
  flushFrame()
  assert.equal(panel.querySelector('.dsh-np-trace-line'), first)
  assert.equal(counts.created, 3, 'one new log row creates exactly its div and two spans')
  const toggle = panel.querySelector('.dsh-np-enable')
  const enabled = getPrefs().enabled
  assert.equal(toggle.getAttribute('aria-checked'), String(enabled))
  toggle.emit('click')
  flushFrame()
  assert.equal(getPrefs().enabled, !enabled, 'panel control changes the existing prediction preference')
  assert.equal(toggle.getAttribute('aria-checked'), String(!enabled))
  setTab('settings')
  flushFrame()
  assert.equal(panel.querySelector('.dsh-np-enable'), toggle, 'the control remains available in both tabs')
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
  document.emit('keydown', { key: 'Escape' })
  await settle()
  assert.equal(counts.active, 0)
  assert.equal(panelNode(), null)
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
  const prompt = panel.querySelector('textarea')
  resetCounts()
  updatePanel({ active: false, error: '预测超时：等待模型首个内容超过 60 秒。', events: [] })
  flushFrame()
  assert.equal(counts.created, 0)
  assert.equal(panel.querySelector('textarea'), prompt)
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
