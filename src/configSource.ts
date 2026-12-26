import { readFileSync } from 'node:fs'

export const CONFIG_SOURCE = readFileSync(new URL('../dsh-next-prompt.yaml', import.meta.url), 'utf8')
