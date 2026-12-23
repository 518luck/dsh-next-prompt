/** Coalesce event bursts without leaving work behind after teardown. */
export function frameTask(run: () => void): { schedule(): void; cancel(): void } {
  let frame: number | null = null
  return {
    schedule(): void {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        run()
      })
    },
    cancel(): void {
      if (frame !== null) window.cancelAnimationFrame(frame)
      frame = null
    },
  }
}
