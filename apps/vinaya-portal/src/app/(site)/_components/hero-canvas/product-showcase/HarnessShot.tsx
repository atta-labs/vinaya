'use client'

import { FileText, GitPullRequest } from 'lucide-react'
import { type IconProps, cn } from '@vinaya/ui'
import type { ComponentType } from 'react'
import { iconForName } from '../../icons/registry'

/* The harness's stations and why each is built the way it is, for Shipping opened (ShippingDetail.tsx): the product
   definition goes to the Planner and the Plan reviewer, then the Developer, the gates and the two reviewers, and comes
   out a pull request ready to merge. Each station is an agent of the team in its square tile, in its state; the two
   ways back (the plan revised, changes requested) join the stations they span. */

/** A station's state: not reached, working, done, or sent back. */
export type At = 'idle' | 'working' | 'done' | 'back'

export type Station = {
  key: string
  name: string
  does: string
  icons: readonly (ComponentType<IconProps> | undefined)[]
}

export const STATIONS: readonly Station[] = [
  { key: 'definition', name: 'Product definition', does: 'what to build', icons: [] },
  { key: 'planner', name: 'Planner', does: 'writes the plan', icons: [iconForName('Planner')] },
  { key: 'plan-reviewer', name: 'Plan reviewer', does: 'checks the plan', icons: [iconForName('Reviewer')] },
  { key: 'developer', name: 'Developer', does: 'writes the code', icons: [iconForName('Developer')] },
  { key: 'gates', name: 'Gates', does: 'before any reviewer', icons: [iconForName('Gates')] },
  {
    key: 'reviewers',
    name: 'Reviewers',
    does: 'code and security',
    icons: [iconForName('Reviewer'), iconForName('Security reviewer')]
  },
  { key: 'pr', name: 'Pull request', does: 'ready to merge', icons: [] }
]

/** Why each station is built the way it is, in the words the harness pages use. */
export const WHY: readonly { title: string; line: string }[] = [
  {
    title: 'A feature, a backlog Issue or a hot fix.',
    line: 'Every size of work goes through the same plan, the same gates and the same record.'
  },
  {
    title: 'From your doc to the real code.',
    line: 'The Planner reads your doc in Linear or Jira, finds every file it touches, and writes tasks with their proof.'
  },
  {
    title: 'A fresh reviewer, six questions.',
    line: 'Read-only, with evidence for every answer. Nothing is published until you approve.'
  },
  { title: 'A Developer that works alone.', line: 'Its own worktree, its own sandbox. Claude Code or Codex.' },
  {
    title: 'The same checks on every commit and every pull request.',
    line: 'Tests, CI, mergeability and a security scan run before any reviewer is called. A red gate goes straight back to the Developer.'
  },
  { title: 'Two fresh reviewers, every round.', line: 'Code and security. A clean copy each time. No way to push.' },
  { title: 'Merges only once every gate is green.', line: 'You approve the plan, and you merge.' }
]

export const BACK = 'text-destructive'
export const OK = 'text-success'

/** How long each frame shows, and how many frames the finished run holds before it starts again. */

/** A station's tile and ink in each state: dim, full ink and pulsing, green, red and dashed. */
const TILE: Record<At, string> = {
  idle: 'border-border text-muted-foreground/45',
  working: 'border-foreground/45 text-foreground',
  done: 'border-success/45 text-success',
  back: 'border-dashed border-destructive/60 text-destructive'
}

/** The drawing's accent lines and dots take the state's one ink, as a seat's glyph does on the board. */
const ONE_INK = '[&_.stroke-ring]:stroke-current [&_.fill-ring]:fill-current'

/** A station's square tile, its drawing inside in the state's ink. */
export function StationTile({ station, at, size }: { station: Station; at: At; size: 'lg' | 'sm' }) {
  const lg = size === 'lg'
  const icons = station.icons.filter((icon) => icon !== undefined)
  return (
    <span
      aria-hidden
      className={cn(
        'relative z-[1] inline-flex shrink-0 items-center justify-center border bg-card transition-colors duration-500',
        lg ? 'size-16 rounded-xl' : 'size-12 rounded-xl',
        TILE[at],
        ONE_INK
      )}
    >
      <span className={cn('flex items-center', at === 'working' && 'motion-safe:animate-pulse')}>
        {station.key === 'definition' ? (
          <FileText className={lg ? 'size-7' : 'size-5'} strokeWidth={1.25} />
        ) : station.key === 'pr' ? (
          <GitPullRequest className={lg ? 'size-7' : 'size-5'} strokeWidth={1.25} />
        ) : (
          icons.map((Icon, i) => (
            <span
              key={i}
              className={cn(
                'inline-flex',
                icons.length > 1 ? (lg ? 'size-7' : 'size-5') : lg ? 'size-11' : 'size-9',
                i > 0 && 'ml-0.5'
              )}
            >
              <Icon size='fill' still />
            </span>
          ))
        )}
      </span>
    </span>
  )
}
