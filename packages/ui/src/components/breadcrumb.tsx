'use client'

import { Role } from '@ariakit/react'
import { ChevronRight } from 'lucide-react'
import type * as React from 'react'
import { NextLink, type NextLinkProps } from '../lib/next-link'
import { singleChild } from '../lib/slot'
import { cn } from '../lib/utils'

function Breadcrumb(props: React.ComponentProps<'nav'>) {
  return <nav aria-label='breadcrumb' data-slot='breadcrumb' {...props} />
}

function BreadcrumbList({ className, ...props }: React.ComponentProps<'ol'>) {
  return (
    <ol
      data-slot='breadcrumb-list'
      className={cn(
        'flex flex-wrap items-center gap-1.5 break-words text-sm text-muted-foreground sm:gap-2.5',
        className
      )}
      {...props}
    />
  )
}

function BreadcrumbItem({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot='breadcrumb-item' className={cn('inline-flex items-center gap-1.5', className)} {...props} />
}

type BreadcrumbLinkProps = Omit<NextLinkProps, 'variant' | 'active' | 'href'> &
  // the child brings its own address
  ({ asChild: true; href?: never } | { asChild?: false; href: NextLinkProps['href'] })

function BreadcrumbLink({ asChild, href, className, children, ...props }: BreadcrumbLinkProps) {
  const classes = cn('transition-colors hover:text-foreground', className)
  const child = asChild ? singleChild(children) : undefined
  if (child)
    return (
      <Role
        render={child}
        data-slot='breadcrumb-link'
        className={classes}
        {...(props as React.HTMLAttributes<HTMLElement>)}
      />
    )
  return (
    <NextLink variant='unstyled' data-slot='breadcrumb-link' href={href ?? ''} className={classes} {...props}>
      {children}
    </NextLink>
  )
}

function BreadcrumbPage({ className, ...props }: React.ComponentProps<'span'>) {
  // shadcn's canonical current-page crumb: a disabled link, read as the page you are on.
  return (
    <span
      data-slot='breadcrumb-page'
      role='link'
      aria-disabled='true'
      aria-current='page'
      className={cn('font-normal text-foreground', className)}
      {...props}
    />
  )
}

function BreadcrumbSeparator({ children, className, ...props }: React.ComponentProps<'li'>) {
  return (
    <li
      data-slot='breadcrumb-separator'
      role='presentation'
      aria-hidden='true'
      className={cn('[&>svg]:h-3.5 [&>svg]:w-3.5', className)}
      {...props}
    >
      {children ?? <ChevronRight />}
    </li>
  )
}

export { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator }
