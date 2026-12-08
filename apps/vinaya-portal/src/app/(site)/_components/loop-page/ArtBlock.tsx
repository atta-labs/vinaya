import { Heading, Text, cn } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import { LetterText } from '../hero-canvas/LetterText'
import { Play } from './Play'

/**
 * One thing a page says, with its picture: a number and a short name over a few big words and one line, beside a
 * picture drawn on the loop pictures' 520 by 304 stage. Every other block lays its picture on the right, so a run of
 * blocks zigzags down the page.
 */
export function ArtBlock({
  index,
  eyebrow,
  icon,
  title,
  line,
  art,
  accent,
  size = 'page'
}: {
  /** the block's place in its run, from 0 */
  index: number
  /** a short name after the number; without one the number stands alone */
  eyebrow?: string
  /** an optional mark shown before the title */
  icon?: ReactNode
  title: string
  line: string
  art: ReactNode
  /** the text colour the number and name are set in */
  accent: string
  /** how big the title is: the loop pages' few big words, or a name (`title`) */
  size?: 'page' | 'title'
}) {
  return (
    <div className={cn(WRAP, 'grid items-center gap-10 md:grid-cols-2 md:gap-16')}>
      <div className={cn('grid place-items-center', index % 2 === 1 && 'md:order-2')}>
        {/* every picture is drawn on one 520 by 304 stage; it is scaled to its column, never redrawn */}
        <span aria-hidden='true' className='[zoom:0.64] sm:[zoom:0.95] md:[zoom:0.56] lg:[zoom:0.8] xl:[zoom:0.92]'>
          {art}
        </span>
      </div>
      <Play className='flex flex-col gap-4'>
        <span className={accent}>
          <Text as='span' variant='eyebrow' size='xs'>
            {String(index + 1).padStart(2, '0')}
            {eyebrow && ` · ${eyebrow}`}
          </Text>
        </span>
        <Heading
          caps={size === 'page'}
          level={2}
          weight='medium'
          family='sans'
          variant={size}
          className={cn(icon && 'flex items-center gap-3')}
        >
          {icon}
          <LetterText text={title} mode='type' step={0.025} />
        </Heading>
        <Text variant='lead' tone='muted' className='max-w-md'>
          <LetterText text={line} mode='type' delay={title.length * 0.025 + 0.2} />
        </Text>
      </Play>
    </div>
  )
}
