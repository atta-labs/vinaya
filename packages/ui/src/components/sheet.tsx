'use client'

import * as Ariakit from '@ariakit/react'
import type * as React from 'react'
import { LAYER } from '../lib/layers'
import { WINDOW_SURFACE } from '../lib/texture'
import { cn } from '../lib/utils'
import { CloseButton, Dialog, DialogClose, DialogTrigger, overlayClasses } from './dialog'

// A sheet is a dialog pinned to one edge. `data-side` stays on the element, so
// callers can still target one side (`data-[side=left]:border-r-0`).
const Sheet = Dialog

function SheetTrigger(props: React.ComponentProps<typeof DialogTrigger>) {
  return <DialogTrigger data-slot='sheet-trigger' {...props} />
}

function SheetClose(props: React.ComponentProps<typeof DialogClose>) {
  return <DialogClose data-slot='sheet-close' {...props} />
}

type SheetSide = 'top' | 'right' | 'bottom' | 'left'

// Closed: shifted 2.5rem out and transparent. Open (`data-enter`, two attribute
// selectors) wins over the one-selector closed offset.
const sideClasses =
  'data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=bottom]:translate-y-[2.5rem] data-[side=bottom]:data-enter:translate-y-0 ' +
  'data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=left]:translate-x-[-2.5rem] data-[side=left]:data-enter:translate-x-0 data-[side=left]:sm:max-w-sm ' +
  'data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=right]:translate-x-[2.5rem] data-[side=right]:data-enter:translate-x-0 data-[side=right]:sm:max-w-sm ' +
  'data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=top]:translate-y-[-2.5rem] data-[side=top]:data-enter:translate-y-0'

// A drawer of the screen's content: it stands under the top bar (3.5rem), which stays clear and unblurred, and slides in
// from the right edge, whole and opaque. With reduced motion it fades where it stands.
const contentClasses =
  'data-[side=right]:top-14 data-[side=right]:h-auto data-[side=right]:translate-x-full data-[side=right]:data-enter:translate-x-0 ' +
  'opacity-100 duration-250 data-enter:duration-350 ' +
  'motion-reduce:opacity-0 motion-reduce:data-enter:opacity-100 motion-reduce:data-[side=right]:translate-x-0'

type SheetContentProps = Omit<Ariakit.DialogProps, 'store'> & {
  side?: SheetSide
  showCloseButton?: boolean
  /** `content`: a drawer from the right that stands under the page's top bar and slides in. */
  within?: 'screen' | 'content'
}

function SheetContent({
  className,
  children,
  side = 'right',
  showCloseButton = true,
  within = 'screen',
  ...props
}: SheetContentProps) {
  return (
    <Ariakit.Dialog
      data-slot='sheet-content'
      data-side={side}
      unmountOnHide
      data-within={within}
      // Ariakit writes the backdrop's edges on the element, so the room left for the bar has to win over them
      backdrop={<div data-slot='sheet-overlay' className={cn(overlayClasses, within === 'content' && 'top-14!')} />}
      className={cn(
        LAYER.popup,
        'fixed flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground outline-none',
        'opacity-0 transition-[opacity,translate] duration-200 ease-in data-enter:opacity-100 data-enter:duration-300 data-enter:ease-out motion-reduce:transition-opacity',
        sideClasses,
        // and it is made of what every window is made of
        within === 'content' && [contentClasses, WINDOW_SURFACE],
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && <CloseButton slot='sheet-close' />}
    </Ariakit.Dialog>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot='sheet-header' className={cn('flex flex-col gap-0.5 p-4', className)} {...props} />
}

function SheetTitle({
  className,
  variant = 'default',
  ...props
}: Ariakit.DialogHeadingProps & {
  /** `bar`: the title stands on its own line over a rule, above a list that scrolls. */
  variant?: 'default' | 'bar'
}) {
  return (
    <Ariakit.DialogHeading
      data-slot='sheet-title'
      // biome-ignore lint/a11y/useHeadingContent: Ariakit renders the children into this element
      render={<h2 />}
      className={cn(
        'font-serif text-base font-medium text-foreground',
        variant === 'bar' && 'border-b border-border px-6 py-4',
        className
      )}
      {...props}
    />
  )
}

export { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger }
