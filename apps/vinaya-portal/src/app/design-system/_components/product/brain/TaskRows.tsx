'use client'

import { TASK_STATE_NAMES } from '@vinaya/mission-control'
import { ClockContext, LineRow, MotionProvider, useMockMissionControl } from '@vinaya/ui'
import { OnScreen } from '../../sheet'

const nothing = () => {}

function Rows() {
  const { state, now } = useMockMissionControl()
  const tasks = Object.values(state.repositories).flatMap((repository) => Object.values(repository.tasks))
  return (
    <ClockContext.Provider value={{ now, ages: 'seconds' }}>
      <ul aria-label='Task row states' className='@container/board flex w-full flex-col gap-2 xl:w-290 xl:[zoom:0.6]'>
        {TASK_STATE_NAMES.flatMap((name) => tasks.find((task) => task.state === name) ?? []).map((task) => (
          <LineRow
            key={task.task}
            task={task}
            repositoryId='mock'
            repository='acme/widgets'
            selected={false}
            animated
            onOpen={nothing}
          />
        ))}
      </ul>
    </ClockContext.Provider>
  )
}

/** One row of the board for each state the demo's run holds. */
export function TaskRows() {
  return (
    <OnScreen>
      <MotionProvider>
        <Rows />
      </MotionProvider>
    </OnScreen>
  )
}
