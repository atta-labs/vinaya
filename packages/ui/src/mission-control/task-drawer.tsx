'use client'

import { classifyDocumentationSource } from '@attalabs/harness/issue-documentation'
import {
  Button,
  Card,
  Flex,
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TerminalCommand,
  Text,
  toneClasses
} from '../components'
import { cn } from '../lib/utils'
import { NextLink } from '../lib/next-link'
import { ArrowRight, ArrowUpRight, Check, ChevronRight, Hand, Minus, TriangleAlert, X } from 'lucide-react'
import { type RefObject, useMemo } from 'react'
import type { ReviewerView, StoryEntryView, TaskStateName, TaskView, TokensView } from '@vinaya/mission-control'
import type { MissionControlLinks } from '@vinaya/mission-control'
import { clockText, TaskTerminal, timeZoneOf } from './task-terminal'

export const PERSON_NEEDED_STATES: readonly TaskStateName[] = ['needs_you', 'presumed_dead', 'stopped_itself']

function durationText(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return 'unknown'
  const seconds = Math.max(0, Math.floor(ms / 1_000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

function elapsed(now: number, since: number | null | undefined): number | null {
  return since != null && Number.isFinite(since) && since > 0 ? Math.max(0, now - since) : null
}

/** How an age reads: its largest unit (`4m`), or down to the second (`4m 12s`), so it counts in sight. */
export type AgeDetail = 'unit' | 'seconds'

/** An age down to the second, its parts held together so a narrow cell never breaks a line inside it. */
function secondsText(ms: number | null): string {
  if (ms === null || ms < 60_000) return durationText(ms)
  const seconds = Math.floor(ms / 1_000)
  const two = (part: number) => String(part % 60).padStart(2, '0')
  const minutes = Math.floor(seconds / 60)
  const parts =
    minutes < 60
      ? [`${minutes}m`, `${two(seconds)}s`]
      : [`${Math.floor(minutes / 60)}h`, `${two(minutes)}m`, `${two(seconds)}s`]
  return parts.join('\u00a0')
}

export function waitText(now: number, since: number | null, detail: AgeDetail = 'unit'): string {
  const age = elapsed(now, since)
  return detail === 'seconds' ? secondsText(age) : durationText(age)
}

/** A recorded time as the clock in the served zone, followed by that zone's name; "unknown" when none was recorded. */
export function updateTimeText(at: number | null, timeZone?: string | null): string {
  const clock = clockText(at, timeZone)
  return clock === 'unknown' ? clock : `${clock} ${timeZoneOf(timeZone)}`
}

const STORY_MARKS = {
  chevron: { Icon: ChevronRight, label: 'Progress', className: 'size-4 text-muted-foreground' },
  tick: { Icon: Check, label: 'Done', className: 'size-4 text-success' },
  cross: { Icon: X, label: 'Failed', className: 'size-4 text-destructive' },
  warning: { Icon: TriangleAlert, label: 'Warning', className: 'size-4 text-warning' },
  person: { Icon: Hand, label: 'Needs a person', className: 'size-4 text-warning' }
}

export type FeedMarkName = keyof typeof STORY_MARKS

const MARK_BY_KIND: Record<StoryEntryView['kind'], FeedMarkName> = {
  starting: 'chevron',
  working: 'chevron',
  done: 'tick',
  failed: 'cross',
  waiting: 'warning',
  paused: 'warning',
  blocked: 'warning',
  information: 'chevron'
}

export function feedMarkOf(entry: Pick<StoryEntryView, 'kind' | 'personNeeded'>): FeedMarkName {
  return entry.personNeeded ? 'person' : MARK_BY_KIND[entry.kind]
}

export function StoryMark({ mark }: { mark: FeedMarkName }) {
  const { Icon, label, className } = STORY_MARKS[mark]
  return (
    <Flex as='span' role='img' aria-label={label} title={label} className='size-4 shrink-0 self-center'>
      <Icon aria-hidden className={className} />
    </Flex>
  )
}

function safeTrackerHref(value: TaskView['trackerUrl']): string | null {
  if (!value) return null
  const source = classifyDocumentationSource(value)
  if (source.kind !== 'url') return null
  try {
    const url = new URL(source.url)
    return url.username || url.password ? null : source.url
  } catch {
    return null
  }
}

/** A story line's ink, by its mark. */
const STORY_INK: Record<FeedMarkName, string> = {
  chevron: toneClasses.foreground,
  tick: toneClasses.success,
  cross: toneClasses.destructive,
  warning: toneClasses.warning,
  person: toneClasses.warning
}

function Story({ entries, timeZone }: { entries: StoryEntryView[]; timeZone?: string | null }) {
  if (entries.length === 0) return <Text tone='muted'>No story entries recorded.</Text>

  return (
    <div className='flex flex-col font-mono text-sm' data-story=''>
      {entries.map((entry) => {
        const mark = feedMarkOf(entry)
        return (
          <div
            key={entry.id}
            className='grid grid-cols-[70px_16px_minmax(0,1fr)_auto] items-baseline gap-2.5 border-b border-border py-2'
            data-story-line={entry.id}
          >
            <span className='text-muted-foreground' title={updateTimeText(entry.at, timeZone)}>
              {clockText(entry.at, timeZone)}
            </span>
            <StoryMark mark={mark} />
            <span className={cn('wrap-anywhere', STORY_INK[mark])}>{entry.text}</span>
            <span className='text-muted-foreground' title='Duration'>
              {entry.lengthMs == null ? '' : durationText(entry.lengthMs)}
            </span>
          </div>
        )
      })}
    </div>
  )
}

const VERDICTS = {
  approve: { ...STORY_MARKS.tick, label: 'Approved' },
  changes_requested: { ...STORY_MARKS.cross, label: 'Changes requested' },
  not_reviewed: { Icon: Minus, className: 'size-4 text-muted-foreground', label: 'Not reviewed' }
}

function ReviewerResult({ reviewer }: { reviewer: ReviewerView | undefined }) {
  if (!reviewer) return <span className='text-muted-foreground'>unknown</span>

  const { Icon, className, label } = VERDICTS[reviewer.outcome]
  const severities = reviewer.shared ? null : reviewer.findings?.severities
  const counts = Object.entries(severities ?? {})
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ')
  const ink =
    reviewer.outcome === 'approve'
      ? 'text-success'
      : reviewer.outcome === 'changes_requested'
        ? 'text-destructive'
        : 'text-muted-foreground'
  // One short line per cell: the verdict's icon and one word or count; the verdict, blocking total and severities are the hover.
  const short =
    reviewer.outcome === 'approve'
      ? 'approved'
      : reviewer.outcome === 'changes_requested'
        ? reviewer.blocking == null
          ? 'changes'
          : `${reviewer.blocking} blocking`
        : null
  const detail = [label, `blocking ${reviewer.blocking ?? 'unknown'}`, counts].filter(Boolean).join(' · ')
  return (
    <span className={cn('inline-flex min-w-0 max-w-full items-center gap-1.5 whitespace-nowrap', ink)} title={detail}>
      <Icon aria-label={label} className={cn(className, 'shrink-0 text-current')} />
      {short ? <span className='truncate'>{short}</span> : null}
    </span>
  )
}

function Rounds({ task }: { task: TaskView }) {
  if (task.rounds.length === 0) return <Text tone='muted'>No rounds recorded.</Text>

  const roles = new Set(task.reviewerRoles)
  for (const round of task.rounds) {
    for (const reviewer of round.reviewers) roles.add(reviewer.role)
    for (const { seat } of round.seats) {
      if (seat !== 'developer') roles.add(seat)
    }
  }
  const columns = [...roles]
  return (
    <Table variant='data' aria-label='Review rounds'>
      <TableHeader>
        <TableRow>
          <TableHead>Rnd</TableHead>
          <TableHead>Time</TableHead>
          <TableHead>Confid.</TableHead>
          {columns.map((role) => (
            <TableHead key={role} className='truncate'>
              {role}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {task.rounds.map((round) => (
          <TableRow key={round.n}>
            <TableHead scope='row'>R{round.n}</TableHead>
            <TableCell title={`started ${updateTimeText(round.startedAt, task.timeZone)}`}>
              {durationText(round.wallMs)}
            </TableCell>
            <TableCell>
              {round.confidence == null ? (
                <Text as='span' size='xs' tone='muted'>
                  —
                </Text>
              ) : (
                `${round.confidence}%`
              )}
            </TableCell>
            {columns.map((role) => (
              <TableCell key={role}>
                <ReviewerResult reviewer={round.reviewers.find((reviewer) => reviewer.role === role)} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

const tokenNumber = new Intl.NumberFormat('en-US')

function tokenText(tokens: TokensView): string {
  let known = false
  let partial = false
  let sum = 0
  for (const { input, output, unknownTurns } of Object.values(tokens)) {
    known ||= input != null || output != null
    partial ||= input == null || output == null || unknownTurns > 0
    sum += (input ?? 0) + (output ?? 0)
  }
  if (!known) return 'unknown'
  return tokenNumber.format(sum) + (partial ? '+' : '')
}

function Usage({ task, now }: { task: TaskView; now: number }) {
  const { state, attentionSince } = task
  const hasOpenWait = state !== 'running' && state !== 'merged' && state !== 'closed'
  const openWait = hasOpenWait ? elapsed(now, attentionSince) : 0
  const waited = task.waitedMs == null || openWait == null ? null : task.waitedMs + openWait
  const ended = task.state === 'ready_to_merge' || task.state === 'merged' || task.state === 'closed'
  const runEnd = task.readyAt ?? (ended ? null : now)
  const running = runEnd === null ? null : elapsed(runEnd, task.startedAt)
  const usage = [
    ['Running for', durationText(running)],
    ['Waited on you', durationText(waited)],
    ['Tokens', tokenText(task.tokens)]
  ]

  return (
    <div className='grid grid-cols-3 gap-2.5'>
      {usage.map(([label, value]) => (
        <Card key={label} variant='flat' className='flex flex-col gap-1.5 p-3'>
          <Text as='span' variant='eyebrow' size='xs' tone='muted'>
            {label}
          </Text>
          <Text as='span' size='xl' family='mono'>
            {value}
          </Text>
        </Card>
      ))}
    </div>
  )
}

type TaskDrawerProps = {
  repository: string
  task: TaskView
  now: number
  open: boolean
  onClose: () => void
  finalFocus?: RefObject<HTMLButtonElement | null>
  /** Where the task-page link leads and where the Terminal tab reads; absent, neither shows. */
  links?: MissionControlLinks
}

export function TaskDrawer({ repository, task, now, open, onClose, finalFocus, links }: TaskDrawerProps) {
  const trackerHref = safeTrackerHref(task.trackerUrl)
  const taskHref = links?.taskHref?.(repository, task.task) ?? null
  const readFor = links?.readTerminal
  const taskNumber = task.task
  // One reader per task: a new function each render would restart the terminal's polling every tick.
  const readTerminal = useMemo(() => readFor?.(repository, taskNumber), [readFor, repository, taskNumber])

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose()
      }}
    >
      <SheetContent
        showCloseButton={false}
        className='gap-0 overflow-y-auto bg-popover p-0 text-popover-foreground data-[side=right]:w-full data-[side=right]:sm:max-w-150'
        finalFocus={finalFocus}
      >
        <SheetHeader className='gap-2 border-b border-border px-6 pt-4 pb-4'>
          {/* Left, what the task is; right, the way to its page and the way out, side by side. */}
          <div className='flex items-start gap-3'>
            <div className='flex min-w-0 flex-1 flex-col gap-2 pt-1.5'>
              <span className='min-w-0 truncate font-mono text-xs text-muted-foreground'>
                <span className='text-foreground'>{repository}</span> ·{' '}
                {trackerHref ? (
                  <NextLink
                    href={trackerHref}
                    variant='link'
                    target='_blank'
                    rel='noopener noreferrer'
                    prefetch={false}
                    title={`Open task ${task.task} in the tracker`}
                    className='inline-flex items-center gap-0.5'
                  >
                    #{task.task} <ArrowUpRight aria-hidden className='size-3' />
                  </NextLink>
                ) : (
                  <span>#{task.task}</span>
                )}{' '}
                · {task.model ?? 'model unknown'}
              </span>
              <SheetTitle className='wrap-anywhere font-sans text-xl font-medium leading-snug'>
                {task.title ?? 'Task'}
              </SheetTitle>
            </div>
            <div className='flex shrink-0 items-center gap-2'>
              {taskHref ? (
                <Button asChild variant='outline' size='sm'>
                  <NextLink href={taskHref} variant='unstyled' prefetch={false} data-drawer-link='task-page'>
                    Open task page
                    <ArrowRight aria-hidden />
                  </NextLink>
                </Button>
              ) : null}
              <SheetClose asChild>
                <Button variant='ghost' size='icon-sm' data-slot='sheet-close' className='-mr-2'>
                  <X aria-hidden />
                  <span className='sr-only'>Close</span>
                </Button>
              </SheetClose>
            </div>
          </div>
        </SheetHeader>
        {PERSON_NEEDED_STATES.includes(task.state) ? (
          <Card
            role='region'
            aria-label='Needs you'
            variant={task.state === 'needs_you' ? 'warning' : 'destructive'}
            className='mx-6 mt-4.5 flex flex-col gap-2.5 px-4.5 py-4'
          >
            <Text
              as='span'
              variant='eyebrow'
              size='xs'
              weight='bold'
              tone={task.state === 'needs_you' ? 'warning' : 'destructive'}
            >
              NEEDS YOU · WAITING {waitText(now, task.attentionSince)}
            </Text>
            <Text size='md' leading='normal' className='wrap-anywhere'>
              {task.reason ?? 'unknown'}
            </Text>
            {task.command ? (
              <TerminalCommand size='sm' command={task.command} />
            ) : (
              <Text size='sm' family='mono' tone='muted'>
                unknown
              </Text>
            )}
            <Text tone='muted' size='xs' className='wrap-anywhere'>
              Vinaya Brain only reads. Run it from a checkout of {repository}; the row moves on when the loop picks it
              up.
            </Text>
          </Card>
        ) : null}
        <Tabs defaultValue='story' className='flex min-h-0 min-w-0 flex-1 flex-col px-6 pt-4.5 pb-4'>
          <TabsList aria-label='Task details' className='overflow-x-auto'>
            <TabsTrigger value='story'>Story</TabsTrigger>
            <TabsTrigger value='rounds'>Rounds</TabsTrigger>
            <TabsTrigger value='usage'>Usage</TabsTrigger>
            {readTerminal ? <TabsTrigger value='terminal'>Terminal</TabsTrigger> : null}
          </TabsList>
          <TabsContent value='story' className='mt-4 flex flex-col gap-4'>
            <Story entries={task.story} timeZone={task.timeZone} />
            <Text as='span' variant='eyebrow' size='xs' tone='muted' className='pt-1.5'>
              Rounds
            </Text>
            <Rounds task={task} />
            <Usage task={task} now={now} />
          </TabsContent>
          <TabsContent value='rounds' className='mt-4'>
            <Rounds task={task} />
          </TabsContent>
          <TabsContent value='usage' className='mt-4'>
            <Usage task={task} now={now} />
          </TabsContent>
          {readTerminal ? (
            <TabsContent value='terminal' className='mt-4 flex min-h-96 flex-col'>
              <TaskTerminal
                repository={repository}
                task={task.task}
                placement='drawer'
                read={readTerminal}
                timeZone={task.timeZone}
              />
            </TabsContent>
          ) : null}
        </Tabs>
      </SheetContent>
    </Sheet>
  )
}
