'use client'

import { seatTitle, type TaskView } from '@vinaya/mission-control'
import { Flex, Heading, Text } from '../components'
import { roundTokens, taskTokens, tokenWords } from './task-facts'
import { Details, Panel } from './task-panel'

/** Each role's tokens in each round, and the task's total; what the Log holds no count of is named, with why. */
export function TaskTokens({
  task,
  picture = false,
  bare = false
}: {
  task: TaskView
  picture?: boolean
  bare?: boolean
}) {
  const total = taskTokens(task)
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
              not counted
            </Text>
          )}
        </Flex>
      ))}
      <Details rows={[['Total', tokenWords(total)]]} />
      {/* a picture on a page is too small for it */}
      {total.partial && !picture ? (
        <Text size='sm' tone='muted' className='m-0'>
          Tokens are counted when a turn ends. A turn still at work, or cut off before its end, has no count.
        </Text>
      ) : null}
    </Panel>
  )
}
