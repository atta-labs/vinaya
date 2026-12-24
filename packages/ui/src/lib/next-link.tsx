import NextLinkPrimitive from 'next/link'
import type { ComponentProps } from 'react'
import { cn } from './utils'

export type NextLinkVariant =
  | 'prose'
  | 'link'
  | 'nav'
  | 'subtle'
  | 'quiet'
  | 'card'
  | 'destructive'
  | 'unstyled'
  | 'button'
  | 'tab'

export type NextLinkProps = ComponentProps<typeof NextLinkPrimitive> & {
  variant?: NextLinkVariant
  active?: boolean
}

const variants: Record<NextLinkVariant, string> = {
  prose: 'text-primary underline underline-offset-2 decoration-primary/40 hover:decoration-primary transition-colors',
  // Inline link in body text — inherits the parent's text color (no `text-*`
  // override), underlined so it's recognizably a link. Hover darkens the
  // underline decoration without shifting color, so the link sits in the
  // surrounding prose rather than calling attention to itself the way
  // `variant='prose'` does with `text-primary`.
  link: 'underline underline-offset-2 decoration-foreground/40 hover:decoration-foreground transition-colors',
  nav: 'text-muted-foreground transition-colors hover:text-primary',
  subtle: 'font-mono text-xs text-muted-foreground transition-colors hover:text-primary',
  // A link on a coloured surface (the footer, the site map): the surface's own ink, quieter at rest, full on hover.
  quiet: 'text-current/65 transition-colors hover:text-current',
  card: 'block transition-opacity hover:opacity-80',
  destructive: 'text-destructive/70 underline transition-opacity hover:opacity-70',
  unstyled: '',
  // One of a row of screens: a bordered box only around the screen you are on.
  tab: 'inline-flex shrink-0 items-center whitespace-nowrap rounded-md border border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground',
  button:
    'relative inline-flex items-center justify-center rounded-md text-sm font-medium cursor-pointer bg-primary text-primary-foreground hover:bg-primary/90 h-10 px-4 py-2 transition-colors'
}

const activeNav = 'text-primary font-medium'
const activeTab = 'border-input bg-secondary text-foreground'

export function NextLink({ variant = 'prose', active, className, ...props }: NextLinkProps) {
  return (
    <NextLinkPrimitive
      aria-current={active ? 'page' : undefined}
      className={cn(
        variants[variant],
        variant === 'nav' && active && activeNav,
        variant === 'tab' && active && activeTab,
        className
      )}
      {...props}
    />
  )
}
