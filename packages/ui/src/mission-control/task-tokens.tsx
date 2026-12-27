'use client'

import { seatTitle, type TaskView } from '@vinaya/mission-control'
import { Flex, Heading, Text } from '../components'
import { tokenText, UNKNOWN_WORD as UNKNOWN } from '../lib/format'
import { roundTokens, taskTokens, type TokenCount } from './task-facts'
import { Details, Panel } from './task-panel'

const tokenWords = ({ known, partial }: TokenCount) => tokenText(known, { partial: partial ? ' + unknown' : '' })

/** Each role's tokens in each round, and the task's total; a count the Log does not hold is written "unknown". */
export function TaskTokens({
  task,
  picture = false,
  bare = false
}: {
  task: TaskView
  picture?: boolean
  bare?: boolean
}) {
  const counts = task.rounds.map((round) => ({ n: round.n, rows: roundTokens(round) }))
  return (
    <Panel title='Tokens' picture={picture} bare={bare}>
      {counts.map(({ n, rows }) => (
        <Flex key={n} direction='column' gap={1}>
          <Heading level={bare ? 4 : 3} plain={picture} size='xs' family='mono' tone='muted'>
            Round {n}
          </Heading>
          {rows.length ? (
            <Details className='gap-1' rows={rows.map(({ role, count }) => [seatTitle(role), tokenWords(count)])} />
          ) : (
            <Text as='span' size='sm' family='mono' tone='muted'>
              {UNKNOWN}
            </Text>
          )}
        </Flex>
      ))}
      <Details rows={[['Total', tokenWords(taskTokens(task))]]} />
    </Panel>
  )
}
