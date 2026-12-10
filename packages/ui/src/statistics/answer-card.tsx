import { Button as AriakitButton } from '@ariakit/react'
import type { StatisticsAnswer, StatisticsAnswerId } from '@vinaya/statistics'
import { ChevronRight } from 'lucide-react'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { STATISTICS_TONE_INK, StatisticsBarList, StatisticsUnknownRow } from './parts'

/** The card's way to open its answer, a link or a button, drawn the same. */
const OPEN =
  'inline-flex flex-none cursor-pointer items-center gap-1.5 rounded-sm text-foreground outline-none hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50'

/** The word a whole answer the Log cannot give shows in place of its figure. */
export const UNKNOWN_FIGURE = 'Unknown'

/**
 * One answer's card. It spans six rows of its grid and shares them through `subgrid`, so the title, the figure, its
 * label, the bars, the unknowns and the footer line up with every other card in the same row, whatever each holds.
 * `href` opens the answer as a page; `onOpen` opens it in place instead (a landing page's panel). With neither, the
 * card has no way to open.
 */
export function StatisticsAnswerCard({
  answer,
  href,
  onOpen,
  picture = false
}: {
  answer: StatisticsAnswer
  href?: string
  onOpen?: () => void
  /** Draw the question as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  const Title = picture ? 'p' : 'h2'
  return (
    <article
      aria-label={answer.question}
      data-slot='statistics-answer-card'
      data-answer={answer.id}
      className='row-span-6 mb-4 grid grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-y-0 rounded-lg border border-border bg-background px-5 py-4.5'
    >
      <div className='grid grid-cols-[2.5rem_minmax(0,1fr)] items-baseline pb-3.5'>
        <span className='font-mono text-[0.6875rem] tracking-[0.12em] text-muted-foreground'>{answer.number}</span>
        <Title className='m-0 text-base font-semibold leading-snug text-foreground'>{answer.question}</Title>
      </div>
      <div
        className={cn(
          'font-mono text-3xl font-medium leading-none tabular-nums',
          STATISTICS_TONE_INK[answer.figure === null ? 'muted' : answer.figureTone]
        )}
      >
        {answer.figure ?? UNKNOWN_FIGURE}
      </div>
      <p className='m-0 pt-1.5 pb-4 text-[0.8125rem] leading-snug text-muted-foreground'>{answer.figureLabel}</p>
      <StatisticsBarList bars={answer.bars} />
      <div className='flex flex-col gap-2 pt-3.5'>
        {answer.note ? (
          <p className='m-0 text-xs text-muted-foreground'>
            <span className='text-foreground'>{answer.note.lead}</span> · {answer.note.text}
          </p>
        ) : null}
        {answer.unknowns.map((unknown) => (
          <StatisticsUnknownRow key={unknown.what} unknown={unknown} />
        ))}
      </div>
      <div className='mt-3.5 flex items-center gap-3 self-end border-t border-border pt-3 font-mono text-xs text-muted-foreground'>
        <span className='min-w-0 flex-1 truncate' title={answer.coverage}>
          {answer.coverage}
        </span>
        {onOpen ? (
          <AriakitButton onClick={onOpen} className={OPEN} aria-label={`Open ${answer.number}`}>
            Open
            <ChevronRight aria-hidden className='size-3.5' />
          </AriakitButton>
        ) : href ? (
          <NextLink href={href} variant='unstyled' className={OPEN}>
            Open
            <ChevronRight aria-hidden className='size-3.5' />
          </NextLink>
        ) : null}
      </div>
    </article>
  )
}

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
    // Laid out by the grid's own width, not the window's: a board in a narrow box gets fewer columns.
    <div data-slot='statistics-answer-grid' className='@container'>
      <div className='grid grid-cols-1 gap-x-4 p-4 @min-[701px]:grid-cols-2 @min-[701px]:p-6 @min-[1101px]:grid-cols-3'>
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
