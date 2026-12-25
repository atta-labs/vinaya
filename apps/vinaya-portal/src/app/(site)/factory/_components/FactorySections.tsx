import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  Code,
  Frame,
  FrameSurface,
  Heading,
  ShowcaseGrid,
  ShowcaseTile,
  Text
} from '@vinaya/ui'
import { Check, CircleDashed, GitBranch, ListChecks, ScrollText, ToggleLeft, User } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { AuraGlow } from '@/app/(site)/_components/AuraGlow'
import { IconTiles } from '@/app/(site)/_components/IconTiles'
import { NamedIcon } from '@/app/(site)/_components/icons'
import { ClosingLink } from '@/app/(site)/_components/landing/ClosingLink'
import { LabeledCommandCopy } from '@/app/(site)/_components/landing/LandingInteractions'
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
    does: 'Plans it, has the plan reviewed against the document, and stops with a fingerprint.'
  },
  {
    label: '2 Approve',
    command: 'vinaya build --approve <fingerprint>',
    does: 'Only a named Principal can approve that exact plan. Then the tasks are published and building starts.'
  }
] as const

/** The one command, twice: with the document, then with the approval. Shown as the landing shows its own two
 * (landing/ZeroLockInSection.tsx), with a line under each. */
export function Command() {
  return (
    <section aria-label='The command' className={cn(WRAP, SECTION, 'relative isolate')}>
      <AuraGlow at='left' tone='text-chart-5' />
      <ol className='m-0 flex w-full list-none flex-col gap-5 p-0 sm:flex-row sm:flex-wrap'>
        {STEPS.map(({ label, command, does }) => (
          <li key={command} className='flex min-w-0 flex-col gap-2.5 sm:max-w-md'>
            <LabeledCommandCopy href={GUIDE} label={label} command={command} />
            <Text tone='muted' leading='normal' className='m-0 text-balance'>
              {does}
            </Text>
          </li>
        ))}
      </ol>
      <Text variant='lead' tone='muted' className='mt-8 max-w-xl text-balance'>
        With the merge switch on, Vinaya merges each green, approved pull request. A person still merges a release and a
        vibe issue.
      </Text>
      <ClosingLink href={GUIDE}>Read the guide</ClosingLink>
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
    <div className='grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-t border-border py-3'>
      <dt>
        <Text as='span' size='sm' weight='medium' tone='foreground' leading='snug'>
          {limit.name}
        </Text>
      </dt>
      <dd className='m-0 text-right'>
        <Text as='span' size='sm' family='mono' weight='medium' tone='foreground' leading='snug'>
          {limit.value}
        </Text>
        {limit.unit && (
          <Text as='span' size='sm' family='mono' tone='muted' leading='snug'>
            {' '}
            {limit.unit}
          </Text>
        )}
      </dd>
      <dd className='m-0 min-w-0'>
        <Text as='span' size='xs' family='mono' tone='muted' leading='snug' className='wrap-anywhere'>
          {limit.key}
        </Text>
      </dd>
      <dd className='m-0 max-sm:col-span-2 max-sm:row-start-3 sm:text-right'>
        <Text as='span' size='xs' tone='muted' leading='snug'>
          {limit.note}
        </Text>
      </dd>
    </div>
  )
}

/** What a person does whatever the merge switch says. */
const PERSON = ['Approving the plan', 'A ruling when a run stops', 'Merging a release or a vibe issue'] as const

/** A card of short lines, each behind its sign. */
function ListCard({
  title,
  line,
  coming,
  sign,
  items,
  className
}: {
  title: string
  line?: string
  /** not there yet: the card's dashed outline */
  coming?: boolean
  sign: ReactNode
  items: readonly ReactNode[]
  className?: string
}) {
  return (
    <Card
      variant={coming ? 'placeholder' : 'default'}
      className={cn(coming && 'border-muted-foreground/60', className)}
    >
      <CardHeader>
        <CardTitle size='xl'>{title}</CardTitle>
        {line && (
          <Text size='sm' tone='muted' className='m-0'>
            {line}
          </Text>
        )}
      </CardHeader>
      <CardContent className='pt-0'>
        <ul className='m-0 flex list-none flex-col gap-3 p-0'>
          {items.map((item, i) => (
            <li key={i} className='flex items-center gap-3'>
              {sign}
              <Text as='span' leading='snug'>
                {item}
              </Text>
            </li>
          ))}
        </ul>
      </CardContent>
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
      <div className='grid gap-4 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)]'>
        <Frame>
          <FrameSurface className='flex flex-col gap-6 p-5 lg:p-7'>
            {STAGES.map(({ stage, icon }) => (
              <div key={stage}>
                <Heading
                  level={3}
                  size='lg'
                  weight='semibold'
                  tone='foreground'
                  leading='none'
                  className='m-0 mb-3 flex items-center gap-3'
                >
                  <NamedIcon name={icon} size='heading' still />
                  {stage}
                </Heading>
                <dl className='m-0'>
                  {LIMITS.filter((limit) => limit.stage === stage).map((limit) => (
                    <LimitRow key={limit.key} limit={limit} />
                  ))}
                </dl>
              </div>
            ))}
          </FrameSurface>
        </Frame>
        <div className='flex min-w-0 flex-col gap-4'>
          <ConfigWindow />
          <ListCard
            className='grow'
            title='Always a person'
            line='With the merge switch off, also merging every pull request.'
            sign={<User aria-hidden className='size-4 shrink-0 text-ring' />}
            items={PERSON}
          />
        </div>
      </div>
    </FactorySection>
  )
}

const RULES = [
  { icon: ToggleLeft, title: 'Off by default', line: 'A person acts at every station until you turn a switch on.' },
  { icon: GitBranch, title: 'Read from the default branch only', line: 'A change cannot turn on its own switch.' },
  {
    icon: ListChecks,
    title: 'Every check and review still runs',
    line: 'A switch only decides who acts once they are green.'
  },
  {
    icon: ScrollText,
    title: 'Every act is in the Log',
    line: 'What the factory does alone is recorded like everything else.'
  }
] as const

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
      {/* four of them: two by two */}
      <IconTiles tiles={RULES} size='md' />
    </FactorySection>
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
      <div className='grid gap-4 md:grid-cols-2'>
        <ListCard
          title='Built today'
          line='Planning, review and the stop have run on a real document. A full run from a document to merged code has not happened yet.'
          sign={<Check aria-hidden className='size-4 shrink-0 text-success' />}
          items={[
            <>
              The command, <Code>vinaya build</Code>
            </>,
            'The limits on this page',
            <>
              The merge switch, <Code>factoryMode</Code>
            </>,
            <>
              Findings from the runs, <Code>vinaya findings</Code>
            </>,
            <>
              A first Council, one proposal for one finding, <Code>vinaya council</Code>
            </>
          ]}
        />
        <ListCard
          coming
          title='Coming'
          sign={<CircleDashed aria-hidden className='size-4 shrink-0 text-muted-foreground' />}
          items={[
            'A switch for plan approval',
            'A switch for proposal approval',
            'One setting that turns every switch on',
            'Findings and proposals on the website, with approval there',
            'Checking whether a change helped'
          ]}
        />
      </div>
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
