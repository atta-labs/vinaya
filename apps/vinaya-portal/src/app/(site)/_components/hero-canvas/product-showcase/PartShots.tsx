'use client'

import { ArrowRight, Check, Pause, RotateCcw, X } from 'lucide-react'
import { ChromeFrame, CodeBlock, ShowcasePiece, cn } from '@vinaya/ui'
import { useReducedMotion } from 'motion/react'
import { type ReactNode, useEffect, useState } from 'react'
import { StatisticsBoardPieces } from '@/app/(site)/brain/statistics/_components/StatisticsShowcase'
import { TileReveal } from './TileReveal'
import { ProductPanel, VinayaPanel } from '@/app/(site)/vinaya-process/_components/ProcessLanding'

/* The pictures of the four parts after the harness, each a piece behind and a piece in front on its section's panel:
   the Engine's flow and a run of it, the Log's events as they are written and one of them opened, the Log SDK's calls
   and what every record carries, the Brain's Statistics board with an answer opened. The Brain's is the app's own
   component; the others are drawn from the Log's event reference and the SDK's README. */

/** A window's title bar: what it is, and on its right what it says now. */
function Bar({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <div className='flex items-center gap-2.5 border-b border-border px-4 py-3 font-mono text-xs'>
      <span className='text-muted-foreground'>{name}</span>
      <span className='grow' />
      {children}
    </div>
  )
}

/** A file in a window: its name in the bar, its text under it. */
function FileWindow({ name, note, children }: { name: string; note?: string; children: string }) {
  return (
    <ChromeFrame variant='window' className='h-full'>
      <Bar name={name}>{note && <span className='text-muted-foreground'>{note}</span>}</Bar>
      <CodeBlock className='m-0 rounded-none border-0 bg-transparent px-5 py-4 text-[13px] leading-6'>
        {children}
      </CodeBlock>
    </ChromeFrame>
  )
}

/** A list of steps or records in a window, each with its mark. */
function MarkList({ rows }: { rows: readonly { mark: ReactNode; tone: string; text: ReactNode; note?: string }[] }) {
  return (
    <ol className='flex flex-col'>
      {rows.map((row, i) => (
        <li key={i} className='flex items-center gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0'>
          <span aria-hidden className={cn('inline-flex size-5 shrink-0 items-center justify-center', row.tone)}>
            {row.mark}
          </span>
          <span className='min-w-0 grow text-foreground'>{row.text}</span>
          {row.note && <span className='shrink-0 font-mono text-xs text-muted-foreground'>{row.note}</span>}
        </li>
      ))}
    </ol>
  )
}

/* ---------- Engine ---------- */

const FLOW = `steps:
  - id: plan
    type: agent
    role: planner
  - id: work
    type: agent
    role: worker
  - id: gate
    type: mechanical
    action: record-gate
    decision:
      examine: gate  # true: a check failed
      if_true: work
      if_false: review
      max_revisions: 2
  - id: review
    type: agent
    role: reviewer`

const ICON = 'size-4'

const RUN = [
  { mark: <Check className={ICON} />, tone: 'text-success', text: 'plan', note: 'checkpoint saved' },
  { mark: <Check className={ICON} />, tone: 'text-success', text: 'work', note: 'Claude Code' },
  { mark: <X className={ICON} />, tone: 'text-destructive', text: 'gate', note: 'a check failed' },
  { mark: <RotateCcw className={ICON} />, tone: 'text-ring', text: 'work', note: 'revision 1 of 2' },
  { mark: <Check className={ICON} />, tone: 'text-success', text: 'gate', note: 'checks pass' },
  { mark: <Pause className={ICON} />, tone: 'text-warning', text: 'review', note: 'halted' }
] as const

export function EngineShot() {
  return (
    <>
      <ShowcasePiece height='h-110' at='lg:left-6 lg:top-6 lg:w-[60%]'>
        <FileWindow name='review-loop.flow.yaml' note='your workflow'>
          {FLOW}
        </FileWindow>
      </ShowcasePiece>
      <ShowcasePiece front height='h-90' at='lg:right-6 lg:top-[152px] lg:w-[42%]'>
        <div className='flex flex-col'>
          <Bar name='a run, step by step' />
          <MarkList rows={RUN} />
          <p className='m-0 border-t border-border px-4 py-3 text-sm text-muted-foreground'>
            Halted at review. It resumes from the last checkpoint.
          </p>
        </div>
      </ShowcasePiece>
    </>
  )
}

/* ---------- Log ---------- */

/** One task's run as the Log records it: each line a typed event, in the families and names of the event reference. */
const EVENTS = [
  { ts: '08:13:40', kind: 'dev_review_loop', event: 'loop_started', detail: 'task 2597' },
  { ts: '08:13:41', kind: 'dispatch', event: 'dispatched', detail: 'developer, round 1' },
  {
    ts: '08:14:15',
    kind: 'gate',
    event: 'summary',
    detail: '11 passed, 1 failed',
    tone: 'text-destructive',
    story: 'check failed'
  },
  {
    ts: '08:14:16',
    kind: 'dev_review_loop',
    event: 'gate_result_read',
    detail: 'green: false',
    tone: 'text-destructive'
  },
  { ts: '08:14:52', kind: 'gate', event: 'summary', detail: '12 passed', tone: 'text-success', story: 'checks passed' },
  { ts: '08:14:53', kind: 'dispatch', event: 'dispatched', detail: 'code-reviewer, round 1' },
  { ts: '08:14:53', kind: 'dispatch', event: 'dispatched', detail: 'security, round 1' },
  { ts: '08:15:30', kind: 'dev_review_loop', event: 'verdicts_read', detail: '2 blockers', tone: 'text-destructive' },
  {
    ts: '08:15:31',
    kind: 'dev_review_loop',
    event: 'round_ended',
    detail: 'changes_requested',
    story: 'changes requested'
  },
  { ts: '08:15:32', kind: 'dev_review_loop', event: 'round_started', detail: 'round 2' },
  { ts: '08:16:40', kind: 'dev_review_loop', event: 'verdicts_read', detail: 'all approve', tone: 'text-success' },
  {
    ts: '08:16:41',
    kind: 'dev_review_loop',
    event: 'journal_finalized',
    detail: 'merged_ready',
    tone: 'text-success',
    story: 'ready to merge'
  }
] as const

/** The event opened in front: one line of the Log, its header built by the harness, never by the caller. */
const ONE_EVENT = `{
  "kind": "dev_review_loop",
  "event": "verdicts_read",
  "meta": {
    "schema": 3,
    "ts": "2026-12-09T08:15:30.412Z",
    "seq": 41,
    "repo": "atta-labs/vinaya",
    "host": "loop",
    "machine": "sha256:9f2c…",
    "provenance": "env_correlated"
  },
  "subject": {
    "issue": 2597,
    "role": "code-reviewer",
    "round": 1
  },
  "round": 1,
  "all_approve": false,
  "blockers": 2
}`

/** The Log, as it is written: one task's events behind, one of them opened in front, delivered as it happened. */
export function LogShot() {
  return (
    <>
      <ShowcasePiece height='h-110' at='lg:left-6 lg:top-20 lg:w-[60%]'>
        <ChromeFrame variant='window' className='h-full'>
          <Bar name='events.jsonl'>
            <span className='text-muted-foreground'>Example run</span>
          </Bar>
          <ol className='flex flex-col font-mono text-xs'>
            {EVENTS.map((row, i) => (
              // the four rows that tell the task's story to a teammate are lit, and say it in words where the event's
              // family would stand: a check failed, the checks passed, reviewers asked for changes, ready to merge
              <li
                key={i}
                className={cn(
                  'grid grid-cols-[4rem_9rem_10.5rem_minmax(0,1fr)] items-baseline gap-3 border-b border-border/60 px-4 py-2',
                  'story' in row && 'border-l-2 border-l-foreground bg-foreground/[0.06]'
                )}
              >
                <span className='text-muted-foreground'>{row.ts}</span>
                <span className='truncate text-foreground'>{row.event}</span>
                <span className={cn('truncate', 'tone' in row ? row.tone : 'text-muted-foreground')}>{row.detail}</span>
                {'story' in row ? (
                  <span className='truncate font-sans text-[13px] font-medium text-foreground'>{row.story}</span>
                ) : (
                  <span className='truncate text-muted-foreground/70'>{row.kind}</span>
                )}
              </li>
            ))}
          </ol>
        </ChromeFrame>
      </ShowcasePiece>
      <ShowcasePiece front height='h-100' at='lg:right-6 lg:top-6 lg:w-[42%]'>
        <div className='flex flex-col'>
          <Bar name='one event, as written'>
            <span className='text-muted-foreground'>secrets redacted</span>
          </Bar>
          <CodeBlock className='m-0 rounded-none border-0 bg-transparent px-5 py-4 text-xs leading-5'>
            {ONE_EVENT}
          </CodeBlock>
        </div>
      </ShowcasePiece>
    </>
  )
}

/* ---------- Log SDK ---------- */

const CALLS = `import { connect, sendLocalCopy } from '@attalabs/vinaya-log-sdk'

const log = connect({
  runId: 'deploy-42',
  repository: 'acme/widget',
  runtimeDir: '/var/tmp/widget-runtime',
  identity: { runnerName: 'deploy', flowId: 'release' }
})

try {
  log.run.started()
  // …your own workflow…
  log.run.ended()
} finally {
  await log.shutdown()
}

await sendLocalCopy({
  folder: '/var/tmp/widget-runtime/logs',
  repository: 'acme/widget',
  url: 'https://collector.example.com'
})`

// What the calls above do, in order: the handle records into a local copy, and sendLocalCopy delivers it.
const RECORDS = [
  { mark: <ArrowRight className={ICON} />, tone: 'text-muted-foreground', text: 'run started', note: 'deploy-42' },
  { mark: <ArrowRight className={ICON} />, tone: 'text-muted-foreground', text: 'run ended', note: 'deploy-42' },
  { mark: <Check className={ICON} />, tone: 'text-success', text: 'kept in a local copy', note: 'runtime dir' },
  { mark: <Check className={ICON} />, tone: 'text-success', text: 'sent to the Log', note: 'sendLocalCopy' }
] as const

export function SdkShot() {
  return (
    <>
      <ShowcasePiece height='h-110' at='lg:left-6 lg:top-6 lg:w-[60%]'>
        <FileWindow name='deploy.ts' note='Node.js 22.13+'>
          {CALLS}
        </FileWindow>
      </ShowcasePiece>
      <ShowcasePiece front height='h-90' at='lg:right-6 lg:top-[210px] lg:w-[42%]'>
        <div className='flex flex-col'>
          <Bar name='what the run records' />
          <MarkList rows={RECORDS} />
          <div className='flex flex-wrap gap-2 border-t border-border px-4 py-3 font-mono text-xs text-muted-foreground'>
            {['vinaya.runner.name', 'vinaya.flow.id', 'os.type', 'vinaya.ci'].map((field) => (
              <span key={field} className='rounded-sm border border-border px-2 py-1'>
                {field}
              </span>
            ))}
          </div>
        </div>
      </ShowcasePiece>
    </>
  )
}

/* ---------- Brain ---------- */

/** Statistics' board with one answer opened over it, as the Statistics page shows them. */
export function BrainShot() {
  // opened on where the time goes: a question the demo's own Log answers in full
  return <StatisticsBoardPieces opened='q4' />
}

/* ---------- the tiles' pictures ---------- */

/* One window each, for the parts' tiles on the landing's bento grid: the Engine's run, the Log's events as they are
   written, the Log SDK's calls. The same windows the parts' own sections show, cut by the tile's foot. */

/** One step between two panels of the harness's tile: an arrow with the handover written over it. */
function Handover({ label }: { label: string }) {
  return (
    <div
      data-around=''
      aria-hidden
      className='hidden w-20 shrink-0 flex-col sm:flex items-center justify-center gap-1.5 text-muted-foreground lg:w-28'
    >
      <span className='text-center font-mono text-[0.6875rem] leading-tight'>{label}</span>
      <span className='flex w-full items-center'>
        <span className='h-px flex-1 bg-border' />
        <ArrowRight className='-ml-1 size-3.5' />
      </span>
    </div>
  )
}

/** The harness's tile: its Life cycle at rest, from the section it opens. Product decides, Vinaya ships in three
 * stages, the Brain proposes the next release; the same panels the section plays, every step already lit. A phone, or
 * `alone` (a small tile), shows Shipping alone. */
export function HarnessTileShot({ logoUrl, alone }: { logoUrl: string | null; alone?: boolean }) {
  return (
    <div className={cn('flex h-full items-stretch justify-center px-6 pt-2', alone && '*:data-around:hidden!')}>
      <div data-around='' className='hidden w-full max-w-sm sm:flex'>
        <ProductPanel release='first' />
      </div>
      <Handover label='Starting' />
      <div className={cn('flex w-full max-w-sm max-sm:[&>div]:justify-start', alone && '[&>div]:justify-start')}>
        <VinayaPanel lit logoUrl={logoUrl} stages={3} />
      </div>
      <Handover label='Planned: Vinaya Brain proposes' />
      <div data-around='' className='hidden w-full max-w-sm lg:flex'>
        <ProductPanel release='next' />
      </div>
    </div>
  )
}

/** The Engine's tile: the workflow file, and beside it, out of the tile, what running it does. Under the pointer the
 * file slides away and the run slides in. */
export function EngineTileShot() {
  return (
    <TileReveal reveal='group-hover:-translate-x-1/2' className='flex w-[200%] gap-6'>
      <div className='w-1/2 shrink-0'>
        <FileWindow name='review-loop.flow.yaml' note='your workflow'>
          {FLOW}
        </FileWindow>
      </div>
      <div className='w-1/2 shrink-0'>
        <ChromeFrame variant='window'>
          <Bar name='vinaya engine run review-loop.flow.yaml' />
          <MarkList rows={RUN} />
        </ChromeFrame>
      </div>
    </TileReveal>
  )
}

/** The Log's tile: a terminal following the Log, one task's events arriving one by one, the newest at the bottom.
 * The lines run past the tile's right edge; under the pointer they slide left to show what each event says. */
export function LogTileShot() {
  const still = useReducedMotion()
  const [count, setCount] = useState(still ? EVENTS.length : 3)
  useEffect(() => {
    if (still) return
    const timer = setInterval(() => setCount((n) => (n >= EVENTS.length + 3 ? 3 : n + 1)), 1100)
    return () => clearInterval(timer)
  }, [still])
  const shown = EVENTS.slice(0, Math.min(count, EVENTS.length))
  return (
    <ChromeFrame variant='window' className='h-full'>
      <Bar name='vinaya log tail'>
        <span className='inline-flex items-center gap-1.5 text-success'>
          <span aria-hidden className='size-1.5 rounded-full bg-success motion-safe:animate-pulse' />
          live
        </span>
      </Bar>
      <TileReveal reveal='group-hover:-translate-x-40'>
        <ol className='flex h-22 w-max flex-col justify-end overflow-hidden px-4 py-2 font-mono text-xs leading-5'>
          {shown.map((row, i) => (
            <li key={i} className='flex gap-3 whitespace-nowrap'>
              <span className='text-muted-foreground'>{row.ts}</span>
              <span className='text-muted-foreground'>{row.kind}</span>
              <span className={'tone' in row ? row.tone : 'text-foreground'}>{row.event}</span>
              <span className='text-muted-foreground'>{row.detail}</span>
            </li>
          ))}
        </ol>
      </TileReveal>
    </ChromeFrame>
  )
}

/** The Log SDK's tile: the few calls that write a run of your own workflow to the Log, the file scrolling down to its
 * end under the pointer. */
export function SdkTileShot() {
  return (
    <TileReveal reveal='group-hover:-translate-y-80'>
      <FileWindow name='deploy.ts'>{CALLS}</FileWindow>
    </TileReveal>
  )
}
