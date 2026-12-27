'use client'

import { isPullRequestUrl, seatTitle, type TaskView, type TerminalFetch } from '@vinaya/mission-control'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import { createContext, memo, type ReactNode, useContext, useState } from 'react'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Card,
  Flex,
  Frame,
  FrameSurface,
  Heading,
  StatePanel,
  StatusMark,
  Text
} from '../components'
import type { HeadingProps } from '../types'
import { durationText, elapsedBetween, UNKNOWN_WORD as UNKNOWN, updateTimeText } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { KeepPlace } from '../lib/keep-place'
import { cn } from '../lib/utils'
import { type BoardStatus, ConnectionNotice, taskSentence } from './live-list'
import { useMotion } from './motion'
import { type Detail, Details, Panel } from './task-panel'
import { TaskTokens } from './task-tokens'
import { WaitingNotice } from './waiting-notice'
import { confidenceText, RoundCard } from './round-card'
import { PERSON_NEEDED_STATES } from './task-drawer'
import { roundLasted, runningMs, trackerHref, waitedMs } from './task-facts'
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
  const picture = useContext(PictureContext)
  return (
    <Frame className='min-w-0'>
      <Flex
        role='complementary'
        aria-label='Task details'
        direction='column'
        gap={2}
        // beside a taller column the last panel reaches its foot, so both end on one line
        className='h-full *:last:flex *:last:flex-1 *:last:flex-col *:last:*:flex-1'
      >
        <Panel picture={picture} title='What ran'>
          <Details rows={whatRan(task)} />
        </Panel>
        <Panel picture={picture} title='Where the time went'>
          <Details rows={timeByRole(task, now)} />
        </Panel>
        <TaskTokens task={task} picture={picture} />
        <Panel picture={picture} title='Stated confidence'>
          {task.rounds.length ? (
            <Details rows={task.rounds.map((round) => [`Round ${round.n}`, confidenceText(round)])} />
          ) : (
            <Fact>{UNKNOWN}</Fact>
          )}
        </Panel>
        <Panel picture={picture} title='Facts'>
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
  // a picture is cropped by the page round it, so its terminal keeps a height of its own
  const fills = task !== undefined && !picture
  return (
    <KeepPlace pending={reconnect.retrying} role='group' aria-label={`Task ${taskNumber}`} className='flex-initial'>
      <div data-unlit='' className='flex flex-col gap-2 p-2 sm:gap-4 sm:px-7 sm:pt-5 sm:pb-7'>
        {/* On a wide page the task stays in sight while the rest scrolls, on the page's own ground so nothing shows round it. */}
        <div
          className={cn(
            !picture &&
              'lg:sticky lg:-top-3 lg:z-10 lg:-mx-7 lg:-mt-5 lg:-mb-4 lg:bg-background lg:px-7 lg:pt-5 lg:pb-4'
          )}
          data-task-head=''
        >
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
        </div>
        {/* With the task held, its facts stay and a line says how old they may be; without it, the page says why. */}
        {status && task ? <ConnectionNotice status={status} reconnect={reconnect} /> : null}
        {status && !task ? <MissingTask status={status} reconnect={reconnect} /> : null}
        {task && PERSON_NEEDED_STATES.includes(task.state) && (
          <WaitingNotice level={picture ? undefined : 2} repository={repository} task={task} now={now} />
        )}
        <div className={cn('grid gap-2 sm:gap-4', task && 'lg:grid-cols-[minmax(0,1fr)_340px]')}>
          <div className='flex min-w-0 flex-col gap-2 sm:gap-4'>
            {task && <Rounds task={task} now={now} onChoose={read ? setScrollToTurn : undefined} />}
            {read ? (
              // on a wide page it ends level with the panels beside it: the box takes the height left, its lines scroll in it
              <section aria-label='Terminal' className={cn(fills && 'lg:relative lg:min-h-120 lg:flex-1')}>
                <Frame className={cn('flex flex-col', fills && 'lg:absolute lg:inset-0')}>
                  <div className='px-4 pt-2.5 pb-1'>
                    <SectionHeading>Terminal</SectionHeading>
                  </div>
                  <FrameSurface className='flex min-w-0 flex-col p-3 lg:min-h-0 lg:flex-1'>
                    <TaskTerminal
                      repository={repository}
                      task={taskNumber}
                      read={read}
                      embedded
                      fill={fills}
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
