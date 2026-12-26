/**
 * Prompt-history browsing: the bash rules the composer's ↑/↓ implements.
 *
 * Exercise the real arrow handler, with a narrow React and composer stand-in.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { prefixMatches, RESET_BROWSE } from '../src/client/browse.ts'

const loader = registerHooks({
  resolve(id, context, next) {
    const source = id === 'react' ? 'export const useCallback=f=>f'
      : id === './editor.ts' ? 'export const editorHost=()=>document.activeElement,editorSelectionOffsets=()=>null' : null
    return source ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(id, context)
  },
})
const { useBrowse } = await import('../src/client/useBrowse.ts')
loader.deregister()

function composer(history) {
  globalThis.HTMLTextAreaElement = class {}
  globalThis.document = { activeElement: { contains: () => true },
    getSelection: () => ({ isCollapsed: true, anchorNode: document.activeElement, rangeCount: 0 }) }
  const browseRef = { current: RESET_BROWSE }
  const state = {
    draft: '',
    get browse() { return browseRef.current },
    set browse(value) { browseRef.current = value },
    inputActions: {
      setDraft(text) { state.draft = text },
      captureInsertion() { return state.span ?? { start: state.draft.length, end: state.draft.length } },
    },
  }
  const browse = useBrowse({ liveRef: { current: state }, historyRef: { current: history }, browseRef })
  const handleArrow = key => {
    let prevented = false
    const consumed = browse.handleArrow({ key, preventDefault() { prevented = true }, stopPropagation() {} })
    assert.equal(prevented, consumed)
    return consumed
  }
  return { state, handleArrow }
}

const HISTORY = ['最早的一条', '修改登录逻辑', '修改支付逻辑', '最后一条']

test('↑ on an empty composer recalls the newest prompt first', () => {
  const c = composer(HISTORY)
  assert.equal(c.handleArrow('ArrowUp'), true)
  assert.equal(c.state.draft, '最后一条')
})

test('↑ keeps walking back and stops at the oldest entry', () => {
  const c = composer(HISTORY)
  // Newest is recalled on the first press, so reaching the oldest takes
  // history.length presses in total.
  for (let i = 0; i < HISTORY.length; i += 1) c.handleArrow('ArrowUp')
  assert.equal(c.state.draft, '最早的一条')
  // One more ↑ stays put: the list has a top edge, it does not wrap.
  c.handleArrow('ArrowUp')
  assert.equal(c.state.draft, '最早的一条')
})

test('↓ at the bottom edge returns to the live line after a plain recall', () => {
  const c = composer(HISTORY)
  // A plain recall only starts from an empty composer, so the pending line it
  // restores is that empty line — this is what makes ↑ then ↓ a no-op round
  // trip instead of stranding history text in the box.
  c.handleArrow('ArrowUp')
  assert.equal(c.state.draft, '最后一条')
  c.handleArrow('ArrowDown')
  assert.equal(c.state.draft, '')
  assert.deepEqual(c.state.browse, RESET_BROWSE)
})

test('↓ on the live line stays native so the caret can move', () => {
  const c = composer(HISTORY)
  assert.equal(c.handleArrow('ArrowDown'), false)
})

test('a typed prefix searches instead of recalling the newest entry', () => {
  const c = composer(HISTORY)
  c.state.draft = '修改'
  c.handleArrow('ArrowUp')
  assert.equal(c.state.draft, '修改支付逻辑', 'most recent prefix match wins')
  c.handleArrow('ArrowUp')
  assert.equal(c.state.draft, '修改登录逻辑', 'continuing ↑ walks the earlier match')
})

test('↓ past the last prefix match restores the typed prefix itself', () => {
  const c = composer(HISTORY)
  c.state.draft = '修改'
  c.handleArrow('ArrowUp')
  c.handleArrow('ArrowDown')
  assert.equal(c.state.draft, '修改')
  assert.deepEqual(c.state.browse, RESET_BROWSE)
})

test('a prefix with no match leaves the line untouched', () => {
  const c = composer(HISTORY)
  c.state.draft = '完全没有匹配的前缀'
  assert.equal(c.handleArrow('ArrowUp'), false)
  assert.equal(c.state.draft, '完全没有匹配的前缀')
  assert.deepEqual(c.state.browse, RESET_BROWSE)
})

test('empty history declines the key entirely', () => {
  const c = composer([])
  assert.equal(c.handleArrow('ArrowUp'), false)
})

test('prefixMatches keeps conversation order, newest last', () => {
  assert.deepEqual(prefixMatches(HISTORY, '修改'), [1, 2])
  assert.deepEqual(prefixMatches(HISTORY, ''), [0, 1, 2, 3])
  assert.deepEqual(prefixMatches(HISTORY, '最后'), [3])
  // Case-sensitive, like bash's history-search-backward.
  assert.deepEqual(prefixMatches(['Edit the file'], 'edit'), [])
})

test('prefix search skips nonmatches in both directions and remains case-sensitive', () => {
  const c = composer(['edit one', 'Edit the file', 'edit two', 'Edit again'])
  c.state.draft = 'edit'
  for (const [key, text] of [
    ['ArrowUp', 'edit two'], ['ArrowUp', 'edit one'], ['ArrowUp', 'edit one'],
    ['ArrowDown', 'edit two'], ['ArrowDown', 'edit'],
  ]) {
    assert.equal(c.handleArrow(key), true)
    assert.equal(c.state.draft, text)
  }
})

test('nearby matches do not visit the rest of a long history on each key', () => {
  const history = Array.from({ length: 10_000 }, (_, i) => 'prompt ' + i)
  let reads = 0
  const c = composer(new Proxy(history, { get(target, key) {
    if (/^\d+$/.test(String(key))) reads++
    return target[key]
  } }))
  c.state.draft = 'prompt'
  for (const key of ['ArrowUp', 'ArrowUp', 'ArrowDown']) assert.equal(c.handleArrow(key), true)
  assert.equal(c.state.draft, 'prompt 9999')
  assert.ok(reads <= 5, `only the anchor and nearest hit should be read, got ${reads}`)
})

test('an edit ends the browse session so ↓ stops restoring the old line', () => {
  const c = composer(HISTORY)
  c.state.draft = '修改'
  c.handleArrow('ArrowUp')
  assert.equal(c.state.draft, '修改支付逻辑')
  // The user edits the recalled line: the composer's draft effect resets browse.
  const edited = `${c.state.draft}（我改了）`
  if (c.state.browse.index !== -1 && edited !== c.state.browse.lastSet) c.state.browse = RESET_BROWSE
  assert.deepEqual(c.state.browse, RESET_BROWSE)
  c.state.draft = edited
  // ↓ no longer resumes the walk: there is no browse session to step back into,
  // and a non-empty draft means ↓ on the live line stays native.
  assert.equal(c.handleArrow('ArrowDown'), false)
  assert.equal(c.state.draft, edited)
  // The edited text is now just a prefix with no history match, so ↑ leaves it.
  assert.equal(c.handleArrow('ArrowUp'), false)
  assert.equal(c.state.draft, edited)
})

test('native editing wins for unmatched multiline drafts, selections and a caret before the end', () => {
  const c = composer(HISTORY)
  c.state.draft = '第一行\n第二行'
  assert.equal(c.handleArrow('ArrowUp'), false)
  c.state.draft = '修改'
  for (const span of [{ start: 1, end: 1 }, { start: 0, end: 2 }]) {
    c.state.span = span
    assert.equal(c.handleArrow('ArrowUp'), false)
    assert.equal(c.state.draft, '修改')
  }
  delete c.state.span
  assert.equal(c.handleArrow('ArrowUp'), true)
  c.state.span = { start: 2, end: 2 }
  assert.equal(c.handleArrow('ArrowDown'), false)
  assert.equal(c.state.draft, '修改支付逻辑')
})

test('a cached insertion span at the end cannot override a newer DOM selection', () => {
  const c = composer(HISTORY)
  c.state.draft = '修改'
  document.getSelection = () => ({ isCollapsed: false, anchorNode: document.activeElement })
  assert.equal(c.handleArrow('ArrowUp'), false)
  document.getSelection = () => ({ isCollapsed: true, anchorNode: document.activeElement, rangeCount: 1,
    getRangeAt: () => ({ cloneRange: () => ({ setEnd() {}, toString: () => '改' }) }) })
  document.activeElement.childNodes = []
  assert.equal(c.handleArrow('ArrowUp'), false)
  assert.equal(c.state.draft, '修改')
})
