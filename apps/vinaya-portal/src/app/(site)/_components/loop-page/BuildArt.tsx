'use client'

import { cn } from '@vinaya/ui'
import { GitBranch } from 'lucide-react'
import { motion } from 'motion/react'
import { NamedIcon } from '../icons'
import { ArtCard, ArtFrame, Chip, Meta, useLoopClock } from './loop-kit'

/* The Developer at work, on a loop: alone in its own worktree and sandbox, it writes the change line by line, runs
   the tests, and pushes for review. Nobody watches; the checks decide.

   One window fills the stage: a 48px bar (the worktree, the sandbox), six code lines 28px apart from 72px, and a
   52px terminal strip whose height never changes. */

/** each code line: its indent and its tokens, as width and colour classes */
const CODE = [
  [
    '',
    [
      ['w-16', 'bg-chart-5'],
      ['w-30', 'bg-muted-foreground/45']
    ]
  ],
  [
    'pl-6',
    [
      ['w-12', 'bg-ring'],
      ['w-40', 'bg-muted-foreground/45']
    ]
  ],
  [
    'pl-12',
    [
      ['w-20', 'bg-chart-5'],
      ['w-16', 'bg-success'],
      ['w-12', 'bg-muted-foreground/45']
    ]
  ],
  [
    'pl-12',
    [
      ['w-28', 'bg-muted-foreground/45'],
      ['w-20', 'bg-ring']
    ]
  ],
  [
    'pl-6',
    [
      ['w-10', 'bg-chart-5'],
      ['w-24', 'bg-muted-foreground/45']
    ]
  ],
  ['', [['w-6', 'bg-muted-foreground/45']]]
] as const

const TOPS = ['top-18', 'top-25', 'top-32', 'top-39', 'top-46', 'top-53'] as const

const CYCLE = 36
/** ticks: lines from, tests start, tests pass, pushed, fade */
const AT = { code: 1, tests: 12, passed: 16, pushed: 19, fade: 32 } as const
const STEP = 2

export function BuildArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.pushed + 4)
  const typing = t < AT.tests
  const typed = (i: number) => t >= AT.code + i * STEP

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      <ArtCard className='inset-0 overflow-hidden'>
        {/* the window bar: its own worktree, inside its own sandbox */}
        <span className='absolute inset-x-4 top-0 flex h-12 items-center gap-1.5'>
          <span className='size-2 rounded-full bg-muted-foreground/45' />
          <span className='size-2 rounded-full bg-muted-foreground/45' />
          <span className='size-2 rounded-full bg-muted-foreground/45' />
          <span className='ml-4 flex items-center gap-2 text-foreground'>
            <NamedIcon name='Developer' size='sidebar' />
            <Meta>Developer</Meta>
          </span>
          <span className='ml-4 flex items-center gap-2 text-muted-foreground'>
            <GitBranch className='size-3.5' />
            <Meta>worktree · task-7</Meta>
          </span>
          <span className='ml-auto'>
            <Chip mood='accent'>sandbox</Chip>
          </span>
        </span>
        <span className='absolute inset-x-0 top-12 h-px bg-border' />

        {/* the code, typed one line at a time, with the cursor on the line being written */}
        {CODE.map(([indent, tokens], i) => (
          <span key={TOPS[i]} className={cn('absolute inset-x-4 flex h-4 items-center gap-4', TOPS[i])}>
            <Meta className='w-4 text-right text-muted-foreground/70'>{i + 1}</Meta>
            <span className={cn('flex items-center gap-2', indent)}>
              {tokens.map(([w, c], k) => (
                <motion.span
                  key={`${w}${c}`}
                  initial={false}
                  animate={{ scaleX: typed(i) ? 1 : 0 }}
                  transition={{ duration: 0.35, delay: k * 0.12, ease: 'easeOut' }}
                  className={cn('block h-1.5 origin-left rounded-full', w, c)}
                />
              ))}
              {typing && typed(i) && !typed(i + 1) && (
                <motion.span
                  className='h-4 w-0.5 bg-foreground'
                  animate={{ opacity: [1, 0, 1] }}
                  transition={{ duration: 0.8, repeat: Number.POSITIVE_INFINITY }}
                />
              )}
            </span>
          </span>
        ))}

        {/* the terminal strip: the tests, then the push */}
        <span className='absolute inset-x-0 bottom-0 flex h-13 items-center gap-4 border-t border-border bg-muted px-4'>
          <Meta className='text-muted-foreground'>$ bun test</Meta>
          {t >= AT.tests && t < AT.passed && <Chip mood='accent'>running</Chip>}
          {t >= AT.passed && <Chip mood='success'>42 passed</Chip>}
          <span className='ml-auto'>
            <Chip show={t >= AT.pushed} mood='accent'>
              pushed 4f2a1c
            </Chip>
          </span>
        </span>
      </ArtCard>
    </ArtFrame>
  )
}
