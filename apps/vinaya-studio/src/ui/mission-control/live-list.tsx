'use client'

import {
  ActivityGlyph,
  type ActivityGlyphMark,
  Badge,
  Button,
  Card,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  NextLink,
  PullRequestIcon,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TaskStateIcon,
  Text,
  Toggle
} from '@vinaya/ui'
import { Check, ChevronRight, Hand, TriangleAlert, X } from 'lucide-react'
import { useSearchParams } from 'next/navigation'
import { type ReactNode, type UIEvent, useEffect, useRef, useState } from 'react'
import type { MissionControlState, RepositoryState } from '@/lib/mission-control-connection'
import {
  type NarrationKindName,
  type RoundView,
  STORY_PER_TASK_MAX,
  type StoryEntryView,
  TASK_STATE_NAMES,
  type TaskStateName,
  type TaskView
} from '@/lib/mission-control-protocol'
import { REPOSITORY_PARAM } from '@/ui/header/screens'
import { useSharedMissionControl } from './connection-provider'

/**
 * Mission Control's minimal live task list. It shows what the server projected and never works a task's state out
 * itself: the state label, the amber flag and the line of what is happening all arrive on the task. The page only
 * orders rows by the state's rank, shows ages against its own clock, and says honestly how much it knows.
 */

export type BoardStatusKind =
  | 'connecting'
  | 'catching-up'
  | 'live'
  | 'disconnected'
  | 'source-limited'
  | 'credential-failure'
  | 'empty'

export type BoardStatus = { kind: BoardStatusKind; label: string; detail: string }

const COLUMNS = ['State', 'Task', 'Rounds', 'Pull request', 'Now', 'Last sign'] as const

/** A merged or closed task stays this long after the loop's record of the end, then leaves the board. */
export const CHANGE_STAYS_MS = 60 * 60_000

/** The widest a title column grows, in characters. A longer title ends in an ellipsis and shows in full on hover. */
export const TITLE_MAX_CH = 40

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

/** The recorded title, or the word "Task" for a run that recorded none. */
function titleOf(task: TaskView): string {
  return task.title ?? TASK_WORD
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
      return { kind, label: 'Disconnected', detail: `The picture below may be out of date.${why}` }
    case 'source-limited':
      return { kind, label: 'Source-limited', detail: `Live, but the Log source cannot vouch for everything.${why}` }
    case 'credential-failure':
      return { kind, label: 'Credential refused', detail: `The Log refused the read credential.${why}` }
    case 'empty':
      return { kind, label: 'Live, no tasks', detail: 'The Log was read in full and holds no tasks.' }
  }
}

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

/** How long ago, against the page's clock. A sign that was never recorded reads as unknown, not as zero. */
export function ageText(now: number, lastSign: number): string {
  if (!Number.isFinite(lastSign) || lastSign <= 0) return 'unknown'
  const seconds = Math.max(0, Math.floor((now - lastSign) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** `<word> <age>` for a state that counts from a known time; an unknown time reads `<word> unknown`, never zero. */
function sinceText(now: number, word: string, since: number | null | undefined): string {
  return `${word} ${waitText(now, since ?? null)}`
}

/** What the last-sign cell says, by the task's state, from the times the task view carries. */
export function lastSignText(now: number, task: TaskView): string {
  switch (task.state) {
    case 'needs_you':
      return sinceText(now, 'waiting', task.attentionSince)
    case 'presumed_dead':
      return sinceText(now, 'silent', task.lastSign)
    case 'ready_to_merge':
      return sinceText(now, 'ready', task.readyAt)
    case 'merged':
      return sinceText(now, 'merged', task.prStateSince)
    case 'closed':
      return sinceText(now, 'closed', task.prStateSince)
    case 'running':
    case 'stopped_itself':
    case 'needs_a_look':
      return ageText(now, task.lastSign)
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

function RecordedTask({ task, repository }: Row) {
  const title = titleOf(task)
  const { trackerUrl, group, milestone } = task
  const sources = task.sources ?? []
  const hasStartDetails = trackerUrl || group || milestone || sources.length > 0

  return (
    <>
      <Text as='span' size='sm' className='truncate' title={title} data-cell='title'>
        {trackerUrl ? (
          <NextLink href={trackerUrl} variant='link' target='_blank' rel='noopener noreferrer' prefetch={false}>
            {title}
          </NextLink>
        ) : (
          title
        )}
      </Text>
      <Text as='span' size='xs' tone='muted' family='mono' className='truncate' data-cell='label'>
        {repositoryName(repository)} · #{task.task} · {task.model ?? 'model unknown'} ·{' '}
        {task.machine ?? 'machine unknown'}
      </Text>
      {hasStartDetails ? (
        <>
          <Text as='span' size='xs' tone='muted'>
            As recorded at the run's start
          </Text>
          {group ? (
            <Text as='span' size='xs' tone='muted' className='wrap-anywhere'>
              Group {group}
            </Text>
          ) : null}
          {milestone ? (
            <Text as='span' size='xs' tone='muted' className='wrap-anywhere'>
              Milestone {milestone}
            </Text>
          ) : null}
          {sources.length > 0 ? (
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button variant='outline' size='sm'>
                  Sources ({sources.length})
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className='flex flex-col gap-1 pt-1'>
                  {sources.map((source, index) => (
                    <li key={index}>
                      <Text as='span' size='xs' family='mono' className='wrap-anywhere'>
                        {source}
                      </Text>
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          ) : null}
        </>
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

function emptyText(status: BoardStatus): string {
  switch (status.kind) {
    case 'empty':
      return 'No tasks in this Log.'
    case 'connecting':
      return 'Connecting; no tasks received yet.'
    case 'catching-up':
      return 'Catching up; no tasks received yet.'
    case 'disconnected':
      return 'Disconnected; no tasks received.'
    case 'credential-failure':
      return 'The Log refused the read credential; no tasks received.'
    case 'source-limited':
      return 'No tasks received, and the Log source cannot vouch that there are none.'
    case 'live':
      return 'No tasks received.'
  }
}

/** The six counts the board leads with, in the product's order. Merged and closed have no count. */
export const COUNT_STATES = [
  'needs_you',
  'running',
  'stopped_itself',
  'presumed_dead',
  'needs_a_look',
  'ready_to_merge'
] as const satisfies readonly TaskStateName[]

const COUNT_LABELS: Record<(typeof COUNT_STATES)[number], string> = {
  needs_you: 'need you',
  running: 'running',
  stopped_itself: 'stopped itself',
  presumed_dead: 'presumed dead',
  needs_a_look: 'needs a look',
  ready_to_merge: 'ready to merge'
}

/** Counts of the server's states as they arrive; the page never works a state out. */
function stateCounts(rows: Row[]): Record<(typeof COUNT_STATES)[number], number> {
  const counts = { needs_you: 0, running: 0, stopped_itself: 0, presumed_dead: 0, needs_a_look: 0, ready_to_merge: 0 }
  for (const { task } of rows) {
    if ((COUNT_STATES as readonly string[]).includes(task.state)) counts[task.state as keyof typeof counts] += 1
  }
  return counts
}

/** The states in which a person has to act: a ruling owed, presumed dead, stopped itself. "Needs a look" has no chip. */
const CHIP_STATES: readonly TaskStateName[] = ['needs_you', 'presumed_dead', 'stopped_itself']

type Chip = { key: string; row: Row; since: number | null }

/** Oldest wait first; an unknown start goes after every known one; ties keep repository launch order, then task number. */
function waitingChips(state: MissionControlState): Chip[] {
  const chips: (Chip & { order: number })[] = []
  Object.values(state.repositories).forEach((repository, order) => {
    for (const task of Object.values(repository.tasks)) {
      if (!CHIP_STATES.includes(task.state)) continue
      chips.push({ key: `${repository.id}:${task.task}`, row: { repository, task }, since: task.attentionSince, order })
    }
  })
  return chips.sort((a, b) => {
    if (a.since !== null && b.since !== null && a.since !== b.since) return a.since - b.since
    if ((a.since === null) !== (b.since === null)) return a.since === null ? 1 : -1
    return a.order - b.order || a.row.task.task - b.row.task.task
  })
}

/** How long a task has waited for a person, against the page's clock; unknown when the start was not recorded. */
export function waitText(now: number, since: number | null): string {
  if (since === null || !Number.isFinite(since) || since <= 0) return 'unknown'
  return ageText(now, since).replace(' ago', '')
}

/** The time of the last update, in UTC so the same instant reads the same on every page. */
export function updateTimeText(at: number | null): string {
  if (at === null || !Number.isFinite(at)) return 'unknown'
  return `${new Date(at).toISOString().slice(11, 19)} UTC`
}

export type Pulse = { tone: 'live' | 'working' | 'down' | 'idle'; text: string }

/** The header's one line about the link. An open socket alone is never called live: the Log's own standing decides. */
export function pulseOf(state: MissionControlState, status: BoardStatus): Pulse {
  const last = `last update ${updateTimeText(state.lastUpdateAt)}`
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
      return { tone: 'working', text: `live, source-limited · ${last}` }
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

/** Three round columns fit; the rest scroll sideways. */
const ROUND_COLUMN_CLASS = 'flex w-28 shrink-0 items-center justify-center gap-1'
const ROUNDS_SCROLL_CLASS = 'flex w-[21rem] overflow-x-auto [scrollbar-width:none]'

function roundNumbers(last: number): number[] {
  return Array.from({ length: last }, (_, i) => i + 1)
}

/** Amber when the server says the task has been quiet too long, red when it presumes the loop dead; never counted here. */
function lastSignTone(task: TaskView): 'amber' | 'red' | 'none' {
  if (task.state === 'presumed_dead') return 'red'
  return task.amber ? 'amber' : 'none'
}

function lastSignClass(task: TaskView): string {
  const tone = lastSignTone(task)
  return tone === 'red' ? 'text-destructive' : tone === 'amber' ? 'text-warning' : ''
}

/** One round's seats as hexagons, each in the state the record reading gave it. A round the task never reached is empty. */
function RoundColumn({ round, animated }: { round: RoundView | undefined; animated: boolean }) {
  return (
    <div className={ROUND_COLUMN_CLASS} data-round-cell={round?.n}>
      {round?.seats.map((s) => (
        <ActivityGlyph key={s.seat} mark={seatMark(s.seat)} state={s.state} seat={s.seat} animated={animated} />
      ))}
    </div>
  )
}

/** The feed's marks. A line shows exactly one; a person-needed line shows the raised hand whatever its kind. */
export type FeedMarkName = 'chevron' | 'tick' | 'cross' | 'warning' | 'person'

const FEED_MARK_LABELS: Record<FeedMarkName, string> = {
  chevron: 'Progress',
  tick: 'Done',
  cross: 'Failed',
  warning: 'Warning',
  person: 'Needs a person'
}

/** The mark by the line's narration kind and the server's person-needed flag. The page words nothing itself. */
export function feedMarkOf(entry: Pick<StoryEntryView, 'kind' | 'personNeeded'>): FeedMarkName {
  if (entry.personNeeded) return 'person'
  const kind: NarrationKindName = entry.kind
  switch (kind) {
    case 'done':
      return 'tick'
    case 'failed':
      return 'cross'
    case 'waiting':
    case 'paused':
    case 'blocked':
      return 'warning'
    case 'starting':
    case 'working':
    case 'information':
      return 'chevron'
  }
}

function FeedMark({ mark }: { mark: FeedMarkName }): ReactNode {
  const props = { 'aria-hidden': true, className: 'size-4' } as const
  switch (mark) {
    case 'chevron':
      return <ChevronRight {...props} className='size-4 text-muted-foreground' />
    case 'tick':
      return <Check {...props} className='size-4 text-success' />
    case 'cross':
      return <X {...props} className='size-4 text-destructive' />
    case 'warning':
      return <TriangleAlert {...props} className='size-4 text-warning' />
    case 'person':
      return <Hand {...props} className='size-4 text-warning' />
  }
}

export type FeedView = 'following' | 'attention'

export type FeedLine = {
  /** The line's identity: repository, task and the story entry's opaque identity. Never its text. */
  key: string
  entry: StoryEntryView
  task: TaskView
  repository: RepositoryState
  mark: FeedMarkName
}

/** A line the Attention view keeps: a warning or a person-needed line. */
export function isAttentionLine(line: Pick<FeedLine, 'mark'>): boolean {
  return line.mark === 'warning' || line.mark === 'person'
}

/**
 * Every task's story lines in one list, oldest first, so the newest is last. A line is known by its identity, so a
 * snapshot that carries it again adds nothing. A line with no recorded time keeps its place after the task's
 * previous line.
 */
export function feedLines(state: MissionControlState): FeedLine[] {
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

/** Whether the feed starts mid-history: a repository declares a limit, or a task's story is at its bound. */
function feedIsPartial(state: MissionControlState): boolean {
  return Object.values(state.repositories).some(
    (repository) =>
      repository.coverage.limits.length > 0 ||
      Object.values(repository.tasks).some((task) => task.story.length >= STORY_PER_TASK_MAX)
  )
}

/** The reader is at the newest line when the feed is within a line's height of its end. */
const FEED_BOTTOM_SLACK_PX = 8

const FEED_VIEW_LABELS: Record<FeedView, string> = { following: 'Following', attention: 'Attention only' }

function Feed({ state }: { state: MissionControlState }) {
  const [view, setView] = useState<FeedView>('following')
  const [following, setFollowing] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const all = feedLines(state)
  const taskCount = Object.values(state.repositories).reduce(
    (n, repository) => n + Object.keys(repository.tasks).length,
    0
  )
  const lines = view === 'attention' ? all.filter(isAttentionLine) : all
  const newest = lines[lines.length - 1]?.key ?? null

  // The newest line stays in view while the reader has not scrolled up.
  useEffect(() => {
    const el = scrollRef.current
    if (following && el) el.scrollTop = el.scrollHeight
  }, [following, newest, view])

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= FEED_BOTTOM_SLACK_PX
    setFollowing(atEnd)
  }

  return (
    <Card variant='flat' aria-label='Live feed' data-board-part='feed' className='flex flex-col gap-2 px-4 py-3'>
      <Text as='span' size='sm' family='mono' weight='semibold' data-feed-part='head'>
        LIVE · {taskCount} {taskCount === 1 ? 'task' : 'tasks'}
      </Text>
      <div className='flex flex-wrap items-center gap-2' role='group' aria-label='Feed view'>
        {(Object.keys(FEED_VIEW_LABELS) as FeedView[]).map((name) => (
          <Toggle
            key={name}
            size='sm'
            variant='outline'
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
      </div>
      {feedIsPartial(state) ? (
        <Text as='p' size='sm' tone='muted' data-feed-notice='older-not-shown'>
          Older lines are not shown: the feed starts at the recent stretch the board read.
        </Text>
      ) : null}
      <div
        ref={scrollRef}
        role='log'
        aria-label='Feed lines'
        onScroll={onScroll}
        className='flex max-h-72 flex-col gap-1 overflow-y-auto'
        data-feed-lines=''
        data-feed-view-name={view}
        data-following={following ? 'true' : 'false'}
      >
        {lines.length === 0 ? (
          <Text as='span' size='sm' tone='muted' data-feed-empty=''>
            {view === 'attention' ? 'Nothing needs attention.' : 'No story lines yet.'}
          </Text>
        ) : (
          lines.map((line) => (
            <div
              key={line.key}
              className='flex flex-wrap items-baseline gap-x-3 gap-y-0.5'
              data-feed-line={line.key}
              data-feed-mark={line.mark}
            >
              <Text as='span' size='xs' tone='muted' family='mono' data-feed-part='time'>
                {updateTimeText(line.entry.at)}
              </Text>
              <Text as='span' size='xs' tone='muted' family='mono' data-feed-part='task'>
                {repositoryName(line.repository)} · #{line.task.task}
              </Text>
              <span
                role='img'
                aria-label={FEED_MARK_LABELS[line.mark]}
                title={FEED_MARK_LABELS[line.mark]}
                className='inline-flex size-4 items-center self-center'
              >
                <FeedMark mark={line.mark} />
              </span>
              <Text as='span' size='sm' data-feed-part='text'>
                {line.entry.text}
              </Text>
              {line.entry.personNeeded && line.entry.command ? (
                <Text as='span' size='xs' family='mono' data-feed-part='command'>
                  {line.entry.command}
                </Text>
              ) : null}
            </div>
          ))
        )}
      </div>
    </Card>
  )
}

export type LiveListProps = {
  state: MissionControlState
  /** The header's chosen repository (`owner/repo`); `null` or absent shows every repository. */
  repository?: string | null
  /** The page's local clock, for ages. */
  now: number
  onRetry?: () => void
}

/** The presentational list: the projected picture in, rows out. */
export function LiveList({ state: full, repository: chosen = null, now, onRetry }: LiveListProps) {
  const status = boardStatus(full)
  const repos = Object.values(full.repositories)
  const state = filterByRepository(full, chosen)
  const rows = orderedRows(state, now)
  const names = repos.map(repositoryName)
  const lastRound = Math.max(0, ...rows.flatMap(({ task }) => task.rounds.map((r) => r.n)))
  const titleWidth = Math.min(TITLE_MAX_CH, Math.max(TASK_WORD.length, ...rows.map(({ task }) => titleOf(task).length)))
  const listRef = useRef<HTMLDivElement>(null)
  const counts = stateCounts(rows)
  const chips = waitingChips(state)
  const [motionPaused, setMotionPaused] = useState(false)
  const [focused, setFocused] = useState<string | null>(null)

  useEffect(() => {
    if (focused === null) return
    const [repository, task] = focused.split(':')
    const row = document.querySelector(`[data-task-row][data-repository="${repository}"][data-task="${task}"]`)
    if (row && 'scrollIntoView' in row) (row as HTMLElement).scrollIntoView({ block: 'nearest' })
  }, [focused])

  // The newest round comes into view when a round is added; the identity columns stay where they are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new round is the trigger, not a value read inside
  useEffect(() => {
    for (const el of listRef.current?.querySelectorAll<HTMLElement>('[data-rounds-scroll]') ?? []) {
      el.scrollLeft = el.scrollWidth
    }
  }, [lastRound])

  // Every row's rounds scroll as one, so the R1, R2 headers stay over their columns.
  const syncRounds = (event: UIEvent<HTMLDivElement>) => {
    const source = event.target as HTMLElement
    if (!source.hasAttribute('data-rounds-scroll')) return
    for (const el of listRef.current?.querySelectorAll<HTMLElement>('[data-rounds-scroll]') ?? []) {
      if (el !== source && el.scrollLeft !== source.scrollLeft) el.scrollLeft = source.scrollLeft
    }
  }

  return (
    <section
      className='flex flex-col gap-6'
      data-board-status={status.kind}
      data-motion={motionPaused ? 'paused' : 'running'}
    >
      <header className='flex flex-wrap items-center justify-between gap-4'>
        <div className='flex gap-2'>
          <Text as='span' size='sm' tone='muted'>
            Repository
          </Text>
          <Text as='span' size='sm' family='mono' data-board-field='repository'>
            {names.length === 0 ? 'unknown' : names.join(', ')}
          </Text>
        </div>
        <Toggle
          size='sm'
          variant='outline'
          pressed={motionPaused}
          onPressedChange={setMotionPaused}
          data-board-control='pause-motion'
        >
          Pause motion
        </Toggle>
      </header>
      <div className='flex flex-wrap gap-3' role='group' aria-label='Counts' data-board-part='counts'>
        {COUNT_STATES.map((name) => {
          const count = counts[name]
          const bright = name === 'needs_you' && count > 0
          return (
            <Badge
              key={name}
              size='xl'
              variant={bright ? 'default' : name === 'needs_you' ? 'secondary' : 'outline'}
              data-count={name}
              data-bright={bright ? '' : undefined}
              className='flex-col gap-0'
            >
              <span data-count-value=''>{count}</span>
              <span className='text-xs font-normal'>{COUNT_LABELS[name]}</span>
            </Badge>
          )
        })}
      </div>
      {chips.length > 0 ? (
        <Card
          variant='flat'
          aria-label='Waiting on you'
          data-board-part='waiting'
          className='flex flex-col gap-2 px-4 py-3'
        >
          <Text as='span' size='sm' tone='muted'>
            Waiting on you
          </Text>
          <div className='flex flex-wrap gap-2'>
            {chips.map(({ key, row, since }) => (
              <Button
                key={key}
                size='sm'
                variant='outline'
                data-chip={key}
                data-chip-state={row.task.state}
                onClick={() => setFocused(key)}
              >
                <span data-chip-part='task'>
                  {repositoryName(row.repository)} · #{row.task.task} {row.task.title ?? 'Title not recorded'}
                </span>
                <span data-chip-part='reason'>{row.task.reason ?? 'reason not recorded'}</span>
                <span data-chip-part='wait'>waiting {waitText(now, since)}</span>
              </Button>
            ))}
          </div>
        </Card>
      ) : null}
      <Card variant='flat' aria-label='Connection' data-board-part='status' className='flex flex-col gap-2 px-4 py-3'>
        <div className='flex flex-wrap items-center gap-3'>
          <Badge size='xs' variant='outline' data-board-badge={status.kind}>
            {status.label}
          </Badge>
          <Text as='span' size='sm' tone='muted' data-board-detail>
            {status.detail}
          </Text>
          {state.phase === 'failed' && onRetry ? (
            <Button size='sm' variant='outline' onClick={onRetry}>
              Reconnect
            </Button>
          ) : null}
        </div>
        {repos.map((repo) => {
          const standing = standingOf(repo)
          const limits = repo.coverage.limits.map((l) => l.detail)
          return (
            <Text key={repo.id} as='p' size='sm' tone='muted' data-repository-status={repo.id} data-standing={standing}>
              {repositoryName(repo)}: {describe(standing, [repo]).label.toLowerCase()}
              {limits.length > 0 ? ` (${limits.join('; ')})` : ''}
            </Text>
          )
        })}
      </Card>
      <Card variant='flat' data-board-part='list'>
        <div ref={listRef} onScrollCapture={syncRounds}>
          <Table aria-label='Tasks'>
            <TableHeader>
              <TableRow>
                {COLUMNS.map((column) =>
                  column === 'Rounds' ? (
                    <TableHead key={column}>
                      <div className={ROUNDS_SCROLL_CLASS} data-rounds-scroll='' data-rounds-head=''>
                        {roundNumbers(lastRound).map((n) => (
                          <span key={n} className={ROUND_COLUMN_CLASS} data-round-head={n}>
                            R{n}
                          </span>
                        ))}
                        {lastRound === 0 ? <span className='text-xs'>Rounds</span> : null}
                      </div>
                    </TableHead>
                  ) : (
                    <TableHead key={column}>
                      {column === 'State' ? <span className='sr-only'>State</span> : column}
                    </TableHead>
                  )
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={COLUMNS.length}>
                    <Text size='sm' tone='muted' data-board-empty={status.kind}>
                      {emptyText(status)}
                    </Text>
                  </TableCell>
                </TableRow>
              ) : (
                rows.map(({ repository, task }) => (
                  <TableRow
                    key={`${repository.id}:${task.task}`}
                    data-task-row=''
                    data-repository={repository.id}
                    data-task={task.task}
                    data-state={task.state}
                    data-focused={focused === `${repository.id}:${task.task}` ? '' : undefined}
                  >
                    <TableCell data-cell='state'>
                      <TaskStateIcon state={task.state} animated={!motionPaused} />
                    </TableCell>
                    <TableCell data-cell='task'>
                      <div className='flex flex-col gap-0.5' style={{ width: `${titleWidth}ch` }}>
                        <RecordedTask task={task} repository={repository} />
                      </div>
                    </TableCell>
                    <TableCell data-cell='rounds'>
                      <div className={ROUNDS_SCROLL_CLASS} data-rounds-scroll=''>
                        {roundNumbers(lastRound).map((n) => (
                          <RoundColumn key={n} round={task.rounds.find((r) => r.n === n)} animated={!motionPaused} />
                        ))}
                      </div>
                    </TableCell>
                    <TableCell data-cell='pr' data-pr={task.pr ?? undefined}>
                      <PullRequestIcon state={task.prState} />
                    </TableCell>
                    <TableCell>
                      <Text as='span' size='sm' data-cell='now'>
                        {task.nowLine || 'unknown'}
                      </Text>
                    </TableCell>
                    <TableCell>
                      <Text
                        as='span'
                        size='sm'
                        tone='muted'
                        className={lastSignClass(task)}
                        data-cell='last-sign'
                        data-last-sign-tone={lastSignTone(task)}
                      >
                        {lastSignText(now, task)}
                      </Text>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
      <Feed state={state} />
    </section>
  )
}

/** The connected list: the page's one subscription to the live route. */
export function MissionControlLiveList() {
  const { state, now, retry } = useSharedMissionControl()
  const chosen = useSearchParams()?.get(REPOSITORY_PARAM) || null
  return <LiveList state={state} repository={chosen} now={now} onRetry={retry} />
}
