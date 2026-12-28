'use client'

import { TaskTerminal as SharedTaskTerminal } from '@vinaya/ui'
import { type ComponentProps, useMemo } from 'react'
import { endpointFetch, useBrainRoutes } from '@/ui/mission-control/links'

export {
  clockText,
  TERMINAL_POLL_MS,
  type TerminalFetch,
  type TerminalReading,
  type TerminalTurn,
  TerminalView,
  type TerminalViewProps
} from '@vinaya/ui'
export { endpointFetch } from '@/ui/mission-control/links'

type Props = Omit<ComponentProps<typeof SharedTaskTerminal>, 'read'> & {
  /** Replaces the Brain's endpoint, for a test. */
  read?: ComponentProps<typeof SharedTaskTerminal>['read']
}

/** The shared terminal, reading the Brain's endpoint unless a reader is passed. */
export function TaskTerminal({ read, ...props }: Props) {
  const { repository, task } = props
  // One reader per task: a new function each render would restart the terminal's polling.
  const routes = useBrainRoutes()
  const endpoint = useMemo(() => endpointFetch(repository, task, routes), [repository, task, routes])
  return <SharedTaskTerminal read={read ?? endpoint} {...props} />
}
