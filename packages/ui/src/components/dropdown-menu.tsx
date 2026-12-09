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

/** The group an item belongs to: its name in the menu store, and who hears a choice. */
const RadioValueContext = React.createContext<{ name: string; onValueChange?: (value: string) => void } | undefined>(
  undefined
)

function DropdownMenuRadioGroup({ value, onValueChange, ...props }: RadioGroupProps) {
  // Ariakit keeps a radio group's value in the menu store, under the group's name.
  const name = React.useId()
  const group = React.useMemo(() => ({ name, onValueChange }), [name, onValueChange])
  return (
    <RadioValueContext.Provider value={group}>
      <Ariakit.MenuGroup data-slot='dropdown-menu-radio-group' {...props} />
      <RadioSync name={name} value={value} />
    </RadioValueContext.Provider>
  )
}

/**
 * Holds a controlled group's mark at `value`: a choice moves it only once the parent passes the new value. It never
 * reports anything; a choice is reported by the item chosen, so the store catching up can never read as a new choice.
 */
function RadioSync({ name, value }: { name: string; value?: string }) {
  const menu = Ariakit.useMenuContext()
  const stored = Ariakit.useStoreState(menu, (state) => state?.values?.[name] as string | undefined)
  React.useEffect(() => {
    if (value !== undefined && stored !== value) menu?.setValue(name, value)
  }, [menu, name, stored, value])
  return null
}

type RadioItemProps = Omit<Ariakit.MenuItemRadioProps, 'store' | 'name'> & {
  value: string
}

function DropdownMenuRadioItem({ className, children, value, onClick, ...props }: RadioItemProps) {
  const group = React.useContext(RadioValueContext)
  return (
    <Ariakit.MenuItemRadio
      data-slot='dropdown-menu-radio-item'
      name={group?.name ?? 'radio'}
      value={value}
      className={cn(itemClass, 'pr-2 pl-8', className)}
      // A click, or Enter or Space, which Ariakit turns into a click, is the one place a choice is reported.
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) group?.onValueChange?.(value)
      }}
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
