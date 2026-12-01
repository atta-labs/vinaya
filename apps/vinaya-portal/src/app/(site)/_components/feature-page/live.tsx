'use client'

import { useEffect, useState } from 'react'
import { clamp01 } from '@vinaya/ui'
import {
  ConfigFile,
  HOME_LOOP,
  HOME_MILESTONES,
  HOME_TASKS,
  ImproverProposals,
  LOG_LINES,
  LogTerminal,
  MilestoneReport
} from '../landing/FeatureSections'
import { useNarrow, useReducedMotion, useViewportHeight } from '../landing/LandingInteractions'
import { LOOP_EVENT_COUNT } from '../landing/LoopMonitor'
import { StudioMock } from '../landing/StudioSection'

// Each feature page's live view: home's own component for that feature, played on a clock instead of by scroll.
// It plays, holds on the finished state, and starts again. Under reduced motion it shows the finished state.

const TICK_MS = 120

/** A tick counter that runs 0..total-1 and wraps; stuck on the last tick under reduced motion. */
function useClock(total: number): number {
  const reduced = useReducedMotion()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (reduced) return
    const id = window.setInterval(() => setTick((t) => (t + 1) % total), TICK_MS)
    return () => window.clearInterval(id)
  }, [reduced, total])
  return reduced ? total - 1 : tick
}

const HOLD = 40

export function LogLive() {
  const per = 6
  const t = useClock(LOG_LINES.length * per + HOLD)
  return (
    <div aria-hidden='true'>
      <LogTerminal count={Math.min(LOG_LINES.length, Math.floor(t / per) + 1)} />
    </div>
  )
}

export function TelemetryLive() {
  // The report's beats run from 9 s (the line) to 12.4 s (the time bar) on home; here from the start of the clock.
  const t = useClock(Math.round(3600 / TICK_MS) + HOLD)
  const ms = 9000 + t * TICK_MS
  return (
    <div aria-hidden='true'>
      <MilestoneReport at={(beat) => ms >= beat} />
    </div>
  )
}

export function ImproverLive() {
  const play = 24
  const t = useClock(play + HOLD)
  const progress = clamp01(t / play)
  return (
    <div aria-hidden='true'>
      <ImproverProposals on={(from) => progress >= from} />
    </div>
  )
}

export function ConfigLive() {
  const per = 8
  const t = useClock(4 * per + HOLD)
  return (
    <div aria-hidden='true'>
      <ConfigFile filled={Math.min(3, Math.floor(t / per))} />
    </div>
  )
}

const MILESTONES_TICKS = 18
const TASKS_TICKS = 18
const EVENT_TICKS = 7

// The window lists only what its height can show whole: the full lists on a tall screen, the short ones otherwise, so
// no row is ever squeezed. Below this viewport height the window is too short for the full lists.
const ROOMY_VIEWPORT = 1130

// One row more than the window's own short lists, so the milestones and the tasks fill the window as the loop
// monitor does: the window keeps one height through its three views.
const LIVE_MILESTONES = [
  { name: 'checkout-v2', facts: '3 tranches · 1 active · 14 tasks', target: 64 },
  { name: 'log-portable-v1', facts: '2 tranches · 1 active · 9 tasks', target: 40 },
  { name: 'vada-production-v1', facts: '4 tranches · 0 active · 18 tasks', target: 50 },
  { name: 'billing-export-v1', facts: '1 tranche · 0 active · 6 tasks', target: 22 }
] as const

const LIVE_TASKS = [
  { id: '#889', title: 'Event schema versioning' },
  { id: '#891', title: 'Synchronous exit write' },
  { id: '#893', title: 'Custom events' },
  { id: '#895', title: 'Streaming parser' },
  { id: '#897', title: 'Custom events CLI' },
  { id: '#899', title: 'Replay from a sequence number' }
] as const

export function StudioLive() {
  const narrow = useNarrow()
  const full = useViewportHeight() >= ROOMY_VIEWPORT && !narrow
  const events = full ? HOME_LOOP.events.length : LOOP_EVENT_COUNT
  const t = useClock(MILESTONES_TICKS + TASKS_TICKS + events * EVENT_TICKS + HOLD)
  const loopTicks = t - MILESTONES_TICKS - TASKS_TICKS
  const stage = t < MILESTONES_TICKS ? 0 : loopTicks < 0 ? 1 : 2
  return (
    <div aria-hidden='true' className='flex h-[clamp(20rem,calc(100dvh-21rem),42.5rem)] flex-col'>
      <StudioMock
        stage={stage}
        milestoneFill={clamp01(t / (MILESTONES_TICKS * 0.8))}
        taskFill={clamp01((t - MILESTONES_TICKS) / (TASKS_TICKS * 0.8))}
        lines={stage < 2 ? 0 : Math.min(events, Math.floor(loopTicks / EVENT_TICKS) + 1)}
        narrow={narrow}
        bodyClassName='min-h-0'
        milestones={full ? HOME_MILESTONES : LIVE_MILESTONES}
        tasks={full ? HOME_TASKS : LIVE_TASKS}
        loop={full ? HOME_LOOP : undefined}
        maxLogRows={12}
        stretch
      />
    </div>
  )
}
