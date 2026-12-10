import {
  STATISTICS_PERIOD_LABELS,
  STATISTICS_PROCESS_LABELS,
  type StatisticsFilters,
  type StatisticsGap
} from '@vinaya/statistics'
import { TriangleAlert } from 'lucide-react'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { STATISTICS_TONE_INK } from './parts'

/**
 * The board's states other than its answers: reading, an empty Log, and a source not reached. Each says what it
 * knows and draws no figure it does not have.
 */

const PLACEHOLDER = 'rounded-sm bg-muted-foreground/15 animate-pulse motion-reduce:animate-none'

/** One card's place while its runs are read: placeholders, never a partial figure. */
export function StatisticsReadingCard() {
  return (
    <div
      aria-hidden
      data-slot='statistics-reading-card'
      className='mb-4 flex min-h-64 flex-col gap-3.5 rounded-lg border border-border bg-background px-5 py-4.5'
    >
      <div className={cn(PLACEHOLDER, 'h-4 w-3/4')} />
      <div className={cn(PLACEHOLDER, 'h-7 w-2/5')} />
      <div className={cn(PLACEHOLDER, 'h-2 w-full')} />
      <div className={cn(PLACEHOLDER, 'h-2 w-5/6')} />
      <div className={cn(PLACEHOLDER, 'h-2 w-3/5')} />
    </div>
  )
}

/** The board while runs are read: how far it has got, and a placeholder card per answer. */
export function StatisticsReading({
  progress,
  cards = 6
}: {
  progress: { read: number; total: number } | null
  cards?: number
}) {
  return (
    <section aria-label='Reading the Log' aria-busy='true' data-slot='statistics-reading'>
      <div className='flex items-center gap-2.5 border-b border-border px-4 py-4 font-mono text-xs text-muted-foreground min-[701px]:px-6'>
        <span aria-hidden className='size-2 rounded-full bg-primary animate-pulse motion-reduce:animate-none' />
        {progress ? `Reading the Log · ${progress.read} of ${progress.total} runs` : 'Reading the Log'}
      </div>
      <div className='grid grid-cols-1 gap-x-4 p-4 min-[701px]:grid-cols-2 min-[701px]:p-6 min-[1101px]:grid-cols-3'>
        {Array.from({ length: cards }, (_, index) => (
          <StatisticsReadingCard key={index} />
        ))}
      </div>
      <p className='m-0 px-4 pb-6 text-[0.8125rem] text-muted-foreground min-[701px]:px-6'>
        No figure shows until its runs are read; nothing half-counted.
      </p>
    </section>
  )
}

/** What an empty board says: no runs of the chosen process in the period, named, or the whole Log empty. */
function emptyWords(filters: StatisticsFilters | undefined): { title: string; text: string } {
  if (filters) {
    const period = filters.period !== 'all' ? ` in the ${STATISTICS_PERIOD_LABELS[filters.period].toLowerCase()}` : ''
    const name = STATISTICS_PROCESS_LABELS[filters.process]
    return {
      title: `No finished ${name} runs${period}`,
      text:
        filters.process === 'vinaya-strict'
          ? 'Pick a longer period, or finish a task with Vinaya connected to the Log.'
          : `A run counts as ${name} only when its run start names that workflow; a run that names only the agent that ran it (Claude Code, Codex) is not counted. Pick another workflow or a longer period.`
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
  picture = false
}: {
  connectHref: string
  filters?: StatisticsFilters
  /** Draw the title as plain text, so a picture inside a page adds no heading to its outline. */
  picture?: boolean
}) {
  const Title = picture ? 'p' : 'h2'
  const words = emptyWords(filters)
  return (
    <section
      aria-label='No runs yet'
      data-slot='statistics-empty'
      className='m-4 flex min-h-64 flex-col items-center justify-center gap-2.5 rounded-lg border border-dashed border-input bg-background p-6 text-center min-[701px]:m-6'
    >
      <Title className='m-0 text-base font-semibold text-foreground'>{words.title}</Title>
      <p className='m-0 max-w-80 text-[0.8125rem] leading-normal text-muted-foreground'>{words.text}</p>
      <NextLink
        href={connectHref}
        variant='unstyled'
        className='mt-1 rounded-md border border-input px-3 py-2 font-mono text-xs text-foreground hover:bg-accent hover:text-accent-foreground'
      >
        How to connect a workflow
      </NextLink>
    </section>
  )
}

/** A source not reached: named, with what was read instead; the answers from the sources that were read stay. */
export function StatisticsGapNotice({ gap }: { gap: StatisticsGap }) {
  return (
    <div
      role='status'
      data-slot='statistics-gap'
      className='flex flex-col gap-3 rounded-md border border-warning/45 bg-warning/10 px-3.5 py-3 text-[0.8125rem]'
    >
      <div className='flex items-start gap-2.5'>
        <TriangleAlert aria-hidden className={cn('mt-0.5 size-4 flex-none', STATISTICS_TONE_INK.warning)} />
        <span>
          <span className='font-semibold text-foreground'>{gap.title}</span>{' '}
          <span className='text-muted-foreground'>{gap.text}</span>
        </span>
      </div>
      <div className='flex flex-col gap-1.5 font-mono text-xs'>
        {gap.sources.map((source) => (
          <div key={source.name} className='flex justify-between gap-3'>
            <span className='text-foreground'>{source.name}</span>
            <span className={source.reached ? 'text-success' : STATISTICS_TONE_INK.warning}>{source.detail}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
