'use client'

import { MOCK_REPOSITORY, type TaskStateName } from '@vinaya/mission-control'
import { Button, TaskDrawer, useMockMissionControl } from '@vinaya/ui'
import { useRef, useState } from 'react'
import { OnScreen } from '../../sheet'

/** A button that opens the first of the demo's tasks in one state, in the app's own drawer. */
function Opens({ state: wanted, children }: { state: TaskStateName; children: string }) {
  const { state, now, links } = useMockMissionControl()
  const tasks = state.repositories.mock?.tasks ?? {}
  const button = useRef<HTMLButtonElement>(null)
  const [picked, setPicked] = useState<{ task: number; open: boolean } | null>(null)
  const next = Object.values(tasks).find((task) => task.state === wanted)
  const task = picked ? tasks[picked.task] : undefined
  return (
    <>
      <Button
        ref={button}
        variant='outline'
        aria-haspopup='dialog'
        disabled={!next}
        onClick={() => next && setPicked({ task: next.task, open: true })}
      >
        {children}
      </Button>
      {task && (
        <TaskDrawer
          repository={MOCK_REPOSITORY}
          task={task}
          now={now}
          open={picked?.open === true}
          finalFocus={button}
          links={links}
          onClose={() => setPicked((last) => last && { ...last, open: false })}
        />
      )}
    </>
  )
}

export function Drawer() {
  return (
    <OnScreen className='flex flex-wrap gap-4'>
      <Opens state='running'>Open a running task</Opens>
      <Opens state='needs_you'>Open one that needs you</Opens>
    </OnScreen>
  )
}
