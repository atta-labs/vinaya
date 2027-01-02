'use client'

import { ArrowRight, Search } from 'lucide-react'
import { improveFindings, improveProposals, improveStats, timeSplit } from '@/process/fixtures/lifecycle'
import { Badge, Card, cn, Heading, Text } from '@vinaya/ui'

const FADE = 'transition-[opacity,transform] duration-[400ms] motion-reduce:transition-none'
const shown = (on: boolean) => (on ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0')

// The milestone report: the example checkout milestone, its four figures and where the time went, read from the process
// fixtures so every page that shows it tells one story.
const REPORT_FIGURES = improveStats.map((stat) => ({
  label: stat.label,
  value: stat.value,
  note: stat.detail,
  parts: stat.parts,
  flag: stat.flag
}))
const TIME_SPLIT = timeSplit

/** The Improver's three proposals from Checkout v2, each fading in once `on` reaches it. Shown in the
 * hero presentation's Learn section (SectionVisuals.tsx).
 * Each row reads from what the Improver found to the change it proposes, with the change's status on the right; on a
 * narrow card the finding and status share the first line and the change sits under them. */
export function ImproverProposals({ on }: { on: (from: number) => boolean }) {
  return (
    <Card variant='flat' className='@container flex flex-col overflow-hidden rounded-2xl'>
      <div className='flex items-start justify-between gap-3 px-4 pt-4 pb-3.5 @md:gap-4 @md:px-6 @md:pt-5.5 @md:pb-4.5'>
        <div className='flex flex-col gap-1'>
          <Text as='span' size='sm' tone='muted'>
            Example of the planned workflow, from Checkout v2<span className='@md:hidden'> · 3 proposals</span>
          </Text>
          <Heading level={3} size='lg' weight='medium' className='@md:text-2xl'>
            The Improver
          </Heading>
        </div>
        <div className='flex shrink-0 flex-col items-end gap-1.5'>
          <Text as='span' size='sm' tone='muted' className='hidden @md:inline'>
            <span className='font-medium text-foreground'>3</span> proposals
          </Text>
          <Badge variant='status' tone='accent' size='sm' className={STATUS_PILL}>
            1 approved, now a Project
          </Badge>
        </div>
      </div>
      <ol>
        {improveProposals.map((proposal, i) => {
          const approved = i === 0
          return (
            <li
              key={proposal.title}
              className={cn(
                FADE,
                shown(on(0.4 + i * 0.12)),
                'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-2 border-t border-border px-4 py-3 @md:grid-cols-[minmax(0,11rem)_1.25rem_minmax(0,1fr)_auto] @md:px-6 @md:py-4.5'
              )}
            >
              <span className='col-start-1 row-start-1 flex flex-col gap-1'>
                <Text as='span' size='xs' tone='muted' className='hidden items-center gap-1.5 @md:inline-flex'>
                  <Search className='size-3' aria-hidden />
                  Finding
                </Text>
                <Text as='span' size='sm' tone='muted' leading='snug' className='@md:text-foreground/80'>
                  {improveFindings[i]?.found}
                </Text>
              </span>
              <ArrowRight
                className='mt-4.5 hidden size-5 text-muted-foreground @md:col-start-2 @md:row-start-1 @md:block'
                strokeWidth={1.8}
                aria-hidden
              />
              <span className='col-span-2 row-start-2 flex min-w-0 flex-col gap-1.5 @md:col-span-1 @md:col-start-3 @md:row-start-1'>
                <Text as='span' weight='medium' leading='normal'>
                  {proposal.title}
                </Text>
                <span className='flex flex-wrap items-center gap-2'>
                  <Badge variant='outline' size='xs' className='rounded-md bg-transparent font-normal'>
                    {proposal.kind}
                  </Badge>
                  <Text as='span' size='sm' tone='muted' leading='snug'>
                    {proposal.text}
                  </Text>
                </span>
              </span>
              <Badge
                variant='status'
                tone={approved ? 'accent' : undefined}
                size='sm'
                className={cn(
                  STATUS_PILL,
                  'col-start-2 row-start-1 @md:col-start-4',
                  !approved && 'text-muted-foreground'
                )}
              >
                {approved ? 'Approved' : 'Proposed'}
              </Badge>
            </li>
          )
        })}
      </ol>
    </Card>
  )
}

/** The Checkout v2 milestone report; `at(ms)` says whether its beat (state, figures, time split) has played. Home and
 * /telemetry. The headline figure stands beside where the time goes; the other three are tiles, each drawn from its
 * own numbers. It lays itself out by its own width, so it reads the same in a narrow column as on a phone. */
export function MilestoneReport({ at }: { at: (ms: number) => boolean }) {
  const [headline, ...tiles] = REPORT_FIGURES
  return (
    <Card variant='flat' className='@container flex flex-col overflow-hidden rounded-2xl'>
      <div className='flex items-start justify-between gap-3 px-4 pt-4 pb-3.5 @md:gap-4 @md:px-6 @md:pt-5.5 @md:pb-4.5'>
        <div className='flex flex-col gap-1'>
          <Text as='span' size='sm' tone='muted'>
            Milestone report
          </Text>
          <Heading level={3} size='lg' weight='medium' className='@md:text-2xl'>
            Checkout v2
          </Heading>
        </div>
        <Badge
          variant='status'
          tone='success'
          size='sm'
          className={cn(STATUS_PILL, FADE, 'shrink-0', shown(at(10000)))}
        >
          52 of 52 tasks merged
        </Badge>
      </div>
      <div className='flex flex-col gap-3 border-t border-border px-4 pt-3.5 pb-4 @md:grid @md:grid-cols-2 @md:gap-6 @md:px-6 @md:pt-5 @md:pb-5.5'>
        {headline ? (
          <div
            className={cn(
              FADE,
              shown(at(10800)),
              'flex items-end justify-between gap-3 @md:flex-col @md:items-start @md:justify-start @md:gap-1.5'
            )}
          >
            <span className='flex flex-col gap-1 @md:contents'>
              <Text as='span' size='sm' tone='muted'>
                {sentence(headline.label)}
              </Text>
              <Text as='span' size='sm' tone='muted' className='@md:order-3'>
                {headline.note}
              </Text>
            </span>
            <Figure value={headline.value} size='headline' className='@md:order-2' />
          </div>
        ) : null}
        <div className={cn(FADE, shown(at(12400)), 'flex flex-col justify-end gap-2.5')}>
          <Text as='span' size='sm' tone='muted'>
            Where the time goes
          </Text>
          <div
            className='flex h-2 gap-0.5 overflow-hidden rounded-full @md:h-2.5'
            role='img'
            aria-label={TIME_SPLIT.map((part) => `${part.label} ${part.share}%`).join(', ')}
          >
            {TIME_SPLIT.map((part, i) => (
              <div
                key={part.label}
                className={i === 0 ? 'bg-foreground' : 'flex-1 bg-ring'}
                style={i === 0 ? { width: `${part.share}%` } : undefined}
              />
            ))}
          </div>
          <Text as='span' size='sm' className='flex gap-4'>
            {TIME_SPLIT.map((part, i) => (
              <span key={part.label} className='inline-flex items-center gap-1.5'>
                <i className={cn('size-2', i === 0 ? 'bg-foreground' : 'bg-ring')} />
                {part.label} <span className='font-medium tabular-nums'>{part.share}%</span>
              </span>
            ))}
          </Text>
        </div>
      </div>
      <div className='grid grid-cols-3 gap-2 px-4 pb-4 @md:gap-3 @md:px-6 @md:pb-6'>
        {tiles.map((figure, i) => (
          <div
            key={figure.label}
            className={cn(
              FADE,
              shown(at(10800 + (i + 1) * 350)),
              'flex min-w-0 flex-col gap-2 rounded-xl bg-foreground/5 p-2.5 @md:gap-2.5 @md:p-4'
            )}
          >
            <span className='flex flex-col items-start gap-1.5 @md:gap-2.5'>
              <Text as='span' size='xs' tone='muted' leading='snug' className='@md:text-sm'>
                {sentence(figure.label)}
              </Text>
              <Figure value={figure.value} size='tile' />
            </span>
            {figure.parts ? (
              <span className='flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-foreground/10' aria-hidden>
                {figure.parts.map((part) => (
                  <span
                    key={part.tone}
                    className={cn('min-w-1', PART_TONE[part.tone])}
                    style={{ width: `${part.share}%` }}
                  />
                ))}
              </span>
            ) : null}
            {figure.flag ? (
              <Badge
                variant='status'
                tone='destructive'
                size='xs'
                className={cn(STATUS_PILL, 'hidden self-start @md:inline-flex')}
              >
                {figure.flag}
              </Badge>
            ) : null}
            <Text as='span' size='sm' tone='muted' leading='normal' className='hidden @md:inline'>
              <Counted text={figure.note} />
            </Text>
          </div>
        ))}
      </div>
    </Card>
  )
}

// a status pill set in the body face, not the badge's own mono, and still where it is under the pointer
const STATUS_PILL = 'pointer-events-none font-sans font-medium'
const PART_TONE = { foreground: 'bg-foreground', destructive: 'bg-destructive', warning: 'bg-warning' } as const
const sentence = (label: string) => label.charAt(0).toUpperCase() + label.slice(1)

/** A figure's two sizes: the number's, and its unit's at about half of it, each on the narrow and the wide card. */
const FIGURE = {
  headline: { number: 'text-3xl @md:text-5xl @md:leading-13', unit: 'sm', unitWide: '@md:text-2xl' },
  tile: { number: 'text-lg @md:text-3xl @md:leading-11', unit: '2xs', unitWide: '@md:text-sm' }
} as const

/** A figure: its number in ink, whatever follows its first space ("min", "of 52") smaller and muted. */
function Figure({ value, size, className }: { value: string; size: keyof typeof FIGURE; className?: string }) {
  const space = value.indexOf(' ')
  const { number, unit, unitWide } = FIGURE[size]
  return (
    <span className={cn('font-medium tracking-tight tabular-nums', number, className)}>
      {space < 0 ? value : value.slice(0, space)}
      {space < 0 ? null : (
        <Text as='span' size={unit} tone='muted' leading='none' tracking='normal' className={cn('ml-1.5', unitWide)}>
          {value.slice(space + 1)}
        </Text>
      )}
    </span>
  )
}

/** A line whose counts stand out in ink against the muted words round them. */
function Counted({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d[\d,.]*)/).map((part, i) =>
        i % 2 ? (
          <span key={i} className='font-medium text-foreground'>
            {part}
          </span>
        ) : (
          part
        )
      )}
    </>
  )
}
