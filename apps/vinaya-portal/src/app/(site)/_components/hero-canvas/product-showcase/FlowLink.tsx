'use client'

import { cn, useLive } from '@vinaya/ui'
import { motion, useReducedMotion } from 'motion/react'

/** A line joining two windows of one picture, with sparks running along it from the first to the second, so the
 * one reads as feeding the other. No page of the site draws it today: only the design system's Product page shows
 * it, as the piece "Flow link". Across by default, down with `vertical`; `label` names what crosses, beside the
 * line. Under reduced motion, and while the picture is off screen, the line is drawn without its sparks. */
export function FlowLink({ vertical, label, className }: { vertical?: boolean; label?: string; className?: string }) {
  const reduced = useReducedMotion()
  const still = !useLive() || reduced
  const along = vertical ? 'top' : 'left'
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center gap-2 font-mono text-xs text-muted-foreground',
        vertical ? 'h-12 flex-row' : 'w-24 flex-col',
        className
      )}
    >
      <span aria-hidden className={cn('relative bg-ring/30', vertical ? 'h-full w-px' : 'h-px w-full')}>
        {!still &&
          [0, 0.7].map((delay) => (
            <motion.span
              key={delay}
              className='absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ring shadow-[0_0_8px_var(--color-ring)]'
              style={vertical ? { left: '50%' } : { top: '50%' }}
              initial={{ [along]: '0%', opacity: 0 }}
              animate={{ [along]: ['0%', '100%'], opacity: [0, 1, 1, 0] }}
              transition={{
                duration: 1.4,
                delay,
                repeat: Number.POSITIVE_INFINITY,
                ease: 'easeInOut',
                times: [0, 0.15, 0.85, 1]
              }}
            />
          ))}
      </span>
      {label && <span className='whitespace-nowrap'>{label}</span>}
    </div>
  )
}
