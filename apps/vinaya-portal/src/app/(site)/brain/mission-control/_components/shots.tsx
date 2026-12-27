'use client'

import { MOCK_REPOSITORY, mockMissionControl, type TaskView } from '@vinaya/mission-control'
import {
  boardStatus,
  ChromeFrame,
  ClockContext,
  ConnectionNotice,
  LineRow,
  LiveList,
  RoundCard,
  countedTo,
  roundLasted,
  TaskTokens,
  Text,
  useReconnect,
  WaitingNotice
} from '@vinaya/ui'

/* The pictures of Mission Control the pages show. Only the Log records are made up: the demo's runs are read by the
   code the live board uses, and the app's own parts draw what it says. Every picture is inert: drawn, never pressed. */

/** The moment the pictures show: the demo's board with a task in each state a picture needs. */
const AT = Date.UTC(2026, 0, 1, 12, 1, 20)
/** A moment a little earlier, when the run that goes silent is only late. */
const LATE_AT = AT - 70_000

const BOARD = mockMissionControl(AT)

/** The tasks the pictures open: one approved after a round sent back, one waiting on a person, one gone silent. */
const [REVIEWED, WAITING, SILENT, WORKING] = [2592, 2588, 2602, 2604]

function taskAt(task: number, at = AT): TaskView {
  const found = (at === AT ? BOARD : mockMissionControl(at)).repositories.mock?.tasks[task]
  if (!found) throw new Error(`the demo holds no task ${task}`)
  return found
}

const nothing = () => {}

/* ---------- 1 · The board ---------- */

/** The app's board, with no header: the picture sits inside a card that is a link, and the header's screens are
 * links too. On a phone the board stacks its rows; on a wide screen it is drawn smaller and cut at the right. */
export function BoardShot() {
  return (
    <ChromeFrame variant='window' className='lg:zoom-90 lg:w-300'>
      <div inert>
        <LiveList state={BOARD} now={AT} />
      </div>
    </ChromeFrame>
  )
}

/* ---------- 2 · What a waiting task says ---------- */

export function NeedsYouShot() {
  const task = taskAt(WAITING)
  return (
    <div inert className='flex flex-col gap-2'>
      <Text as='span' size='md' weight='semibold' tone='foreground'>
        {task.title}
      </Text>
      <WaitingNotice repository={MOCK_REPOSITORY} task={task} now={AT} />
    </div>
  )
}

/* ---------- 3 · Last sign of life ---------- */

/** The board's own rows: a task at work, one whose run is late, and the same one later, presumed dead. */
export function SilenceShot() {
  const rows = [
    { task: taskAt(WORKING), moment: 'working', at: AT },
    { task: taskAt(SILENT, LATE_AT), moment: 'late', at: LATE_AT },
    { task: taskAt(SILENT), moment: 'silent', at: AT }
  ]
  return (
    <ul inert aria-label='Tasks' className='@container/board flex w-full flex-col gap-2'>
      {rows.map(({ task, moment, at }) => (
        // the row counts its age from the clock it is given: the moment its picture was read
        <ClockContext.Provider key={moment} value={{ now: at, ages: 'seconds' }}>
          <LineRow
            task={task}
            repositoryId='mock'
            repository={MOCK_REPOSITORY}
            selected={false}
            animated={false}
            compact
            onOpen={nothing}
          />
        </ClockContext.Provider>
      ))}
    </ul>
  )
}

/* ---------- 4 · Rounds and tokens ---------- */

export function RoundsShot() {
  const task = taskAt(REVIEWED)
  return (
    <div inert className='flex flex-col gap-2'>
      {task.rounds.map((round) => (
        <RoundCard
          key={round.n}
          picture
          round={round}
          lasted={roundLasted(task, round, AT)}
          now={countedTo(task, AT)}
          runStartedAt={task.startedAt}
          timeZone={task.timeZone}
        />
      ))}
    </div>
  )
}

export function TokensShot() {
  return (
    <div inert className='w-full'>
      <TaskTokens picture task={taskAt(REVIEWED)} />
    </div>
  )
}

/* ---------- 5 · Connection states ---------- */

/** The board's own notice, for a connection that is catching up and one that dropped. A connection is the reader's
 * link to the Log, not a record, so these two standings are named here. */
function Notice({ connection }: { connection: 'catching-up' | 'reconnecting' }) {
  const { mock } = BOARD.repositories
  const status = boardStatus({
    ...BOARD,
    repositories: mock ? { mock: { ...mock, status: { live: false, connection, reason: null } } } : BOARD.repositories
  })
  return <ConnectionNotice status={status} reconnect={useReconnect(status, undefined)} />
}

export function ConnectionShot() {
  return (
    <div inert className='flex w-full flex-col gap-2'>
      <Notice connection='catching-up' />
      <Notice connection='reconnecting' />
    </div>
  )
}
