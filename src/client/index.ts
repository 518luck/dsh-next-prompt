/**
 * dsh-next-suggestion, browser half: the composer prediction entry plus a settings
 * section with the plugin's switches, internationalized (zh/en follows the DSH
 * app locale).
 *
 * @module dsh-next-suggestion/client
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
import { Feather, TraceButton } from './TraceButton.tsx'
import { SettingsSection } from './SettingsSection.tsx'
import { connectLearning } from './prefs.ts'
import { NS, en, zh, type TranslationKeys } from './i18n.ts'
import { setTranslator, T } from './i18n.ts'

// The slot registry types `locale` against this map; augmenting it is how a
// plugin declares its own dictionary namespace.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-next-suggestion': TranslationKeys
  }
}
import { createBridge, getActiveBridge, mountContribution, setActiveBridge, type PredictBridge } from './predict.ts'
import { disposeOverlay, installStyle } from './overlay.ts'

/**
 * Build stamp: updated with every build so "which client is this page running"
 * is one console line (the module loader caches the plugin's client half in the
 * host process, so a page refresh alone can serve stale bytes).
 */
export const BUILD = '2026-12-26 event-driven'

/** Required services: the slot registry, the locale service. */
export const inject = ['slots', 'locale']

const SECTION_ID = 'dsh-next-suggestion'

/** DSH 0.4 shares the sidebar settings store with its menu and shortcut.
 * Its root handle returns that same instance. Older shells can lack this action.
 */
export function openInputSettings(ctx: ClientContext): boolean {
  const key = 'sidebar.settings' as Parameters<typeof ctx.slots.entriesOfSlot>[0]
  const entry = ctx.slots.entriesOfSlot?.(key)[0]
  const store = entry?.store as { create?(): { actions?: { openSection?(id: string): void } } } | undefined
  const actions = store?.create?.().actions
  if (!actions?.openSection) return false
  actions.openSection(SECTION_ID)
  return true
}

/**
 * Client plugin body: register the dictionaries, the composer entry and the
 * settings section.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  console.info(`[dsh-next-suggestion] client build ${BUILD}`)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-next-suggestion: dictionaries')
  setTranslator(ctx.locale.bind(NS))

  // Style first: the overlay hides the composer's own placeholder.
  installStyle(() => openInputSettings(ctx))
  // Every module-level resource dies with this plugin instance.
  ctx.effect(() => () => {
    disposeOverlay()
  }, 'dsh-next-suggestion: overlay resources')

  // The prediction needs the `remote` service: mount this package's host face
  // from an injected child context, then publish the bridge to the composer.
  ctx.inject(['remote'], (remoteCtx) => {
    let disposed = false
    let ownedBridge: PredictBridge | null = null
    let stopLearning: (() => void) | undefined
    remoteCtx.effect(() => () => {
      disposed = true
      stopLearning?.()
      if (ownedBridge !== null && getActiveBridge() === ownedBridge) setActiveBridge(null)
    }, 'dsh-next-suggestion: remote bridge')
    void mountContribution(remoteCtx).then((mounted) => {
      if (!mounted || disposed) return
      ownedBridge = createBridge(remoteCtx)
      if (ownedBridge) stopLearning = connectLearning(ownedBridge)
      setActiveBridge(ownedBridge)
    })
  })

  ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
    { name: 'conversation.input.right', id: 'dsh-next-suggestion' },
    NextPrompt,
  ))
  // The trace affordance sits in the left tool row (next to the + button) and
  // is always reachable: it explains what the predictor did, or why it did
  // nothing at all.
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
    { name: 'conversation.input.left', id: 'dsh-next-suggestion-trace' },
    TraceButton,
  ))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
    { name: 'settings.section.icon', id: SECTION_ID }, Feather,
  ))
  ctx.slots.inject('settings.section', () => ctx.slots.register(
    {
      name: 'settings.section',
      id: SECTION_ID,
      order: 61,
      locale: NS,
      label: () => T('settings.nav'),
    },
    SettingsSection,
  ))
}
