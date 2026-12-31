'use client'

import {
  addressWith,
  Brief,
  Button,
  counted,
  dayText,
  firstSentence,
  NextLink,
  NotRead,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ProposalNotices,
  Reading,
  Screen,
  ScreenBar,
  slug,
  sourcesText,
  StatePanel,
  StatusBadge,
  StatusMenu,
  type Stood,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  UnreadMark,
  useAnswer,
  useMoreOnScroll,
  Words
} from '@vinaya/ui'
import { countText } from '@vinaya/ui/format'
import { ChevronRight, Info } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { PROPOSALS_ROUTE, type ProposalAnswer, type ProposalRow, type ProposalsAnswer } from '@vinaya/statistics'
import { ProposalView } from './proposal-view'

/**
 * The stored proposals of the chosen repository, one list in the server's order, or the one the page address names.
 * The page decides nothing and starts nothing.
 */

/** The query parameter that names the opened proposal. */
export const PROPOSAL_PARAM = 'id'
const STATUS_PARAM = 'status'

/** Where a proposal stands, in the words and colours the Findings list uses for the same thing. */
function standing({ group, decided }: ProposalRow): Stood {
  const status = decided?.decision ?? (group === 'no-cause' ? 'cause not found' : 'proposal waiting')
  return { status, statusWords: status }
}

/** How many are drawn at first, and how many more each time the end comes near. */
const STEP = 20

/** Under `xl` of the table's own width a row is a block: the finding, then its facts two to a line. */
const ROW =
  'relative @max-xl/tbl:grid @max-xl/tbl:grid-cols-[3fr_2fr] @max-xl/tbl:items-center @max-xl/tbl:gap-x-3 @max-xl/tbl:gap-y-2 @max-xl/tbl:px-4 @max-xl/tbl:py-3.5'
const CELL = '@max-xl/tbl:p-0'

function ProposalsTable({ proposals, hrefOf }: { proposals: readonly ProposalRow[]; hrefOf: (id: string) => string }) {
  const { shown, end } = useMoreOnScroll(proposals.length, STEP)
  return (
    <>
      <Table aria-label='Proposals, those waiting for you first' containerClassName='bg-card'>
        <TableHeader className='@max-xl/tbl:hidden'>
          <TableRow>
            <TableHead>Proposal</TableHead>
            <TableHead className='text-right'>Times</TableHead>
            <TableHead className='text-right'>Date</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className='@max-4xl/tbl:hidden'>
              <span className='sr-only'>Open</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {proposals.slice(0, shown).map((proposal) => {
            const { finding } = proposal
            const why = proposal.cause ?? proposal.missingEvidence
            return (
              // the link's target is the whole row
              <TableRow key={proposal.id} className={ROW}>
                <TableCell className={`${CELL} @max-xl/tbl:col-span-full @xl/tbl:w-full`}>
                  <Text as='div' size='md' weight='medium' tone='foreground'>
                    <NextLink
                      href={hrefOf(proposal.id)}
                      variant='unstyled'
                      className='wrap-anywhere after:absolute after:inset-0'
                    >
                      {firstSentence(finding.detail).first}
                    </NextLink>
                  </Text>
                  {why === null ? null : (
                    <div className='max-w-prose'>
                      <Brief>{why}</Brief>
                    </div>
                  )}
                </TableCell>
                <TableCell className={`${CELL} whitespace-nowrap tabular-nums @xl/tbl:text-right`}>
                  {finding.count === undefined ? (
                    <Text as='span' size='sm' tone='muted'>
                      not known
                    </Text>
                  ) : (
                    <>
                      {countText(finding.count)}
                      <span className='@xl/tbl:hidden'>{finding.count === 1 ? ' time' : ' times'}</span>
                    </>
                  )}
                </TableCell>
                <TableCell className={`${CELL} whitespace-nowrap text-right text-muted-foreground`}>
                  {dayText(proposal.date)}
                </TableCell>
                <TableCell className={`${CELL} @max-xl/tbl:col-span-full`}>
                  <StatusBadge finding={standing(proposal)} />
                </TableCell>
                <TableCell className='@max-4xl/tbl:hidden'>
                  <ChevronRight aria-hidden className='size-4 text-muted-foreground' />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      {shown < proposals.length ? <div ref={end} aria-hidden className='h-px' /> : null}
    </>
  )
}

/** What this screen is and what was read, behind a small button beside the count. */
function AboutProposals({ answer }: { answer: ProposalsAnswer }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant='ghost' size='icon-sm' aria-label='About proposals' className='text-muted-foreground'>
          <Info aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' aria-label='About proposals' className='flex w-80 flex-col gap-2'>
        <Words>
          What investigations proposed. You decide each one by running a command; this page changes nothing.
        </Words>
        <Words muted>
          {answer.repository} · {sourcesText(answer.sources)}
        </Words>
      </PopoverContent>
    </Popover>
  )
}

/** One sentence that says what waits for the reader. */
function Standing({ proposals }: { proposals: readonly ProposalRow[] }) {
  const waiting = proposals.filter((proposal) => proposal.group === 'waiting').length
  return (
    <Text as='p' size='lg' weight='semibold' tone='foreground' className='m-0'>
      {counted(proposals.length, 'proposal')}.{' '}
      {waiting === 0
        ? 'None waits for your decision.'
        : `${countText(waiting)} ${waiting === 1 ? 'waits' : 'wait'} for your decision.`}
    </Text>
  )
}

function ProposalList({ repository }: { repository: string | null }) {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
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
  const chosen = params.get(STATUS_PARAM) ?? 'all'
  const listed = proposals?.filter((proposal) => {
    const { status } = standing(proposal)
    return chosen === 'all' || (status !== null && slug(status) === chosen)
  })
  return (
    <Screen
      slot='proposals'
      state={proposals === null ? 'not-read' : 'read'}
      bar={
        <ScreenBar
          title='Proposals'
          about={<AboutProposals answer={read.value} />}
          view={
            proposals?.length ? (
              <StatusMenu
                findings={proposals.map(standing)}
                chosen={chosen}
                onChoose={(next) =>
                  router.replace(addressWith(pathname, params, { [STATUS_PARAM]: next === 'all' ? null : next }), {
                    scroll: false
                  })
                }
              />
            ) : undefined
          }
        />
      }
    >
      {proposals?.length ? <Standing proposals={proposals} /> : null}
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
          A proposal appears after a finding is investigated.
        </StatePanel>
      ) : listed?.length === 0 ? (
        <StatePanel
          state='empty'
          title='No proposal has this status'
          action={
            <NextLink href={addressWith(pathname, params, { [STATUS_PARAM]: null })}>Show all proposals</NextLink>
          }
        />
      ) : (
        <ProposalsTable
          key={`${read.value.repository} ${chosen}`}
          proposals={listed ?? []}
          hrefOf={(id) => addressWith(pathname, params, { [PROPOSAL_PARAM]: id })}
        />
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
            No proposal is stored under this address for the chosen repository.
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
