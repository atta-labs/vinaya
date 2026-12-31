'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'
import type * as React from 'react'
import { LAYER } from '../lib/layers'
import { cn } from '../lib/utils'
import { popupMotion } from './popover'

/**
 * A choice of one value, or of several, from a list: shadcn's Select on Ariakit's select. A string `value` picks one; a
 * string array picks several, each item then showing a box that is ticked while chosen. The list opens under its
 * trigger, at least as wide as it, moves by arrow keys and by typing an item's first letters, and closes on a pick
 * when it holds one value.
 */
type SelectProps<V extends string | string[]> = {
  value?: V
  defaultValue?: V
  onValueChange?: (value: V) => void
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}

function Select<V extends string | string[]>({
  value,
  defaultValue,
  onValueChange,
  open,
  defaultOpen,
  onOpenChange,
  children
}: SelectProps<V>) {
  // Ariakit types its store by the value's shape; this component's own `V` already says which shape it is.
  const provider = {
    value,
    defaultValue,
    setValue: onValueChange,
    open,
    defaultOpen,
    setOpen: onOpenChange
  } as React.ComponentProps<typeof Ariakit.SelectProvider>
  return <Ariakit.SelectProvider {...provider}>{children}</Ariakit.SelectProvider>
}

const selectTriggerVariants = cva(
  "inline-flex w-fit cursor-pointer items-center justify-between gap-2 whitespace-nowrap rounded-md border border-muted-foreground/70 bg-transparent text-sm transition-colors hover:bg-accent/40 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-expanded:bg-accent/40 dark:bg-input/30 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg]:text-muted-foreground",
  {
    variants: {
      variant: {
        default: 'text-foreground',
        // set in mono, muted until a value is chosen: a filter over technical lines
        code: 'font-mono text-muted-foreground data-[chosen]:text-foreground'
      },
      size: {
        default: 'h-9 px-3',
        sm: 'h-8 px-2.5 text-xs'
      }
    },
    defaultVariants: { variant: 'default', size: 'default' }
  }
)

type SelectTriggerProps = Omit<Ariakit.SelectProps, 'store'> &
  VariantProps<typeof selectTriggerVariants> & {
    /** Marks the trigger as narrowing something, so the `code` variant shows it in full ink. */
    chosen?: boolean
    /** Shows the value in the trigger's look and nothing else: never opens, out of the keyboard's order, no hover. */
    readOnly?: boolean
  }

function SelectTrigger({ className, variant, size, chosen, readOnly, children, ...props }: SelectTriggerProps) {
  return (
    <Ariakit.Select
      data-slot='select-trigger'
      data-chosen={chosen ? '' : undefined}
      aria-readonly={readOnly || undefined}
      {...(readOnly && {
        tabIndex: -1,
        toggleOnClick: false,
        showOnKeyDown: false,
        moveOnKeyDown: false
      })}
      className={cn(
        selectTriggerVariants({ variant, size }),
        readOnly && 'pointer-events-none cursor-default',
        className
      )}
      {...props}
    >
      {children}
      <ChevronDownIcon aria-hidden />
    </Ariakit.Select>
  )
}

type SelectValueProps = {
  /** Shown while nothing is chosen. */
  placeholder?: React.ReactNode
  /** How the chosen value reads on the trigger; the value itself when absent. */
  children?: (value: string | string[]) => React.ReactNode
}

function SelectValue({ placeholder, children }: SelectValueProps) {
  const select = Ariakit.useSelectContext()
  const value = Ariakit.useStoreState(select, 'value') as string | string[] | undefined
  const empty = value === undefined || value.length === 0
  return (
    <span data-slot='select-value' className='truncate'>
      {children && value !== undefined
        ? children(value)
        : empty
          ? placeholder
          : Array.isArray(value)
            ? value.join(', ')
            : value}
    </span>
  )
}

type SelectContentProps = Omit<Ariakit.SelectPopoverProps, 'store'> & {
  sideOffset?: number
}

function SelectContent({ className, sideOffset = 4, ...props }: SelectContentProps) {
  // The side it actually opened on (it flips when there's no room), so popupMotion slides in from there.
  const select = Ariakit.useSelectContext()
  const currentPlacement = Ariakit.useStoreState(select, 'currentPlacement')
  return (
    <Ariakit.SelectPopover
      data-slot='select-content'
      portal
      unmountOnHide
      sameWidth={false}
      gutter={sideOffset}
      data-side={currentPlacement?.split('-')[0]}
      className={cn(
        LAYER.popup,
        'max-h-(--popover-available-height) min-w-(--popover-anchor-width) overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground outline-none',
        popupMotion,
        className
      )}
      {...props}
    />
  )
}

function SelectGroup(props: Omit<Ariakit.SelectGroupProps, 'store'>) {
  return <Ariakit.SelectGroup data-slot='select-group' {...props} />
}

function SelectLabel({ className, ...props }: Omit<Ariakit.SelectGroupLabelProps, 'store'>) {
  return (
    <Ariakit.SelectGroupLabel
      data-slot='select-label'
      className={cn('px-2 py-1.5 text-xs text-muted-foreground', className)}
      {...props}
    />
  )
}

type SelectItemProps = Omit<Ariakit.SelectItemProps, 'store' | 'value'> & {
  value: string
}

function SelectItem({ className, children, value, ...props }: SelectItemProps) {
  const select = Ariakit.useSelectContext()
  const multiple = Ariakit.useStoreState(select, (state) => Array.isArray(state?.value))
  return (
    <Ariakit.SelectItem
      data-slot='select-item'
      value={value}
      className={cn(
        'relative flex w-full cursor-default select-none items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm -outline-offset-2',
        'data-active-item:bg-accent data-active-item:text-accent-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50',
        multiple && 'pr-2',
        className
      )}
      {...props}
    >
      {multiple ? (
        // Several values: a square box before each item, ticked while it is chosen. A box this small takes no theme radius:
        // the smallest radius step would round it into a circle.
        <span
          aria-hidden
          className='flex size-4 shrink-0 items-center justify-center rounded-none border border-muted-foreground/70'
          data-slot='select-item-box'
        >
          <Ariakit.SelectItemCheck className='flex size-4 items-center justify-center rounded-none bg-primary text-primary-foreground'>
            <CheckIcon className='size-3' />
          </Ariakit.SelectItemCheck>
        </span>
      ) : null}
      <span className='truncate'>{children}</span>
      {multiple ? null : (
        // One value: a tick at the end of the chosen item.
        <span className='absolute right-2 flex size-3.5 items-center justify-center'>
          <Ariakit.SelectItemCheck>
            <CheckIcon className='size-4' />
          </Ariakit.SelectItemCheck>
        </span>
      )}
    </Ariakit.SelectItem>
  )
}

function SelectSeparator({ className, ...props }: Omit<Ariakit.SelectSeparatorProps, 'store'>) {
  return (
    <Ariakit.SelectSeparator
      data-slot='select-separator'
      className={cn('-mx-1 my-1 h-px border-0 bg-border', className)}
      {...props}
    />
  )
}

export {
  Select,
  type SelectProps,
  SelectContent,
  type SelectContentProps,
  SelectGroup,
  SelectItem,
  type SelectItemProps,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  type SelectTriggerProps,
  SelectValue,
  type SelectValueProps
}
