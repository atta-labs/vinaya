'use client'

import { Text, cn } from '@vinaya/ui'
import { Check, CircleDot, ListChecks, MousePointer2 } from 'lucide-react'
import { motion } from 'motion/react'
import { ArtCard, ArtFrame, ArtHead, Chip, Meta, Slot, Threads, Tick, useLoopClock } from './loop-kit'

/* Approval, on a loop: the reviewed plan waits, locked, until you press Approve. Only then does each task leave the
   plan and become an Issue in your tracker, and each Issue is read back to prove it says exactly what was reviewed.

   Left, 224px wide: one solid Plan card (232px) listing its three tasks, over the Approve control (48px), 24px apart.
   Right, from 296px: the Issues' head, then three Issue rows at exactly the heights of the plan's task rows, so each
   thread runs straight across; under them, level with Approve, the read-back status. */

const TASKS = [
  ['#41', 'Retry on 429', 'top-14', 80],
  ['#42', 'Gate the push', 'top-28', 136],
  ['#43', 'Log rounds', 'top-42', 192]
] as const

const CYCLE = 44
/** ticks: the pointer arrives, you press, Issues go out from, read back from, fade */
const AT = { point: 4, press: 9, publish: 12, readBack: 22, fade: 38 } as const

export function ApproveArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.readBack + 8)
  const pressing = t === AT.press
  const approved = t > AT.press
  const published = (i: number) => t >= AT.publish + i * 3
  const readBack = (i: number) => t >= AT.readBack + i * 2
  const out = TASKS.filter((_, i) => published(i)).length
  const read = TASKS.filter((_, i) => readBack(i)).length

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      <Threads>
        {TASKS.map(([id, , , y], i) => (
          <motion.path
            key={id}
            d={`M224 ${y} H296`}
            className='stroke-success'
            strokeWidth={1.5}
            initial={false}
            animate={{ pathLength: published(i) ? 1 : 0, opacity: published(i) ? 0.75 : 0 }}
            transition={{ duration: 0.4, ease: 'easeInOut' }}
          />
        ))}
      </Threads>

      {/* the plan: one card, locked until you approve; each task says where it went once published */}
      <ArtCard className='top-0 left-0 h-58 w-56'>
        <ArtHead
          icon={<ListChecks />}
          aside={approved ? <Chip mood='success'>approved</Chip> : <Chip mood='muted'>locked</Chip>}
        >
          Plan
        </ArtHead>
        {TASKS.map(([id, title, top], i) => (
          <span
            key={id}
            className={cn('absolute inset-x-2 flex h-12 items-center gap-3 rounded-md bg-muted px-2', top)}
          >
            <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
              <Meta className='text-muted-foreground'>Task {i + 1}</Meta>
              <Text
                as='span'
                size='sm'
                weight='medium'
                leading='none'
                className={cn('truncate transition-colors', published(i) && 'text-muted-foreground')}
              >
                {title}
              </Text>
            </span>
            {published(i) && <Meta className='text-success'>→ {id}</Meta>}
          </span>
        ))}
      </ArtCard>

      {/* the Approve control: the theme's primary action, then a quiet approved state */}
      <motion.span
        className={cn(
          'absolute top-64 left-0 flex h-12 w-56 items-center justify-center gap-2 rounded-lg border transition-colors duration-300',
          approved
            ? 'border-success/45 bg-success/10 text-foreground'
            : 'border-transparent bg-primary text-primary-foreground',
          pressing && 'ring-4 ring-ring/30'
        )}
        initial={false}
        animate={{ scale: pressing ? 0.97 : 1 }}
        transition={{ type: 'spring', stiffness: 500, damping: 16 }}
      >
        {approved && <Check className='size-4 text-success' strokeWidth={2.5} />}
        <Text as='span' size='md' weight='medium' leading='none'>
          {approved ? 'Approved' : 'Approve plan'}
        </Text>
      </motion.span>
      <motion.span
        className='absolute top-69 left-36 z-10 text-foreground'
        initial={false}
        animate={{
          x: t < AT.point ? 96 : 0,
          y: t < AT.point ? 24 : 0,
          opacity: t >= 1 && t < AT.press + 3 ? 1 : 0
        }}
        transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
      >
        <MousePointer2 className='size-5 fill-foreground stroke-background' />
      </motion.span>

      {/* the Issues: an empty slot until published, ticked once read back */}
      <span className='absolute top-0 left-74 h-12 w-56'>
        <ArtHead icon={<CircleDot />} mood='muted' aside={<Meta>{out} / 3</Meta>}>
          Issues
        </ArtHead>
      </span>
      {TASKS.map(([id, title, top], i) =>
        published(i) ? (
          <ArtCard
            key={id}
            className={cn('left-74 flex h-12 w-56 items-center gap-3 px-4', top)}
            initial={{ opacity: 0, x: -16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ type: 'spring', stiffness: 220, damping: 22 }}
          >
            <CircleDot className='size-4 shrink-0 text-success' />
            <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
              <Meta className='text-ring-ink'>{id}</Meta>
              <Text as='span' size='sm' weight='medium' leading='none' className='truncate'>
                {title}
              </Text>
            </span>
            <Tick show={readBack(i)} />
          </ArtCard>
        ) : (
          <Slot key={id} className={cn('left-74 h-12 w-56', top)} />
        )
      )}
      <span className='absolute top-64 left-74 flex h-12 items-center'>
        {read === TASKS.length ? (
          <Chip mood='success'>read back 3 / 3</Chip>
        ) : out > 0 ? (
          <Chip mood='accent'>publishing {out} / 3</Chip>
        ) : (
          <Chip mood='muted'>nothing published</Chip>
        )}
      </span>
    </ArtFrame>
  )
}
