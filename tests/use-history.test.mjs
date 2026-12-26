import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { RESET_BROWSE } from '../src/client/browse.ts'
import { RING_CAP, RING_KEY } from '../src/client/historyRing.ts'
import { setPref } from '../src/client/prefs.ts'
import { attachLearning, flushLearning } from './learning-host.mjs'

// Run the hook with the real preference store and ring. Only React's stable
// refs and dependency-based effect scheduling are supplied by this harness.
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './outcomes.ts') {
      const source = 'export const observeSubmission=(...args)=>globalThis.hooks.submissions.push(args)'
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
    }
    if (specifier === 'react') {
      const source = 'export const useRef=v=>globalThis.hooks.ref(v), useEffect=(f,d)=>globalThis.hooks.effect(f,d), useCallback=f=>f'
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { useHistory } = await import('../src/client/useHistory.ts')
const { useBrowse } = await import('../src/client/useBrowse.ts')
loader.deregister()

function composer(t, stored) {
  let cursor
  const hooks = []
  const refs = { historyRef: { current: [] }, seenRef: { current: new Set() }, browseRef: { current: RESET_BROWSE } }
  const state = {
    writes: 0, stored, refs, submissions: [],
    render(messages, sessionId = 'a', newSession = false) {
      cursor = 0
      state.pending = useHistory({ sessionId, messages, newSession, ...refs })
      return refs.historyRef.current
    },
  }
  globalThis.hooks = {
    submissions: state.submissions,
    ref(value) { return hooks[cursor++] ??= { current: value } },
    effect(fn, deps) {
      const index = cursor++
      const previous = hooks[index]
      if (previous && deps.every((value, i) => previous.deps[i] === value)) return
      previous?.cleanup?.()
      hooks[index] = { deps, cleanup: fn() }
    },
  }
  globalThis.localStorage = {
    getItem(key) { return key === RING_KEY && state.stored ? JSON.stringify(state.stored) : null },
    setItem(key, value) { if (key === RING_KEY) { state.stored = JSON.parse(value); state.writes++ } },
  }
  setPref('globalHistory', !!stored)
  t.after(() => {
    for (const hook of hooks) hook.cleanup?.()
    delete globalThis.hooks
    delete globalThis.localStorage
  })
  return state
}

const message = (seq, text = String(seq)) => ({ seq, text })

function browseDraft(t, c, draft) {
  globalThis.HTMLTextAreaElement = class {}
  const host = new HTMLTextAreaElement()
  const card = { closest: () => null, querySelector: () => host }
  host.closest = key => key === '[data-composer-card]' ? card : null
  host.getAttribute = () => null
  globalThis.document = { activeElement: host, querySelectorAll: () => [card] }
  t.after(() => { delete globalThis.document; delete globalThis.HTMLTextAreaElement })
  const live = { draft, inputActions: { setDraft: text => { live.draft = text } } }
  const { handleArrow } = useBrowse({ ...c.refs, liveRef: { current: live } })
  return key => {
    host.selectionStart = host.selectionEnd = live.draft.length
    assert.equal(handleArrow({ key, preventDefault() {}, stopPropagation() {} }), true)
    return live.draft
  }
}

test('paging keeps the selected occurrence and pending draft through a prefix walk', t => {
  const c = composer(t)
  const arrow = browseDraft(t, c, '核对')
  const same = '核对接口返回'
  c.render([message(5, same), message(8, '核对页面'), message(10, same)])
  assert.equal(arrow('ArrowUp'), same)
  c.render([message(1, same), message(2, '早期问题')])
  assert.equal(arrow('ArrowUp'), '核对页面')
  c.render([message(7, '核对日志'), message(9, '其他问题')])
  assert.equal(arrow('ArrowDown'), same)
  assert.equal(arrow('ArrowDown'), '核对')
  assert.equal(c.refs.browseRef.current, RESET_BROWSE)
})

test('paging in either history mode leaves ↓ able to restore the pending line', t => {
  const c = composer(t)
  const arrow = browseDraft(t, c, '核对')
  c.render([message(8, '核对接口')])
  assert.equal(arrow('ArrowUp'), '核对接口')
  c.render([message(4, '核对页面')])
  assert.equal(arrow('ArrowDown'), '核对')
  setPref('globalHistory', true)
  assert.equal(arrow('ArrowUp'), '核对接口')
  c.render([message(2, '核对日志')])
  assert.equal(arrow('ArrowDown'), '核对')
})

test('↓ restores the draft if the older page evicts the recalled entry from a full global ring', t => {
  const c = composer(t, ['核对旧项', ...Array.from({ length: RING_CAP - 2 }, (_, i) => String(i)), '当前'])
  const arrow = browseDraft(t, c, '核对')
  c.render([message(8, '当前')])
  assert.equal(arrow('ArrowUp'), '核对旧项')
  c.render([message(4, '核对新增')])
  assert.equal(c.stored.includes('核对旧项'), false)
  assert.equal(arrow('ArrowDown'), '核对')
})

test('enabling an empty ring saves the current session immediately and skips unchanged renders', t => {
  const c = composer(t)
  c.render([message(1)])
  c.render([message(2)])
  setPref('globalHistory', true)
  assert.deepEqual(c.stored, ['1', '2'])
  c.render([message(2)])
  c.render([message(3, '1')])
  assert.equal(c.writes, 1)
  c.render([message(4)])
  assert.equal(c.writes, 2)
  assert.deepEqual(c.stored, ['1', '2', '4'])
})

test('disabling exits browsing and restores slid-out session messages with local duplicate rules', t => {
  const c = composer(t, ['external'])
  c.render([message(1), message(2)])
  c.render([message(3, '1')])
  assert.deepEqual(c.refs.historyRef.current, ['external', '1', '2'])
  c.refs.browseRef.current = { index: 0, saved: '', lastSet: 'external' }
  setPref('globalHistory', false)
  assert.equal(c.refs.browseRef.current, RESET_BROWSE)
  assert.deepEqual(c.refs.historyRef.current, ['1', '2', '1'])
  assert.deepEqual(c.render([message(1, 'new')], 'b'), ['new'])
  assert.deepEqual(c.stored, ['external', '1', '2'])
})

test('the cross-session limit applies in memory and never truncates the session log', t => {
  const c = composer(t, ['external'])
  const prompts = Array.from({ length: RING_CAP + 2 }, (_, i) => message(i))
  const expected = prompts.slice(-RING_CAP).map(item => item.text)
  assert.deepEqual(c.render(prompts), expected)
  assert.deepEqual(c.stored, expected)
  setPref('globalHistory', false)
  assert.deepEqual(c.refs.historyRef.current, prompts.map(item => item.text))
})

test('older pages are recalled before the existing tail in both modes', t => {
  const c = composer(t)
  c.render([message(4)])
  assert.deepEqual(c.render([message(3), message(4)]), ['3', '4'])
  setPref('globalHistory', true)
  assert.deepEqual(c.render([message(1), message(2), message(3)]), ['1', '2', '3', '4'])
  assert.deepEqual(c.stored, ['1', '2', '3', '4'])
})

test('re-enabling after a local backfill inserts older messages before an already persisted tail', t => {
  const c = composer(t, ['external', '3'])
  c.render([message(3)])
  assert.equal(c.writes, 0)
  setPref('globalHistory', false)
  c.render([message(1), message(2), message(3)])
  setPref('globalHistory', true)
  assert.deepEqual(c.stored, ['external', '1', '2', '3'])
  setPref('globalHistory', false)
  setPref('globalHistory', true)
  assert.equal(c.writes, 1)
})

test('only the first freshly submitted user message after a known tail is observed', t => {
  const c = composer(t)
  c.render([message(4), message(5)])
  c.render([message(3), message(4)])
  assert.deepEqual(c.submissions, [])
  c.render([message(2), message(7), message(6)])
  c.render([message(6), message(7)])
  c.render([message(8)], 'b')
  assert.deepEqual(c.submissions, [['a', '6']])
})

test('a submission without text counts as a boundary but is never recallable', t => {
  const c = composer(t)
  c.render([{ seq: 1, text: null }])
  c.render([message(2)])
  c.render([{ seq: 3, text: null }])
  assert.deepEqual(c.submissions, [['a', '2'], ['a', '']])
  assert.deepEqual(c.refs.historyRef.current, ['2'])
})

test('only a confirmed new session arms its first real send, never a loaded transcript', async t => {
  const c = composer(t)
  await attachLearning(t)
  setPref('personalize', true)
  await flushLearning()
  c.render([])
  c.render([message(3)])
  assert.equal(c.pending.current, undefined)
  c.render([message(1), message(3)])
  assert.equal(c.pending.current, undefined)
  c.render([], 'new', true)
  c.render([], 'new')
  c.render([message(1)], 'new')
  assert.equal(c.pending.current, 1)
  c.render([message(1)], 'old')
  assert.equal(c.pending.current, undefined)
  assert.deepEqual(c.submissions, [['new', '1']])
})

test('the latest send awaits labels independently of first-send retention and history paging', async t => {
  const c = composer(t)
  await attachLearning(t)
  c.render([message(3)])
  c.render([message(4)])
  assert.equal(c.pending.current, undefined)
  setPref('personalize', true)
  await flushLearning()
  c.render([message(1), message(6), message(5)])
  assert.equal(c.pending.current, 6)
  c.render([message(0), message(5), message(6)])
  assert.equal(c.pending.current, 6)
  c.render([message(7, null)])
  assert.equal(c.pending.current, undefined)
  c.render([message(8)])
  assert.equal(c.pending.current, 8)
  setPref('personalize', false)
  await flushLearning()
  assert.equal(c.pending.current, undefined)
  assert.deepEqual(c.submissions, [['a', '4'], ['a', '5'], ['a', ''], ['a', '8']])
})
