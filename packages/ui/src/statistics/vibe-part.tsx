import type { StatisticsVibe } from '@vinaya/statistics'
import { Heading, Text } from '../components'
import { ANSWER_COLUMNS, StatisticsAnswerCard } from './answer-card'
import { StatisticsUnknownRow } from './parts'

/** The vibe issues of the period: their own cards under the answers, then what the Log does not hold of them yet. */
export function StatisticsVibePart({ vibe, asPicture }: { vibe: StatisticsVibe; asPicture?: boolean }) {
  return (
    <section aria-label='Vibe issues' data-slot='statistics-vibe' className='@container border-t border-border'>
      <header className='flex flex-col gap-1.5 px-4 pt-6 min-[640px]:px-6'>
        <Heading level={2} plain={asPicture} size='lg' weight='semibold' tone='foreground' className='m-0'>
          Vibe issues
        </Heading>
        <Text size='sm' tone='muted' className='m-0'>
          Work a person and an agent do together in a chat session, reviewed outside the loop. Counted apart: none of it
          is in the answers above.
        </Text>
        <Text size='xs' family='mono' tone='muted' className='m-0'>
          {vibe.coverage}
        </Text>
      </header>
      <div className={ANSWER_COLUMNS}>
        {vibe.cards.map((card) => (
          <StatisticsAnswerCard key={card.id} answer={card} picture={asPicture} />
        ))}
      </div>
      <div className='flex flex-col gap-3 px-4 pb-6 min-[640px]:px-6'>
        <Heading level={3} plain={asPicture} size='md' weight='semibold' tone='foreground' className='m-0'>
          Not recorded yet
        </Heading>
        <div className='grid grid-cols-1 gap-x-8 gap-y-2.5 @min-[1101px]:grid-cols-2'>
          {vibe.notRecorded.map((unknown) => (
            <StatisticsUnknownRow key={unknown.what} unknown={unknown} word='NOT RECORDED' />
          ))}
        </div>
      </div>
    </section>
  )
}
