'use client'

import { STATISTICS_TOPICS, type StatisticsAnswer, type StatisticsCard } from '@vinaya/statistics'
import { Button, Text } from '../components'
import { cn } from '../lib/utils'
import { UNKNOWN_FIGURE } from './answer-card'

/**
 * Every question on one short list under its topics: the question, its number, and the figure with its words. A row is
 * pressed to pick its answer, and the picked one is marked.
 */
export function StatisticsQuestionList({
  answers,
  groups = STATISTICS_TOPICS,
  picked,
  onPick
}: {
  answers: readonly (StatisticsAnswer | StatisticsCard)[]
  /** The headings and the answers under each; an answer under none is not listed. */
  groups?: readonly { id: string; title: string; answers: readonly string[] }[]
  picked: string | null
  onPick: (id: StatisticsAnswer['id']) => void
}) {
  return (
    <div data-slot='statistics-question-list' className='flex flex-col'>
      {groups.map((group) => {
        const held = group.answers.flatMap((id) => answers.find((each) => each.id === id) ?? [])
        return held.length === 0 ? null : (
          <div key={group.id} role='group' aria-label={group.title} className='flex flex-col'>
            <Text as='span' size='xs' tone='muted' className='px-4 pt-3 pb-1'>
              {group.title}
            </Text>
            {held.map((answer) => {
              const on = picked === answer.id
              return (
                <Button
                  key={answer.id}
                  variant='ghost'
                  size='block'
                  aria-pressed={on}
                  data-answer={answer.id}
                  onClick={() => onPick(answer.id as StatisticsAnswer['id'])}
                  className={cn(
                    'grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 whitespace-normal rounded-lg border-l-2 border-transparent px-4 py-2.5 text-left -outline-offset-2',
                    on && 'border-primary bg-primary/5'
                  )}
                >
                  <Text as='span' size='sm' weight='semibold' tone='foreground' leading='snug'>
                    {answer.question}
                  </Text>
                  <Text as='span' size='2xs' family='mono' tone='muted'>
                    {answer.number}
                  </Text>
                  <Text as='span' size='xs' tone='muted' leading='snug' className='col-span-full'>
                    <span className='font-semibold text-foreground'>{answer.figure ?? UNKNOWN_FIGURE}</span>{' '}
                    {answer.figureLabel}
                  </Text>
                </Button>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
