'use client'

import { cn } from '@vinaya/ui'
import { ListChecks } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { NamedIcon } from '../icons'
import { ArtCard, ArtFrame, ArtHead, Chip, Label, Meta, Slot, Tick, type Mood, useLoopClock } from './loop-kit'

/* The plan review, on a loop: a fresh reviewer asks a task the six questions one by one. In round one, Proof fails
   and the finding goes back; the reviewer is closed while the Planner revises the task; a new reviewer, who never saw
   round one, asks all six again, and every answer holds.

   Two cards on the stage's full height: the task, 200px wide, and the reviewer, 272px wide from 248px. */

const QUESTIONS = ['Inputs', 'Proof', 'Facts', 'Relations', 'Intent', 'Coverage'] as const
/** the question that fails in round one */
const FAILS = 1

const CYCLE = 46
/** ticks: round one asks from r1, its verdict, the revision, round two asks from r2, its verdict, fade */
const AT = { r1: 2, verdict1: 14, revise: 17, r2: 22, verdict2: 34, fade: 42 } as const
const STEP = 2

/** the task's fields: name, bar width, top */
const FIELDS = [
  ['Goal', 'w-38', 'top-16'],
  ['Files', 'w-30', 'top-26'],
  ['Proof', 'w-40', 'top-36'],
  ['Tests', 'w-34', 'top-46']
] as const

type Answer = 'waiting' | 'asking' | 'holds' | 'fails'

function answer(t: number, round: 1 | 2, i: number): Answer {
  const from = (round === 1 ? AT.r1 : AT.r2) + i * STEP
  if (t < from) return 'waiting'
  if (t < from + 1) return 'asking'
  return round === 1 && i === FAILS ? 'fails' : 'holds'
}

const DOT: Record<Answer, string> = {
  waiting: 'border-border',
  asking: 'border-ring bg-ring/35 ring-4 ring-ring/20',
  holds: 'border-success bg-success',
  fails: 'border-warning bg-warning'
}

export function ReviewRoundsArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.verdict2 + 2)
  const round: 1 | 2 = t < AT.r2 - 1 ? 1 : 2
  const revising = t >= AT.revise && t < AT.r2
  const flagged = t >= AT.verdict1 && t < AT.r2
  const fixed = t >= AT.r2
  const asking = !revising && QUESTIONS.some((_, i) => answer(t, round, i) === 'asking')
  const chip: [string, Mood] = revising
    ? ['revising', 'accent']
    : flagged
      ? ['1 blocking', 'warning']
      : t >= AT.verdict2
        ? ['ready', 'success']
        : ['in review', 'muted']

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      {/* the task under review */}
      <ArtCard
        className={cn('top-0 left-0 h-76 w-50 transition-shadow', revising && 'ring-2 ring-ring/45')}
        animate={{ scale: revising ? 1.02 : 1 }}
        transition={{ type: 'spring', stiffness: 200, damping: 18 }}
      >
        <ArtHead icon={<ListChecks />}>Task 2</ArtHead>
        {FIELDS.map(([name, w, top]) => {
          const proof = name === 'Proof'
          return (
            <span key={name} className={cn('absolute inset-x-4 flex flex-col gap-2.5', top)}>
              <Meta
                className={cn(
                  'transition-colors',
                  proof && flagged ? 'text-warning' : proof && fixed ? 'text-success' : 'text-muted-foreground'
                )}
              >
                {name}
              </Meta>
              {proof ? (
                <motion.span
                  className={cn(
                    'block h-1 origin-left rounded-full transition-colors duration-300',
                    w,
                    flagged ? 'bg-warning' : fixed ? 'bg-success' : 'bg-foreground/55'
                  )}
                  animate={{ scaleX: revising ? [1, 0.2, 1] : 1 }}
                  transition={{ duration: revising ? 1.2 : 0.3 }}
                />
              ) : (
                <span className={cn('block h-1 rounded-full bg-foreground/55', w)} />
              )}
            </span>
          )
        })}
        <span className='absolute bottom-4 left-4'>
          <Chip mood={chip[1]}>{chip[0]}</Chip>
        </span>
      </ArtCard>

      {/* the line between them, with the question in flight */}
      <span className='absolute top-38 left-50 h-px w-12 bg-border' />
      <motion.span
        className='absolute top-37 left-54 size-2 rounded-full bg-ring ring-4 ring-ring/20'
        initial={false}
        animate={{ opacity: asking ? 1 : 0, scale: asking ? 1 : 0.4 }}
        transition={{ duration: 0.2 }}
      />

      {/* the reviewer: a new one each round. While the Planner revises, its place stays empty; that place is always
          drawn under the card, so a leaving reviewer fades into it instead of over it */}
      <Slot className='top-0 left-62 h-76 w-68'>
        <span className='mb-2 flex text-muted-foreground'>
          <NamedIcon name='Planner' size='display' />
        </span>
        <Label className='text-muted-foreground'>reviewer closed</Label>
        <Meta className='text-muted-foreground'>round 2 gets a fresh one</Meta>
      </Slot>
      <AnimatePresence mode='wait' initial={false}>
        {!revising && (
          <ArtCard
            key={round}
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={{ duration: 0.3 }}
            className='top-0 left-62 h-76 w-68'
          >
            <ArtHead icon={<NamedIcon name='Reviewer' size='sidebar' />} aside={<Meta>round {round} · fresh</Meta>}>
              Reviewer
            </ArtHead>
            <span className='absolute inset-x-4 top-15 bottom-4 flex flex-col justify-between'>
              {QUESTIONS.map((name, i) => {
                const a = answer(t, round, i)
                return (
                  <span key={name} className='flex h-8 items-center gap-3'>
                    <span
                      className={cn('size-2.5 shrink-0 rounded-full border transition-colors duration-300', DOT[a])}
                    />
                    <Label className={cn('transition-colors', a === 'waiting' && 'text-muted-foreground')}>
                      {name}
                    </Label>
                    <span className='ml-auto flex'>
                      {a === 'holds' && <Tick />}
                      {a === 'fails' && <Chip mood='warning'>blocking</Chip>}
                      {a === 'asking' && <Chip mood='accent'>asking</Chip>}
                    </span>
                  </span>
                )
              })}
            </span>
          </ArtCard>
        )}
      </AnimatePresence>
    </ArtFrame>
  )
}
