'use client'

import { createContext, type ReactNode, useContext } from 'react'
import type { MissionControlState } from '@/lib/mission-control-connection'
import { type MissionControlHandle, type UseMissionControlOptions, useMissionControl } from '@/lib/use-mission-control'

const CONNECTING: MissionControlState = {
  phase: 'connecting',
  generation: 0,
  repositories: {},
  lastUpdateAt: null,
  attempts: 0
}

const MissionControlContext = createContext<MissionControlHandle>({ state: CONNECTING, now: 0, retry: () => {} })

/**
 * Opens the one live connection for every page. The header (repository list, task counts, last update) and the board
 * read the same connection through it, so a page never opens a second socket.
 */
export function MissionControlProvider({ children, ...options }: UseMissionControlOptions & { children?: ReactNode }) {
  const handle = useMissionControl(options)
  return <MissionControlContext.Provider value={handle}>{children}</MissionControlContext.Provider>
}

/** The shared connection's latest picture. Outside a provider it is the connecting picture. */
export function useSharedMissionControl(): MissionControlHandle {
  return useContext(MissionControlContext)
}
