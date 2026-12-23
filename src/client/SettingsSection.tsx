/**
 * The settings section: the prediction switches, the prompt-history switches,
 * and the clipboard behaviour.
 *
 * @module dsh-next-prompt/client/SettingsSection
 */
import { useSyncExternalStore } from 'react'
import { T } from './i18n.ts'
import { getPrefs, setPref, subscribePrefs } from './prefs.ts'

/**
 * One labelled checkbox row.
 * @param props - label, note and the bound preference.
 * @returns the row.
 */
function Row(props: {
  label: string
  note: string
  checked: boolean
  onChange: (checked: boolean) => void
}): JSX.Element {
  return (
    <label className="dsh-np-row">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(event) => { props.onChange(event.currentTarget.checked) }}
      />
      <span>
        <span className="dsh-np-row-label">{props.label}</span>
        <span className="dsh-np-row-note">{props.note}</span>
      </span>
    </label>
  )
}

/**
 * The settings card.
 * @returns the section content.
 */
export function SettingsSection(): JSX.Element {
  const prefs = useSyncExternalStore(subscribePrefs, getPrefs)
  return (
    <div className="dsh-np-settings">
      <h3 className="dsh-np-title">{T('settings.title')}</h3>
      <Row
        label={T('settings.enabled')}
        note={T('settings.enabled.note')}
        checked={prefs.enabled}
        onChange={(checked) => { setPref('enabled', checked) }}
      />
      <Row
        label={T('settings.hint')}
        note={T('settings.hint.note')}
        checked={prefs.showHint}
        onChange={(checked) => { setPref('showHint', checked) }}
      />
      <Row
        label={T('settings.history')}
        note={T('settings.history.note')}
        checked={prefs.promptHistory}
        onChange={(checked) => { setPref('promptHistory', checked) }}
      />
      <Row
        label={T('settings.globalHistory')}
        note={T('settings.globalHistory.note')}
        checked={prefs.globalHistory}
        onChange={(checked) => { setPref('globalHistory', checked) }}
      />
      <Row
        label={T('settings.rightClickPaste')}
        note={T('settings.rightClickPaste.note')}
        checked={prefs.rightClickPaste}
        onChange={(checked) => { setPref('rightClickPaste', checked) }}
      />
      <Row
        label={T('settings.copyMode')}
        note={T('settings.copyMode.note')}
        checked={prefs.copyMode === 'auto'}
        onChange={(checked) => { setPref('copyMode', checked ? 'auto' : 'toolbar') }}
      />
      <p className="dsh-np-note">{T('settings.note')}</p>
    </div>
  )
}
