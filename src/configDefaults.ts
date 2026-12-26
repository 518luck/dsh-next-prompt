// Direct source consumers read the file. The build inlines the compiled result.
import { compileConfig } from './configSchema.ts'
import { CONFIG_SOURCE } from './configSource.ts'

export const { settings: DEFAULT_SETTINGS, preview: PREVIEW } = compileConfig(CONFIG_SOURCE)
