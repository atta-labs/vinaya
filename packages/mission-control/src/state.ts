import type { CoverageView, StatusView, TaskView, TerminalPageView } from './protocol'

/** Where the page's subscription stands. A source with no socket (a recorded or mocked picture) reads `open`. */
export type ConnectionPhase = 'connecting' | 'open' | 'reconnecting' | 'failed' | 'disposed'

export type RepositoryState = {
  id: string
  remote: string | null
  status: StatusView
  coverage: CoverageView
  /** The zone the repository's times are read in, as served; absent reads as UTC. */
  timeZone?: string
  tasks: Record<number, TaskView>
}

/** The picture the board draws: every repository's tasks, and where the source of that picture stands. */
export type MissionControlState = {
  phase: ConnectionPhase
  /** Generation of the snapshot the repositories below came from; 0 before the first. */
  generation: number
  repositories: Record<string, RepositoryState>
  /** When the last snapshot or task or status frame was applied; kept across a drop. `null` before the first. */
  lastUpdateAt: number | null
  /** Failed connection attempts since the last snapshot. */
  attempts: number
}

/** Reads a task's terminal lines after a cursor: The Brain's endpoint, a test's stub or the mock engine. */
export type TerminalFetch = (after: number) => Promise<TerminalPageView | 'not-found' | 'failed'>

/**
 * Where the board's links lead and where the drawer's terminal reads from. A page that has no task page or no
 * terminal source leaves either out: the drawer then shows no task-page link, or no Terminal tab.
 */
export type MissionControlLinks = {
  taskHref?: (repository: string, task: number) => string | null
  readTerminal?: (repository: string, task: number) => TerminalFetch
}
