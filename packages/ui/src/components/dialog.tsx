'use client'

import * as Ariakit from '@ariakit/react'
import { XIcon } from 'lucide-react'
import type * as React from 'react'
import { BACKDROP_BLUR, LAYER } from '../lib/layers'
import { ScrollBox, type ScrollBoxProps } from '../lib/scroll-box'
import { resolveRender } from '../lib/slot'
import { WINDOW_SURFACE } from '../lib/texture'
import { cn } from '../lib/utils'
import { Button } from './button'

// Ariakit's animated-dialog recipe: the closed state is the element's base
// style; Ariakit adds `data-enter` once it is shown and `data-leave` while it
// hides, and waits for the transition to end before hiding or unmounting.
// Enter eases out over 200ms, leave eases in over 150ms. The leave timing sits
// on the base style: Ariakit drops `data-enter` a frame before it adds
// `data-leave`, so a `data-leave:` timing would come too late.
const overlayClasses = cn(
  LAYER.popup,
  BACKDROP_BLUR,
  // the page steps back: darker in both schemes, so what is open over it is the brightest thing there
  'bg-foreground/30 dark:bg-background/70',
  'fixed inset-0 opacity-0 transition-opacity duration-150 ease-in data-enter:opacity-100 data-enter:duration-200 data-enter:ease-out motion-reduce:transition-none'
)

type RootProps = {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}

function Dialog({ open, defaultOpen, onOpenChange, children }: RootProps) {
  return (
    <Ariakit.DialogProvider open={open} defaultOpen={defaultOpen} setOpen={onOpenChange}>
      {children}
    </Ariakit.DialogProvider>
  )
}

type TriggerProps = Omit<Ariakit.DialogDisclosureProps, 'render'> & {
  asChild?: boolean
  render?: React.ReactElement
}

function DialogTrigger({ asChild, render, children, ...props }: TriggerProps) {
  const element = resolveRender(asChild, children, render)
  return (
    <Ariakit.DialogDisclosure data-slot='dialog-trigger' render={element} {...props}>
      {render || !asChild ? children : undefined}
    </Ariakit.DialogDisclosure>
  )
}

type CloseProps = Omit<Ariakit.DialogDismissProps, 'render'> & {
  asChild?: boolean
  render?: React.ReactElement
}

function DialogClose({ asChild, render, children, ...props }: CloseProps) {
  const element = resolveRender(asChild, children, render)
  return (
    <Ariakit.DialogDismiss data-slot='dialog-close' render={element} {...props}>
      {render || !asChild ? children : undefined}
    </Ariakit.DialogDismiss>
  )
}

function CloseButton({ slot }: { slot: string }) {
  return (
    <Ariakit.DialogDismiss
      data-slot={slot}
      render={<Button variant='ghost' size='icon' className='absolute top-3 right-3' />}
    >
      <XIcon />
      <span className='sr-only'>Close</span>
    </Ariakit.DialogDismiss>
  )
}

type ContentProps = Omit<Ariakit.DialogProps, 'store'> & {
  showCloseButton?: boolean
}

/**
 * No taller than the screen. Content that may be long goes in a `DialogBody`: it scrolls there, under a title and a close
 * cross that stay. Without one the whole dialog scrolls, and both leave with the content.
 * It wears the picked material, as every container does, unless it fills the screen.
 * It keeps a margin on every side of a phone. A dialog told to fill the screen (`h-dvh`) lays itself out and has no limit.
 */
const LIMIT = 'max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain'

function DialogContent({ className, children, showCloseButton = true, ...props }: ContentProps) {
  const fillsScreen = className?.split(/\s+/).includes('h-dvh')
  return (
    <Ariakit.Dialog
      data-slot='dialog-content'
      unmountOnHide
      backdrop={<div data-slot='dialog-overlay' className={overlayClasses} />}
      className={cn(
        LAYER.popup,
        'fixed top-1/2 left-1/2 flex w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 flex-col gap-4 rounded-lg border border-foreground/20 p-6 text-popover-foreground outline-none not-dark:shadow-2xl',
        // one that fills the screen is a page, not a window
        fillsScreen ? 'bg-popover' : WINDOW_SURFACE,
        'translate-y-[calc(-50%+0.5rem)] scale-[0.96] opacity-0 transition-[opacity,scale,translate] duration-150 ease-in',
        'data-enter:-translate-y-1/2 data-enter:scale-100 data-enter:opacity-100 data-enter:duration-200 data-enter:ease-out',
        'motion-reduce:translate-y-[-50%] motion-reduce:scale-100 motion-reduce:transition-opacity',
        !fillsScreen && LIMIT,
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && <CloseButton slot='dialog-close' />}
    </Ariakit.Dialog>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot='dialog-header' className={cn('flex shrink-0 flex-col gap-1.5', className)} {...props} />
}

/** What a dialog holds under its title: when it is longer than the screen it scrolls, and the title and cross stay. */
function DialogBody({ className, ...props }: ScrollBoxProps) {
  return (
    <ScrollBox
      data-slot='dialog-body'
      // as wide as the dialog, so the scroll bar stands at its edge; the room above and below is a focus line's
      className={cn('-mx-6 -my-1 min-h-0 overflow-y-auto overscroll-contain px-6 py-1 -outline-offset-2', className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='dialog-footer'
      className={cn('mt-2 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  )
}

type DialogTitleProps = Ariakit.DialogHeadingProps & {
  /** `long`: in the sans, a step larger and with room between lines, for a name that may wrap. */
  variant?: 'default' | 'long'
}

function DialogTitle({ className, variant = 'default', ...props }: DialogTitleProps) {
  return (
    <Ariakit.DialogHeading
      data-slot='dialog-title'
      // biome-ignore lint/a11y/useHeadingContent: Ariakit renders the children into this element
      render={<h2 />}
      className={cn(
        'shrink-0 font-serif text-lg leading-none font-semibold tracking-tight',
        // room at the end for the close cross
        variant === 'long' && 'pr-10 font-sans text-xl leading-tight',
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: Ariakit.DialogDescriptionProps) {
  return (
    <Ariakit.DialogDescription
      data-slot='dialog-description'
      className={cn('text-base text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  CloseButton,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  overlayClasses
}
