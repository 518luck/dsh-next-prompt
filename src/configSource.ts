// Direct Node consumers (tests and the local evaluation script) use the file.
// Both distributed bundles inline this module at build time.
import { readFileSync } from 'node:fs'
export const CONFIG_SOURCE = readFileSync(new URL('../dsh-next-prompt.yaml', import.meta.url), 'utf8')
