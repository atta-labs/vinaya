import type {
  MissionControlState,
  RepositoryState,
  RoundView,
  SeatStateName,
  TaskView,
  TerminalLineView
} from '@vinaya/mission-control'
import { ArrowUpRight, ChevronDown, Hand } from 'lucide-react'
import {
  ActivityGlyph,
  type ActivityGlyphState,
  Badge,
  Button,
  ChromeFrame,
  LiveList,
  TerminalView,
  Text,
  type TextProps,
  type TypeTone,
  cn
} from '@vinaya/ui'
import { Fragment } from 'react'
import s from './mission-control.module.css'
import { Waiting } from './Waiting'

/* The crops of Mission Control the pages show, all from the same sample data. The board and the terminal are the
   app's own parts, fed that data and drawn inert; the needs-you card, the last-sign-of-life legend, the round cards
   with their tokens and the connection states are drawn from the library's text, badge and window, because no part
   the library exports draws them alone. On a wide screen the board and the terminal are drawn at the app's own size
   and the tile around them scales and cuts them; on a phone each crop is the tile's width at full size, its content
   reflowed. */

/** A small round dot, in the colour of its text. */
function Dot({ className }: { className?: string }) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full bg-current', className)} />
}

/** A crop's small label: a window's or a column's name, in mono capitals, quiet. */
function Caps({ className, ...props }: Omit<TextProps, 'family' | 'size' | 'tracking' | 'caps'>) {
  return (
    <Text as='span' family='mono' size='2xs' tracking='widest' caps tone='muted' className={className} {...props} />
  )
}

/** A crop's figure or identifier: a time, a count, a repository, set in mono. */
function Mono(props: Omit<TextProps, 'family'>) {
  return <Text as='span' size='xs' family='mono' {...props} />
}

/* ---------- 1 · The board ---------- */

/** The page's clock for every crop: the board's ages count back from it. */
const NOW = Date.UTC(2026, 0, 1, 11, 6, 42)
const MINUTE = 60_000

const V = 'atta-labs/vinaya'
const O = 'atta-labs/onchain-rewind'

/** The seats of a round by their recorded names: the developer, then the two reviewers. */
const SEATS = [
  { mark: 'developer', name: 'developer', seat: 'Developer' },
  { mark: 'reviewer', name: 'code-reviewer', seat: 'Code review' },
  { mark: 'security-reviewer', name: 'security', seat: 'Security' }
] as const

type SeatStates = readonly [SeatStateName, SeatStateName, SeatStateName]

/** One round of a task, its three seats in the states given. */
function round(n: number, states: SeatStates): RoundView {
  return {
    n,
    startedAt: null,
    endedAt: null,
    wallMs: null,
    outcome: null,
    checksGreen: null,
    agents: {},
    seats: SEATS.map((seat, i) => ({ seat: seat.name, state: states[i] ?? 'not_started' })),
    confidence: null,
    reviewers: [],
    findings: null
  }
}

type SampleTask = Pick<TaskView, 'task' | 'title' | 'state' | 'nowLine' | 'model' | 'machine'> &
  Partial<Pick<TaskView, 'amber' | 'attentionSince' | 'readyAt' | 'prState' | 'prStateSince'>> & {
    lastSignAgoMs: number
    rounds: SeatStates[]
  }

/** A task of the sample day, with every field the board does not draw left empty. */
function sampleTask({ lastSignAgoMs, rounds, ...task }: SampleTask): TaskView {
  return {
    amber: false,
    reason: null,
    decision: null,
    pr: task.task,
    prState: null,
    prStateSince: null,
    lastSign: NOW - lastSignAgoMs,
    whoActs: '',
    command: null,
    reviewerRoles: ['code-reviewer', 'security'],
    attentionSince: null,
    story: [],
    tokens: {},
    ...task,
    rounds: rounds.map((states, i) => round(i + 1, states))
  }
}

/** A repository of the sample day, live and complete. */
function sampleRepository(id: string, tasks: TaskView[]): RepositoryState {
  return {
    id,
    remote: id,
    status: { live: true, connection: 'live', reason: null },
    coverage: { complete: true, limits: [] },
    tasks: Object.fromEntries(tasks.map((task) => [task.task, task]))
  }
}

/** The board's sample day, busy: a task waiting on a person, one gone silent, one stopped, five at work, and work ready
 * to merge or merged, in two repositories. */
const BOARD: MissionControlState = {
  phase: 'open',
  generation: 1,
  lastUpdateAt: NOW,
  attempts: 0,
  repositories: {
    [V]: sampleRepository(V, [
      sampleTask({
        task: 903,
        title: 'Retention policy',
        state: 'needs_you',
        model: 'sonnet',
        machine: 'mac',
        nowLine: 'Security wants a ruling on a flagged finding',
        amber: true,
        attentionSince: NOW - 6 * MINUTE,
        lastSignAgoMs: 6 * MINUTE,
        rounds: [
          ['done', 'changes_requested', 'done'],
          ['done', 'done', 'needs_you']
        ]
      }),
      sampleTask({
        task: 901,
        title: 'Backpressure on the stream',
        state: 'presumed_dead',
        model: 'opus',
        machine: 'vps',
        nowLine: 'Code review never came back',
        lastSignAgoMs: 14 * MINUTE,
        rounds: [['done', 'no_word', 'done']]
      }),
      sampleTask({
        task: 893,
        title: 'Custom events for the review loop, with one typed payload per family',
        state: 'running',
        model: 'opus',
        machine: 'mac',
        nowLine: 'Developer addressing 2 findings',
        lastSignAgoMs: 40_000,
        rounds: [
          ['done', 'changes_requested', 'done'],
          ['working', 'not_started', 'not_started']
        ]
      }),
      sampleTask({
        task: 907,
        title: 'Report export',
        state: 'ready_to_merge',
        model: 'opus',
        machine: 'vps',
        nowLine: 'Both approved · waiting for your merge',
        readyAt: NOW - 120 * MINUTE,
        prState: 'approved',
        lastSignAgoMs: 120 * MINUTE,
        rounds: [['done', 'done', 'done']]
      }),
      sampleTask({
        task: 889,
        title: 'Rate limits per API key',
        state: 'stopped_itself',
        model: 'codex',
        machine: 'mac',
        nowLine: 'Stopped: round limit, 3 of 3',
        prState: 'in_review',
        lastSignAgoMs: 9 * MINUTE,
        rounds: [
          ['done', 'changes_requested', 'done'],
          ['done', 'changes_requested', 'changes_requested'],
          ['done', 'changes_requested', 'done']
        ]
      }),
      sampleTask({
        task: 896,
        title: 'Audit log for role changes',
        state: 'running',
        model: 'opus',
        machine: 'mac',
        nowLine: 'Reviewers are reading round 3',
        prState: 'in_review',
        lastSignAgoMs: 6_000,
        rounds: [
          ['done', 'done', 'changes_requested'],
          ['done', 'changes_requested', 'done'],
          ['done', 'working', 'working']
        ]
      }),
      sampleTask({
        task: 911,
        title: 'Export runs as CSV',
        state: 'running',
        model: 'sonnet',
        machine: 'vps',
        nowLine: 'Developer is working on round 1',
        lastSignAgoMs: 21_000,
        rounds: [['working', 'not_started', 'not_started']]
      }),
      sampleTask({
        task: 897,
        title: 'Index the events table online',
        state: 'merged',
        model: 'codex',
        machine: 'vps',
        nowLine: 'Merged',
        prState: 'merged',
        prStateSince: NOW - 22 * MINUTE,
        lastSignAgoMs: 22 * MINUTE,
        rounds: [
          ['done', 'changes_requested', 'done'],
          ['done', 'done', 'done']
        ]
      })
    ]),
    [O]: sampleRepository(O, [
      sampleTask({
        task: 903,
        title: 'Streaming parser',
        state: 'running',
        model: 'sonnet',
        machine: 'vps',
        nowLine: 'Code review working · security passed',
        lastSignAgoMs: 12_000,
        rounds: [['done', 'working', 'done']]
      }),
      sampleTask({
        task: 899,
        title: 'Webhook retries with backoff',
        state: 'running',
        model: 'opus',
        machine: 'mac',
        nowLine: 'Round 2: the checks passed',
        prState: 'in_review',
        lastSignAgoMs: 33_000,
        rounds: [
          ['done', 'changes_requested', 'done'],
          ['done', 'not_started', 'not_started']
        ]
      }),
      sampleTask({
        task: 905,
        title: 'Cursor pagination on lists',
        state: 'ready_to_merge',
        model: 'sonnet',
        machine: 'vps',
        nowLine: 'Both approved · waiting for your merge',
        readyAt: NOW - 14 * MINUTE,
        prState: 'approved',
        lastSignAgoMs: 14 * MINUTE,
        rounds: [
          ['done', 'done', 'changes_requested'],
          ['done', 'done', 'done']
        ]
      })
    ])
  }
}

/** Studio's header over the board: the brand, the repository picker and the tabs, and the clock of the last update. */
function BoardHeader() {
  return (
    <ChromeFrame
      variant='bar'
      className='justify-between gap-3 px-4 py-3 [background:var(--header-background)] lg:justify-start lg:gap-6 lg:px-6 lg:py-3.5'
    >
      <Text as='span' family='mono' size='sm' weight='bold' tracking='widest' className='whitespace-nowrap'>
        VINAYA BRAIN
      </Text>
      <span className='hidden items-center gap-2 rounded-md border border-input px-3 py-2 lg:inline-flex'>
        <Mono size='sm'>All repositories</Mono>
        <ChevronDown aria-hidden className='size-3 text-muted-foreground' />
      </span>
      <span className='ml-4 hidden gap-1 lg:flex'>
        <span className='rounded-md border border-input bg-secondary px-3 py-2'>
          <Mono size='sm'>Mission Control</Mono>
        </span>
        {['Statistics', 'Findings', 'Proposals'].map((tab) => (
          <Mono key={tab} size='sm' tone='muted' className='px-3 py-2'>
            {tab}
          </Mono>
        ))}
      </span>
      <span className='hidden grow lg:block' />
      <span className='flex items-center gap-2 whitespace-nowrap'>
        <Dot className='text-success' />
        <Mono size='sm'>
          live<span className='hidden lg:inline'> · 11:06:42 UTC</span>
        </Mono>
      </span>
    </ChromeFrame>
  )
}

/** The board: Studio's header over the app's own board, fed the sample day. Drawn, never pressed: the board is inert,
 * so its counts, rows and feed button take no focus and no click. On a phone the board stacks its rows; on a wide
 * screen it is the app's own table, drawn smaller and cut at the right. */
export function BoardShot() {
  return (
    <ChromeFrame variant='window' className={s.zoomBoard}>
      <BoardHeader />
      <div inert>
        <LiveList state={BOARD} now={NOW} />
      </div>
    </ChromeFrame>
  )
}

/* ---------- 2 · The needs-you card ---------- */

export function NeedsYouShot() {
  return (
    <ChromeFrame variant='window' className='bg-popover'>
      <div className='flex flex-wrap items-start gap-3 border-b border-border px-4 pb-4 pt-4.5 lg:flex-nowrap lg:px-6 lg:pb-4.5 lg:pt-5.5'>
        <div className='flex min-w-0 grow flex-col gap-1.5'>
          <Mono as='div' tone='muted'>
            <span className='text-foreground'>atta-labs/vinaya</span> ·{' '}
            <span className='text-success'>
              #903 <ArrowUpRight aria-hidden className='inline size-3' />
            </span>{' '}
            · sonnet · mac
          </Mono>
          <Text as='div' size='xl' weight='medium'>
            Retention policy
          </Text>
        </div>
        <Button inert className='pointer-events-none lg:self-center'>
          Open task page
          <ArrowUpRight aria-hidden />
        </Button>
      </div>
      <div className='m-4 flex flex-col gap-2.5 rounded-lg border border-warning/50 bg-warning/8 p-4 lg:mx-6 lg:mb-6 lg:mt-4.5 lg:px-4.5'>
        <Text as='div' variant='eyebrow' size='2xs' tone='warning' className='flex items-center gap-2'>
          <Hand aria-hidden className='size-3' />
          NEEDS YOU · WAITING <Waiting from={372} />
        </Text>
        <Text as='div' size='md' leading='normal'>
          Security flagged a finding it cannot decide alone and asked for a ruling. The loop is paused until one is
          posted.
        </Text>
        <div className='break-words rounded-sm border border-border bg-background px-3 py-2.5'>
          <Mono size='sm'>
            vinaya pr rule 1912 <span className='whitespace-nowrap'>--file ruling.md</span>
          </Mono>
        </div>
        <Text as='div' size='sm' leading='normal' tone='muted'>
          Vinaya Brain only reads. Run it from a checkout of atta-labs/vinaya; the row moves on when the loop picks it
          up.
        </Text>
      </div>
    </ChromeFrame>
  )
}

/* ---------- 3 · Last sign of life ---------- */

const SIGNS: { span: string; words: string; tone: TypeTone; fill?: string }[] = [
  { span: '12s · 4m', words: 'Normal. A loop reports at least every five minutes.', tone: 'muted' },
  {
    span: '5m – 10m',
    words: 'Amber. A heartbeat was missed; the stall shows before anything is declared.',
    tone: 'warning',
    fill: 'bg-warning/6'
  },
  {
    span: 'silent 10m+',
    words: 'Presumed dead. Joins "waiting on you". Never drawn like a pause.',
    tone: 'destructive',
    fill: 'bg-destructive/6'
  }
]

export function SilenceShot() {
  return (
    <ChromeFrame variant='window'>
      <div className='border-b border-border px-4 py-3.5'>
        <Caps>Last sign of life</Caps>
      </div>
      {SIGNS.map((sign) => (
        <div
          key={sign.span}
          className={cn(
            'grid grid-cols-1 gap-1 border-b border-border px-4 py-3.5 last:border-b-0 lg:grid-cols-[104px_1fr] lg:gap-3',
            sign.fill
          )}
        >
          <Mono size='sm' leading='snug' tone={sign.tone}>
            {sign.span}
          </Mono>
          <Text as='span' size='sm' leading='snug'>
            {sign.words}
          </Text>
        </div>
      ))}
    </ChromeFrame>
  )
}

/* ---------- 4 · Rounds and tokens ---------- */

type AgentTurn = {
  seat: (typeof SEATS)[number]
  state: ActivityGlyphState
  detail: string
  verdict: string
  tone: TypeTone
}

const ROUND_CARDS: { name: string; span: string; outcome: string; tone: TypeTone; turns: AgentTurn[] }[] = [
  {
    name: 'R1',
    span: '10:25 · 18m',
    outcome: 'changes requested',
    tone: 'destructive',
    turns: [
      { seat: SEATS[0], state: 'done', detail: '10:25 → 10:34 · 9m', verdict: 'done', tone: 'success' },
      {
        seat: SEATS[1],
        state: 'changes_requested',
        detail: '10:34 → 10:41 · 7m',
        verdict: '2 high · 1 low',
        tone: 'destructive'
      },
      { seat: SEATS[2], state: 'done', detail: '10:34 → 10:43 · 9m', verdict: '0', tone: 'success' }
    ]
  },
  {
    name: 'R2',
    span: '10:43 · 17m',
    outcome: 'paused for a ruling',
    tone: 'warning',
    turns: [
      {
        seat: SEATS[0],
        state: 'done',
        detail: '10:43 → 10:49 · 6m · confidence 82',
        verdict: 'done',
        tone: 'success'
      },
      { seat: SEATS[1], state: 'done', detail: '10:49 → 10:54 · 5m', verdict: '0', tone: 'success' },
      { seat: SEATS[2], state: 'needs_you', detail: '10:49 → 11:00 · 11m', verdict: '1 flagged', tone: 'warning' }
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
      {(all ? ROUND_CARDS : ROUND_CARDS.slice(-1)).map((card) => (
        <ChromeFrame
          variant='window'
          key={card.name}
          className={card.tone === 'warning' ? 'border-warning/60' : undefined}
        >
          <div className='flex flex-wrap items-baseline gap-x-2.5 gap-y-1 border-b border-border px-3.5 py-3'>
            <Mono size='md' weight='bold'>
              {card.name}
            </Mono>
            <Mono tone='muted' className='whitespace-nowrap'>
              {card.span}
            </Mono>
            <span className='grow' />
            <Mono tone={card.tone} className='whitespace-nowrap'>
              {card.outcome}
            </Mono>
          </div>
          {card.turns.map((turn) => (
            <div
              key={turn.seat.mark}
              className='grid grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-border px-3.5 py-2 last:border-b-0'
            >
              <ActivityGlyph mark={turn.seat.mark} seat={turn.seat.seat} state={turn.state} className={s.glyph26} />
              <div className='flex min-w-0 flex-col gap-0.5'>
                <Text as='span' size='sm'>
                  {turn.seat.seat}
                </Text>
                <Mono tone='muted'>{turn.detail}</Mono>
              </div>
              <Mono tone={turn.tone}>{turn.verdict}</Mono>
            </div>
          ))}
        </ChromeFrame>
      ))}
    </div>
  )
}

/** Each role's tokens in each round, read from the Log; a figure the Log does not hold is written "unknown". */
export function TokensShot() {
  return (
    <ChromeFrame variant='window' className='grid grid-cols-[1fr_auto_auto] gap-x-5 gap-y-3 px-5 py-4'>
      <Caps className='whitespace-nowrap'>Tokens</Caps>
      <Caps className='text-right'>R1</Caps>
      <Caps className='text-right'>R2</Caps>
      {TOKENS.map((row) => (
        <Fragment key={row.seat}>
          <Text as='span'>{row.seat}</Text>
          <Mono size='md' className='text-right'>
            {row.r1}
          </Mono>
          <Mono size='md' tone={row.r2 === 'unknown' ? 'muted' : undefined} className='text-right'>
            {row.r2}
          </Mono>
        </Fragment>
      ))}
    </ChromeFrame>
  )
}

/* ---------- 5 · The terminal ---------- */

const MARKS = { w: 'working', d: 'done', r: 'round' } as const

/** Round 2 of the waiting task, as `vinaya task status --follow` words it: newest last. */
const LINES: { t: string; m: keyof typeof MARKS; seat: string; text: string }[] = [
  { t: '10:49:10', m: 'w', seat: 'Developer', text: 'Running tests bun test harness/kernel/log' },
  {
    t: '10:49:22',
    m: 'd',
    seat: 'Developer',
    text: 'Finished running tests bun test harness/kernel/log in 12.1s, no test failed'
  },
  { t: '10:49:23', m: 'w', seat: 'Developer', text: 'Type-checking bun run typecheck' },
  { t: '10:49:37', m: 'd', seat: 'Developer', text: 'Finished type-checking bun run typecheck in 14.0s' },
  { t: '10:49:38', m: 'w', seat: 'Developer', text: 'Reporting round 2 (confidence 82)' },
  { t: '10:49:40', m: 'd', seat: 'Developer', text: 'Finished its turn.' },
  { t: '10:49:41', m: 'r', seat: 'Loop', text: 'Round 2: local checks.' },
  { t: '10:49:41', m: 'd', seat: 'Loop', text: 'The local checks passed.' },
  { t: '10:49:42', m: 'r', seat: 'Loop', text: 'Round 2: review.' },
  { t: '10:49:43', m: 'w', seat: 'Code review', text: 'Running git diff main...HEAD' },
  { t: '10:49:43', m: 'w', seat: 'Security', text: 'Reading harness/kernel/log/retention.ts' },
  { t: '10:49:51', m: 'w', seat: 'Code review', text: 'Reading harness/kernel/log/retention.test.ts' }
]

/** The sample lines as the terminal's own lines, timed on the sample day. */
const TERMINAL_LINES: TerminalLineView[] = LINES.map((line, n) => ({
  n,
  at: Date.parse(`2026-01-01T${line.t}Z`),
  mark: MARKS[line.m],
  seat: line.seat,
  round: 2,
  words: line.text,
  detail: null
}))

/** The task's terminal: the app's own terminal view, fed the sample lines and drawn inert. */
export function TerminalShot() {
  return (
    <ChromeFrame variant='window' className={cn(s.zoomTerminal, 'p-3.5')}>
      <div inert>
        <TerminalView repository={V} task={903} lines={TERMINAL_LINES} leftOut={0} reading='open' embedded picture />
      </div>
    </ChromeFrame>
  )
}

/* ---------- 6 · Connection states ---------- */

const LINKS: { line: string; card: string; tone: TypeTone; solid: boolean }[] = [
  {
    line: 'catching up · last update 11:06:42 UTC',
    card: 'Catching up. Reading the Log; the list below is not complete yet.',
    tone: 'warning',
    solid: false
  },
  {
    line: 'reconnecting · last update 11:06:42 UTC',
    card: 'Disconnected. Reconnecting; the picture below is the last one received.',
    tone: 'warning',
    solid: false
  },
  {
    line: 'credential refused · last update 11:06:42 UTC',
    card: 'Credential refused. The Log refused the read credential.',
    tone: 'destructive',
    solid: true
  }
]

export function ConnectionShot() {
  return (
    <ChromeFrame variant='window'>
      <div className='flex flex-col gap-2 border-b border-border px-4.5 py-3.5'>
        <div className='flex items-center gap-3'>
          <Badge variant='status' size='sm' tone='success'>
            LIVE
          </Badge>
          <Text as='span' size='sm' tone='muted'>
            Following the Log.
          </Text>
        </div>
        <Mono as='div' size='sm' tone='muted' className='flex flex-wrap gap-x-7 gap-y-1.5'>
          <span>atta-labs/vinaya: live</span>
          <span>atta-labs/onchain-rewind: live</span>
        </Mono>
      </div>
      <div className='flex flex-col gap-3 px-4.5 py-3.5'>
        {LINKS.slice(1, 2).map((link) => (
          <div key={link.line} className='flex flex-col gap-0.5'>
            <Mono as='div' size='sm' tone={link.tone} className='flex items-baseline gap-2 lg:items-center'>
              <span
                aria-hidden
                className={cn(
                  'size-2 shrink-0 rounded-full border border-current max-lg:translate-y-px',
                  link.solid && 'bg-current'
                )}
              />
              {link.line}
            </Mono>
            <Text as='div' size='sm' leading='snug' tone='muted' className='pl-4'>
              {link.card}
            </Text>
          </div>
        ))}
      </div>
    </ChromeFrame>
  )
}
