'use client'

import { Text, cn } from '@vinaya/ui'
import { GitCommitHorizontal } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { NamedIcon } from '../icons'
import { ArtCard, ArtFrame, ArtHead, Chip, Label, Meta, Threads, Tick, type Mood, useLoopClock } from './loop-kit'

/* The gates, on a loop: a push runs every mechanical gate in order before any reviewer is called. On the first push
   CI is red: the gates after it are skipped and the push goes straight back to the Developer. The next push clears
   every gate, and only then are the reviewers called.

   Both columns fill the stage's full height: the push card, 200px wide, and five gate rows of 48px, 16px apart, from
   248px. The threads leave the push card's middle and land on each row's centre. */

const GATES = [
  ['Tests', 'top-0', 24],
  ['Typecheck', 'top-16', 88],
  ['CI', 'top-32', 152],
  ['Mergeable', 'top-48', 216],
  ['Security scan', 'top-64', 280]
] as const
/** the gate that is red on the first push */
const RED = 2
const FROM = { x: 200, y: 152 } as const
const ROWS_LEFT = 248

const CYCLE = 44
/** ticks: push one's gates from, back to the Developer, push two, its gates from, reviewers called, fade */
const AT = { g1: 2, back: 8, push2: 13, g2: 15, reviewers: 25, fade: 38 } as const
const STEP = 2

type Gate = 'waiting' | 'running' | 'passed' | 'failed' | 'skipped'

function gate(t: number, i: number): Gate {
  const second = t >= AT.push2
  const from = (second ? AT.g2 : AT.g1) + i * STEP
  if (!second && i > RED) return t >= AT.back ? 'skipped' : 'waiting'
  if (t < from) return 'waiting'
  if (t < from + 1) return 'running'
  return !second && i === RED ? 'failed' : 'passed'
}

const ROW: Record<Gate, string> = {
  waiting: '',
  running: 'border-ring/55',
  passed: '',
  failed: 'border-destructive/55',
  skipped: 'opacity-45'
}

const THREAD: Record<Gate, string> = {
  waiting: 'stroke-ring',
  running: 'stroke-ring',
  passed: 'stroke-success',
  failed: 'stroke-destructive',
  skipped: 'stroke-ring'
}

export function GatesArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.reviewers + 4)
  const second = t >= AT.push2
  const back = t >= AT.back && !second
  const called = t >= AT.reviewers
  const sha = second ? '9b3e7d' : '4f2a1c'
  const verdict: [string, Mood] = called
    ? ['all gates clear', 'success']
    : back
      ? ['CI red', 'destructive']
      : ['checking', 'muted']

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      <Threads>
        {GATES.map(([name, , y], i) => {
          const g = gate(t, i)
          const lit = g !== 'waiting' && g !== 'skipped'
          return (
            <motion.path
              key={name}
              d={`M${FROM.x} ${FROM.y} C${FROM.x + 24} ${FROM.y} ${ROWS_LEFT - 24} ${y} ${ROWS_LEFT} ${y}`}
              className={cn('transition-colors duration-300', THREAD[g])}
              strokeWidth={1.5}
              initial={false}
              animate={{ pathLength: lit ? 1 : 0, opacity: lit ? 0.75 : 0 }}
              transition={{ duration: 0.35, ease: 'easeInOut' }}
            />
          )
        })}
      </Threads>

      {/* the push under test: red when a gate fails it, green when every gate is clear */}
      <ArtCard
        className={cn(
          'top-0 left-0 h-76 w-50 transition-colors duration-300',
          back && 'border-destructive/55',
          called && 'border-success/50'
        )}
        animate={{ x: back ? [0, -4, 4, -2, 0] : 0 }}
        transition={{ duration: 0.4 }}
      >
        <ArtHead icon={<GitCommitHorizontal />}>push {second ? 2 : 1}</ArtHead>
        <span className='absolute inset-x-4 top-18'>
          <AnimatePresence mode='wait' initial={false}>
            <motion.span
              key={sha}
              className='block'
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.25 }}
            >
              <Text as='span' size='xl' family='mono' weight='medium' leading='none'>
                {sha}
              </Text>
            </motion.span>
          </AnimatePresence>
        </span>
        <span className='absolute top-28 left-4 flex items-center gap-2 text-muted-foreground'>
          <NamedIcon name='Developer' size='sidebar' />
          <Meta>from the Developer</Meta>
        </span>
        <span className='absolute inset-x-4 bottom-4 flex flex-col items-start gap-2.5'>
          {back && (
            <Text as='span' size='xs' family='mono' tone='muted' leading='snug'>
              back to the Developer, no reviewer called
            </Text>
          )}
          <Chip mood={verdict[1]}>{verdict[0]}</Chip>
        </span>
      </ArtCard>

      {/* the gates, run in order */}
      {GATES.map(([name, top], i) => {
        const g = gate(t, i)
        return (
          <ArtCard
            key={name}
            className={cn(
              'left-62 flex h-12 w-68 items-center gap-3 px-4 transition-[border-color,opacity] duration-300',
              top,
              ROW[g]
            )}
          >
            <Label className={cn((g === 'waiting' || g === 'skipped') && 'text-muted-foreground')}>{name}</Label>
            <span className='ml-auto flex'>
              {g === 'passed' && <Tick />}
              {g === 'running' && <Chip mood='accent'>running</Chip>}
              {g === 'failed' && <Chip mood='destructive'>failed</Chip>}
              {g === 'skipped' && <Chip mood='muted'>skipped</Chip>}
            </span>
          </ArtCard>
        )
      })}
    </ArtFrame>
  )
}
