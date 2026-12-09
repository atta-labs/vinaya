import type { StatisticsBar, StatisticsCount, StatisticsTone, StatisticsUnknown } from '@vinaya/statistics'
import { cn } from '../lib/utils'

/**
 * The small parts every Statistics screen shares: a tone's ink and fill, one bar, an unknown figure, and a strip of
 * counts. Each draws only what it is passed.
 */

/** Amber that still reads as ink on a light surface: the theme's warning pulled toward the foreground. */
const WARNING_INK = 'text-[color-mix(in_oklch,var(--warning)_65%,var(--foreground))]'

export const STATISTICS_TONE_INK: Record<StatisticsTone, string> = {
  foreground: 'text-foreground',
  muted: 'text-muted-foreground',
  primary: 'text-primary',
  success: 'text-success',
  warning: WARNING_INK,
  destructive: 'text-destructive'
}

const TONE_FILL: Record<StatisticsTone, string> = {
  foreground: 'bg-foreground',
  muted: 'bg-muted-foreground',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-[color-mix(in_oklch,var(--warning)_65%,var(--foreground))]',
  destructive: 'bg-destructive'
}

/** The empty track every bar sits on. */
const TRACK = 'h-1.5 rounded-full bg-muted-foreground/15'

/** The stripes a band with too few runs shows instead of a figure. */
const HATCH =
  'bg-[repeating-linear-gradient(135deg,color-mix(in_oklch,var(--muted-foreground)_30%,transparent)_0_4px,transparent_4px_8px)]'

/** A bar's share as a width, clamped to the track. */
function widthOf(share: number): string {
  return `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%`
}

/** One bar: its label and value on one line, the bar full width under them. */
export function StatisticsBarRow({ bar }: { bar: StatisticsBar }) {
  return (
    <div
      data-slot='statistics-bar'
      data-state={bar.state}
      className='grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5'
    >
      <span className={cn('truncate', bar.state === 'known' ? 'text-foreground' : 'text-muted-foreground')}>
        {bar.label}
      </span>
      <span className='whitespace-nowrap text-right text-muted-foreground tabular-nums'>{bar.value}</span>
      {bar.state === 'known' && bar.share !== null ? (
        <span aria-hidden className={cn('col-span-full overflow-hidden', TRACK)}>
          <span
            className={cn('block h-full rounded-full', TONE_FILL[bar.tone])}
            style={{ width: widthOf(bar.share) }}
          />
        </span>
      ) : bar.state === 'too-few' ? (
        <span aria-hidden className={cn('col-span-full h-1.5 rounded-full', HATCH)} />
      ) : (
        <span aria-hidden className='col-span-full h-1.5 rounded-full border border-dashed border-input' />
      )}
    </div>
  )
}

/** A card's bars, top to bottom. */
export function StatisticsBarList({ bars }: { bars: readonly StatisticsBar[] }) {
  return (
    <div data-slot='statistics-bars' className='flex flex-col gap-2.5 font-mono text-xs'>
      {bars.map((bar) => (
        <StatisticsBarRow key={bar.label} bar={bar} />
      ))}
    </div>
  )
}

/** The pill that marks a figure the Log cannot give: dashed, labelled, never a zero. */
export function StatisticsUnknownPill() {
  return (
    <span
      data-slot='statistics-unknown-pill'
      className='whitespace-nowrap rounded-sm border border-dashed border-input px-1.5 py-0.5 font-mono text-[0.65625rem] tracking-[0.14em] text-muted-foreground'
    >
      UNKNOWN
    </span>
  )
}

/** One unknown figure: the pill, what is unknown, and why. */
export function StatisticsUnknownRow({ unknown }: { unknown: StatisticsUnknown }) {
  return (
    <div
      data-slot='statistics-unknown'
      className='grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2.5 text-xs leading-snug'
    >
      <StatisticsUnknownPill />
      <span className='text-muted-foreground'>
        <span className='text-foreground'>{unknown.what}</span> · {unknown.why}
      </span>
    </div>
  )
}

/** One count in a strip: its figure, then its label in capitals. */
export function StatisticsCountCell({ count }: { count: StatisticsCount }) {
  return (
    <div
      data-slot='statistics-count'
      title={count.hint}
      className='flex flex-none items-center gap-2.5 border-r border-border px-6 py-4 last:border-r-0'
    >
      <span className={cn('text-xl font-medium tabular-nums', STATISTICS_TONE_INK[count.tone])}>{count.value}</span>
      <span className='whitespace-nowrap text-xs tracking-[0.12em] text-muted-foreground'>{count.label}</span>
    </div>
  )
}

/** A row of counts that stays on one line and scrolls sideways on a narrow screen. */
export function StatisticsCountStrip({ counts, label }: { counts: readonly StatisticsCount[]; label: string }) {
  return (
    <section
      aria-label={label}
      data-slot='statistics-count-strip'
      className='flex flex-nowrap overflow-x-auto border-b border-border font-mono [scrollbar-width:none]'
    >
      {counts.map((count) => (
        <StatisticsCountCell key={count.label} count={count} />
      ))}
    </section>
  )
}
