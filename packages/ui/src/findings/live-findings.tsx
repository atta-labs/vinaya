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
import { ChevronRight, Info } from 'lucide-react'
import {
  Alert,
  AlertTitle,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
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
import { ScreenBar } from '../brain/screen-bar'
import { countText } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { useMoreOnScroll } from '../lib/use-more-on-scroll'
import { StatisticsAnswerCard } from '../statistics/answer-card'
import { StatisticsSegmentBar } from '../statistics/parts'
import { FindingView } from './finding-view'
import {
  addressWith,
  CauseLine,
  counted,
  dayText,
  JudgedLine,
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
  timeText,
  minutesText
} from './parts'

/**
 * Findings of one repository, computed by the server behind `endpoint`: the list, in the server's order, or the one
 * finding the page address names. The page sorts and counts nothing. The Brain draws it with `decisions`, over the stored
 * proposals and judgements; the public site has neither, so it draws no status, valid mark, state, task link or
 * history and offers no command.
 */

/** The query parameter that names the opened finding. */
export const FINDING_PARAM = 'finding'
const PERIOD_PARAM = 'period'
const VIEW_PARAM = 'view'

const PERIOD_LABELS: Record<FindingsPeriodName, string> = { '7d': '7 days', '30d': '30 days', all: 'All runs' }

/** A column's name beside its figure, where the row is a block and has no head over it. */
function Label({ children }: { children: string }) {
  return (
    <Text as='span' size='sm' tone='muted' className='@xl/tbl:hidden'>
      {children}{' '}
    </Text>
  )
}

/** From `xl` of the table's own width its columns stand, without the bar until `4xl`. Under it a row is a block: the finding,
 * then its four facts two to a line, each at the same place in every row. */
const ROW =
  'relative @max-xl/tbl:grid @max-xl/tbl:grid-cols-[3fr_2fr] @max-xl/tbl:gap-x-3 @max-xl/tbl:items-baseline @max-xl/tbl:gap-y-1.5 @max-xl/tbl:px-4 @max-xl/tbl:py-3.5'
const CELL = '@max-xl/tbl:p-0 @max-xl/tbl:text-left @xl/tbl:@max-5xl/tbl:px-3 @xl/tbl:@max-5xl/tbl:first:pl-4'

/** The last seen column makes room for the status in a table too narrow for both; the opened finding says it. */
const GIVES_WAY = '@xl/tbl:@max-3xl/tbl:hidden'
const HEAD = '@max-5xl/tbl:px-3 @max-5xl/tbl:first:pl-4'

/** The time lost in a few words, for one row; how many times have no recorded time is on the opened finding. */
function Lost({ finding }: { finding: FindingAnswer }) {
  const { loss } = finding
  if (loss === undefined) return lostText(finding)
  if (loss.knownMinutes === 0 && loss.missingTimes > 0) return 'not recorded'
  return (
    <>
      {/* the column's head says "at least" once for every row */}
      {loss.missingTimes > 0 ? <span className='@xl/tbl:sr-only'>at least </span> : null}
      <Text as='span' size='md' weight='semibold' tone='foreground' className='tabular-nums'>
        {minutesText(loss.knownMinutes)}
      </Text>
    </>
  )
}

/** How many are drawn at first, and how many more each time the end comes near. */
const STEP = 20

const largestOf = (findings: readonly FindingAnswer[]) =>
  Math.max(0, ...findings.map((finding) => finding.loss?.knownMinutes ?? 0))
const shareOf = (finding: FindingAnswer, largest: number) =>
  largest > 0 ? (finding.loss?.knownMinutes ?? 0) / largest : 0
const fillOf = (finding: FindingAnswer, decisions: boolean) =>
  decisions ? (standingOf(finding.status)?.fill ?? 'muted') : 'warning'

type Listed = { findings: readonly FindingAnswer[]; hrefOf: (key: string) => string; decisions: boolean }

function FindingsTable({ findings, hrefOf, decisions }: Listed) {
  const { shown, end } = useMoreOnScroll(findings.length, STEP)
  const largest = largestOf(findings)
  return (
    <>
      <Table aria-label='Findings, most lost time first' containerClassName='bg-card'>
        <TableHeader className='@max-xl/tbl:hidden'>
          <TableRow>
            <TableHead className={HEAD}>Finding</TableHead>
            <TableHead className={`${HEAD} whitespace-nowrap`}>Time lost, at least</TableHead>
            <TableHead className={`${HEAD} text-right`}>Times</TableHead>
            <TableHead className={`${HEAD} text-right`}>Tasks</TableHead>
            <TableHead className={`${HEAD} whitespace-nowrap text-right ${decisions ? GIVES_WAY : ''}`}>
              Last seen
            </TableHead>
            {decisions ? <TableHead className={HEAD}>Status</TableHead> : null}
            <TableHead className='@max-4xl/tbl:hidden'>
              <span className='sr-only'>Open</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {findings.slice(0, shown).map((finding) => (
            // the link's target is the whole row
            <TableRow key={finding.key} className={ROW}>
              <TableCell className={`${CELL} @max-xl/tbl:col-span-full @xl/tbl:w-full @xl/tbl:min-w-32`}>
                <Text as='div' size='md' weight='medium' tone='foreground'>
                  <NextLink
                    href={hrefOf(finding.key)}
                    variant='unstyled'
                    className='wrap-anywhere after:absolute after:inset-0'
                  >
                    {firstSentence(finding.detail).first}
                  </NextLink>
                </Text>
                {decisions ? <CauseLine finding={finding} brief /> : null}
                {decisions ? <JudgedLine finding={finding} /> : null}
              </TableCell>
              <TableCell className={`${CELL} whitespace-nowrap`}>
                <div className='flex items-baseline gap-1 @xl/tbl:items-center @4xl/tbl:gap-4'>
                  <Label>{finding.loss?.knownMinutes ? 'Lost' : 'Time lost'}</Label>
                  <span className='@4xl/tbl:w-20'>
                    <Lost finding={finding} />
                  </span>
                  <StatisticsSegmentBar
                    segments={[{ share: shareOf(finding, largest), tone: fillOf(finding, decisions) }]}
                    className='hidden h-1 w-40 @4xl/tbl:flex'
                  />
                </div>
              </TableCell>
              <TableCell className={`${CELL} whitespace-nowrap text-right tabular-nums @max-xl/tbl:row-start-3`}>
                <Label>Times</Label>
                {countText(finding.count)}
              </TableCell>
              <TableCell className={`${CELL} text-right tabular-nums @max-xl/tbl:row-start-3`}>
                <Label>Tasks</Label>
                {countText(finding.tasks.length)}
              </TableCell>
              <TableCell
                className={`${CELL} whitespace-nowrap text-right text-muted-foreground @max-xl/tbl:col-start-2 @max-xl/tbl:row-start-2 ${decisions ? GIVES_WAY : ''}`}
              >
                <span className='@max-xs/tbl:sr-only'>
                  <Label>Seen</Label>
                </span>
                {dayText(finding.lastSeen)}
              </TableCell>
              {decisions ? (
                <TableCell className={`${CELL} @max-xl/tbl:col-span-full @xl/tbl:whitespace-nowrap`}>
                  <StatusBadge finding={finding} />
                </TableCell>
              ) : null}
              <TableCell className='@max-4xl/tbl:hidden'>
                <ChevronRight aria-hidden className='size-4 text-muted-foreground' />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {shown < findings.length ? <div ref={end} aria-hidden className='h-px' /> : null}
    </>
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
  const share = shareOf(finding, largest)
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
    segments: share > 0 ? [{ share, tone: fillOf(finding, decisions) }] : [],
    line: `${often}, last ${dayText(finding.lastSeen)}.`,
    notKnown: loss?.missingTimes ?? 0
  }
}

function FindingCards({ findings, hrefOf, decisions }: Listed) {
  const { shown, end } = useMoreOnScroll(findings.length, STEP)
  const largest = largestOf(findings)
  return (
    <div>
      <div className='grid gap-3 @min-[701px]:grid-cols-2 @min-[1101px]:grid-cols-3'>
        {findings.slice(0, shown).map((finding, at) => (
          <StatisticsAnswerCard
            key={finding.key}
            answer={findingCard(finding, at, largest, decisions)}
            href={hrefOf(finding.key)}
            badge={decisions ? <StatusBadge finding={finding} /> : undefined}
            underTitle={
              decisions ? (
                <>
                  <CauseLine finding={finding} brief />
                  <JudgedLine finding={finding} />
                </>
              ) : undefined
            }
          />
        ))}
      </div>
      {shown < findings.length ? <div ref={end} aria-hidden className='h-px' /> : null}
    </div>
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

/** What was read and how, behind a small button beside the count. */
function AboutReading({ answer }: { answer: FindingsAnswer }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant='ghost' size='icon-sm' aria-label='What was read' className='text-muted-foreground'>
          <Info aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' aria-label='What was read' className='w-80'>
        <Coverage answer={answer} />
      </PopoverContent>
    </Popover>
  )
}

const STATUS_PARAM = 'status'
/** A status as the page address writes it. */
const slug = (status: string) => status.replaceAll(' ', '-')

/** The standings some finding has, each in the words shown for it and with how many share it. */
function heldBy(findings: readonly FindingAnswer[]) {
  return STANDINGS.map((standing) => {
    const those = findings.filter((finding) => finding.status === standing.status)
    return { ...standing, words: those[0] ? standingWords(those[0]) : standing.words, count: those.length }
  }).filter((standing) => standing.count > 0)
}

/** One sentence that says how bad it is. */
function Standing({ findings }: { findings: readonly FindingAnswer[] }) {
  const held = heldBy(findings)
  const unseen = held.find((standing) => standing.status === 'new')?.count ?? 0
  const waiting = held.find((standing) => standing.status === 'proposal waiting')?.count ?? 0
  return (
    <Text as='p' size='lg' weight='semibold' tone='foreground' className='m-0'>
      {counted(findings.length, 'finding')}.{unseen ? ` Nobody has looked at ${unseen} of them.` : ''}
      {waiting ? ` ${countText(waiting)} ${waiting === 1 ? 'fix' : 'fixes'} waiting for your decision.` : ''}
    </Text>
  )
}

/** The findings of one standing, or all: a menu of the standings some finding has. */
function StatusMenu({
  findings,
  chosen,
  onChoose
}: {
  findings: readonly FindingAnswer[]
  chosen: string
  onChoose: (status: string) => void
}) {
  const options = [
    { value: 'all', words: 'All statuses', count: findings.length },
    ...heldBy(findings).map(({ status, words, count }) => ({ value: slug(status), words, count }))
  ]
  // a status kept in the address may have no finding in this period: it is still named
  const shown =
    options.find((option) => option.value === chosen)?.words ??
    STANDINGS.find(({ status }) => slug(status) === chosen)?.words ??
    chosen
  return (
    <Select<string> value={chosen} onValueChange={onChoose}>
      <SelectTrigger size='sm' aria-label='Status'>
        <SelectValue>{() => shown}</SelectValue>
      </SelectTrigger>
      <SelectContent aria-label='Status'>
        {options.map(({ value, words, count }) => (
          <SelectItem key={value} value={value}>
            {words} {count}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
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
  const view = params.get(VIEW_PARAM) === 'overview' ? 'overview' : 'list'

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
  const filtered = decisions && answer.findings.length > 0
  const periodMenu = (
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
  )
  return (
    <Screen
      slot='findings'
      state='read'
      bar={
        <ScreenBar
          title='Findings'
          summary={
            // the sentence under the bar says the count too, so a phone's bar keeps its room for the switch
            <span className={filtered ? '@max-[701px]:hidden' : undefined}>
              {countText(answer.findings.length)} in {counted(answer.runsKept, 'run')}
            </span>
          }
          about={<AboutReading answer={answer} />}
          filters={
            filtered ? (
              <>
                {periodMenu}
                <StatusMenu
                  findings={answer.findings}
                  chosen={status}
                  onChoose={(next) =>
                    router.replace(addressWith(pathname, params, { [STATUS_PARAM]: next === 'all' ? null : next }), {
                      scroll: false
                    })
                  }
                />
              </>
            ) : undefined
          }
          view={
            <>
              {filtered ? null : periodMenu}
              <ToggleGroup
                type='single'
                variant='outline'
                size='sm'
                aria-label='View'
                value={view}
                onValueChange={(next) =>
                  router.replace(addressWith(pathname, params, { [VIEW_PARAM]: next === 'overview' ? next : null }), {
                    scroll: false
                  })
                }
              >
                <ToggleGroupItem value='overview'>Overview</ToggleGroupItem>
                <ToggleGroupItem value='list'>List</ToggleGroupItem>
              </ToggleGroup>
            </>
          }
        />
      }
    >
      {filtered ? <Standing findings={answer.findings} /> : null}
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
          <AlertTitle>
            A source of runs was not read, so these figures may miss some runs. {sourcesText(answer.sources)}.
          </AlertTitle>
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
