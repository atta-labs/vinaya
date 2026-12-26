import type { StatisticsBar, StatisticsCount, StatisticsTone, StatisticsUnknown } from '@vinaya/statistics'
import { Stat, type StatTone, Text } from '../components'
import { percentText } from '../lib/format'
import { clamp01 } from '../lib/math'
import { ScrollBox } from '../lib/scroll-box'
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
        size='xs'
        family='mono'
        tone={bar.state === 'known' ? 'foreground' : 'muted'}
        className='truncate'
      >
        {bar.label}
      </Text>
      <Text as='span' size='xs' family='mono' tone='muted' className='whitespace-nowrap text-right tabular-nums'>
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

/** The pill that marks a figure the Log cannot give: dashed, labelled, never a zero. */
function StatisticsUnknownPill({ word }: { word: string }) {
  return (
    <Text
      as='span'
      size='2xs'
      family='mono'
      tone='muted'
      tracking='widest'
      data-slot='statistics-unknown-pill'
      className='whitespace-nowrap rounded-sm border border-dashed border-input px-1.5 py-0.5'
    >
      {word}
    </Text>
  )
}

/** One unknown figure: the pill, what is unknown, and why. */
export function StatisticsUnknownRow({ unknown, word = 'UNKNOWN' }: { unknown: StatisticsUnknown; word?: string }) {
  return (
    <div data-slot='statistics-unknown' className='grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2.5'>
      <StatisticsUnknownPill word={word} />
      <Text as='span' size='xs' tone='muted' leading='snug'>
        <span className='text-foreground'>{unknown.what}</span> · {unknown.why}
      </Text>
    </div>
  )
}

/** A row of counts that stays on one line and scrolls sideways on a narrow screen. */
export function StatisticsCountStrip({ counts, label }: { counts: readonly StatisticsCount[]; label: string }) {
  return (
    <ScrollBox
      as='section'
      aria-label={label}
      data-slot='statistics-count-strip'
      className='flex flex-nowrap overflow-x-auto border-b border-border -outline-offset-2 [scrollbar-width:none]'
    >
      {counts.map((count) => (
        <Stat
          key={count.label}
          layout='row'
          value={count.value}
          label={count.label}
          tone={STATISTICS_STAT_TONE[count.tone]}
          title={count.hint}
          className='flex-none whitespace-nowrap border-r border-border px-6 py-5 last:border-r-0'
        />
      ))}
    </ScrollBox>
  )
}
