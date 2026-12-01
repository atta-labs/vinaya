'use client'

import type { ComponentProps, ReactNode } from 'react'
import { Badge, Card, CardContent, CardHeader, CardTitle, cn, Text } from '@vinaya/ui'
import { toneBorder, toneText, toneTint } from '../tone'
import type { Tone } from '../types'

/** Uppercase mono label. `tone` colours it; without one it is muted. `size` raises it to a headline (`lg`, `xl`). */
export function Eyebrow({
  tone,
  size = 'xs',
  className,
  children,
  ...props
}: ComponentProps<'span'> & { tone?: Tone; size?: 'xs' | 'lg' | 'xl' }) {
  return (
    <Text
      as='span'
      variant='eyebrow'
      size={size}
      weight={size === 'xs' ? undefined : 'semibold'}
      tone={tone ? undefined : 'muted'}
      className={cn(tone && toneText[tone], className)}
      {...props}
    >
      {children}
    </Text>
  )
}

/** Small mono pill on the library Badge. `lit` colours it with the tone. */
export function Pill({
  tone,
  lit,
  className,
  children
}: {
  tone?: Tone
  lit?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <Badge variant='code' className={cn(lit && tone && [toneBorder[tone], toneText[tone]], className)}>
      {children}
    </Badge>
  )
}

/** A tinted callout on the library Card: one bold line and a sentence. */
export function Banner({ tone, title, children }: { tone: Tone; title: string; children?: ReactNode }) {
  return (
    <Card className={cn(toneBorder[tone], toneTint[tone])}>
      <CardHeader className='pb-1'>
        <CardTitle size='md'>{title}</CardTitle>
      </CardHeader>
      {children && (
        <CardContent>
          <Text size='sm' tone='muted'>
            {children}
          </Text>
        </CardContent>
      )}
    </Card>
  )
}

/** Figures in a row, one Card each. Only for the self-improvement stage. */
export function StatTiles({ stats }: { stats: { value: string; label: string }[] }) {
  return (
    <div className='grid grid-cols-3 gap-2'>
      {stats.map((s) => (
        <Card key={s.label}>
          <CardHeader className='pb-0'>
            <CardTitle size='xl' className='tabular-nums'>
              {s.value}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Eyebrow>{s.label}</Eyebrow>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
