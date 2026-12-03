import { CircleHelp, Database, FolderDown, Funnel, Lightbulb, ScanEye, UserCheck } from 'lucide-react'
import { Badge, Card, Heading, Text, cn } from '@vinaya/ui'
import { FeatureSection } from '../../_components/feature-page/FeaturePage'
import { ImproverLive, TelemetryLive } from '../../_components/feature-page/live'
import { band, HeadWords } from '../../_components/PageHead'
import { Shows } from '../../_components/SitePageView'
import { SiteVisualView } from '../../_components/SiteVisual'
import { BRAIN_HREF, BRAIN_PARTS, SITE_ITEMS } from '../../_components/site-pages'
import { WRAP } from '../../vinaya-process/_components/process-styles'

/* The Brain page's own sections, each drawn whole: Mission Control, Statistics and Proposals, where the Brain runs,
   and what it never does. Findings is a plain section of the page (page.tsx). */

const [SEE, MEASURE, , IMPROVE] = BRAIN_PARTS

/** The docs page about the Brain as a whole. */
export const BRAIN_DOCS = `/docs/features${BRAIN_HREF}`

export function MissionControlSection({ shade }: { shade: boolean | number }) {
  const item = SITE_ITEMS.missionControl
  return (
    <section id={SEE.id} className={band(shade)}>
      <div className={cn(WRAP, 'flex flex-col gap-8')}>
        <HeadWords tag={SEE.verb} title={SEE.name} icon={SEE.name} line={item.line} docs={SEE.docs}>
          <Badge variant='status' tone='success' size='sm'>
            Built · local app today
          </Badge>
        </HeadWords>
        <div className='min-w-0'>
          <SiteVisualView visual='studio' />
        </div>
        <Shows items={item.shows} />
      </div>
    </section>
  )
}

export function StatisticsSection({ shade }: { shade: boolean | number }) {
  return (
    <FeatureSection
      id={MEASURE.id}
      shade={shade}
      eyebrow={MEASURE.verb}
      name={MEASURE.name}
      lead='What the Log adds up to: how long each task took, what the reviewers caught, how often the checks said no.'
      tags={['vinaya-sync', 'Local cache', 'Ten questions, plus a confidence comparison', 'Unknown, never zero']}
      docsHref={MEASURE.docs}
      command='vinaya-sync'
      liveLabel='A milestone report'
      live={<TelemetryLive />}
      shows={{
        eyebrow: 'How it works',
        title: 'Four steps from stored lines to answers',
        items: [
          {
            title: 'Source',
            line: 'Pages through your folder or server, whichever the Log writes to. Reading never changes it.',
            href: '/docs/features/telemetry',
            icon: (className) => <FolderDown className={className} />
          },
          {
            title: 'Normaliser',
            line: 'Turns each line into a row, or sets it aside, with the same check the sender uses.',
            href: '/docs/features/telemetry',
            icon: (className) => <Funnel className={className} />
          },
          {
            title: 'Cache',
            line: 'Keeps the rows by event identity, so reading a line twice adds nothing.',
            href: '/docs/features/telemetry',
            icon: (className) => <Database className={className} />
          },
          {
            title: 'Questions',
            line: 'Each answers with a figure, or with "unknown" and the reason.',
            href: '/docs/features/telemetry',
            icon: (className) => <CircleHelp className={className} />
          }
        ]
      }}
      never={{
        eyebrow: 'What it never does',
        title: (
          <>
            It counts.
            <br />
            It never guesses.
          </>
        ),
        lead: 'Telemetry needs no configuration of its own: it reads wherever the Log is stored.',
        items: [
          ['Never zero for unknown.', 'A missing figure says unknown, and why.'],
          ['Never writes elsewhere.', 'Only its own cache folder: not the Log, not the server, not the forge.'],
          ['Never counts twice.', 'The same line read again adds nothing.']
        ]
      }}
      use={{
        title: 'Sync and ask',
        line: 'Reads what the Log stored into a local cache. Stop any time; it resumes.',
        code: ['$ vinaya-sync', '$ vinaya-sync --json']
      }}
    />
  )
}

export function ProposalsSection({ shade }: { shade: boolean | number }) {
  return (
    <FeatureSection
      id={IMPROVE.id}
      shade={shade}
      eyebrow={IMPROVE.verb}
      name={IMPROVE.name}
      lead='The Council reads the reports and proposes changes to the process. A person approves, and each one goes back to product.'
      tags={['The Council', 'Reads the Log', 'You approve', 'Any process']}
      docsHref={IMPROVE.docs}
      liveLabel="The Council's proposals"
      live={<ImproverLive />}
      shows={{
        eyebrow: 'How it works',
        title: 'From patterns to a new version',
        items: [
          {
            title: 'It reads the Log',
            line: 'Across many runs: where rounds are lost, which gate catches most, what a task costs.',
            href: IMPROVE.docs,
            icon: (className) => <ScanEye className={className} />
          },
          {
            title: 'It proposes a change',
            line: 'Each pattern becomes a proposal: to instructions, gates, settings or roles.',
            href: IMPROVE.docs,
            icon: (className) => <Lightbulb className={className} />
          },
          {
            title: 'A person approves',
            line: 'An approved change becomes a new process version, and goes back to product.',
            href: IMPROVE.docs,
            icon: (className) => <UserCheck className={className} />
          }
        ]
      }}
      never={{
        eyebrow: 'What it never does',
        title: (
          <>
            It proposes.
            <br />
            You decide.
          </>
        ),
        lead: "The Council is the Brain's agent loop, on your own agent subscription. It works for every process that writes the Log.",
        items: [
          ['Never applies itself.', 'Nothing changes until a person approves it.'],
          ['Never touches a running task.', 'Runs in progress keep the version they started with.'],
          ['Never the Operator’s job.', 'The Operator only operates; it never reads the report.']
        ]
      }}
      use={{
        title: 'What the record answers',
        line: 'The questions the Council starts from.',
        code: ['Does a cheaper model finish?', 'Are the reviewers strict?', 'Which findings recur?']
      }}
    />
  )
}

/** The two places a Brain runs, each by who starts it, what it sees and who opens it. */
const PLACES = [
  {
    name: 'Team Brain',
    facts: [
      ['Who starts it', 'One person, once, on a server the team owns'],
      ['What it sees', 'Every run of the team, from every repository: laptops, CI, other tools'],
      ['Who opens it', 'The team, through its own proxy and login']
    ]
  },
  {
    name: 'Laptop Brain',
    facts: [
      ['Who starts it', 'Any developer, on their own machine'],
      ['What it sees', "Only that machine's runs"],
      ['Who opens it', 'That machine only, through a one-time link']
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
        <div className='grid gap-4 md:grid-cols-2'>
          {PLACES.map((place) => (
            <Card key={place.name} variant='flat' className='flex flex-col gap-4 p-6'>
              <Heading level={3} weight='normal' variant='subtitle'>
                {place.name}
              </Heading>
              <dl className='flex flex-col border-t border-border/60'>
                {place.facts.map(([term, fact]) => (
                  <div
                    key={term}
                    className='grid gap-1 border-b border-border/60 py-3 sm:grid-cols-[8rem_minmax(0,1fr)]'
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
            </Card>
          ))}
        </div>
        <Card variant='flat' className='flex flex-wrap items-center justify-between gap-6 p-6'>
          <div className='flex max-w-xl flex-col gap-2.5'>
            <div className='flex flex-wrap items-center gap-3'>
              <Heading level={3} weight='normal' variant='subtitle'>
                Same program in both places
              </Heading>
              <Badge variant='label' size='xs'>
                Defined · package not published yet
              </Badge>
            </div>
            <Text tone='muted'>
              Linux and macOS. The command names an exact version, so a restart never upgrades by surprise.
            </Text>
            <Text size='sm' tone='muted'>
              Today:{' '}
              <Text as='span' size='sm' family='mono' tone='foreground'>
                vinaya studio
              </Text>{' '}
              opens Mission Control on your machine.
            </Text>
          </div>
          <Text
            as='pre'
            family='mono'
            size='sm'
            className='max-w-full overflow-x-auto rounded-lg border border-border/60 bg-background px-5 py-4'
          >
            <span className='text-muted-foreground'>$ </span>
            npx @attalabs/vinaya-brain@&lt;version&gt; serve
          </Text>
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
