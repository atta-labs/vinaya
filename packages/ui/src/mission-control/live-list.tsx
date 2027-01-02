'use client'

import { UnreadMark } from '../brain/unread-mark'
import { atNewest, type LogLineItem, LogLines } from './log-lines'
import {
  Button,
  Frame,
  FrameSurface,
  Heading,
  MissionControlIcon,
  Sheet,
  SheetContent,
  SheetTitle,
  STATUS_TABLE,
  StatePanel,
  type StatePanelState,
  TerminalCommand,
  Text,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
  toneClasses
} from '../components'
import { motion } from 'motion/react'
import { WINDOW_SURFACE } from '../lib/texture'
import { cn } from '../lib/utils'
import { COUNTED_STATES, type CountedState, StateCounts } from '../components/state-counts'
import { Listening } from '../brain/listening'
import { ReadingLog } from '../brain/reading-log'
import { useStill } from '../brain/working-line'
import { MERGED_SHOWN, type MergedEntry, QuietBoard, WAITING_SHOWN } from './quiet-board'
import { type AgeDetail, clockText, timeZoneOf, updateTimeText } from '../lib/format'
import { KeepPlace } from '../lib/keep-place'
import { Clock, PanelLeft, Rows3, SquareTerminal, X } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MissionControlLinks, MissionControlState, RepositoryState } from '@vinaya/mission-control'
import {
  STORY_PER_TASK_MAX,
  type StoryEntryView,
  TASK_STATE_NAMES,
  type TaskStateName,
  type TaskView
} from '@vinaya/mission-control'
import { ClockView } from './board-clock'
import { ConsoleView } from './board-console'
import { ClockContext } from './line-rounds'
import { LineRow } from './line-row'
import { useMotion } from './motion'
import { type FeedMarkName, feedMarkOf, StoryMark, TaskDrawer } from './task-drawer'
import { type Reconnect, useReconnect } from './use-reconnect'

export { lastSignText, seatMark, taskSentence } from './task-words'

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
      return { kind, label: 'Connecting', detail: 'Opening the connection to the Brain.' }
    case 'catching-up':
      return { kind, label: 'Catching up', detail: 'Reading the Log; the list below is not complete yet.' }
    case 'live':
      return { kind, label: 'Live', detail: 'Following the Log.' }
    case 'disconnected': {
      const lost = repos.find((r) => standingOf(r) === kind && r.status.reason !== null)?.status.reason ?? null
      // With no task held there is no picture to call old: the reason stands alone.
      return {
        kind,
        label: 'Disconnected',
        detail:
          lost && repos.every((r) => Object.keys(r.tasks).length === 0)
            ? lost
            : `The picture below may be out of date.${lost ? ` ${lost}` : ''}`
      }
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
        ? 'The Brain stopped reconnecting; the picture below is the last one received.'
        : 'Reconnecting to the Brain; the picture below is the last one received.'
    return { kind: 'disconnected', label: 'Disconnected', detail }
  }
  if (state.phase === 'connecting') return describe('connecting', repos)
  // An open socket proves the browser reached the Brain, never that the Log is live.
  if (repos.length === 0)
    return { kind: 'catching-up', label: 'Catching up', detail: 'The Brain has not reported a repository yet.' }
  const standings = repos.map(standingOf)
  const worst = PRECEDENCE.find((kind) => standings.includes(kind)) ?? 'live'
  return describe(worst, repos)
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

/** A dropped connection that comes back sooner than this shows no box: seconds. */
const LOST_SECONDS = 4

/**
 * The connection's standing over a picture, when there is something to say; nothing while it is live. A reading that
 * begins at the newest records is how the board always works, so it is no notice either. It is a line in the page's
 * own flow; `floating` is the app's screens, where it hangs over the foot of the window so nothing moves, reading the
 * Log is left to the top bar (`BarLine`), and a drop the page is still repairing by itself shows only once it lasts.
 */
export function ConnectionNotice({
  status,
  detail,
  reconnect,
  floating = false,
  className
}: {
  status: BoardStatus
  detail?: ReactNode
  /** The way to connect again (`useReconnect`), held by the page around the notice, which outlives it. */
  reconnect: Reconnect
  floating?: boolean
  className?: string
}) {
  if (LIVE_KINDS.has(status.kind)) return null
  // a pressed Reconnect keeps its box while the page tries, so the button and the focus stay
  if (floating && PANEL_STATES[status.kind] === 'loading' && !reconnect.retrying) return null
  const panel = (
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
  )
  if (!floating)
    return (
      <section aria-label='Connection' className={className} data-board-part='status'>
        {panel}
      </section>
    )
  const waits = reconnect.onRetry === undefined && status.kind === 'disconnected'
  return (
    <motion.section
      aria-label='Connection'
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: waits ? LOST_SECONDS : 0, duration: 0.2 }}
      className={cn('fixed inset-x-4 bottom-4 z-40 mx-auto max-w-xl', className)}
      data-board-part='status'
      data-floating=''
    >
      <Frame size='md'>
        <FrameSurface data-unlit='' className={cn('rounded-xl px-4 py-3.5', WINDOW_SURFACE)}>
          {panel}
        </FrameSurface>
      </Frame>
    </motion.section>
  )
}

/** A count's words, in running text: the state's own word, in small letters. */
function countLabel(name: CountedState): string {
  return STATUS_TABLE.task[name].word.toLowerCase()
}

/** Counts of the server's states as they arrive; the page never works a state out. */
function stateCounts(rows: Row[]): Record<CountedState, number> {
  const counts = { needs_you: 0, running: 0, stopped_itself: 0, presumed_dead: 0, needs_a_look: 0, ready_to_merge: 0 }
  for (const { task } of rows) {
    if ((COUNTED_STATES as readonly string[]).includes(task.state)) counts[task.state as keyof typeof counts] += 1
  }
  return counts
}

export type Pulse = { tone: 'live' | 'updating' | 'working' | 'quiet' | 'down' | 'idle'; text: string }

/** The header's one line about the link. An open socket alone is never called live: the Log's own standing decides. */
export function pulseOf(state: MissionControlState, status: BoardStatus): Pulse {
  const last = updateTimeText(state.lastUpdateAt, boardTimeZone(state))
  if (state.phase === 'connecting') return { tone: 'idle', text: 'connecting' }
  if (state.phase === 'reconnecting') return { tone: 'down', text: `reconnecting · ${last}` }
  if (state.phase === 'failed' || state.phase === 'disposed') return { tone: 'down', text: `disconnected · ${last}` }
  // followed live with nothing at work: the Log is there, and nothing new is being written to it
  const working = Object.values(state.repositories).some((repo) =>
    Object.values(repo.tasks).some((task) => task.state === 'running')
  )
  const followed: Pulse = working
    ? { tone: 'live', text: `live · ${last}` }
    : { tone: 'quiet', text: `quiet · ${last}` }
  switch (status.kind) {
    case 'live':
    case 'empty':
      return followed
    case 'catching-up':
      return { tone: 'updating', text: `catching up · ${last}` }
    case 'source-limited':
      // Green only while every Log is followed live; a reading that began at its newest records still is.
      return Object.values(state.repositories).every((repo) => repo.status.live)
        ? followed
        : { tone: 'working', text: `partly read · ${last}` }
    case 'credential-failure':
      return { tone: 'down', text: `credential refused · ${last}` }
    case 'disconnected':
    case 'connecting':
      return { tone: 'down', text: `disconnected · ${last}` }
  }
}

/** Amber text: the theme's warning, pulled toward the ink so it reads on any surface. */
const WARNING_TEXT = toneClasses.warning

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
  taskState?: CountedState | null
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
        <Text
          as='span'
          size='sm'
          family='mono'
          weight='bold'
          tracking='widest'
          data-feed-part='head'
          className='text-balance'
        >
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
  /** Keep the view last picked in this browser; off for a board drawn as a picture inside another page. */
  keepView?: boolean
  /** The board as a picture inside a page shows it: its counts in one line, one line a task, and no choice of view. */
  compact?: boolean
  /** How each task's last sign reads: its largest unit unless a page asks for every second. */
  ages?: AgeDetail
  /** Tasks that left the board, where the reader keeps them: the quiet screen lists the ones merged. */
  finished?: readonly TaskView[]
  /** With nothing at work, draw the one quiet screen instead of the board: the app's own board, never a picture. */
  quietScreen?: boolean
  /** Where Findings and Proposals are described; empty on the public site itself. */
  site?: string
  /** Where the Statistics screen is. */
  statisticsHref?: string
  /** Where the app's own Findings screen is; absent, the quiet screen marks it "Soon". */
  findingsHref?: string
  /** The same for Proposals. */
  proposalsHref?: string
}

/** How the board draws its tasks. */
const BOARD_VIEWS = { line: 'Line', clock: 'Clock', console: 'Console' } as const
export type BoardView = keyof typeof BOARD_VIEWS
const BOARD_VIEW_ICONS = { line: Rows3, clock: Clock, console: PanelLeft }

/** Where the browser keeps the view last picked. */
const VIEW_KEY = 'vinaya-board-view'

function useBoardView(keep: boolean): [BoardView, (view: BoardView) => void] {
  const [view, setView] = useState<BoardView>('line')
  useEffect(() => {
    if (!keep) return
    try {
      const kept = window.localStorage.getItem(VIEW_KEY)
      if (kept && Object.hasOwn(BOARD_VIEWS, kept)) setView(kept as BoardView)
    } catch {
      // a browser that keeps nothing starts on the first view
    }
  }, [keep])
  const pick = useCallback(
    (next: BoardView) => {
      setView(next)
      if (!keep) return
      try {
        window.localStorage.setItem(VIEW_KEY, next)
      } catch {
        // the pick still holds for this page
      }
    },
    [keep]
  )
  return [view, pick]
}

/** Whether the window is too narrow for the Clock's axis and the Console's columns: a phone's or an upright tablet's. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 1023px)')
    if (!query) return
    const read = () => setNarrow(query.matches)
    read()
    query.addEventListener('change', read)
    return () => query.removeEventListener('change', read)
  }, [])
  return narrow
}

/** The public site, where the steps still to come are described. */
const VINAYA_SITE = 'https://vinaya.attalabs.dev'

/** The newest merged tasks: the ones still on the board and, where the reader keeps them, the ones that left it. */
function mergedOf(
  repositories: readonly RepositoryState[],
  finished: readonly TaskView[] | undefined,
  links: LiveListProps['links']
): MergedEntry[] {
  const [first] = repositories
  if (!first) return []
  const found = new Map<string, { repository: RepositoryState; task: TaskView }>()
  for (const repository of repositories)
    for (const task of Object.values(repository.tasks)) found.set(`${repository.id}:${task.task}`, { repository, task })
  for (const task of finished ?? []) {
    const key = `${first.id}:${task.task}`
    if (!found.has(key)) found.set(key, { repository: first, task })
  }
  return [...found]
    .filter(([, { task }]) => task.prState === 'merged' && task.prStateSince !== null)
    .sort(([, a], [, b]) => (b.task.prStateSince ?? 0) - (a.task.prStateSince ?? 0))
    .slice(0, MERGED_SHOWN)
    .map(([key, { repository, task }]) => ({
      key,
      task,
      href: links?.taskHref?.(repository.remote ?? repository.id, task.task) ?? undefined
    }))
}

/** The agents `vinaya build` can start a first task with. */
const BUILD_AGENTS = ['claude', 'codex'] as const

/** A Log read in full that names no task yet: how to start the first one. The commands are copied, never run. */
function FirstTask() {
  const still = useStill()
  return (
    <StatePanel
      state='empty'
      level={2}
      mark={
        <span aria-hidden className='block size-24 text-foreground'>
          <MissionControlIcon size='fill' still={still} />
        </span>
      }
      title='The Log holds no task yet'
      action={
        <div className='flex max-w-full flex-col items-center gap-2'>
          {BUILD_AGENTS.map((agent) => (
            <TerminalCommand key={agent} size='sm' command={`vinaya build <document> --agent ${agent}`} />
          ))}
        </div>
      }
      data-board-empty='no-task-yet'
    >
      To start the first one, write what you want in a document and build it with one of these commands. The task
      appears here by itself.
    </StatePanel>
  )
}

/** The container a view is drawn in, or none for a view that brings its own. */
function ViewFrame({ bare, children }: { bare: boolean; children: ReactNode }) {
  return bare ? <div className='flex flex-col'>{children}</div> : <Frame className='flex flex-col'>{children}</Frame>
}

/** The presentational list: the projected picture in, rows out. */
export function LiveList({
  state: full,
  repository: chosen = null,
  now,
  onRetry,
  links,
  ages = 'unit',
  keepView = false,
  compact = false,
  finished,
  quietScreen = false,
  site = VINAYA_SITE,
  statisticsHref = '/statistics',
  findingsHref,
  proposalsHref
}: LiveListProps) {
  const [kept, setView] = useBoardView(keepView)
  const narrow = useNarrow()
  // a narrow screen shows Line alone, where a task opens over the list; the kept pick stands for a wider screen
  const view = narrow || compact ? 'line' : kept
  const [feedOpen, setFeedOpen] = useState(false)
  const status = boardStatus(full)
  const reconnect = useReconnect(status, full.phase === 'failed' ? onRetry : undefined)
  const repos = Object.values(full.repositories)
  const state = filterByRepository(full, chosen)
  const allRows = orderedRows(state, now)
  const counts = stateCounts(allRows)
  const [pick, setShown] = useState<CountedState | null>(null)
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
  // Nothing read yet: only that it is being read, with no count, notice or control over nothing.
  const reading = allRows.length === 0 && !aged && PANEL_STATES[own.kind] === 'loading'
  // Read, and nothing at work: the board says it is listening.
  // A Log read only in part (`source-limited`) is read all the same.
  const quiet = !reading && counts.running === 0 && (QUIET_STATUSES.includes(own.kind) || own.kind === 'source-limited')
  // Nothing received and the Log not read: that is the whole screen, with no count, tab or control over nothing.
  const blank = allRows.length === 0 && !aged && (own.kind === 'disconnected' || own.kind === 'credential-failure')
  // Every Log in view was read whole and names no task: one screen says how to start, until a task is seen.
  const unstarted =
    allRows.length === 0 &&
    !aged &&
    own.kind === 'empty' &&
    Object.values(state.repositories).every((repo) => repo.status.holdsNoTask === true)
  const { paused: motionPaused } = useMotion()
  const [selection, setSelection] = useState<{ repository: string; task: number; open: boolean } | null>(null)
  const drawerTrigger = useRef<HTMLButtonElement>(null)
  // With nothing at work the board is one quiet screen, until someone asks for the whole of it.
  const [whole, setWhole] = useState(false)
  // The screen never swaps under an open task: what was drawn stays until its drawer closes.
  const [calmHeld, setCalmHeld] = useState(false)
  const calm = selection?.open === true ? calmHeld : quietScreen && quiet && !compact && !whole && shown === null
  // adjusted while rendering, React's own pattern for state that follows other state
  if (calm !== calmHeld) setCalmHeld(calm)
  const open = useCallback(
    (repository: string, task: number, button: HTMLButtonElement) => {
      drawerTrigger.current = button
      // whoever opens a task from the whole board keeps the whole board, so the row they came from is there on return
      if (!calm) setWhole(true)
      setSelection({ repository, task, open: true })
    },
    [calm]
  )
  const clock = useMemo(() => ({ now, ages }), [now, ages])
  const merged = mergedOf(Object.values(state.repositories), finished, links)
  const waiting = allRows.filter(({ task }) => task.state !== 'merged' && task.state !== 'closed')
  const selectedRepository = selection ? full.repositories[selection.repository] : undefined
  const selectedTask = selection ? selectedRepository?.tasks[selection.task] : undefined

  return (
    <section
      className='flex flex-1 flex-col bg-background lg:min-h-0'
      data-board-status={status.kind}
      data-motion={motionPaused ? 'paused' : 'running'}
    >
      {/* The board scrolls on its own under the header on a wide screen; a phone scrolls the page. */}
      {reading ? <ReadingLog label='Reading the Log' /> : null}
      {blank ? (
        <StatePanel
          state={PANEL_STATES[own.kind]}
          mark={<UnreadMark />}
          level={2}
          title={own.kind === 'credential-failure' ? 'The Log refused the read credential' : 'The Log cannot be read'}
          {...reconnect}
          retryLabel='Reconnect'
          data-board-empty={own.kind}
        >
          {full.phase === 'open' ? own.detail : full.phase === 'failed' ? 'Reconnecting stopped.' : 'Reconnecting.'}
        </StatePanel>
      ) : null}
      <KeepPlace
        hidden={reading || blank}
        pending={reconnect.retrying}
        role='group'
        aria-label='Board'
        className='@container/board flex min-w-0 flex-col gap-2 p-2 lg:gap-4 lg:px-7 lg:pt-5 lg:pb-7'
        data-board-part='board'
        data-unlit=''
      >
        {unstarted ? <FirstTask /> : null}
        {/* one bar: the counts and, at its right, the views and the live feed */}
        {unstarted || calm ? null : (
          <StateCounts
            counts={counted ? counts : null}
            picked={shown}
            onPickedChange={setShown}
            tools={
              <>
                {narrow || compact ? null : (
                  <ToggleGroup
                    type='single'
                    variant='outline'
                    size='sm'
                    aria-label='Board view'
                    value={view}
                    onValueChange={(next) => setView(next as BoardView)}
                  >
                    {(Object.keys(BOARD_VIEWS) as BoardView[]).map((name) => {
                      const Icon = BOARD_VIEW_ICONS[name]
                      return (
                        <ToggleGroupItem
                          key={name}
                          value={name}
                          aria-label={`${BOARD_VIEWS[name]} view`}
                          title={`${BOARD_VIEWS[name]} view`}
                        >
                          <Icon aria-hidden />
                        </ToggleGroupItem>
                      )
                    })}
                  </ToggleGroup>
                )}
                <Toggle
                  variant='outline'
                  pressed={feedOpen}
                  onPressedChange={setFeedOpen}
                  aria-label={feedOpen ? 'Close the live feed' : 'Open the live feed'}
                  title={feedOpen ? 'Close the live feed' : 'Terminal'}
                  data-board-control='feed'
                  size='icon-touch'
                >
                  <SquareTerminal aria-hidden />
                </Toggle>
              </>
            }
          />
        )}
        <ConnectionNotice
          floating
          status={status}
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
        {unstarted ? null : calm ? (
          <QuietBoard
            status={aged ? 'aged-off' : own.kind}
            now={now}
            site={site}
            statisticsHref={statisticsHref}
            findingsHref={findingsHref}
            proposalsHref={proposalsHref}
            merged={merged}
            waitingTotal={waiting.length}
            onShowAll={() => setWhole(true)}
            waiting={
              <ClockContext.Provider value={clock}>
                <ul aria-label='Tasks' className='flex flex-col gap-2' data-board-part='list'>
                  {waiting.slice(0, WAITING_SHOWN).map(({ repository, task }) => (
                    <LineRow
                      key={`${repository.id}:${task.task}`}
                      task={task}
                      repositoryId={repository.id}
                      repository={repositoryName(repository)}
                      selected={selection?.open === true && selectedRepository === repository && selectedTask === task}
                      animated={!motionPaused}
                      compact
                      onOpen={open}
                    />
                  ))}
                </ul>
              </ClockContext.Provider>
            }
          />
        ) : (
          // the console view draws its own two containers, so nothing wraps them both
          <ViewFrame bare={view === 'console' && rows.length > 0}>
            <Heading level={2} className='sr-only'>
              Tasks
            </Heading>
            {rows.length === 0 ? (
              <FrameSurface className='flex flex-col'>
                <div className='flex flex-1 flex-col' data-board-part='list'>
                  {quiet ? (
                    <div role='status' data-board-empty={aged ? 'aged-off' : own.kind} className='flex flex-1 flex-col'>
                      <Listening title={empty.title} text={empty.text} />
                    </div>
                  ) : (
                    <StatePanel
                      state={aged ? 'empty' : PANEL_STATES[own.kind]}
                      title={empty.title}
                      // the connection notice above speaks a failure; this panel only says what it leaves here
                      role='status'
                      data-board-empty={aged ? 'aged-off' : own.kind}
                    >
                      {empty.text}
                    </StatePanel>
                  )}
                </div>
              </FrameSurface>
            ) : (
              <ClockContext.Provider value={clock}>
                {view === 'clock' ? (
                  <ClockView
                    rows={rows.map(({ repository, task }) => ({
                      repositoryId: repository.id,
                      repository: repositoryName(repository),
                      task
                    }))}
                    now={now}
                    animated={!motionPaused}
                    onOpen={open}
                  />
                ) : view === 'console' ? (
                  <ConsoleView
                    rows={rows.map(({ repository, task }) => ({
                      repositoryId: repository.id,
                      repository: repositoryName(repository),
                      task
                    }))}
                    now={now}
                    links={links}
                    animated={!motionPaused}
                    onOpen={open}
                  />
                ) : (
                  <ul aria-label='Tasks' className='flex flex-col gap-2' data-board-part='list'>
                    {rows.map(({ repository, task }) => (
                      <LineRow
                        key={`${repository.id}:${task.task}`}
                        task={task}
                        repositoryId={repository.id}
                        repository={repositoryName(repository)}
                        selected={
                          selection?.open === true && selectedRepository === repository && selectedTask === task
                        }
                        animated={!motionPaused}
                        compact={compact}
                        onOpen={open}
                      />
                    ))}
                  </ul>
                )}
              </ClockContext.Provider>
            )}
          </ViewFrame>
        )}
        {/* the tasks on the board may all be over or stuck: the room under them says the Log is being listened to */}
        {!calm && quiet && !compact && allRows.length > 0 ? <Listening /> : null}
      </KeepPlace>
      <Sheet open={feedOpen} onOpenChange={setFeedOpen}>
        <SheetContent
          within='content'
          data-unlit=''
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
