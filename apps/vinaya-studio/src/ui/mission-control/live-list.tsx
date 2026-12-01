'use client'

import {
  Badge,
  type BadgeProps,
  Button,
  Card,
  Heading,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Toggle
} from '@vinaya/ui'
import { useEffect, useState } from 'react'
import type { MissionControlState, RepositoryState } from '@/lib/mission-control-connection'
import { TASK_STATE_NAMES, type TaskStateName, type TaskView } from '@/lib/mission-control-protocol'
import { type UseMissionControlOptions, useMissionControl } from '@/lib/use-mission-control'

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

const STATE_LABELS: Record<TaskStateName, string> = {
  needs_you: 'Needs you',
  presumed_dead: 'Presumed dead',
  stopped_itself: 'Stopped itself',
  needs_a_look: 'Needs a look',
  running: 'Running',
  ready_to_merge: 'Ready to merge',
  merged: 'Merged',
  closed: 'Closed'
}

const STATE_VARIANTS: Record<TaskStateName, BadgeProps['variant']> = {
  needs_you: 'default',
  presumed_dead: 'destructive',
  stopped_itself: 'secondary',
  needs_a_look: 'outline',
  running: 'label',
  ready_to_merge: 'outline',
  merged: 'secondary',
  closed: 'secondary'
}

const COLUMNS = ['Repository', 'Task', 'State', 'Now', 'Who', 'Pull request', 'Last sign'] as const

/** The upstream says its credential was refused or missing. The protocol carries the source's own words, not a code. */
const CREDENTIAL_WORDS = /credential|unauthori[sz]ed|forbidden|\b40[13]\b/i

type RepositoryStanding = BoardStatusKind

function repositoryName(repo: RepositoryState): string {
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

type Row = { repository: RepositoryState; task: TaskView }

/** The server's order: by state rank, then by task number; repositories keep their launch order within that. */
function orderedRows(state: MissionControlState): Row[] {
  const rows: Row[] = []
  for (const repository of Object.values(state.repositories)) {
    for (const task of Object.values(repository.tasks)) rows.push({ repository, task })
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

type Pulse = { tone: 'live' | 'working' | 'down' | 'idle'; text: string }

/** The header's one line about the link. An open socket alone is never called live: the Log's own standing decides. */
function pulseOf(state: MissionControlState, status: BoardStatus): Pulse {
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

const DOT_CLASSES: Record<Pulse['tone'], string> = {
  live: 'bg-success',
  working: 'bg-warning',
  down: 'bg-destructive',
  idle: 'bg-muted-foreground'
}

export type LiveListProps = {
  state: MissionControlState
  /** The page's local clock, for ages. */
  now: number
  onRetry?: () => void
}

/** The presentational list: the projected picture in, rows out. */
export function LiveList({ state, now, onRetry }: LiveListProps) {
  const status = boardStatus(state)
  const repos = Object.values(state.repositories)
  const rows = orderedRows(state)
  const names = repos.map(repositoryName)
  const counts = stateCounts(rows)
  const chips = waitingChips(state)
  const pulse = pulseOf(state, status)
  const [motionPaused, setMotionPaused] = useState(false)
  const [focused, setFocused] = useState<string | null>(null)

  useEffect(() => {
    if (focused === null) return
    const [repository, task] = focused.split(':')
    const row = document.querySelector(`[data-task-row][data-repository="${repository}"][data-task="${task}"]`)
    if (row && 'scrollIntoView' in row) (row as HTMLElement).scrollIntoView({ block: 'nearest' })
  }, [focused])

  return (
    <section
      className='flex flex-col gap-6'
      data-board-status={status.kind}
      data-motion={motionPaused ? 'paused' : 'running'}
    >
      <header className='flex flex-wrap items-baseline justify-between gap-4'>
        <Heading level={1} size='2xl'>
          Mission Control
        </Heading>
        <div className='flex flex-wrap items-center gap-6'>
          <div className='flex gap-2'>
            <Text as='span' size='sm' tone='muted'>
              Repository
            </Text>
            <Text as='span' size='sm' family='mono' data-board-field='repository'>
              {names.length === 0 ? 'unknown' : names.join(', ')}
            </Text>
          </div>
          <div className='flex gap-2'>
            <Text as='span' size='sm' tone='muted'>
              Branch
            </Text>
            <Text as='span' size='sm' family='mono' data-board-field='branch'>
              {repos.length === 0 ? 'unknown' : repos.map((r) => r.branch ?? 'unknown').join(', ')}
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
          <div className='flex items-center gap-2' role='status' data-board-field='pulse' data-pulse={pulse.tone}>
            <span
              aria-hidden
              className={`size-2 rounded-full ${DOT_CLASSES[pulse.tone]}`}
              data-board-dot={pulse.tone}
            />
            <Text as='span' size='sm' family='mono' data-board-field='pulse-text'>
              {pulse.text}
            </Text>
          </div>
        </div>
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
                  {repos.length > 1 ? `${repositoryName(row.repository)} ` : ''}#{row.task.task}{' '}
                  {row.task.title ?? 'Title not recorded'}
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
        <Table aria-label='Tasks'>
          <TableHeader>
            <TableRow>
              {COLUMNS.map((column) => (
                <TableHead key={column}>{column}</TableHead>
              ))}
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
                  <TableCell>
                    <Text as='span' size='sm' family='mono'>
                      {repositoryName(repository)}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as='span' size='sm' data-cell='task'>
                      #{task.task} {task.title ?? 'Title not recorded'}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Badge size='xs' variant={STATE_VARIANTS[task.state]} data-cell='state'>
                      {STATE_LABELS[task.state]}
                    </Badge>
                    {task.amber ? (
                      <Text as='span' size='xs' tone='muted' data-cell='quiet'>
                        {' '}
                        quiet
                      </Text>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Text as='span' size='sm' data-cell='now'>
                      {task.nowLine || 'unknown'}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as='span' size='sm' family='mono' data-cell='who'>
                      {task.whoActs || 'unknown'} / {task.model ?? 'model unknown'}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as='span' size='sm' family='mono' data-cell='pr'>
                      {task.pr === null ? 'unknown' : `#${task.pr}`}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as='span' size='sm' tone='muted' data-cell='last-sign'>
                      {ageText(now, task.lastSign)}
                    </Text>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
    </section>
  )
}

/** The connected list: the page's one subscription to the live route. */
export function MissionControlLiveList(options: UseMissionControlOptions) {
  const { state, now, retry } = useMissionControl(options)
  return <LiveList state={state} now={now} onRetry={retry} />
}
