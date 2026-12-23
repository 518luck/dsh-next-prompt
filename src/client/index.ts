/**
 * dsh-next-prompt, browser half: the composer prediction entry plus a settings
 * section with the plugin's switches, internationalized (zh/en follows the DSH
 * app locale).
 *
 * @module dsh-next-prompt/client
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the Context merge (ctx.slots) from the renderer service.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the ui-conversation SlotMap merge (the input.right entry).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the ui-settings SlotMap merge (the settings.section entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { NextPrompt } from './NextPrompt.tsx'
import { TraceButton } from './TraceButton.tsx'
import { SettingsSection } from './SettingsSection.tsx'
import { NS, en, zh, type TranslationKeys } from './i18n.ts'
import { setTranslator, T } from './i18n.ts'

// The slot registry types `locale` against this map; augmenting it is how a
// plugin declares its own dictionary namespace.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-next-prompt': TranslationKeys
  }
}
import { createBridge, getActiveBridge, mountContribution, setActiveBridge, type PredictBridge } from './predict.ts'
import { disposeOverlay, installStyle } from './overlay.ts'

/**
 * Build stamp: updated with every build so "which client is this page running"
 * is one console line (the module loader caches the plugin's client half in the
 * host process, so a page refresh alone can serve stale bytes).
 */
export const BUILD = '2026-10-26 dialog-aware'

/** Required services: the slot registry, the locale service. */
export const inject = ['slots', 'locale']

/** One-time style tag for the settings section. */
const SETTINGS_CSS = [
  '.dsh-np-settings{padding:4px 2px;}',
  '.dsh-np-title{margin:0 0 10px;font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);}',
  '.dsh-np-row{display:flex;align-items:flex-start;gap:8px;margin:8px 0;font-size:13px;line-height:1.5;',
  'color:var(--dsw-alias-label-primary);cursor:pointer;}',
  '.dsh-np-row input{margin-top:3px;accent-color:var(--dsw-static-blue-900);}',
  '.dsh-np-row-label{display:block;}',
  '.dsh-np-row-note{display:block;margin-top:2px;font-size:12px;color:var(--dsw-alias-label-tertiary);}',
  '.dsh-np-note{margin:10px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary);}',
  '.dsh-np-trace-trigger{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:2px 8px;',
  'font-size:12px;line-height:1.5;cursor:pointer;background:transparent;',
  'color:var(--dsw-alias-label-secondary);}',
  '.dsh-np-trace-trigger:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
].join('')

/**
 * Client plugin body: register the dictionaries, the composer entry and the
 * settings section.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  console.info(`[dsh-next-prompt] client build ${BUILD}`)
  const style = document.createElement('style')
  style.dataset.pluginCss = 'dsh-np-settings'
  style.textContent = SETTINGS_CSS
  document.head.appendChild(style)

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-next-prompt: dictionaries')
  setTranslator(ctx.locale.bind(NS))

  // Style first: the overlay hides the composer's own placeholder.
  installStyle()
  // Every module-level resource dies with this plugin instance.
  ctx.effect(() => () => {
    disposeOverlay()
    style.remove()
  }, 'dsh-next-prompt: overlay resources')

  // The prediction needs the `remote` service: mount this package's host face
  // from an injected child context, then publish the bridge to the composer.
  ctx.inject(['remote'], (remoteCtx) => {
    let disposed = false
    let ownedBridge: PredictBridge | null = null
    remoteCtx.effect(() => () => {
      disposed = true
      if (ownedBridge !== null && getActiveBridge() === ownedBridge) setActiveBridge(null)
    }, 'dsh-next-prompt: remote bridge')
    void mountContribution(remoteCtx).then((mounted) => {
      if (!mounted || disposed) return
      ownedBridge = createBridge(remoteCtx)
      setActiveBridge(ownedBridge)
    })
  })

  ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
    { name: 'conversation.input.right', id: 'dsh-next-prompt' },
    NextPrompt,
  ))
  // The trace affordance sits in the left tool row (next to the + button) and
  // is always reachable: it explains what the predictor did, or why it did
  // nothing at all.
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
    { name: 'conversation.input.left', id: 'dsh-next-prompt-trace' },
    TraceButton,
  ))
  ctx.slots.inject('settings.section', () => ctx.slots.register(
    {
      name: 'settings.section',
      id: 'dsh-next-prompt',
      order: 61,
      locale: NS,
      label: () => T('settings.nav'),
    },
    SettingsSection,
  ))
}
