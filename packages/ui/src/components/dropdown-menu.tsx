'use client'

import * as Ariakit from '@ariakit/react'
import { CheckIcon } from 'lucide-react'
import * as React from 'react'
import { resolveRender } from '../lib/slot'
import { cn } from '../lib/utils'
import { popupMotion } from './popover'

type RootProps = {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}

function DropdownMenu({ open, defaultOpen, onOpenChange, children }: RootProps) {
  return (
    <Ariakit.MenuProvider open={open} defaultOpen={defaultOpen} setOpen={onOpenChange}>
      {children}
    </Ariakit.MenuProvider>
  )
}

type TriggerProps = Omit<Ariakit.MenuButtonProps, 'render' | 'store'> & {
  asChild?: boolean
  render?: React.ReactElement
}

function DropdownMenuTrigger({ asChild, render, children, ...props }: TriggerProps) {
  const element = resolveRender(asChild, children, render)
  return (
    <Ariakit.MenuButton data-slot='dropdown-menu-trigger' render={element} {...props}>
      {render || !asChild ? children : undefined}
    </Ariakit.MenuButton>
  )
}

type ContentProps = Omit<Ariakit.MenuProps, 'store'> & {
  sideOffset?: number
}

function DropdownMenuContent({ className, sideOffset = 4, ...props }: ContentProps) {
  // The side it actually opened on (it flips when there's no room), so popupMotion slides in from there.
  const menu = Ariakit.useMenuContext()
  const currentPlacement = Ariakit.useStoreState(menu, 'currentPlacement')
  return (
    <Ariakit.Menu
      data-slot='dropdown-menu-content'
      portal
      unmountOnHide
      gutter={sideOffset}
      data-side={currentPlacement?.split('-')[0]}
      className={cn(
        'z-50 min-w-32 overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none',
        popupMotion,
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuGroup(props: Ariakit.MenuGroupProps) {
  return <Ariakit.MenuGroup data-slot='dropdown-menu-group' {...props} />
}

function DropdownMenuLabel({ className, ...props }: Ariakit.MenuGroupLabelProps) {
  return (
    <Ariakit.MenuGroupLabel
      data-slot='dropdown-menu-label'
      className={cn('px-2 py-1.5 text-sm font-medium', className)}
      {...props}
    />
  )
}

const itemClass =
  'relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none ' +
  'data-active-item:bg-accent data-active-item:text-accent-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50'

type ItemProps = Omit<Ariakit.MenuItemProps, 'store'> & {
  asChild?: boolean
}

function DropdownMenuItem({ className, asChild, render, children, ...props }: ItemProps) {
  const element = resolveRender(asChild, children, render as React.ReactElement | undefined)
  return (
    <Ariakit.MenuItem data-slot='dropdown-menu-item' className={cn(itemClass, className)} render={element} {...props}>
      {render || !asChild ? children : undefined}
    </Ariakit.MenuItem>
  )
}

type CheckboxItemProps = Omit<Ariakit.MenuItemCheckboxProps, 'store' | 'name' | 'checked' | 'onChange'> & {
  checked?: boolean
  onCheckedChange?: (checked: boolean) => void
}

function DropdownMenuCheckboxItem({ className, children, checked, onCheckedChange, ...props }: CheckboxItemProps) {
  const name = React.useId()
  return (
    <Ariakit.MenuItemCheckbox
      data-slot='dropdown-menu-checkbox-item'
      name={name}
      checked={checked}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
      className={cn(itemClass, 'pr-2 pl-8', className)}
      {...props}
    >
      <span className='pointer-events-none absolute left-2 flex size-3.5 items-center justify-center'>
        <Ariakit.MenuItemCheck
          data-slot='dropdown-menu-item-indicator'
          className='flex size-4 items-center justify-center'
        >
          <CheckIcon className='size-4' />
        </Ariakit.MenuItemCheck>
      </span>
      {children}
    </Ariakit.MenuItemCheckbox>
  )
}

type RadioGroupProps = Omit<Ariakit.MenuGroupProps, 'store'> & {
  value?: string
  onValueChange?: (value: string) => void
}

const RadioValueContext = React.createContext<string | undefined>(undefined)

function DropdownMenuRadioGroup({ value, onValueChange, ...props }: RadioGroupProps) {
  // Ariakit keeps a radio group's value in the menu store, under the group's name.
  const name = React.useId()
  return (
    <RadioValueContext.Provider value={name}>
      <Ariakit.MenuGroup data-slot='dropdown-menu-radio-group' {...props} />
      <RadioSync name={name} value={value} onValueChange={onValueChange} />
    </RadioValueContext.Provider>
  )
}

/** Reports the store's value for the group to `onValueChange`, and holds it at `value` when controlled. */
function RadioSync({
  name,
  value,
  onValueChange
}: {
  name: string
  value?: string
  onValueChange?: (value: string) => void
}) {
  const menu = Ariakit.useMenuContext()
  const stored = Ariakit.useStoreState(menu, (state) => state?.values?.[name] as string | undefined)
  const seen = React.useRef<string | undefined>(value)
  React.useEffect(() => {
    if (value === undefined) return
    seen.current = value
    menu?.setValue(name, value)
  }, [menu, name, value])
  React.useEffect(() => {
    if (stored === undefined || stored === seen.current) return
    seen.current = stored
    onValueChange?.(stored)
    // A controlled group returns to `value` until the parent passes the new one.
    if (value !== undefined && stored !== value) {
      seen.current = value
      menu?.setValue(name, value)
    }
  }, [menu, name, stored, value, onValueChange])
  return null
}

type RadioItemProps = Omit<Ariakit.MenuItemRadioProps, 'store' | 'name'> & {
  value: string
}

function DropdownMenuRadioItem({ className, children, value, ...props }: RadioItemProps) {
  const name = React.useContext(RadioValueContext) ?? 'radio'
  return (
    <Ariakit.MenuItemRadio
      data-slot='dropdown-menu-radio-item'
      name={name}
      value={value}
      className={cn(itemClass, 'pr-2 pl-8', className)}
      {...props}
    >
      <span className='pointer-events-none absolute left-2 flex size-3.5 items-center justify-center'>
        <Ariakit.MenuItemCheck
          data-slot='dropdown-menu-item-indicator'
          className='flex size-4 items-center justify-center'
        >
          <CheckIcon className='size-4' />
        </Ariakit.MenuItemCheck>
      </span>
      {children}
    </Ariakit.MenuItemRadio>
  )
}

function DropdownMenuSeparator({ className, ...props }: Omit<Ariakit.MenuSeparatorProps, 'store'>) {
  return (
    <Ariakit.MenuSeparator
      data-slot='dropdown-menu-separator'
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  type CheckboxItemProps as DropdownMenuCheckboxItemProps,
  DropdownMenuContent,
  type ContentProps as DropdownMenuContentProps,
  DropdownMenuGroup,
  DropdownMenuItem,
  type ItemProps as DropdownMenuItemProps,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  type RadioGroupProps as DropdownMenuRadioGroupProps,
  DropdownMenuRadioItem,
  type RadioItemProps as DropdownMenuRadioItemProps,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  type TriggerProps as DropdownMenuTriggerProps
}
