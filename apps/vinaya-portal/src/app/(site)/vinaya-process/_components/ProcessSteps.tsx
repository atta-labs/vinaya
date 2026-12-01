import type { ReactNode } from 'react'
import { toneBg } from '@/process/tone'
import type { Tone } from '@/process/types'
import { clamp01, cn, Text } from '@vinaya/ui'

// Home's Gates vocabulary, sized for two panels sharing one screen: a circle, a line down to the next one, a title,
// a grey line and an optional chip. With `progress` it moves the way Home's Gates does: the line fills, and each
// step lights as the fill reaches it (circle filled, words up, chip in). Without it every step is drawn lit and still.

/** `tone` the stage's own colour with its number · `dash` outside Vinaya, a dashed circle in the ring colour. */
type StepCircle = 'tone' | 'dash'

export type ProcessStep = {
  title: string
  /** The grey line under the title; leave it out for a title alone. */
  line?: string
  circle: StepCircle
  /** What the circle shows; a `tone` circle falls back to the step's number. */
  mark?: ReactNode
  /** Drawn under the title as it is: the chip draws its own frame. */
  chip?: ReactNode
  /** A step that belongs to its own stage (the Vinaya panel's four) sets its tone here. */
  tone?: Tone
}

function circleFace(circle: StepCircle, lit: boolean, index: number, mark: ReactNode, tone: Tone = 'log') {
  if (circle === 'tone')
    return {
      className: lit
        ? cn(toneBg[tone], 'text-background')
        : 'border-2 border-border bg-background text-muted-foreground',
      face: mark ?? index + 1
    }
  return {
    className: cn('border-2 border-dashed border-ring bg-background text-ring', !lit && 'opacity-35'),
    face: mark
  }
}

export function ProcessSteps({ steps, progress }: { steps: readonly ProcessStep[]; progress?: number }) {
  const moving = progress !== undefined
  const fill = moving ? clamp01((progress - 0.06) / 0.8) : 1
  const gaps = Math.max(1, steps.length - 1)
  return (
    <ol className='m-0 flex list-none flex-col p-0'>
      {steps.map((step, index) => {
        const last = index === steps.length - 1
        const lit = !moving || (progress >= 0.06 && fill >= index / gaps - 0.001)
        const next = moving ? clamp01(gaps * fill - index) : 1
        const { className, face } = circleFace(step.circle, lit, index, step.mark, step.tone)
        return (
          <li key={step.title} className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-3'>
            <div aria-hidden='true' className='flex flex-col items-center'>
              <Text
                as='span'
                size='xs'
                className={cn(
                  'box-border grid size-7 shrink-0 place-items-center rounded-full !border transition duration-300 motion-reduce:transition-none',
                  className
                )}
              >
                {face}
              </Text>
              {last ? null : (
                <span className={cn('relative w-px flex-1', moving ? 'bg-border/50' : 'bg-foreground')}>
                  {moving ? (
                    <span className='absolute inset-x-0 top-0 bg-foreground' style={{ height: `${next * 100}%` }} />
                  ) : null}
                </span>
              )}
            </div>
            <div
              className={cn(
                'flex min-w-0 flex-col transition-opacity duration-400 motion-reduce:transition-none',
                // Every step but the last takes the same height, whatever it holds (a grey line or a chip), so two panels
                // set side by side keep one rhythm from circle to circle.
                !last && 'min-h-18 pb-3',
                lit ? 'opacity-100' : 'opacity-35'
              )}
            >
              <Text as='span' size='sm' weight='medium' leading='tight' tracking='tight' className='pt-1'>
                {step.title}
              </Text>
              {step.line ? (
                <Text as='span' size='xs' leading='normal' tone='muted' className='mt-0.5'>
                  {step.line}
                </Text>
              ) : last || step.chip ? null : (
                // A title alone keeps the line's slot, so its steps fall on the same rhythm as a panel beside it.
                <Text as='span' aria-hidden='true' size='xs' leading='normal' className='invisible mt-0.5'>
                  ·
                </Text>
              )}
              {step.chip ? (
                <span
                  className={cn(
                    'mt-2 flex transition duration-400 motion-reduce:transition-none',
                    lit ? 'translate-x-0 opacity-100' : '-translate-x-2 opacity-0'
                  )}
                >
                  {step.chip}
                </span>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
