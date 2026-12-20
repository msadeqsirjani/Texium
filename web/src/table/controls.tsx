// Adapted from Overleaf (toolbar-button.tsx, toolbar-button-menu.tsx, toolbar-dropdown.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { memo, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type FC, type PropsWithChildren, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, BorderAll, BorderClear, BorderTop, CellMerge, Check, CircleHelp, ColumnWidth, DeleteForever, FolderOpened, Plus, TextWrap, Trash2 } from '../ui/icons'
import { classNames } from './text'

const icons = {
  format_align_left: AlignLeft,
  format_align_center: AlignCenter,
  format_align_right: AlignRight,
  format_align_justify: AlignJustify,
  border_all: BorderAll,
  border_clear: BorderClear,
  border_top: BorderTop,
  width: ColumnWidth,
  format_text_wrap: TextWrap,
  cell_merge: CellMerge,
  delete: Trash2,
  delete_forever: DeleteForever,
  add: Plus,
  help: CircleHelp,
  expand_more: FolderOpened,
}
type IconName = keyof typeof icons
const MaterialIcon = ({ type }: { type: IconName }) => {
  const Icon = icons[type]
  return <Icon />
}

// A menu below its button. It closes on a click elsewhere and on Escape.
function Popover({ target, close, className, children }: {
  target: RefObject<HTMLButtonElement | null>
  close: () => void
  className: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const popover = ref.current!
    const anchor = target.current!.getBoundingClientRect()
    popover.style.left = Math.max(6, Math.min(anchor.left, innerWidth - popover.offsetWidth - 6)) + 'px'
    const below = anchor.bottom + 4
    popover.style.top = (below + popover.offsetHeight > innerHeight - 6 ? Math.max(6, anchor.top - popover.offsetHeight - 4) : below) + 'px'
    popover.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const outside = (event: Event) => {
      const node = event.target as Node
      if (!ref.current?.contains(node) && !target.current?.contains(node)) {
        close()
      }
    }
    document.addEventListener('mousedown', outside, true)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', close)
    }
  }, [])
  return createPortal(
    <div
      className={'table-generator-popover ' + className}
      role="menu"
      ref={ref}
      onMouseDown={event => event.preventDefault()}
      onClick={close}
      onKeyDown={event => {
        const items = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled')]
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === 'Escape') {
          event.preventDefault()
          close()
          target.current?.focus()
        } else if (['ArrowDown', 'ArrowRight'].includes(event.key)) {
          event.preventDefault()
          items[(index + 1) % items.length]?.focus()
        } else if (['ArrowUp', 'ArrowLeft'].includes(event.key)) {
          event.preventDefault()
          items[(index - 1 + items.length) % items.length]?.focus()
        }
        event.stopPropagation()
      }}
    >
      {children}
    </div>,
    document.body
  )
}

export const ToolbarDropdown: FC<PropsWithChildren<{
  id: string
  label?: string
  btnClassName?: string
  icon?: IconName
  tooltip?: string
  disabled?: boolean
  disabledTooltip?: string
  showCaret?: boolean
}>> = ({ id, label, children, btnClassName = 'table-generator-toolbar-dropdown-toggle', icon = 'expand_more', tooltip, disabled, disabledTooltip, showCaret }) => {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button ref={button} type="button" id={id} aria-haspopup="menu" aria-expanded={open} className={btnClassName}
        onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
        onClick={() => setOpen(!open)} aria-label={tooltip} title={disabled && disabledTooltip ? disabledTooltip : tooltip} disabled={disabled}>
        {label && <span>{label}</span>}
        <MaterialIcon type={icon} />
        {showCaret && <MaterialIcon type="expand_more" />}
      </button>
      {open && <Popover target={button} close={() => setOpen(false)} className="table-generator-toolbar-dropdown-menu">{children}</Popover>}
    </>
  )
}

export const ToolbarDropdownItem: FC<PropsWithChildren<Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  command: () => void
  id: string
  icon?: IconName
  active?: boolean
}>> = ({ children, command, icon, active, ...props }) => (
  <button className={classNames('ol-cm-toolbar-menu-item', { 'ol-cm-toolbar-dropdown-option-active': active })} role="menuitem" type="button" {...props} onClick={command}>
    {icon && <MaterialIcon type={icon} />}
    <span className="ol-cm-toolbar-dropdown-option-content">{children}</span>
    {active && <Check />}
  </button>
)

export const ToolbarButtonMenu: FC<PropsWithChildren<{
  id: string
  label: string
  icon: IconName
  disabled?: boolean
  disabledLabel?: string
}>> = memo(function ButtonMenu({ icon, id, label, children, disabled, disabledLabel }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button type="button" id={id} className="table-generator-toolbar-button table-generator-toolbar-button-menu" aria-label={label} aria-haspopup="menu" aria-expanded={open}
        title={disabled && disabledLabel ? disabledLabel : label}
        onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
        onClick={() => setOpen(!open)} disabled={disabled} ref={button}>
        <MaterialIcon type={icon} />
        <MaterialIcon type="expand_more" />
      </button>
      {open && <Popover target={button} close={() => setOpen(false)} className="table-generator-button-menu-popover">{children}</Popover>}
    </>
  )
})

export const ToolbarButton = memo(function ToolbarButton({ id, label, command, active = false, disabled, icon, disabledLabel }: {
  id: string
  label: string
  command: () => void
  active?: boolean
  disabled?: boolean
  disabledLabel?: string
  icon: IconName
}) {
  return (
    <button id={id} className={classNames('table-generator-toolbar-button', { active })} aria-label={label} type="button"
      title={disabled && disabledLabel ? disabledLabel : label} disabled={disabled}
      onMouseDown={event => event.preventDefault()} onClick={event => { event.preventDefault(); command() }}>
      <MaterialIcon type={icon} />
    </button>
  )
})
