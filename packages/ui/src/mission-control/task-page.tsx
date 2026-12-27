'use client'

import {
  isPullRequestUrl,
  type ReviewerView,
  type RoundView,
  seatTitle,
  type TaskView,
  type TerminalFetch
} from '@vinaya/mission-control'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import { createContext, memo, type ReactNode, useContext, useState } from 'react'
import {
  ACTIVITY_GLYPH_STATE_LABELS,
  ActivityGlyph,
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Card,
  DescriptionItem,
  DescriptionList,
  Flex,
  Frame,
  FrameSurface,
  Heading,
  StatePanel,
  StatusMark,
  TerminalCommand,
  Text
} from '../components'
import type { HeadingProps } from '../types'
import {
  clockText,
  durationText,
  elapsedBetween,
  elapsedSince,
  percentText,
  tokenText,
  UNKNOWN_WORD as UNKNOWN,
  updateTimeText
} from '../lib/format'
import { NextLink } from '../lib/next-link'
import { KeepPlace } from '../lib/keep-place'
import { cn } from '../lib/utils'
import { type BoardStatus, ConnectionNotice, seatMark, taskSentence } from './live-list'
import { useMotion } from './motion'
import { confidenceText, RoundCard } from './round-card'
import { PERSON_NEEDED_STATES } from './task-drawer'
import { roundLasted, roundTokens, runningMs, taskTokens, type TokenCount, trackerHref, waitedMs } from './task-facts'
import { waitingHead } from './task-words'
import { TaskTerminal, type TerminalTurn } from './task-terminal'
import { type Reconnect, useReconnect } from './use-reconnect'

export type TaskPageViewProps = {
  repository: string
  taskNumber: number
  task: TaskView | undefined
  now: number
  /** Where the terminal reads the task's lines: Studio's endpoint, or the mock's own lines on a landing page. Without it the page has
   *  no terminal, and its rounds' seats press nothing. */
  read?: TerminalFetch
  /** Where the breadcrumb's "Mission Control" leads: the board the page was opened from. */
  backHref: string
  /**
   * Where the source of `task` stands (`boardStatus`), so the page says why a task is missing and when its facts may be
   * old. Without it the page says neither.
   */
  status?: BoardStatus
  /** Connects again; given only once the page has stopped trying by itself. */
  onRetry?: () => void
  /** Draw the page as a picture inside another page: its titles are plain text and add no heading to the outline. */
  picture?: boolean
}

/** Whether the page is a picture inside another page, whose titles are plain text. */
const PictureContext = createContext(false)

/** A heading of the page; a picture draws it as plain text. */
function PageHeading(props: HeadingProps) {
  return <Heading plain={useContext(PictureContext)} {...props} />
}

/** A panel's title on its frame, as on Statistics. */
function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <PageHeading level={2} size='lg' weight='semibold' tone='foreground' className='m-0'>
      {children}
    </PageHeading>
  )
}

function Fact({ children }: { children: ReactNode }) {
  return (
    <Text as='span' size='sm' family='mono' tone='muted'>
      {children}
    </Text>
  )
}

function RecordedLink({ href, children }: { href: string | null; children: ReactNode }) {
  return href ? (
    <NextLink
      href={href}
      variant='link'
      prefetch={false}
      target='_blank'
      rel='noopener noreferrer'
      className='inline-flex items-center gap-0.5'
    >
      {children}
      <ArrowUpRight aria-hidden className='size-3' />
    </NextLink>
  ) : (
    <Fact>{children}</Fact>
  )
}

function TaskFactsLine({ repository, task, now }: { repository: string; task: TaskView; now: number }) {
  const latestRound = task.rounds.at(-1)?.n ?? UNKNOWN
  const prHref = isPullRequestUrl(task.prUrl) ? task.prUrl : null
  return (
    <div
      role='group'
      className='flex flex-wrap items-baseline gap-x-5.5 gap-y-2 font-mono text-sm text-muted-foreground'
      aria-label='Task facts'
    >
      <Text as='span' size='sm' family='mono'>
        {repository}
      </Text>
      <RecordedLink href={trackerHref(task.trackerUrl)}>task {task.task}</RecordedLink>
      {task.pr !== null && <RecordedLink href={prHref}>{prHref ? `pull request ${task.pr}` : task.pr}</RecordedLink>}
      <Fact>{task.model ?? 'model unknown'}</Fact>
      <Fact>{task.machine ?? 'machine unknown'}</Fact>
      <Fact>started {updateTimeText(task.startedAt ?? null, task.timeZone)}</Fact>
      <Fact>running {durationText(runningMs(task, now))}</Fact>
      <Fact>
        round {latestRound} of {task.roundLimit ?? UNKNOWN}
      </Fact>
    </div>
  )
}

function WaitingNotice({ repository, task, now }: { repository: string; task: TaskView; now: number }) {
  const picture = useContext(PictureContext)
  return (
    // its clock runs, so it is a named place, not something spoken again every second
    <Alert
      role='region'
      aria-label='What to do'
      variant={task.state === 'needs_you' ? 'warning' : 'destructive'}
      emphasis='strong'
    >
      <AlertTitle level={picture ? undefined : 2}>
        {task.state === 'needs_you'
          ? `WAITING ON YOU · ${durationText(elapsedSince(now, task.attentionSince))}`
          : waitingHead(task, now)}
        {task.state !== 'needs_you' && task.attentionSince === null
          ? null
          : ` · SINCE ${updateTimeText(task.attentionSince, task.timeZone)}`}
      </AlertTitle>
      {task.reason ? (
        <Text size='md' leading='normal' tone='foreground' className='wrap-anywhere'>
          {task.reason}
        </Text>
      ) : null}
      {task.command ? (
        <>
          <AlertAction>
            <TerminalCommand size='sm' command={task.command} />
          </AlertAction>
          <AlertDescription>
            Vinaya Brain only reads. Run it from a checkout of {repository}; this page moves on when the loop picks it
            up.
          </AlertDescription>
        </>
      ) : null}
    </Alert>
  )
}

/** The run's rounds; the clock reaches them for the open round's length. */
const Rounds = memo(function Rounds({
  task,
  now,
  onChoose
}: {
  task: TaskView
  now: number
  onChoose?: (turn: TerminalTurn) => void
}) {
  const picture = useContext(PictureContext)
  const latest = task.rounds.at(-1)?.n ?? 0
  const unreached = Math.max(0, (task.roundLimit ?? latest) - latest)
  return (
    <section aria-label='Rounds'>
      <Frame className='flex flex-col'>
        <div className='flex flex-wrap items-baseline gap-3 px-4 pt-2.5 pb-1'>
          <SectionHeading>Rounds</SectionHeading>
          {task.rounds.length > 0 && onChoose ? (
            <Text as='span' size='xs' tone='muted'>
              Click an agent: the terminal jumps to its turn.
            </Text>
          ) : null}
        </div>
        {task.rounds.length === 0 ? <StatePanel size='line' state='empty' title='No rounds recorded.' /> : null}
        {/* One row of rounds that scrolls sideways, as the board's round columns do, however many rounds the run reaches. */}
        <div className='flex gap-2 overflow-x-auto'>
          {task.rounds.map((round) => (
            <RoundCard
              key={round.n}
              picture={picture}
              className='w-75 shrink-0 sm:w-90'
              round={round}
              lasted={roundLasted(task, round, now)}
              runStartedAt={task.startedAt}
              timeZone={task.timeZone}
              onChoose={onChoose}
            />
          ))}
          {Array.from({ length: unreached }, (_, index) => latest + index + 1).map((n) => (
            <Card
              key={n}
              variant='placeholder'
              className='flex w-75 shrink-0 flex-col items-center justify-center gap-1 px-3.5 py-3 opacity-60 sm:w-90'
              data-round-unreached={n}
            >
              <Text as='span' size='lg' family='mono' weight='bold' tone='muted'>
                Round {n}
              </Text>
              <Text as='span' size='xs' family='mono' tone='muted'>
                Not started yet
              </Text>
            </Card>
          ))}
        </div>
      </Frame>
    </section>
  )
})

type Detail = [label: string, value: string]

function Details({ rows, className }: { rows: Detail[]; className?: string }) {
  return (
    <DescriptionList className={className}>
      {rows.map(([label, value]) => (
        <DescriptionItem key={label} term={label}>
          {value}
        </DescriptionItem>
      ))}
    </DescriptionList>
  )
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <FrameSurface className='flex flex-col gap-3 px-5 py-4'>
        <PageHeading level={2} size='sm' weight='semibold' tone='foreground' className='m-0'>
          {title}
        </PageHeading>
        {children}
      </FrameSurface>
    </section>
  )
}

function timeByRole(task: TaskView, now: number): Detail[] {
  const byRole = new Map<string, number | null>([['developer', null]])
  for (const role of task.reviewerRoles) byRole.set(role, null)
  const incomplete = new Set<string>()
  for (const round of task.rounds) {
    for (const { seat, state, startedAt, endedAt } of round.seats) {
      if (state === 'not_started') continue
      const ms = elapsedBetween(startedAt, endedAt)
      if (ms === null) incomplete.add(seat)
      byRole.set(seat, (byRole.get(seat) ?? 0) + (ms ?? 0))
    }
  }
  const rows = Array.from(
    byRole,
    ([seat, ms]): Detail => [seatTitle(seat), durationText(incomplete.has(seat) ? null : ms)]
  )
  rows.push(['Waiting on you', durationText(waitedMs(task, now))])
  return rows
}

const tokenWords = ({ known, partial }: TokenCount) => tokenText(known, { partial: partial ? ' + unknown' : '' })

function Tokens({ task }: { task: TaskView }) {
  const counts = task.rounds.map((round) => ({ n: round.n, rows: roundTokens(round) }))
  return (
    <Panel title='Tokens'>
      {counts.map(({ n, rows }) => (
        <Flex key={n} direction='column' gap={1}>
          <PageHeading level={3} size='xs' family='mono' tone='muted'>
            Round {n}
          </PageHeading>
          {rows.length ? (
            <Details className='gap-1' rows={rows.map(({ role, count }) => [seatTitle(role), tokenWords(count)])} />
          ) : (
            <Fact>{UNKNOWN}</Fact>
          )}
        </Flex>
      ))}
      <Details rows={[['Total', tokenWords(taskTokens(task))]]} />
    </Panel>
  )
}

/** What ran the task, as recorded. A run whose start was not read is unknown; a name its start left out was not recorded. */
function whatRan({ ran }: TaskView): Detail[] {
  const said = (value: string | null | undefined) => (ran ? (value ?? 'not recorded') : UNKNOWN)
  return [
    ['Vinaya', said(ran?.release)],
    ['Engine', said(ran?.engine)],
    ['Loop', said(ran?.loop)],
    ['Loop rules', said(ran?.rules)]
  ]
}

function SidePanels({ repository, task, now }: { repository: string; task: TaskView; now: number }) {
  return (
    <Frame className='min-w-0'>
      <Flex role='complementary' aria-label='Task details' direction='column' gap={2}>
        <Panel title='What ran'>
          <Details rows={whatRan(task)} />
        </Panel>
        <Panel title='Where the time went'>
          <Details rows={timeByRole(task, now)} />
        </Panel>
        <Tokens task={task} />
        <Panel title='Stated confidence'>
          {task.rounds.length ? (
            <Details rows={task.rounds.map((round) => [`Round ${round.n}`, confidenceText(round)])} />
          ) : (
            <Fact>{UNKNOWN}</Fact>
          )}
        </Panel>
        <Panel title='Facts'>
          <Details
            rows={[
              ['Repository', repository],
              ['Machine', task.machine ?? UNKNOWN],
              ['Model', task.model ?? UNKNOWN],
              ['Round limit', String(task.roundLimit ?? UNKNOWN)],
              [
                'Merged',
                task.prState === 'merged' ? updateTimeText(task.prStateSince, task.timeZone) : 'not yet, per the Log'
              ]
            ]}
          />
        </Panel>
      </Flex>
    </Frame>
  )
}

/**
 * One task's page: its head, the wait it is in, its rounds, its terminal and its details, drawn from a task passed in
 * as props. Studio feeds it its live picture and its terminal endpoint; a landing page feeds it the mock engine.
 */
export function TaskPageView(props: TaskPageViewProps) {
  return (
    <PictureContext.Provider value={props.picture ?? false}>
      <TaskPageBody {...props} />
    </PictureContext.Provider>
  )
}

/** Why the page has no task to show: still being read, the connection down, or no such task on the board. */
function MissingTask({ status, reconnect }: { status: BoardStatus; reconnect: Reconnect }) {
  const level = useContext(PictureContext) ? undefined : 2
  switch (status.kind) {
    case 'connecting':
    case 'catching-up':
      return (
        <StatePanel state='loading' title='Reading this task' retrying={reconnect.retrying} retryLabel='Reconnect' />
      )
    case 'disconnected':
      return (
        <StatePanel
          state='disconnected'
          level={level}
          title='Disconnected; this task was not received'
          {...reconnect}
          retryLabel='Reconnect'
        >
          Whether it is running is not known until Vinaya Brain connects again.
        </StatePanel>
      )
    case 'credential-failure':
      return (
        <StatePanel state='failed' level={level} title='This task could not be read'>
          {status.detail}
        </StatePanel>
      )
    case 'source-limited':
      return (
        <StatePanel state='partial' level={level} title='This task is not in what was read'>
          {status.detail} The task may exist all the same.
        </StatePanel>
      )
    case 'live':
    case 'empty':
      return (
        <StatePanel state='not-found' level={level} title='This task is not on the board'>
          Its run has recorded no event yet, or it was merged or closed more than an hour ago: a finished task leaves
          the board after one hour.
        </StatePanel>
      )
  }
}

function TaskPageBody({
  repository,
  taskNumber,
  task,
  now,
  read,
  backHref,
  status,
  onRetry,
  picture
}: TaskPageViewProps) {
  const [scrollToTurn, setScrollToTurn] = useState<TerminalTurn>()
  const { paused } = useMotion()
  const reconnect = useReconnect(status, onRetry)
  return (
    <KeepPlace pending={reconnect.retrying} role='group' aria-label={`Task ${taskNumber}`} className='flex-initial'>
      <div className='flex flex-col gap-2 p-2 sm:gap-4 sm:px-7 sm:pt-5 sm:pb-7'>
        <Frame>
          <FrameSurface className='flex flex-col gap-2.5 px-5 py-4'>
            <Text as='div' size='sm' family='mono'>
              <Breadcrumb>
                <BreadcrumbList>
                  <BreadcrumbItem>
                    <BreadcrumbLink asChild>
                      <NextLink href={backHref} variant='nav' className='inline-flex items-center gap-1.5'>
                        <ArrowLeft aria-hidden className='size-3.5' />
                        Mission Control
                      </NextLink>
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator className='text-input'>/</BreadcrumbSeparator>
                  <BreadcrumbItem>{repository}</BreadcrumbItem>
                  <BreadcrumbSeparator className='text-input'>/</BreadcrumbSeparator>
                  <BreadcrumbItem>
                    <BreadcrumbPage>{taskNumber}</BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </Text>
            <div className='flex flex-wrap items-center gap-x-4.5 gap-y-2'>
              <PageHeading level={1} variant='title' family='serif' weight='medium' className='wrap-anywhere'>
                {task?.title ? taskSentence(task.title) : `Task ${taskNumber}`}
              </PageHeading>
              {task && <StatusMark kind='task' state={task.state} animated={!paused} data-task-state-badge='' />}
            </div>
            {task && <TaskFactsLine repository={repository} task={task} now={now} />}
          </FrameSurface>
        </Frame>
        {/* With the task held, its facts stay and a line says how old they may be; without it, the page says why. */}
        {status && task ? <ConnectionNotice status={status} reconnect={reconnect} /> : null}
        {status && !task ? <MissingTask status={status} reconnect={reconnect} /> : null}
        {task && PERSON_NEEDED_STATES.includes(task.state) && (
          <WaitingNotice repository={repository} task={task} now={now} />
        )}
        <div className={cn('grid items-start gap-2 sm:gap-4', task && 'lg:grid-cols-[minmax(0,1fr)_340px]')}>
          <div className='flex min-w-0 flex-col gap-2 sm:gap-4'>
            {task && <Rounds task={task} now={now} onChoose={read ? setScrollToTurn : undefined} />}
            {read ? (
              <section aria-label='Terminal'>
                <Frame className='flex flex-col'>
                  <div className='px-4 pt-2.5 pb-1'>
                    <SectionHeading>Terminal</SectionHeading>
                  </div>
                  <FrameSurface className='min-w-0 p-3'>
                    <TaskTerminal
                      repository={repository}
                      task={taskNumber}
                      read={read}
                      embedded
                      picture={picture}
                      scrollToTurn={scrollToTurn}
                      timeZone={task?.timeZone}
                    />
                  </FrameSurface>
                </Frame>
              </section>
            ) : null}
          </div>
          {task && <SidePanels repository={repository} task={task} now={now} />}
        </div>
      </div>
    </KeepPlace>
  )
}
