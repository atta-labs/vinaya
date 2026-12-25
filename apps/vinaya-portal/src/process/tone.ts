import type { Tone } from './types'

/** A stage tone, or `neutral` for a quiet one in muted ink. */
type ToneKey = Tone | 'neutral'

export const toneText: Record<ToneKey, string> = {
  think: 'text-chart-3',
  exec: 'text-chart-4',
  retro: 'text-chart-2',
  hot: 'text-destructive',
  log: 'text-primary',
  product: 'text-chart-5',
  neutral: 'text-muted-foreground'
}

export const toneBorder: Record<ToneKey, string> = {
  think: 'border-chart-3',
  exec: 'border-chart-4',
  retro: 'border-chart-2',
  hot: 'border-destructive',
  log: 'border-primary',
  product: 'border-chart-5',
  neutral: 'border-muted-foreground'
}
