import type { ReactNode } from 'react'
import type { StatisticsAnswer, StatisticsCard } from '@vinaya/statistics'
import { ChevronRight, CircleDashed } from 'lucide-react'
import { Button, FrameSurface, Heading, Text } from '../components'
import { countText } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { STATISTICS_TONE_INK, StatisticsSegmentBar } from './parts'

/** The card's way to open its answer, a link or a button, drawn the same: its place in the footer. */
const OPEN = 'min-h-6 flex-none gap-1 text-foreground'
const OPEN_LABEL = (
  <>
    <Text as='span' size='md' weight='medium'>
      Open
    </Text>
    <ChevronRight aria-hidden className='size-3.5' />
  </>
)

/** The words a whole answer the Log cannot give shows in place of its figure. */
export const UNKNOWN_FIGURE = 'Not known'

/** A figure that is a name, such as a check's, set smaller than a number so it stays on the card. */
const NAMED_FIGURE = 12

/**
 * One answer's card: the question, the figure with its words, one bar, one line, how much of it is not known and the way
 * to open it. It spans four rows of its grid and shares them through `subgrid`, so every card of a row lines up.
 * `href` opens the answer as a page; `onOpen` opens it in place instead. With neither, the card has no way to open.
 */
export function StatisticsAnswerCard({
  answer,
  href,
  onOpen,
  picture = false,
  badge,
  underTitle
}: {
  answer: StatisticsAnswer | StatisticsCard
  href?: string
  onOpen?: () => void
  /** Draw the question as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
  /** Where the thing asked about stands, above its question. */
  badge?: ReactNode
  /** What is said of the thing asked about, directly under its question. */
  underTitle?: ReactNode
}) {
  const figure = answer.figure ?? UNKNOWN_FIGURE
  const notKnown = answer.notKnown ?? answer.unknowns.length
  return (
    <article
      aria-label={answer.question}
      data-slot='statistics-answer-card'
      data-answer={answer.id}
      className='row-span-4 grid min-w-0 grid-rows-subgrid gap-y-0'
    >
      <FrameSurface
        edged
        className='row-span-4 grid grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-y-0 px-5 pt-4.5 pb-4'
      >
        <div className='flex flex-col items-start gap-2.5 pb-2.5'>
          {badge}
          <Heading
            level={3}
            plain={picture}
            size='lg'
            weight='semibold'
            leading='snug'
            tracking='normal'
            tone='foreground'
            className='m-0'
          >
            {answer.question}
          </Heading>
          {underTitle}
        </div>
        <div className='flex flex-col gap-1 pb-4'>
          <Text
            as='span'
            size='2xl'
            weight='bold'
            leading='tight'
            className={cn(
              'tabular-nums wrap-anywhere',
              figure.length <= NAMED_FIGURE && 'text-5xl leading-none',
              STATISTICS_TONE_INK[answer.figure === null ? 'muted' : answer.figureTone]
            )}
          >
            {figure}
          </Text>
          <Text as='span' size='lg' tone='foreground' leading='snug'>
            {answer.cardLabel ?? answer.figureLabel}
          </Text>
        </div>
        <StatisticsSegmentBar segments={answer.segments} className='self-end' />
        <div className='flex flex-col justify-between gap-3 pt-3'>
          <Text size='md' tone='muted' leading='snug' className='m-0'>
            {answer.line}
          </Text>
          <div className='flex min-h-6 items-center justify-between gap-3'>
            {notKnown > 0 ? (
              <Text as='span' size='sm' tone='muted' className='flex items-center gap-1.5'>
                <CircleDashed aria-hidden className='size-3' />
                {countText(notKnown)} not known
              </Text>
            ) : (
              <span />
            )}
            {onOpen ? (
              <Button variant='inline' onClick={onOpen} className={OPEN} aria-label={`Open ${answer.number}`}>
                {OPEN_LABEL}
              </Button>
            ) : href ? (
              <Button asChild variant='inline' className={OPEN}>
                <NextLink href={href} variant='unstyled' aria-label={`Open ${answer.number}`}>
                  {OPEN_LABEL}
                </NextLink>
              </Button>
            ) : null}
          </div>
        </div>
      </FrameSurface>
    </article>
  )
}
