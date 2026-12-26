import { cn, NextLink } from '@vinaya/ui'
import { ArrowUpRight } from 'lucide-react'

/** A quiet link to another page: its words and an arrow, 44px high to press. `small` is a step under the text beside it. */
export function ArrowLink({ href, small, children }: { href: string; small?: boolean; children: string }) {
  return (
    <NextLink href={href} variant='nav' className={cn('inline-flex min-h-11 items-center gap-1.5', small && 'text-sm')}>
      {children} <ArrowUpRight aria-hidden className='size-3.5' />
    </NextLink>
  )
}
