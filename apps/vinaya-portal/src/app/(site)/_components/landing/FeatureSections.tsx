'use client'

import { ArrowRight, FileText, Search, SquareTerminal } from 'lucide-react'
import { improveFindings, improveProposals, improveStats, timeSplit } from '@/process/fixtures/lifecycle'
import { Badge, Card, cn, Heading, Text } from '@vinaya/ui'
import type { LoopScript } from './LoopMonitor'
import type { StudioMilestone, StudioTask } from './StudioSection'
import { Terminal, type TerminalLine } from './Terminal'

const FADE = 'transition-[opacity,transform] duration-[400ms] motion-reduce:transition-none'
const shown = (on: boolean) => (on ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0')

const CONFIG = `{
  "rings": {
    "ring1_forgeWriteInterception": true,
    "ring2_asyncAudits": true
  },
  "checks": {
    "acme/secret-scan": {
      "run": "./scripts/vinaya-checks/secret-scan.ts",
      "scope": "full"
    }
  },
  "logs": {
    "url": "https://logs.acme.dev/v1/events"
  }
}`

// The file's three blocks (rings, checks, logs) by line, so they can fill in one after another the way the
// portal's ConfigBoardSection fills its slots: the braces are always there, a block's lines spring in once the
// scroll reaches it.
const CONFIG_BLOCK = [-1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, -1] as const
const LINE_DELAYS = [
  'delay-0',
  'delay-[70ms]',
  'delay-[140ms]',
  'delay-[210ms]',
  'delay-[280ms]',
  'delay-[350ms]'
] as const

// A line's key in muted ink, the rest as written; it springs in once its block is on.
function ConfigLine({ line, on, delay }: { line: string; on: boolean; delay: string }) {
  const match = /^(\s*)("[^"]+")(:.*)$/.exec(line)
  return (
    <span
      className={cn(
        'block transition-[opacity,transform] duration-[400ms] ease-out motion-reduce:transition-none',
        delay,
        on ? 'translate-y-0 opacity-100' : 'translate-y-[6px] opacity-0'
      )}
    >
      {match ? (
        <>
          {match[1]}
          <span className='text-muted-foreground'>{match[2]}</span>
          {match[3]}
        </>
      ) : (
        line || ' '
      )}
    </span>
  )
}

// The merge scene's twelve events, in its order and at its times.
export const LOG_LINES: readonly TerminalLine[] = [
  { time: '11:02', mark: '›', text: 'milestone checkout-v2 opened' },
  { time: '11:03', mark: '›', text: 'issues #418–#422 labelled' },
  { time: '11:04', mark: '✓', text: 'issues synced to the milestone' },
  { time: '11:05', mark: '›', text: 'developer agent coding · feat/418' },
  { time: '11:06', mark: '✓', text: 'branch pushed' },
  { time: '11:07', mark: '›', text: 'PR #893 opened' },
  { time: '11:08', mark: '›', text: 'code review + security dispatched' },
  { time: '11:09', mark: '✓', text: 'review approved · security pass' },
  { time: '11:10', mark: '›', text: 'vinaya-check running' },
  { time: '11:11', mark: '✓', text: 'vi passed · every rule green' },
  { time: '11:12', mark: '✓', text: 'PR #893 merged' },
  { time: '11:13', mark: '☞', text: 'checkout-v2 landed on main' }
]

// The milestone report: the checkout-v2 milestone, its four figures and where the time went, read from the process
// fixtures so every page that shows it tells one story.
const REPORT_FIGURES = improveStats.map((stat) => ({
  label: stat.label,
  value: stat.value,
  note: stat.detail,
  parts: stat.parts,
  flag: stat.flag
}))
const TIME_SPLIT = timeSplit

/** The `vinaya.config.json` file, its blocks springing in as `filled` counts up (0–3). Home and /configuration. */
export function ConfigFile({ filled }: { filled: number }) {
  return (
    <div className='min-w-0 border border-border/50 bg-card'>
      <div className='flex items-center gap-2.5 border-b border-border/50 px-4 py-3 font-mono text-sm text-muted-foreground min-[900px]:px-7 min-[900px]:py-3.5 min-[900px]:text-base'>
        <FileText className='hidden size-4 shrink-0 min-[900px]:block' aria-hidden />
        vinaya.config.json
      </div>
      <pre className='overflow-x-auto whitespace-pre-wrap px-4 py-[18px] font-mono text-sm leading-relaxed text-foreground [overflow-wrap:anywhere] min-[900px]:whitespace-pre min-[900px]:px-9 min-[900px]:py-8 min-[900px]:text-lg min-[900px]:leading-relaxed min-[900px]:[overflow-wrap:normal]'>
        {CONFIG.split('\n').map((line, index) => {
          const block = CONFIG_BLOCK[index] ?? -1
          const first = CONFIG_BLOCK.indexOf(block as (typeof CONFIG_BLOCK)[number])
          return (
            <ConfigLine
              key={index}
              line={line}
              on={block < 0 || filled > block}
              delay={LINE_DELAYS[Math.min(LINE_DELAYS.length - 1, index - first)] ?? 'delay-0'}
            />
          )
        })}
      </pre>
    </div>
  )
}

/** The Improver's three proposals from Checkout v2, each fading in once `on` reaches it. Home and /self-improvement.
 * Each row reads from what the Improver found to the change it proposes, with the change's status on the right; on a
 * narrow card the finding and status share the first line and the change sits under them. */
export function ImproverProposals({ on }: { on: (from: number) => boolean }) {
  return (
    <Card variant='flat' className='@container flex flex-col overflow-hidden rounded-2xl'>
      <div className='flex items-start justify-between gap-3 px-4 pt-4 pb-3.5 @md:gap-4 @md:px-6 @md:pt-[22px] @md:pb-[18px]'>
        <div className='flex flex-col gap-1'>
          <Text as='span' size='sm' tone='muted'>
            From Checkout v2<span className='@md:hidden'> · 3 proposals</span>
          </Text>
          <Heading level={3} weight='medium' className='text-lg tracking-tight @md:text-[1.375rem]'>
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
                'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-2 border-t border-border px-4 py-3 @md:grid-cols-[minmax(0,11rem)_1.25rem_minmax(0,1fr)_auto] @md:px-6 @md:py-[18px]'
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
                className='mt-[18px] hidden size-5 text-muted-foreground @md:col-start-2 @md:row-start-1 @md:block'
                strokeWidth={1.8}
                aria-hidden
              />
              <span className='col-span-2 row-start-2 flex min-w-0 flex-col gap-1.5 @md:col-span-1 @md:col-start-3 @md:row-start-1'>
                <Text as='span' weight='medium' leading='snug' className='text-[0.9375rem]'>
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

/** The `vinaya task status --issue 418 --follow` terminal showing the first `count` of the merge's twelve events. Home and /log. */
export function LogTerminal({ count }: { count: number }) {
  return (
    <Terminal
      header={
        <>
          <span className='inline-flex items-center gap-2.5'>
            <SquareTerminal className='hidden size-4 shrink-0 min-[900px]:block' aria-hidden />$ vinaya task status
            --issue 418 --follow
          </span>
          <span className='inline-flex items-center gap-2'>
            <i className='inline-block size-[7px] rounded-full bg-success min-[900px]:size-2' />
            live
          </span>
        </>
      }
      headerClassName='whitespace-nowrap px-3.5 py-2.5 text-muted-foreground min-[900px]:px-6 min-[900px]:py-3.5 min-[900px]:text-base'
      lines={LOG_LINES.slice(0, count)}
      rows={12}
      anchor='top'
      highlightLast
      className='text-sm min-[900px]:text-lg'
      aria-hidden='true'
    />
  )
}

/** The Checkout v2 milestone report; `at(ms)` says whether its beat (state, figures, time split) has played. Home and
 * /telemetry. The headline figure stands beside where the time goes; the other three are tiles, each drawn from its
 * own numbers. It lays itself out by its own width, so it reads the same in a narrow column as on a phone. */
export function MilestoneReport({ at }: { at: (ms: number) => boolean }) {
  const [headline, ...tiles] = REPORT_FIGURES
  return (
    <Card variant='flat' className='@container flex flex-col overflow-hidden rounded-2xl'>
      <div className='flex items-start justify-between gap-3 px-4 pt-4 pb-3.5 @md:gap-4 @md:px-6 @md:pt-[22px] @md:pb-[18px]'>
        <div className='flex flex-col gap-1'>
          <Text as='span' size='sm' tone='muted'>
            Milestone report
          </Text>
          <Heading level={3} weight='medium' className='text-lg tracking-tight @md:text-[1.375rem]'>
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
      <div className='flex flex-col gap-3 border-t border-border px-4 pt-3.5 pb-4 @md:grid @md:grid-cols-2 @md:gap-6 @md:px-6 @md:pt-5 @md:pb-[22px]'>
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
            <Figure value={headline.value} className='text-3xl @md:order-2 @md:text-[2.75rem]' />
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
                <i className={cn('size-2 rounded-[2px]', i === 0 ? 'bg-foreground' : 'bg-ring')} />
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
              <Figure value={figure.value} className='text-lg @md:text-[1.75rem]' />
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
            <Text as='span' size='sm' tone='muted' leading='snug' className='hidden text-[0.8125rem] @md:inline'>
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

/** A figure: its number in ink, whatever follows its first space ("min", "of 52") smaller and muted. */
function Figure({ value, className }: { value: string; className?: string }) {
  const space = value.indexOf(' ')
  return (
    <span className={cn('font-medium leading-none tracking-tight tabular-nums', className)}>
      {space < 0 ? value : value.slice(0, space)}
      {space < 0 ? null : (
        <span className='ml-1.5 text-[0.5em] tracking-normal text-muted-foreground'>{value.slice(space + 1)}</span>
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

// What Home's Studio window lists: enough milestones and tasks to fill a full-height window.
export const HOME_MILESTONES: readonly StudioMilestone[] = [
  { name: 'checkout-v2', facts: '3 tranches · 1 active · 14 tasks', target: 64 },
  { name: 'log-portable-v1', facts: '2 tranches · 1 active · 9 tasks', target: 40 },
  { name: 'vada-production-v1', facts: '4 tranches · 0 active · 18 tasks', target: 50 },
  { name: 'studio-shell-v1', facts: '3 tranches · 2 active · 11 tasks', target: 72 },
  { name: 'onchain-rewind-v1', facts: '5 tranches · 0 active · 33 tasks', target: 97 },
  { name: 'gates-ring2-v1', facts: '2 tranches · 1 active · 7 tasks', target: 28 }
]

export const HOME_TASKS: readonly StudioTask[] = [
  { id: '#889', title: 'Event schema versioning' },
  { id: '#891', title: 'Synchronous exit write' },
  { id: '#893', title: 'Custom events' },
  { id: '#895', title: 'Streaming parser' },
  { id: '#897', title: 'Log server adapter' },
  { id: '#899', title: 'Event replay' },
  { id: '#901', title: 'Backpressure on the stream' },
  { id: '#903', title: 'Retention policy' },
  { id: '#905', title: 'Redaction rules' },
  { id: '#907', title: 'Report export' },
  { id: '#909', title: 'Follow filters' },
  { id: '#911', title: 'Custom events CLI' }
]

// Home's loop monitor: four tasks at once, so the window and its log are full. Event Replay (#899) and Retention
// policy (#903, in its second round) join the portal's two.
export const HOME_LOOP: LoopScript = {
  tasks: [
    { name: 'Custom events', meta: '#893 · opus', tag: '#893', model: 'opus' },
    { name: 'Streaming parser', meta: '#895 · sonnet', tag: '#895', model: 'sonnet' },
    { name: 'Event replay', meta: '#899 · opus', tag: '#899', model: 'opus' },
    { name: 'Retention policy', meta: '#903 · sonnet', tag: '#903', model: 'sonnet' }
  ],
  start: [
    [
      { dev: 'ok', code: 'run', sec: 'run' },
      { dev: 'pend', code: 'pend', sec: 'pend' }
    ],
    [
      { dev: 'run', code: 'pend', sec: 'pend' },
      { dev: 'pend', code: 'pend', sec: 'pend' }
    ],
    [
      { dev: 'run', code: 'pend', sec: 'pend' },
      { dev: 'pend', code: 'pend', sec: 'pend' }
    ],
    [
      { dev: 'ok', code: 'bad', sec: 'ok' },
      { dev: 'run', code: 'pend', sec: 'pend' }
    ]
  ],
  events: [
    ['11:02', 2, 0, ['dev'], 'ok', '›', 'Developer: round 1 done'],
    ['11:02', 2, 0, ['code', 'sec'], 'run', '›', 'Reviewers dispatched in parallel'],
    ['11:03', 0, 0, ['sec'], 'ok', '✓', 'Security: pass'],
    ['11:03', 0, 0, ['code'], 'bad', '✕', 'Code review: changes requested'],
    ['11:03', 3, 1, ['dev'], 'ok', '›', 'Developer: round 2 done'],
    ['11:04', 1, 0, ['dev'], 'ok', '›', 'Developer: round 1 done'],
    ['11:04', 0, 1, ['dev'], 'run', '›', 'Round 2: developer addressing the findings'],
    ['11:04', 1, 0, ['code', 'sec'], 'run', '›', 'Reviewers dispatched in parallel'],
    ['11:04', 3, 1, ['code', 'sec'], 'run', '›', 'Reviewers dispatched in parallel'],
    ['11:05', 2, 0, ['sec'], 'ok', '✓', 'Security: pass'],
    ['11:05', 1, 0, ['sec'], 'ok', '✓', 'Security: pass'],
    ['11:05', 0, 1, ['dev'], 'ok', '›', 'Developer: round 2 done'],
    ['11:05', 0, 1, ['code', 'sec'], 'run', '›', 'Reviewers dispatched in parallel'],
    ['11:05', 2, 0, ['code'], 'ok', '✓', 'Code review: approved · PR #899 up'],
    ['11:06', 3, 1, ['sec'], 'ok', '✓', 'Security: pass'],
    ['11:06', 1, 0, ['code'], 'ok', '✓', 'Code review: approved · PR #895 up'],
    ['11:06', 3, 1, ['code'], 'ok', '✓', 'Code review: approved · PR #903 up'],
    ['11:06', 0, 1, ['code', 'sec'], 'ok', '✓', 'Both approved, PR #893 up'],
    ['11:06', -1, 0, [], 'ok', '☞', '4 PRs waiting for your merge']
  ],
  status: (count, done) =>
    done
      ? 'PUBLISHED · 4 PRs need your merge'
      : count >= 18
        ? 'RUNNING · 4 PRs up'
        : count >= 17
          ? 'RUNNING · 3 PRs up'
          : count >= 16
            ? 'RUNNING · 2 PRs up'
            : count >= 14
              ? 'RUNNING · 1 PR up'
              : 'RUNNING · 4 tasks'
}
