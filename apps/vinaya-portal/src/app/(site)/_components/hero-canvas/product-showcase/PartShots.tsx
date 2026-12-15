'use client'

import { ArrowRight, Check } from 'lucide-react'
import { ChromeFrame, CodeBlock, ShowcasePiece, cn } from '@vinaya/ui'
import { useInView, useReducedMotion } from 'motion/react'
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { StatisticsBoardPieces } from '@/app/(site)/brain/statistics/_components/StatisticsShowcase'
import { EngineEditor } from './EngineEditor'
import { EngineGraph } from './EngineGraph'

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
/** A file's lines: cut at the window's foot on a wide screen, scrolling on a phone. */
const PHONE_SCROLL = 'min-h-0 flex-1 overflow-hidden max-md:overflow-auto'

/** How many characters a second a file or an event is typed at. */
const TYPE_PER_S = 90

/**
 * Text typing itself, a character at a time, on a clock: how many characters are written so far. It types the first
 * time it comes on screen and then stays written; whole at once for a visitor who asked for less motion.
 */
function useTyped(length: number, place: RefObject<HTMLElement | null>) {
  const seen = useInView(place, { once: true, margin: '-15% 0px' })
  const reduced = useReducedMotion()
  const [typed, setTyped] = useState(0)
  useEffect(() => {
    if (reduced) {
      setTyped(length)
      return
    }
    if (!seen) return
    let start = 0
    let frame = 0
    const tick = (now: number) => {
      if (!start) start = now
      const at = Math.min(length, Math.floor(((now - start) / 1000) * TYPE_PER_S))
      setTyped(at)
      if (at < length) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [length, seen, reduced])
  return typed
}

/**
 * Code typing itself into its window: the written part, a caret after it while it types, and the rest held unseen so
 * the window keeps its size.
 */
function TypedCode({ children, className }: { children: string; className?: string }) {
  const text = children.replace(/\n$/, '')
  const place = useRef<HTMLDivElement>(null)
  const typed = useTyped(text.length, place)
  const typing = typed < text.length
  return (
    <div ref={place} className={PHONE_SCROLL}>
      <CodeBlock className={cn('m-0 rounded-none border-0 bg-transparent px-5 py-4', className)}>
        {text.slice(0, typed)}
        {typing && <span aria-hidden className='inline-block h-[1.1em] w-[0.55em] translate-y-[0.15em] bg-ring' />}
        <span aria-hidden className='opacity-0'>
          {text.slice(typed)}
        </span>
      </CodeBlock>
    </div>
  )
}

/** A file in a window, typing itself a character at a time (`TypedCode`). */
function FileWindow({ name, note, children }: { name: string; note?: string; children: string }) {
  return (
    <ChromeFrame variant='window' className='flex h-full flex-col'>
      <Bar name={name}>{note && <span className='text-muted-foreground'>{note}</span>}</Bar>
      {/* on a phone the file scrolls, to read all of it */}
      <TypedCode className='text-sm leading-6'>{children}</TypedCode>
    </ChromeFrame>
  )
}

/** How long one line takes to be written. */
const WRITE_MS = 380

/**
 * A log writing itself: how many of its `count` lines are written so far. Each comes in after the last, the first
 * time the log comes on screen, and then it stays written; whole at once for a visitor who asked for less motion.
 */
function useWritten(count: number, place: RefObject<HTMLElement | null>) {
  const seen = useInView(place, { once: true, margin: '-15% 0px' })
  const reduced = useReducedMotion()
  const [written, setWritten] = useState(0)
  useEffect(() => {
    if (reduced) {
      setWritten(count)
      return
    }
    if (!seen) return
    let tick = 0
    const id = window.setInterval(() => {
      tick += 1
      setWritten(Math.min(tick, count))
      if (tick >= count) window.clearInterval(id)
    }, WRITE_MS)
    return () => window.clearInterval(id)
  }, [count, seen, reduced])
  return written
}

/** One line of a log as it is written: hidden until its turn, then in, the newest lit for a moment. */
function lineState(i: number, written: number) {
  return cn(
    'transition-[opacity,background-color] duration-500 ease-out motion-reduce:transition-none',
    i < written ? 'opacity-100' : 'opacity-0',
    i === written - 1 && 'bg-accent/60'
  )
}

/** A list of steps or records in a window, each with its mark, written one after another. */
function MarkList({ rows }: { rows: readonly { mark: ReactNode; tone: string; text: ReactNode; note?: string }[] }) {
  const place = useRef<HTMLOListElement>(null)
  const written = useWritten(rows.length, place)
  return (
    <ol ref={place} className='flex flex-col'>
      {rows.map((row, i) => (
        <li
          key={i}
          className={cn(
            'flex items-center gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0',
            lineState(i, written)
          )}
        >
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

const ICON = 'size-4'

/** The Engine: Vinaya's own flow and its agents' grant files behind, in an editor's tabs (EngineEditor.tsx); in front
 * the graph the flow compiles to, running (EngineGraph.tsx). */
export function EngineShot() {
  return (
    <>
      <ShowcasePiece height='h-64' at='md:left-0 md:top-14 md:w-[72%]'>
        <EngineEditor />
      </ShowcasePiece>
      <ShowcasePiece front height='h-115' at='md:right-[5%] md:top-[44%] md:w-[46%]'>
        <EngineGraph />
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
  const place = useRef<HTMLOListElement>(null)
  const written = useWritten(EVENTS.length, place)
  return (
    <>
      <ShowcasePiece height='h-64' at='md:left-[4%] md:top-12 md:w-[64%]'>
        <ChromeFrame variant='window' className='flex h-full flex-col'>
          <Bar name='events.jsonl'>
            <span className='text-muted-foreground'>Example run</span>
          </Bar>
          <div className={PHONE_SCROLL}>
            <ol ref={place} className='flex flex-col font-mono text-xs'>
              {EVENTS.map((row, i) => (
                // the four rows that tell the task's story to a teammate are lit, and say it in words where the event's
                // family would stand: a check failed, the checks passed, reviewers asked for changes, ready to merge
                <li
                  key={i}
                  className={cn(
                    'grid grid-cols-[4rem_9rem_10.5rem_minmax(0,1fr)] items-baseline gap-3 border-b border-border/60 px-4 py-2',
                    'story' in row && 'border-l-2 border-l-foreground bg-foreground/[0.06]',
                    lineState(i, written)
                  )}
                >
                  <span className='text-muted-foreground'>{row.ts}</span>
                  <span className='truncate text-foreground'>{row.event}</span>
                  <span className={cn('truncate', 'tone' in row ? row.tone : 'text-muted-foreground')}>
                    {row.detail}
                  </span>
                  {'story' in row ? (
                    <span className='truncate font-sans text-xs font-medium text-foreground'>{row.story}</span>
                  ) : (
                    <span className='truncate text-muted-foreground/70'>{row.kind}</span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        </ChromeFrame>
      </ShowcasePiece>
      <ShowcasePiece front tall height='h-100' at='md:-right-[2%] md:-top-2 md:w-[38%]'>
        <ChromeFrame variant='window' className='flex h-full flex-col'>
          <Bar name='one event, as written'>
            <span className='text-muted-foreground'>secrets redacted</span>
          </Bar>
          <TypedCode className='text-xs leading-5'>{ONE_EVENT}</TypedCode>
        </ChromeFrame>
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
      <ShowcasePiece height='h-64' at='md:left-[8%] md:top-14 md:w-[84%]'>
        <FileWindow name='deploy.ts' note='Node.js 22.13+'>
          {CALLS}
        </FileWindow>
      </ShowcasePiece>
      <ShowcasePiece front height='h-90' at='md:right-0 md:top-[48%] md:w-[42%]'>
        <ChromeFrame variant='window' className='flex flex-col'>
          <Bar name='what the run records' />
          <MarkList rows={RECORDS} />
          <div className='flex flex-wrap gap-2 border-t border-border px-4 py-3 font-mono text-xs text-muted-foreground'>
            {['vinaya.runner.name', 'vinaya.flow.id', 'os.type', 'vinaya.ci'].map((field) => (
              <span key={field} className='rounded-sm border border-border px-2 py-1'>
                {field}
              </span>
            ))}
          </div>
        </ChromeFrame>
      </ShowcasePiece>
    </>
  )
}

/* ---------- Brain ---------- */

/** Statistics' board with one answer opened over it, as the Statistics page shows them. */
export function BrainShot() {
  // opened on where the time goes: a question the demo's own Log answers in full
  return (
    <StatisticsBoardPieces
      opened='q4'
      scroll={false}
      // the board on the right, filling most of the panel so little bare background shows; the answer low on the left
      at={{ board: 'md:right-0 md:top-8 md:w-[86%]', answer: 'md:left-[3%] md:top-[40%] md:w-[44%]' }}
    />
  )
}
