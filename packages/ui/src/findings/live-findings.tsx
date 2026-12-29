'use client'

import {
  type FindingAnswer,
  FINDINGS_PERIODS,
  FINDINGS_ROUTE,
  type FindingsAnswer,
  type FindingsPeriodName,
  type StatisticsCard
} from '@vinaya/statistics'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useState } from 'react'
import {
  Alert,
  AlertTitle,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatePanel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  ToggleGroup,
  ToggleGroupItem
} from '../components'
import { NextLink } from '../lib/next-link'
import { StatisticsAnswerCard } from '../statistics/answer-card'
import { FindingView } from './finding-view'
import {
  addressWith,
  CauseLine,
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
  STANDINGS,
  standingOf,
  standingWords,
  useAnswer,
  Words,
  firstSentence,
  SHOWN_FIRST,
  timeText,
  Band,
  minutesText
} from './parts'

/**
 * Findings of one repository, computed by the server behind `endpoint`: the list, in the server's order, or the one
 * finding the page address names. The page sorts and counts nothing. The Brain draws it with `decisions`, over the stored
 * proposals of its machine; the public site has none, so it draws no status and offers no command.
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

/** The time lost in a few words, for one row; how many times have no recorded time is on the opened finding. */
function shortLost(finding: FindingAnswer): string {
  const { loss } = finding
  if (loss === undefined || loss.missingTimes === 0) return lostText(finding)
  return loss.knownMinutes > 0 ? `at least ${minutesText(loss.knownMinutes)}` : 'not recorded'
}

type Listed = { findings: readonly FindingAnswer[]; hrefOf: (key: string) => string; decisions: boolean }

function FindingsTable({ findings, hrefOf, decisions }: Listed) {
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
            {decisions ? <TableHead>Status</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((finding) => (
            <TableRow key={finding.key} className='@max-4xl/tbl:flex @max-4xl/tbl:flex-wrap @max-4xl/tbl:py-2'>
              <TableCell className={`${CELL} @max-4xl/tbl:w-full @4xl/tbl:w-full @4xl/tbl:max-w-0`}>
                <Text as='div' size='md' tone='foreground' className='@4xl/tbl:truncate'>
                  <NextLink href={hrefOf(finding.key)} className='wrap-anywhere'>
                    {firstSentence(finding.detail).first}
                  </NextLink>
                </Text>
                {decisions ? <CauseLine finding={finding} /> : null}
              </TableCell>
              <TableCell className={`${CELL} @4xl/tbl:whitespace-nowrap`}>
                <Label>Time lost</Label>
                {shortLost(finding)}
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
              {decisions ? (
                <TableCell className={`${CELL} @4xl/tbl:whitespace-nowrap`}>
                  <StatusBadge finding={finding} />
                </TableCell>
              ) : null}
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

/** A finding as the Statistics card draws an answer: what it lost, and how big that is beside the largest loss. */
function findingCard(finding: FindingAnswer, at: number, largest: number, decisions: boolean): StatisticsCard {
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
  const share = largest > 0 ? (loss?.knownMinutes ?? 0) / largest : 0
  const tasks = counted(finding.tasks.length, 'task')
  // where the figure is already the count, the line does not say it again
  const often = loss === undefined ? `In ${tasks}` : `${counted(count, 'time')} in ${tasks}`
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
      share > 0
        ? [
            { share, tone: decisions ? (standingOf(finding.status)?.fill ?? 'muted') : 'warning' },
            { share: 1 - share, tone: 'muted' }
          ]
        : [],
    line: `${often}, last ${dayText(finding.lastSeen)}.`,
    notKnown: loss?.missingTimes ?? 0
  }
}

/** Two rows of three: what a desktop screen holds under the page's head. */
const CARDS_FIRST = 6

function FindingCards({ findings, hrefOf, decisions }: Listed) {
  const [all, setAll] = useState(false)
  const shown = all ? findings : findings.slice(0, CARDS_FIRST)
  const largest = Math.max(0, ...findings.map((finding) => finding.loss?.knownMinutes ?? 0))
  return (
    <Band title='Time lost' line='Largest loss first. Each bar is its size beside the largest one.'>
      <div className='grid gap-2 @min-[701px]:grid-cols-2 @min-[1200px]:grid-cols-3'>
        {shown.map((finding, at) => (
          <StatisticsAnswerCard
            key={finding.key}
            answer={findingCard(finding, at, largest, decisions)}
            href={hrefOf(finding.key)}
            badge={decisions ? <StatusBadge finding={finding} /> : undefined}
            underTitle={decisions ? <CauseLine finding={finding} /> : undefined}
          />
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
  const day = dayText(answer.readAt)
  const readTime = timeText(answer.readAt)
  const readWhen =
    day === 'unknown' ? day : day === dayText(new Date().toISOString()) ? `at ${readTime}` : `on ${day} at ${readTime}`
  return (
    <Words muted>
      {answer.repository} · {counted(answer.runsRead, 'run')} read, {answer.runsKept} kept · {periodText(answer)} · read{' '}
      {readWhen}
      {unknownStartExcluded ? ` · ${counted(unknownStartExcluded, 'run')} with no start left out` : ''} ·{' '}
      {sourcesText(answer.sources)} · observed, not a diagnosis
    </Words>
  )
}

const STATUS_PARAM = 'status'
/** A status as the page address writes it. */
const slug = (status: string) => status.replaceAll(' ', '-')

/** One sentence that says how bad it is, then a filter for each standing that some finding has. */
function Standings({
  findings,
  chosen,
  onChoose
}: {
  findings: readonly FindingAnswer[]
  chosen: string
  onChoose: (status: string) => void
}) {
  const held = STANDINGS.map((standing) => {
    const those = findings.filter((finding) => finding.status === standing.status)
    return { ...standing, words: those[0] ? standingWords(those[0]) : standing.words, count: those.length }
  }).filter((standing) => standing.count > 0)
  const unseen = held.find((standing) => standing.status === 'new')?.count ?? 0
  const onlyHere = findings.some((finding) => finding.status === 'new' && finding.statusWords !== 'new')
  const waiting = held.find((standing) => standing.status === 'proposal waiting')?.count ?? 0
  return (
    <div className='flex flex-col items-start gap-3'>
      <Text as='p' size='lg' weight='semibold' tone='foreground' className='m-0'>
        {counted(findings.length, 'finding')}.
        {unseen ? ` Nobody has looked at ${unseen} of them${onlyHere ? ' on this machine' : ''}.` : ''}
        {waiting ? ` ${counted(waiting, 'fix')} waiting for your decision.` : ''}
      </Text>
      {held.length ? (
        <ToggleGroup
          type='single'
          variant='outline'
          size='sm'
          aria-label='Status'
          className='flex-wrap'
          value={chosen}
          onValueChange={onChoose}
        >
          <ToggleGroupItem value='all'>All {findings.length}</ToggleGroupItem>
          {held.map((standing) => (
            <ToggleGroupItem key={standing.status} value={slug(standing.status)}>
              {standing.words} {standing.count}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}
    </div>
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

export function LiveFindings({
  endpoint = FINDINGS_ROUTE,
  periods = FINDINGS_PERIODS,
  decisions = true
}: {
  endpoint?: string
  periods?: readonly FindingsPeriodName[]
  decisions?: boolean
} = {}) {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const period = periods.find((name) => name === params.get(PERIOD_PARAM)) ?? '7d'
  const repository = params.get('repository')
  const query = new URLSearchParams({ ...(repository ? { repository } : {}), period }).toString()
  const { read, retry } = useAnswer<FindingsAnswer>(`${endpoint}?${query}`)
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
          decisions={decisions}
          allRunsHref={
            period === 'all' || !periods.includes('all')
              ? null
              : addressWith(pathname, params, { [PERIOD_PARAM]: 'all' })
          }
        />
      </Screen>
    )
  }
  const missed = answer.sources.some((source) => source.source !== 'proposals' && source.state === 'not-read')
  const status = decisions ? (params.get(STATUS_PARAM) ?? 'all') : 'all'
  const listed = answer.findings.filter(
    (finding) => status === 'all' || (finding.status !== null && slug(finding.status) === status)
  )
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
                {periods.map((name) => (
                  <SelectItem key={name} value={name}>
                    {PERIOD_LABELS[name]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      >
        {answer.findings.length === 0 ? null : !decisions ? (
          <Text as='p' size='lg' weight='semibold' tone='foreground' className='m-0'>
            {counted(answer.findings.length, 'finding')}.
          </Text>
        ) : (
          <Standings
            findings={answer.findings}
            chosen={status}
            onChoose={(next) =>
              router.replace(addressWith(pathname, params, { [STATUS_PARAM]: next === 'all' ? null : next }), {
                scroll: false
              })
            }
          />
        )}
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
      {decisions ? <ProposalNotices sources={answer.sources} unreadable={answer.unreadableProposals} /> : null}
      {answer.findings.length === 0 ? (
        <NoFindings answer={answer} />
      ) : view === 'list' ? (
        <FindingsTable
          key={`${answer.repository} ${period} ${status}`}
          findings={listed}
          decisions={decisions}
          hrefOf={(key) => addressWith(pathname, params, { [FINDING_PARAM]: key })}
        />
      ) : (
        <FindingCards
          key={`${answer.repository} ${period} ${status}`}
          findings={listed}
          decisions={decisions}
          hrefOf={(key) => addressWith(pathname, params, { [FINDING_PARAM]: key })}
        />
      )}
    </Screen>
  )
}
