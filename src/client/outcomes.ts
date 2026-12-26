/** Accepted text is held only until the next local submission or composer disposal. */
import { getActiveBridge } from './predict.ts'
import { getPrefs } from './prefs.ts'

interface Insertion {
  text: string
  id: string
}

const pending = new Map<string, Insertion>()

export function trackInsertion(sessionId: string, insertion: Insertion): void {
  pending.set(sessionId, insertion)
}

export function forgetInsertion(sessionId: string): void {
  pending.delete(sessionId)
}

/**
 * Conservative estimate in Unicode code points. Recognize the entire inserted
 * suggestion inside a longer message, or the non-overlapping prefix and suffix
 * around an edit. A shared punctuation mark alone earns no credit.
 */
export function retainedCharacters(inserted: string, sent: string): number {
  const a = Array.from(inserted)
  if (sent.includes(inserted)) return a.length
  const b = Array.from(sent)
  const limit = Math.min(a.length, b.length)
  let left = 0
  while (left < limit && a[left] === b[left]) left++
  let right = 0
  while (right < limit - left && a.at(-1 - right) === b.at(-1 - right)) right++
  const kept = left + right
  return kept >= Math.max(2, a.length / 2) ? kept : 0
}

/** Measure retention independently of the model's classification of the send. */
export function observeSubmission(sessionId: string, text: string): void {
  const item = pending.get(sessionId)
  pending.delete(sessionId)
  if (item && getPrefs().metrics) {
    getActiveBridge()?.metric({ kind: 'submitted', id: item.id, retained: retainedCharacters(item.text, text) })
  }
}
