import {
  Card,
  CardTitle,
  cn,
  CommandBand,
  Frame,
  FrameSurface,
  Heading,
  type HeadingLevel,
  PairedLists,
  RuleStrip,
  ShowcaseGrid,
  ShowcaseTile,
  Text
} from '@vinaya/ui'
import { GitBranch, ListChecks, ScrollText, ToggleLeft, User } from 'lucide-react'
import type { ComponentProps } from 'react'
import { AuraGlow } from '@/app/(site)/_components/AuraGlow'
import { NamedIcon } from '@/app/(site)/_components/icons'
import { NumberedSection, SECTION } from '@/app/(site)/_components/loop-page/NumberedSection'
import { BRAIN_HREF, HARNESS_HREF } from '@/app/(site)/_components/site-pages'
import { TileLinkTitle } from '@/app/(site)/_components/TileLinkTitle'
import { WRAP } from '@/app/(site)/vinaya-process/_components/process-styles'
import { type Limit, LIMITS } from './factory-line'
import { FactoryLine } from './FactoryLine'
import { FactoryPresets } from './FactorySwitches'
import { ConfigWindow } from './FactoryWindows'

/* The factory page's sections, one thing each, in the numbered sections of the loop pages. Here what a section shows is
   read and used, not only looked at, so it stands at its own size. */

function FactorySection({
  id,
  line,
  ...section
}: Omit<ComponentProps<typeof NumberedSection>, 'line'> & { line: string }) {
  return (
    <div id={id} className='scroll-mt-14'>
      <NumberedSection id={`${id}-title`} line={<span className='block text-balance'>{line}</span>} {...section} />
    </div>
  )
}

const GUIDE = '/docs/process/guides/from-a-document'

const STEPS = [
  {
    label: '1 Plan',
    command: 'vinaya build <document> --agent claude',
    href: GUIDE,
    does: 'Plans it, has the plan reviewed against the document, and stops with a fingerprint.'
  },
  {
    label: '2 Approve',
    command: 'vinaya build --approve <fingerprint>',
    href: GUIDE,
    does: 'Only a named Principal can approve that exact plan. Then the tasks are published and building starts.'
  }
] as const

/** The one command, twice: with the document, then with the approval. The band alone, without its place on the page. */
export function CommandSteps({ level }: { level?: HeadingLevel }) {
  return (
    <CommandBand
      heading='One command, twice'
      level={level}
      commands={STEPS}
      lead='With the merge switch on, Vinaya merges each green, approved pull request. A person still merges a release, and a vibe issue unless its own switch is on.'
      link={{ href: GUIDE, label: 'Read the guide' }}
    />
  )
}

export function Command() {
  return (
    <section aria-label='The command' className={cn(WRAP, SECTION, 'relative isolate')}>
      <AuraGlow at='left' tone='text-chart-5' />
      <CommandSteps />
    </section>
  )
}

export function Line() {
  return (
    <FactorySection
      id='the-line'
      number={1}
      name='The line'
      title='Three stations, one line'
      line='At each station a person acts, or Vinaya does. Flip one and watch how far the line runs.'
      aura={{ at: 'middle', tone: 'text-ring' }}
    >
      <FactoryPresets />
      <FactoryLine />
    </FactorySection>
  )
}

/** The stages the limits hold in, each with its agent's icon. */
const STAGES = [
  { stage: 'Define', icon: 'Planner' },
  { stage: 'Build', icon: 'Developer' }
] as const

function LimitRow({ limit }: { limit: Limit }) {
  return (
    <div className='grid grid-cols-[minmax(0,1fr)_auto] content-center gap-x-4 gap-y-1 border-t border-border py-3 lg:gap-y-0 lg:py-1.5'>
      {/* beside the file each row is two lines: a long name runs on over the value's empty side */}
      <dt className='lg:whitespace-nowrap'>
        <Text as='span' size='sm' weight='medium' tone='foreground' className='block'>
          {limit.name}
        </Text>
      </dt>
      <dd className='m-0 text-right'>
        <Text as='span' size='sm' family='mono' weight='medium' tone='foreground' className='block'>
          {limit.value}
          {limit.unit && (
            <Text as='span' size='sm' family='mono' weight='normal' tone='muted'>
              {' '}
              {limit.unit}
            </Text>
          )}
        </Text>
      </dd>
      <dd className='m-0 min-w-0'>
        <Text as='span' size='xs' family='mono' tone='muted' className='block wrap-anywhere'>
          {limit.key}
        </Text>
      </dd>
      <dd className='m-0 max-sm:col-span-2 max-sm:row-start-3 sm:text-right'>
        <Text as='span' size='xs' tone='muted' className='block'>
          {limit.note}
        </Text>
      </dd>
    </div>
  )
}

/** What a person does whatever the merge switch says. */
const PERSON = ['Approving the plan', 'A ruling when a run stops', 'Merging a release'] as const

/** Across the section, under the limits: what stays with a person, its three acts in one row. */
function AlwaysAPerson() {
  return (
    <Card className='flex flex-col gap-6 p-6 lg:flex-row lg:items-center lg:justify-between'>
      <div className='flex flex-col gap-1'>
        <CardTitle size='xl'>Always a person</CardTitle>
        <Text size='sm' tone='muted' className='m-0 max-w-60 text-balance'>
          With the merge switch off, also merging every pull request.
        </Text>
      </div>
      <ul className='m-0 flex list-none flex-col gap-x-10 gap-y-3 p-0 sm:flex-row sm:flex-wrap'>
        {PERSON.map((act) => (
          <li key={act} className='flex items-center gap-2'>
            <User aria-hidden className='size-4 shrink-0 text-ring' />
            <Text as='span' size='sm' weight='medium'>
              {act}
            </Text>
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function Limits() {
  return (
    <FactorySection
      id='limits'
      number={2}
      name='Limits'
      title='The limits you set'
      line='These hold whatever the stations are set to. When rounds or time run out, the factory stops and asks you.'
      aura={{ at: 'right', tone: 'text-success' }}
    >
      <div className='flex flex-col gap-4'>
        {/* the two end level: whichever is shorter gives the difference to its rows, or to the file's last lines */}
        <div className='grid gap-4 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)]'>
          <Frame>
            <FrameSurface className='flex h-full flex-col gap-6 p-6'>
              {STAGES.map(({ stage, icon }) => {
                const limits = LIMITS.filter((limit) => limit.stage === stage)
                return (
                  // a stage takes its share by its rows, so every row of the table is as tall as the next
                  <div key={stage} className='flex flex-col' style={{ flexGrow: limits.length }}>
                    <Heading
                      level={3}
                      size='lg'
                      weight='semibold'
                      tone='foreground'
                      leading='none'
                      className='m-0 mb-3 flex items-center gap-3'
                    >
                      <NamedIcon name={icon} size='row' still />
                      {stage}
                    </Heading>
                    <dl className='m-0 grid grow lg:auto-rows-fr'>
                      {limits.map((limit) => (
                        <LimitRow key={limit.key} limit={limit} />
                      ))}
                    </dl>
                  </div>
                )
              })}
            </FrameSurface>
          </Frame>
          <ConfigWindow />
        </div>
        <AlwaysAPerson />
      </div>
    </FactorySection>
  )
}

const RULES = [
  {
    icon: <ToggleLeft strokeWidth={1.5} />,
    title: ['Off by', 'default'],
    text: 'A person acts at every station until you turn a switch on.'
  },
  {
    icon: <GitBranch strokeWidth={1.5} />,
    title: ['Read from the', 'default branch only'],
    text: 'A change cannot turn on its own switch.'
  },
  {
    icon: <ListChecks strokeWidth={1.5} />,
    title: ['Every check and', 'review still runs'],
    text: 'A switch only decides who acts once they are green.'
  },
  {
    icon: <ScrollText strokeWidth={1.5} />,
    title: ['Every act', 'is in the Log'],
    text: 'What the factory does alone is recorded like everything else.'
  }
] as const

/** The four rules alone, with no words over them. */
export function SwitchRules({ level }: { level?: HeadingLevel }) {
  return <RuleStrip numbered items={RULES} level={level} />
}

export function Rules() {
  return (
    <FactorySection
      id='switches'
      number={3}
      name='Switches'
      title='Four rules for every switch'
      line='They hold for the one that is built and the two that are coming.'
      aura={{ at: 'left', tone: 'text-ring' }}
    >
      <SwitchRules />
    </FactorySection>
  )
}

const NOW = [
  {
    title: 'Built today',
    items: [
      { label: 'The command', chip: 'vinaya build' },
      { label: 'The limits on this page' },
      { label: 'The merge switch', chip: 'factoryMode' },
      { label: 'Findings from the runs', chip: 'vinaya findings' },
      { label: 'A first Council, one proposal for one finding', chip: 'vinaya council' }
    ]
  },
  {
    title: 'Coming',
    variant: 'coming',
    items: [
      { label: 'A switch for plan approval' },
      { label: 'A switch for proposal approval' },
      { label: 'One setting that turns every switch on' },
      { label: 'Findings and proposals on the website, with approval there' },
      { label: 'Checking whether a change helped' }
    ]
  }
] as const

/** What is built beside what is coming, alone, with no words over them. */
export function BuiltAndComing({ level }: { level?: HeadingLevel }) {
  return (
    <PairedLists
      lists={NOW}
      note='Planning, review and the stop have run on a real document. A full run from a document to merged code has not happened yet.'
      level={level}
    />
  )
}

export function Today() {
  return (
    <FactorySection
      id='today'
      number={4}
      name='Today'
      title='What you can use now'
      line='The command, the limits on this page, the merge switch and the first Brain commands.'
      aura={{ at: 'right', tone: 'text-chart-5' }}
    >
      <BuiltAndComing />
    </FactorySection>
  )
}

export function Products() {
  return (
    <FactorySection
      id='products'
      number={5}
      name='Products'
      title='Two products, one line'
      line='The Harness takes a document to merged code. The Brain learns from the runs.'
      aura={{ at: 'middle', tone: 'text-chart-5' }}
    >
      <ShowcaseGrid alive>
        <ShowcaseTile
          href={HARNESS_HREF}
          size='md'
          title={<TileLinkTitle icon='Vinaya Harness' name='Vinaya Harness' />}
        >
          Define, Build, Merge
        </ShowcaseTile>
        <ShowcaseTile href={BRAIN_HREF} size='md' title={<TileLinkTitle icon='Vinaya Brain' name='Vinaya Brain' />}>
          Learn, Propose
        </ShowcaseTile>
      </ShowcaseGrid>
    </FactorySection>
  )
}
