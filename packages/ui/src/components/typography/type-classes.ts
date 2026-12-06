// The class maps Text and Heading share: family, tone, line height and weight.

export const familyClasses = {
  sans: 'font-sans',
  mono: 'font-mono',
  serif: 'font-serif'
} as const

export const toneClasses = {
  muted: 'text-muted-foreground',
  foreground: 'text-foreground',
  accent: 'text-ring',
  // a status as ink: passed, needs attention, failed
  success: 'text-success',
  // the warning hue alone is too light to read as text, so its ink is mixed towards the foreground
  warning: 'text-[color-mix(in_oklch,var(--warning)_65%,var(--foreground))]',
  destructive: 'text-destructive'
} as const

export const leadingClasses = {
  none: 'leading-none',
  tight: 'leading-tight',
  snug: 'leading-snug',
  normal: 'leading-normal',
  relaxed: 'leading-relaxed',
  loose: 'leading-loose'
} as const
export const trackingClasses = {
  tighter: 'tracking-tighter',
  tight: 'tracking-tight',
  normal: 'tracking-normal',
  wide: 'tracking-wide',
  wider: 'tracking-wider',
  widest: 'tracking-widest'
} as const

export const weightClasses = {
  normal: 'font-normal',
  medium: 'font-medium',
  semibold: 'font-semibold',
  bold: 'font-bold'
} as const
