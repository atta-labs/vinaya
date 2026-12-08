'use client'

import { Button as AriakitButton } from '@ariakit/react'
import type { StatisticsAnswer, StatisticsAnswerId } from '@vinaya/statistics'
import { ChevronRight } from 'lucide-react'
import { cn } from '../lib/utils'
import { UNKNOWN_FIGURE } from './answer-card'
import { STATISTICS_TONE_INK } from './parts'

/**
 * Every question on one short list: its number, the question and its figure, one line each, the picked one marked.
 * A row is pressed to pick its answer. It is the board's answers without their bars and unknowns, for a place that
 * shows the questions first and opens one beside them. Laid out by its own width, not the screen's.
 */
export function StatisticsQuestionList({
  answers,
  picked,
  onPick
}: {
  answers: readonly StatisticsAnswer[]
  picked: StatisticsAnswerId | null
  onPick: (id: StatisticsAnswerId) => void
}) {
  return (
    <div data-slot='statistics-question-list' role='list' aria-label='Questions' className='@container flex flex-col'>
      {answers.map((answer) => {
        const on = picked === answer.id
        return (
          <div key={answer.id} role='listitem' className='border-b border-border last:border-b-0'>
            <AriakitButton
              aria-pressed={on}
              data-answer={answer.id}
              onClick={() => onPick(answer.id)}
              className={cn(
                'group grid w-full cursor-pointer grid-cols-[2.25rem_minmax(0,1fr)_1rem] items-baseline gap-x-3 gap-y-1 px-4 py-3 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50',
                '@lg:grid-cols-[2.25rem_minmax(0,1fr)_minmax(0,0.9fr)_1rem]',
                on && 'bg-primary/8'
              )}
            >
              <span className='font-mono text-[0.6875rem] tracking-[0.12em] text-muted-foreground'>
                {answer.number}
              </span>
              <span
                className={cn(
                  'text-[0.9375rem] leading-snug',
                  on ? 'font-semibold text-foreground' : 'text-foreground'
                )}
              >
                {answer.question}
              </span>
              <span
                className={cn(
                  'col-start-2 row-start-2 min-w-0 font-mono @lg:truncate text-[0.8125rem] @lg:col-start-3 @lg:row-start-1',
                  STATISTICS_TONE_INK[answer.figure === null ? 'muted' : answer.figureTone]
                )}
                title={`${answer.figure ?? UNKNOWN_FIGURE} ${answer.figureLabel}`}
              >
                {answer.figure ?? UNKNOWN_FIGURE}
                <span className='text-muted-foreground'> {answer.figureLabel}</span>
              </span>
              <ChevronRight
                aria-hidden
                className={cn(
                  'col-start-3 row-start-1 size-4 self-center text-muted-foreground transition-transform @lg:col-start-4',
                  on ? 'text-primary' : 'group-hover:translate-x-0.5'
                )}
              />
            </AriakitButton>
          </div>
        )
      })}
    </div>
  )
}
