/**
 * Prompt-history browsing: the bash rules the composer's ↑/↓ implements.
 *
 * `useBrowse.handleArrow` is a React hook, so the state machine is exercised
 * here through the same pure helpers it calls (`prefixMatches`, `BrowseState`,
 * `RESET_BROWSE`) plus a faithful transcription of the handler's branches.
 * What matters is the contract: which line ↑ recalls, when the walk stops, and
 * that the pending line always comes back at the bottom edge.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { prefixMatches, RESET_BROWSE, stepPrefix } from '../src/client/browse.ts'

/** A composer stand-in: draft in, draft out, browse state kept beside it. */
function composer(history) {
  const state = { draft: '', browse: RESET_BROWSE }
  const setDraft = (text) => { state.draft = text }
  const handleArrow = (key) => {
    if (history.length === 0) return false
    const browse = state.browse
    if (key === 'ArrowDown' && browse.index === -1) return false
    if (key === 'ArrowUp') {
      if (browse.index === -1) {
        if (state.draft !== '') {
          const matches = prefixMatches(history, state.draft)
          if (matches.length === 0) return true
          const index = matches[matches.length - 1] ?? 0
          state.browse = { index, saved: state.draft, lastSet: history[index], prefix: state.draft }
          setDraft(history[index])
        } else {
          const index = history.length - 1
          state.browse = { index, saved: '', lastSet: history[index] }
          setDraft(history[index])
        }
      } else if (browse.prefix !== undefined) {
        const stepped = stepPrefix(history, browse, -1)
        if (stepped !== null) { state.browse = stepped.state; setDraft(stepped.text) }
      } else {
        const index = Math.max(0, browse.index - 1)
        state.browse = { ...browse, index, lastSet: history[index] }
        setDraft(history[index])
      }
      return true
    }
    // ArrowDown
    if (browse.prefix !== undefined) {
      const stepped = stepPrefix(history, browse, 1)
      if (stepped !== null) { state.browse = stepped.state; setDraft(stepped.text) }
      else { state.browse = RESET_BROWSE; setDraft(browse.saved) }
    } else if (browse.index + 1 >= history.length) {
      state.browse = RESET_BROWSE
      setDraft(browse.saved)
    } else {
      const index = browse.index + 1
      state.browse = { ...browse, index, lastSet: history[index] }
      setDraft(history[index])
    }
    return true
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
  assert.equal(c.handleArrow('ArrowUp'), true)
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
  assert.equal(c.handleArrow('ArrowUp'), true)
  assert.equal(c.state.draft, edited)
})
