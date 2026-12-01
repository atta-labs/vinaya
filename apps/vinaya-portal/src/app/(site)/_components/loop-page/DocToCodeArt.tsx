'use client'

import { cn } from '@vinaya/ui'
import { FileCode2, FileText } from 'lucide-react'
import { motion } from 'motion/react'
import { NamedIcon } from '../icons'
import { ArtCard, ArtFrame, ArtHead, Chip, Label, Meta, Threads, Tick, useLoopClock } from './loop-kit'

/* The Planner at work, on a loop: it reads your doc line by line, traces it into the files it touches, checks each
   one, and comes out with tasks, each with its proof. One clock drives it and it only runs while on screen.

   Both columns fill the stage's full height: the Spec card, 200px wide, and four file rows of 64px, 16px apart, from
   296px. While it is read the Spec sits centred; then it moves aside for the files. */

const CYCLE = 36
/** ticks: reading ends, tracing ends, files done, tasks shown */
const AT = { read: 12, trace: 15, files: 24, tasks: 31 } as const

/** each doc line: its width and its top, 20px apart from 64px */
const LINES = [
  ['w-42', 'top-16'],
  ['w-35', 'top-21'],
  ['w-39', 'top-26'],
  ['w-28', 'top-31'],
  ['w-34', 'top-36'],
  ['w-31', 'top-41'],
  ['w-21', 'top-46'],
  ['w-37', 'top-51']
] as const

/** each file: its name, the task it ends up in, its row's top, and the row's centre in px for its thread */
const FILES = [
  ['run.ts', 'Task 1', 'top-0', 32],
  ['gate.ts', 'Task 2', 'top-20', 112],
  ['review.ts', 'Task 3', 'top-40', 192],
  ['run.test.ts', 'Task 1', 'top-60', 272]
] as const

const SPEC = { w: 200, mid: 152 } as const
const FILES_LEFT = 296
const WIDTH = 520

export function DocToCodeArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.tasks)
  const reading = t < AT.read
  const line = Math.min(LINES.length - 1, Math.floor(t / 1.5))
  const traced = t >= AT.read
  const tasks = t >= AT.tasks
  const fileShown = (i: number) => t >= AT.trace + i * 2
  const fileChecked = (i: number) => t >= AT.trace + i * 2 + 1
  const status: [string, 'accent' | 'success'] = reading
    ? [`reading ${line + 1} / ${LINES.length}`, 'accent']
    : t < AT.files
      ? ['tracing files', 'accent']
      : tasks
        ? ['3 tasks · proof', 'success']
        : ['4 files checked', 'success']

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.tasks + 3}>
      <Threads>
        {FILES.map(([name, , , y], i) => (
          <motion.path
            key={name}
            d={`M${SPEC.w} ${SPEC.mid} C${SPEC.w + 48} ${SPEC.mid} ${FILES_LEFT - 48} ${y} ${FILES_LEFT} ${y}`}
            className='stroke-ring'
            strokeWidth={1.5}
            strokeLinecap='round'
            initial={false}
            animate={{ pathLength: traced ? 1 : 0, opacity: traced ? 0.7 : 0 }}
            transition={{ duration: 0.6, delay: traced ? i * 0.12 : 0, ease: 'easeInOut' }}
          />
        ))}
      </Threads>

      {/* the doc: centred while it is read, then moved aside for the code */}
      <ArtCard
        className='top-0 left-0 h-76 w-50'
        initial={false}
        animate={{ x: reading ? (WIDTH - SPEC.w) / 2 : 0 }}
        transition={{ type: 'spring', stiffness: 120, damping: 20 }}
      >
        <ArtHead icon={<FileText />} aside={<Meta>Linear</Meta>}>
          Spec
        </ArtHead>
        <motion.span
          className='absolute inset-x-2 h-5 rounded-sm border-l-2 border-ring bg-ring/15'
          initial={false}
          animate={{ top: 56 + line * 20, opacity: reading ? 1 : 0 }}
          transition={{ duration: 0.25 }}
        >
          {/* the Planner, riding the line it is reading */}
          <span className='absolute top-0.5 right-1 flex text-ring'>
            <NamedIcon name='Planner' size='sidebar' />
          </span>
        </motion.span>
        {LINES.map(([w, top], i) => (
          <span
            key={top}
            className={cn(
              'absolute left-4 h-1 rounded-full transition-colors duration-300',
              w,
              top,
              !reading ? 'bg-foreground/70' : i <= line ? 'bg-foreground/80' : 'bg-muted-foreground/35'
            )}
          />
        ))}
        <span className='absolute bottom-4 left-4'>
          <Chip mood={status[1]}>{status[0]}</Chip>
        </span>
      </ArtCard>

      {/* the files, each opened and checked in turn, then named by the task it belongs to */}
      {FILES.map(([name, task, top], i) => (
        <ArtCard
          key={name}
          className={cn('left-74 flex h-16 w-56 items-center gap-3 px-4', top)}
          initial={false}
          animate={{ opacity: fileShown(i) ? 1 : 0, x: fileShown(i) ? 0 : -8 }}
          transition={{ duration: 0.3 }}
        >
          <FileCode2 className='size-4 shrink-0 text-ring' />
          <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
            <Label>{name}</Label>
            <Meta className={tasks ? 'text-success' : 'text-muted-foreground'}>
              {tasks ? `→ ${task} · proof` : fileChecked(i) ? 'checked' : 'opening…'}
            </Meta>
          </span>
          <Tick show={fileChecked(i)} />
        </ArtCard>
      ))}
    </ArtFrame>
  )
}
