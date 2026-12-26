/** Built-in prediction settings and the read-only preview. */
import { hintKeys, isHintKey, parseHints, type PredictionSettings, type PreferenceHints } from './configSchema.ts'
import { DEFAULT_SETTINGS, PREVIEW } from './configDefaults.ts'

export { parseSettings, type PredictionSettings, type PreferenceHints } from './configSchema.ts'
export { DEFAULT_SETTINGS }

/** Keep only user changes so an untouched installation follows new bundled defaults. */
export function hintOverride(value: unknown): PreferenceHints | null {
  const defaults = DEFAULT_SETTINGS.preferenceHints
  if (!value) return null
  try {
    const hints = parseHints(value, defaults)
    return hintKeys.some(key => hints[key] !== defaults[key]) ? hints : null
  } catch {
    return null
  }
}

/** JSON scalars are valid YAML. Keep ordinary prompts readable as a literal block. */
export function settingsYaml(settings: PredictionSettings): string {
  return PREVIEW.parts.map(({ prefix, key, literal }) => {
    if (isHintKey(key)) return prefix + JSON.stringify(settings.preferenceHints[key])
    if (literal && key === 'prompt' && settings.prompt && !/^[ \t\n]|\n$|[\r\0]/.test(settings.prompt)) {
      return prefix + '|-\n  ' + settings.prompt.replace(/\n(?!\n)/g, '\n  ')
    }
    return prefix + JSON.stringify(settings[key])
  }).join('') + PREVIEW.suffix
}
