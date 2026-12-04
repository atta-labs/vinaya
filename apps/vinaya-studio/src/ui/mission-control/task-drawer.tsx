'use client'

import { classifyDocumentationSource } from '@harness/kernel/issue-documentation.ts'
import {
  Card,
  Flex,
  NextLink,
  Sheet,
  SheetContent,
  SheetFooter,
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
  Text
} from '@vinaya/ui'
import { ArrowUpRight, Check, ChevronRight, Hand, Minus, TriangleAlert, X } from 'lucide-react'
import type { RefObject } from 'react'
import type { ReviewerView, StoryEntryView, TaskStateName, TaskView, TokensView } from '@/lib/mission-control-protocol'
import { TaskTerminal } from '@/ui/task-terminal/task-terminal'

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

export function waitText(now: number, since: number | null): string {
  return durationText(elapsed(now, since))
}

export function updateTimeText(at: number | null): string {
  if (at === null) return 'unknown'
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? 'unknown' : `${date.toISOString().slice(11, 19)} UTC`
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

function Story({ entries }: { entries: StoryEntryView[] }) {
  if (entries.length === 0) return <Text tone='muted'>No story entries recorded.</Text>

  return (
    <Flex direction='column' gap={3}>
      {entries.map((entry) => (
        <Flex key={entry.id} direction='column' gap={1}>
          <Flex align='center' gap={2} wrap='wrap'>
            <StoryMark mark={feedMarkOf(entry)} />
            <Text as='span' size='xs' family='mono' tone='muted'>
              {updateTimeText(entry.at)}
            </Text>
            <Text as='span' size='xs' family='mono' tone='muted'>
              Duration {durationText(entry.lengthMs)}
            </Text>
          </Flex>
          <Text size='sm' className='wrap-anywhere'>
            {entry.text}
          </Text>
        </Flex>
      ))}
    </Flex>
  )
}

const VERDICTS = {
  approve: { ...STORY_MARKS.tick, label: 'Approved' },
  changes_requested: { ...STORY_MARKS.cross, label: 'Changes requested' },
  not_reviewed: { Icon: Minus, className: 'size-4 text-muted-foreground', label: 'Not reviewed' }
}

function ReviewerResult({ reviewer }: { reviewer: ReviewerView | undefined }) {
  if (!reviewer)
    return (
      <Text size='sm' tone='muted'>
        unknown
      </Text>
    )

  const { Icon, className, label } = VERDICTS[reviewer.outcome]
  const severities = reviewer.shared ? null : reviewer.findings?.severities
  const counts = Object.entries(severities ?? {})
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ')
  return (
    <Flex direction='column' gap={1}>
      <Flex align='center' gap={1}>
        <Icon aria-hidden className={className} />
        <Text as='span' size='sm'>
          {label}
        </Text>
      </Flex>
      {counts ? <Text size='xs'>{counts}</Text> : null}
      <Text size='xs' tone='muted'>
        Blocking: {reviewer.blocking ?? 'unknown'}
      </Text>
    </Flex>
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
    <Table aria-label='Review rounds'>
      <TableHeader>
        <TableRow>
          <TableHead scope='col'>Round</TableHead>
          <TableHead scope='col'>Time</TableHead>
          <TableHead scope='col'>Confidence</TableHead>
          {columns.map((role) => (
            <TableHead key={role} scope='col'>
              {role}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {task.rounds.map((round) => (
          <TableRow key={round.n}>
            <TableHead scope='row'>R{round.n}</TableHead>
            <TableCell>
              <Text size='xs' family='mono'>
                {updateTimeText(round.startedAt)}
              </Text>
              <Text size='xs' family='mono' tone='muted'>
                {durationText(round.wallMs)}
              </Text>
            </TableCell>
            <TableCell>
              <Text size='sm'>{round.confidence == null ? '—' : `${round.confidence}%`}</Text>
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
    <Flex direction='column' gap={2}>
      {usage.map(([label, value]) => (
        <Flex key={label} align='baseline' justify='between' gap={3}>
          <Text as='span' size='sm'>
            {label}
          </Text>
          <Text as='span' size='sm' family='mono'>
            {value}
          </Text>
        </Flex>
      ))}
    </Flex>
  )
}

type TaskDrawerProps = {
  repository: string
  task: TaskView
  now: number
  open: boolean
  onClose: () => void
  finalFocus?: RefObject<HTMLButtonElement | null>
}

export function TaskDrawer({ repository, task, now, open, onClose, finalFocus }: TaskDrawerProps) {
  const trackerHref = safeTrackerHref(task.trackerUrl)
  const [owner, repo, extra] = repository.split('/')
  const taskHref =
    owner && repo && !extra ? `/task/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${task.task}` : null

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose()
      }}
    >
      <SheetContent
        className='overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl'
        finalFocus={finalFocus}
      >
        <SheetHeader className='gap-2 pr-14'>
          <Flex align='baseline' gap={2} wrap='wrap'>
            <Text as='span' size='xs' tone='muted' family='mono'>
              {repository}
            </Text>
            {trackerHref ? (
              <NextLink
                href={trackerHref}
                variant='link'
                target='_blank'
                rel='noopener noreferrer'
                prefetch={false}
                className='inline-flex items-center gap-1'
              >
                #{task.task} <ArrowUpRight aria-hidden className='size-3' />
              </NextLink>
            ) : (
              <Text as='span' size='sm'>
                #{task.task}
              </Text>
            )}
          </Flex>
          <Text size='xs' family='mono' tone='muted' className='wrap-anywhere'>
            {task.model ?? 'model unknown'} · {task.machine ?? 'machine unknown'}
            {task.group ? ` · tranche ${task.group}` : ''}
          </Text>
          <SheetTitle className='wrap-anywhere'>{task.title ?? 'Task'}</SheetTitle>
          {taskHref ? (
            <NextLink href={taskHref} variant='link' prefetch={false} className='self-start'>
              Open task page
            </NextLink>
          ) : null}
        </SheetHeader>
        {PERSON_NEEDED_STATES.includes(task.state) ? (
          <Card variant='inset' className='mx-4 flex flex-col gap-2 p-3' aria-label='Needs you'>
            <Text size='xs' family='mono' weight='semibold'>
              NEEDS YOU · WAITING {waitText(now, task.attentionSince)}
            </Text>
            <Text size='sm' className='wrap-anywhere'>
              {task.reason ?? 'unknown'}
            </Text>
            <Text size='sm' family='mono' className='wrap-anywhere whitespace-pre-wrap'>
              {task.command ?? 'unknown'}
            </Text>
            <Text size='sm' tone='muted' className='wrap-anywhere'>
              Vinaya Brain only reads. Run it from a checkout of {repository}; the row moves on when the loop picks it
              up.
            </Text>
          </Card>
        ) : null}
        <Tabs defaultValue='story' className='min-w-0 px-4'>
          <TabsList aria-label='Task details' className='overflow-x-auto'>
            <TabsTrigger value='story'>Story</TabsTrigger>
            <TabsTrigger value='rounds'>Rounds</TabsTrigger>
            <TabsTrigger value='usage'>Usage</TabsTrigger>
            <TabsTrigger value='terminal'>Terminal</TabsTrigger>
          </TabsList>
          <TabsContent value='story'>
            <Story entries={task.story} />
          </TabsContent>
          <TabsContent value='rounds'>
            <Rounds task={task} />
          </TabsContent>
          <TabsContent value='usage'>
            <Usage task={task} now={now} />
          </TabsContent>
          <TabsContent value='terminal'>
            <TaskTerminal repository={repository} task={task.task} placement='drawer' />
          </TabsContent>
        </Tabs>
        <SheetFooter>
          <Text size='xs' tone='muted'>
            Counts and severity only. Vinaya Brain never shows a finding's text or an agent's reasoning.
          </Text>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
