/** Test-only wall clock; advances real production deadline callbacks without sleeping. */
export function fakeClock() {
  const original = { now: Date.now, set: globalThis.setTimeout, clear: globalThis.clearTimeout }
  const timers = new Map()
  let now = original.now()
  let created = 0
  Date.now = () => now
  globalThis.setTimeout = (fn, delay, ...args) => {
    const id = ++created
    timers.set(id, { at: now + delay, run: () => fn(...args) })
    return id
  }
  globalThis.clearTimeout = id => { timers.delete(id) }
  return {
    timers,
    created: () => created,
    advance(ms) {
      const end = now + ms
      while (true) {
        const next = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        timers.delete(next[0])
        now = next[1].at
        next[1].run()
      }
      now = end
    },
    restore() { Date.now = original.now; globalThis.setTimeout = original.set; globalThis.clearTimeout = original.clear },
  }
}
