import type { ModelChoice } from './predict.ts'
import type { RouteChoice } from './tracePanel.ts'

export interface RouteOption {
  id: string
  label: string
  group?: string
  detail?: string
  route: RouteChoice
}

export interface RoutePicker {
  host: HTMLElement
  label: string
  buttonLabel?: string
  selectedId: string
  options: RouteOption[]
}

export interface RoutePickers {
  model: RoutePicker
  effort: RoutePicker
  select: (route: RouteChoice) => void
}

// Keep IDs opaque. Both provider and model IDs can contain slashes.
export function modelId({ provider, model }: RouteChoice): string {
  return provider && model ? JSON.stringify([provider, model]) : ''
}

export function modelOptions(choices: readonly ModelChoice[], followLabel: string, route: RouteChoice): RouteOption[] {
  const options: RouteOption[] = [{ id: '', label: followLabel, route: {} }]
  const seen = new Set<string>()
  const groups = new Map<string, RouteOption[]>()
  for (const choice of choices) {
    const id = modelId(choice)
    if (seen.has(id)) continue
    seen.add(id)
    const { provider, model } = choice
    const group = choice.providerLabel || provider
    const entries = groups.get(group) ?? []
    entries.push({ id, group, label: choice.modelLabel || model, route: { provider, model } })
    groups.set(group, entries)
  }
  // A temporarily missing model must remain visible without switching the user's override.
  const id = modelId(route)
  if (id && !seen.has(id)) options.push({ id, label: `${route.model} · ${route.provider}`, route })
  for (const [, entries] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const counts = new Map<string, number>()
    for (const { label } of entries) counts.set(label, (counts.get(label) ?? 0) + 1)
    for (const entry of entries) {
      if ((counts.get(entry.label) ?? 0) > 1) entry.detail = `${entry.route.provider}/${entry.route.model}`
      options.push(entry)
    }
  }
  return options
}

export function filterOptions(options: RouteOption[], query: string): RouteOption[] {
  const terms = query.toLowerCase().trim().split(/\s+/)
  if (!terms[0]) return options
  return options.filter(({ label, group, route }) => {
    const text = [label, group, [route.provider, route.model].filter(Boolean).join('/')].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
}
