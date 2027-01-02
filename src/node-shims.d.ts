/**
 * Minimal ambient declarations for the few Node APIs the host half uses.
 *
 * The package deliberately compiles with `"types": []`: the client half runs in
 * a browser, and pulling `@types/node` in globally would let Node globals
 * (`process`, `Buffer`, fs) type-check inside browser code. Declaring only the
 * surface used here keeps both halves honest, and documents the host's exact
 * filesystem contract.
 *
 * @module dsh-next-suggestion/node-shims
 */

declare module 'node:buffer' {
  export const Buffer: { byteLength(text: string): number; from(text: string): Uint8Array }
}

declare module 'node:crypto' {
  export function createHash(algorithm: 'sha256'): {
    update(input: string): { digest(encoding: 'hex'): string }
  }
}

declare module 'node:fs' {
  export function readFileSync(path: URL, encoding: 'utf8'): string
}

declare module 'node:fs/promises' {
  /** Create a directory; `recursive` makes an existing one a no-op. */
  export function mkdir(path: string, options: { recursive: true; mode?: number }): Promise<string | undefined>
  /** Append one string to a file, creating it when absent. */
  export function appendFile(path: string, data: string, options: { mode: number }): Promise<void>
  export function readdir(path: string, options: { withFileTypes: true }): Promise<{ name: string; isFile(): boolean }[]>
  export function writeFile(path: string, data: string | Uint8Array, options: { flag: 'wx'; mode: number }): Promise<void>
  export function unlink(path: string): Promise<void>
  /** Rename or replace a path. */
  export function rename(from: string, to: string): Promise<void>
  /** File metadata; only `size` is read. */
  export function stat(path: string): Promise<{ size: number }>
}

declare module 'node:os' {
  /** The current user's home directory. */
  export function homedir(): string
}

declare module 'node:path' {
  /** Join path segments with the platform separator. */
  export function join(...parts: string[]): string
}

declare const process: {
  readonly env: Readonly<Record<string, string | undefined>>
}
