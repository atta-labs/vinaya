'use client'

import { FileText, SquareTerminal } from 'lucide-react'
import { improveFindings, improveProposals, improveStats, timeSplit } from '@/process/fixtures/lifecycle'
import { Card, cn, Heading, Text } from '@vinaya/ui'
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
  note: stat.detail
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

/** The Improver's three proposals from Checkout v2, each fading in once `on` reaches it. Home and /self-improvement. */
export function ImproverProposals({ on }: { on: (from: number) => boolean }) {
  return (
    <Card variant='flat' className='flex flex-col overflow-hidden'>
      <div className='flex flex-col gap-1 border-b border-border/50 px-4 py-3.5 min-[900px]:flex-row min-[900px]:items-baseline min-[900px]:justify-between min-[900px]:gap-6 min-[900px]:px-8 min-[900px]:py-6'>
        <Text as='span' variant='eyebrow' tone='muted'>
          The Improver · from Checkout v2
        </Text>
        <Text as='span' size='lg'>
          3 <span className='text-muted-foreground'>proposals · 1 approved, now a Project</span>
        </Text>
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
                'grid gap-x-8 gap-y-1.5 border-b border-border/50 px-4 py-3.5 last:border-b-0 min-[900px]:grid-cols-[minmax(0,5fr)_minmax(0,5fr)_8rem] min-[900px]:items-baseline min-[900px]:px-8 min-[900px]:py-5'
              )}
            >
              <Text as='span' size='lg' leading='snug' tone='muted'>
                {improveFindings[i]?.found}
              </Text>
              <span className='flex flex-col gap-1'>
                <Text as='span' variant='title'>
                  {proposal.title}
                </Text>
                <Text as='span' size='lg' leading='snug' tone='muted'>
                  {proposal.kind} · {proposal.text}
                </Text>
              </span>
              <span
                className={cn(
                  'font-mono text-sm uppercase tracking-widest min-[900px]:justify-self-end',
                  approved ? 'text-ring' : 'text-muted-foreground'
                )}
              >
                {approved ? '☞ Approved' : 'Proposed'}
              </span>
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

/** The Checkout v2 milestone report; `at(ms)` says whether its beat (bar, figures, time split) has played. Home and
 * /telemetry. */
export function MilestoneReport({ at }: { at: (ms: number) => boolean }) {
  return (
    <Card variant='flat' className='flex flex-col overflow-hidden'>
      <div className='flex flex-col gap-2.5 border-b border-border/50 px-4 py-3.5 min-[900px]:gap-3 min-[900px]:px-8 min-[900px]:py-6'>
        <Text as='span' variant='eyebrow' tone='muted'>
          Milestone report
        </Text>
        <div className='flex flex-col gap-1 min-[900px]:flex-row min-[900px]:flex-wrap min-[900px]:items-baseline min-[900px]:justify-between min-[900px]:gap-6'>
          <Heading level={3} weight='normal' variant='title'>
            Checkout v2
          </Heading>
          <Text as='span' size='lg'>
            52 of 52 <span className='text-muted-foreground'>tasks merged</span>
          </Text>
        </div>
        <div className='h-1.5 bg-border/50'>
          <div
            className={cn(
              'h-full w-full origin-left bg-success transition-transform duration-[800ms] ease-out motion-reduce:transition-none',
              at(10000) ? 'scale-x-100' : 'scale-x-0'
            )}
          />
        </div>
      </div>
      <div className='grid border-b border-border/50 min-[900px]:grid-cols-4'>
        {REPORT_FIGURES.map((figure, i) => (
          <div
            key={figure.label}
            className={cn(
              FADE,
              shown(at(10800 + i * 350)),
              'grid min-w-0 grid-cols-[minmax(8rem,auto)_minmax(0,1fr)] items-baseline gap-x-3 border-b border-border/50 px-4 py-3.5 last:border-b-0 min-[900px]:flex min-[900px]:flex-col min-[900px]:items-start min-[900px]:gap-2 min-[900px]:border-r min-[900px]:border-b-0 min-[900px]:px-7 min-[900px]:py-6 min-[900px]:last:border-r-0'
            )}
          >
            <Text as='span' variant='figure' className='row-span-2 whitespace-nowrap min-[900px]:order-2'>
              {figure.value}
            </Text>
            <Text as='span' variant='eyebrow' size='sm' tone='muted' className='min-[900px]:order-1'>
              {figure.label}
            </Text>
            <Text as='span' size='lg' leading='snug' tone='muted' className='min-[900px]:order-3'>
              {figure.note}
            </Text>
          </div>
        ))}
      </div>
      <div className='flex flex-col gap-2.5 px-4 py-3.5 min-[900px]:grid min-[900px]:grid-cols-[auto_minmax(0,1fr)_auto] min-[900px]:items-center min-[900px]:gap-8 min-[900px]:px-8 min-[900px]:py-5'>
        <Text as='span' variant='eyebrow' tone='muted'>
          Where the time goes
        </Text>
        <div
          className={cn(
            'flex h-3 origin-left transition-transform duration-700 ease-out motion-reduce:transition-none',
            at(12400) ? 'scale-x-100' : 'scale-x-0'
          )}
        >
          {TIME_SPLIT.map((part, i) => (
            <div
              key={part.label}
              className={i === 0 ? 'bg-foreground' : 'bg-border'}
              style={{ width: `${part.share}%` }}
            />
          ))}
        </div>
        <Text as='span' size='lg'>
          {TIME_SPLIT.map((part, i) => (
            <span key={part.label}>
              {i > 0 ? <span className='text-muted-foreground'> · </span> : null}
              {part.label} <span className='text-muted-foreground'>{part.share}%</span>
            </span>
          ))}
        </Text>
      </div>
    </Card>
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
