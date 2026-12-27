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

/** A titled panel; a picture of one draws its title as plain text. In a window, `bare`, it stands on the window's own surface. */
export function Panel({
  title,
  picture,
  bare = false,
  children
}: {
  title: string
  picture?: boolean
  bare?: boolean
  children: ReactNode
}) {
  const held = (
    <>
      <Heading level={bare ? 3 : 2} plain={picture} size='sm' weight='semibold' tone='foreground' className='m-0'>
        {title}
      </Heading>
      {children}
    </>
  )
  return (
    <section aria-label={title}>
      {bare ? (
        <div className='flex flex-col gap-3'>{held}</div>
      ) : (
        <FrameSurface className='flex flex-col gap-3 px-5 py-4'>{held}</FrameSurface>
      )}
    </section>
  )
}
