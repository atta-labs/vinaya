'use client'

import { usePathname } from 'next/navigation'
import { createContext, type ReactNode, useContext } from 'react'
import type { MissionControlState } from '@/lib/mission-control/connection'
import { routesFor } from '@/lib/studio-routes'
import {
  type MissionControlHandle,
  type UseMissionControlOptions,
  useMissionControl
} from '@/lib/mission-control/use-mission-control'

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
  // A demo page reads the demo Log's live route; moving between the demo and the real pages opens the other socket.
  const routes = routesFor(usePathname())
  return (
    <ConnectedProvider key={routes.live} {...options} livePath={routes.live}>
      {children}
    </ConnectedProvider>
  )
}

function ConnectedProvider({ children, ...options }: UseMissionControlOptions & { children?: ReactNode }) {
  const handle = useMissionControl(options)
  return <MissionControlContext.Provider value={handle}>{children}</MissionControlContext.Provider>
}

/** The shared connection's latest picture. Outside a provider it is the connecting picture. */
export function useSharedMissionControl(): MissionControlHandle {
  return useContext(MissionControlContext)
}
