import { Card, Heading, Text, cn } from '@vinaya/ui'
import { band, HeadWords } from '../../_components/PageHead'
import { BRAIN_HREF } from '../../_components/site-pages'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import { SyncScene } from './SyncScene'

/* The Brain page's own sections, each drawn whole: where the Brain runs, and what it never does. Each of the Brain's
   four parts has a page of its own (brain/<part>). */

/** The docs page about the Brain as a whole. */
export const BRAIN_DOCS = `/docs/features${BRAIN_HREF}`

/** The two places a Brain runs, as the scene draws them left to right: by who starts it, what it sees and who opens
    it. Each fact fits one line beside its twin, so the two lists' rows line up. */
const PLACES = [
  {
    name: 'Local Brain',
    facts: [
      ['Who starts it', 'Any developer, on their laptop'],
      ['What it sees', "Only that laptop's runs"],
      ['Who opens it', 'That laptop, via a one-time link']
    ]
  },
  {
    name: 'Team Brain',
    facts: [
      ['Who starts it', 'One person, once, on a team server'],
      ['What it sees', 'Every run: laptops, CI, any tool'],
      ['Who opens it', 'The team, through its own login']
    ]
  }
] as const

export function WhereItRunsSection({ shade }: { shade: boolean | number }) {
  return (
    <section id='where-it-runs' className={band(shade)}>
      <div className={cn(WRAP, 'flex flex-col gap-8')}>
        <HeadWords
          tag='Install'
          title='Where it runs'
          line="Each team runs its own Brain. One command, no Docker. We host nothing and keep nobody's data."
          docs={BRAIN_DOCS}
        />
        <Card variant='flat' className='flex flex-col gap-3 p-4 sm:p-8'>
          <div className='hidden gap-10 md:grid md:grid-cols-2'>
            {PLACES.map((place) => (
              <Heading key={place.name} level={3} weight='normal' variant='title'>
                {place.name}
              </Heading>
            ))}
          </div>
          <SyncScene />
          <div className='mt-3 grid gap-6 md:grid-cols-2 md:gap-10'>
            {PLACES.map((place) => (
              <div key={place.name} className='flex flex-col gap-3'>
                <Heading level={3} weight='normal' variant='subtitle' className='md:hidden'>
                  {place.name}
                </Heading>
                <dl className='flex flex-col border-t border-border/60'>
                  {place.facts.map(([term, fact]) => (
                    <div
                      key={term}
                      className='grid gap-1 border-b border-border/60 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]'
                    >
                      <dt>
                        <Text as='span' size='sm' family='mono' tone='muted'>
                          {term}
                        </Text>
                      </dt>
                      <dd>
                        <Text as='span' size='md'>
                          {fact}
                        </Text>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </section>
  )
}

/** What the Brain never does: each rule's name, then what it means. */
const RULES: readonly [string, string][] = [
  [
    'Only reads.',
    'One exception: a named person approves a proposal. Nothing on it starts, resumes, cancels or merges.'
  ],
  ['Without a name, read-only.', 'With no login set up, the approve button is off.'],
  ['Only as true as the record.', 'A silent task shows as presumed dead. Every answer says what is unknown.'],
  ['No secret in the page.', 'No secret ever reaches the browser.'],
  ['Calls nobody.', 'Theme, fonts and images ship inside the package.']
]

export function NeverSection({ shade }: { shade: boolean | number }) {
  return (
    <section id='never' className={band(shade)}>
      <div className={cn(WRAP, 'grid items-start gap-10 lg:grid-cols-2')}>
        <HeadWords
          tag='What it never does'
          title='It reads. A named person decides.'
          line='Every fact on screen comes from the Log. Nothing is typed in by hand.'
          docs={BRAIN_DOCS}
        />
        <ol className='flex flex-col border-t border-border/60'>
          {RULES.map(([title, line], i) => (
            <li key={title} className='grid grid-cols-[3rem_minmax(0,1fr)] gap-3 border-b border-border/60 py-4'>
              <Text as='span' size='sm' family='mono' tone='accent' leading='relaxed'>
                0{i + 1}
              </Text>
              <Text as='span' size='md' leading='normal'>
                {title} <span className='text-muted-foreground'>{line}</span>
              </Text>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
