import type * as React from 'react'
import { cn } from '../lib/utils'

type ChromeFrameVariant = 'topbar' | 'rail' | 'panel' | 'bar' | 'window'

type ChromeFrameProps = React.ComponentProps<'div'> & {
  variant: ChromeFrameVariant
}

const frames: Record<ChromeFrameVariant, string> = {
  rail: 'flex h-full w-full flex-col overflow-hidden border-sidebar-border border-r bg-sidebar',
  panel: 'flex h-full w-full flex-col overflow-y-auto bg-card',
  bar: 'flex w-full items-center border-border border-b bg-card',
  topbar: 'relative flex h-14 w-full items-center border-border border-b px-6',
  // a window of the app drawn on a page: the card's fill and ink, a border and rounded corners, no shadow, cut at its
  // edge; its text starts from the font's own line height, as the app's does, and a line inside may set its own
  window: 'block overflow-hidden rounded-lg border border-border bg-card leading-[normal] text-card-foreground'
}

/** The app chrome's surface: a top bar, a side rail, a panel or a plain bar edge to edge, or a window drawn on a page. */
function ChromeFrame({ variant, className, ...props }: ChromeFrameProps) {
  return <div data-slot='chrome-frame' className={cn(frames[variant], className)} {...props} />
}

export { ChromeFrame, type ChromeFrameProps, type ChromeFrameVariant }
