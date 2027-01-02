/**
 * Tiny observable for the composer's prediction activity.
 *
 * The trace button lives in a slot and must animate from state owned by the
 * prediction hook; this module is the seam between them. It carries one boolean
 * in enum form, not component state, so the hook can set it without
 * re-rendering the composer.
 *
 * @module dsh-next-suggestion/client/activity
 */

/** Whether a prediction is currently running. */
export type Activity = 'idle' | 'running'

let current: Activity = 'idle'
const listeners = new Set<() => void>()

/** The current activity (stable until {@link setActivity}). */
export function getActivity(): Activity {
  return current
}

/**
 * Set the activity; identical values are ignored.
 * @param next - the new activity.
 */
export function setActivity(next: Activity): void {
  if (current === next) return
  current = next
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // One faulty listener must not starve the others.
    }
  }
}

/**
 * Subscribe to activity changes.
 * @param listener - invoked after every change.
 * @returns the unsubscribe disposer.
 */
export function subscribeActivity(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
