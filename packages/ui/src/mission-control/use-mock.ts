'use client'

import { useEffect, useState } from 'react'
import { mockMissionControl, mockTerminal } from '@vinaya/mission-control'
import type { MissionControlLinks, MissionControlState } from '@vinaya/mission-control'

/** The mock's links: no task page to open, and each drawer's terminal read from the mock's own lines. */
export const MOCK_LINKS: MissionControlLinks = { readTerminal: (repository, task) => mockTerminal(repository, task) }

/** The moment the first render draws: fixed, so the server and the browser agree, and late enough that every age reads. */
const FIRST_PAINT = Date.UTC(2026, 0, 1, 12, 0, 0)

export type MockMissionControl = { state: MissionControlState; now: number; links: MissionControlLinks }

/**
 * The mock picture on the page's clock, for `LiveList`: `<LiveList {...useMockMissionControl()} />`. The first render
 * draws the picture at one fixed moment, the same on the server and in the browser; the clock starts once the page is live.
 */
export function useMockMissionControl(tickMs = 1_000): MockMissionControl {
  const [now, setNow] = useState(FIRST_PAINT)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), tickMs)
    return () => clearInterval(timer)
  }, [tickMs])
  return { state: mockMissionControl(now), now, links: MOCK_LINKS }
}
