'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { mockMissionControl, mockTerminal } from '@vinaya/mission-control'
import type { MissionControlLinks, MissionControlState } from '@vinaya/mission-control'
import { useLive } from '../lib/near'

/** The mock's links: no task page to open, and each drawer's terminal read from the mock's own lines. */
export const MOCK_LINKS: MissionControlLinks = { readTerminal: (repository, task) => mockTerminal(repository, task) }

const never = () => () => {}

/** The moment the first render draws: fixed, so the server and the browser agree, and late enough that every age reads. */
const FIRST_PAINT = Date.UTC(2026, 0, 1, 12, 0, 0)

export type MockMissionControl = { state: MissionControlState; now: number; links: MissionControlLinks }

/**
 * The mock picture on the page's clock, for `LiveList`: `<LiveList {...useMockMissionControl()} />`. A render the
 * server made draws one fixed moment, the same on the server and in the browser, and the clock starts once the page is
 * live; a picture first drawn in the browser starts at the real time, so it is not drawn twice. Off screen (`useLive`)
 * the clock stops, and goes on from where it stood.
 */
export function useMockMissionControl(tickMs = 1_000): MockMissionControl {
  const live = useLive()
  const hydrating = useSyncExternalStore(
    never,
    () => false,
    () => true
  )
  const [now, setNow] = useState(() => (hydrating ? FIRST_PAINT : Date.now()))
  /** the moment last drawn; none while the server's fixed one still shows */
  const drawn = useRef(hydrating ? null : now)
  useEffect(() => {
    if (!live) return
    const behind = drawn.current === null ? 0 : Date.now() - drawn.current
    const tick = () => {
      drawn.current = Date.now() - behind
      setNow(drawn.current)
    }
    if (drawn.current === null) tick()
    const timer = setInterval(tick, tickMs)
    return () => clearInterval(timer)
  }, [tickMs, live])
  return { state: mockMissionControl(now), now, links: MOCK_LINKS }
}
