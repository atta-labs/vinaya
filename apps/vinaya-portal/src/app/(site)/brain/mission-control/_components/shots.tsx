import { ArrowUpRight, ChevronDown, Hand } from 'lucide-react'
import {
  ActivityGlyph,
  type ActivityGlyphState,
  ChromeFrame,
  PullRequestIcon,
  TaskStateIcon,
  type TaskStateIconName,
  cn
} from '@vinaya/ui'
import { Fragment, type ComponentProps } from 'react'
import s from './mission-control.module.css'

/* The six crops of Mission Control the page shows, each the real app's parts with the same sample data: the board,
   the needs-you card, the last-sign-of-life table, the round cards with their tokens, the terminal and the connection
   states. On a wide screen each is drawn at the app's own size and the tile around it scales and cuts it; on a phone
   each is the tile's width at full size, its content reflowed: the board as stacked cards, the terminal without its
   clock column, one round card instead of two. */

/** A window of the app: the library's panel frame with a border and rounded corners, standing on its own fill. */
export function Win({ className, ...props }: Omit<ComponentProps<typeof ChromeFrame>, 'variant'>) {
  return (
    <ChromeFrame
      variant='panel'
      className={cn(
        'block h-auto w-auto flex-row overflow-hidden rounded-lg border border-border leading-[normal] text-card-foreground',
        className
      )}
      {...props}
    />
  )
}

type Tone = 'muted' | 'warn' | 'bad' | 'ok' | 'ink'

const TONE: Record<Tone, string | undefined> = {
  muted: 'text-muted-foreground',
  warn: s.warnInk,
  bad: 'text-destructive',
  ok: 'text-success',
  ink: 'text-foreground'
}

/** A small round dot, in the colour of its text. */
function Dot({ className }: { className?: string }) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full bg-current', className)} />
}

/* ---------- 1 · The board ---------- */

type Round = readonly [ActivityGlyphState, ActivityGlyphState, ActivityGlyphState] | null

type TaskRow = {
  state: TaskStateIconName
  repo: string
  title: string
  num: string
  model: string
  machine: string
  rounds: readonly [Round, Round, Round]
  now: string
  nowTone?: Tone
  age: string
  ageTone?: Tone
}

const V = 'atta-labs/vinaya'
const O = 'atta-labs/onchain-rewind'

const ROWS: TaskRow[] = [
  {
    state: 'needs_you',
    repo: V,
    title: 'Retention policy',
    num: '#903',
    model: 'sonnet',
    machine: 'mac',
    rounds: [['done', 'changes_requested', 'done'], ['done', 'done', 'needs_you'], null],
    now: 'Security wants a ruling on a flagged finding',
    nowTone: 'warn',
    age: 'waiting 6m',
    ageTone: 'warn'
  },
  {
    state: 'presumed_dead',
    repo: V,
    title: 'Backpressure on the stream',
    num: '#901',
    model: 'opus',
    machine: 'vps',
    rounds: [['done', 'no_word', 'done'], null, null],
    now: 'Code review never came back',
    nowTone: 'bad',
    age: 'silent 14m',
    ageTone: 'bad'
  },
  {
    state: 'running',
    repo: V,
    title: 'Custom events for the review loop, with one typed payload per family',
    num: '#893',
    model: 'opus',
    machine: 'mac',
    rounds: [['done', 'changes_requested', 'done'], ['working', 'not_started', 'not_started'], null],
    now: 'Developer addressing 2 findings',
    age: '40s'
  },
  {
    state: 'running',
    repo: O,
    title: 'Streaming parser',
    num: '#903',
    model: 'sonnet',
    machine: 'vps',
    rounds: [['done', 'working', 'done'], null, null],
    now: 'Code review working · security passed',
    age: '12s'
  },
  {
    state: 'ready_to_merge',
    repo: V,
    title: 'Report export',
    num: '#907',
    model: 'opus',
    machine: 'vps',
    rounds: [['done', 'done', 'done'], null, null],
    now: 'Both approved · waiting for your merge',
    nowTone: 'ok',
    age: 'ready 2h'
  }
]

const ROW_FILL: Partial<Record<TaskStateIconName, string>> = {
  needs_you: 'bg-warning/6',
  presumed_dead: 'bg-destructive/5 opacity-[0.78]'
}

const COUNTS: { n: string; label: string; tone: Tone }[] = [
  { n: '4', label: 'RUNNING', tone: 'ink' },
  { n: '1', label: 'STOPPED ITSELF', tone: 'bad' },
  { n: '1', label: 'PRESUMED DEAD', tone: 'bad' },
  { n: '0', label: 'NEEDS A LOOK', tone: 'muted' },
  { n: '1', label: 'READY TO MERGE', tone: 'ok' }
]

const SEATS = [
  { mark: 'developer', seat: 'Developer' },
  { mark: 'reviewer', seat: 'Code review' },
  { mark: 'security-reviewer', seat: 'Security' }
] as const

/** One round's three seats: the developer, a short rule, then the two reviewers. */
function RoundGlyphs({ round }: { round: NonNullable<Round> }) {
  return SEATS.map((seat, i) => (
    <Fragment key={seat.mark}>
      <ActivityGlyph mark={seat.mark} seat={seat.seat} state={round[i] ?? 'not_started'} className={s.glyph28} />
      {i === 0 && <span aria-hidden className='h-px w-2 bg-input' />}
    </Fragment>
  ))
}

function RoundCell({ round }: { round: Round }) {
  if (!round) {
    return (
      <div role='cell' className='font-mono text-[13px] text-input'>
        ·
      </div>
    )
  }
  return (
    <div role='cell' className='flex items-center gap-1'>
      <RoundGlyphs round={round} />
    </div>
  )
}

/** A task's latest round, named. */
function LatestRound({ rounds }: { rounds: TaskRow['rounds'] }) {
  const at = rounds.findLastIndex((round) => round !== null)
  const round = rounds[at]
  if (!round) return null
  return (
    <span className='flex items-center gap-1'>
      <span className='mr-1.5 font-mono text-[11px] text-muted-foreground'>R{at + 1}</span>
      <RoundGlyphs round={round} />
    </span>
  )
}

/** The board on a phone: the header, the counts, then the first three tasks as stacked cards, each with its latest
 * round. */
function PhoneBoard() {
  return (
    <Win className={cn('lg:hidden')}>
      <div className='flex items-center justify-between gap-3 border-b border-border px-4 py-3 font-mono [background:var(--header-background)]'>
        <span className='whitespace-nowrap text-[13px] font-bold tracking-[0.14em]'>VINAYA BRAIN</span>
        <span className='flex items-center gap-2 whitespace-nowrap text-[13px]'>
          <Dot className='text-success' />
          live
        </span>
      </div>
      <div className='flex items-center gap-3 bg-warning px-4 py-3 font-mono text-[var(--warning-foreground)]'>
        <span className='text-[26px] font-bold leading-none'>2</span>
        <span className='text-[13px] font-bold tracking-[0.14em]'>NEED YOU</span>
      </div>
      <div className='flex flex-wrap gap-x-4 gap-y-1.5 border-b border-border px-4 py-3 font-mono'>
        {COUNTS.filter((count) => count.n !== '0').map((count) => (
          <span key={count.label} className='flex items-baseline gap-1.5'>
            <span className={cn('text-[15px] font-medium', TONE[count.tone])}>{count.n}</span>
            <span className='text-[11px] tracking-[0.1em] text-muted-foreground'>{count.label}</span>
          </span>
        ))}
      </div>
      <ul aria-label='Loops in flight' className='m-0 list-none p-0'>
        {ROWS.slice(0, 3).map((row) => (
          <li
            key={`${row.repo}${row.num}`}
            className={cn('flex gap-3 border-b border-border px-4 py-3.5 last:border-b-0', ROW_FILL[row.state])}
          >
            <span className='flex h-6 w-5 shrink-0 items-center justify-center'>
              <TaskStateIcon state={row.state} />
            </span>
            <div className='flex min-w-0 grow flex-col gap-1.5'>
              <span className='flex items-baseline justify-between gap-3'>
                <span className='truncate text-[15px] font-medium text-foreground'>{row.title}</span>
                <span className={cn('shrink-0 font-mono text-xs', TONE[row.ageTone ?? 'muted'])}>{row.age}</span>
              </span>
              <span className='truncate font-mono text-xs text-muted-foreground'>
                <span className='text-foreground'>{row.repo}</span> · {row.num}
              </span>
              <LatestRound rounds={row.rounds} />
              <span className={cn('font-mono text-[13px] leading-[1.4]', TONE[row.nowTone ?? 'muted'])}>{row.now}</span>
            </div>
          </li>
        ))}
      </ul>
    </Win>
  )
}

export function BoardShot() {
  return (
    <>
      <PhoneBoard />
      <WideBoard />
    </>
  )
}

/** The board on a wide screen: the app's own table, drawn smaller and cut at the right. */
function WideBoard() {
  return (
    <Win className={cn(s.zoomBoard, 'hidden lg:block')}>
      <div className='flex items-center gap-6 border-b border-border px-6 py-3.5 font-mono [background:var(--header-background)]'>
        <span className='text-[15px] font-bold tracking-[0.18em]'>VINAYA BRAIN</span>
        <span className='inline-flex items-center gap-2 rounded-md border border-input px-3 py-2 text-[13px]'>
          All repositories
          <ChevronDown aria-hidden className='size-[13px] text-muted-foreground' />
        </span>
        <span className='ml-4 flex gap-1 text-[13px]'>
          <span className='rounded-md border border-input bg-secondary px-3 py-2'>Mission Control</span>
          {['Statistics', 'Findings', 'Proposals'].map((tab) => (
            <span key={tab} className='px-3 py-2 text-muted-foreground'>
              {tab}
            </span>
          ))}
        </span>
        <span className='grow' />
        <span className='flex items-center gap-2 text-sm'>
          <Dot className='text-success' />
          live · 11:06:42 UTC
        </span>
      </div>
      <div className='flex items-stretch border-b border-border font-mono'>
        <div className='flex items-center gap-3 bg-warning px-6 py-4 text-[var(--warning-foreground)]'>
          <span className='text-[30px] font-bold leading-none'>2</span>
          <span className='text-[13px] font-bold tracking-[0.14em]'>NEED YOU</span>
        </div>
        {COUNTS.map((count) => (
          <div key={count.label} className='flex items-center gap-2.5 border-r border-border px-[22px] py-4'>
            <span className={cn('text-[22px] font-medium', TONE[count.tone])}>{count.n}</span>
            <span className='text-xs tracking-[0.12em] text-muted-foreground'>{count.label}</span>
          </div>
        ))}
      </div>
      <div role='table' aria-label='Loops in flight' className='overflow-hidden'>
        <div className={s.table}>
          <div
            role='row'
            className={cn(
              s.row,
              'border-b border-border py-3.5 font-mono text-[11px] tracking-[0.16em] text-muted-foreground'
            )}
          >
            <div role='columnheader' aria-label='State' />
            {['TASK', 'R1', 'R2', 'R3', 'PR', 'NOW'].map((head) => (
              <div key={head} role='columnheader'>
                {head}
              </div>
            ))}
            <div role='columnheader' className='text-right'>
              LAST SIGN
            </div>
          </div>
          {ROWS.map((row) => (
            <div
              key={`${row.repo}${row.num}`}
              role='row'
              className={cn(s.row, 'border-b border-border py-3.5', ROW_FILL[row.state])}
            >
              <div role='cell' className='flex h-7 items-center justify-center'>
                <TaskStateIcon state={row.state} />
              </div>
              <div role='cell' className='flex min-w-0 flex-col gap-1'>
                <span className='truncate text-[17px] font-medium text-foreground'>{row.title}</span>
                <span className='truncate font-mono text-xs text-muted-foreground'>
                  <span className='text-foreground'>{row.repo}</span> · {row.num} · {row.model} · {row.machine}
                </span>
              </div>
              {row.rounds.map((round, i) => (
                <RoundCell key={i} round={round} />
              ))}
              <div role='cell'>
                <PullRequestIcon state={row.state === 'ready_to_merge' ? 'approved' : null} className='size-7' />
              </div>
              <div role='cell' className={cn('font-mono text-[12.5px] leading-[1.4]', TONE[row.nowTone ?? 'muted'])}>
                {row.now}
              </div>
              <div role='cell' className={cn('text-right font-mono text-[13px]', TONE[row.ageTone ?? 'muted'])}>
                {row.age}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Win>
  )
}

/* ---------- 2 · The needs-you card ---------- */

export function NeedsYouShot() {
  return (
    <Win className={cn('bg-popover')}>
      <div className='flex flex-wrap items-start gap-3 border-b border-border px-4 pb-4 pt-[18px] lg:flex-nowrap lg:px-6 lg:pb-[18px] lg:pt-[22px]'>
        <div className='flex min-w-0 grow flex-col gap-1.5'>
          <div className='font-mono text-xs text-muted-foreground'>
            <span className='text-foreground'>atta-labs/vinaya</span> ·{' '}
            <span className='text-success'>
              #903 <ArrowUpRight aria-hidden className='inline size-3' />
            </span>{' '}
            · sonnet · mac
          </div>
          <div className='text-xl font-medium lg:text-2xl'>Retention policy</div>
        </div>
        <span className='inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-primary px-3.5 py-3 font-mono text-[13px] text-primary-foreground lg:self-center'>
          Open task page
          <ArrowUpRight aria-hidden className='size-3.5' />
        </span>
      </div>
      <div className='mx-4 mb-4 mt-4 flex flex-col gap-2.5 rounded-lg border border-warning/50 bg-warning/8 px-4 py-4 lg:mx-6 lg:mb-6 lg:mt-[18px] lg:px-[18px]'>
        <div className={cn('flex items-center gap-2 font-mono text-[11px] font-bold tracking-[0.16em]', s.warnInk)}>
          <Hand aria-hidden className='size-[11px]' />
          NEEDS YOU · WAITING 6M
        </div>
        <div className='text-[15px] leading-normal'>
          Security flagged a finding it cannot decide alone and asked for a ruling. The loop is paused until one is
          posted.
        </div>
        <div className='break-words rounded-sm border border-border bg-background px-3 py-2.5 font-mono text-[13px]'>
          vinaya pr rule 1912 <span className='whitespace-nowrap'>--file ruling.md</span>
        </div>
        <div className='text-[13px] leading-normal text-muted-foreground lg:text-[12.5px]'>
          Vinaya Brain only reads. Run it from a checkout of atta-labs/vinaya; the row moves on when the loop picks it
          up.
        </div>
      </div>
    </Win>
  )
}

/* ---------- 3 · Last sign of life ---------- */

const SIGNS: { span: string; words: string; tone: Tone; fill?: string }[] = [
  { span: '12s · 4m', words: 'Normal. A loop reports at least every five minutes.', tone: 'muted' },
  {
    span: '5m – 10m',
    words: 'Amber. A heartbeat was missed; the stall shows before anything is declared.',
    tone: 'warn',
    fill: 'bg-warning/6'
  },
  {
    span: 'silent 10m+',
    words: 'Presumed dead. Joins "waiting on you". Never drawn like a pause.',
    tone: 'bad',
    fill: 'bg-destructive/6'
  }
]

export function SilenceShot() {
  return (
    <Win>
      <div className='border-b border-border px-4 py-3.5 font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>
        LAST SIGN OF LIFE
      </div>
      {SIGNS.map((sign) => (
        <div
          key={sign.span}
          className={cn(
            'grid grid-cols-1 gap-1 border-b border-border px-4 py-3.5 text-[15px] leading-[1.45] last:border-b-0 lg:grid-cols-[104px_1fr] lg:gap-3 lg:text-sm',
            sign.fill
          )}
        >
          <span className={cn('font-mono', TONE[sign.tone])}>{sign.span}</span>
          <span>{sign.words}</span>
        </div>
      ))}
    </Win>
  )
}

/* ---------- 4 · Rounds and tokens ---------- */

type AgentTurn = {
  seat: (typeof SEATS)[number]
  state: ActivityGlyphState
  detail: string
  verdict: string
  tone: Tone
}

const ROUND_CARDS: { name: string; span: string; outcome: string; tone: Tone; border: string; turns: AgentTurn[] }[] = [
  {
    name: 'R1',
    span: '10:25 · 18m',
    outcome: 'changes requested',
    tone: 'bad',
    border: 'border-border',
    turns: [
      { seat: SEATS[0], state: 'done', detail: '10:25 → 10:34 · 9m', verdict: 'done', tone: 'ok' },
      {
        seat: SEATS[1],
        state: 'changes_requested',
        detail: '10:34 → 10:41 · 7m',
        verdict: '2 high · 1 low',
        tone: 'bad'
      },
      { seat: SEATS[2], state: 'done', detail: '10:34 → 10:43 · 9m', verdict: '0', tone: 'ok' }
    ]
  },
  {
    name: 'R2',
    span: '10:43 · 17m',
    outcome: 'paused for a ruling',
    tone: 'warn',
    border: 'border-warning/60',
    turns: [
      { seat: SEATS[0], state: 'done', detail: '10:43 → 10:49 · 6m · confidence 82', verdict: 'done', tone: 'ok' },
      { seat: SEATS[1], state: 'done', detail: '10:49 → 10:54 · 5m', verdict: '0', tone: 'ok' },
      { seat: SEATS[2], state: 'needs_you', detail: '10:49 → 11:00 · 11m', verdict: '1 flagged', tone: 'warn' }
    ]
  }
]

const TOKENS: { seat: string; r1: string; r2: string }[] = [
  { seat: 'Developer', r1: '640k', r2: '410k' },
  { seat: 'Code review', r1: '280k', r2: '190k' },
  { seat: 'Security', r1: '230k', r2: 'unknown' }
]

export function RoundsShot({ all }: { all?: boolean }) {
  return (
    <div className='flex flex-col gap-3'>
      {(all ? ROUND_CARDS : ROUND_CARDS.slice(-1)).map((round) => (
        <Win key={round.name} className={round.border}>
          <div className='flex flex-wrap items-baseline gap-x-2.5 gap-y-1 border-b border-border px-3.5 py-3 font-mono'>
            <span className='text-[15px] font-bold'>{round.name}</span>
            <span className='whitespace-nowrap text-xs text-muted-foreground'>{round.span}</span>
            <span className='grow' />
            <span className={cn('whitespace-nowrap text-xs', TONE[round.tone])}>{round.outcome}</span>
          </div>
          {round.turns.map((turn) => (
            <div
              key={turn.seat.mark}
              className='grid grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-border px-3.5 py-[9px] last:border-b-0'
            >
              <ActivityGlyph mark={turn.seat.mark} seat={turn.seat.seat} state={turn.state} className={s.glyph26} />
              <div className='flex min-w-0 flex-col gap-0.5'>
                <span className='text-sm'>{turn.seat.seat}</span>
                <span className='font-mono text-xs text-muted-foreground lg:text-[11.5px]'>{turn.detail}</span>
              </div>
              <span className={cn('font-mono text-xs', TONE[turn.tone])}>{turn.verdict}</span>
            </div>
          ))}
        </Win>
      ))}
    </div>
  )
}

/** Each role's tokens in each round, read from the Log; a figure the Log does not hold is written "unknown". */
export function TokensShot() {
  return (
    <Win className={cn('grid grid-cols-[1fr_auto_auto] gap-x-5 gap-y-3 px-5 py-4 text-base')}>
      <span className='whitespace-nowrap font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>TOKENS</span>
      <span className='text-right font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>R1</span>
      <span className='text-right font-mono text-[11px] tracking-[0.16em] text-muted-foreground'>R2</span>
      {TOKENS.map((row) => (
        <Fragment key={row.seat}>
          <span>{row.seat}</span>
          <span className='text-right font-mono'>{row.r1}</span>
          <span className={cn('text-right font-mono', row.r2 === 'unknown' && 'text-muted-foreground')}>{row.r2}</span>
        </Fragment>
      ))}
    </Win>
  )
}

/* ---------- 5 · The terminal ---------- */

const MARK = {
  w: { sign: '▸', tone: 'text-foreground' },
  d: { sign: '✓', tone: 'text-success' },
  r: { sign: '◆', tone: 'text-muted-foreground' }
} as const

const LINES: { t: string; m: keyof typeof MARK; seat: string; text: string }[] = [
  { t: '10:49:10 UTC', m: 'w', seat: 'Developer', text: 'Running tests bun test harness/kernel/log' },
  {
    t: '10:49:22 UTC',
    m: 'd',
    seat: 'Developer',
    text: 'Finished running tests bun test harness/kernel/log in 12.1s, no test failed'
  },
  { t: '10:49:23 UTC', m: 'w', seat: 'Developer', text: 'Type-checking bun run typecheck' },
  { t: '10:49:37 UTC', m: 'd', seat: 'Developer', text: 'Finished type-checking bun run typecheck in 14.0s' },
  { t: '10:49:38 UTC', m: 'w', seat: 'Developer', text: 'Reporting round 2 (confidence 82)' },
  { t: '10:49:40 UTC', m: 'd', seat: 'Developer', text: 'Finished its turn.' },
  { t: '10:49:41 UTC', m: 'r', seat: 'Loop', text: 'Round 2: local checks.' },
  { t: '10:49:41 UTC', m: 'd', seat: 'Loop', text: 'The local checks passed.' },
  { t: '10:49:42 UTC', m: 'r', seat: 'Loop', text: 'Round 2: review.' },
  { t: '10:49:43 UTC', m: 'w', seat: 'Code review', text: 'Running git diff main...HEAD' },
  { t: '10:49:43 UTC', m: 'w', seat: 'Security', text: 'Reading harness/kernel/log/retention.ts' },
  { t: '10:49:51 UTC', m: 'w', seat: 'Code review', text: 'Reading harness/kernel/log/retention.test.ts' }
]

export function TerminalShot() {
  return (
    <Win className={cn(s.zoomTerminal)}>
      <div className='flex flex-wrap items-center gap-2.5 border-b border-border px-3.5 py-3 font-mono'>
        <span className='text-xs tracking-[0.16em] text-muted-foreground'>TERMINAL · 437 LINES</span>
        <span className='grow' />
        <span
          role='status'
          className='inline-flex items-center gap-2 rounded-sm border border-success/40 bg-success/8 px-2.5 py-1.5 text-xs text-success'
        >
          <Dot className='size-[7px]' />
          Following live
        </span>
      </div>
      <div
        role='log'
        aria-label='atta-labs/vinaya task 903 terminal'
        className='bg-background py-2 font-mono text-[13px] lg:text-[12.5px]'
      >
        {LINES.map((line, i) => (
          <div
            key={i}
            className='grid grid-cols-[14px_minmax(0,1fr)] items-baseline gap-x-2.5 px-3.5 py-1 leading-[1.5] lg:grid-cols-[96px_14px_92px_24px_minmax(0,1fr)] lg:py-0.5 lg:leading-[1.6]'
          >
            <span className='hidden text-muted-foreground lg:inline'>{line.t}</span>
            <span className={cn('font-bold', MARK[line.m].tone)}>{MARK[line.m].sign}</span>
            <span
              className={cn(
                'max-lg:text-xs',
                line.seat === 'Loop' ? 'text-muted-foreground' : 'text-foreground max-lg:text-muted-foreground'
              )}
            >
              {line.seat}
            </span>
            <span className='hidden text-muted-foreground lg:inline'>R2</span>
            <span className={cn('max-lg:col-start-2 lg:truncate', line.m === 'd' ? 'text-success' : 'text-foreground')}>
              {line.text}
            </span>
          </div>
        ))}
      </div>
    </Win>
  )
}

/* ---------- 6 · Connection states ---------- */

const LINKS: { line: string; card: string; tone: Tone; solid: boolean }[] = [
  {
    line: 'catching up · last update 11:06:42 UTC',
    card: 'Catching up. Reading the Log; the list below is not complete yet.',
    tone: 'warn',
    solid: false
  },
  {
    line: 'reconnecting · last update 11:06:42 UTC',
    card: 'Disconnected. Reconnecting; the picture below is the last one received.',
    tone: 'warn',
    solid: false
  },
  {
    line: 'credential refused · last update 11:06:42 UTC',
    card: 'Credential refused. The Log refused the read credential.',
    tone: 'bad',
    solid: true
  }
]

export function ConnectionShot() {
  return (
    <Win className={cn('font-mono')}>
      <div className='flex flex-col gap-2 border-b border-border px-[18px] py-3.5'>
        <div className='flex items-center gap-3'>
          <span className='inline-flex items-center gap-2 rounded-sm border border-success/40 bg-success/10 px-2.5 py-[5px] text-[11px] font-bold tracking-[0.16em] text-success'>
            <Dot className='size-[7px]' />
            LIVE
          </span>
          <span className='font-sans text-sm text-muted-foreground lg:text-[13.5px]'>Following the Log.</span>
        </div>
        <div className='flex flex-wrap gap-x-7 gap-y-1.5 text-[13px] text-muted-foreground lg:text-[12.5px]'>
          <span>atta-labs/vinaya: live</span>
          <span>atta-labs/onchain-rewind: live</span>
        </div>
      </div>
      <div className='flex flex-col gap-3 px-[18px] py-3.5 text-[13px]'>
        {LINKS.slice(1, 2).map((link) => (
          <div key={link.line} className='flex flex-col gap-0.5'>
            <div className={cn('flex items-baseline gap-2 lg:items-center', TONE[link.tone])}>
              <span
                aria-hidden
                className={cn(
                  'size-2 shrink-0 rounded-full border border-current max-lg:translate-y-px',
                  link.solid && 'bg-current'
                )}
              />
              {link.line}
            </div>
            <div className='pl-4 font-sans text-sm leading-[1.4] text-muted-foreground lg:text-[12.5px]'>
              {link.card}
            </div>
          </div>
        ))}
      </div>
    </Win>
  )
}
