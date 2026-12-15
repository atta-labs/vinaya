'use client'

import { cn, Frame, Text } from '@vinaya/ui'
import { BrandIcon } from '@/process/components/BrandIcon'
import { toneBg } from '@/process/tone'
import { Check, ChevronDown, FileText, GitMerge, GitPullRequest, Undo2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { iconForName } from '../../_components/icons/registry'
import { type At, type Station, StationTile } from '../../_components/hero-canvas/product-showcase/HarnessShot'
import { AGENTS, SHIPPING_FRAMES } from '../../_components/hero-canvas/product-showcase/ShippingDetail'

/* Shipping on the landing, as two cards, one over the other. Behind, on the left, the three stages, lighting as the
   scroll runs. In front, on the right, the stage under way: its agents as a flow, the run of the harness page's
   Shipping playing across them, a way back lit while it is taken. `progress` (0 to 1, the stages' own) picks the stage and the moment in
   it; undefined shows the run finished. */

/** Where each stage starts on `progress`: the stages' steps light at these points (ProcessSteps.tsx). */
const STARTS = [0, 0.46, 0.86] as const

const TRANCHE_ARCHIVIST: Station = {
  key: 'tranche-archivist',
  name: 'Tranche archivist',
  does: 'archives the release',
  icons: [iconForName('Archivist')]
}

type Moment = { at: readonly At[]; back: boolean }

/** Each stage: its agents, its way back (by place in its agents), and its run, a moment at a time. */
const STAGES: readonly {
  agents: readonly Station[]
  loop?: { from: number; to: number; words: string }
  run: readonly Moment[]
}[] = [
  {
    agents: AGENTS.slice(0, 2),
    loop: { from: 1, to: 0, words: 'plan review loop' },
    run: SHIPPING_FRAMES.slice(0, 5).map((f) => ({ at: f.at.slice(0, 2), back: f.loop === 0 }))
  },
  {
    agents: AGENTS.slice(2, 6),
    loop: { from: 2, to: 0, words: 'dev review loop' },
    run: SHIPPING_FRAMES.slice(5, 13).map((f) => ({
      at: f.at.slice(2, 6),
      back: f.loop === 1
    }))
  },
  {
    agents: [AGENTS[6] as Station, TRANCHE_ARCHIVIST],
    run: [
      { at: ['working', 'idle'], back: false },
      { at: ['done', 'working'], back: false },
      { at: ['done', 'done'], back: false }
    ]
  }
]

/** The stage under way and how far into it, from the stages' `progress`. */
function place(progress: number | undefined) {
  if (progress === undefined) return { stage: 2, t: 1 }
  const stage = progress >= STARTS[2] ? 2 : progress >= STARTS[1] ? 1 : 0
  const from = STARTS[stage] ?? 0
  const to = stage === 2 ? 1 : (STARTS[stage + 1] ?? 1)
  return { stage, t: Math.min(Math.max((progress - from) / (to - from), 0), 1) }
}

// one agent's column in the flow, narrower on a phone, where four agents share a phone's width
const COL = 'w-[4.75rem] sm:w-28'

/** The stage's agents in a row on a line, the run's moment on them, its way back as a dashed arc over them. */
function Flow({ stage, t }: { stage: number; t: number }) {
  const { agents, loop, run } = STAGES[stage] ?? STAGES[0]!
  const moment = run[Math.min(Math.floor(t * run.length), run.length - 1)] ?? run[0]!
  return (
    // one height for every stage, so the card never moves; a stage with no way back centres its agents in it
    <div className='flex h-36 flex-col items-center justify-center'>
      <div className={cn('relative w-max', loop && 'pt-12')}>
        {loop && (
          <div
            aria-hidden
            className='absolute top-4 h-8'
            style={{
              left: `${((loop.to + 0.5) / agents.length) * 100}%`,
              width: `${((loop.from - loop.to) / agents.length) * 100}%`
            }}
          >
            <div
              className={cn(
                'absolute inset-0 rounded-t-2xl border-x border-t border-dashed transition-colors duration-500',
                moment.back ? 'border-destructive' : 'border-input'
              )}
            />
            <ChevronDown
              className={cn(
                'absolute bottom-0 left-0 size-3.5 -translate-x-1/2 translate-y-1/2',
                moment.back ? 'text-destructive' : 'text-input'
              )}
              strokeWidth={2.25}
            />
            <span
              className={cn(
                'absolute -top-5 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap font-mono text-xs transition-colors duration-500',
                moment.back ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              <Undo2 className='size-3.5' strokeWidth={1.75} />
              {loop.words}
            </span>
          </div>
        )}
        {/* the line the work runs along, through the tiles */}
        <div
          aria-hidden
          className='absolute bottom-[4rem] h-px bg-border sm:bottom-[2.75rem]'
          style={{ left: `${50 / agents.length}%`, right: `${50 / agents.length}%` }}
        />
        <div className='relative flex items-end'>
          {agents.map((agent, i) => (
            <div key={agent.key} className={cn('flex shrink-0 flex-col items-center gap-2', COL)}>
              <StationTile station={agent} at={moment.at[i] ?? 'idle'} size='sm' />
              <Text size='xs' tone='muted' className='h-8 text-center font-mono sm:h-auto sm:whitespace-nowrap'>
                {agent.name}
              </Text>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** Each stage in a few words, over its agents. */
const SAYS = ['Plan and create the tasks', 'Get the job done', 'Close and learn'] as const

/** A few lines of the run's log for each stage, shown as far as the stage has gone. */
const LOG = [
  ['plan drafted · {n} tasks', 'plan review · sent back', 'plan approved', '{n} issues created'],
  ['round 1 · checks passed', 'review · changes requested', 'round 2 · approved', 'pull request opened'],
  ['merged', '{n} issues closed', 'retrospective written']
] as const

/** The task the plan makes from each spec doc of the release the product card hands over, by the doc's name. */
const TASK_FOR: Record<string, string> = {
  Ledger: 'A ledger entry per charge',
  Refunds: 'Full refunds',
  'Mobile pay': 'Apple and Google Pay',
  'Charge once': 'No double charges',
  'Fraud checks': 'Hold risky payments',
  'Web checkout': 'One-page checkout'
}

export type Release = { release: string; specs: readonly string[] }

function Box({
  name,
  icon,
  wide = false,
  className,
  children
}: {
  name: string
  icon?: ReactNode
  wide?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        wide ? 'flex-[3]' : 'flex-[2]',
        'flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background/60',
        className
      )}
    >
      <div className='flex items-center gap-2 border-b border-border px-3 py-1.5 font-mono text-xs text-muted-foreground'>
        {icon}
        {name}
      </div>
      <div className='flex flex-col gap-0.5 p-3 font-mono text-xs leading-4 sm:gap-1 sm:leading-normal'>{children}</div>
    </div>
  )
}

/** The release's tasks as a table of GitHub Issues, one to a spec doc: `shown` of them listed, the first `closed` of
 * them closed; `retro` adds the retrospective once written. */
function Tasks({
  release,
  shown,
  closed,
  retro = false
}: {
  release: Release
  shown: number
  closed: number
  retro?: boolean
}) {
  return (
    <Box wide name={`${release.release} · tasks`} icon={<BrandIcon brand='github' className='size-3.5' />}>
      {release.specs.map((spec, i) => (
        <span
          key={spec}
          className={cn(
            'flex items-center gap-2 transition-opacity duration-300',
            i < shown ? 'opacity-100' : 'opacity-0'
          )}
        >
          <span
            className={cn(
              'flex size-3.5 shrink-0 items-center justify-center rounded-full border',
              i < closed ? 'border-success bg-success text-background' : 'border-muted-foreground'
            )}
          >
            {i < closed && <Check className='size-2.5' strokeWidth={3} />}
          </span>
          <span className='w-4 shrink-0 text-muted-foreground'>{i + 1}</span>
          <span
            className={cn(
              'min-w-0 flex-1 truncate',
              i < closed ? 'text-muted-foreground line-through' : 'text-foreground'
            )}
          >
            {TASK_FOR[spec] ?? spec}
          </span>
          <span className='shrink-0 text-muted-foreground max-sm:hidden'>{spec}</span>
        </span>
      ))}
      {retro && (
        <span className='flex items-center gap-2 text-success'>
          <FileText aria-hidden className='size-3.5' />
          retrospective.md
        </span>
      )}
    </Box>
  )
}

/** The first task's pull request on GitHub, as far as the run has gone (`t`): its checks, then its two reviews, then
 * merged, by you. */
function PullRequest({ title, t }: { title: string; t: number }) {
  // round 1 sent back, round 2 through: as many rows as the task list, so the box is full in every stage
  const rows = [
    { text: 'round 1 · changes requested', at: 0.3, back: true },
    { text: 'round 2 · checks passed', at: 0.6, back: false },
    { text: 'code review approved', at: 0.7, back: false },
    { text: 'security review approved', at: 0.75, back: false }
  ]
  const merged = t >= 0.85
  const Icon = merged ? GitMerge : GitPullRequest
  return (
    <Box wide name='pull request' icon={<BrandIcon brand='github' className='size-3.5' />}>
      <span className='flex items-center gap-2 text-foreground'>
        <Icon aria-hidden className={cn('size-3.5 shrink-0', merged ? 'text-success' : 'text-muted-foreground')} />
        <span className='min-w-0 flex-1 truncate'>{title}</span>
        <span
          className={cn(
            'shrink-0 rounded-full border px-2 transition-colors duration-300',
            merged ? 'border-success text-success' : 'border-border text-muted-foreground'
          )}
        >
          {merged ? 'Merged' : 'Open'}
        </span>
      </span>
      {rows.map((row) => (
        <span
          key={row.text}
          className={cn(
            'flex items-center gap-2 transition-opacity duration-300',
            t >= row.at ? 'opacity-100' : 'opacity-30'
          )}
        >
          {row.back ? (
            <Undo2 aria-hidden className='size-3.5 shrink-0 text-destructive' />
          ) : (
            <Check aria-hidden className='size-3.5 shrink-0 text-success' />
          )}
          <span className='text-muted-foreground'>{row.text}</span>
        </span>
      ))}
      <span className={cn('text-success transition-opacity duration-300', merged ? 'opacity-100' : 'opacity-0')}>
        merged by you
      </span>
    </Box>
  )
}

function Terminal({ lines }: { lines: readonly string[] }) {
  return (
    // a phone has room for one box under the agents: the log gives way to what the stage leaves
    <Box name='terminal' className='max-sm:hidden'>
      {lines.map((line) => (
        <span key={line} className='text-muted-foreground'>
          <span className='text-success'>›</span> {line}
        </span>
      ))}
    </Box>
  )
}

export function ShippingStages({
  steps,
  names,
  progress,
  release
}: {
  steps: ReactNode
  /** the stages' names and lines: on a phone the card behind shows only the one under way */
  names: readonly { title: string; line: string }[]
  progress?: number
  /** the release the product card hands over: its spec docs become the tasks */
  release: Release
}) {
  const { stage, t } = place(progress)
  const n = release.specs.length
  const log = (LOG[stage] ?? LOG[0]).map((line) => line.replace('{n}', String(n)))
  const lines = log.slice(0, Math.max(1, Math.ceil(t * log.length)))
  return (
    <div className='relative flex flex-1 flex-col gap-4 sm:block'>
      {/* behind: the stages, centred on the height, in a frame's band (`Frame`), its card borderless */}
      <Frame className='sm:absolute sm:top-1/2 sm:left-0 sm:w-80 sm:-translate-y-1/2'>
        <div className='rounded-xl bg-card p-4 sm:p-5'>
          <div className='max-sm:hidden'>{steps}</div>
          {/* a phone has room for one: the stage under way, its number, name and line */}
          <div className='flex items-start gap-3 sm:hidden'>
            <span
              className={cn(
                'flex size-8 shrink-0 items-center justify-center rounded-full font-mono text-sm text-background',
                toneBg.log
              )}
            >
              {stage + 1}
            </span>
            <div className='flex min-w-0 flex-col gap-0.5'>
              <Text size='md' weight='medium'>
                {names[stage]?.title}
              </Text>
              {/* always two lines tall, so the card keeps one height from stage to stage */}
              <Text size='sm' tone='muted' className='line-clamp-2 min-h-10'>
                {names[stage]?.line}
              </Text>
            </div>
          </div>
        </div>
      </Frame>
      {/* in front: the stage under way, the full height, in the same band, which cuts it off from the card behind: its
          words, its agents, then what it leaves and its log */}
      <Frame className='relative z-10 sm:ml-64 sm:h-full'>
        <div className='flex h-full flex-col justify-center gap-5 rounded-xl bg-card p-5'>
          <Text size='lg' weight='medium' className='text-center'>
            {SAYS[stage]}
          </Text>
          <Flow stage={stage} t={t} />
          <div className='flex h-[11.25rem] gap-3 max-sm:flex-col sm:h-48'>
            {/* the run's log first, then what it leaves */}
            <Terminal lines={lines} />
            {stage === 0 && <Tasks release={release} shown={Math.round(t * n)} closed={0} />}
            {stage === 1 && <PullRequest title={TASK_FOR[release.specs[0] ?? ''] ?? 'the first task'} t={t} />}
            {stage === 2 && (
              <Tasks release={release} shown={n} closed={Math.round(Math.min(t * 1.5, 1) * n)} retro={t > 0.75} />
            )}
          </div>
        </div>
      </Frame>
    </div>
  )
}
