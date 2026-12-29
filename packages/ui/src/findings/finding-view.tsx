'use client'

import { type FindingAnswer, type FindingsAnswer, type HistoryEntry, investigateCommand } from '@vinaya/statistics'
import { DescriptionItem, DescriptionList, Frame, FrameSurface, Stat, StatePanel, TerminalCommand } from '../components'
import { countText } from '../lib/format'
import { NextLink } from '../lib/next-link'
import { StatisticsBarList } from '../statistics/parts'
import {
  addressWith,
  CauseLine,
  counted,
  dayText,
  Head,
  Lines,
  minutesText,
  Columns,
  ProposalNotices,
  Section,
  StatusBadge,
  Words,
  FirstLines,
  firstSentence,
  linkedText,
  Rest,
  validText
} from './parts'

/**
 * One finding opened: every figure it holds, its tasks and runs and, with `decisions`, where it stands, its history,
 * its stored proposals and the command to copy.
 */

/** A recorded day as its day and month, with the year apart. */
function dayParts(at: string | null | undefined): { value: string; note: string | undefined } {
  const text = dayText(at)
  const year = / \d{4}$/.exec(text)
  return year ? { value: text.slice(0, year.index), note: year[0].trim() } : { value: text, note: undefined }
}

/** The four figures read first, each on its own tile: how often, what it cost, and since when. */
function Headline({ finding }: { finding: FindingAnswer }) {
  const { loss, count } = finding
  const lost =
    loss === undefined || (loss.knownMinutes === 0 && loss.missingTimes > 0) ? null : minutesText(loss.knownMinutes)
  const stats = [
    {
      value: countText(count),
      label: count === 1 ? 'time it happened' : 'times it happened',
      tone: 'warning' as const,
      note: `in ${counted(finding.tasks.length, 'task')}`
    },
    {
      value: lost,
      label: loss && loss.missingTimes > 0 && lost !== null ? 'lost, at least' : 'time lost',
      tone: 'warning' as const,
      note:
        loss === undefined
          ? 'not measured'
          : loss.missingTimes > 0
            ? `unknown for ${loss.missingTimes} of ${counted(count, 'time')}`
            : undefined
    },
    // the year under the day, so a date stays on one line on a phone
    { ...dayParts(finding.firstSeen), label: 'first seen' },
    { ...dayParts(finding.lastSeen), label: 'last seen' }
  ]
  return (
    <Frame className='grid grid-cols-2 @min-[900px]:grid-cols-4'>
      {stats.map((stat) => (
        <FrameSurface key={stat.label} className='flex px-4.5 py-4'>
          <Stat size='lg' value={stat.value} label={stat.label} tone={stat.tone} note={stat.note} />
        </FrameSurface>
      ))}
    </Frame>
  )
}

/** What the reviewers blocked on, the commonest kind first. */
function BlockingKinds({ kinds }: { kinds: Readonly<Record<string, number>> }) {
  const sorted = Object.entries(kinds).sort(([, a], [, b]) => b - a)
  const top = sorted[0]?.[1] ?? 0
  return (
    <Section title='Blocked on' line='Blocking remarks by kind'>
      <StatisticsBarList
        bars={sorted.map(([label, count]) => ({
          label,
          value: String(count),
          share: top > 0 ? count / top : 0,
          tone: 'warning',
          state: 'known'
        }))}
      />
    </Section>
  )
}

type Figure = FindingAnswer['denominator']

const figureText = (figure: Figure, write: (value: number) => string = String): string =>
  figure.known ? write(figure.value) : `unknown: ${figure.reason}`

const countsText = (counts: Readonly<Record<string, number>>): string =>
  Object.entries(counts)
    .map(([name, count]) => `${name} ${count}`)
    .join(', ') || 'none'

function Figures({ finding }: { finding: FindingAnswer }) {
  const { causes, quiet, threshold } = finding
  const facts: [string, React.ReactNode][] = [
    ['Out of', `${figureText(finding.denominator)} (per ${finding.per})`],
    ['Rate', finding.rate === null ? 'unknown' : `${(finding.rate * 100).toFixed(1)}%`],
    ['Runs outside the rate', finding.runsOutsideRate],
    ['Runs', finding.runs],
    ['Tasks', `${finding.tasks.length} of ${finding.keptTasks}`],
    ['Runs with no task', finding.runsWithoutTask],
    ['Rounds', figureText(finding.cost.rounds)],
    ['Runs that stopped', figureText(finding.cost.stops)],
    ['Minutes', figureText(finding.cost.minutes, minutesText)],
    [
      'Quiet since',
      quiet.since === null ? 'unknown' : `${dayText(quiet.since)}, ${counted(quiet.laterRuns ?? 0, 'later run')}`
    ],
    ['Threshold', threshold === null ? 'none' : `${threshold.name} ${threshold.value}`]
  ]
  if (finding.raisedAgain !== undefined) facts.push(['Raised again', counted(finding.raisedAgain, 'time')])
  if (finding.names) facts.push(['Joins the names', finding.names.join(', ')])
  if (causes) {
    facts.push(
      ['Cause as reported', causes.reported],
      ['Causes verified', countsText(causes.verified)],
      ['With no verified cause', causes.unverified]
    )
  }
  return (
    <DescriptionList>
      {facts.map(([term, value]) => (
        <DescriptionItem key={term} term={term} termTone='muted'>
          {value}
        </DescriptionItem>
      ))}
    </DescriptionList>
  )
}

/** The valid mark, the state and each linked task with its recorded merge. */
function WhereItStands({ finding }: { finding: FindingAnswer }) {
  const { valid, state, linkedTasks } = finding
  if (!state) return null
  return (
    <Section title='Where it stands'>
      <DescriptionList>
        <DescriptionItem term='Valid' termTone='muted'>
          {validText(valid ?? null)}
        </DescriptionItem>
        <DescriptionItem term='State' termTone='muted'>
          {state.words}
        </DescriptionItem>
        <DescriptionItem term='Linked tasks' termTone='muted'>
          {linkedTasks?.length ? (
            <Lines
              items={linkedTasks.map((task) =>
                task.mergedAt === null
                  ? `#${task.issue} · merge not recorded`
                  : `#${task.issue} · merged ${dayText(task.mergedAt)}`
              )}
            />
          ) : (
            linkedText(linkedTasks)
          )}
        </DescriptionItem>
      </DescriptionList>
    </Section>
  )
}

const MARKS: Readonly<Record<string, string>> = {
  real: 'Marked real',
  noise: 'Marked noise',
  dismissed: 'Dismissed',
  reopened: 'Reopened'
}

/** One entry of the history in words. A name and a reason are recorded text, drawn as text. */
function eventText(entry: HistoryEntry): string {
  switch (entry.event) {
    case 'first-seen':
      return 'First seen'
    case 'investigation':
      return `Investigated · proposal ${entry.proposalId.slice(-8)}`
    case 'judgement': {
      const what =
        entry.value === 'planned' ? `Planned as task #${entry.issue}` : (MARKS[entry.value] ?? `Judged ${entry.value}`)
      return `${what} by ${entry.name}: ${entry.reason}`
    }
    case 'merge':
      return `Task #${entry.issue} merged`
    case 'return':
      return `Came back in run ${entry.runId}`
  }
}

/** What happened to the finding, in the server's order: oldest first. */
function History({ finding }: { finding: FindingAnswer }) {
  const { history, investigationsRead } = finding
  if (history === undefined) return null
  return (
    <Section title='History' line='Oldest first'>
      {history === null ? (
        <Words muted>Not known: the stored judgements could not be read.</Words>
      ) : history.length === 0 ? (
        <Words muted>Nothing recorded.</Words>
      ) : (
        <Lines items={history.map((entry) => `${dayText(entry.at)} · ${eventText(entry)}`)} />
      )}
      {investigationsRead === false ? (
        <Words muted>Some stored proposals could not be read, so an investigation may be missing.</Words>
      ) : null}
    </Section>
  )
}

export function FindingView({
  finding,
  answer,
  params,
  listHref,
  allRunsHref,
  decisions
}: {
  /**
   * Whether stored proposals and judgements are part of the screen: the status, the valid mark, state, linked tasks
   * and history, the proposals' list and the command that makes one.
   */
  decisions: boolean
  /** `null` when the period's answer holds no finding under the address's key. */
  finding: FindingAnswer | null
  answer: FindingsAnswer
  params: { toString: () => string }
  listHref: string
  allRunsHref: string | null
}) {
  const back = <NextLink href={listHref}>All findings</NextLink>
  if (finding === null) {
    return (
      <StatePanel
        state='not-found'
        level={1}
        title='No such finding in this period'
        action={
          <>
            {allRunsHref ? <NextLink href={allRunsHref}>Look in all runs</NextLink> : null}
            {back}
          </>
        }
      >
        The repository or the period may differ from the one the address was copied from.
      </StatePanel>
    )
  }
  const command = investigateCommand(finding.key)
  return (
    <>
      <Head
        back={back}
        eyebrow='Finding'
        title={firstSentence(finding.detail).first}
        control={decisions ? <StatusBadge finding={finding} /> : undefined}
      >
        {decisions ? <CauseLine finding={finding} /> : null}
        {/* the remarks by kind are drawn as bars below, so their sentence is not said twice */}
        {finding.loss?.blockingKinds ? null : <Rest>{firstSentence(finding.detail).rest}</Rest>}
        <Words muted>
          {answer.repository} · {finding.key} · Observed in the records, not a diagnosis.
        </Words>
      </Head>
      {decisions ? <ProposalNotices sources={answer.sources} unreadable={answer.unreadableProposals} /> : null}
      <Headline finding={finding} />
      <Columns
        main={
          <>
            {finding.loss?.blockingKinds ? <BlockingKinds kinds={finding.loss.blockingKinds} /> : null}
            {decisions ? (
              <>
                <WhereItStands finding={finding} />
                <History finding={finding} />
                <Section title='Investigate'>
                  {command === null ? (
                    <Words>No command is shown: none can be written safely for this finding.</Words>
                  ) : (
                    <>
                      <Words muted>Run it in the repository to look for the cause.</Words>
                      <div>
                        <TerminalCommand command={command} size='sm' />
                      </div>
                    </>
                  )}
                </Section>
                <Section title='Stored proposals'>
                  {finding.proposals.length === 0 ? (
                    <Words muted>
                      {finding.status === null ? 'Not known: the proposals could not be read.' : 'None.'}
                    </Words>
                  ) : (
                    <Lines
                      items={finding.proposals.map((proposal) => (
                        <NextLink
                          key={proposal.id}
                          href={addressWith('/proposals', params, {
                            finding: null,
                            period: null,
                            view: null,
                            id: proposal.id
                          })}
                        >
                          {dayText(proposal.date)} · {proposal.decision} ·{' '}
                          {proposal.established ? 'cause found' : 'no cause found'} · {proposal.id.slice(-8)}
                        </NextLink>
                      ))}
                    />
                  )}
                </Section>
              </>
            ) : null}
            <Section title={`Tasks (${finding.tasks.length})`}>
              {finding.tasks.length === 0 ? (
                <Words muted>No run behind it names a task.</Words>
              ) : (
                <FirstLines key={finding.key} items={finding.tasks} />
              )}
            </Section>
            <Section title={`Example runs (${finding.runIds.length})`}>
              <FirstLines key={finding.key} items={finding.runIds} />
            </Section>
          </>
        }
        side={
          <Section title='Figures'>
            <Figures finding={finding} />
          </Section>
        }
      />
    </>
  )
}
