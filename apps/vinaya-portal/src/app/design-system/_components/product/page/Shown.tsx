import { Text } from '@vinaya/ui'
import type { ReactNode } from 'react'

/**
 * A piece of a page, across the sheet, with where it stands. From `lg` up it is drawn at four fifths: the sheet, between
 * its two side lists, is narrower than the site's own column, and at that size a grid keeps the proportions it has there.
 *
 * `picture` takes it out of the page's outline and out of reach, for a piece that brings a page's own headings.
 */
export function Shown({ where, picture, children }: { where: string; picture?: boolean; children: ReactNode }) {
  return (
    <figure className='flex w-full min-w-0 flex-col gap-4'>
      <div inert={picture} className='min-w-0 lg:[zoom:0.8]'>
        {children}
      </div>
      <Text as='figcaption' size='xs' tone='muted'>
        {where}
      </Text>
    </figure>
  )
}
