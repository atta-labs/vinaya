'use client'

import { isStatisticsProcess, STATISTICS_PROCESS_PARAM, type StatisticsProcess } from '@vinaya/statistics'
import { repositoryName } from '@vinaya/ui'
import { useSearchParams } from 'next/navigation'
import type { MissionControlState } from '@/lib/mission-control/connection'
import { chosenRepository, chosenWorkflow } from '@/lib/scope'
import { useSharedMissionControl } from '@/ui/mission-control/connection-provider'
import { REPOSITORY_PARAM } from './screens'

/**
 * The repository every screen shows: the one the page address names when the launch has it, else the first by
 * `owner/repo`. The header, Mission Control's list and the Statistics endpoint pick it by the same rule.
 */
export function useChosenRepository(): string | null {
  const { state } = useSharedMissionControl()
  return repositoryChosenIn(state, useSearchParams()?.get(REPOSITORY_PARAM) || null)
}

/** The repository `state` shows for the `named` one: `named` when the launch has it, else its first by `owner/repo`. */
export function repositoryChosenIn(state: MissionControlState, named: string | null): string | null {
  return chosenRepository(Object.values(state.repositories).map(repositoryName), named)
}

/** The workflow every screen shows: the one the page address names, else Vinaya strict. */
export function useChosenWorkflow(): StatisticsProcess {
  const named = useSearchParams()?.get(STATISTICS_PROCESS_PARAM) || null
  return chosenWorkflow(isStatisticsProcess(named) ? named : null)
}
