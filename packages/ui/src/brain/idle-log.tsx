'use client'

import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { AGENT_ICONS, Text, VinayaBrainIcon } from '../components'
import { useMotion } from '../mission-control/motion'

const SPEAKERS = {
  developer: { name: 'Developer', Icon: AGENT_ICONS.developer },
  review: { name: 'Code review', Icon: AGENT_ICONS.reviewer },
  security: { name: 'Security review', Icon: AGENT_ICONS['security-reviewer'] },
  brain: { name: 'Brain', Icon: VinayaBrainIcon }
} as const

type Quip = { by: keyof typeof SPEAKERS; words: string }

/** What the agents say to nobody while a reader waits. Jokes, never records: they carry no time, task or round. */
export const QUIPS: readonly Quip[] = [
  { by: 'developer', words: 'Works on my machine. Shipping the machine.' },
  { by: 'review', words: 'One small comment. It has 14 parts.' },
  { by: 'security', words: 'Trusting nobody. Not even this line.' },
  { by: 'brain', words: 'Wrote that down too.' },
  { by: 'developer', words: 'Fixed the bug. Named the new one.' },
  { by: 'review', words: 'Looks good. Reading it again anyway.' },
  { by: 'security', words: 'Found the password. It was "password".' },
  { by: 'brain', words: 'All checks green. Suspicious.' },
  { by: 'developer', words: 'Deleted 200 lines. Best work today.' },
  { by: 'review', words: 'Found a "temporary fix" from 2019.' },
  { by: 'security', words: 'Locked the door. Checking the window.' },
  { by: 'brain', words: 'The flaky test passed. Nobody move.' },
  { by: 'developer', words: 'Asked for a break. Got a new round.' },
  { by: 'review', words: 'Approved. Feeling strange about it.' },
  { by: 'security', words: 'Reviewed the reviewer. Still watching.' },
  { by: 'brain', words: 'I forget nothing. Sorry, Developer.' }
]

/** The pause before a new line's first letter, while the line before it moves down. */
const ENTER_MS = 350
const LETTER_MS = 28
const HOLD_MS = 1_300
/** How strongly each line shows, newest first: the oldest is on its way out. */
const STRENGTH = [1, 0.5, 0.2]

/**
 * A short log that writes itself while a screen has nothing to show yet: the newest line is typed at the top, the ones
 * before it move down and fade. It is drawn only, so assistive technology hears the screen's own words and not these.
 * With motion paused or reduced one line stands still. The first line is picked in the browser, so a server draws none.
 */
export function IdleLog() {
  const { paused } = useMotion()
  const still = useReducedMotion() || paused
  const [first, setFirst] = useState<number | null>(null)
  const [turn, setTurn] = useState({ at: 0, typed: 0 })
  useEffect(() => setFirst(Math.floor(Math.random() * QUIPS.length)), [])

  const quipAt = (at: number) => QUIPS[((first ?? 0) + at) % QUIPS.length] as Quip
  const length = quipAt(turn.at).words.length
  useEffect(() => {
    if (first === null || still) return
    const done = turn.typed >= length
    const fresh = turn.typed === 0
    const timer = setTimeout(
      () => setTurn(({ at, typed }) => (done ? { at: at + 1, typed: 0 } : { at, typed: typed + 1 })),
      done ? HOLD_MS : fresh ? ENTER_MS : LETTER_MS
    )
    return () => clearTimeout(timer)
  }, [first, still, turn, length])

  const shown = first === null ? [] : STRENGTH.flatMap((_, back) => (turn.at >= back ? [turn.at - back] : []))
  return (
    <div aria-hidden data-slot='idle-log' className='h-36 w-full max-w-lg overflow-hidden sm:h-28'>
      <AnimatePresence initial={false} mode='popLayout'>
        {(still ? shown.slice(0, 1) : shown).map((at, back) => {
          const { by, words } = quipAt(at)
          const { name, Icon } = SPEAKERS[by]
          const typing = back === 0 && !still && turn.typed < words.length
          return (
            <motion.div
              key={at}
              layout={still ? false : 'position'}
              initial={{ opacity: 0 }}
              // the new line waits until the one before it has moved out of its place
              animate={{
                opacity: STRENGTH[back],
                transition: { duration: 0.4, delay: back === 0 && at > 0 ? 0.25 : 0 }
              }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.4, ease: 'easeOut' }}
              className='grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 py-1 text-left text-foreground sm:grid-cols-[auto_8.5rem_minmax(0,1fr)]'
            >
              <Icon size='row' still />
              <Text as='span' size='sm' family='mono' tone='muted' className='max-sm:hidden'>
                {name}
              </Text>
              <Text as='span' size='sm' family='mono' tone='foreground'>
                {typing ? words.slice(0, turn.typed) : words}
                {typing ? <span className='ml-0.5 inline-block h-4 w-2 bg-ring align-text-bottom' /> : null}
              </Text>
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}
