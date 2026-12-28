'use client'

import { Button, FrameSurface, Heading, NextLink, StatePanel, Text, UnreadMark } from '@vinaya/ui'
import { usePathname, useSearchParams } from 'next/navigation'
import { useState } from 'react'
import {
  PROPOSAL_GROUPS,
  PROPOSALS_ROUTE,
  type ProposalAnswer,
  type ProposalGroup,
  type ProposalRow,
  type ProposalsAnswer
} from '@/lib/findings/types'
import {
  addressWith,
  dayText,
  Head,
  NotRead,
  ProposalNotices,
  Reading,
  Screen,
  sourcesText,
  useAnswer,
  Words,
  firstSentence,
  Band,
  counted
} from '@/ui/findings/parts'
import { ProposalView } from './proposal-view'

/**
 * The stored proposals of the chosen repository, in the server's groups and order, or the one the page address names.
 * The page decides nothing and starts nothing.
 */

/** The query parameter that names the opened proposal. */
export const PROPOSAL_PARAM = 'id'

const GROUP_TITLES: Record<ProposalGroup, string> = {
  waiting: 'Waiting for a decision',
  'no-cause': 'No cause found',
  decided: 'Decided'
}

const GROUP_EMPTY: Record<ProposalGroup, string> = {
  waiting: 'A proposal waits here when an investigation finds a cause.',
  'no-cause': 'An investigation that finds no cause shows what was missing.',
  decided: 'What you accept or dismiss stays here with your reason.'
}

function decisionText({ decided }: ProposalRow): string {
  return decided ? `${decided.decision} by ${decided.name}: ${decided.reason}` : 'not decided'
}

/** A recorded text under its small label. */
function Part({ label, children }: { label: string; children: string }) {
  return (
    <div className='flex flex-col gap-1'>
      <Text as='span' variant='eyebrow' tone='muted'>
        {`${label}: `}
      </Text>
      <Words short>{children}</Words>
    </div>
  )
}

function Row({ proposal, href }: { proposal: ProposalRow; href: string }) {
  const { finding, change } = proposal
  return (
    <FrameSurface edged className='flex flex-col gap-3 px-5 pt-4.5 pb-4'>
      <div className='flex flex-col gap-1'>
        <Heading level={3} size='lg' weight='semibold' leading='snug' tone='foreground' className='m-0'>
          <NextLink href={href} className='wrap-anywhere'>
            {firstSentence(finding.detail).first}
          </NextLink>
        </Heading>
        {finding.count === undefined ? null : (
          <Text as='span' size='sm' tone='muted'>
            {counted(finding.count, 'time')}
          </Text>
        )}
      </div>
      {proposal.cause === null ? (
        <Part label='Missing evidence'>{proposal.missingEvidence ?? 'not said'}</Part>
      ) : (
        <Part label='Cause'>{proposal.cause}</Part>
      )}
      {change ? (
        <Part label={`Proposed change (${change.type})`}>{change.description}</Part>
      ) : (
        <Words muted>No change proposed.</Words>
      )}
      <Text as='p' size='sm' tone='muted' className='m-0 line-clamp-3 wrap-anywhere'>
        {dayText(proposal.date)} · {decisionText(proposal)}
      </Text>
    </FrameSurface>
  )
}

/** What a column shows before it is asked for the rest, so the three stay on one desktop screen. */
const COLUMN_FIRST = 2

/** One group's proposals, the first ones and then all of them on request. */
function Column({
  group,
  rows,
  hrefOf
}: {
  group: ProposalGroup
  rows: ProposalRow[]
  hrefOf: (id: string) => string
}) {
  const [all, setAll] = useState(false)
  return (
    <section data-group={group} className='min-w-0'>
      <Band title={GROUP_TITLES[group]} line={String(rows.length)}>
        {rows.length === 0 ? (
          <FrameSurface edged className='flex'>
            <StatePanel state='empty' title='None.'>
              {GROUP_EMPTY[group]}
            </StatePanel>
          </FrameSurface>
        ) : null}
        {(all ? rows : rows.slice(0, COLUMN_FIRST)).map((proposal) => (
          <Row key={proposal.id} proposal={proposal} href={hrefOf(proposal.id)} />
        ))}
        {!all && rows.length > COLUMN_FIRST ? (
          <Button variant='outline' size='sm' className='self-start' onClick={() => setAll(true)}>
            Show all {rows.length}
          </Button>
        ) : null}
      </Band>
    </section>
  )
}

function ProposalList({ repository }: { repository: string | null }) {
  const params = useSearchParams()
  const pathname = usePathname()
  const query = repository ? `?${new URLSearchParams({ repository })}` : ''
  const { read, retry } = useAnswer<ProposalsAnswer>(`${PROPOSALS_ROUTE}${query}`)
  if (read.state === 'reading') {
    return (
      <Screen slot='proposals' state='reading'>
        <Reading />
      </Screen>
    )
  }
  if (read.state === 'failed') {
    return (
      <Screen slot='proposals' state='failed'>
        <NotRead title='Proposals could not be read' message={read.message} onRetry={retry} />
      </Screen>
    )
  }
  const { proposals, sources, unreadableProposals } = read.value
  return (
    <Screen slot='proposals' state={proposals === null ? 'not-read' : 'read'}>
      <Head title='Proposals'>
        <Words>
          What investigations proposed. You decide each one by running a command; this page changes nothing.
        </Words>
        <Words muted>
          {read.value.repository} · {sourcesText(sources)}
        </Words>
      </Head>
      <ProposalNotices sources={proposals === null ? [] : sources} unreadable={unreadableProposals} />
      {proposals === null ? (
        <StatePanel
          state='failed'
          mark={<UnreadMark />}
          title='Proposals could not be read'
          detail={sourcesText(sources)}
          onRetry={retry}
        >
          Whether there are any is not known.
        </StatePanel>
      ) : proposals.length === 0 ? (
        <StatePanel state='empty' title='No proposals stored'>
          A proposal appears after a finding is investigated on this machine.
        </StatePanel>
      ) : (
        <div className='grid items-start gap-2 sm:gap-4 @min-[900px]:grid-cols-3'>
          {PROPOSAL_GROUPS.map((group) => (
            <Column
              key={group}
              group={group}
              rows={proposals.filter((proposal) => proposal.group === group)}
              hrefOf={(id) => addressWith(pathname, params, { [PROPOSAL_PARAM]: id })}
            />
          ))}
        </div>
      )}
    </Screen>
  )
}

function OneProposal({ id, repository }: { id: string; repository: string | null }) {
  const params = useSearchParams()
  const pathname = usePathname()
  const query = new URLSearchParams({ ...(repository ? { repository } : {}), id }).toString()
  const { read, retry } = useAnswer<ProposalAnswer>(`${PROPOSALS_ROUTE}?${query}`)
  const listHref = addressWith(pathname, params, { [PROPOSAL_PARAM]: null })
  const back = <NextLink href={listHref}>All proposals</NextLink>
  if (read.state === 'reading') {
    return (
      <Screen slot='proposals' state='reading'>
        <Reading />
      </Screen>
    )
  }
  if (read.state === 'failed') {
    return (
      <Screen slot='proposals' state={read.status === 404 ? 'not-found' : 'failed'}>
        {read.status === 404 ? (
          <StatePanel state='not-found' level={1} title='No such proposal' action={back}>
            This machine stores no proposal under this address for the chosen repository.
          </StatePanel>
        ) : (
          <NotRead
            title='The proposal could not be read'
            message={read.sources.length ? sourcesText(read.sources) : read.message}
            onRetry={retry}
          />
        )}
      </Screen>
    )
  }
  return (
    <Screen slot='proposals' state='one'>
      <ProposalView answer={read.value} params={params} back={back} />
    </Screen>
  )
}

export function LiveProposals() {
  const params = useSearchParams()
  const repository = params.get('repository')
  const id = params.get(PROPOSAL_PARAM)
  return id === null ? <ProposalList repository={repository} /> : <OneProposal id={id} repository={repository} />
}
