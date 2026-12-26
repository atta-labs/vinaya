import type { StatisticsBar, StatisticsTone } from '@vinaya/statistics'
import { countText, durationText, percentText, tokenText } from '@vinaya/ui/format'

/** The words and small sums every presented figure shares. */

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${countText(count)} ${count === 1 ? one : many}`

/** A duration in words, to the nearest second: `41s`, `16m 20s`, `2h 05m`. */
export const durationWords = (ms: number): string => durationText(Math.round(ms / 1_000) * 1_000)

/** A token count in words: `940`, `12K`, `1.9M`. */
export const tokenWords = (tokens: number): string => tokenText(tokens, { compact: true })

/** The middle value; for an even count, the lower of the two middle values, so it is always a recorded figure. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)] as number
}

export const percent = (part: number, whole: number): string => percentText(part / whole)
export const share = (part: number, whole: number): number => (whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0)

export function bar(label: string, value: string, fraction: number, tone: StatisticsTone = 'primary'): StatisticsBar {
  return { label, value, share: fraction, tone, state: 'known' }
}
