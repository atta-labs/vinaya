import { ArrowDown, Database, FolderDown, Funnel, MessageCircleQuestion } from 'lucide-react'
import { cn } from '@vinaya/ui'
import { Fragment, type ReactNode } from 'react'
import s from './statistics.module.css'

/* The windows the Statistics page shows, all with the same sample data: the questions with their answers, the four
   steps from stored lines to answers, the cache that never counts twice, one answer's coverage, and a sync run.
   On a wide screen each is drawn at its own size and the tile cuts it; on a phone each is the tile's width at full
   size, its content reflowed to the narrow column and its longer lists shortened. */

/** How many questions a phone shows; the rest are on the wide screen only. */
const PHONE_ANSWERS = 5

/** A window: its border, its card fill and its shadow. */
const WIN = cn('overflow-hidden rounded-lg border border-border bg-card leading-[normal] text-card-foreground', s.win)

/** A window's top bar: a mono caption on the left, anything on the right. */
function Bar({ caption, phoneCaption, children }: { caption: string; phoneCaption?: string; children?: ReactNode }) {
  return (
    <div className='flex items-center gap-3 border-b border-border px-4 py-3.5 font-mono'>
      <span className='min-w-0 text-[11px] tracking-[0.16em] text-muted-foreground'>
        {phoneCaption ? (
          <>
            <span className='lg:hidden'>{phoneCaption}</span>
            <span className='hidden lg:inline'>{caption}</span>
          </>
        ) : (
          caption
        )}
      </span>
      <span className='grow' />
      {children}
    </div>
  )
}

/* ---------- 1 · The questions and their answers ---------- */

type Answer = { key: string; question: string; figure: string; reason?: string }

const ANSWERS: Answer[] = [
  { key: 'q1', question: 'Does a cheaper model finish?', figure: 'sonnet 41 of 48 · opus 37 of 39 merged' },
  { key: 'q2', question: 'Are reviewers strict?', figure: '19 of 52 sent back at least once' },
  { key: 'q3', question: 'What does a unit of work cost?', figure: '$3.80 median per unit' },
  { key: 'q4', question: 'Where does the time go?', figure: 'develop 61% · review 22% · check 9% · wait 8%' },
  { key: 'q5', question: 'Does the product catch anything?', figure: 'unknown', reason: 'no labels recorded' },
  { key: 'q6', question: 'Which check catches most?', figure: 'doc coverage · 41 of 130 stops' },
  { key: 'q7', question: 'Are checks deterministic?', figure: 'unknown', reason: 'always unknown, with its reason' },
  { key: 'q8', question: 'Which findings recur?', figure: 'missing test · in 14 units' },
  { key: 'q9', question: 'Is the instruction version the problem?', figure: '2.1 rounds before · 1.6 after' },
  {
    key: 'q10',
    question: 'What change size converges?',
    figure: 'at most 3: 92% · 4 to 10: 71% · 11 or more: unknown',
    reason: 'fewer than 5 samples'
  },
  {
    key: 'confidence',
    question: 'Does stated confidence predict the review outcome?',
    figure: 'number: null',
    reason: 'a comparison, not one figure'
  }
]

export function QuestionsShot() {
  return (
    <div className={cn(WIN, s.zoomWide, s.phoneCap)}>
      <Bar caption='STATISTICS · TEN QUESTIONS, PLUS A CONFIDENCE COMPARISON' phoneCaption='STATISTICS'>
        <span className='rounded-sm border border-border px-2 py-1 text-[11px] text-muted-foreground'>sample data</span>
      </Bar>
      <div role='table' aria-label='Questions and their answers'>
        {ANSWERS.map((answer, i) => {
          const unknown = answer.figure === 'unknown' || answer.figure.startsWith('number')
          return (
            <div
              key={answer.key}
              role='row'
              className={cn(
                'grid grid-cols-[28px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 border-b border-border px-4 py-3 last:border-b-0 lg:grid-cols-[92px_minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-4 lg:py-[11px]',
                answer.key === 'confidence' && 'bg-secondary/40',
                i >= PHONE_ANSWERS && 'max-lg:hidden'
              )}
            >
              <span role='cell' className='font-mono text-xs text-muted-foreground'>
                {answer.key}
              </span>
              <span role='cell' className='text-[15px] leading-snug text-foreground'>
                {answer.question}
              </span>
              <span
                role='cell'
                className='col-start-2 flex flex-wrap items-baseline gap-x-2 font-mono text-[13px] leading-normal lg:col-start-auto'
              >
                <span className={unknown ? s.warnInk : 'text-foreground'}>{answer.figure}</span>
                {answer.reason ? <span className='text-muted-foreground'>· {answer.reason}</span> : null}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* ---------- 2 · Source, normalise, cache, answer ---------- */

const STEPS: { icon: typeof FolderDown; name: string; detail: string; fact: string }[] = [
  {
    icon: FolderDown,
    name: 'Source',
    detail: 'logs.url or logs.folder · reading never changes it',
    fact: 'page 12 · 1000 lines'
  },
  {
    icon: Funnel,
    name: 'Normalise',
    detail: 'one row, or one quarantine record, per line',
    fact: '997 rows · 3 set aside'
  },
  {
    icon: Database,
    name: 'Cache',
    detail: '<runtimeDir>/logs-cache/cache.sqlite',
    fact: 'by event identity'
  },
  {
    icon: MessageCircleQuestion,
    name: 'Answer',
    detail: 'each question a pure function over the rows',
    fact: 'a figure, or unknown'
  }
]

export function PipelineShot() {
  return (
    <div className={cn('flex flex-col', s.zoomHalf)}>
      {STEPS.map((step, i) => (
        <Fragment key={step.name}>
          {i > 0 ? (
            <div aria-hidden className='flex h-[22px] items-center pl-[30px] text-muted-foreground'>
              <ArrowDown className='size-3.5' />
            </div>
          ) : null}
          <div
            className={cn(
              WIN,
              'grid grid-cols-[36px_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-4 py-3 lg:grid-cols-[36px_minmax(0,1fr)_auto]'
            )}
          >
            <span className='flex size-9 items-center justify-center rounded-md border border-border bg-background'>
              <step.icon aria-hidden className='size-4 text-ring' />
            </span>
            <span className='flex min-w-0 flex-col gap-0.5'>
              <span className='text-[15px] font-medium'>
                <span className='mr-2 font-mono text-xs text-muted-foreground'>{i + 1}</span>
                {step.name}
              </span>
              <span className='font-mono text-[11.5px] text-muted-foreground [overflow-wrap:anywhere] lg:truncate'>
                {step.detail}
              </span>
            </span>
            <span className='col-start-2 whitespace-nowrap font-mono text-xs text-foreground lg:col-start-auto'>
              {step.fact}
            </span>
          </div>
        </Fragment>
      ))}
    </div>
  )
}

/* ---------- 3 · Never counted twice ---------- */

const CASES: { when: string; effect: string; tone: string | undefined }[] = [
  { when: 'New identity', effect: 'Inserted', tone: 'text-success' },
  { when: 'Same identity, same content', effect: 'A duplicate · nothing added', tone: 'text-muted-foreground' },
  { when: 'Same identity, different content', effect: 'First row kept · edit recorded', tone: s.warnInk }
]

export function TwiceShot() {
  return (
    <div className={cn(WIN, s.zoomHalf, 'lg:mt-11')}>
      <Bar caption='STORING A ROW' />
      {CASES.map((c) => (
        <div
          key={c.when}
          className='grid grid-cols-1 gap-1 border-b border-border px-4 py-3 text-[15px] leading-[1.45] last:border-b-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-3 lg:py-3.5 lg:text-sm'
        >
          <span>{c.when}</span>
          <span className={cn('font-mono text-[12.5px]', c.tone)}>{c.effect}</span>
        </div>
      ))}
    </div>
  )
}

/* ---------- 4 · One answer's coverage ---------- */

const COVERAGE: { field: string; value: string; note: string }[] = [
  { field: 'rowsRead', value: '12,480', note: 'every row in the cache' },
  { field: 'lowTrustLeftOut', value: '212', note: 'written by an old CLI' },
  { field: 'unitUnknown', value: '37', note: 'no work reference' },
  { field: 'rowsUsed', value: '12,231', note: 'what the figure rests on' },
  { field: 'gaps', value: '1', note: 'a span the source cannot fill' },
  { field: 'quarantined', value: '3', note: 'lines set aside' },
  { field: 'unknowns', value: '2', note: 'each with its reason' }
]

export function CoverageShot() {
  return (
    <div className={cn(WIN, s.zoomHalf, s.phoneCap, 'lg:mt-[34px]')}>
      <Bar caption='q3 · WHAT DOES A UNIT OF WORK COST?' />
      <div className='flex items-baseline gap-3 border-b border-border px-4 py-4'>
        <span className='text-[28px] font-semibold leading-none'>$3.80</span>
        <span className='text-sm text-muted-foreground'>median per unit · sample</span>
      </div>
      <div className='hidden grid-cols-[auto_auto_minmax(0,1fr)] gap-x-4 gap-y-2 px-4 py-3.5 text-[13px] lg:grid'>
        {COVERAGE.map((row) => (
          <Fragment key={row.field}>
            <span className='font-mono text-muted-foreground'>{row.field}</span>
            <span className='text-right font-mono text-foreground'>{row.value}</span>
            <span className='truncate text-muted-foreground'>{row.note}</span>
          </Fragment>
        ))}
      </div>
      {/* On a phone: one row per field, its note under it. */}
      <div className='flex flex-col lg:hidden'>
        {COVERAGE.map((row) => (
          <div key={row.field} className='flex flex-col gap-0.5 border-b border-border px-4 py-2.5 last:border-b-0'>
            <span className='flex items-baseline justify-between gap-3 font-mono text-[13px]'>
              <span className='text-muted-foreground'>{row.field}</span>
              <span className='text-foreground'>{row.value}</span>
            </span>
            <span className='text-[13px] text-muted-foreground'>{row.note}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ---------- 5 · A sync run ---------- */

const SYNC: { text: string; tone?: string }[] = [
  { text: '$ vinaya-sync', tone: 'text-foreground' },
  { text: 'resuming from the stored cursor, 1000 lines back' },
  { text: '' },
  { text: 'pages         50 of at most 50 · 1000 lines each' },
  { text: 'rows stored   48,912' },
  { text: 'duplicates    1,000 · the look-back, read again' },
  { text: 'edits         0' },
  { text: 'deletions     0' },
  { text: 'gaps          0' },
  { text: 'quarantined   4' },
  { text: '' },
  { text: 'stopped at the page limit · more is available', tone: 'text-success' },
  { text: 'run it again to go on', tone: 'text-muted-foreground' }
]

/** The same run, its lines short enough for a phone's column. */
const SYNC_PHONE: { text: string; tone?: string }[] = [
  { text: '$ vinaya-sync', tone: 'text-foreground' },
  { text: 'resuming from the stored cursor' },
  { text: '' },
  { text: 'pages        50 of at most 50' },
  { text: 'rows stored  48,912' },
  { text: 'duplicates   1,000 · read again' },
  { text: 'gaps         0' },
  { text: 'quarantined  4' },
  { text: '' },
  { text: 'stopped at the page limit', tone: 'text-success' },
  { text: 'run it again to go on', tone: 'text-muted-foreground' }
]

function SyncLines({ lines, className }: { lines: { text: string; tone?: string }[]; className: string }) {
  return (
    <div className={cn('bg-background px-4 py-3 font-mono text-[13px] leading-[1.7]', className)}>
      {lines.map((line, i) => (
        <div key={i} className={cn('min-h-[1.7em] whitespace-pre', line.tone ?? 'text-muted-foreground')}>
          {line.text}
        </div>
      ))}
    </div>
  )
}

export function SyncShot() {
  return (
    <div className={cn(WIN, s.zoomTerminal)}>
      <Bar caption='TERMINAL · SAMPLE RUN'>
        <span className='hidden text-xs text-muted-foreground lg:inline'>writes only its own cache folder</span>
      </Bar>
      <SyncLines lines={SYNC} className='hidden lg:block' />
      <SyncLines lines={SYNC_PHONE} className='lg:hidden' />
    </div>
  )
}
