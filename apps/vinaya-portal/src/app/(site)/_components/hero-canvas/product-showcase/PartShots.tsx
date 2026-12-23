'use client'

import { ArrowRight, Check } from 'lucide-react'
import { ChromeFrame, CodeBlock, FadeSwap, ShowcasePiece, cn } from '@vinaya/ui'
import { useInView, useReducedMotion } from 'motion/react'
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { StatisticsBoardPieces } from '@/app/(site)/brain/statistics/_components/StatisticsShowcase'
import { EngineEditor } from './EngineEditor'
import { EngineGraph } from './EngineGraph'

/* The pictures of the four parts after the harness, each a piece behind and a piece in front on its section's panel:
   the Engine's flow and a run of it, the Log's events as they are written and one of them opened, the Log SDK's calls
   and what every record carries, the Brain's Statistics board with an answer opened. The Brain's is the app's own
   component; the others are drawn from the Log's event reference and the SDK's README. */

/** A window's title bar: what it is, and on its right what it says now; on a phone each stays whole on one line, the
 * right one dropping under the name when the two do not fit side by side. */
function Bar({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <div className='flex items-center gap-2.5 border-b border-border px-4 py-3 font-mono text-xs max-md:flex-wrap max-md:gap-y-1 max-md:*:whitespace-nowrap'>
      <span className='text-muted-foreground'>{name}</span>
      <span className='grow' />
      {children}
    </div>
  )
}

/** A file in a window, whole from the start: its name in the bar, every line of it under it, cut at the window's foot
 * (on a phone the window is as tall as the file, so it never holds the page's scroll). */
function FileWindow({ name, note, children }: { name: string; note?: string; children: string }) {
  return (
    <ChromeFrame variant='window' className='flex h-full flex-col'>
      <Bar name={name}>{note && <span className='text-muted-foreground'>{note}</span>}</Bar>
      <div className='min-h-0 flex-1 overflow-hidden'>
        {/* on a phone a size smaller, as the Log's event is, so most lines show whole across the window */}
        <CodeBlock className='m-0 rounded-none border-0 bg-transparent px-5 py-4 text-sm leading-5 max-md:text-xs'>
          {children.replace(/\n$/, '')}
        </CodeBlock>
      </div>
    </ChromeFrame>
  )
}

/** How long one record takes to be written, one after another, so each can be read as it comes in. */
const WRITE_MS = 900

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
    // on a phone the two stand one under the other: the flow's first lines, then the whole graph, running
    <>
      <ShowcasePiece stack height='h-72' at='md:left-0 md:top-14 md:w-[72%]'>
        <EngineEditor />
      </ShowcasePiece>
      <ShowcasePiece front stack height='h-auto' at='md:right-[5%] md:top-[44%] md:w-[46%]'>
        <EngineGraph />
      </ShowcasePiece>
    </>
  )
}

/* ---------- Log ---------- */

/** One task's run as the Log records it, played again for one task after another: each line a typed event, in the families and names of the event reference. */
const EVENTS = [
  { ts: '08:13:40', kind: 'dev_review_loop', event: 'loop_started', detail: 'task 2597' },
  { ts: '08:13:41', kind: 'dispatch', event: 'dispatched', detail: 'developer, round 1' },
  { ts: '08:14:14', kind: 'dispatch', event: 'outcome_received', detail: 'developer, round 1' },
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

/** The tasks whose runs the Log records, one after the other, and how far apart their runs start, in seconds. */
const LOG_TASKS = [2597, 2611, 2588, 2618] as const
const LOG_RUN_SECONDS = 190

/** The opened event's window on a phone: its bar and the longest event the Log opens (the verdicts, 21 lines), whole. */
const LOG_EVENT_HEIGHT = 'h-124'

/** How long the Log waits between one new event and the next, once on screen. */
const LOG_EVENT_MS = 2200

/** The event at `index` of the endless Log: which event of a run it is, its task and its time of day. */
function logEvent(index: number) {
  const run = Math.floor(index / EVENTS.length)
  const place = index % EVENTS.length
  const row = EVENTS[place] ?? EVENTS[0]
  const [hours = 0, minutes = 0, seconds = 0] = row.ts.split(':').map(Number)
  const at = hours * 3_600 + minutes * 60 + seconds + run * LOG_RUN_SECONDS
  const ts = [Math.floor(at / 3_600) % 24, Math.floor(at / 60) % 60, at % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
  const task = LOG_TASKS[run % LOG_TASKS.length] ?? LOG_TASKS[0]
  return { row, place, ts, task, detail: place === 0 ? `task ${task}` : row.detail }
}

/** The events the Log opens, by their place in a run: the first verdicts and every event after them. */
const LOG_OPENS_FROM = 9

/** The newest event up to `index` that the Log opens. */
function openedAt(index: number): number {
  const place = index % EVENTS.length
  return place >= LOG_OPENS_FROM ? index : index - place - 1
}

/**
 * One line of the Log as it is written, for the event at `index`: its header built by the harness, never by
 * the caller, then the subject and the fields the event's own line in the list names.
 */
function eventJson(index: number) {
  const { row, place, ts, task } = logEvent(index)
  const round = place < 10 ? 1 : 2
  // the fields after the subject, for the events the Log opens: the first verdicts and every event after them
  const fields: Record<string, string> = {
    'verdicts_read:1': `"round": 1,\n  "all_approve": false,\n  "blockers": 2`,
    'round_ended:1': `"round": 1,\n  "outcome": "changes_requested"`,
    'round_started:2': `"round": 2`,
    'verdicts_read:2': `"round": 2,\n  "all_approve": true,\n  "blockers": 0`,
    'journal_finalized:2': `"rounds": 2,\n  "result": "merged_ready"`
  }
  const role = row.event === 'verdicts_read' ? `\n    "role": "code-reviewer",` : ''
  return `{
  "kind": "${row.kind}",
  "event": "${row.event}",
  "meta": {
    "schema": 3,
    "ts": "2026-12-09T${ts}.${String(412 + (place - 8) * 9).padStart(3, '0')}Z",
    "seq": ${33 + place},
    "repo": "atta-labs/vinaya",
    "host": "loop",
    "machine": "sha256:9f2c…",
    "provenance": "env_correlated"
  },
  "subject": {
    "issue": ${task},${role}
    "round": ${round}
  },
  ${fields[`${row.event}:${round}`] ?? ''}
}`
}

/**
 * The Log on screen: the index of its newest event. It is full from the start, one whole run, the same on the server and
 * in the browser; then, while it is on screen, one more event is written at a time and the oldest leaves at the top. It
 * stands still for a visitor who asked for less motion.
 */
function useNewestEvent(place: RefObject<HTMLElement | null>) {
  const seen = useInView(place, { margin: '-15% 0px' })
  const reduced = useReducedMotion()
  const [newest, setNewest] = useState(EVENTS.length - 1)
  useEffect(() => {
    if (reduced || !seen) return
    const id = window.setInterval(() => setNewest((at) => at + 1), LOG_EVENT_MS)
    return () => window.clearInterval(id)
  }, [seen, reduced])
  return newest
}

/** The Log, as it is written: its last events behind, the newest of them opened in front as it is written. */
export function LogShot() {
  const place = useRef<HTMLOListElement>(null)
  const newest = useNewestEvent(place)
  const opened = openedAt(newest)
  return (
    // on a phone the two stand one under the other, each whole: one run's worth of events, then the newest opened, its
    // window as tall as the longest event so it never grows as they are written
    <>
      <ShowcasePiece stack height='h-auto' at='md:left-[10%] md:top-12 md:w-[58%]'>
        <ChromeFrame variant='window' className='flex h-full flex-col'>
          <Bar name='events.jsonl'>
            <span className='text-muted-foreground'>Example run</span>
          </Bar>
          <div className='min-h-0 flex-1 overflow-hidden'>
            <ol ref={place} className='flex flex-col font-mono text-xs'>
              {EVENTS.map((_, i) => newest - EVENTS.length + 1 + i).map((index) => {
                const { row, ts, detail } = logEvent(index)
                return (
                  // the four rows that tell the task's story to a teammate are lit, and say it in words where the event's
                  // family would stand: a check failed, the checks passed, reviewers asked for changes, ready to merge;
                  // on a phone a row takes two lines: the time and the event, with the story words beside it, over what
                  // the event says and its family
                  <li
                    key={index}
                    className={cn(
                      'grid grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-x-2.5 gap-y-0.5 border-b border-border/60 px-4 py-1.5 md:grid-cols-[4rem_9rem_10.5rem_minmax(0,1fr)] md:gap-3 md:py-2',
                      'story' in row && 'border-l-2 border-l-foreground bg-foreground/[0.06]',
                      index === newest && newest >= EVENTS.length && 'bg-accent/60'
                    )}
                  >
                    <span className='text-muted-foreground'>{ts}</span>
                    <span className={cn('truncate text-foreground', !('story' in row) && 'max-md:col-span-2')}>
                      {row.event}
                    </span>
                    <span
                      className={cn(
                        'truncate max-md:col-start-2 max-md:row-start-2',
                        'story' in row && 'max-md:col-span-2',
                        'tone' in row ? row.tone : 'text-muted-foreground'
                      )}
                    >
                      {detail}
                    </span>
                    {'story' in row ? (
                      <span className='truncate font-sans text-xs font-medium text-foreground max-md:col-start-3 max-md:row-start-1 max-md:text-right'>
                        {row.story}
                      </span>
                    ) : (
                      <span className='truncate text-muted-foreground/70 max-md:col-start-3 max-md:row-start-2 max-md:text-right'>
                        {row.kind}
                      </span>
                    )}
                  </li>
                )
              })}
            </ol>
          </div>
        </ChromeFrame>
      </ShowcasePiece>
      <ShowcasePiece front tall stack height={LOG_EVENT_HEIGHT} at='md:-right-[2%] md:-top-2 md:w-[38%]'>
        <ChromeFrame variant='window' className='flex h-full flex-col'>
          <Bar name='one event, as written'>
            <span className='text-muted-foreground'>secrets redacted</span>
          </Bar>
          {/* the newest event in the list, as the Log wrote it, swapped in place as each new one is written */}
          <div className='min-h-0 flex-1 overflow-hidden'>
            <FadeSwap swapKey={opened}>
              <CodeBlock className='m-0 rounded-none border-0 bg-transparent px-5 py-4 text-xs leading-5'>
                {eventJson(opened)}
              </CodeBlock>
            </FadeSwap>
          </div>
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
    // on a phone the two stand one under the other: the whole file, then what the run records
    <>
      <ShowcasePiece stack height='h-auto' at='md:left-[8%] md:top-6 md:w-[82%]'>
        <FileWindow name='deploy.ts' note='Node.js 22.13+'>
          {CALLS}
        </FileWindow>
      </ShowcasePiece>
      <ShowcasePiece front stack height='h-auto' at='md:right-0 md:top-[48%] md:w-[42%]'>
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
      // on a phone the answer stands under the board, so the board's own answers show rather than lie under it
      stack
      // the board on the right, filling most of the panel so little bare background shows; the answer low on the left,
      // over as little of the board's first column of answers as still reads as one laid on the other
      at={{ board: 'md:right-0 md:top-8 md:w-[78%]', answer: 'md:left-[1%] md:top-[44%] md:w-[44%]' }}
    />
  )
}
