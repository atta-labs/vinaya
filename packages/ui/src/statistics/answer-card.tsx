import type { StatisticsAnswer, StatisticsAnswerId, StatisticsCard } from '@vinaya/statistics'
import { ChevronRight } from 'lucide-react'
import { Button, Heading, Stat, Text } from '../components'
import { NextLink } from '../lib/next-link'
import { STATISTICS_STAT_TONE, StatisticsBarList, StatisticsUnknownRow } from './parts'

/** The card's way to open its answer, a link or a button, drawn the same: its place in the footer. */
const OPEN = 'min-h-6 flex-none gap-1.5 text-foreground'
const OPEN_LABEL = (
  <>
    <Text as='span' size='xs' family='mono'>
      Open
    </Text>
    <ChevronRight aria-hidden className='size-3.5' />
  </>
)

/** The word a whole answer the Log cannot give shows in place of its figure. */
export const UNKNOWN_FIGURE = 'Unknown'

/**
 * One answer's card. It spans five rows of its grid and shares them through `subgrid`, so the title, the figure with
 * its label, the bars, the unknowns and the footer line up with every other card in the same row, whatever each holds.
 * `href` opens the answer as a page; `onOpen` opens it in place instead (a landing page's panel). With neither, the
 * card has no way to open.
 */
export function StatisticsAnswerCard({
  answer,
  href,
  onOpen,
  picture = false
}: {
  answer: StatisticsAnswer | StatisticsCard
  href?: string
  onOpen?: () => void
  /** Draw the question as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  return (
    <article
      aria-label={answer.question}
      data-slot='statistics-answer-card'
      data-answer={answer.id}
      className='row-span-5 mb-4 grid grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-y-0 rounded-lg border border-border bg-background px-5 py-4.5'
    >
      <div className='grid grid-cols-[2.5rem_minmax(0,1fr)] items-baseline pb-3.5'>
        <Text as='span' size='2xs' family='mono' tone='muted' tracking='widest'>
          {answer.number}
        </Text>
        <Heading
          level={2}
          plain={picture}
          size='md'
          weight='semibold'
          leading='snug'
          tracking='normal'
          tone='foreground'
          className='m-0'
        >
          {answer.question}
        </Heading>
      </div>
      <Stat
        size='lg'
        value={answer.figure ?? UNKNOWN_FIGURE}
        label={answer.figureLabel}
        tone={STATISTICS_STAT_TONE[answer.figure === null ? 'muted' : answer.figureTone]}
        className='pb-4'
      />
      <StatisticsBarList bars={answer.bars} />
      <div className='flex flex-col gap-2 pt-3.5'>
        {answer.note ? (
          <Text size='xs' tone='muted' className='m-0'>
            <Text as='span' size='xs' tone='foreground'>
              {answer.note.lead}
            </Text>{' '}
            · {answer.note.text}
          </Text>
        ) : null}
        {answer.unknowns.map((unknown) => (
          <StatisticsUnknownRow key={unknown.what} unknown={unknown} />
        ))}
      </div>
      <div className='mt-3.5 flex items-center gap-3 self-end border-t border-border pt-3'>
        <Text
          as='span'
          size='xs'
          family='mono'
          tone='muted'
          className='min-w-0 flex-1 truncate'
          title={answer.coverage}
        >
          {answer.coverage}
        </Text>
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
    </article>
  )
}

/** The columns the answers stand in, by the width of the box round them (`@container`), not the window's. */
export const ANSWER_COLUMNS =
  'grid grid-cols-1 gap-x-4 p-4 @min-[701px]:grid-cols-2 @min-[701px]:p-6 @min-[1101px]:grid-cols-3'

/** The grid of answer cards: three columns, two when the grid is under 1100px wide, one under 700px. */
export function StatisticsAnswerGrid({
  answers,
  answerHref,
  onOpenAnswer,
  asPicture
}: {
  answers: readonly StatisticsAnswer[]
  answerHref?: (answer: StatisticsAnswer) => string
  /** Opens an answer in place; when given, it wins over `answerHref`. */
  onOpenAnswer?: (id: StatisticsAnswerId) => void
  /** Draw the titles as plain text, so a board shown inside a page adds no heading to its outline. */
  asPicture?: boolean
}) {
  return (
    <div data-slot='statistics-answer-grid' className='@container'>
      <div className={ANSWER_COLUMNS}>
        {answers.map((answer) => (
          <StatisticsAnswerCard
            key={answer.id}
            answer={answer}
            href={answerHref?.(answer)}
            onOpen={onOpenAnswer ? () => onOpenAnswer(answer.id) : undefined}
            picture={asPicture}
          />
        ))}
      </div>
    </div>
  )
}
