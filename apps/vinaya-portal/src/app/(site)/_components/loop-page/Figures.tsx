'use client'

import { Text, cn } from '@vinaya/ui'
import { animate, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

/* The loop in figures, big: each number counts up from nothing the first time the row comes into view, one after
   another. A figure may mix numbers and text ("25/28", "3h"): every number in it counts, the rest stands. */

const SPLIT = /(\d+)/

function Figure({ figure, progress }: { figure: string; progress: number }) {
  return (
    <>
      {figure
        .split(SPLIT)
        .map((part, i) =>
          SPLIT.test(part) ? <span key={i}>{Math.round(Number(part) * progress)}</span> : <span key={i}>{part}</span>
        )}
    </>
  )
}

export function Figures({ stats, accent }: { stats: readonly (readonly [string, string])[]; accent: string }) {
  const ref = useRef<HTMLDListElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.5 })
  const reduced = useReducedMotion()
  const [progress, setProgress] = useState(() => stats.map(() => 0))

  useEffect(() => {
    if (reduced) {
      setProgress(stats.map(() => 1))
      return
    }
    if (!inView) return
    const runs = stats.map((_, i) =>
      animate(0, 1, {
        duration: 1.6,
        delay: i * 0.15,
        ease: [0.16, 1, 0.3, 1],
        onUpdate: (v) => setProgress((p) => p.map((x, j) => (j === i ? v : x)))
      })
    )
    return () => {
      for (const run of runs) run.stop()
    }
  }, [inView, reduced, stats])

  return (
    <dl
      ref={ref}
      // two by two on a phone; from a tablet up, every figure in one row, however many there are
      className='m-0 grid w-full grid-cols-2 gap-y-12 md:auto-cols-fr md:grid-flow-col md:grid-cols-none [&>div:nth-child(even)]:border-l [&>div]:border-border md:[&>div+div]:border-l'
    >
      {stats.map(([figure, label], i) => (
        <div key={label} className='flex w-full flex-col items-center gap-4 text-balance px-4 text-center lg:px-6'>
          <dt className='order-2'>
            <Text tracking='wider' caps as='span' size='md' tone='muted' weight='medium'>
              {label}
            </Text>
          </dt>
          <dd className={cn('m-0 tabular-nums', accent)}>
            <Text as='span' variant='stat' weight='medium'>
              <Figure figure={figure} progress={progress[i] ?? 0} />
            </Text>
          </dd>
        </div>
      ))}
    </dl>
  )
}
