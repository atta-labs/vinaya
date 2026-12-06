'use client'

import { LiveList, MOCK_LINKS, useMockMissionControl } from '@vinaya/ui'
import {
  type MissionControlLinks,
  type MissionControlState,
  MOCK_REPOSITORY,
  mockTerminal
} from '@vinaya/mission-control'
import { useMemo } from 'react'
import { TaskPageView } from '@/ui/task-terminal/task-page'

/** The demo's links: the mock's terminal, and the demo's own task page. */
const DEMO_LINKS: MissionControlLinks = { ...MOCK_LINKS, taskHref: (_repository, task) => `/demo/task/${task}` }

/**
 * The shared board fed by the mock engine, exactly as a landing page would render it, linking to the demo task page.
 * `limit` keeps only the first tasks, so the board can be seen with none or a few.
 */
export function MockMissionControlBoard({ limit }: { limit?: number }) {
  const { state, now } = useMockMissionControl()
  const shown = useMemo(() => (limit === undefined ? state : firstTasks(state, limit)), [state, limit])
  return <LiveList state={shown} now={now} links={DEMO_LINKS} />
}

function firstTasks(state: MissionControlState, limit: number): MissionControlState {
  const repositories = Object.fromEntries(
    Object.entries(state.repositories).map(([id, repository]) => [
      id,
      { ...repository, tasks: Object.fromEntries(Object.entries(repository.tasks).slice(0, Math.max(0, limit))) }
    ])
  )
  return { ...state, repositories }
}

/** One mock task's page, on the same clock as the demo board. */
export function MockTaskPage({ taskNumber }: { taskNumber: number }) {
  const { state, now } = useMockMissionControl()
  const task = state.repositories.mock?.tasks[taskNumber]
  const read = useMemo(() => mockTerminal(MOCK_REPOSITORY, taskNumber), [taskNumber])
  return (
    <TaskPageView
      repository={MOCK_REPOSITORY}
      taskNumber={taskNumber}
      task={task}
      now={now}
      read={read}
      backHref='/demo'
    />
  )
}
