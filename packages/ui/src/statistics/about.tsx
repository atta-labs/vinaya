import type { StatisticsCoverage, StatisticsRan } from '@vinaya/statistics'
import { Card, DescriptionItem, DescriptionList, Heading, Text } from '../components'
import { countText } from '../lib/format'

/** A panel's title, as every panel of the board has it. */
export function StatisticsPanelTitle({
  title,
  line,
  picture = false
}: {
  title: string
  line?: string
  picture?: boolean
}) {
  return (
    <header className='flex flex-wrap items-baseline gap-x-3 gap-y-1'>
      <Heading level={2} plain={picture} size='lg' weight='semibold' tone='foreground' className='m-0'>
        {title}
      </Heading>
      {line ? (
        <Text size='md' tone='muted' className='m-0'>
          {line}
        </Text>
      ) : null}
    </header>
  )
}

/** The counts of what was read, each with why its runs are left out. */
function read(coverage: StatisticsCoverage): { term: string; value: number; why?: string }[] {
  return [
    { term: 'Runs read', value: coverage.read },
    { term: 'Runs used', value: coverage.used },
    { term: 'Unfinished, left out', value: coverage.unfinished, why: 'Their run has not ended yet' },
    {
      term: 'No work reference, left out',
      value: coverage.noWorkReference,
      why: 'Finished, but named no task, plan task or phase'
    },
    ...(coverage.tests
      ? [{ term: 'Test runs, left out', value: coverage.tests, why: 'Runs a test file wrote into the Log' }]
      : []),
    ...(coverage.vibe
      ? [
          {
            term: 'Reviews of vibe issues, counted apart',
            value: coverage.vibe,
            why: 'Work a person and an agent do together in a chat session, reviewed outside the loop'
          }
        ]
      : [])
  ]
}

/** What the figures above rest on: what was read and left out, what ran the runs, and what is not known. */
export function StatisticsAbout({
  coverage,
  ran,
  line,
  footLine,
  picture = false
}: {
  coverage: StatisticsCoverage
  ran?: readonly StatisticsRan[]
  /** What was read, in full. */
  line?: string | null
  /** What is not known, and how old the figures are when they are a kept reading. */
  footLine?: string
  picture?: boolean
}) {
  return (
    <section aria-label='About these numbers' data-slot='statistics-about'>
      <div className='flex flex-col gap-3'>
        <StatisticsPanelTitle title='About these numbers' line={line ?? undefined} picture={picture} />
        <div className='grid grid-cols-1 gap-3 @min-[701px]:grid-cols-2'>
          <Card className='flex flex-col gap-3 px-5 py-4'>
            <Text size='md' weight='semibold' tone='foreground' className='m-0'>
              What was read
            </Text>
            <DescriptionList className='grid grid-cols-1 gap-x-8 gap-y-2.5 @min-[1101px]:grid-cols-2'>
              {read(coverage).map(({ term, value, why }) => (
                <DescriptionItem
                  key={term}
                  size='md'
                  term={term}
                  termTone='muted'
                  title={why}
                  className='flex-nowrap [&_dd]:shrink-0'
                >
                  {countText(value)}
                </DescriptionItem>
              ))}
            </DescriptionList>
            <Text size='sm' tone='muted' className='m-0'>
              Merged work that recorded no run cannot be counted.
            </Text>
          </Card>
          {ran ? (
            <Card className='flex flex-col gap-3 px-5 py-4'>
              <Text size='md' weight='semibold' tone='foreground' className='m-0'>
                What ran
              </Text>
              <DescriptionList>
                {ran.map(({ what, value, notRecorded }) => (
                  <DescriptionItem key={what} size='md' term={what} termTone='muted'>
                    {value ?? 'not recorded'}
                    {value !== null && notRecorded > 0 ? (
                      <Text as='span' size='sm' tone='muted' className='block'>
                        not recorded in {countText(notRecorded)} {notRecorded === 1 ? 'run' : 'runs'}
                      </Text>
                    ) : null}
                  </DescriptionItem>
                ))}
              </DescriptionList>
            </Card>
          ) : null}
        </div>
        {footLine ? (
          <Text size='sm' tone='muted' className='m-0'>
            {footLine}
          </Text>
        ) : null}
      </div>
    </section>
  )
}
