'use client'

import { classifyDocumentationSource } from '@harness/kernel/issue-documentation.ts'
import { VINAYA_LOG_ROLES } from '@harness/workflow/integration/log/log-roles'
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
  NextLink,
  Text
} from '@vinaya/ui'
import { useSearchParams } from 'next/navigation'
import { useState, type ReactNode } from 'react'
import {
  isPullRequestUrl,
  type ReviewerView,
  type RoundView,
  type TaskStateName,
  type TaskView,
  type TokensView
} from '@/lib/mission-control-protocol'
import { hrefWithRepository, REPOSITORY_PARAM } from '@/ui/header/screens'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { seatMark } from '@/ui/mission-control/live-list'
import { PERSON_NEEDED_STATES, updateTimeText } from '@/ui/mission-control/task-drawer'
import { TaskTerminal, type TerminalFetch, type TerminalTurn } from './task-terminal'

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
const ROUND_OUTCOMES = { green: 'Green', changes_requested: 'Changes requested', escalated: 'Escalated' }
const VERDICTS = { approve: 'Approved', changes_requested: 'Changes requested', not_reviewed: 'Not reviewed' }

function seatTitle(seat: string): string {
  return VINAYA_LOG_ROLES.find((role) => role.name === seat)?.title ?? seat
}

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
    <Text as='span' size='sm' tone='muted'>
      {children}
    </Text>
  )
}

function RecordedLink({ href, children }: { href: string | null; children: ReactNode }) {
  return href ? (
    <NextLink href={href} variant='link' prefetch={false} target='_blank' rel='noopener noreferrer'>
      {children}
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
    <Flex align='baseline' gap={3} wrap='wrap' aria-label='Task facts'>
      <Fact>{repository}</Fact>
      <RecordedLink href={trackerHref(task.trackerUrl)}>task {task.task}</RecordedLink>
      {task.pr !== null && <RecordedLink href={prHref}>{prHref ? `pull request ${task.pr}` : task.pr}</RecordedLink>}
      <Fact>{task.model ?? 'model unknown'}</Fact>
      <Fact>{task.machine ?? 'machine unknown'}</Fact>
      <Fact>started {updateTimeText(task.startedAt ?? null)}</Fact>
      <Fact>running {durationText(running)}</Fact>
      <Fact>
        round {latestRound} of {task.roundLimit ?? UNKNOWN}
      </Fact>
    </Flex>
  )
}

function WaitingCard({ repository, task, now }: { repository: string; task: TaskView; now: number }) {
  return (
    <Card variant='inset' className='flex flex-col gap-2 p-4'>
      <Heading level={2} size='sm' family='mono'>
        WAITING ON YOU · {durationText(elapsed(task.attentionSince, now))} · SINCE {updateTimeText(task.attentionSince)}
      </Heading>
      <Text size='sm' className='wrap-anywhere'>
        {task.reason ?? UNKNOWN}
      </Text>
      {task.command && (
        <Text size='sm' family='mono' className='whitespace-pre-wrap wrap-anywhere'>
          {task.command}
        </Text>
      )}
      <Text size='sm' tone='muted'>
        Vinaya Brain only reads. Run it from a checkout of {repository}; this page moves on when the loop picks it up.
      </Text>
    </Card>
  )
}

function confidenceText(round: RoundView): string {
  if (round.confidence != null) return `${round.confidence}%`
  return round.n === 1 ? 'not asked in round one' : UNKNOWN
}

function Verdict({ reviewer }: { reviewer: ReviewerView }) {
  const blocking = reviewer.blocking ?? (reviewer.shared ? null : reviewer.findings?.blocking)
  const severities = reviewer.shared ? undefined : reviewer.findings?.severities
  const findings = Object.entries(severities ?? {})
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ')
  return (
    <Flex wrap='wrap' gap={2}>
      <Text as='span' size='sm'>
        {VERDICTS[reviewer.outcome]}
      </Text>
      {blocking != null && (
        <Text as='span' size='sm'>
          Blocking: {blocking}
        </Text>
      )}
      {findings && (
        <Text as='span' size='sm'>
          Findings: {findings}
        </Text>
      )}
    </Flex>
  )
}

function RoundCard({
  round,
  runStartedAt,
  onChoose
}: {
  round: RoundView
  runStartedAt: TaskView['startedAt']
  onChoose: (turn: TerminalTurn) => void
}) {
  return (
    <Card variant='flat' className='flex flex-col gap-3 p-4'>
      <Flex align='baseline' wrap='wrap' gap={3}>
        <Heading level={3} size='sm'>
          Round {round.n}
        </Heading>
        <Fact>
          started {updateTimeText(round.startedAt)} · {durationText(round.wallMs)}
        </Fact>
        <Badge variant='label' size='xs'>
          {round.outcome ? ROUND_OUTCOMES[round.outcome] : UNKNOWN}
        </Badge>
      </Flex>
      {round.seats.map(({ seat, state, startedAt, endedAt }) => {
        const title = seatTitle(seat)
        const reviewer = round.reviewers.find((reviewer) => reviewer.role === seat)
        return (
          <Flex key={seat} align='center' wrap='wrap' gap={3}>
            <Button
              variant='ghost'
              size='sm'
              className='h-auto'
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
              <ActivityGlyph mark={seatMark(seat)} state={state} seat={title} />
              {title}
            </Button>
            <Flex direction='column' gap={1} className='min-w-0'>
              <Text size='sm' tone='muted'>
                {updateTimeText(startedAt ?? null)} → {updateTimeText(endedAt ?? null)} ·{' '}
                {durationText(elapsed(startedAt, endedAt))}
                {seat === 'developer' && ` · confidence ${confidenceText(round)}`}
              </Text>
              {reviewer && <Verdict reviewer={reviewer} />}
            </Flex>
          </Flex>
        )
      })}
    </Card>
  )
}

function Rounds({ task, onChoose }: { task: TaskView; onChoose: (turn: TerminalTurn) => void }) {
  const latest = task.rounds.at(-1)?.n ?? 0
  const unreached = Math.max(0, (task.roundLimit ?? latest) - latest)
  return (
    <Flex role='region' aria-label='Rounds' direction='column' gap={3}>
      <Heading level={2} size='lg'>
        Rounds
      </Heading>
      {task.rounds.map((round) => (
        <RoundCard key={round.n} round={round} runStartedAt={task.startedAt} onChoose={onChoose} />
      ))}
      {Array.from({ length: unreached }, (_, index) => latest + index + 1).map((n) => (
        <Card key={n} variant='flat' className='flex flex-col gap-1 p-4'>
          <Text weight='medium' tone='muted'>
            Round {n}
          </Text>
          <Text size='sm' tone='muted'>
            not started · only if sent back
          </Text>
        </Card>
      ))}
    </Flex>
  )
}

type Detail = [label: string, value: string]

function DetailRows({ rows }: { rows: Detail[] }) {
  return rows.map(([label, value]) => (
    <Flex key={label} justify='between' align='baseline' wrap='wrap' gap={2}>
      <Fact>{label}</Fact>
      <Text as='span' size='sm' className='wrap-anywhere'>
        {value}
      </Text>
    </Flex>
  ))
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card variant='flat' className='flex flex-col gap-2 p-4'>
      <Heading level={2} size='sm'>
        {title}
      </Heading>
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
          <Heading level={3} size='sm'>
            Round {n}
          </Heading>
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
    <Flex role='complementary' aria-label='Task details' direction='column' gap={3} className='min-w-0'>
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
            ['Merged', task.prState === 'merged' ? updateTimeText(task.prStateSince) : 'not yet, per the Log']
          ]}
        />
      </Panel>
    </Flex>
  )
}

type TaskAddress = { repository: string; taskNumber: number }

export function TaskPage({ repository, taskNumber }: TaskAddress) {
  const { state, now } = useSharedMissionControl()
  const task = state.repositories[repository]?.tasks[taskNumber]
  return (
    <TaskPageView
      key={`${repository}#${taskNumber}`}
      repository={repository}
      taskNumber={taskNumber}
      task={task}
      now={now}
    />
  )
}

export function TaskPageView({
  repository,
  taskNumber,
  task,
  now,
  read
}: TaskAddress & { task: TaskView | undefined; now: number; read?: TerminalFetch }) {
  const [scrollToTurn, setScrollToTurn] = useState<TerminalTurn>()
  const chosenRepository = useSearchParams()?.get(REPOSITORY_PARAM) ?? null
  const state = task && STATES[task.state]
  return (
    <Flex direction='column' gap={6}>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <NextLink href={hrefWithRepository('/', chosenRepository)}>Mission Control</NextLink>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator>/</BreadcrumbSeparator>
          <BreadcrumbItem>{repository}</BreadcrumbItem>
          <BreadcrumbSeparator>/</BreadcrumbSeparator>
          <BreadcrumbItem>
            <BreadcrumbPage>{taskNumber}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <Flex direction='column' gap={2}>
        <Flex align='center' gap={3} wrap='wrap'>
          <Heading level={1} size='2xl' className='wrap-anywhere'>
            {task?.title ?? `Task ${taskNumber}`}
          </Heading>
          {state && (
            <Badge variant='status' size='sm' tone={state.tone}>
              {state.label}
            </Badge>
          )}
        </Flex>
        {task && <TaskFactsLine repository={repository} task={task} now={now} />}
      </Flex>
      {task && PERSON_NEEDED_STATES.includes(task.state) && (
        <WaitingCard repository={repository} task={task} now={now} />
      )}
      <Flex className={task ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : 'grid'}>
        <Flex direction='column' gap={4} className='min-w-0'>
          {task && <Rounds task={task} onChoose={setScrollToTurn} />}
          <Flex role='region' aria-label='Terminal' direction='column' gap={3}>
            <Heading level={2} size='lg'>
              Terminal
            </Heading>
            <TaskTerminal repository={repository} task={taskNumber} read={read} embedded scrollToTurn={scrollToTurn} />
          </Flex>
        </Flex>
        {task && <Details repository={repository} task={task} now={now} />}
      </Flex>
    </Flex>
  )
}
