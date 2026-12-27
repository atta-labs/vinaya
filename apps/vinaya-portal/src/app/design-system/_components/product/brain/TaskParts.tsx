import { MOCK_REPOSITORY, mockMissionControl, type TaskView } from '@vinaya/mission-control'
import { RoundCard, countedTo, roundLasted, TaskSummary, TaskTokens, Text, WaitingNotice } from '@vinaya/ui'
import { Row } from '../../sheet'

/* The parts of one task, as the drawer and the task page draw them, over the demo's board read at one moment. */

const AT = Date.UTC(2026, 0, 1, 12, 1, 20)
const BOARD = mockMissionControl(AT)
/** One approved after a round sent back, and one waiting on a person. */
const REVIEWED = 2592
const WAITING = 2588

function demoTask(id: number): TaskView {
  const task = BOARD.repositories.mock?.tasks[id]
  if (!task) throw new Error(`the demo board holds no task ${id}`)
  return task
}

export function TaskHead() {
  const task = demoTask(REVIEWED)
  return (
    <div className='flex w-full max-w-xl'>
      <TaskSummary
        repository={MOCK_REPOSITORY}
        task={task}
        title={
          <Text as='span' size='xl' weight='medium' leading='snug'>
            {task.title}
          </Text>
        }
      />
    </div>
  )
}

export function Waiting() {
  return (
    <div className='w-full max-w-xl'>
      <WaitingNotice repository={MOCK_REPOSITORY} task={demoTask(WAITING)} now={AT} />
    </div>
  )
}

export function Rounds() {
  const task = demoTask(REVIEWED)
  return (
    <>
      {task.rounds.map((round) => (
        <Row key={round.n} name={`round ${round.n}`}>
          <div className='w-full max-w-xl'>
            <RoundCard
              picture
              round={round}
              lasted={roundLasted(task, round, AT)}
              now={countedTo(task, AT)}
              runStartedAt={task.startedAt}
              timeZone={task.timeZone}
            />
          </div>
        </Row>
      ))}
    </>
  )
}

export function Tokens() {
  return (
    <div className='w-full max-w-sm'>
      <TaskTokens task={demoTask(REVIEWED)} picture />
    </div>
  )
}
