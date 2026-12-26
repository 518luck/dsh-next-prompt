/** Lossless text projection shared by the desktop UI and host predictor. */

export interface ContextEntry {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

/** Identify an exact reply within a session. Paging older history doesn't change
 * a stable node id. Older snapshots without ids use the complete text projection. */
export function replyKey(entries: readonly ContextEntry[], replyId?: string): string {
  const last = entries.at(-1)
  return replyId && last
    ? JSON.stringify([replyId, last.role, last.text])
    : JSON.stringify(entries.map(entry => [entry.role, entry.text]))
}

/**
 * Preserve the complete readable history. Window accounting belongs to the host
 * after it resolves the exact model, prompt and output reservation. The desktop
 * UI fallback must never pre-truncate messages or hide earlier intent from its
 * cache identity.
 */
export function buildPredictionContext<T extends ContextEntry>(entries: readonly T[]): T[] {
  return entries.filter((entry) => entry.text.trim() !== '')
}

/**
 * Read only known text/image block shapes. Images get an honest availability
 * note; image URLs, encoded data, tool output and inferred descriptions do not.
 */
export function predictionText(blocks: readonly unknown[]): string {
  let text = ''
  let images = 0
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    const entry = block as { kind?: unknown; type?: unknown; text?: unknown }
    if ((entry.kind === 'text' || entry.type === 'text') && typeof entry.text === 'string') {
      text += entry.text
    } else if (entry.kind === 'image' || entry.type === 'image') {
      images += 1
    }
  }
  if (images > 0) text += `\n[附件：${images} 张图片；图片内容未读取]`
  return text.trim()
}
