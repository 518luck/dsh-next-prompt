/** Mount the input assistant inside DSH's native settings section. */
import { useLayoutEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { createPortal } from 'react-dom'
import {
  Button, IconBrowseOutlineRegular, IconChevronDownOutlineRegular, Menu, Modal, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { filterOptions, type RoutePicker, type RoutePickers } from './routePickers.ts'
import { mountAssistantSettings, type PredictionControls } from './tracePanelView.ts'

/** Use the host's settings menu without binding to the composer session's model action. */
function Picker({ picker, select, searchable = false }: {
  picker: RoutePicker
  select: RoutePickers['select']
  searchable?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const { options, selectedId, label } = picker
  const selected = options.find(option => option.id === selectedId)
  const buttonLabel = picker.buttonLabel ?? selected?.label
  const close = () => { setOpen(false); setQuery('') }
  const items: MenuEntry[] = []
  let group: string | undefined
  if (open) {
    for (const option of filterOptions(options, searchable ? query : '')) {
      if (option.group && option.group !== group) {
        group = option.group
        items.push({ type: 'label', id: 'group:' + group, text: group })
      }
      items.push({
        id: option.id,
        label: <span className="dsh-np-option" title={option.label}>
          {option.label}
          {option.detail && <small>{option.detail}</small>}
        </span>,
      })
    }
  }
  return <Menu portal autoFocus align="end" minWidthFromAnchor maxVisibleRows={8}
    className="dsh-np-menu" listClassName={searchable ? 'dsh-np-model-list' : undefined}
    open={open} onClose={close} selectedId={selectedId} items={items}
    search={searchable ? {
      label: '搜索模型或提供商', clearLabel: '清空搜索', emptyMessage: '没有匹配的模型',
      value: query, onChange: setQuery, skipAutoFocusOnTouch: true,
    } : undefined}
    onSelect={id => {
      close()
      const option = options.find(item => item.id === id)
      if (option && id !== selectedId) select(option.route)
    }}
    anchor={<button type="button" className="dsh-np-select" aria-haspopup="menu" aria-expanded={open}
      aria-label={`${label}，${buttonLabel ?? ''}`} title={[selected?.label, selected?.group].filter(Boolean).join(' · ')}
      onClick={() => open ? close() : setOpen(true)}
      onKeyDown={event => {
        if (!open && event.key === 'ArrowDown') {
          event.preventDefault()
          setOpen(true)
        }
      }}>
      <span>{buttonLabel}</span><IconChevronDownOutlineRegular />
    </button>}
  />
}

/** The same read-only modal and document glyph as DSH's Agent preset viewer. */
function ConfigViewer({ config }: { config: PredictionControls['config'] }): JSX.Element {
  const [yaml, setYaml] = useState<string | null>(null)
  const close = () => setYaml(null)
  return <>
    <button type="button" className="dsh-np-view-config" aria-haspopup="dialog"
      onClick={() => setYaml(config.read())}>
      <IconBrowseOutlineRegular />查看预测配置
    </button>
    <Modal open={yaml !== null} onClose={close} title="查看配置 · 下一句预测" closeLabel="关闭"
      className="dsh-np-config-dialog" contentClassName="dsh-np-config-content"
      onKeyDownCapture={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
      footer={<Button variant="outline" data-modal-autofocus="" onClick={close}>关闭</Button>}>
      {config.followModel && <p className="dsh-np-config-model">跟随会话 · {config.followModel}</p>}
      <pre className="dsh-np-config-code" tabIndex={0} aria-label="预测配置 YAML">{yaml}</pre>
    </Modal>
  </>
}

export function SettingsSection(): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const [controls, setControls] = useState<PredictionControls | null>(null)
  useLayoutEffect(() => {
    if (host.current) return mountAssistantSettings(host.current, setControls)
  }, [])
  return <>
    <div className="dsh-np-settings" ref={host} />
    {controls && createPortal(<Picker picker={controls.model} select={controls.select}
      searchable={controls.model.options.length > 5} />, controls.model.host)}
    {controls && createPortal(<Picker picker={controls.effort} select={controls.select} />, controls.effort.host)}
    {controls && createPortal(<ConfigViewer config={controls.config} />, controls.config.host)}
  </>
}
