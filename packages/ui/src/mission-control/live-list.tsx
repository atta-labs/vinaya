'use client'

import { atNewest, type LogLineItem, LogLines } from './log-lines'
import {
  ActivityGlyph,
  type ActivityGlyphMark,
  Button,
  Sheet,
  SheetContent,
  SheetTitle,
  Stat,
  STATUS_INK,
  STATUS_TABLE,
  StatePanel,
  type StatePanelState,
  StatusMark,
  statusOf,
  Text,
  Toggle,
  toneClasses
} from '../components'
import { type AgeDetail, ageText, clockText, timeZoneOf, updateTimeText, waitText } from '../lib/format'
import { KeepPlace } from '../lib/keep-place'
import { cn } from '../lib/utils'
import { ChevronLeft, ChevronRight, SquareTerminal, X } from 'lucide-react'
import {
  createContext,
  memo,
  type ReactNode,
  type UIEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { MissionControlLinks, MissionControlState, RepositoryState } from '@vinaya/mission-control'
import {
  type RoundView,
  STORY_PER_TASK_MAX,
  type StoryEntryView,
  TASK_STATE_NAMES,
  type TaskStateName,
  type TaskView
} from '@vinaya/mission-control'
import { useMotion } from './motion'
import { type FeedMarkName, feedMarkOf, StoryMark, TaskDrawer } from './task-drawer'
import { type Reconnect, useReconnect } from './use-reconnect'

/**
 * Mission Control's minimal live task list. It shows what the server projected and never works a task's state out
 * itself: the state label, the amber flag and the line of what is happening all arrive on the task. The page only
 * orders rows by the state's rank, shows ages against its own clock, and says honestly how much it knows.
 */

type BoardStatusKind =
  | 'connecting'
  | 'catching-up'
  | 'live'
  | 'disconnected'
  | 'source-limited'
  | 'credential-failure'
  | 'empty'

export type BoardStatus = { kind: BoardStatusKind; label: string; detail: string }

/** A merged or closed task stays this long after the loop's record of the end, then leaves the board. */
const CHANGE_STAYS_MS = 60 * 60_000

/** The seat's agent icon by its recorded name. A seat with no icon of its own is the plain mark, never an invented icon. */
export function seatMark(seat: string): ActivityGlyphMark {
  switch (seat.toLowerCase()) {
    case 'developer':
      return 'developer'
    case 'code-reviewer':
    case 'code-review':
      return 'reviewer'
    case 'security':
    case 'security-reviewer':
      return 'security-reviewer'
    default:
      return 'dot'
  }
}

const TASK_WORD = 'Task'

/** A planned task's title: its group and number, and maybe a change type, before the sentence a person reads. */
const TITLE_PREFIX = /^\[[^\]]+\]\s+\d+\s+[—–-]\s+(?=\S)/
const CHANGE_TYPE = /^[A-Za-z]+(?:\([^)]*\))?!?:\s+(?=\S)/

/** The recorded title without the code name in front of it, so the sentence comes first; else the word "Task". */
export function taskSentence(title: string | null): string {
  return title === null ? TASK_WORD : title.replace(TITLE_PREFIX, '').replace(CHANGE_TYPE, '')
}

/** Whether a merged or closed row has outlived its hour, against the page's clock. Only the change's own time counts. */
function hasLeft(task: TaskView, now: number): boolean {
  return (
    (task.prState === 'merged' || task.prState === 'closed') &&
    task.prStateSince !== null &&
    now - task.prStateSince >= CHANGE_STAYS_MS
  )
}

/** The upstream says its credential was refused or missing. The protocol carries the source's own words, not a code. */
const CREDENTIAL_WORDS = /credential|unauthori[sz]ed|forbidden|\b40[13]\b/i

type RepositoryStanding = BoardStatusKind

export function repositoryName(repo: RepositoryState): string {
  return repo.remote ?? repo.id
}

function standingOf(repo: RepositoryState): RepositoryStanding {
  const { status } = repo
  switch (status.connection) {
    case 'unavailable':
      return CREDENTIAL_WORDS.test(status.reason ?? '') ? 'credential-failure' : 'disconnected'
    case 'reconnecting':
    case 'stopped':
      return 'disconnected'
    case 'opening':
    case 'catching-up':
      return 'catching-up'
    case 'live':
      if (!repo.coverage.complete || !status.live) return 'source-limited'
      return Object.keys(repo.tasks).length === 0 ? 'empty' : 'live'
  }
}

/** Worst first: what the reader most needs to know wins the page's one headline. */
const PRECEDENCE: BoardStatusKind[] = [
  'credential-failure',
  'disconnected',
  'catching-up',
  'source-limited',
  'empty',
  'live'
]

function describe(kind: BoardStatusKind, repos: RepositoryState[]): BoardStatus {
  const reasons = repos
    .filter((r) => standingOf(r) === kind)
    .map((r) => r.status.reason ?? r.coverage.limits[0]?.detail ?? null)
    .filter((r): r is string => r !== null)
  const why = reasons[0] ? ` ${reasons[0]}` : ''
  switch (kind) {
    case 'connecting':
      return { kind, label: 'Connecting', detail: 'Opening the connection to Studio.' }
    case 'catching-up':
      return { kind, label: 'Catching up', detail: 'Reading the Log; the list below is not complete yet.' }
    case 'live':
      return { kind, label: 'Live', detail: 'Following the Log.' }
    case 'disconnected':
      // With no task held there is no picture to call old: the reason stands alone.
      return {
        kind,
        label: 'Disconnected',
        detail:
          reasons[0] && repos.every((r) => Object.keys(r.tasks).length === 0)
            ? reasons[0]
            : `The picture below may be out of date.${why}`
      }
    case 'source-limited': {
      const limits = [...new Set(repos.flatMap((r) => r.coverage.limits.map((l) => l.detail)))]
      return {
        kind,
        label: 'Partly read',
        detail: limits.length > 0 ? limits.join(' ') : 'The Log was not read to its newest record.'
      }
    }
    case 'credential-failure':
      return { kind, label: 'Credential refused', detail: `The Log refused the read credential.${why}` }
    case 'empty':
      return {
        kind,
        label: 'Live, no task on the board',
        detail: 'The Log was read in full, and no task is on the board.'
      }
  }
}

/** Standings in which the whole Log was read, so a count of zero is a figure. */
const QUIET_STATUSES: readonly BoardStatusKind[] = ['live', 'empty']

/** What the page knows about the whole connection, from the browser's link and each repository's own status. */
export function boardStatus(state: MissionControlState): BoardStatus {
  const repos = Object.values(state.repositories)
  if (state.phase === 'disposed' || state.phase === 'reconnecting' || state.phase === 'failed') {
    const detail =
      state.phase === 'failed'
        ? 'Studio stopped reconnecting; the picture below is the last one received.'
        : 'Reconnecting to Studio; the picture below is the last one received.'
    return { kind: 'disconnected', label: 'Disconnected', detail }
  }
  if (state.phase === 'connecting') return describe('connecting', repos)
  // An open socket proves the browser reached Studio, never that the Log is live.
  if (repos.length === 0)
    return { kind: 'catching-up', label: 'Catching up', detail: 'Studio has not reported a repository yet.' }
  const standings = repos.map(standingOf)
  const worst = PRECEDENCE.find((kind) => standings.includes(kind)) ?? 'live'
  return describe(worst, repos)
}

/** `<word> <age>` for a state that counts from a known time; an unknown time reads `<word> unknown`, never zero. */
function sinceText(now: number, word: string, since: number | null | undefined, detail?: AgeDetail): string {
  return `${word} ${waitText(now, since ?? null, detail)}`
}

/** What the last-sign cell says, by the task's state, from the times the task view carries. */
export function lastSignText(now: number, task: TaskView, detail?: AgeDetail): string {
  switch (task.state) {
    case 'needs_you':
      return sinceText(now, 'waiting', task.attentionSince, detail)
    case 'presumed_dead':
      return sinceText(now, 'silent', task.lastSign, detail)
    case 'ready_to_merge':
      return sinceText(now, 'ready', task.readyAt, detail)
    case 'merged':
      return sinceText(now, 'merged', task.prStateSince, detail)
    case 'closed':
      return sinceText(now, 'closed', task.prStateSince, detail)
    case 'running':
    case 'stopped_itself':
    case 'needs_a_look':
      return ageText(now, task.lastSign, detail)
  }
}

type Row = { repository: RepositoryState; task: TaskView }

/** The state with only the chosen repository's tasks; `null` keeps every repository. The page's one filter. */
export function filterByRepository(state: MissionControlState, chosen: string | null): MissionControlState {
  if (chosen === null) return state
  return {
    ...state,
    repositories: Object.fromEntries(
      Object.entries(state.repositories).filter(([, repository]) => repositoryName(repository) === chosen)
    )
  }
}

/** The state with only the tasks in one state; `null` keeps every task. The board's pressed count, passed to the feed. */
function filterByTaskState(state: MissionControlState, chosen: TaskStateName | null): MissionControlState {
  if (chosen === null) return state
  return {
    ...state,
    repositories: Object.fromEntries(
      Object.entries(state.repositories).map(([id, repository]) => [
        id,
        {
          ...repository,
          tasks: Object.fromEntries(Object.entries(repository.tasks).filter(([, task]) => task.state === chosen))
        }
      ])
    )
  }
}

function RecordedTask({
  task,
  repository,
  selected,
  onOpen
}: {
  task: TaskView
  /** The repository's name. */
  repository: string
  selected: boolean
  onOpen: (button: HTMLButtonElement) => void
}) {
  const title = taskSentence(task.title)
  const { group, milestone } = task
  const sources = task.sources ?? []
  const label = `${repository} · #${task.task} · ${task.model ?? 'model unknown'} · ${task.machine ?? 'machine unknown'}`
  const startDetails = [group, milestone].filter((part): part is string => Boolean(part))

  return (
    <>
      <Button
        variant='link'
        size='block'
        title={task.title ?? title}
        data-cell='title'
        aria-haspopup='dialog'
        aria-expanded={selected}
        className='min-w-0'
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <Text as='span' size='lg' weight='medium' tone='foreground' className='truncate'>
          {title}
        </Text>
      </Button>
      <span className='truncate font-mono text-xs text-muted-foreground' title={label} data-cell='label'>
        <span className='text-foreground'>{repository}</span> · #{task.task} · {task.model ?? 'model unknown'} ·{' '}
        {task.machine ?? 'machine unknown'}
      </span>
      {startDetails.length > 0 || sources.length > 0 ? (
        <span className='truncate font-mono text-xs text-muted-foreground' data-cell='start'>
          {startDetails.join(' · ')}
          {startDetails.length > 0 && sources.length > 0 ? ' · ' : ''}
          {sources.length > 0 ? (
            <span className='underline decoration-dotted' title={sources.join('\n')} data-cell='sources'>
              Sources ({sources.length})
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  )
}

/** The server's order: by state rank, then by task number; repositories keep their launch order within that. */
function orderedRows(state: MissionControlState, now: number): Row[] {
  const rows: Row[] = []
  for (const repository of Object.values(state.repositories)) {
    for (const task of Object.values(repository.tasks)) {
      if (!hasLeft(task, now)) rows.push({ repository, task })
    }
  }
  const rank = (name: TaskStateName) => TASK_STATE_NAMES.indexOf(name)
  return rows.sort(
    (a, b) =>
      rank(a.task.state) - rank(b.task.state) ||
      a.repository.id.localeCompare(b.repository.id, undefined, { numeric: true }) ||
      a.task.task - b.task.task
  )
}

/** The state a place with nothing to show is in, by the standing of the connection that would fill it. */
const PANEL_STATES: Record<BoardStatusKind, StatePanelState> = {
  connecting: 'loading',
  'catching-up': 'loading',
  live: 'empty',
  empty: 'empty',
  disconnected: 'disconnected',
  'credential-failure': 'failed',
  'source-limited': 'partial'
}

/**
 * Why no row shows. `aged` says tasks were received and every one has left: that is not a Log with none. The server
 * drops an aged task from what it sends too, so an empty picture says only that no task is on the board.
 */
function emptyWords(status: BoardStatus, aged: boolean): { title: string; text?: string } {
  if (aged)
    return {
      title: 'Every task received has left the board.',
      text: 'A merged or closed task leaves one hour after it ends. The next task appears as soon as its run records its first event.'
    }
  switch (status.kind) {
    case 'connecting':
      return { title: 'Connecting; no tasks received yet.' }
    case 'catching-up':
      return { title: 'Catching up; no tasks received yet.' }
    case 'disconnected':
      return { title: 'Disconnected; no tasks received.' }
    case 'credential-failure':
      return { title: 'The Log refused the read credential; no tasks received.' }
    case 'source-limited':
      return {
        title: 'No recent task on the board.',
        text: 'A task appears here as soon as its run records its next event.'
      }
    case 'live':
    case 'empty':
      return {
        title: 'No task is on the board.',
        text: 'A task appears here as soon as its run records its first event, and leaves one hour after it is merged or closed.'
      }
  }
}

/** Why the feed shows no line: nothing recorded, or nothing received because the Log is not being read. */
function emptyFeedText(status: BoardStatus): string {
  switch (status.kind) {
    case 'live':
    case 'empty':
      return 'No story lines yet.'
    case 'connecting':
      return 'Connecting; no lines received yet.'
    case 'catching-up':
      return 'Catching up; no lines received yet.'
    case 'disconnected':
      return 'Disconnected; no lines received.'
    case 'credential-failure':
      return 'The Log refused the read credential; no lines received.'
    case 'source-limited':
      return 'No recent story lines.'
  }
}

/**
 * The connection's standing over a picture, when there is something to say; nothing while it is live. A reading that
 * begins at the newest records is how the board always works, so it is no notice either.
 */
export function ConnectionNotice({
  status,
  detail,
  reconnect,
  className
}: {
  status: BoardStatus
  detail?: ReactNode
  /** The way to connect again (`useReconnect`), held by the page around the notice, which outlives it. */
  reconnect: Reconnect
  className?: string
}) {
  if (LIVE_KINDS.has(status.kind)) return null
  return (
    <section aria-label='Connection' className={className} data-board-part='status'>
      <StatePanel
        size='line'
        state={PANEL_STATES[status.kind]}
        title={status.label}
        detail={detail}
        {...reconnect}
        retryLabel='Reconnect'
        data-board-badge={status.kind}
      >
        {status.detail}
      </StatePanel>
    </section>
  )
}

/** The six counts the board leads with, in the product's order. Merged and closed have no count. */
const COUNT_STATES = [
  'needs_you',
  'running',
  'stopped_itself',
  'presumed_dead',
  'needs_a_look',
  'ready_to_merge'
] as const satisfies readonly TaskStateName[]

/** A count's words, in running text: the state's own word, in small letters. */
function countLabel(name: (typeof COUNT_STATES)[number]): string {
  return STATUS_TABLE.task[name].word.toLowerCase()
}

/** Counts of the server's states as they arrive; the page never works a state out. */
function stateCounts(rows: Row[]): Record<(typeof COUNT_STATES)[number], number> {
  const counts = { needs_you: 0, running: 0, stopped_itself: 0, presumed_dead: 0, needs_a_look: 0, ready_to_merge: 0 }
  for (const { task } of rows) {
    if ((COUNT_STATES as readonly string[]).includes(task.state)) counts[task.state as keyof typeof counts] += 1
  }
  return counts
}

export type Pulse = { tone: 'live' | 'working' | 'down' | 'idle'; text: string }

/** The header's one line about the link. An open socket alone is never called live: the Log's own standing decides. */
export function pulseOf(state: MissionControlState, status: BoardStatus): Pulse {
  const last = updateTimeText(state.lastUpdateAt, boardTimeZone(state))
  if (state.phase === 'connecting') return { tone: 'idle', text: 'connecting' }
  if (state.phase === 'reconnecting') return { tone: 'down', text: `reconnecting · ${last}` }
  if (state.phase === 'failed' || state.phase === 'disposed') return { tone: 'down', text: `disconnected · ${last}` }
  switch (status.kind) {
    case 'live':
    case 'empty':
      return { tone: 'live', text: `live · ${last}` }
    case 'catching-up':
      return { tone: 'working', text: `catching up · ${last}` }
    case 'source-limited':
      // Green only while every Log is followed live; a reading that began at its newest records still is.
      return Object.values(state.repositories).every((repo) => repo.status.live)
        ? { tone: 'live', text: `live · ${last}` }
        : { tone: 'working', text: `partly read · ${last}` }
    case 'credential-failure':
      return { tone: 'down', text: `credential refused · ${last}` }
    case 'disconnected':
    case 'connecting':
      return { tone: 'down', text: `disconnected · ${last}` }
  }
}

export const DOT_CLASSES: Record<Pulse['tone'], string> = {
  live: 'bg-success',
  working: 'bg-warning',
  down: 'bg-destructive',
  idle: 'bg-muted-foreground'
}

function roundNumbers(last: number): number[] {
  return Array.from({ length: last }, (_, i) => i + 1)
}

/** Amber when the server says the task has been quiet too long, red when it presumes the loop dead; never counted here. */
function lastSignTone(task: TaskView): 'amber' | 'red' | 'none' {
  if (task.state === 'presumed_dead') return 'red'
  return task.amber ? 'amber' : 'none'
}

/** Amber text: the theme's warning, pulled toward the ink so it reads on any surface. */
const WARNING_TEXT = toneClasses.warning

function lastSignClass(task: TaskView): string {
  const tone = lastSignTone(task)
  return tone === 'red' ? 'text-destructive' : tone === 'amber' ? WARNING_TEXT : 'text-muted-foreground'
}

/** The now line's colour, by the server's state and amber flag. */
function nowClass(task: TaskView): string {
  // A running line is quiet until the server flags it; every other state's line takes the state's colour.
  if (task.state === 'running' || task.state === 'closed')
    return task.amber ? WARNING_TEXT : STATUS_INK['muted-foreground']
  return statusOf('task', task.state).ink
}

/** A row's wash and fade: a person-needed row is tinted, a finished one fades back. */
const ROW_CLASSES: Partial<Record<TaskStateName, string>> = {
  needs_you: 'bg-warning/6',
  presumed_dead: 'bg-destructive/5 opacity-78',
  merged: 'opacity-55',
  closed: 'opacity-55'
}

/** One round's seats: the Developer, a short rule, then the reviewers stacked one above the other. A round the task never reached is a dot. */
/** A round cell after the first carries a short dashed rule in the gap on its left: a table's column line, broken at every row. */
const ROUND_DIVIDER =
  'relative before:absolute before:inset-y-0 before:-left-2 before:border-l before:border-dashed before:border-input'

function RoundColumn({ round, n, animated }: { round: RoundView | undefined; n: number; animated: boolean }) {
  const divider = n > 1 && ROUND_DIVIDER
  const [developer, ...reviewers] = round?.seats ?? []
  return (
    <div
      role='cell'
      className={cn('flex w-24 shrink-0 flex-col items-center gap-1.5', divider)}
      data-round-cell={developer ? round?.n : ''}
    >
      {/* A stacked row has no table head, so each round names itself. */}
      <Text
        as='span'
        size='xs'
        family='mono'
        tone='muted'
        tracking='widest'
        aria-hidden
        className='@min-[900px]/board:hidden'
        data-round-label={n}
      >
        R{n}
      </Text>
      {developer ? (
        <div className='flex min-h-8 flex-1 items-center justify-center gap-1'>
          <ActivityGlyph
            mark={seatMark(developer.seat)}
            state={developer.state}
            seat={developer.seat}
            animated={animated}
          />
          {reviewers.length > 0 ? (
            <>
              <span aria-hidden className='h-px w-2 bg-input' />
              <span className='flex flex-col items-center gap-0.5' data-round-reviewers=''>
                {reviewers.map((s) => (
                  <ActivityGlyph
                    key={s.seat}
                    mark={seatMark(s.seat)}
                    state={s.state}
                    seat={s.seat}
                    animated={animated}
                  />
                ))}
              </span>
            </>
          ) : null}
        </div>
      ) : (
        <div className='flex min-h-8 flex-1 items-center justify-center font-mono text-sm text-input'>·</div>
      )}
    </div>
  )
}

/** The feed's marks. A line shows exactly one; a person-needed line shows the raised hand whatever its kind. */
type FeedView = 'following' | 'attention'

type FeedLine = {
  /** The line's identity: repository, task and the story entry's opaque identity. Never its text. */
  key: string
  entry: StoryEntryView
  task: TaskView
  repository: RepositoryState
  mark: FeedMarkName
}

/** A line the Attention view keeps: a warning or a person-needed line. */
function isAttentionLine(line: Pick<FeedLine, 'mark'>): boolean {
  return line.mark === 'warning' || line.mark === 'person'
}

/**
 * Every task's story lines in one list, oldest first, so the newest is last. A line is known by its identity, so a
 * snapshot that carries it again adds nothing. A line with no recorded time keeps its place after the task's
 * previous line.
 */
function feedLines(state: MissionControlState): FeedLine[] {
  const seen = new Set<string>()
  const lines: (FeedLine & { at: number; order: number })[] = []
  let order = 0
  for (const repository of Object.values(state.repositories)) {
    for (const task of Object.values(repository.tasks)) {
      let previous = 0
      for (const entry of task.story) {
        const key = `${repository.id}:${task.task}:${entry.id}`
        if (seen.has(key)) continue
        seen.add(key)
        const at = entry.at ?? previous
        previous = at
        lines.push({ key, entry, task, repository, mark: feedMarkOf(entry), at, order: order++ })
      }
    }
  }
  return lines.sort((a, b) => a.at - b.at || a.order - b.order)
}

/** The zone the board's times are read in: the one any task was served with; UTC when the payload named none. */
function boardTimeZone(state: MissionControlState): string {
  for (const repository of Object.values(state.repositories)) {
    if (repository.timeZone) return timeZoneOf(repository.timeZone)
    for (const task of Object.values(repository.tasks)) {
      if (task.timeZone) return timeZoneOf(task.timeZone)
    }
  }
  return timeZoneOf(null)
}

/** Whether the feed starts mid-history: a repository declares a limit, or a task's story is at its bound. */
function feedIsPartial(state: MissionControlState): boolean {
  return Object.values(state.repositories).some(
    (repository) =>
      repository.coverage.limits.length > 0 ||
      Object.values(repository.tasks).some((task) => task.story.length >= STORY_PER_TASK_MAX)
  )
}

/** The standings in which lines still arrive, so the feed may call itself live. */
const LIVE_KINDS: ReadonlySet<BoardStatusKind> = new Set(['live', 'empty', 'source-limited'])

const FEED_VIEW_LABELS: Record<FeedView, string> = { attention: 'Attention only', following: 'Following' }

export type LiveFeedProps = {
  state: MissionControlState
  /** The header's chosen repository (`owner/repo`); `null` or absent shows every repository's lines. */
  repository?: string | null
  /** The board's pressed count: the feed shows only that state's tasks, and its head names the state. */
  taskState?: (typeof COUNT_STATES)[number] | null
  /** Shown as a close control in the feed's head when the feed sits in a drawer. */
  onClose?: () => void
}

/** The live feed: every task's story lines in one stream. The board opens it in a drawer; a page can also place it inline. */

export function LiveFeed({ state: full, repository = null, taskState = null, onClose }: LiveFeedProps) {
  const state = filterByTaskState(filterByRepository(full, repository), taskState)
  const [view, setView] = useState<FeedView>('following')
  const [following, setFollowing] = useState(true)
  // A chosen task narrows the feed to its own lines; a task that leaves the feed lets go.
  const [picked, setPicked] = useState<{ repository: string; task: number } | null>(null)
  const narrowed = picked !== null && state.repositories[picked.repository]?.tasks[picked.task] !== undefined
  const onlyTask = narrowed ? picked : null
  const all = feedLines(state).filter(
    (line) => onlyTask === null || (line.repository.id === onlyTask.repository && line.task.task === onlyTask.task)
  )
  const taskCount = Object.values(state.repositories).reduce(
    (n, repository) => n + Object.keys(repository.tasks).length,
    0
  )
  // Newest first: a new line appears at the top, where the reader already looks.
  const lines = (view === 'attention' ? all.filter(isAttentionLine) : all).slice().reverse()
  const status = boardStatus(state)
  // One repository in view: the head names it once and each line keeps only its task number.
  const repositories = Object.values(state.repositories)
  const onlyRepository = repositories.length === 1 && repositories[0] ? repositoryName(repositories[0]) : null
  const items: LogLineItem[] = lines.map((line) => ({
    key: line.key,
    className: FEED_LINE_CLASSES[line.mark],
    attributes: { 'data-feed-line': line.key, 'data-feed-mark': line.mark },
    time: <span data-feed-part='time'>{clockText(line.entry.at, line.task.timeZone)}</span>,
    who: (
      <Button
        variant='inline'
        size='block'
        aria-pressed={onlyTask !== null}
        aria-label={onlyTask === null ? `Show only #${line.task.task}'s lines` : `Show every task's lines`}
        className='inline w-auto'
        onClick={() => setPicked(onlyTask === null ? { repository: line.repository.id, task: line.task.task } : null)}
        data-feed-part='task'
      >
        {onlyRepository ? '' : `${repositoryName(line.repository)} `}#{line.task.task}
      </Button>
    ),
    mark: <StoryMark mark={line.mark} />,
    words: (
      <span data-feed-part='text'>
        {line.entry.text}
        {line.entry.personNeeded && line.entry.command ? (
          <>
            {' · run: '}
            <span data-feed-part='command'>{line.entry.command}</span>
          </>
        ) : null}
      </span>
    )
  }))

  return (
    <section aria-label='Live feed' data-board-part='feed' className='flex min-h-0 flex-1 flex-col'>
      <div className='flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 font-mono text-sm lg:px-6'>
        <Text as='span' size='sm' family='mono' weight='bold' tracking='widest' data-feed-part='head'>
          {LIVE_KINDS.has(status.kind) ? 'LIVE' : status.label.toUpperCase()}
          {onlyRepository ? ` · ${onlyRepository}` : ''}
          {taskCount > 0 || QUIET_STATUSES.includes(status.kind)
            ? ` · ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`
            : ''}
          {taskState ? ` · ${countLabel(taskState)}` : ''}
        </Text>
        <Text as='span' size='sm' family='mono' tone='muted' data-feed-part='zone'>
          {boardTimeZone(state)}
        </Text>
        <span className='flex-1' />
        <div className='flex flex-wrap items-center gap-2' role='group' aria-label='Feed view'>
          {onlyTask ? (
            <Toggle
              variant='chip'
              size='sm'
              pressed
              onClick={() => setPicked(null)}
              aria-label={`Showing only #${onlyTask.task}: show every task's lines`}
              data-feed-only-task={onlyTask.task}
            >
              #{onlyTask.task}
              <X aria-hidden />
            </Toggle>
          ) : null}
          {(Object.keys(FEED_VIEW_LABELS) as FeedView[]).map((name) => (
            <Toggle
              key={name}
              variant='chip'
              size='sm'
              pressed={view === name && (name === 'attention' || following)}
              onClick={() => {
                setView(name)
                if (name === 'following') setFollowing(true)
              }}
              data-feed-view={name}
            >
              {FEED_VIEW_LABELS[name]}
            </Toggle>
          ))}
          {onClose ? (
            <Button variant='ghost' size='icon-sm' data-feed-control='close' className='-mr-2' onClick={onClose}>
              <X aria-hidden />
              <span className='sr-only'>Close the live feed</span>
            </Button>
          ) : null}
        </div>
      </div>
      <LogLines
        lines={items}
        following={following}
        onScroll={(event) => setFollowing(atNewest(event.currentTarget))}
        label='Feed lines'
        attributes={{ 'data-feed-lines': '', 'data-feed-view-name': view }}
        empty={
          all.length > 0 ? (
            <StatePanel size='line' state='empty' title='Nothing needs attention.' data-feed-empty='' />
          ) : (
            <StatePanel
              size='line'
              state={PANEL_STATES[status.kind]}
              title={emptyFeedText(status)}
              data-feed-empty=''
            />
          )
        }
        end={
          feedIsPartial(state) ? (
            <Text as='p' size='xs' tone='muted' family='mono' data-feed-notice='older-not-shown'>
              Older lines are not shown: the feed starts at the recent stretch the board read.
            </Text>
          ) : undefined
        }
      />
    </section>
  )
}

/** A feed line's ink by its mark; a person-needed line is also washed amber. */
const FEED_LINE_CLASSES: Record<FeedMarkName, string> = {
  chevron: 'text-foreground',
  tick: 'text-success',
  cross: 'text-destructive',
  warning: WARNING_TEXT,
  person: `${WARNING_TEXT} bg-warning/10`
}

export type LiveListProps = {
  state: MissionControlState
  /** The header's chosen repository (`owner/repo`); `null` or absent shows every repository. */
  repository?: string | null
  /** The page's local clock, for ages. */
  now: number
  onRetry?: () => void
  /** Where a task's page link leads and where its drawer's terminal reads; keep it one object across renders. */
  links?: MissionControlLinks
  /** How each task's last sign reads: its largest unit unless a page asks for every second. */
  ages?: AgeDetail
}

/** Each round column is a fixed 96px, 16px apart; the sideways arrows step one column at a time. */
const ROUND_STEP = 96 + 16

/**
 * The table's columns: a margin, state, task, the rounds area, PR, now, last sign, a margin. The task is as wide as
 * its longest title, up to a cap, so the rounds sit right after it. The now-line keeps a narrow measure and wraps to two
 * rows. The rounds area takes the room left over, and the room past the last round stays empty up to the PR column;
 * rounds past what fits are a sideways scroll away. On a board 1180px wide or more the rounds area is at least three
 * rounds wide; from 900px a compact table caps the title lower, narrows the now-line and keeps two rounds at least.
 * Narrower than that, each row stacks. Tailwind reads these classes whole, so the widths are written out:
 * 320 = 3 × 112 − 16, 208 = 2 × 112 − 16.
 */
const TABLE_COLUMNS =
  '@min-[900px]/board:grid-cols-[8px_28px_fit-content(340px)_minmax(208px,1fr)_56px_200px_96px_8px] @min-[1180px]/board:grid-cols-[8px_28px_fit-content(420px)_minmax(320px,1fr)_56px_240px_96px_8px]'

/** One row's rounds: an area that scrolls sideways when the rounds outgrow it, kept in step with every other row's. */
const ROUND_STRIP =
  'flex gap-4 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'

/**
 * Keeps every row's rounds window at one sideways position, so the rounds scroll as one table: a scroll in any row
 * moves them all, a row that appears takes the current position, and the header knows whether earlier or later rounds
 * are out of view.
 */
function useRoundScroll() {
  const table = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  // The window being scrolled leads; the others follow it. Re-setting the leader would cut a smooth scroll short.
  const leader = useRef<HTMLElement | null>(null)
  const [edges, setEdges] = useState({ earlier: false, later: false })
  const strips = useCallback(
    () => Array.from(table.current?.querySelectorAll<HTMLElement>('[data-round-strip]') ?? []),
    []
  )
  // Only the table keeps its rows' rounds in step; stacked rows scroll each on its own.
  const isTable = useCallback(() => {
    const el = table.current
    return el?.ownerDocument.defaultView?.getComputedStyle(el).display === 'grid'
  }, [])
  const measure = useCallback((strip: HTMLElement) => {
    const earlier = strip.scrollLeft > 1
    const later = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1
    setEdges((prev) => (prev.earlier === earlier && prev.later === later ? prev : { earlier, later }))
  }, [])
  const onScroll = useCallback(
    (event: UIEvent<HTMLElement>) => {
      if (!isTable()) return
      const left = event.currentTarget.scrollLeft
      if (leader.current === null || !leader.current.isConnected) leader.current = event.currentTarget
      // A follower's own scroll event is the echo of the leader's position: nothing to pass on.
      if (event.currentTarget !== leader.current) return
      offset.current = left
      for (const strip of strips())
        if (strip !== event.currentTarget && strip.scrollLeft !== left) strip.scrollLeft = left
      measure(event.currentTarget)
    },
    [strips, measure, isTable]
  )
  const step = useCallback(
    (direction: 1 | -1) => {
      const first = strips()[0]
      if (!first) return
      leader.current = first
      first.scrollBy({ left: direction * ROUND_STEP, behavior: 'smooth' })
    },
    [strips]
  )
  /** A wheel, touch or pointer on a window makes it the leader before it scrolls. */
  const lead = useCallback((event: { currentTarget: HTMLElement }) => {
    leader.current = event.currentTarget
  }, [])
  const align = useCallback(() => {
    if (!isTable()) return
    const all = strips()
    for (const strip of all)
      if (strip !== leader.current && strip.scrollLeft !== offset.current) strip.scrollLeft = offset.current
    if (all[0]) measure(all[0])
  }, [isTable, strips, measure])
  useLayoutEffect(align)
  // Widening a stacked board into the table brings every row back to one position.
  useEffect(() => {
    const el = table.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(align)
    observer.observe(el)
    return () => observer.disconnect()
  }, [align])
  return { table, edges, onScroll, step, lead }
}

/**
 * A row. On a wide screen it is a line of the table, on the table's own columns. On a narrow one it stacks: state,
 * task and last sign on top; the rounds under the task, each named, scrolling sideways on their own, with the pull
 * request fixed at their right; then the now-line.
 */
const ROW_CLASS =
  'grid grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2.5 border-b border-border px-4 py-3.5 @min-[900px]/board:col-span-full @min-[900px]/board:grid-cols-subgrid @min-[900px]/board:gap-x-4 @min-[900px]/board:gap-y-0 @min-[900px]/board:px-0 @min-[900px]/board:[&>:first-child]:col-start-2'

/** Where each cell sits in a stacked row; a wide screen puts every cell back in table order. */
const STACKED = {
  state: 'col-start-1 row-start-1 @min-[900px]/board:col-start-auto @min-[900px]/board:row-start-auto',
  task: 'col-start-2 row-start-1 @min-[900px]/board:col-start-auto @min-[900px]/board:row-start-auto',
  lastSign:
    'col-start-3 row-start-1 self-start @min-[900px]/board:col-start-auto @min-[900px]/board:row-start-auto @min-[900px]/board:self-auto',
  rounds: 'col-start-2 row-start-2 @min-[900px]/board:col-start-auto @min-[900px]/board:row-start-auto',
  pr: 'col-start-3 row-start-2 flex flex-col items-center gap-1.5 justify-self-end @min-[900px]/board:block @min-[900px]/board:col-start-auto @min-[900px]/board:row-start-auto @min-[900px]/board:justify-self-auto',
  now: 'col-span-2 col-start-2 row-start-3 @min-[900px]/board:col-span-1 @min-[900px]/board:col-start-auto @min-[900px]/board:row-start-auto'
}

/** The page's clock and how its ages read: only what shows an age reads it, so a tick never redraws a row. */
const ClockContext = createContext<{ now: number; ages: AgeDetail }>({ now: 0, ages: 'unit' })

function LastSign({ task }: { task: TaskView }) {
  const { now, ages } = useContext(ClockContext)
  return lastSignText(now, task, ages)
}

/** One task's row. It is drawn again when its task changes, not when the clock ticks. */
const TaskRow = memo(function TaskRow({
  task,
  repositoryId,
  repository,
  selected,
  roundColumns,
  animated,
  onOpen,
  onRoundScroll,
  onRoundLead
}: {
  task: TaskView
  repositoryId: string
  /** The repository's name. */
  repository: string
  selected: boolean
  roundColumns: number
  animated: boolean
  onOpen: (repository: string, task: number, button: HTMLButtonElement) => void
  onRoundScroll: (event: UIEvent<HTMLElement>) => void
  onRoundLead: (event: { currentTarget: HTMLElement }) => void
}) {
  return (
    <div
      role='row'
      className={cn(ROW_CLASS, ROW_CLASSES[task.state])}
      data-task-row=''
      data-repository={repositoryId}
      data-task={task.task}
      data-state={task.state}
    >
      <div role='cell' className={cn('flex h-8 items-center justify-center', STACKED.state)} data-cell='state'>
        <StatusMark kind='task' state={task.state} size='lg' iconOnly animated={animated} />
      </div>
      <div role='cell' className={cn('flex min-w-0 flex-col gap-1', STACKED.task)} data-cell='task'>
        <RecordedTask
          task={task}
          repository={repository}
          selected={selected}
          onOpen={(button) => onOpen(repositoryId, task.task, button)}
        />
      </div>
      <div
        role='presentation'
        className={cn(ROUND_STRIP, STACKED.rounds)}
        data-round-strip=''
        onScroll={onRoundScroll}
        onWheel={onRoundLead}
        onPointerDown={onRoundLead}
        onTouchStart={onRoundLead}
      >
        {roundNumbers(roundColumns).map((n) => (
          <RoundColumn key={n} n={n} round={task.rounds.find((r) => r.n === n)} animated={animated} />
        ))}
      </div>
      <div role='cell' className={STACKED.pr} data-cell='pr' data-pr={task.pr ?? undefined}>
        {/* A stacked row has no table head, so the pull request names itself, as each round does. */}
        <Text
          as='span'
          size='xs'
          family='mono'
          tone='muted'
          tracking='widest'
          aria-hidden
          className='@min-[900px]/board:hidden'
          data-pr-label
        >
          PR
        </Text>
        <div className='flex min-h-8 flex-1 items-center justify-center'>
          <StatusMark kind='pull-request' state={task.prState ?? 'none'} size='lg' iconOnly />
        </div>
      </div>
      <div
        role='cell'
        className={cn(
          'font-mono text-sm leading-snug @min-[900px]/board:max-w-50 @min-[1180px]/board:max-w-60',
          nowClass(task),
          STACKED.now
        )}
        data-cell='now'
      >
        {task.nowLine || 'unknown'}
      </div>
      <div
        role='cell'
        className={cn('text-right font-mono text-sm', lastSignClass(task), STACKED.lastSign)}
        data-cell='last-sign'
        data-last-sign-tone={lastSignTone(task)}
      >
        <LastSign task={task} />
      </div>
    </div>
  )
})

/** The presentational list: the projected picture in, rows out. */
export function LiveList({
  state: full,
  repository: chosen = null,
  now,
  onRetry,
  links,
  ages = 'unit'
}: LiveListProps) {
  const [feedOpen, setFeedOpen] = useState(false)
  const roundScroll = useRoundScroll()
  const status = boardStatus(full)
  const reconnect = useReconnect(status, full.phase === 'failed' ? onRetry : undefined)
  const repos = Object.values(full.repositories)
  const state = filterByRepository(full, chosen)
  const allRows = orderedRows(state, now)
  const counts = stateCounts(allRows)
  const [pick, setShown] = useState<(typeof COUNT_STATES)[number] | null>(null)
  // A pressed count shows only its own state's rows; the counts themselves always count every row. A count of zero is
  // no filter: it cannot be pressed, and a pressed count that falls to zero lets go, so the board is never filtered empty.
  const shown = pick !== null && counts[pick] > 0 ? pick : null
  useEffect(() => {
    if (pick !== null && shown === null) setShown(null)
  }, [pick, shown])
  // Tasks were received and every one has outlived its hour.
  const aged =
    allRows.length === 0 && Object.values(state.repositories).some((repo) => Object.keys(repo.tasks).length > 0)
  const own = boardStatus(state)
  const empty = emptyWords(own, aged)
  // With nothing received and the Log not read, a count of zero would be a figure nobody counted.
  const counted = allRows.length > 0 || aged || QUIET_STATUSES.includes(own.kind)
  const rows = shown === null ? allRows : allRows.filter(({ task }) => task.state === shown)
  const lastRound = Math.max(0, ...rows.flatMap(({ task }) => task.rounds.map((r) => r.n)))
  const roundColumns = Math.max(3, lastRound)
  const { paused: motionPaused } = useMotion()
  const [selection, setSelection] = useState<{ repository: string; task: number; open: boolean } | null>(null)
  const drawerTrigger = useRef<HTMLButtonElement>(null)
  const open = useCallback((repository: string, task: number, button: HTMLButtonElement) => {
    drawerTrigger.current = button
    setSelection({ repository, task, open: true })
  }, [])
  const clock = useMemo(() => ({ now, ages }), [now, ages])
  const selectedRepository = selection ? full.repositories[selection.repository] : undefined
  const selectedTask = selection ? selectedRepository?.tasks[selection.task] : undefined

  return (
    <section
      className='flex flex-1 flex-col lg:min-h-0'
      data-board-status={status.kind}
      data-motion={motionPaused ? 'paused' : 'running'}
    >
      {/* The board scrolls on its own under the header on a wide screen; a phone scrolls the page. */}
      <KeepPlace
        pending={reconnect.retrying}
        role='group'
        aria-label='Board'
        className='@container/board min-w-0'
        data-board-part='board'
      >
        <div className='flex items-stretch border-b border-border font-mono' data-board-part='counts'>
          <div
            role='group'
            aria-label='Counts'
            className='flex min-w-0 flex-1 items-stretch divide-x divide-border overflow-x-auto'
          >
            {COUNT_STATES.map((name) => {
              const count = counts[name]
              const pressed = shown === name
              const bright = name === 'needs_you' && count > 0
              return (
                <Toggle
                  key={name}
                  variant={bright ? 'stat-alert' : 'stat'}
                  pressed={pressed}
                  disabled={count === 0}
                  onPressedChange={(on) => setShown(on ? name : null)}
                  aria-label={
                    !counted
                      ? `${countLabel(name)}: not known`
                      : count === 0
                        ? `0 ${countLabel(name)}`
                        : `${count} ${countLabel(name)}: ${pressed ? 'show every task' : 'show only these'}`
                  }
                  data-count={name}
                  data-bright={bright ? '' : undefined}
                  className={cn('shrink-0 px-4 py-2 lg:py-2.5', name === 'needs_you' ? 'lg:px-6' : 'lg:px-5.5')}
                >
                  {/* needs you calls through its fill, so its words take the fill's ink; at zero they read in plain ink */}
                  <Stat
                    layout='row'
                    value={counted ? count : null}
                    label={countLabel(name)}
                    tone={statusOf('task', name).role}
                    emphasis={name === 'needs_you'}
                  />
                </Toggle>
              )
            })}
          </div>
          <div className='flex shrink-0 border-l border-border'>
            <Toggle
              size='lg'
              pressed={feedOpen}
              onPressedChange={setFeedOpen}
              aria-label={feedOpen ? 'Close the live feed' : 'Open the live feed'}
              title={feedOpen ? 'Close the live feed' : 'Open the live feed'}
              data-board-control='feed'
              className='h-full px-5'
            >
              <SquareTerminal aria-hidden className='size-5' />
            </Toggle>
          </div>
        </div>
        <ConnectionNotice
          status={status}
          className='border-b border-border px-4 py-3.5 lg:px-6'
          reconnect={reconnect}
          detail={
            repos.length < 2 ? undefined : (
              <span className='flex flex-wrap gap-x-7 gap-y-1.5'>
                {repos.map((repo) => {
                  const standing = standingOf(repo)
                  return (
                    <span
                      key={repo.id}
                      data-repository-status={repo.id}
                      data-standing={standing}
                      title={repo.coverage.limits.map((l) => l.detail).join('; ') || undefined}
                    >
                      {repositoryName(repo)}: {describe(standing, [repo]).label.toLowerCase()}
                    </span>
                  )
                })}
              </span>
            )
          }
        />
        {rows.length === 0 ? (
          // No task to list: the message takes the room between the counts and the footer, centred, with no table head.
          <div className='flex flex-1 flex-col' data-board-part='list'>
            <StatePanel
              state={aged ? 'empty' : PANEL_STATES[own.kind]}
              title={empty.title}
              // the connection notice above speaks a failure; this panel only says what it leaves here
              role='status'
              data-board-empty={aged ? 'aged-off' : own.kind}
            >
              {empty.text}
            </StatePanel>
          </div>
        ) : (
          <ClockContext.Provider value={clock}>
            <div role='table' aria-label='Tasks' className='overflow-x-auto' data-board-part='list'>
              <div
                ref={roundScroll.table}
                className={cn(
                  'flex flex-col @min-[900px]/board:grid @min-[900px]/board:min-w-225 @min-[900px]/board:gap-x-4',
                  TABLE_COLUMNS
                )}
                data-round-columns={roundColumns}
              >
                <div
                  role='row'
                  className={cn(
                    ROW_CLASS,
                    'hidden font-mono text-xs tracking-widest text-muted-foreground @min-[900px]/board:grid'
                  )}
                >
                  <div role='columnheader'>
                    <span className='sr-only'>State</span>
                  </div>
                  <div role='columnheader'>TASK</div>
                  <div role='presentation' className='relative' data-round-window=''>
                    <div
                      role='presentation'
                      className={ROUND_STRIP}
                      data-round-strip=''
                      onScroll={roundScroll.onScroll}
                      onWheel={roundScroll.lead}
                      onPointerDown={roundScroll.lead}
                      onTouchStart={roundScroll.lead}
                    >
                      {roundNumbers(roundColumns).map((n) => (
                        <div key={n} role='columnheader' className='w-24 shrink-0 text-center' data-round-head={n}>
                          R{n}
                        </div>
                      ))}
                    </div>
                    {roundScroll.edges.earlier ? (
                      <div className='absolute inset-y-0 -left-1 flex items-center bg-card'>
                        <Button
                          variant='ghost'
                          size='icon-xs'
                          aria-label='Earlier rounds'
                          onClick={() => roundScroll.step(-1)}
                        >
                          <ChevronLeft aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                    {roundScroll.edges.later ? (
                      <div className='absolute inset-y-0 -right-1 flex items-center bg-card'>
                        <Button
                          variant='ghost'
                          size='icon-xs'
                          aria-label='Later rounds'
                          onClick={() => roundScroll.step(1)}
                        >
                          <ChevronRight aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <div role='columnheader'>PR</div>
                  <div role='columnheader'>NOW</div>
                  <div role='columnheader' className='text-right'>
                    LAST SIGN
                  </div>
                </div>
                {rows.map(({ repository, task }) => (
                  <TaskRow
                    key={`${repository.id}:${task.task}`}
                    task={task}
                    repositoryId={repository.id}
                    repository={repositoryName(repository)}
                    selected={selection?.open === true && selectedRepository === repository && selectedTask === task}
                    roundColumns={roundColumns}
                    animated={!motionPaused}
                    onOpen={open}
                    onRoundScroll={roundScroll.onScroll}
                    onRoundLead={roundScroll.lead}
                  />
                ))}
              </div>
            </div>
          </ClockContext.Provider>
        )}
      </KeepPlace>
      <Sheet open={feedOpen} onOpenChange={setFeedOpen}>
        <SheetContent
          showCloseButton={false}
          className='flex flex-col gap-0 bg-popover p-0 text-popover-foreground data-[side=right]:w-full data-[side=right]:sm:max-w-190'
        >
          <SheetTitle className='sr-only'>Live feed</SheetTitle>
          <LiveFeed state={state} taskState={shown} onClose={() => setFeedOpen(false)} />
        </SheetContent>
      </Sheet>
      {selectedRepository && selectedTask ? (
        <TaskDrawer
          repository={repositoryName(selectedRepository)}
          task={selectedTask}
          now={now}
          open={selection?.open === true}
          finalFocus={drawerTrigger}
          links={links}
          onClose={() => setSelection((current) => current && { ...current, open: false })}
        />
      ) : null}
    </section>
  )
}
