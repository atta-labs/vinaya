'use client'

import { MotionProvider, type Pulse } from '@vinaya/ui'
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react'
import type { MissionControlLinks, MissionControlState } from '@vinaya/mission-control'
import { boardState, livePulse } from '@/lib/live/board'
import { TERMINAL_IS_PUBLIC } from '@/lib/live/public-terminal'
import {
  clockOffset,
  type LiveReads,
  NO_READS,
  nextReadIn,
  type Standing,
  standingOf,
  updatingSince
} from '@/lib/live/standing'
import { createTerminalReader } from '@/lib/live/terminal-reader'
import {
  LIVE_CLOCK_ROUTE,
  LIVE_PICTURE_ROUTE,
  type LiveFailure,
  type LivePicture,
  parseLivePicture
} from '@/lib/live/wire'

type Live = {
  picture: LivePicture | null
  standing: Standing
  /** The picture as the board draws it. */
  state: MissionControlState
  /** The header's dot, by the same rule as the site's "Live" link. */
  pulse: Pulse
  now: number
}

/** The live Brain as it stands for a picture; the visitor's own time zone is read only once there is one. */
function liveOf(picture: LivePicture | null, standing: Standing): Omit<Live, 'now' | 'pulse'> {
  return { picture, standing, state: boardState(picture, standing, picture ? visitorTimeZone() : undefined) }
}

const LiveContext = createContext<Live>({
  ...liveOf(null, 'loading'),
  pulse: livePulse(null, 'loading', 0),
  now: 0
})

/** The live picture and how it stands, under a `LiveProvider`. */
export function useLive(): Live {
  return useContext(LiveContext)
}

/** Where the board's rows lead and where their terminals read. One object, so an open terminal keeps its reader. */
export const LIVE_LINKS: MissionControlLinks = {
  taskHref: (_repository, task) => `/live/task/${task}`,
  ...(TERMINAL_IS_PUBLIC ? { readTerminal: (_repository: string, task: number) => createTerminalReader(task) } : {})
}

async function readPicture(): Promise<LivePicture | LiveFailure> {
  try {
    const response = await fetch(LIVE_PICTURE_ROUTE)
    const text = await response.text()
    if (response.ok) return parseLivePicture(text) ?? 'unreachable'
    return text.includes('"not-configured"') ? 'not-configured' : 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/**
 * Reads the picture every few seconds while the page is in front of someone: a hidden tab asks for nothing and reads
 * at once when it comes back, and failures in a row wait longer and longer. A failed read keeps the last picture.
 */
function useReads(): LiveReads {
  const [reads, setReads] = useState(NO_READS)
  useEffect(() => {
    let stopped = false
    let reading = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      if (stopped || reading || document.hidden) return
      reading = true
      const result = await readPicture()
      reading = false
      if (stopped) return
      const failure = typeof result === 'string' ? result : null
      failures = failure === null ? 0 : failures + 1
      setReads((held) => ({
        picture: result === 'not-configured' ? null : typeof result === 'string' ? held.picture : result,
        failure,
        failures
      }))
      timer = setTimeout(read, nextReadIn(failures))
    }
    const onVisibility = () => {
      clearTimeout(timer)
      if (!document.hidden) void read()
    }
    void read()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])
  return reads
}

/** How far the server's clock is from this device's; 0 until the server answers, and when it does not. */
function useClockOffset(): number {
  const [offset, setOffset] = useState(0)
  useEffect(() => {
    let stopped = false
    const read = async () => {
      try {
        const sentAt = Date.now()
        const response = await fetch(LIVE_CLOCK_ROUTE, { cache: 'no-store' })
        const { now } = (await response.json()) as { now?: unknown }
        if (!stopped) setOffset(clockOffset(now, sentAt, Date.now()))
      } catch {
        // This device's own clock is used.
      }
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', read)
    }
  }, [])
  return offset
}

/** The page's clock, for ages: it starts in the browser, moves each second and keeps the server's time. */
function useNow(): number {
  const offset = useClockOffset()
  const [now, setNow] = useState(0)
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNow(Date.now())
    }
    tick()
    const timer = setInterval(tick, 1_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return now === 0 ? 0 : now + offset
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const reads = useReads()
  const now = useNow()
  const [since, setSince] = useState<number | null>(null)
  const updating = updatingSince(reads, now, since)
  if (updating !== since) setSince(updating)
  const standing = standingOf(reads, now, updating)
  const shown = useMemo(() => liveOf(reads.picture, standing), [reads.picture, standing])
  const live = useMemo(() => ({ ...shown, pulse: livePulse(shown.picture, shown.standing, now), now }), [shown, now])
  return (
    <LiveContext.Provider value={live}>
      <MotionProvider>{children}</MotionProvider>
    </LiveContext.Provider>
  )
}

/** The visitor's own time zone. Read only once a picture is on screen, which is never on the server. */
export function visitorTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}
