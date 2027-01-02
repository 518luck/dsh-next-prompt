/**
 * Standalone build for dsh-next-suggestion: a node-half lib plus the browser client
 * bundle in the DSH __ModuleLoader__ closure-factory format. Externals (react
 * and the official @deepseek-ai platform packages) are resolved from the
 * browser module table, never bundled; everything else inlines.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { UserConfig } from 'tsdown'
import { compileConfig } from './src/configSchema.ts'

/** Package version, stamped into the client bundle. */
const VERSION = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version

/** The plugin id stamped into the __ModuleLoader__.load handoff. */
const ID = 'dsh-next-suggestion'

/** Platform-module externals answered by the browser module table at runtime. */
const EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-conversation',
  '@deepseek-ai/dsh-client-ui-conversation/client',
  '@deepseek-ai/dsh-client-ui-primitives/client',
  '@deepseek-ai/dsh-client-ui-slots',
]

const NODE_ENV = 'production'

// Validate before shipping. Neither runtime has to parse the built-in file.
const { settings, preview } = compileConfig(readFileSync(new URL('./dsh-next-suggestion.yaml', import.meta.url), 'utf8'))
const inlineConfig = {
  name: 'next-suggestion-config',
  load(id: string) {
    if (!/\/configDefaults\.[jt]s$/.test(id)) return null
    return `export const DEFAULT_SETTINGS = ${JSON.stringify(settings)}
            export const PREVIEW = ${JSON.stringify(preview)}`
  },
}

export default [
  {
    name: ID,
    plugins: [inlineConfig],
    entry: ['lib/types/index.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    deps: { onlyBundle: ['yaml'] },
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  } satisfies UserConfig,
  {
    name: `${ID}/client`,
    entry: { client: 'src/client/index.ts' },
    plugins: [inlineConfig],
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    // DSH's module table has no node:buffer or process shims.
    alias: { yaml: fileURLToPath(new URL('./browser/index.js', import.meta.resolve('yaml/package.json'))) },
    // Shared modules export host-only parsers. Drop YAML's unused browser entry,
    // including its top-level schema initialization, when no parser is called.
    treeshake: { moduleSideEffects: id => !id.includes('/yaml/browser/') },
    minify: true,
    dts: false,
    sourcemap: true,
    clean: false,
    deps: { neverBundle: EXTERNALS },
    define: {
      __NP_VERSION__: JSON.stringify(VERSION),
      'process.env.NODE_ENV': JSON.stringify(NODE_ENV),
      'import.meta.env.MODE': JSON.stringify(NODE_ENV),
      'import.meta.env': JSON.stringify({ MODE: NODE_ENV }),
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  } satisfies UserConfig,
]
