import type {
  StatisticsBar,
  StatisticsCount,
  StatisticsSegment,
  StatisticsTone,
  StatisticsUnknown
} from '@vinaya/statistics'
import { CircleDashed } from 'lucide-react'
import { Frame, FrameSurface, Stat, type StatTone, Text } from '../components'
import { percentText } from '../lib/format'
import { clamp01 } from '../lib/math'
import { cn } from '../lib/utils'

/**
 * The small parts every Statistics screen shares: a tone's ink and fill, one bar, an unknown figure, and a strip of
 * counts. Each draws only what it is passed.
 */

export const STATISTICS_TONE_INK: Record<StatisticsTone, string> = {
  foreground: 'text-foreground',
  muted: 'text-muted-foreground',
  primary: 'text-primary',
  success: 'text-success',
  warning: 'text-warning-ink',
  destructive: 'text-destructive'
}

/** A tone as the figure's own (`Stat`). */
export const STATISTICS_STAT_TONE: Record<StatisticsTone, StatTone> = {
  foreground: 'foreground',
  muted: 'muted-foreground',
  primary: 'primary',
  success: 'success',
  warning: 'warning',
  destructive: 'destructive'
}

const TONE_FILL: Record<StatisticsTone, string> = {
  foreground: 'bg-foreground',
  muted: 'bg-muted-foreground',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning-ink',
  destructive: 'bg-destructive'
}

/** The empty track every bar sits on. */
const TRACK = 'h-1.5 rounded-full bg-muted-foreground/15'

/** The stripes a band with too few runs shows instead of a figure. */
const HATCH =
  'bg-[repeating-linear-gradient(135deg,color-mix(in_oklch,var(--muted-foreground)_30%,transparent)_0_4px,transparent_4px_8px)]'

/** One bar: its label and value on one line, the bar full width under them. */
function StatisticsBarRow({ bar }: { bar: StatisticsBar }) {
  return (
    <div
      data-slot='statistics-bar'
      data-state={bar.state}
      className='grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5'
    >
      <Text
        as='span'
        size='sm'
        family='mono'
        tone={bar.state === 'known' ? 'foreground' : 'muted'}
        className='truncate'
      >
        {bar.label}
      </Text>
      <Text as='span' size='sm' family='mono' tone='muted' className='whitespace-nowrap text-right tabular-nums'>
        {bar.value}
      </Text>
      {bar.state === 'known' && bar.share !== null ? (
        <span aria-hidden className={cn('col-span-full overflow-hidden', TRACK)}>
          <span
            className={cn('block h-full rounded-full', TONE_FILL[bar.tone])}
            style={{ width: percentText(clamp01(bar.share)) }}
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

/** One bar in parts, each as long as its share; with no part at all, the dashed outline of a figure not known. */
export function StatisticsSegmentBar({
  segments,
  className
}: {
  segments?: readonly StatisticsSegment[]
  className?: string
}) {
  if (!segments || segments.length === 0)
    return <span aria-hidden className={cn('block h-2 rounded-full border border-dashed border-input', className)} />
  return (
    <span
      aria-hidden
      data-slot='statistics-segments'
      className={cn('flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted-foreground/15', className)}
    >
      {segments.map((segment, at) =>
        segment.share > 0 ? (
          <span
            key={at}
            className={cn('h-full flex-none', TONE_FILL[segment.tone])}
            style={{ width: percentText(clamp01(segment.share)) }}
          />
        ) : null
      )}
    </span>
  )
}

/** A card's bars, top to bottom. */
export function StatisticsBarList({ bars }: { bars: readonly StatisticsBar[] }) {
  return (
    <div data-slot='statistics-bars' className='flex flex-col gap-2.5'>
      {bars.map((bar) => (
        <StatisticsBarRow key={bar.label} bar={bar} />
      ))}
    </div>
  )
}

/** One figure the Log cannot give: a dashed circle, what it is, and why. Never a zero. */
export function StatisticsUnknownRow({ unknown }: { unknown: StatisticsUnknown }) {
  return (
    <div data-slot='statistics-unknown' className='grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2'>
      <CircleDashed aria-hidden className='mt-1 size-3 text-muted-foreground' />
      <Text as='span' size='md' tone='muted' leading='snug'>
        <span className='text-foreground'>{unknown.what}</span>: {unknown.why}
      </Text>
    </div>
  )
}

/** Counts side by side, each on its own tile. */
export function StatisticsCountStrip({ counts, label }: { counts: readonly StatisticsCount[]; label: string }) {
  return (
    <section aria-label={label} data-slot='statistics-count-strip'>
      <Frame className='grid grid-cols-2 @min-[701px]:flex'>
        {counts.map((count) => (
          <FrameSurface key={count.label} className='flex flex-1 items-center px-4.5 py-4'>
            <Stat
              layout='row'
              size='md'
              emphasis
              value={count.value}
              label={count.label}
              tone={STATISTICS_STAT_TONE[count.tone]}
              title={count.hint}
              className='[&_[data-slot=stat-label]]:text-base [&_[data-slot=stat-label]]:font-normal [&_[data-slot=stat-label]]:text-muted-foreground'
            />
          </FrameSurface>
        ))}
      </Frame>
    </section>
  )
}
