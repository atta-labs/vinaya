'use client'

import {
  Badge,
  DescriptionItem,
  DescriptionList,
  NextLink,
  StationTile,
  type StationAt,
  TerminalCommand,
  Text,
  Wire
} from '@vinaya/ui'
import { FileSearch, Gavel, GitPullRequest, Lightbulb, Search } from 'lucide-react'
import { decideCommand } from '@/lib/findings/commands'
import type { ProposalAnswer } from '@/lib/findings/types'
import {
  addressWith,
  counted,
  dayText,
  Head,
  Lines,
  ProposalNotices,
  Section,
  Columns,
  Words,
  firstSentence,
  Rest
} from '@/ui/findings/parts'

/** One proposal whole, with a link back to its finding and, while it is open, the two commands that decide it. */

type Citation = ProposalAnswer['proposal']['citations'][number]

function citationText(citation: Citation): string {
  const lines = citation.lineStart === null ? '' : `:${citation.lineStart}-${citation.lineEnd ?? citation.lineStart}`
  const where = [
    citation.runId && `run ${citation.runId}`,
    citation.recordId && `record ${citation.recordId}`,
    citation.path && `${citation.path}${lines}`
  ]
    .filter(Boolean)
    .join(', ')
  return `${citation.kind}${where ? ` (${where})` : ''}: ${citation.shows}`
}

function Command({ does, command }: { does: string; command: string }) {
  return (
    <div className='flex flex-col items-start gap-1.5'>
      <Words muted>{does}</Words>
      <TerminalCommand command={command} size='sm' />
    </div>
  )
}

const DECISION_AT: Record<ProposalAnswer['proposal']['decision'], StationAt> = {
  open: 'idle',
  accepted: 'done',
  dismissed: 'finished'
}

/** Where the proposal got, one station a step: the finding, its investigation, a cause, a change, your decision. */
function Steps({ proposal }: { proposal: ProposalAnswer['proposal'] }) {
  const { established, change, decision } = proposal
  const waiting = decision === 'open' && established
  const steps = [
    { name: 'Finding', note: 'observed', at: 'done', Icon: Search },
    // short names: five stations share a phone's width
    { name: 'Runs', note: `${proposal.runs.read.length} read`, at: 'done', Icon: FileSearch },
    { name: 'Cause', note: established ? 'found' : 'not found', at: established ? 'done' : 'back', Icon: Lightbulb },
    { name: 'Change', note: change ? 'proposed' : 'none', at: change ? 'done' : 'idle', Icon: GitPullRequest },
    {
      name: 'Decision',
      note: waiting ? 'waits for you' : decision,
      at: waiting ? 'waiting' : DECISION_AT[decision],
      Icon: Gavel
    }
  ] as const
  return (
    <ol aria-label='Steps' className='m-0 flex list-none items-start p-0 pt-2'>
      {steps.map(({ name, note, at, Icon }, index) => (
        <li key={name} className='relative flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center'>
          {index < steps.length - 1 ? (
            <Wire done={at === 'done' && steps[index + 1]?.at === 'done'} className='absolute! top-6 left-1/2 w-full' />
          ) : null}
          <StationTile at={at} size='sm'>
            <Icon aria-hidden className='size-5' />
          </StationTile>
          <Text as='span' size='sm' weight='semibold' tone='foreground' className='wrap-anywhere'>
            {name}
          </Text>
          <Text as='span' size='xs' tone='muted'>
            {note}
          </Text>
        </li>
      ))}
    </ol>
  )
}

export function ProposalView({
  answer,
  params,
  back
}: {
  answer: ProposalAnswer
  params: { toString: () => string }
  back: React.ReactNode
}) {
  const { proposal } = answer
  const { finding, coverage } = proposal
  const accept = decideCommand(proposal.id, 'accept')
  const dismiss = decideCommand(proposal.id, 'dismiss')
  const facts: [string, React.ReactNode][] = [
    ['Proposal', proposal.id],
    ['Date', dayText(proposal.date)],
    ['Decision', proposal.decision],
    ['Cause established', proposal.established ? 'yes' : 'no'],
    ['Kind of cause', proposal.kind ?? 'none'],
    ['Agent', proposal.agent],
    ['Model', proposal.model ?? 'unknown'],
    ['Commit', proposal.commit],
    ['Runs behind the finding', proposal.runs.behind],
    ['Runs read by the investigation', proposal.runs.read.length],
    ['Runs that could not be read', proposal.runs.unreadable.length],
    ['Runs kept when investigated', coverage.runsKept ?? 'unknown'],
    ['First run of that period', dayText(coverage.firstStart)],
    ['Last run of that period', dayText(coverage.lastStart)]
  ]
  return (
    <>
      <Head
        back={back}
        eyebrow='Proposal'
        title={firstSentence(finding.detail ?? finding.key).first}
        control={
          <Badge variant='status' size='sm' tone={proposal.decision === 'accepted' ? 'success' : undefined}>
            {proposal.decision}
          </Badge>
        }
      >
        <Rest>{firstSentence(finding.detail ?? finding.key).rest}</Rest>
        <Steps proposal={proposal} />
      </Head>
      <ProposalNotices sources={answer.sources} unreadable={answer.unreadableProposals} />
      <Columns
        main={
          <>
            <Section title={proposal.cause === null ? 'No cause found' : 'Cause'}>
              <Words>{proposal.cause ?? `Missing evidence: ${proposal.missingEvidence ?? 'not said'}`}</Words>
              {proposal.cause !== null && proposal.missingEvidence ? (
                <Words>Missing evidence: {proposal.missingEvidence}</Words>
              ) : null}
            </Section>
            <Section title='Proposed change'>
              <Words>
                {proposal.change ? `${proposal.change.type}: ${proposal.change.description}` : 'No change proposed.'}
              </Words>
              {proposal.expectedEffect ? <Words>Expected effect: {proposal.expectedEffect}</Words> : null}
            </Section>
            {proposal.decision === 'open' && accept && dismiss ? (
              <Section title='Decide'>
                <Words muted>Write your reason between the quotes, then run one in the repository.</Words>
                <Command does='Accept it' command={accept} />
                <Command does='Dismiss it' command={dismiss} />
              </Section>
            ) : null}
            {proposal.decisions.length ? (
              <Section title='Decisions'>
                <Lines
                  items={proposal.decisions.map(
                    (decided) => `${dayText(decided.date)} · ${decided.decision} by ${decided.name}: ${decided.reason}`
                  )}
                />
              </Section>
            ) : null}
            <Section title='What speaks against it'>
              {proposal.against.length ? <Lines items={proposal.against} /> : <Words muted>Nothing recorded.</Words>}
            </Section>
            <Section title='Evidence cited'>
              {proposal.citations.length ? (
                <Lines items={proposal.citations.map(citationText)} />
              ) : (
                <Words muted>Nothing cited.</Words>
              )}
            </Section>
          </>
        }
        side={
          <>
            <Section title='From the finding'>
              <Words muted>
                {answer.repository} · {finding.key} · seen {counted(finding.count ?? 0, 'time')} when investigated
              </Words>
              <div>
                <NextLink href={addressWith('/findings', params, { id: null, finding: finding.key, period: 'all' })}>
                  Open the finding
                </NextLink>
              </div>
            </Section>
            <Section title='Record'>
              <DescriptionList>
                {facts.map(([term, value]) => (
                  <DescriptionItem key={term} term={term} termTone='muted'>
                    {value}
                  </DescriptionItem>
                ))}
              </DescriptionList>
              {proposal.runs.read.length ? (
                <Lines
                  items={proposal.runs.read.map(
                    (run) => `read ${run.runId} · ${dayText(run.startedAt)} · ${counted(run.records, 'record')}`
                  )}
                />
              ) : null}
              {proposal.runs.unreadable.length ? (
                <Lines items={proposal.runs.unreadable.map((run) => `not read ${run}`)} />
              ) : null}
            </Section>
          </>
        }
      />
    </>
  )
}
