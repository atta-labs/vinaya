'use client'

import {
  Alert,
  AlertTitle,
  Button,
  NextLink,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatePanel,
  StatisticsAnswerCard,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  ToggleGroup,
  ToggleGroupItem
} from '@vinaya/ui'
import type { StatisticsCard } from '@vinaya/statistics'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useState } from 'react'
import {
  type FindingAnswer,
  FINDINGS_PERIODS,
  FINDINGS_ROUTE,
  type FindingsAnswer,
  type FindingsPeriodName
} from '@/lib/findings/types'
import { FindingView } from './finding-view'
import {
  addressWith,
  counted,
  dayText,
  Head,
  lostText,
  NotRead,
  ProposalNotices,
  Reading,
  Screen,
  sourcesText,
  StatusBadge,
  useAnswer,
  Words,
  firstSentence,
  Rest,
  SHOWN_FIRST,
  timeText,
  Band,
  minutesText
} from './parts'

/**
 * Findings of the chosen repository, computed by Studio's server: the list, in the server's order, or the one finding
 * the page address names. The page sorts and counts nothing.
 */

/** The query parameter that names the opened finding. */
export const FINDING_PARAM = 'finding'
const PERIOD_PARAM = 'period'
const VIEW_PARAM = 'view'

const PERIOD_LABELS: Record<FindingsPeriodName, string> = { '7d': '7 days', '30d': '30 days', all: 'All runs' }

/** A column's name beside its figure, where the row is stacked and has no head over it. */
function Label({ children }: { children: string }) {
  return (
    <Text as='span' size='sm' tone='muted' className='@4xl/tbl:hidden'>
      {children}{' '}
    </Text>
  )
}

const CELL = '@max-4xl/tbl:px-4 @max-4xl/tbl:py-1'

function FindingsTable({ findings, hrefOf }: { findings: readonly FindingAnswer[]; hrefOf: (key: string) => string }) {
  const [all, setAll] = useState(false)
  const shown = all ? findings : findings.slice(0, SHOWN_FIRST)
  return (
    <div className='flex flex-col items-start gap-3'>
      <Table aria-label='Findings, most lost time first'>
        <TableHeader className='@max-4xl/tbl:hidden'>
          <TableRow>
            <TableHead>Finding</TableHead>
            <TableHead>Time lost</TableHead>
            <TableHead className='whitespace-nowrap'>How often</TableHead>
            <TableHead>Tasks</TableHead>
            <TableHead>Last seen</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((finding) => (
            <TableRow key={finding.key} className='@max-4xl/tbl:flex @max-4xl/tbl:flex-wrap @max-4xl/tbl:py-2'>
              <TableCell className={`${CELL} @max-4xl/tbl:w-full`}>
                <Text as='div' size='md' tone='foreground'>
                  <NextLink href={hrefOf(finding.key)} className='wrap-anywhere'>
                    {firstSentence(finding.detail).first}
                  </NextLink>
                </Text>
                <Rest>{firstSentence(finding.detail).rest}</Rest>
              </TableCell>
              <TableCell className={`${CELL} @4xl/tbl:w-52`}>
                <Label>Time lost</Label>
                {lostText(finding)}
              </TableCell>
              <TableCell className={`${CELL} whitespace-nowrap`}>
                <Label>How often</Label>
                {counted(finding.count, 'time')}
              </TableCell>
              <TableCell className={CELL}>
                <Label>Tasks</Label>
                {finding.tasks.length}
              </TableCell>
              <TableCell className={`${CELL} whitespace-nowrap`}>
                <Label>Last seen</Label>
                {dayText(finding.lastSeen)}
              </TableCell>
              <TableCell className={`${CELL} @4xl/tbl:w-40`}>
                <StatusBadge finding={finding} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {shown.length < findings.length ? (
        <Button variant='outline' size='sm' onClick={() => setAll(true)}>
          Show all {findings.length}
        </Button>
      ) : null}
    </div>
  )
}

/** A finding as the Statistics card draws an answer: what it lost, and how much of that is recorded. */
function findingCard(finding: FindingAnswer, at: number): StatisticsCard {
  const { loss, count } = finding
  const figure =
    loss === undefined
      ? counted(count, 'time')
      : loss.knownMinutes > 0 || loss.missingTimes === 0
        ? minutesText(loss.knownMinutes)
        : null
  const words =
    loss === undefined
      ? 'seen, time lost not measured'
      : loss.missingTimes === 0
        ? 'lost'
        : figure === null
          ? 'time lost'
          : 'lost, at least'
  const share = loss === undefined || count === 0 ? 0 : (count - loss.missingTimes) / count
  return {
    id: finding.key,
    number: String(at + 1),
    question: firstSentence(finding.detail).first,
    figure,
    figureLabel: words,
    figureTone: 'foreground',
    bars: [],
    unknowns: [],
    note: null,
    coverage: '',
    segments:
      loss === undefined
        ? []
        : [
            { share, tone: 'warning' },
            { share: 1 - share, tone: 'muted' }
          ],
    line: `${counted(count, 'time')} in ${counted(finding.tasks.length, 'task')}, last ${dayText(finding.lastSeen)}. Status: ${finding.statusWords}.`,
    notKnown: loss?.missingTimes ?? 0
  }
}

function FindingCards({ findings, hrefOf }: { findings: readonly FindingAnswer[]; hrefOf: (key: string) => string }) {
  const [all, setAll] = useState(false)
  const shown = all ? findings : findings.slice(0, SHOWN_FIRST)
  return (
    <Band title='Time lost' line='What happens again, largest loss first.'>
      <div className='grid gap-2 @min-[701px]:grid-cols-2 @min-[1200px]:grid-cols-3'>
        {shown.map((finding, at) => (
          <StatisticsAnswerCard key={finding.key} answer={findingCard(finding, at)} href={hrefOf(finding.key)} />
        ))}
      </div>
      {shown.length < findings.length ? (
        <div className='flex justify-center py-1'>
          <Button variant='outline' size='sm' onClick={() => setAll(true)}>
            Show all {findings.length}
          </Button>
        </div>
      ) : null}
    </Band>
  )
}

function periodText({ period }: FindingsAnswer): string {
  if (period.name === 'all') return 'all runs'
  const label = `the last ${PERIOD_LABELS[period.name]}`
  return period.from === null ? label : `${label} (${dayText(period.from)} to ${dayText(period.to)})`
}

function Coverage({ answer }: { answer: FindingsAnswer }) {
  const { unknownStartExcluded } = answer.period
  return (
    <>
      <Words muted>
        {answer.repository} · {counted(answer.runsRead, 'run')} read, {answer.runsKept} kept · {periodText(answer)} ·
        read at {timeText(answer.readAt)}
        {unknownStartExcluded ? ` · ${counted(unknownStartExcluded, 'run')} with no start left out` : ''}
      </Words>
      <Words muted>{sourcesText(answer.sources)}</Words>
    </>
  )
}

/** No finding to list: nothing could be read, nothing was recorded, or nothing was found. */
function NoFindings({ answer }: { answer: FindingsAnswer }) {
  const logs = answer.sources.filter((source) => source.source !== 'proposals')
  if (answer.runsRead === 0 && logs.some((source) => source.state === 'not-read')) {
    return (
      <StatePanel state='failed' title='No records could be read' detail={sourcesText(logs)}>
        What this repository has found is not known.
      </StatePanel>
    )
  }
  return (
    <StatePanel state='empty' title={answer.runsRead === 0 ? 'No runs recorded yet' : 'No findings in this period'}>
      {answer.runsRead === 0
        ? 'Findings appear when tasks run with the Log connected.'
        : 'Nothing recurred often enough in the runs kept.'}
    </StatePanel>
  )
}

export function LiveFindings() {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const period = FINDINGS_PERIODS.find((name) => name === params.get(PERIOD_PARAM)) ?? '7d'
  const repository = params.get('repository')
  const query = new URLSearchParams({ ...(repository ? { repository } : {}), period }).toString()
  const { read, retry } = useAnswer<FindingsAnswer>(`${FINDINGS_ROUTE}?${query}`)
  const opened = params.get(FINDING_PARAM)
  const view = params.get(VIEW_PARAM) === 'list' ? 'list' : 'overview'

  if (read.state === 'reading') {
    return (
      <Screen slot='findings' state='reading'>
        <Reading />
      </Screen>
    )
  }
  if (read.state === 'failed') {
    return (
      <Screen slot='findings' state='failed'>
        <NotRead title='Findings could not be read' message={read.message} onRetry={retry} />
      </Screen>
    )
  }
  const answer = read.value
  const listHref = addressWith(pathname, params, { [FINDING_PARAM]: null })
  if (opened !== null) {
    return (
      <Screen slot='findings' state='one'>
        <FindingView
          finding={answer.findings.find((finding) => finding.key === opened) ?? null}
          answer={answer}
          params={params}
          listHref={listHref}
          allRunsHref={period === 'all' ? null : addressWith(pathname, params, { [PERIOD_PARAM]: 'all' })}
        />
      </Screen>
    )
  }
  const missed = answer.sources.some((source) => source.source !== 'proposals' && source.state === 'not-read')
  return (
    <Screen slot='findings' state='read'>
      <Head
        title='Findings'
        control={
          <div className='flex flex-wrap items-center gap-2'>
            <ToggleGroup
              type='single'
              variant='outline'
              size='sm'
              aria-label='View'
              value={view}
              onValueChange={(next) =>
                router.replace(addressWith(pathname, params, { [VIEW_PARAM]: next === 'list' ? next : null }), {
                  scroll: false
                })
              }
            >
              <ToggleGroupItem value='overview'>Overview</ToggleGroupItem>
              <ToggleGroupItem value='list'>List</ToggleGroupItem>
            </ToggleGroup>
            <Select<string>
              value={period}
              onValueChange={(next) =>
                router.replace(addressWith(pathname, params, { [PERIOD_PARAM]: next === '7d' ? null : next }), {
                  scroll: false
                })
              }
            >
              <SelectTrigger size='sm' aria-label='Period'>
                <SelectValue>{() => PERIOD_LABELS[period]}</SelectValue>
              </SelectTrigger>
              <SelectContent aria-label='Period'>
                {FINDINGS_PERIODS.map((name) => (
                  <SelectItem key={name} value={name}>
                    {PERIOD_LABELS[name]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      >
        <Words>What the records show happening again. A finding is observed, not a diagnosis.</Words>
        <Coverage answer={answer} />
      </Head>
      {answer.tooFew ? (
        <Alert variant='warning'>
          <AlertTitle>
            Too few runs: {answer.tooFew.runsKept} kept, {answer.tooFew.minRuns} needed for recurring counts,{' '}
            {answer.tooFew.missing} missing.
          </AlertTitle>
        </Alert>
      ) : null}
      {missed && answer.runsRead > 0 ? (
        <Alert variant='warning'>
          <AlertTitle>A source of runs was not read, so these figures may miss some runs.</AlertTitle>
        </Alert>
      ) : null}
      <ProposalNotices sources={answer.sources} unreadable={answer.unreadableProposals} />
      {answer.findings.length === 0 ? (
        <NoFindings answer={answer} />
      ) : view === 'list' ? (
        <FindingsTable
          key={`${answer.repository} ${period}`}
          findings={answer.findings}
          hrefOf={(key) => addressWith(pathname, params, { [FINDING_PARAM]: key })}
        />
      ) : (
        <FindingCards
          key={`${answer.repository} ${period}`}
          findings={answer.findings}
          hrefOf={(key) => addressWith(pathname, params, { [FINDING_PARAM]: key })}
        />
      )}
    </Screen>
  )
}
