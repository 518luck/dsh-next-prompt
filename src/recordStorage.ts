/** Host-only storage. Context files are never included in the client status. */
import { Buffer } from 'node:buffer'
import { appendFile, mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PredictionRecord, StorageTarget, StorageUsage } from './recordTypes.ts'

const MiB = 1024 * 1024
const DEFAULT_LIMITS = { maxCount: 100, maxBytes: 100 * MiB, metricFileBytes: 20 * MiB }
const CONTEXT_FILE = /^prediction-(\d{13})\.json$/
type ContextFile = { path: string; stamp: number; size: number }

// UTF-8 needs at most three bytes per UTF-16 code unit. Only scan large
// strings when the exact size can change the decision to allocate a buffer.
function oversized(text: string, limit: number): boolean {
  return text.length > limit || (text.length * 3 > limit && Buffer.byteLength(text) > limit)
}

/** Missing files are normal on first use. Surface all other errors to settings. */
async function orMissing<T>(operation: Promise<T>, fallback: T): Promise<T> {
  try { return await operation }
  catch (error) {
    if ((error as { code?: string })?.code === 'ENOENT') return fallback
    throw error
  }
}

export class RecordStorage {
  private readonly directory: string
  private readonly contexts: string
  private readonly metrics: string
  private readonly rotated: string
  private readonly limits: typeof DEFAULT_LIMITS
  private pending: Promise<unknown> = Promise.resolve()
  private batch: string[] | undefined
  private contextBatch: { files: ContextFile[] | undefined } | undefined

  constructor(directory: string, limits: Partial<typeof DEFAULT_LIMITS> = {}) {
    this.directory = directory
    this.contexts = join(directory, 'contexts')
    this.metrics = join(directory, 'metrics.jsonl')
    this.rotated = join(directory, 'metrics.1.jsonl')
    this.limits = { ...DEFAULT_LIMITS, ...limits }
  }

  /** Reads, clears and changes of record type end the current batch. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    this.batch = undefined
    this.contextBatch = undefined
    const result = this.pending.then(operation)
    this.pending = result.catch(() => {})
    return result
  }

  private write(operation: () => Promise<void>): void {
    void this.enqueue(operation).catch(error => console.warn('[dsh-next-suggestion] record write failed:', error))
  }

  metric(line: string): void {
    if (!this.batch) {
      const lines: string[] = []
      this.write(async () => {
        if (this.batch === lines) this.batch = undefined
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        for (let i = 0; i < lines.length; i += 64) await this.append(lines.slice(i, i + 64))
      })
      this.batch = lines
    }
    this.batch.push(line)
  }

  /** Rotate before the first line that would cross the limit. Never split a line. */
  private async append(lines: string[]): Promise<void> {
    let { size } = await orMissing(stat(this.metrics), { size: 0 })
    let batch = ''
    for (const line of lines) {
      const bytes = Buffer.byteLength(line)
      if (bytes > this.limits.metricFileBytes) continue
      if (size + bytes > this.limits.metricFileBytes) {
        if (batch) await appendFile(this.metrics, batch, { mode: 0o600 })
        await rename(this.metrics, this.rotated)
        batch = ''
        size = 0
      }
      batch += line
      size += bytes
    }
    if (batch) await appendFile(this.metrics, batch, { mode: 0o600 })
  }

  private async contextNames() {
    const entries = await orMissing(readdir(this.contexts, { withFileTypes: true }), [])
    return entries.filter(e => e.isFile() && CONTEXT_FILE.test(e.name)).map(e => e.name)
  }

  private async contextFiles(): Promise<ContextFile[]> {
    const names = await this.contextNames()
    return Promise.all(names.sort().map(async name => {
      const path = join(this.contexts, name)
      return { path, stamp: Number(CONTEXT_FILE.exec(name)![1]), size: (await stat(path)).size }
    }))
  }

  save(record: PredictionRecord): void {
    // Only saves already queued together share file sizes. Each new burst
    // observes edits on disk, and a failed mutation forces a fresh scan.
    const batch = this.contextBatch ?? { files: undefined }
    this.write(async () => {
      if (this.contextBatch === batch) this.contextBatch = undefined
      const { maxCount, maxBytes } = this.limits
      // Avoid allocating another copy when the transcript alone already exceeds the budget.
      const transcript = record.request.messages[0]?.content[0]?.text ?? ''
      if (maxCount < 1 || oversized(transcript, maxBytes)) return
      const json = JSON.stringify(record)
      if (oversized(json, maxBytes)) return
      const data = Buffer.from(json)
      const bytes = data.byteLength
      if (!batch.files) await mkdir(this.contexts, { recursive: true, mode: 0o700 })
      const files = batch.files ?? await this.contextFiles()
      batch.files = undefined
      let total = files.reduce((sum, file) => sum + file.size, bytes)
      // A burst may finish within one millisecond. Preserve insertion order on disk.
      const stamp = Math.max(Date.now(), (files.at(-1)?.stamp ?? 0) + 1)
      while (files.length >= maxCount || total > maxBytes) {
        const oldest = files.shift()!
        await unlink(oldest.path)
        total -= oldest.size
      }
      const path = join(this.contexts, `prediction-${String(stamp).padStart(13, '0')}.json`)
      await writeFile(path, data, { flag: 'wx', mode: 0o600 })
      files.push({ path, stamp, size: bytes })
      batch.files = files
    })
    this.contextBatch = batch
  }

  private async readUsage(): Promise<StorageUsage> {
    const [files, current, previous] = await Promise.all([
      this.contextFiles(), orMissing(stat(this.metrics), { size: 0 }), orMissing(stat(this.rotated), { size: 0 }),
    ])
    const { maxCount, maxBytes, metricFileBytes } = this.limits
    return {
      contextCount: files.length, contextBytes: files.reduce((sum, file) => sum + file.size, 0),
      metricBytes: current.size + previous.size, maxCount, maxBytes, maxMetricBytes: metricFileBytes * 2,
    }
  }

  usage(): Promise<StorageUsage> {
    return this.enqueue(() => this.readUsage())
  }

  clear(target: StorageTarget): Promise<StorageUsage> {
    return this.enqueue(async () => {
      if (target === 'contexts') {
        const names = await this.contextNames()
        // Keep the queue barrier even if one of the deletes fails.
        const results = await Promise.allSettled(names.map(name => unlink(join(this.contexts, name))))
        const failure = results.find(result => result.status === 'rejected')
        if (failure) throw failure.reason
      } else if (target === 'metrics') {
        await orMissing(unlink(this.metrics), undefined)
        await orMissing(unlink(this.rotated), undefined)
      } else throw new Error('Unknown storage target')
      return this.readUsage()
    })
  }
}
