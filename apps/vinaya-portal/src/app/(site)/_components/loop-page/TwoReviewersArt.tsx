'use client'

import { Text, cn } from '@vinaya/ui'
import { GitMerge, GitPullRequest } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { NamedIcon } from '../icons'
import { ArtCard, ArtFrame, ArtHead, Chip, Meta, Slot, type Mood, useLoopClock } from './loop-kit'

/* The dev review, on a loop: two reviewers, code and security, read the pull request side by side. In round one the
   code reviewer blocks; both are closed while the Developer fixes it and pushes; two new reviewers, who never saw
   round one, read it again, and both are clean. Then it can merge.

   Three cards on the stage's full height, 24px apart: a reviewer (152px), the pull request (168px), a reviewer. */

const CYCLE = 46
/** ticks: round one reads from r1, verdicts, the fix, round two reads from r2, verdicts, fade */
const AT = { r1: 1, verdict1: 9, fix: 14, r2: 21, verdict2: 29, fade: 42 } as const

/** each diff line: its key, top, width, and whether it is added, removed or context */
const DIFF = [
  ['a', 'top-16', 'w-24', 'add'],
  ['b', 'top-23', 'w-18', 'del'],
  ['c', 'top-30', 'w-28', 'add'],
  ['d', 'top-37', 'w-20', 'ctx'],
  ['e', 'top-44', 'w-16', 'add']
] as const

const SIGN = { add: '+', del: '−', ctx: '' } as const
const SIGN_TEXT = { add: 'text-success', del: 'text-destructive', ctx: 'text-muted-foreground' } as const
const BAR = { add: 'bg-success/70', del: 'bg-destructive/65', ctx: 'bg-muted-foreground/45' } as const

/** One reviewer's card: its agent's icon and name, its round, and what it is doing or found. A new reviewer each round. */
function Reviewer({
  place,
  agent,
  name,
  round,
  reading,
  verdict,
  mood
}: {
  place: 'left-0' | 'left-92'
  agent: string
  name: string
  round: 1 | 2
  reading: boolean
  verdict: string | null
  mood: Mood
}) {
  return (
    <ArtCard
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.3 }}
      className={cn('top-0 flex h-76 w-38 flex-col items-center', place)}
    >
      <span className='mt-10 flex'>
        <NamedIcon name={agent} size='display' still={!reading} />
      </span>
      <Text as='span' size='md' weight='medium' leading='none' className='mt-5'>
        {name}
      </Text>
      <Meta className='mt-3 text-muted-foreground'>round {round} · fresh</Meta>
      <span className='absolute inset-x-0 bottom-4 flex justify-center'>
        {verdict ? <Chip mood={mood}>{verdict}</Chip> : <Chip mood='muted'>reading</Chip>}
      </span>
    </ArtCard>
  )
}

export function TwoReviewersArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.verdict2 + 4)
  const round: 1 | 2 = t < AT.r2 ? 1 : 2
  const fixing = t >= AT.fix && t < AT.r2
  const reading = (t >= AT.r1 && t < AT.verdict1) || (t >= AT.r2 && t < AT.verdict2)
  const judged = (t >= AT.verdict1 && t < AT.fix) || t >= AT.verdict2
  const ready = t >= AT.verdict2
  const pr: [string, Mood] = ready
    ? ['ready to merge', 'success']
    : fixing
      ? ['fix pushed', 'accent']
      : ['in review', 'muted']

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      {/* the beams from each reviewer to the pull request while they read */}
      {(['left-38', 'left-86'] as const).map((left) => (
        <motion.span
          key={left}
          className={cn('absolute top-38 h-0.5 w-6 rounded-full bg-ring', left)}
          animate={{ opacity: reading ? [0.25, 1, 0.25] : 0 }}
          transition={{ duration: 0.9, repeat: reading ? Number.POSITIVE_INFINITY : 0 }}
        />
      ))}

      {/* under the reviewers, the empty places that show while the Developer fixes: nobody carries round one into
          round two. Always drawn, so a leaving reviewer fades into its place instead of over it. */}
      <Slot className='top-0 left-0 h-76 w-38'>
        <Meta className='text-muted-foreground'>Code</Meta>
        <Meta className='text-muted-foreground/80'>closed</Meta>
      </Slot>
      <Slot className='top-0 left-92 h-76 w-38'>
        <Meta className='text-muted-foreground'>Security</Meta>
        <Meta className='text-muted-foreground/80'>closed</Meta>
      </Slot>
      <AnimatePresence mode='wait' initial={false}>
        {!fixing && (
          <Reviewer
            key={`code-${round}`}
            place='left-0'
            agent='Reviewer'
            name='Code'
            round={round}
            reading={reading}
            verdict={judged ? (round === 1 ? 'blocking' : 'clean') : null}
            mood={round === 1 ? 'destructive' : 'success'}
          />
        )}
      </AnimatePresence>
      <AnimatePresence mode='wait' initial={false}>
        {!fixing && (
          <Reviewer
            key={`security-${round}`}
            place='left-92'
            agent='Security Reviewer'
            name='Security'
            round={round}
            reading={reading}
            verdict={judged ? 'clean' : null}
            mood='success'
          />
        )}
      </AnimatePresence>

      {/* the pull request between them: its diff, rewritten by the fix, and ready to merge at the end */}
      <ArtCard
        className={cn('top-0 left-44 h-76 w-42 transition-shadow', fixing && 'ring-2 ring-ring/45')}
        animate={{ scale: fixing ? 1.02 : 1 }}
        transition={{ type: 'spring', stiffness: 200, damping: 18 }}
      >
        <ArtHead icon={ready ? <GitMerge /> : <GitPullRequest />} mood={ready ? 'success' : 'accent'}>
          #2431
        </ArtHead>
        {DIFF.map(([k, top, w, kind]) => {
          const rewritten = k === 'b' && t >= AT.fix
          const shown = rewritten ? 'add' : kind
          return (
            <span key={k} className={cn('absolute inset-x-4 flex h-4 items-center gap-3', top)}>
              <Text as='span' size='sm' family='mono' leading='none' className={cn('w-2.5', SIGN_TEXT[shown])}>
                {SIGN[shown]}
              </Text>
              <motion.span
                className={cn(
                  'block h-1.5 origin-left rounded-full transition-colors',
                  k === 'b' && fixing ? 'w-12 bg-ring' : cn(w, BAR[shown])
                )}
                animate={{ scaleX: fixing && k === 'b' ? [0, 1] : 1 }}
                transition={{ duration: 1.2 }}
              />
              {k === 'b' && fixing && (
                <motion.span
                  className='h-4 w-0.5 bg-foreground'
                  animate={{ opacity: [1, 0, 1] }}
                  transition={{ duration: 0.8, repeat: Number.POSITIVE_INFINITY }}
                />
              )}
            </span>
          )
        })}
        <span className='absolute bottom-4 left-4'>
          <Chip mood={pr[1]}>{pr[0]}</Chip>
        </span>
      </ArtCard>
    </ArtFrame>
  )
}
