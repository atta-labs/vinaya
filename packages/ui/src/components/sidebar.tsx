'use client'

import { Role } from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import { cn } from '../lib/utils'

// The sidebar parts the portal composes. The portal draws its own rail and
// drawer, so the collapsible `Sidebar` frame, its trigger and rail are not here.

function SidebarProvider({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot='sidebar-wrapper' className={cn('flex min-h-svh w-full', className)} {...props} />
}

function SidebarContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-content'
      data-sidebar='content'
      className={cn('flex min-h-0 flex-1 flex-col gap-0 overflow-auto', className)}
      {...props}
    />
  )
}

function SidebarGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-group'
      data-sidebar='group'
      className={cn('relative flex w-full min-w-0 flex-col p-2', className)}
      {...props}
    />
  )
}

type RenderProps = { render?: React.ReactElement }

function SidebarGroupLabel({ className, render, ...props }: React.ComponentProps<'div'> & RenderProps) {
  return (
    <Role
      render={render ?? <div />}
      data-slot='sidebar-group-label'
      data-sidebar='group-label'
      className={cn(
        'flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground/70 [&>svg]:size-4 [&>svg]:shrink-0',
        className
      )}
      {...props}
    />
  )
}

function SidebarGroupContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-group-content'
      data-sidebar='group-content'
      className={cn('w-full text-sm', className)}
      {...props}
    />
  )
}

function SidebarMenu({ className, ...props }: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot='sidebar-menu'
      data-sidebar='menu'
      className={cn('flex w-full min-w-0 flex-col gap-0', className)}
      {...props}
    />
  )
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<'li'>) {
  return (
    <li
      data-slot='sidebar-menu-item'
      data-sidebar='menu-item'
      className={cn('group/menu-item relative', className)}
      {...props}
    />
  )
}

const sidebarMenuButtonVariants = cva(
  'peer/menu-button group/menu-button flex w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-open:hover:bg-sidebar-accent data-open:hover:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: '[&>span:last-child]:truncate',
        // a list of long names that wrap, the current one washed in the accent
        wrap: 'h-auto min-h-8 cursor-pointer justify-between rounded-md px-4 py-1.5 hover:bg-sidebar-accent/40 active:bg-sidebar-accent/40 data-active:bg-ring/10 data-active:hover:bg-ring/10 max-md:min-h-11',
        // the same list with its lines close together
        compact:
          'h-auto min-h-7 cursor-pointer justify-start rounded-md px-4 py-1 hover:bg-sidebar-accent/40 active:bg-sidebar-accent/40 data-active:bg-ring/10 data-active:hover:bg-ring/10 max-md:min-h-10'
      },
      size: {
        default: 'h-8 text-sm',
        sm: 'h-7 text-xs',
        lg: 'h-12 text-sm'
      }
    },
    // after the size's classes, which give a row one fixed height
    compoundVariants: [
      { variant: 'wrap', class: 'h-auto' },
      { variant: 'compact', class: 'h-auto' }
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

type SidebarMenuButtonProps = React.ComponentProps<'button'> &
  RenderProps &
  VariantProps<typeof sidebarMenuButtonVariants> & {
    isActive?: boolean
  }

/** A menu row; `render` swaps the button for a link. `data-active` marks the current page. */
function SidebarMenuButton({
  render,
  isActive = false,
  size = 'default',
  variant = 'default',
  className,
  ...props
}: SidebarMenuButtonProps) {
  return (
    <Role
      render={render ?? <button type='button' />}
      data-slot='sidebar-menu-button'
      data-sidebar='menu-button'
      data-size={size}
      data-active={isActive ? '' : undefined}
      className={cn(sidebarMenuButtonVariants({ variant, size }), className)}
      {...(props as React.HTMLAttributes<HTMLElement>)}
    />
  )
}

export {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider
}
