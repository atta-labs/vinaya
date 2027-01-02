'use client'

import { adviceWithWords } from './advice-trail'
import {
  Button,
  Card,
  DialogBody,
  Flex,
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Stat,
  StatePanel,
  StatusMark,
  statusOf,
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
  Text,
  toneClasses
} from '../components'
import { clockText, countText, durationText, percentText, tokenText, updateTimeText } from '../lib/format'
import { cn } from '../lib/utils'
import { NextLink } from '../lib/next-link'
import { ArrowRight, ArrowUpRight, Check, ChevronRight, Hand, TriangleAlert, X } from 'lucide-react'
import { Fragment, type RefObject, useId, useMemo, type ReactNode } from 'react'
import type { ReviewerView, StoryEntryView, TaskStateName, TaskView } from '@vinaya/mission-control'
import { isPullRequestUrl, type MissionControlLinks } from '@vinaya/mission-control'
import { taskSentence } from './live-list'
import { useMotion } from './motion'
import { WaitingNotice } from './waiting-notice'
import { roundLasted, runningMs, taskTokens, trackerHref as trackerHrefOf, waitedMs } from './task-facts'
import { type Detail, Details } from './task-panel'
import { TaskTerminal } from './task-terminal'
import { adviceAgents, adviceDecision, adviceVerdict, notBegun } from './task-words'

export const PERSON_NEEDED_STATES: readonly TaskStateName[] = ['needs_you', 'presumed_dead', 'stopped_itself']

const STORY_MARKS = {
  chevron: { Icon: ChevronRight, label: 'Progress', className: 'size-4 text-muted-foreground' },
  tick: { Icon: Check, label: 'Done', className: 'size-4 text-success' },
  cross: { Icon: X, label: 'Failed', className: 'size-4 text-destructive' },
  warning: { Icon: TriangleAlert, label: 'Warning', className: 'size-4 text-warning-ink' },
  person: { Icon: Hand, label: 'Needs a person', className: 'size-4 text-warning-ink' }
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

/** A story line's ink, by its mark. */
const STORY_INK: Record<FeedMarkName, string> = {
  chevron: toneClasses.foreground,
  tick: toneClasses.success,
  cross: toneClasses.destructive,
  warning: toneClasses.warning,
  person: toneClasses.warning
}

/**
 * The task's story, newest entry first, like the board's feed and the terminal. Entries arrive oldest first and only
 * the drawing turns them round; each length belongs to its own entry, so it stays on that entry's line.
 */
function Story({ entries, timeZone }: { entries: StoryEntryView[]; timeZone?: string | null }) {
  if (entries.length === 0) return <StatePanel size='line' state='empty' title='No story entries recorded.' />
  const newestFirst = entries.slice().reverse()

  return (
    <div className='flex flex-col font-mono text-sm' data-story=''>
      {newestFirst.map((entry) => {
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

function ReviewerResult({ reviewer }: { reviewer: ReviewerView | undefined }) {
  if (!reviewer) return <span className='text-muted-foreground'>unknown</span>

  const { word } = statusOf('verdict', reviewer.outcome)
  const severities = reviewer.shared ? null : reviewer.findings?.severities
  const counts = Object.entries(severities ?? {})
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ')
  // One short line per cell: the verdict's word, or how many findings block; the verdict, blocking total and severities
  // are the hover.
  const blocking = reviewer.outcome === 'changes_requested' ? reviewer.blocking : null
  return (
    <StatusMark
      kind='verdict'
      state={reviewer.outcome}
      size='sm'
      className='whitespace-nowrap'
      title={[word, `blocking ${reviewer.blocking ?? 'unknown'}`, counts].filter(Boolean).join(' · ')}
    >
      {blocking == null ? undefined : `${countText(blocking)} blocking`}
    </StatusMark>
  )
}

function Rounds({ task, now }: { task: TaskView; now: number }) {
  const tableId = useId()
  if (task.rounds.length === 0)
    return <StatePanel size='line' state='empty' title={notBegun(task) ? task.nowLine : 'No rounds recorded.'} />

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
        {task.rounds.map((round) => {
          const advice = adviceWithWords(round)
          const advised = advice.length > 0
          const roundId = `${tableId}-r${round.n}`
          return (
            <Fragment key={round.n}>
              <TableRow className={cn(advised && 'border-b-0')}>
                <TableHead scope='row' id={roundId}>
                  R{round.n}
                </TableHead>
                <TableCell
                  title={
                    round.startedAt === null ? undefined : `started ${updateTimeText(round.startedAt, task.timeZone)}`
                  }
                >
                  {durationText(roundLasted(task, round, now))}
                </TableCell>
                <TableCell>
                  {round.confidence == null ? (
                    <Text as='span' size='xs' tone='muted'>
                      —
                    </Text>
                  ) : (
                    percentText(round.confidence / 100)
                  )}
                </TableCell>
                {columns.map((role) => (
                  <TableCell key={role}>
                    <ReviewerResult reviewer={round.reviewers.find((reviewer) => reviewer.role === role)} />
                  </TableCell>
                ))}
              </TableRow>
              {advised ? (
                <TableRow data-round-advice={round.n}>
                  {/* the round's own row header names this cell too */}
                  <TableCell colSpan={3 + columns.length} headers={roundId}>
                    <div className='flex flex-col gap-3'>
                      {advice.map((entry, index) => (
                        <Details
                          key={index}
                          className='gap-1'
                          rows={[
                            ...adviceAgents(entry).map(
                              ({ role, title }): Detail => [title, adviceVerdict(entry[role])]
                            ),
                            ...(entry.decision ? [["Person's decision", adviceDecision(entry)] as Detail] : [])
                          ]}
                        />
                      ))}
                    </div>
                  </TableCell>
                </TableRow>
              ) : null}
            </Fragment>
          )
        })}
      </TableBody>
    </Table>
  )
}

function Usage({ task, now }: { task: TaskView; now: number }) {
  const tokens = taskTokens(task)
  const usage = [
    ['Running for', durationText(runningMs(task, now))],
    ['Waited on you', durationText(waitedMs(task, now))],
    ['Tokens', tokenText(tokens.known, { partial: tokens.partial ? '+' : '' })]
  ] as const

  return (
    <div className='grid grid-cols-3 gap-2.5'>
      {usage.map(([label, value]) => (
        <Card key={label} variant='flat' className='p-3'>
          <Stat value={value} label={label} />
        </Card>
      ))}
    </div>
  )
}

/** Where the task and its pull request stand, as the board's row shows them, each with its word. */
function Standing({ task }: { task: TaskView }) {
  const { paused } = useMotion()
  const prHref = isPullRequestUrl(task.prUrl) ? task.prUrl : null
  return (
    <div role='group' aria-label='Where it stands' className='flex flex-wrap items-center gap-x-5 gap-y-2 pt-0.5'>
      <StatusMark kind='task' state={task.state} animated={!paused} whole />
      <span className='flex items-center gap-2'>
        {/* a number recorded with no state is a pull request all the same: only its state is not known */}
        {!notBegun(task) && (task.prState !== null || task.pr === null) ? (
          <StatusMark kind='pull-request' state={task.prState ?? 'none'} />
        ) : null}
        {task.pr === null ? null : prHref ? (
          <NextLink
            href={prHref}
            variant='link'
            target='_blank'
            rel='noopener noreferrer'
            prefetch={false}
            className='inline-flex min-h-6 items-center gap-0.5 font-mono text-xs'
          >
            pull request {task.pr} <ArrowUpRight aria-hidden className='size-3' />
          </NextLink>
        ) : (
          <Text as='span' size='xs' family='mono' tone='muted'>
            pull request {task.pr}
          </Text>
        )}
      </span>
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

/** What a task is, at the head of its drawer: its repository and number, model, title and where it stands. */
export function TaskSummary({
  repository,
  task,
  title
}: {
  repository: string
  task: TaskView
  /** The title, drawn by whoever holds the summary: a dialog names itself with it. */
  title: ReactNode
}) {
  const href = trackerHrefOf(task.trackerUrl)
  return (
    <div className='flex min-w-0 flex-1 flex-col gap-2 pt-1.5'>
      <span className='min-w-0 truncate font-mono text-xs text-muted-foreground'>
        <span className='text-foreground'>{repository}</span> ·{' '}
        {href ? (
          <NextLink
            href={href}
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
        )}
        {notBegun(task) ? null : ` · ${task.model ?? 'model unknown'}`}
      </span>
      {title}
      <Standing task={task} />
    </div>
  )
}

export function TaskDrawer({ repository, task, now, open, onClose, finalFocus, links }: TaskDrawerProps) {
  const taskHref = links?.taskHref?.(repository, task.task) ?? null
  const readFor = links?.readTerminal
  const taskNumber = task.task
  const waiting = notBegun(task)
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
        within='content'
        data-unlit=''
        showCloseButton={false}
        className='gap-0 bg-popover p-0 text-popover-foreground data-[side=right]:w-full data-[side=right]:sm:max-w-150'
        finalFocus={finalFocus}
      >
        <SheetHeader className='shrink-0 gap-2 border-b border-border px-6 pt-4 pb-4'>
          {/* Left, what the task is; right, the way to its page and the way out, side by side. */}
          <div className='flex items-start gap-3'>
            <TaskSummary
              repository={repository}
              task={task}
              title={
                <SheetTitle className='wrap-anywhere font-sans text-xl font-medium leading-snug'>
                  {taskSentence(task.title, task.task)}
                </SheetTitle>
              }
            />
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
        {/* the header stays; all under it scrolls, edge to edge */}
        <DialogBody className='m-0 flex flex-1 flex-col p-0'>
          {PERSON_NEEDED_STATES.includes(task.state) ? (
            <WaitingNotice repository={repository} task={task} now={now} className='mx-6 mt-4.5' />
          ) : null}
          <Tabs defaultValue='story' change='swap' className='flex min-h-0 min-w-0 flex-1 flex-col px-6 pt-4.5 pb-4'>
            <TabsList aria-label='Task details' className='overflow-x-auto'>
              <TabsTrigger value='story'>Story</TabsTrigger>
              <TabsTrigger value='rounds'>Rounds</TabsTrigger>
              {waiting ? null : <TabsTrigger value='usage'>Usage</TabsTrigger>}
              {readTerminal ? <TabsTrigger value='terminal'>Terminal</TabsTrigger> : null}
            </TabsList>
            <TabsContent value='story' className='mt-4 flex flex-col gap-4'>
              <Story entries={task.story} timeZone={task.timeZone} />
              <Text as='span' variant='eyebrow' size='xs' tone='muted' className='pt-1.5'>
                Rounds
              </Text>
              <Rounds task={task} now={now} />
              {waiting ? null : <Usage task={task} now={now} />}
            </TabsContent>
            <TabsContent value='rounds' className='mt-4'>
              <Rounds task={task} now={now} />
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
        </DialogBody>
      </SheetContent>
    </Sheet>
  )
}
