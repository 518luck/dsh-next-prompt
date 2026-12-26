/** Only the text is a hover target, even inside a full-width button or heading. */
export function helpText(label: string, help: string): HTMLSpanElement {
  const span = document.createElement('span')
  span.className = 'dsh-np-help'
  span.textContent = label
  describeHelp(span, help)
  return span
}

export function describeHelp(label: HTMLElement, help: string): void {
  if (label.getAttribute('aria-description') !== help) label.setAttribute('aria-description', help)
}

/** All settings pages share one bubble above the scrolling dialog. */
export function mountSettingsHelp(host: HTMLElement) {
  const tip = document.createElement('span')
  tip.className = 'dsh-np-setting-tip'
  tip.setAttribute('role', 'tooltip')
  const popover = typeof tip.showPopover === 'function'
  if (popover) tip.popover = 'manual'
  else tip.style.display = 'none'
  host.appendChild(tip)

  let active: HTMLElement | undefined
  let timer: number | undefined
  function hide() {
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timer = undefined
    }
    if (!active) return
    active = undefined
    if (popover) tip.hidePopover()
    else tip.style.display = 'none'
    tip.textContent = ''
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('pointerdown', hide, true)
    window.removeEventListener('scroll', hide, true)
    window.removeEventListener('resize', hide)
  }
  function onKey(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    hide()
  }
  function show(label: HTMLElement) {
    hide()
    active = label
    tip.textContent = label.getAttribute('aria-description')
    if (popover) tip.showPopover()
    else tip.style.display = ''
    const anchor = label.getBoundingClientRect()
    const { width, height } = tip.getBoundingClientRect()
    // On wide rows, use the space between the label and its control.
    const control = label.parentElement?.nextElementSibling
    const right = anchor.left + anchor.width + 6
    const beside = control && right + width + 6 <= control.getBoundingClientRect().left
    const left = beside ? right : anchor.left + (anchor.width - width) / 2
    const above = anchor.top - height - 6
    const top = beside ? anchor.top + (anchor.height - height) / 2 : above >= 12 ? above : anchor.bottom + 6
    tip.style.left = Math.max(12, Math.min(left, window.innerWidth - width - 12)) + 'px'
    tip.style.top = Math.max(12, Math.min(top, window.innerHeight - height - 12)) + 'px'
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', hide, true)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
  }
  function register(pane: HTMLElement): void {
    for (const label of pane.querySelectorAll<HTMLElement>('.dsh-np-help')) {
      // Reuse native tab stops and leave activation to the disclosure or button.
      const target = label.closest<HTMLElement>('button,summary') ?? label
      if (target === label) label.tabIndex = 0
      else describeHelp(target, label.getAttribute('aria-description')!)
    }
  }

  // Capture non-bubbling events once, including labels on lazily mounted pages.
  function enter({ target }: MouseEvent): void {
    if (!(target instanceof HTMLElement) || !target.classList.contains('dsh-np-help') || active === target) return
    hide()
    timer = window.setTimeout(() => {
      if (host.contains(target)) show(target)
    }, 250)
  }
  function leave({ target }: MouseEvent): void {
    if (target instanceof HTMLElement && target.classList.contains('dsh-np-help')) hide()
  }
  function focus({ target }: FocusEvent): void {
    if (!(target instanceof HTMLElement) || !target.matches(':focus-visible')) return
    const label = target.classList.contains('dsh-np-help') ? target
      : target.matches('button,summary') && target.querySelector<HTMLElement>('.dsh-np-help')
    if (label) show(label)
  }
  host.addEventListener('mouseenter', enter, true)
  host.addEventListener('mouseleave', leave, true)
  host.addEventListener('focus', focus, true)
  host.addEventListener('blur', hide, true)
  host.addEventListener('click', hide, true)
  function dispose(): void {
    hide()
    host.removeEventListener('mouseenter', enter, true)
    host.removeEventListener('mouseleave', leave, true)
    host.removeEventListener('focus', focus, true)
    host.removeEventListener('blur', hide, true)
    host.removeEventListener('click', hide, true)
  }
  return { hide, register, dispose }
}
