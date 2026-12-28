import {
  STATISTICS_PERIOD_LABELS,
  STATISTICS_PROCESS_LABELS,
  type StatisticsFilters,
  type StatisticsGap,
  type StatisticsPicture
} from '@vinaya/statistics'
import { UnreadMark } from '../brain/unread-mark'
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Button,
  DescriptionItem,
  DescriptionList,
  StatePanel
} from '../components'
import { NextLink } from '../lib/next-link'

/**
 * The board's states other than its answers once read: an empty Log, a Log not read, and a source not reached. Each says
 * what it knows and draws no figure it does not have.
 */

type StatisticsBoardState = StatisticsPicture['kind'] | 'failed' | 'partial'

/**
 * The state a picture puts the board in. A picture with no run is `empty` only when every source was read: with no
 * source reached it `failed`, and with one missing it is `partial`, because the missing source may hold runs.
 */
export function statisticsBoardState(picture: StatisticsPicture): StatisticsBoardState {
  if (picture.kind !== 'empty' || picture.gap === null) return picture.kind
  return picture.gap.sources.some((source) => source.reached) ? 'partial' : 'failed'
}

/** What an empty board says: no runs of the chosen process in the period, named, or the whole Log empty. */
function emptyWords(filters: StatisticsFilters | undefined, fixedPeriod: boolean): { title: string; text: string } {
  if (filters) {
    const period = filters.period !== 'all' ? ` in the ${STATISTICS_PERIOD_LABELS[filters.period].toLowerCase()}` : ''
    const name = STATISTICS_PROCESS_LABELS[filters.process]
    return {
      title: `No finished ${name} runs${period}`,
      text:
        filters.process === 'vinaya-strict'
          ? `${fixedPeriod ? 'Finish' : 'Pick a longer period, or finish'} a task with Vinaya connected to the Log.`
          : `A run counts as ${name} only when its run start names that workflow; a run that names only the agent that ran it (Claude Code, Codex) is not counted. Pick another workflow${fixedPeriod ? '' : ' or a longer period'}.`
    }
  }
  return {
    title: 'No finished runs in the Log yet',
    text: 'Statistics read only what the Log records. Connect a workflow to the Log, finish one task, and the eleven answers fill in.'
  }
}

/** An empty board: the whole Log, or only what `filters` pick, with one line on how a workflow connects to the Log. */
export function StatisticsEmpty({
  connectHref,
  filters,
  fixedPeriod = false,
  picture = false
}: {
  connectHref: string
  filters?: StatisticsFilters
  /** The page offers no choice of period, so none is suggested. */
  fixedPeriod?: boolean
  /** Draw the title as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  const words = emptyWords(filters, fixedPeriod)
  return (
    <StatePanel
      state='empty'
      title={words.title}
      level={picture ? undefined : 2}
      data-slot='statistics-empty'
      action={
        <Button asChild variant='outline' size='sm'>
          <NextLink href={connectHref} variant='unstyled'>
            How to connect a workflow
          </NextLink>
        </Button>
      }
    >
      {words.text}
    </StatePanel>
  )
}

/** Each source a picture read from, and what came of it. */
function Sources({ gap }: { gap: StatisticsGap }) {
  return (
    <DescriptionList className='gap-1.5'>
      {gap.sources.map((source) => (
        <DescriptionItem key={source.name} size='sm' term={source.name} tone={source.reached ? 'success' : 'warning'}>
          {source.detail}
        </DescriptionItem>
      ))}
    </DescriptionList>
  )
}

/** A Log that could not be read: no figure, no count and no word on whether there are runs, only that it is not known. */
export function StatisticsFailed({
  gap,
  onRetry,
  retrying,
  picture = false
}: {
  gap: StatisticsGap
  onRetry?: () => void
  /** The Log is being read again. */
  retrying?: boolean
  /** Draw the title as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  return (
    <StatePanel
      state='failed'
      title='Statistics could not be read'
      mark={<UnreadMark />}
      level={picture ? undefined : 2}
      detail={<Sources gap={gap} />}
      onRetry={onRetry}
      retrying={retrying}
      data-slot='statistics-failed'
    >
      The Log was not read, so no answer shows, and whether there are finished runs is not known.
    </StatePanel>
  )
}

/** No run in the sources that were read, with one not reached: said as that, never as no runs at all. */
export function StatisticsPartlyRead({
  gap,
  onRetry,
  retrying,
  picture = false
}: {
  gap: StatisticsGap
  onRetry?: () => void
  /** The Log is being read again. */
  retrying?: boolean
  /** Draw the title as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  return (
    <StatePanel
      state='partial'
      title='No finished run in what was read'
      level={picture ? undefined : 2}
      detail={<Sources gap={gap} />}
      onRetry={onRetry}
      retrying={retrying}
      data-slot='statistics-partly-read'
    >
      A source was not reached, and it may hold runs that would be counted here.
    </StatePanel>
  )
}

/** A source not reached: named, with what was read instead; the answers from the sources that were read stay. */
export function StatisticsGapNotice({
  gap,
  onRetry,
  retrying
}: {
  gap: StatisticsGap
  onRetry?: () => void
  /** The Log is being read again. */
  retrying?: boolean
}) {
  return (
    <Alert variant='warning' data-slot='statistics-gap'>
      <AlertTitle>{gap.title}</AlertTitle>
      <AlertDescription>{gap.text}</AlertDescription>
      <Sources gap={gap} />
      {onRetry ? (
        <AlertAction>
          <Button variant='outline' size='sm' loading={retrying} onClick={onRetry}>
            Try again
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  )
}
