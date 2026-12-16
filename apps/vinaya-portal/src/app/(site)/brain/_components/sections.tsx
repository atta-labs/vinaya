import { ArrowUpRight } from 'lucide-react'
import { Card, Frame, Heading, NextLink, ShowcaseHeading, Text } from '@vinaya/ui'
import { BRAIN_HREF } from '../../_components/site-pages'
import { SyncScene } from './SyncScene'

/* The Brain page's own sections, each the showcase's section heading over what it shows: where the Brain runs, and
   what it never does. Each of the Brain's four parts has a page of its own (brain/<part>). */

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

/** A section's line, with the docs page about the Brain linked at its end. */
function WithDocs({ children }: { children: string }) {
  return (
    <>
      {children}{' '}
      <NextLink href={BRAIN_DOCS} variant='nav' className='inline-flex min-h-11 items-center gap-1.5'>
        Read the docs <ArrowUpRight aria-hidden className='size-3.5' />
      </NextLink>
    </>
  )
}

/** Where a Brain runs: the showcase's section heading over the two places, at the anchor the hero's Install opens. */
export function WhereItRunsSection() {
  return (
    <div id='where-it-runs' className='scroll-mt-14'>
      <ShowcaseHeading
        id='where-it-runs-title'
        title='Where it runs'
        line={
          <WithDocs>
            Each team runs its own Brain. One command, no Docker. We host nothing and keep nobody's data.
          </WithDocs>
        }
      >
        <Card variant='flat' className='flex flex-col gap-3 p-4 sm:p-8'>
          <div className='hidden gap-10 md:grid md:grid-cols-2'>
            {PLACES.map((place) => (
              <Heading key={place.name} level={3} weight='normal' variant='title'>
                {place.name}
              </Heading>
            ))}
          </div>
          <SyncScene />
          {/* the two places' facts, side by side: two tiles on one frame's band */}
          <Frame className='mt-3 grid md:grid-cols-2'>
            {PLACES.map((place) => (
              <div key={place.name} className='flex flex-col gap-3 rounded-xl bg-card p-4 sm:p-6'>
                <Heading level={3} weight='normal' variant='subtitle' className='md:hidden'>
                  {place.name}
                </Heading>
                <dl className='flex flex-col'>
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
          </Frame>
        </Card>
      </ShowcaseHeading>
    </div>
  )
}

/** What the Brain never does: each rule's name, then what it means. */
const RULES: readonly [string, string][] = [
  [
    'Only reads.',
    'Planned, one exception: a named person approves a proposal. Nothing on it starts, resumes, cancels or merges.'
  ],
  ['Without a name, read-only.', 'Planned: with no login set up, the approve button is off.'],
  ['Only as true as the record.', 'A silent task shows as presumed dead. Every answer says what is unknown.'],
  ['No secret in the page.', 'No secret ever reaches the browser.'],
  ['Calls nobody.', 'Theme, fonts and images ship inside the package.']
]

/** What the Brain never does: the showcase's section heading over its rules, numbered. */
export function NeverSection() {
  return (
    <div id='never' className='scroll-mt-14'>
      <ShowcaseHeading
        id='never-title'
        title='It reads. Planned: a named person decides'
        line={<WithDocs>Every fact on screen comes from the Log. Nothing is typed in by hand.</WithDocs>}
      >
        <ol className='mx-auto flex w-full max-w-3xl flex-col border-t border-border/60'>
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
      </ShowcaseHeading>
    </div>
  )
}
