'use client'

import { classifyDocumentationSource } from '@attalabs/harness/issue-documentation'
import {
  isPullRequestUrl,
  type ReviewerView,
  type RoundView,
  seatTitle,
  type TaskStateName,
  type TaskView,
  type TerminalFetch,
  type TokensView
} from '@vinaya/mission-control'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import { createContext, memo, type ReactNode, useContext, useState } from 'react'
import {
  ACTIVITY_GLYPH_STATE_LABELS,
  ActivityGlyph,
  Badge,
  type BadgeTone,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Card,
  Flex,
  Heading,
  TerminalCommand,
  Text
} from '../components'
import type { HeadingProps, TypeTone } from '../types'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { seatMark } from './live-list'
import { PERSON_NEEDED_STATES, updateTimeText } from './task-drawer'
import { clockText, TaskTerminal, type TerminalTurn } from './task-terminal'

export type TaskPageViewProps = {
  repository: string
  taskNumber: number
  task: TaskView | undefined
  now: number
  /** Where the terminal reads the task's lines: Studio's endpoint, or the mock's own lines on a landing page. */
  read: TerminalFetch
  /** Where the breadcrumb's "Mission Control" leads: the board the page was opened from. */
  backHref: string
  /** Draw the page as a picture inside another page: its titles are plain text and add no heading to the outline. */
  picture?: boolean
}

/**
 * One task's page: its head, the wait it is in, its rounds, its terminal and its details, drawn from a task passed in
 * as props. Studio feeds it its live picture and its terminal endpoint; a landing page feeds it the mock engine.
 */
const UNKNOWN = 'unknown'
const STATES: Record<TaskStateName, { label: string; tone?: BadgeTone }> = {
  needs_you: { label: 'Needs you', tone: 'warning' },
  presumed_dead: { label: 'Presumed dead', tone: 'destructive' },
  stopped_itself: { label: 'Stopped itself', tone: 'destructive' },
  needs_a_look: { label: 'Needs a look', tone: 'warning' },
  running: { label: 'Running', tone: 'primary' },
  ready_to_merge: { label: 'Ready to merge', tone: 'success' },
  merged: { label: 'Merged', tone: 'success' },
  closed: { label: 'Closed' }
}

/** Whether the page is a picture inside another page, whose titles are plain text. */
const PictureContext = createContext(false)

/** A heading of the page; a picture draws it as plain text. */
function PageHeading(props: HeadingProps) {
  return <Heading plain={useContext(PictureContext)} {...props} />
}

/** A section's small mono heading, as on the board. */
function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <PageHeading level={2} size='xs' weight='medium' family='mono' caps tracking='widest' tone='muted'>
      {children}
    </PageHeading>
  )
}
const ROUND_OUTCOMES = { green: 'Green', changes_requested: 'Changes requested', escalated: 'Escalated' }
const VERDICTS = { approve: 'Approved', changes_requested: 'Changes requested', not_reviewed: 'Not reviewed' }

function elapsed(start: number | null | undefined, end: number | null | undefined): number | null {
  return start != null && end != null && start > 0 && end >= start && Number.isFinite(end - start) ? end - start : null
}

function durationText(ms: number | null): string {
  if (ms === null) return UNKNOWN
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function trackerHref(address: TaskView['trackerUrl']): string | null {
  if (!address) return null
  const source = classifyDocumentationSource(address)
  if (source.kind !== 'url') return null
  try {
    const url = new URL(source.url)
    return url.username || url.password ? null : source.url
  } catch {
    return null
  }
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
  const runEnded = task.state === 'ready_to_merge' || task.state === 'merged' || task.state === 'closed'
  const running = elapsed(task.startedAt, task.readyAt ?? (runEnded ? null : now))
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
      <Fact>running {durationText(running)}</Fact>
      <Fact>
        round {latestRound} of {task.roundLimit ?? UNKNOWN}
      </Fact>
    </div>
  )
}

function WaitingCard({ repository, task, now }: { repository: string; task: TaskView; now: number }) {
  const amber = task.state === 'needs_you'
  return (
    <Card
      role='region'
      aria-label='What to do'
      variant={amber ? 'warning' : 'destructive'}
      className='mx-4 mt-5 grid items-center gap-x-6 gap-y-3.5 px-4 py-4 sm:mx-7 sm:grid-cols-[minmax(0,1fr)_auto] sm:px-5 sm:py-4.5'
    >
      <div className='flex flex-col gap-2'>
        <PageHeading level={2} size='xs' family='mono' tracking='widest' tone={amber ? 'warning' : 'destructive'}>
          WAITING ON YOU · {durationText(elapsed(task.attentionSince, now))} · SINCE{' '}
          {updateTimeText(task.attentionSince, task.timeZone)}
        </PageHeading>
        <Text size='md' leading='normal' tone='foreground' className='wrap-anywhere'>
          {task.reason ?? UNKNOWN}
        </Text>
      </div>
      <div className='flex min-w-0 flex-col items-start gap-1.5 sm:items-end'>
        {task.command && <TerminalCommand size='sm' command={task.command} />}
        <Text tone='muted' size='xs'>
          Vinaya Brain only reads. Run it from a checkout of {repository}; this page moves on when the loop picks it up.
        </Text>
      </div>
    </Card>
  )
}

function confidenceText(round: RoundView): string {
  if (round.confidence != null) return `${round.confidence}%`
  return round.n === 1 ? 'not asked in round one' : UNKNOWN
}

/** A reviewer's blocking count and findings by severity, as one line; `null` when neither was recorded. */
function verdictCounts(reviewer: ReviewerView): string | null {
  const blocking = reviewer.blocking ?? (reviewer.shared ? null : reviewer.findings?.blocking)
  const severities = reviewer.shared ? undefined : reviewer.findings?.severities
  const findings = Object.entries(severities ?? {})
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ')
  const parts = [blocking != null ? `Blocking: ${blocking}` : null, findings ? `Findings: ${findings}` : null]
  const line = parts.filter(Boolean).join(' · ')
  return line === '' ? null : line
}

/** A reviewer's verdict word, coloured by its outcome. */
function Verdict({ reviewer }: { reviewer: ReviewerView }) {
  const tone: TypeTone =
    reviewer.outcome === 'approve' ? 'success' : reviewer.outcome === 'changes_requested' ? 'destructive' : 'muted'
  return (
    <Text
      as='span'
      size='xs'
      family='mono'
      tone={tone}
      className='whitespace-nowrap text-right'
      data-verdict={reviewer.outcome}
    >
      {VERDICTS[reviewer.outcome]}
    </Text>
  )
}

const OUTCOME_TONE: Record<NonNullable<RoundView['outcome']>, TypeTone> = {
  green: 'success',
  changes_requested: 'destructive',
  escalated: 'warning'
}

function RoundCard({
  round,
  runStartedAt,
  timeZone,
  onChoose
}: {
  round: RoundView
  runStartedAt: TaskView['startedAt']
  timeZone: TaskView['timeZone']
  onChoose: (turn: TerminalTurn) => void
}) {
  return (
    <Card variant='flat' className='flex w-75 shrink-0 flex-col overflow-hidden sm:w-90'>
      <div className='flex items-baseline gap-2.5 whitespace-nowrap border-b border-border px-3.5 py-3'>
        <PageHeading level={3} size='lg' family='mono'>
          Round {round.n}
        </PageHeading>
        <Text as='span' size='xs' tone='muted' className='truncate'>
          started {updateTimeText(round.startedAt, timeZone)} · {durationText(round.wallMs)}
        </Text>
        <span className='flex-1' />
        <Text as='span' size='xs' tone={round.outcome ? OUTCOME_TONE[round.outcome] : 'muted'}>
          {round.outcome ? ROUND_OUTCOMES[round.outcome] : UNKNOWN}
        </Text>
      </div>
      {round.seats.map(({ seat, state, startedAt, endedAt }) => {
        const title = seatTitle(seat)
        const reviewer = round.reviewers.find((reviewer) => reviewer.role === seat)
        const counts = reviewer ? verdictCounts(reviewer) : null
        // Every seat row is one fixed grid of three lines: the name and the verdict, the times at the row's full width,
        // and the seat's detail (the developer's confidence, a reviewer's counts), kept even when empty, so every row has
        // one height and the rows of every round card line up with each other.
        return (
          <div key={seat} className='border-b border-border px-1.5 py-1 last:border-b-0' data-seat-row={seat}>
            <Button
              variant='ghost'
              size='block'
              className='grid w-full grid-cols-[28px_minmax(0,1fr)_auto] items-baseline gap-x-2.5 gap-y-1 px-2 py-1.5'
              aria-label={`Show ${title} in round ${round.n} in the terminal (${ACTIVITY_GLYPH_STATE_LABELS[state]})`}
              onClick={() => {
                onChoose({
                  seat: title,
                  round: round.n,
                  startedAt: startedAt ?? runStartedAt ?? null,
                  endedAt: endedAt ?? null
                })
              }}
            >
              <span className='row-span-3 self-start'>
                <ActivityGlyph mark={seatMark(seat)} state={state} seat={title} />
              </span>
              <Text as='span' size='sm' className='truncate'>
                {title}
              </Text>
              {reviewer ? <Verdict reviewer={reviewer} /> : <span />}
              <Text as='span' size='xs' family='mono' tone='muted' className='col-span-2 truncate'>
                {clockText(startedAt ?? null, timeZone)} → {clockText(endedAt ?? null, timeZone)} ·{' '}
                {durationText(elapsed(startedAt, endedAt))}
              </Text>
              <Text
                as='span'
                size='xs'
                family='mono'
                tone='muted'
                className='col-span-2 min-h-lh truncate'
                data-seat-detail
                {...(reviewer ? { 'data-verdict-counts': '' } : {})}
              >
                {seat === 'developer' ? `confidence ${confidenceText(round)}` : (counts ?? '')}
              </Text>
            </Button>
          </div>
        )
      })}
    </Card>
  )
}

/** The run's rounds: drawn again when the task changes, not when the clock ticks. */
const Rounds = memo(function Rounds({ task, onChoose }: { task: TaskView; onChoose: (turn: TerminalTurn) => void }) {
  const latest = task.rounds.at(-1)?.n ?? 0
  const unreached = Math.max(0, (task.roundLimit ?? latest) - latest)
  return (
    <section aria-label='Rounds' className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-baseline gap-3.5'>
        <SectionHeading>Rounds</SectionHeading>
        <Text as='span' size='xs' tone='muted'>
          Click an agent: the terminal jumps to its turn.
        </Text>
      </div>
      {/* One row of rounds that scrolls sideways, as the board's round columns do, however many rounds the run reaches. */}
      <div className='flex gap-3 overflow-x-auto pb-2'>
        {task.rounds.map((round) => (
          <RoundCard
            key={round.n}
            round={round}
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
    </section>
  )
})

type Detail = [label: string, value: string]

function DetailRows({ rows }: { rows: Detail[] }) {
  return rows.map(([label, value]) => (
    <div key={label} className='flex flex-wrap items-baseline justify-between gap-2'>
      <Text as='span' size='sm'>
        {label}
      </Text>
      <Text as='span' size='sm' family='mono' className='wrap-anywhere'>
        {value}
      </Text>
    </div>
  ))
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card variant='flat' role='region' aria-label={title} className='flex flex-col gap-2.5 p-4'>
      <SectionHeading>{title}</SectionHeading>
      {children}
    </Card>
  )
}

function timeByRole(task: TaskView, now: number): Detail[] {
  const byRole = new Map<string, number | null>([['developer', null]])
  for (const role of task.reviewerRoles) byRole.set(role, null)
  const incomplete = new Set<string>()
  for (const round of task.rounds) {
    for (const { seat, state, startedAt, endedAt } of round.seats) {
      if (state === 'not_started') continue
      const ms = elapsed(startedAt, endedAt)
      if (ms === null) incomplete.add(seat)
      byRole.set(seat, (byRole.get(seat) ?? 0) + (ms ?? 0))
    }
  }
  const { state, attentionSince, waitedMs } = task
  const hasOpenWait = state !== 'running' && state !== 'merged' && state !== 'closed'
  const openWait = hasOpenWait ? elapsed(attentionSince, now) : 0
  const rows = Array.from(
    byRole,
    ([seat, ms]): Detail => [seatTitle(seat), durationText(incomplete.has(seat) ? null : ms)]
  )
  rows.push(['Waiting on you', durationText(waitedMs == null || openWait === null ? null : waitedMs + openWait)])
  return rows
}

type TokenCount = { known: number | null; partial: boolean }
const tokenNumber = new Intl.NumberFormat('en-US')

function tokenCount(usage: TokensView[string] | undefined): TokenCount {
  const { input, output, unknownTurns } = usage ?? { input: null, output: null, unknownTurns: 0 }
  return {
    known: input == null && output == null ? null : (input ?? 0) + (output ?? 0),
    partial: input == null || output == null || unknownTurns > 0
  }
}

function tokenText({ known, partial }: TokenCount): string {
  if (known === null) return UNKNOWN
  return tokenNumber.format(known) + (partial ? ' + unknown' : '')
}

function taskTokenCount(tokens: TokensView, rounds: RoundView[]): TokenCount {
  const missingCompletedSeat = rounds.some(({ seats }) =>
    seats.some(
      ({ seat, state, endedAt }) =>
        (endedAt != null || state === 'done' || state === 'changes_requested') && !Object.hasOwn(tokens, seat)
    )
  )
  const total: TokenCount = { known: null, partial: missingCompletedSeat }
  for (const usage of Object.values(tokens)) {
    const count = tokenCount(usage)
    total.partial ||= count.partial
    if (count.known !== null) total.known = (total.known ?? 0) + count.known
  }
  return total
}

function Tokens({ rounds, tokens }: { rounds: RoundView[]; tokens: TokensView }) {
  const counts = rounds.map((round) => {
    const usage = new Map(Object.entries(round.tokens ?? {}))
    const roles = new Set(usage.keys())
    for (const { seat, state } of round.seats) {
      if (state !== 'not_started') roles.add(seat)
    }
    return { n: round.n, rows: Array.from(roles, (role) => ({ role, count: tokenCount(usage.get(role)) })) }
  })
  const total = taskTokenCount(tokens, rounds)
  total.partial ||= counts.some(({ rows }) => rows.length === 0 || rows.some(({ count }) => count.partial))
  return (
    <Panel title='Tokens'>
      {counts.map(({ n, rows }) => (
        <Flex key={n} direction='column' gap={1}>
          <PageHeading level={3} size='xs' family='mono' tone='muted'>
            Round {n}
          </PageHeading>
          {rows.length ? (
            <DetailRows rows={rows.map(({ role, count }) => [seatTitle(role), tokenText(count)])} />
          ) : (
            <Fact>{UNKNOWN}</Fact>
          )}
        </Flex>
      ))}
      <DetailRows rows={[['Total', tokenText(total)]]} />
    </Panel>
  )
}

function Details({ repository, task, now }: { repository: string; task: TaskView; now: number }) {
  return (
    <Flex role='complementary' aria-label='Task details' direction='column' gap={5} className='min-w-0'>
      <Panel title='Where the time went'>
        <DetailRows rows={timeByRole(task, now)} />
      </Panel>
      <Tokens rounds={task.rounds} tokens={task.tokens} />
      <Panel title='Stated confidence'>
        {task.rounds.length ? (
          <DetailRows rows={task.rounds.map((round) => [`Round ${round.n}`, confidenceText(round)])} />
        ) : (
          <Fact>{UNKNOWN}</Fact>
        )}
      </Panel>
      <Panel title='Facts'>
        <DetailRows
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
  )
}

export function TaskPageView(props: TaskPageViewProps) {
  return (
    <PictureContext.Provider value={props.picture ?? false}>
      <TaskPageBody {...props} />
    </PictureContext.Provider>
  )
}

function TaskPageBody({ repository, taskNumber, task, now, read, backHref, picture }: TaskPageViewProps) {
  const [scrollToTurn, setScrollToTurn] = useState<TerminalTurn>()
  const state = task && STATES[task.state]
  return (
    <div className='flex flex-col'>
      <div className='flex flex-col gap-2.5 border-b border-border px-4 pt-5.5 pb-5 sm:px-7'>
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
            {task?.title ?? `Task ${taskNumber}`}
          </PageHeading>
          {state && (
            <Badge variant='status' size='sm' tone={state.tone} data-task-state-badge>
              {state.label}
            </Badge>
          )}
        </div>
        {task && <TaskFactsLine repository={repository} task={task} now={now} />}
      </div>
      {task && PERSON_NEEDED_STATES.includes(task.state) && (
        <WaitingCard repository={repository} task={task} now={now} />
      )}
      <div
        className={cn('grid items-start gap-7 px-4 pt-6 pb-7 sm:px-7', task && 'lg:grid-cols-[minmax(0,1fr)_340px]')}
      >
        <div className='flex min-w-0 flex-col gap-7'>
          {task && <Rounds task={task} onChoose={setScrollToTurn} />}
          <section aria-label='Terminal' className='flex flex-col gap-3'>
            <SectionHeading>Terminal</SectionHeading>
            <TaskTerminal
              repository={repository}
              task={taskNumber}
              read={read}
              embedded
              picture={picture}
              scrollToTurn={scrollToTurn}
              timeZone={task?.timeZone}
            />
          </section>
        </div>
        {task && <Details repository={repository} task={task} now={now} />}
      </div>
    </div>
  )
}
