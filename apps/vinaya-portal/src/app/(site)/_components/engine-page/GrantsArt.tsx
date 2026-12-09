'use client'

import { cn } from '@vinaya/ui'
import { ShieldCheck } from 'lucide-react'
import { motion } from 'motion/react'
import { ArtCard, ArtFrame, Chip, Label, Threads, Tick, useLoopClock } from '../loop-page/loop-kit'
import { CodeCard } from './CodeCard'

/* A step's permission, made real. The develop step names only `developer/grants.yaml`; the grant file on the left says
   what that means. On the right the Developer reaches for five commands in turn, and each is checked against the
   file: the line that decides it lights, the command is let through or refused. Everything the file does not allow is
   denied, and the whole of it runs in a sandbox.

   The grant card fills the stage's left 224px; five command rows of 48px, 16px apart, stand on the right from 272px,
   the lines from the card landing on each row's centre. Its rules are the Vinaya developer's own. */

/** the grant file's lines */
const LINES = [
  'role: developer',
  'run_commands:',
  '  allow: git commit, bun test',
  '  deny: git push, gh,',
  '        rm -rf*, sudo*',
  'write_files: worktree',
  'web_search: deny',
  'sandbox: enabled'
] as const

/** each command the Developer reaches for: whether the file lets it through, and the line that decides it */
const TRIES = [
  ['bun test', true, 2, 'top-0', 24],
  ['git commit', true, 2, 'top-16', 88],
  ['git push', false, 3, 'top-32', 152],
  ['gh pr merge', false, 3, 'top-48', 216],
  ['sudo rm -rf /', false, 4, 'top-64', 280]
] as const

const CYCLE = 40
/** ticks: the first try, the gap between tries, the fade */
const AT = { first: 3, step: 5, fade: 34 } as const
const FROM = { x: 224, y: 152 } as const
const ROWS_LEFT = 272

type Try = 'waiting' | 'checking' | 'allowed' | 'denied'

function tryState(t: number, i: number, allowed: boolean): Try {
  const at = AT.first + i * AT.step
  if (t < at) return 'waiting'
  if (t < at + 2) return 'checking'
  return allowed ? 'allowed' : 'denied'
}

export function GrantsArt() {
  const { ref, t } = useLoopClock(CYCLE, AT.first + TRIES.length * AT.step)
  const states = TRIES.map(([, allowed], i) => tryState(t, i, allowed))
  const deciding = states.indexOf('checking')
  const line = deciding >= 0 ? TRIES[deciding]?.[2] : undefined

  return (
    <ArtFrame frameRef={ref} fading={t >= AT.fade}>
      <Threads>
        {TRIES.map(([name, , , , y], i) => {
          const s = states[i] ?? 'waiting'
          return (
            <motion.path
              key={name}
              d={`M${FROM.x} ${FROM.y} C${FROM.x + 24} ${FROM.y} ${ROWS_LEFT - 24} ${y} ${ROWS_LEFT} ${y}`}
              className={cn(
                'transition-colors duration-300',
                s === 'allowed' ? 'stroke-success' : s === 'denied' ? 'stroke-destructive' : 'stroke-ring'
              )}
              strokeWidth={1.5}
              initial={false}
              animate={{ pathLength: s === 'waiting' ? 0 : 1, opacity: s === 'waiting' ? 0 : 0.75 }}
              transition={{ duration: 0.35, ease: 'easeInOut' }}
            />
          )
        })}
      </Threads>

      {/* the grant file, the line deciding the current command lit */}
      <CodeCard
        icon={<ShieldCheck />}
        name='grants'
        kind='yaml'
        lines={LINES}
        tone={(i) =>
          i === line ? (TRIES[deciding]?.[1] ? 'text-success' : 'text-destructive') : 'text-muted-foreground'
        }
      >
        <Chip mood='success'>sandboxed</Chip>
      </CodeCard>

      {/* the commands the Developer reaches for, each let through or refused */}
      {TRIES.map(([name, , , top], i) => {
        const s = states[i] ?? 'waiting'
        return (
          <ArtCard
            key={name}
            className={cn(
              'left-68 flex h-12 w-62 items-center gap-3 px-4 transition-colors duration-300',
              top,
              s === 'checking' && 'border-ring/55',
              s === 'denied' && 'border-destructive/55'
            )}
          >
            <Label className={cn(s === 'waiting' && 'text-muted-foreground')}>$ {name}</Label>
            <span className='ml-auto flex'>
              {s === 'checking' && <Chip mood='accent'>checking</Chip>}
              {s === 'allowed' && <Tick />}
              {s === 'denied' && <Chip mood='destructive'>denied</Chip>}
            </span>
          </ArtCard>
        )
      })}
    </ArtFrame>
  )
}
