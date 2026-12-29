import type { ReactNode } from 'react'
import type { StatisticsAnswer, StatisticsCard } from '@vinaya/statistics'
import { ChevronRight } from 'lucide-react'
import { Button, Card, Heading, Text } from '../components'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { STATISTICS_TONE_INK, StatisticsSegmentBar } from './parts'

/** The words a whole answer the Log cannot give shows in place of its figure. */
export const UNKNOWN_FIGURE = 'Not known'

/** A figure that is a name, such as a check's, set smaller than a number so it stays on the card. */
const NAMED_FIGURE = 12

/** The question's link or button, whose target is the whole card. */
const OPEN = 'flex w-full items-start justify-between gap-3 whitespace-normal text-left after:absolute after:inset-0'

/**
 * One answer's card: the question, the figure with its words, one bar and one line; what is not known is told on the
 * opened answer. It spans four rows of its grid and shares them through `subgrid`, so every card of a row lines up.
 * `href` opens the answer as a page; `onOpen` opens it in place instead: a press anywhere on the card does. With
 * neither, the card opens nothing.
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
  const opens = onOpen !== undefined || href !== undefined
  const words = (
    <>
      <span>{answer.question}</span>
      <ChevronRight aria-hidden className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
    </>
  )
  return (
    <Card
      role='article'
      variant={opens ? 'link' : 'default'}
      aria-label={answer.question}
      data-slot='statistics-answer-card'
      data-answer={answer.id}
      className='relative row-span-4 grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-y-0 px-5 py-4.5'
    >
      <div className='flex flex-col items-start gap-2.5 pb-3'>
        {badge}
        <Heading
          level={3}
          plain={picture}
          size='md'
          weight='semibold'
          leading='snug'
          tracking='normal'
          tone='foreground'
          className='m-0 w-full'
        >
          {onOpen ? (
            <Button variant='inline' onClick={onOpen} className={cn(OPEN, 'font-semibold leading-snug')}>
              {words}
            </Button>
          ) : href ? (
            <NextLink href={href} variant='unstyled' className={OPEN}>
              {words}
            </NextLink>
          ) : (
            answer.question
          )}
        </Heading>
        {underTitle}
      </div>
      <div className='flex flex-col gap-1.5 pb-3.5'>
        <Text
          as='span'
          size='2xl'
          weight='bold'
          leading='tight'
          className={cn(
            'tabular-nums wrap-anywhere',
            figure.length <= NAMED_FIGURE && 'text-4xl leading-none',
            STATISTICS_TONE_INK[answer.figure === null ? 'muted' : answer.figureTone]
          )}
        >
          {figure}
        </Text>
        <Text as='span' size='sm' tone='foreground' leading='snug'>
          {answer.cardLabel ?? answer.figureLabel}
        </Text>
      </div>
      <StatisticsSegmentBar segments={answer.segments} className='h-1 self-end' />
      <Text size='sm' tone='muted' leading='snug' className='m-0 pt-3'>
        {answer.line}
      </Text>
    </Card>
  )
}
