'use client'

import * as Ariakit from '@ariakit/react'
import * as React from 'react'
import { LAYER } from '../lib/layers'
import { resolveRender } from '../lib/slot'
import { cn } from '../lib/utils'

const DelayContext = React.createContext<number>(0)

type ProviderProps = {
  /** Milliseconds a hover waits before the tooltip shows. */
  delayDuration?: number
  children?: React.ReactNode
}

function TooltipProvider({ delayDuration = 0, children }: ProviderProps) {
  return <DelayContext.Provider value={delayDuration}>{children}</DelayContext.Provider>
}

type RootProps = {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}

function Tooltip({ open, defaultOpen, onOpenChange, children }: RootProps) {
  const delay = React.useContext(DelayContext)
  return (
    <Ariakit.TooltipProvider open={open} defaultOpen={defaultOpen} setOpen={onOpenChange} showTimeout={delay}>
      {children}
    </Ariakit.TooltipProvider>
  )
}

type TriggerProps = Omit<Ariakit.TooltipAnchorProps, 'render'> & {
  asChild?: boolean
  render?: React.ReactElement
}

function TooltipTrigger({ asChild, render, children, ...props }: TriggerProps) {
  const element = resolveRender(asChild, children, render)
  return (
    <Ariakit.TooltipAnchor data-slot='tooltip-trigger' render={element} {...props}>
      {render || !asChild ? children : undefined}
    </Ariakit.TooltipAnchor>
  )
}

type ContentProps = Omit<Ariakit.TooltipProps, 'store'> & {
  sideOffset?: number
}

function TooltipContent({ className, sideOffset = 4, ...props }: ContentProps) {
  return (
    <Ariakit.Tooltip
      data-slot='tooltip-content'
      portal
      unmountOnHide
      gutter={sideOffset}
      className={cn(
        LAYER.popup,
        'w-fit max-w-xs rounded-md border border-border bg-popover px-3 py-1.5 text-balance text-popover-foreground text-xs',
        'opacity-0 transition-opacity duration-150 data-enter:opacity-100 motion-reduce:transition-none',
        className
      )}
      {...props}
    />
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
