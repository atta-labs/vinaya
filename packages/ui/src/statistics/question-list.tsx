'use client'

import type { StatisticsAnswer, StatisticsAnswerId } from '@vinaya/statistics'
import { ChevronRight } from 'lucide-react'
import { Button, Text } from '../components'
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
            <Button
              variant='ghost'
              size='block'
              aria-pressed={on}
              data-answer={answer.id}
              onClick={() => onPick(answer.id)}
              className={cn(
                // the rows touch, so the focus line stands inside its own
                'group grid w-full grid-cols-[2.25rem_minmax(0,1fr)_1rem] items-baseline gap-x-3 gap-y-1 rounded-none px-4 py-3 -outline-offset-2',
                '@lg:grid-cols-[2.25rem_minmax(0,1fr)_minmax(0,0.9fr)_1rem]',
                on && 'bg-primary/5'
              )}
            >
              <Text as='span' size='2xs' family='mono' tone='muted' tracking='widest'>
                {answer.number}
              </Text>
              <Text as='span' size='md' weight={on ? 'semibold' : 'normal'} tone='foreground' leading='snug'>
                {answer.question}
              </Text>
              <Text
                as='span'
                size='sm'
                family='mono'
                className={cn(
                  'col-start-2 row-start-2 min-w-0 @lg:truncate @lg:col-start-3 @lg:row-start-1',
                  STATISTICS_TONE_INK[answer.figure === null ? 'muted' : answer.figureTone]
                )}
                title={`${answer.figure ?? UNKNOWN_FIGURE} ${answer.figureLabel}`}
              >
                {answer.figure ?? UNKNOWN_FIGURE}
                <span className='text-muted-foreground'> {answer.figureLabel}</span>
              </Text>
              <ChevronRight
                aria-hidden
                className={cn(
                  'col-start-3 row-start-1 size-4 self-center text-muted-foreground transition-transform motion-reduce:transition-none @lg:col-start-4',
                  on ? 'text-primary' : 'group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0'
                )}
              />
            </Button>
          </div>
        )
      })}
    </div>
  )
}
