'use client'

/** A panel of facts about one task, and the list of terms and values it holds. */
import type { ReactNode } from 'react'
import { DescriptionItem, DescriptionList, FrameSurface, Heading } from '../components'

export type Detail = [label: string, value: string]

export function Details({ rows, className }: { rows: Detail[]; className?: string }) {
  return (
    <DescriptionList className={className}>
      {rows.map(([label, value]) => (
        <DescriptionItem key={label} term={label}>
          {value}
        </DescriptionItem>
      ))}
    </DescriptionList>
  )
}

/** A titled panel; a picture of one draws its title as plain text. */
export function Panel({ title, picture, children }: { title: string; picture?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <FrameSurface className='flex flex-col gap-3 px-5 py-4'>
        <Heading level={2} plain={picture} size='sm' weight='semibold' tone='foreground' className='m-0'>
          {title}
        </Heading>
        {children}
      </FrameSurface>
    </section>
  )
}
